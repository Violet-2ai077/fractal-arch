import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const DEFAULT_EXT_LANG = Object.freeze({
  '.go': 'go',
  '.rs': 'rust',
  '.py': 'python',
  '.ts': 'typescript',
  '.tsx': 'tsx',
  '.js': 'javascript',
  '.mjs': 'javascript',
});

const WASM_FILES = Object.freeze({
  go: 'tree-sitter-go.wasm',
  rust: 'tree-sitter-rust.wasm',
  python: 'tree-sitter-python.wasm',
  typescript: 'tree-sitter-typescript.wasm',
  tsx: 'tree-sitter-tsx.wasm',
  javascript: 'tree-sitter-javascript.wasm',
});

function walkAst(node, visit) {
  if (!node) return;
  visit(node);
  const children = node.namedChildren ?? node.children ?? [];
  for (const child of children) walkAst(child, visit);
}

function unquote(text) {
  return String(text ?? '').replace(/^["'`]|["'`]$/g, '');
}

function nodeLine(node) {
  return (node?.startPosition?.row ?? 0) + 1;
}

function extractGoFromAst(rootNode, file) {
  const imports = [];
  const exports = [];
  const routes = [];
  const calls = [];

  walkAst(rootNode, node => {
    if (node.type === 'import_spec') {
      const pathNode = node.childForFieldName?.('path') ??
        (node.namedChildren ?? []).find(c => c.type === 'interpreted_string_literal' || c.type === 'raw_string_literal');
      if (pathNode) {
        imports.push({ specifier: unquote(pathNode.text), typeOnly: false, line: nodeLine(pathNode) });
      }
    } else if (node.type === 'function_declaration') {
      const nameNode = node.childForFieldName?.('name') ?? (node.namedChildren ?? []).find(c => c.type === 'identifier');
      if (nameNode && /^[A-Z]/.test(nameNode.text)) {
        exports.push({ name: nameNode.text, file, line: nodeLine(nameNode) });
      }
    } else if (node.type === 'call_expression') {
      const fnText = node.childForFieldName?.('function')?.text ?? '';
      const argsNode = node.childForFieldName?.('arguments');
      const firstStr = (argsNode?.namedChildren ?? []).find(c => c.type === 'interpreted_string_literal');
      if (firstStr) {
        const val = unquote(firstStr.text);
        const routeMatch = /\.(GET|POST|PUT|PATCH|DELETE|HandleFunc|Handle)$/.exec(fnText);
        if (routeMatch && val.startsWith('/')) {
          const method = routeMatch[1].startsWith('Handle') ? 'ANY' : routeMatch[1].toUpperCase();
          routes.push({ method, path: val, line: nodeLine(node) });
        } else if (/^http\.(Get|Post|Head)$/.test(fnText)) {
          calls.push({ method: fnText.split('.')[1].toUpperCase(), path: val, line: nodeLine(node) });
        }
      }
    }
  });

  return { imports, exports, routes, calls };
}

function extractRustFromAst(rootNode, file) {
  const imports = [];
  const exports = [];

  function collectUsePaths(node, prefix, line) {
    if (!node) return;
    if (node.type === 'identifier' || node.type === 'crate' || node.type === 'super' || node.type === 'self') {
      const full = prefix ? `${prefix}::${node.text}` : node.text;
      imports.push({ specifier: full, typeOnly: false, line });
      return;
    }
    if (node.type === 'scoped_identifier') {
      const full = prefix ? `${prefix}::${node.text}` : node.text;
      imports.push({ specifier: full, typeOnly: false, line });
      return;
    }
    if (node.type === 'use_as_clause') {
      const pathChild = node.childForFieldName?.('path') ?? node.namedChildren?.[0];
      collectUsePaths(pathChild, prefix, line);
      return;
    }
    if (node.type === 'scoped_use_list') {
      const pathChild = node.childForFieldName?.('path') ?? node.namedChildren?.[0];
      const listChild = node.childForFieldName?.('list') ?? node.namedChildren?.[1];
      const nextPrefix = pathChild ? (prefix ? `${prefix}::${pathChild.text}` : pathChild.text) : prefix;
      for (const item of listChild?.namedChildren ?? []) collectUsePaths(item, nextPrefix, line);
      return;
    }
    if (node.type === 'use_wildcard') {
      const pathChild = node.namedChildren?.[0];
      if (pathChild) imports.push({ specifier: pathChild.text, typeOnly: false, line });
      return;
    }
    for (const child of node.namedChildren ?? []) collectUsePaths(child, prefix, line);
  }

  walkAst(rootNode, node => {
    if (node.type === 'use_declaration') {
      const arg = node.childForFieldName?.('argument') ?? (node.namedChildren ?? []).find(c => c.type !== 'visibility_modifier');
      collectUsePaths(arg, '', nodeLine(node));
    } else if (['function_item', 'struct_item', 'enum_item', 'trait_item'].includes(node.type)) {
      const isPub = (node.namedChildren ?? []).some(c => c.type === 'visibility_modifier');
      const nameNode = node.childForFieldName?.('name') ?? (node.namedChildren ?? []).find(c => c.type === 'identifier' || c.type === 'type_identifier');
      if (isPub && nameNode) exports.push({ name: nameNode.text, file, line: nodeLine(nameNode) });
    }
  });

  return { imports, exports };
}

function extractPythonFromAst(rootNode, file) {
  const imports = [];
  const exports = [];
  walkAst(rootNode, node => {
    if (node.type === 'import_statement') {
      for (const child of node.namedChildren ?? []) {
        const spec = child.type === 'aliased_import' ? child.childForFieldName?.('name')?.text : child.text;
        if (spec) imports.push({ specifier: spec, typeOnly: false, line: nodeLine(child) });
      }
    } else if (node.type === 'import_from_statement') {
      const modNode = node.childForFieldName?.('module_name');
      if (modNode) imports.push({ specifier: modNode.text, typeOnly: false, line: nodeLine(node) });
    } else if (node.type === 'function_definition' || node.type === 'class_definition') {
      const nameNode = node.childForFieldName?.('name');
      if (nameNode && !nameNode.text.startsWith('_')) exports.push({ name: nameNode.text, file, line: nodeLine(nameNode) });
    }
  });
  return { imports, exports };
}

function extractJsTsFromAst(rootNode, file) {
  const imports = [];
  const exports = [];
  walkAst(rootNode, node => {
    if (node.type === 'import_statement') {
      const src = node.childForFieldName?.('source');
      if (src) imports.push({ specifier: unquote(src.text), typeOnly: /\bimport\s+type\b/.test(node.text), line: nodeLine(node) });
    } else if (node.type === 'export_statement') {
      const src = node.childForFieldName?.('source');
      if (src) imports.push({ specifier: unquote(src.text), typeOnly: /\bexport\s+type\b/.test(node.text), line: nodeLine(node) });
      const decl = node.childForFieldName?.('declaration');
      const nameNode = decl?.childForFieldName?.('name');
      if (nameNode) exports.push({ name: nameNode.text, file, line: nodeLine(nameNode) });
    }
  });
  return { imports, exports };
}

async function createWebTreeSitterRuntime(options = {}) {
  const localReq = createRequire(import.meta.url);
  let webTreeSitter;
  let wasmDir = options.wasmDir;

  try {
    webTreeSitter = await import('web-tree-sitter');
  } catch {
    const resolved = localReq.resolve('web-tree-sitter');
    webTreeSitter = await import(resolved);
  }
  const Parser = webTreeSitter.default ?? webTreeSitter.Parser ?? webTreeSitter;
  await Parser.init();

  if (!wasmDir) {
    const pkgPath = localReq.resolve('tree-sitter-wasms/package.json');
    wasmDir = path.join(path.dirname(pkgPath), 'out');
  }

  // Cache a dedicated Parser instance per language so concurrent Promise.all extraction is race-free.
  const parserCache = new Map();

  return async function parse(lang, source) {
    const wasmName = WASM_FILES[lang];
    if (!wasmName) return null;
    if (!parserCache.has(lang)) {
      const Language = Parser.Language ?? webTreeSitter.Language;
      const loaded = await Language.load(path.join(wasmDir, wasmName));
      const langParser = new Parser();
      langParser.setLanguage(loaded);
      parserCache.set(lang, langParser);
    }
    return parserCache.get(lang).parse(source);
  };
}

function readGoModulePath(ctx) {
  const rec = ctx.records?.get('go.mod');
  let text = rec?.text;
  if (!text && ctx.root) {
    const abs = path.join(ctx.root, 'go.mod');
    if (fs.existsSync(abs)) text = fs.readFileSync(abs, 'utf8');
  }
  const match = text ? /^module\s+(\S+)/m.exec(text) : null;
  return match ? match[1] : null;
}

function indexRustCrates(ctx) {
  const crates = new Map();
  for (const [file, rec] of ctx.records ?? []) {
    if (path.posix.basename(file) !== 'Cargo.toml') continue;
    const pkgSection = /\[package\]([\s\S]*?)(?:\n\[|$)/.exec(rec.text ?? '');
    const nameMatch = pkgSection ? /^\s*name\s*=\s*["']([^"']+)["']/m.exec(pkgSection[1]) : null;
    if (!nameMatch) continue;
    const normName = nameMatch[1].toLowerCase().replace(/-/g, '_');
    const dir = path.posix.dirname(file);
    const entry = ctx.resolveFile(path.posix.join(dir, 'src/lib.rs')) ??
      ctx.resolveFile(path.posix.join(dir, 'src/main.rs')) ??
      { moduleId: rec.moduleId, file };
    crates.set(normName, entry);
  }
  return crates;
}

/**
 * Create an optional Tree-sitter multi-language AST extractor plugin for fractal-arch.
 * Keeps fractal-arch core 100% zero-dependency; mount via arch.config.json#plugins with --allow-plugins.
 */
export function createTreeSitterPlugin(options = {}) {
  const extensions = options.extensions ?? Object.keys(DEFAULT_EXT_LANG);
  const mode = options.mode ?? 'override';
  let parseFnPromise = null;

  async function getParser() {
    if (!parseFnPromise) {
      parseFnPromise = typeof options.parserFactory === 'function'
        ? Promise.resolve(options.parserFactory())
        : createWebTreeSitterRuntime(options);
    }
    return parseFnPromise;
  }

  return {
    name: 'tree-sitter-polyglot',
    extensions,
    mode,
    async extractFile(file, source) {
      const ext = path.posix.extname(file).toLowerCase();
      const lang = DEFAULT_EXT_LANG[ext];
      if (!lang) return {};
      const parse = await getParser();
      const tree = await parse(lang, source);
      const rootNode = tree?.rootNode;
      if (!rootNode) return {};
      if (lang === 'go') return extractGoFromAst(rootNode, file);
      if (lang === 'rust') return extractRustFromAst(rootNode, file);
      if (lang === 'python') return extractPythonFromAst(rootNode, file);
      return extractJsTsFromAst(rootNode, file);
    },
    resolveImport(fromFile, imp, ctx) {
      const ext = path.posix.extname(fromFile).toLowerCase();
      if (ext === '.go') {
        const goMod = readGoModulePath(ctx);
        if (goMod && imp.specifier.startsWith(goMod + '/')) {
          const relDir = imp.specifier.slice(goMod.length + 1);
          for (const [candidate, rec] of ctx.records ?? []) {
            if (candidate.endsWith('.go') && (path.posix.dirname(candidate) === relDir || candidate.startsWith(relDir + '/'))) {
              return rec;
            }
          }
          const byMod = (ctx.modules ?? []).find(m => m.paths.some(p => relDir === p || relDir.startsWith(p + '/')));
          if (byMod) return { moduleId: byMod.id, file: relDir };
        }
        return null;
      }
      if (ext === '.rs') {
        const top = imp.specifier.split('::')[0];
        if (!top || top === 'std' || top === 'core' || top === 'alloc') return null;
        if (top === 'crate' || top === 'super' || top === 'self') {
          const modId = ctx.records?.get(fromFile)?.moduleId;
          const rest = imp.specifier.split('::').slice(1, -1).join('/');
          const dir = path.posix.dirname(fromFile);
          const candidate = rest ? ctx.resolveFile(path.posix.join(dir, rest)) : null;
          return candidate ?? (modId ? { moduleId: modId, file: fromFile } : null);
        }
        const crates = indexRustCrates(ctx);
        const normTop = top.toLowerCase().replace(/-/g, '_');
        if (crates.has(normTop)) return crates.get(normTop);
        const fallbackMod = (ctx.modules ?? []).find(m => m.id.toLowerCase().replace(/-/g, '_') === normTop);
        if (fallbackMod) {
          const firstRs = [...(ctx.records?.values() ?? [])].find(r => r.moduleId === fallbackMod.id && r.file.endsWith('.rs'));
          return firstRs ?? { moduleId: fallbackMod.id, file: fallbackMod.paths[0] };
        }
        return null;
      }
      return null;
    },
  };
}

export default createTreeSitterPlugin;
