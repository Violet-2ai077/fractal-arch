import fs from 'node:fs';
import path from 'node:path';
import { extractSql, lineLocator } from './sql.mjs';

const blank = value => value.replace(/[^\n]/g, ' ');
const commentsAndStrings = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|`[\s\S]*?`|"(?:\\[\s\S]|[^"\\])*"/g;
const sqlStart = /\b(?:SELECT\s+(?:[\w.]+\s*\(|[\s\S]*?\bFROM)|INSERT\s+INTO|DELETE\s+FROM|UPDATE\s+\S+\s+SET|ALTER\s+TABLE|CREATE\s+(?:OR\s+REPLACE\s+)?(?:TABLE|FUNCTION))/i;

export function extractGo(file, source) {
  const lineAt = lineLocator(source);
  const imports = [], routes = [], calls = [], listeners = [], exports = [], db = [];

  const code = source.replace(commentsAndStrings, (token, offset) => {
    if (token.startsWith('/')) return blank(token);
    if (sqlStart.test(token)) db.push(...extractSql(token.slice(1, -1), lineAt(offset)));
    return token;
  });
  const bare = code.replace(commentsAndStrings, blank);
  const visit = (pattern, fn, insideString = false) => {
    for (const match of code.matchAll(pattern)) {
      if (insideString || bare[match.index]?.trim()) fn(match, lineAt(match.index));
    }
  };

  // Single-line and grouped Go imports
  visit(/\bimport\s+(?:[\w._]+\s+)?"([^"\n]+)"/g, (m, line) => {
    imports.push({ specifier: m[1], line, typeOnly: false });
  });
  visit(/\bimport\s*\(([\s\S]*?)\)/g, (m, startLine) => {
    const block = m[1];
    const blockLocator = lineLocator(block);
    for (const item of block.matchAll(/(?:^|\n)\s*(?:[\w._]+\s+)?"([^"\n]+)"/g)) {
      imports.push({ specifier: item[1], line: startLine + blockLocator(item.index) - 1, typeOnly: false });
    }
  });

  // net/http, Gin, Echo, Chi, Fiber routes
  visit(/\b(?:http|\w+)\.HandleFunc\s*\(\s*"(?:(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+)?(\/[^"\n]*)"/g, (m, line) => {
    routes.push({ method: (m[1] || 'ALL').toUpperCase(), path: m[2], line });
  });
  visit(/\b\w+\.(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|Any|Get|Post|Put|Patch|Delete)\s*\(\s*"(\/[^"\n]*)"/g, (m, line) => {
    const method = m[1].toUpperCase() === 'ANY' ? 'ALL' : m[1].toUpperCase();
    routes.push({ method, path: m[2], line });
  });

  // HTTP client calls and ListenAndServe
  visit(/\bhttp\.(Get|Post|Head)\s*\(\s*"([^"\n]+)"/g, (m, line) => {
    calls.push({ method: m[1].toUpperCase(), path: m[2], line });
  });
  visit(/\bhttp\.NewRequest(?:WithContext)?\s*\([^,)]*?(?:,\s*)?"(GET|POST|PUT|PATCH|DELETE)"\s*,\s*"([^"\n]+)"/g, (m, line) => {
    calls.push({ method: m[1].toUpperCase(), path: m[2], line });
  });
  visit(/\b(?:https?:\/\/[^\s"'`/]+:\d{2,5})[^\s"'`]*/g, (m, line) => {
    if (!calls.some(c => c.line === line && c.path === m[0])) calls.push({ path: m[0], line });
  }, true);
  visit(/\b(?:ListenAndServe|Run|Start)\s*\(\s*"(?:[^":]*):(\d{2,5})"/g, (m, line) => {
    listeners.push({ port: +m[1], line });
  });

  // Exported Go functions/types (PascalCase)
  visit(/^\s*func\s+(?:\([^)]*\)\s*)?([A-Z]\w*)\s*\(/gm, (m, line) => {
    exports.push({ name: m[1], file, line });
  });

  return { imports, routes, calls, listeners, exports, db };
}

function readGoModules(root, records) {
  const goMods = [];
  const seen = new Set();
  const addMod = (file, text) => {
    const modPath = /^\s*module\s+(\S+)/m.exec(text)?.[1];
    if (!modPath) return;
    const dir = path.posix.dirname(file);
    const normDir = dir === '.' ? '' : dir;
    const key = `${modPath}|${normDir}`;
    if (seen.has(key)) return;
    seen.add(key);
    goMods.push({ modPath, dir: normDir });
  };
  for (const { file, text } of records.values()) {
    if (path.posix.basename(file) === 'go.mod' && text) addMod(file, text);
  }
  if (root && !records.has('go.mod')) {
    const rootGoMod = path.join(root, 'go.mod');
    const stat = fs.lstatSync(rootGoMod, { throwIfNoEntry: false });
    if (stat?.isFile() && stat.size <= 512 * 1024) {
      addMod('go.mod', fs.readFileSync(rootGoMod, 'utf8'));
    }
  }
  goMods.sort((a, b) => b.modPath.length - a.modPath.length);
  return goMods;
}

export function resolveGoImport(fromFile, entry, ctx) {
  const spec = entry?.specifier;
  if (typeof spec !== 'string' || !spec) return null;
  ctx._goMods ??= readGoModules(ctx.root, ctx.records);
  for (const { modPath, dir } of ctx._goMods) {
    if (spec !== modPath && !spec.startsWith(modPath + '/')) continue;
    const sub = spec === modPath ? '' : spec.slice(modPath.length + 1);
    const pkgDir = dir && sub ? `${dir}/${sub}` : (dir || sub);
    for (const [recFile, rec] of ctx.records) {
      if (!recFile.endsWith('.go') || recFile.endsWith('_test.go')) continue;
      const recDir = path.posix.dirname(recFile);
      if ((pkgDir === '' && recDir === '.') || recDir === pkgDir) {
        return rec;
      }
    }
  }
  return null;
}
