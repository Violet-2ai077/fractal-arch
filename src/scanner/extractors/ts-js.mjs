import { extractSql, lineLocator } from './sql.mjs';

const blank = value => value.replace(/[^\n]/g, ' ');
const literalsAndComments = /"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|`(?:\\[\s\S]|[^`\\])*`|\/\/[^\n]*|\/\*[\s\S]*?\*\//g;
const sqlStart = /\b(?:SELECT\s+(?:[\w.]+\s*\(|[\s\S]*?\bFROM)|INSERT\s+INTO|DELETE\s+FROM|UPDATE\s+\S+\s+SET|ALTER\s+TABLE|CREATE\s+(?:OR\s+REPLACE\s+)?(?:TABLE|FUNCTION))/i;

export function extractJs(file, source) {
  let text = source;
  if (file.endsWith('.vue')) {
    const chunks = []; let offset = 0;
    for (const match of source.matchAll(/(<script\b[^>]*>)([\s\S]*?)<\/script\s*>/gi)) {
      const start = match.index + match[1].length;
      chunks.push(blank(source.slice(offset, start)), match[2]);
      offset = start + match[2].length;
    }
    text = chunks.join('');
  }
  const lineAt = lineLocator(text);
  const db = [], imports = [], routes = [], calls = [], listeners = [], exports = [], queues = [], routerMounts = [];
  const code = text.replace(literalsAndComments, (token, offset) => {
    if (token.startsWith('/')) return blank(token);
    if (sqlStart.test(token)) db.push(...extractSql(token.slice(1, -1), lineAt(offset)));
    return token;
  });
  const bare = code.replace(literalsAndComments, blank);
  const matches = (pattern, visit, insideString = false) => {
    for (const match of code.matchAll(pattern)) {
      if (insideString || bare[match.index]?.trim()) visit(match, lineAt(match.index));
    }
  };
  matches(/\b(?:import|export)\s+(?:(type)\s+)?(?:([\w\s,*{}$]+?)\s+from\s*)?["']([^"'\n]+)["']|\b(?:import|require)\s*\(\s*["']([^"'\n]+)["']\s*\)/g, (m, line) => {
    const clause = m[2]?.trim() ?? '';
    const named = /^\{([^}]*)\}$/.exec(clause);
    const inlineTypes = named && named[1].split(',').filter(item => item.trim()).every(item => /^type\s/.test(item.trim()));
    const bindings = [];
    if (clause) {
      const defMatch = /^([A-Za-z_$][\w$]*)(?:\s*,)?/.exec(clause);
      if (defMatch && defMatch[1] !== 'type') bindings.push({ name: 'default', alias: defMatch[1] });
      const braceMatch = /\{([^}]*)\}/.exec(clause);
      if (braceMatch) {
        for (const item of braceMatch[1].split(',')) {
          const clean = item.trim().replace(/^type\s+/, '');
          const pair = /^([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/.exec(clean);
          if (pair) bindings.push({ name: pair[1], alias: pair[2] ?? pair[1] });
        }
      }
    }
    imports.push({
      specifier: m[3] ?? m[4],
      typeOnly: Boolean(m[1] || inlineTypes),
      line,
      ...(bindings.length && { bindings }),
    });
  });
  const routers = new Set(['app', 'server', 'fastify', 'router', 'express', 'instance']);
  matches(/\b(\w+)\s*=\s*(?:express(?:\.Router)?|Router|[Ff]astify)\s*\(/g, m => routers.add(m[1]));
  matches(/\b(\w+)\s*:\s*(?:FastifyInstance|Express|express\.Express|Router)\b/g, m => routers.add(m[1]));
  matches(/\b(\w+)\s*\.\s*use\s*\(\s*["'`](\/[^"'`\n]*)["'`]\s*,\s*([A-Za-z_$][\w$]*)\b/g, (m, line) => {
    if (routers.has(m[1])) routerMounts.push({ prefix: m[2], symbol: m[3], line });
  });
  matches(/\.route\s*\(\s*["']([^"']+)["']\s*\)\s*\.\s*(get|post|put|patch|delete|all)\s*\(/gi,
    (m, line) => routes.push({ method: m[2].toUpperCase(), path: m[1], line }));
  matches(/\b(\w+)\s*\.\s*(get|post|put|patch|delete|head|options|all)\s*\(\s*["'`]([^"'`\n]+)["'`]/gi, (m, line) => {
    const site = { method: m[2].toUpperCase(), path: m[3], line };
    if (routers.has(m[1])) routes.push(site);
    else if (/^(?:https?:\/\/|\/)/i.test(site.path)) calls.push(site);
  });
  matches(/\b(?:\w+\.)?route\s*\(\s*\{([^}]{1,2000})/g, (m, line) => {
    const method = /\bmethod\s*:\s*['"](\w+)['"]/i.exec(m[1]);
    const route = /\b(?:url|path)\s*:\s*['"]([^'"]+)['"]/.exec(m[1]);
    if (method && route) routes.push({ method: method[1].toUpperCase(), path: route[1], line });
  });
  matches(/\bpath\s*:\s*['"](\/[^'"\n]*)['"](?=[^}]{0,500}\b(?:component|redirect|children)\s*:)/g,
    (m, line) => routes.push({ method: 'VIEW', path: m[1], line }));
  matches(/\b(?:fetch|\$fetch|useFetch|axios)\s*\(\s*['"`]([^'"`\n]+)['"`](?:\s*,\s*\{([^}]{0,600}))?/g,
    (m, line) => calls.push({ method: /\bmethod\s*:\s*['"](\w+)/i.exec(m[2])?.[1].toUpperCase() ?? 'GET', path: m[1], line }));
  matches(/\blisten\s*\(\s*(?:\{\s*port\s*:\s*)?(\d{2,5})\b/g, (m, line) => listeners.push({ port: +m[1], line }));
  matches(/\b(?:https?:\/\/[^\s'"`/]+:\d{2,5})[^\s'"`]*/g, (m, line) => {
    if (!calls.some(call => call.line === line && call.path === m[0])) calls.push({ path: m[0], line });
  }, true);
  matches(/\.(publish|subscribe)\s*\(\s*['"]([^'"]+)['"]/g,
    (m, line) => queues.push({ name: m[2], sends: m[1] === 'publish', line }));
  matches(/\bexport\s+(?:default\s+)?(?:async\s+)?(?:function|class|const|let|interface|type|enum)\s+(\w+)/g,
    (m, line) => exports.push({ name: m[1], file, line }));
  return { imports, routes, calls, listeners, queues, db, exports, routerMounts };
}
