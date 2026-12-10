import { extractSql, lineLocator } from './sql.mjs';

const blank = value => value.replace(/[^\n]/g, ' ');
const literalsAndComments = /"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|`(?:\\[\s\S]|[^`\\])*`|\/\/[^\n]*|\/\*[\s\S]*?\*\//g;
const sqlStart = /\b(?:SELECT\s+(?:[\w.]+\s*\(|[\s\S]*?\bFROM)|INSERT\s+INTO|DELETE\s+FROM|UPDATE\s+\S+\s+SET|ALTER\s+TABLE|CREATE\s+(?:OR\s+REPLACE\s+)?(?:TABLE|FUNCTION))/i;

export function extractJs(file, source, ctx = {}) {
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
  const addRoute = (method, routePath, line) => {
    if (!routePath || !routePath.startsWith('/')) return;
    if (!routes.some(r => r.method === method && r.path === routePath && r.line === line)) {
      routes.push({ method, path: routePath, line });
    }
  };
  const addCall = (method, callPath, line) => {
    if (!callPath) return;
    if (!calls.some(c => c.path === callPath && c.line === line)) {
      calls.push({ ...(method && { method }), path: callPath, line });
    }
  };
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
  const routers = new Set(['app', 'server', 'fastify', 'router', 'express', 'instance', 'hono', 'koa']);
  matches(/\b(\w+)\s*=\s*(?:express(?:\.Router)?|Router|[Ff]astify|new\s+Hono|new\s+Koa)\s*\(/g, m => routers.add(m[1]));
  matches(/\b(\w+)\s*:\s*(?:FastifyInstance|Express|express\.Express|Router|Hono)\b/g, m => routers.add(m[1]));
  matches(/\b(\w+)\s*\.\s*use\s*\(\s*["'`](\/[^"'`\n]*)["'`]\s*,\s*([A-Za-z_$][\w$]*)\b/g, (m, line) => {
    if (routers.has(m[1])) routerMounts.push({ prefix: m[2], symbol: m[3], line });
  });
  matches(/\.route\s*\(\s*["']([^"']+)["']\s*\)\s*\.\s*(get|post|put|patch|delete|all)\s*\(/gi,
    (m, line) => addRoute(m[2].toUpperCase(), m[1], line));
  matches(/\b(\w+)\s*\.\s*(get|post|put|patch|delete|head|options|all)\s*\(\s*["'`]([^"'`\n]+)["'`]/gi, (m, line) => {
    const site = { method: m[2].toUpperCase(), path: m[3], line };
    if (routers.has(m[1])) addRoute(site.method, site.path, line);
    else if (/^(?:https?:\/\/|\/)/i.test(site.path)) addCall(site.method, site.path, line);
  });
  matches(/\b(?:\w+\.)?route\s*\(\s*\{([^}]{1,2000})/g, (m, line) => {
    const method = /\bmethod\s*:\s*['"](\w+)['"]/i.exec(m[1]);
    const route = /\b(?:url|path)\s*:\s*['"]([^'"]+)['"]/.exec(m[1]);
    if (method && route) addRoute(method[1].toUpperCase(), route[1], line);
  });
  matches(/\bpath\s*:\s*['"](\/[^'"\n]*)['"](?=[^}]{0,500}\b(?:component|redirect|children)\s*:)/g,
    (m, line) => addRoute('VIEW', m[1], line));

  // Typed / object-map route tables: `'GET /api/items': ...` or `'POST /orchestrator/api/state': ...`
  const hasServerSignature = /\b(?:IncomingMessage|ServerResponse|createServer|http\.Server|FastifyInstance|Express|Hono|Koa|Routes|RouteParams)\b/.test(code);
  matches(/['"`](GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|ALL)\s+(\/[^'"`\s\n]+)['"`]\s*:/g, (m, line) => {
    if (hasServerSignature || /\b(?:interface|type)\s+\w*(?:Api|Route)\w*\b/.test(code) || /\bconst\s+\w*routes\w*\b/i.test(code)) {
      addRoute(m[1].toUpperCase(), m[2], line);
    }
  }, true);

  // Native node:http / Web Fetch pathname dispatch (e.g. `url.pathname === '/api/foo'` or `pathname.slice('/api/v2/'.length)` + `path === 'desk'`).
  const slicedPrefix = new Map();
  matches(/\b(?:const|let)\s+(\w+)\s*=\s*(?:\w+\.)?pathname\.slice\(\s*['"`](\/[^'"`\n]+)['"`]\.length\s*\)/g, m => {
    slicedPrefix.set(m[1], m[2].replace(/\/+$/, ''));
  });
  matches(/(?:\w+\.)?pathname\s*(?:===|==)\s*['"`](\/[^'"`\n]+)['"`]/g, (m, line) => {
    addRoute('ALL', m[1], line);
  });
  matches(/(?:\w+\.)?pathname\.startsWith\(\s*['"`](\/[^'"`\n]+)['"`]\s*\)/g, (m, line) => {
    if (hasServerSignature) addRoute('ALL', m[1], line);
  });
  if (slicedPrefix.size) {
    for (const [varName, prefix] of slicedPrefix) {
      const eqRe = new RegExp(`\\b${varName}\\s*(?:===|==)\\s*['"\`]([^'"\`\\n]+)['"\`]`, 'g');
      matches(eqRe, (m, line) => {
        const sub = m[1].replace(/^\/+/, '');
        if (sub) addRoute('ALL', `${prefix}/${sub}`, line);
      });
      const swRe = new RegExp(`\\b${varName}\\.startsWith\\(\\s*['"\`]([^'"\`\\n]+)['"\`]\\s*\\)`, 'g');
      matches(swRe, (m, line) => {
        const sub = m[1].replace(/^\/+/, '').replace(/\/+$/, '');
        if (sub) addRoute('ALL', `${prefix}/${sub}/:param`, line);
      });
    }
  }

  // Client HTTP / SSE calls
  matches(/\b(?:fetch|\$fetch|useFetch|axios|apiFetch|request)\s*\(\s*['"`]([^'"`\n]+)['"`](?:\s*,\s*\{([^}]{0,600}))?/g,
    (m, line) => {
      const target = m[1];
      if (!/^(?:https?:\/\/|\/|\$\{[^}]+\}\/)/i.test(target)) return;
      addCall(/\bmethod\s*:\s*['"](\w+)/i.exec(m[2])?.[1].toUpperCase() ?? 'GET', target, line);
    });
  matches(/\bnew\s+EventSource\s*\(\s*['"`]([^'"`\n]+)['"`]/g,
    (m, line) => {
      if (/^(?:https?:\/\/|\/|\$\{[^}]+\}\/)/i.test(m[1])) addCall('GET', m[1], line);
    });

  // Safe declarative scan.httpPrefixes with server/client role disambiguation (no raw RegExp).
  const httpPrefixes = (ctx?.config?.scan?.httpPrefixes ?? []).filter(p => typeof p === 'string' && p.startsWith('/'));
  if (httpPrefixes.length) {
    const serverModules = new Set(ctx?.config?.scan?.httpServerModules ?? []);
    const isServerFile = serverModules.size
      ? serverModules.has(ctx.moduleId)
      : hasServerSignature || routes.length > 0;
    const hasClientHint = /\b(?:fetch|EventSource|axios|request|transport|XMLHttpRequest|sendBeacon)\b/i.test(code);
    for (const match of code.matchAll(/['"`]((?:https?:\/\/[^'"`\s\n]+)?\/[^'"`\s\n]+)['"`]/g)) {
      const rawPath = match[1];
      const matchedPrefix = httpPrefixes.find(prefix => rawPath.startsWith(prefix));
      if (!matchedPrefix) continue;
      const line = lineAt(match.index);
      if (isServerFile) addRoute('ALL', rawPath, line);
      else if (hasClientHint || serverModules.size > 0) addCall('GET', rawPath, line);
    }
  }

  matches(/\blisten\s*\(\s*(?:\{\s*port\s*:\s*)?(\d{2,5})\b/g, (m, line) => listeners.push({ port: +m[1], line }));
  matches(/\b(?:https?:\/\/[^\s'"`/]+:\d{2,5})[^\s'"`]*/g, (m, line) => {
    addCall(undefined, m[0], line);
  }, true);
  matches(/\.(publish|subscribe)\s*\(\s*['"]([^'"]+)['"]/g,
    (m, line) => queues.push({ name: m[2], sends: m[1] === 'publish', line }));
  matches(/\bexport\s+(?:default\s+)?(?:async\s+)?(?:function|class|const|let|interface|type|enum)\s+(\w+)/g,
    (m, line) => exports.push({ name: m[1], file, line }));
  return { imports, routes, calls, listeners, queues, db, exports, routerMounts };
}
