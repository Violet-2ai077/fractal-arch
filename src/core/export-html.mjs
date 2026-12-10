import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const srcDir = fileURLToPath(new URL('../', import.meta.url));

const BUNDLE_MODULES = [
  { id: 'core/layout.mjs', file: 'core/layout.mjs' },
  { id: 'viewer/state.js', file: 'viewer/state.js' },
  { id: 'viewer/canvas.js', file: 'viewer/canvas.js' },
  { id: 'viewer/matrix.js', file: 'viewer/matrix.js' },
  { id: 'viewer/inspector.js', file: 'viewer/inspector.js' },
  { id: 'viewer/interactions.js', file: 'viewer/interactions.js' },
  { id: 'viewer/embed.js', file: 'viewer/embed.js' },
];

/**
 * Safely serialize JSON for inline <script> embedding, neutralizing </script>,
 * HTML comment sequences, and JS line separators U+2028 / U+2029.
 */
export function safeInlineJson(value) {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function resolveModuleId(fromId, specifier) {
  const fromDir = path.posix.dirname(fromId);
  return path.posix.normalize(path.posix.join(fromDir, specifier));
}

/**
 * Transform an internal zero-dep ESM source file into a scoped CommonJS-style factory body
 * so modules can be concatenated into one standalone HTML file without top-level name collisions.
 */
function wrapEsmModule(moduleId, source) {
  const exportedNames = [];
  let code = source;

  // Rewrite `import { a, b as c } from './x.js';`
  code = code.replace(
    /^\s*import\s*\{([\s\S]*?)\}\s*from\s*['"]([^'"]+)['"];?\s*$/gm,
    (_, bindings, spec) => {
      const target = resolveModuleId(moduleId, spec);
      const destructured = bindings
        .split(',')
        .map(part => part.trim())
        .filter(Boolean)
        .map(part => part.replace(/\s+as\s+/, ': '))
        .join(', ');
      return `const { ${destructured} } = __require(${JSON.stringify(target)});`;
    },
  );

  // Rewrite `export function name(` / `export async function name(` / `export const|let|var name =`
  code = code.replace(
    /^export\s+(async\s+)?function\s+([A-Za-z_$][\w$]*)/gm,
    (_, asyncKw, name) => {
      exportedNames.push(name);
      return `${asyncKw ?? ''}function ${name}`;
    },
  );
  code = code.replace(
    /^export\s+(const|let|var)\s+([A-Za-z_$][\w$]*)/gm,
    (_, kw, name) => {
      exportedNames.push(name);
      return `${kw} ${name}`;
    },
  );

  const exportLines = exportedNames.map(name => `exports.${name} = ${name};`).join('\n');
  return `__define(${JSON.stringify(moduleId)}, function(exports, __require) {\n${code}\n${exportLines}\n});`;
}

/**
 * Render a zero-dependency, single-file offline interactive HTML viewer with the portable model embedded.
 */
export function renderStandaloneHtml(portableModel, { title, theme = 'auto', overlay = null } = {}) {
  const css = fs.readFileSync(path.join(srcDir, 'viewer/styles.css'), 'utf8')
    .replace(/<\/style/gi, '<\\/style');
  const wrappedModules = BUNDLE_MODULES.map(({ id, file }) =>
    wrapEsmModule(id, fs.readFileSync(path.join(srcDir, file), 'utf8')),
  ).join('\n\n');

  const pageTitle = title || portableModel?.nodes?.[portableModel?.rootId]?.name || portableModel?.rootId || 'Fractal Architecture';
  const safeModelJson = safeInlineJson(portableModel);
  const safeOverlayJson = safeInlineJson(overlay);
  const safeThemeJson = safeInlineJson(theme);
  const safeBundleJs = wrappedModules.replace(/<\/script/gi, '<\\/script');

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(pageTitle)} — fractal-arch</title>
  <style>
html, body, #app { height: 100%; margin: 0; overflow: hidden; }
${css}
  </style>
</head>
<body>
  <div id="app"></div>
  <script>
(function() {
  const __factories = Object.create(null);
  const __cache = Object.create(null);
  function __define(id, factory) { __factories[id] = factory; }
  function __require(id) {
    if (__cache[id]) return __cache[id];
    const factory = __factories[id];
    if (!factory) throw new Error('Unknown bundled module: ' + id);
    const exports = Object.create(null);
    __cache[id] = exports;
    factory(exports, __require);
    return exports;
  }

${safeBundleJs}

  const { mountFractalViewer } = __require("viewer/embed.js");
  const model = ${safeModelJson};
  const overlay = ${safeOverlayJson};
  const theme = ${safeThemeJson};
  const viewer = mountFractalViewer(document.getElementById('app'), {
    model,
    overlay,
    theme,
    enableSse: false,
  });
  window.__fractalViewer = viewer;
})();
  </script>
</body>
</html>
`;
}
