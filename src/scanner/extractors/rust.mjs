import path from 'node:path';
import { extractSql, lineLocator } from './sql.mjs';

const blank = value => value.replace(/[^\n]/g, ' ');
const commentsAndStrings = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|r#*"[\s\S]*?"#*|"(?:\\[\s\S]|[^"\\])*"/g;
const sqlStart = /\b(?:SELECT\s+(?:[\w.]+\s*\(|[\s\S]*?\bFROM)|INSERT\s+INTO|DELETE\s+FROM|UPDATE\s+\S+\s+SET|ALTER\s+TABLE|CREATE\s+(?:OR\s+REPLACE\s+)?(?:TABLE|FUNCTION))/i;

export function extractRust(file, source) {
  const lineAt = lineLocator(source);
  const imports = [], routes = [], calls = [], listeners = [], exports = [], db = [];

  const code = source.replace(commentsAndStrings, (token, offset) => {
    if (token.startsWith('/')) return blank(token);
    if (sqlStart.test(token)) {
      const inner = token.replace(/^r#*"|"#*$/g, '').replace(/^"|"$/g, '');
      db.push(...extractSql(inner, lineAt(offset)));
    }
    return token;
  });
  const bare = code.replace(commentsAndStrings, blank);
  const visit = (pattern, fn, insideString = false) => {
    for (const match of code.matchAll(pattern)) {
      if (insideString || bare[match.index]?.trim()) fn(match, lineAt(match.index));
    }
  };

  // `use crate::foo::bar;` / `use other_crate::baz;` / `mod submod;`
  visit(/\b(?:pub(?:\([^)]*\))?\s+)?use\s+([A-Za-z_][\w:]*)(?:\s*::\s*\{([^}]*)\})?/g, (m, line) => {
    const spec = m[1];
    if (!spec) return;
    imports.push({ specifier: spec, line, typeOnly: false });
  });
  visit(/^\s*(?:pub(?:\([^)]*\))?\s+)?mod\s+([A-Za-z_]\w*)\s*;/gm, (m, line) => {
    imports.push({ specifier: `self::${m[1]}`, line, typeOnly: false });
  });

  // Actix / Rocket attribute routes & Axum `.route("/path", ...)`
  visit(/#\[\s*(get|post|put|patch|delete|head|options)\s*\(\s*"([^"]+)"/gi, (m, line) => {
    routes.push({ method: m[1].toUpperCase(), path: m[2], line });
  });
  visit(/\.route\s*\(\s*"(\/[^"]+)"\s*,\s*(?:[\w:]+::)?(get|post|put|patch|delete|any)\s*\(/gi, (m, line) => {
    routes.push({ method: m[2].toUpperCase(), path: m[1], line });
  });

  // Tauri IPC commands as exports + virtual IPC route marker
  visit(/#\[\s*tauri::command\s*\]\s*(?:pub\s+)?(?:async\s+)?fn\s+(\w+)/g, (m, line) => {
    exports.push({ name: `tauri:${m[1]}`, file, line });
  });
  visit(/\bpub(?:\(crate\))?\s+(?:async\s+)?(?:fn|struct|enum|trait|mod|type|const)\s+(\w+)/g, (m, line) => {
    exports.push({ name: m[1], file, line });
  });

  // Local HTTP URLs and bind ports
  visit(/\b(?:https?:\/\/[^\s"'`/]+:\d{2,5})[^\s"'`]*/g, (m, line) => {
    if (!calls.some(c => c.line === line && c.path === m[0])) calls.push({ path: m[0], line });
  }, true);
  visit(/(?:127\.0\.0\.1|localhost|0\.0\.0\.0):(\d{2,5})/g, (m, line) => {
    if (/bind|listen|serve/i.test(code.slice(Math.max(0, m.index - 80), m.index + 40))) {
      listeners.push({ port: +m[1], line });
    }
  }, true);

  return { imports, routes, calls, listeners, exports, db };
}

function readCargoCrates(records) {
  const crates = new Map();
  for (const { file, moduleId, text } of records.values()) {
    if (path.posix.basename(file) !== 'Cargo.toml' || !text) continue;
    const pkgBlock = /\[package\]([\s\S]*?)(?:\n\[|$)/.exec(text)?.[1] ?? text;
    const name = /^\s*name\s*=\s*"([^"]+)"/m.exec(pkgBlock)?.[1];
    if (!name) continue;
    const normalized = name.replace(/-/g, '_');
    const dir = path.posix.dirname(file);
    const entry = [
      path.posix.join(dir, 'src/lib.rs'),
      path.posix.join(dir, 'src/main.rs'),
      file,
    ].find(candidate => records.has(candidate)) ?? file;
    crates.set(normalized, { moduleId, file: entry });
  }
  return crates;
}

export function resolveRustImport(fromFile, entry, ctx) {
  const spec = entry?.specifier;
  if (typeof spec !== 'string' || !spec) return null;
  const parts = spec.split('::').filter(Boolean);
  if (!parts.length) return null;
  const head = parts[0];
  const dir = path.posix.dirname(fromFile);

  if (head === 'self' || head === 'super' || head === 'crate') {
    let baseDir = dir;
    if (head === 'super') baseDir = path.posix.dirname(dir);
    else if (head === 'crate') {
      const srcIdx = fromFile.lastIndexOf('/src/');
      baseDir = srcIdx !== -1 ? fromFile.slice(0, srcIdx + 4) : (fromFile.startsWith('src/') ? 'src' : dir);
    }
    const rel = parts.slice(1);
    for (let len = rel.length; len >= 1; len--) {
      const sub = rel.slice(0, len).join('/');
      for (const candidate of [
        path.posix.join(baseDir, sub + '.rs'),
        path.posix.join(baseDir, sub, 'mod.rs'),
      ]) {
        const hit = ctx.resolveFile(candidate);
        if (hit) return hit;
      }
    }
    return null;
  }

  ctx._rustCrates ??= readCargoCrates(ctx.records);
  return ctx._rustCrates.get(head.replace(/-/g, '_')) ?? null;
}
