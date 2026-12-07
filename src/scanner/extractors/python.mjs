import { extractSql, lineLocator } from './sql.mjs';

const tokens = /("""|''')[\s\S]*?\1|"(?:\\[\s\S]|[^"\\\n])*"|'(?:\\[\s\S]|[^'\\\n])*'|#[^\n]*/g;

export function extractPython(file, source) {
  const imports = [], routes = [], calls = [], db = [], listeners = [], queues = [], routerMounts = [];
  const lineAt = lineLocator(source);
  const code = source.replace(tokens, (token, triple, offset) => {
    if (token.startsWith('#')) return token.replace(/[^\n]/g, ' ');
    const width = triple ? 3 : 1, value = token.slice(width, -width);
    if (/\b(?:select\s+(?:[\w.]+\s*\(|[\s\S]*?\bfrom)|insert\s+into|update\s+\S+\s+set|delete\s+from|alter\s+table|create\s+(?:or\s+replace\s+)?(?:table|function))/i.test(value)) {
      db.push(...extractSql(value, lineAt(offset)));
    }
    return token;
  });
  // Mask strings for import recognition so a SQL FROM or a docstring cannot create a package edge.
  const bare = code.replace(tokens, token => token.replace(/[^\n]/g, ' '));
  for (const m of bare.matchAll(/^[ \t]*(?:from[ \t]+([.\w]+)[ \t]+import\s+(\([^)]*\)|[^#;\n]+)|import[ \t]+([^#;\n]+))/gm)) {
    for (const part of (m[2] ?? m[3]).replace(/[()]/g, '').split(',')) {
      const entry = /^([\w.*]+)(?:\s+as\s+(\w+))?$/.exec(part.trim());
      if (!entry) continue;
      const [, name, alias] = entry;
      imports.push({ specifier: m[1] ?? name, member: m[1] ? name : undefined, alias: alias ?? name, line: lineAt(m.index) });
    }
  }
  const matches = (pattern, visit, insideString = false) => {
    for (const m of code.matchAll(pattern)) {
      if (insideString || bare[m.index]?.trim()) visit(m, lineAt(m.index));
    }
  };
  const routerPrefixes = new Map();
  matches(/\b(\w+)\s*=\s*(?:APIRouter|Blueprint)\s*\([^)]*?\b(?:prefix|url_prefix)\s*=\s*['"]([^'"]+)['"]/g, m => {
    routerPrefixes.set(m[1], m[2].replace(/\/$/, ''));
  });
  matches(/\b\w+\.(?:include_router|register_blueprint)\s*\(\s*([\w.]+)([^)]*)\)/g, (m, line) => {
    const prefix = /\b(?:prefix|url_prefix)\s*=\s*['"]([^'"]+)['"]/.exec(m[2])?.[1] ?? '';
    routerMounts.push({ prefix, symbol: m[1].split('.')[0], line });
  });
  matches(/\b(?:path|re_path|url)\s*\(\s*r?['"]([^'"]*)['"]\s*,/g,
    (m, line) => routes.push({ method: 'ANY', path: '/' + m[1].replace(/^\^?\/?/, ''), line }));
  matches(/@(?!mock\.|unittest\.mock\.)(\w+)(?:\.\w+)*\.(get|post|put|delete|patch|head|options|route|api_route)\s*\(\s*['"](\/[^'"]*)['"]([^)]*)\)/gi, (m, line) => {
    const prefix = routerPrefixes.get(m[1]) ?? '';
    const fullPath = (prefix + m[3]) || '/';
    const methods = /\bmethods\s*=\s*\[([^\]]*)\]/.exec(m[4]);
    for (const method of methods ? [...methods[1].matchAll(/['"](\w+)['"]/g)].map(x => x[1]) :
      [/route/i.test(m[2]) ? 'GET' : m[2]]) routes.push({ method: method.toUpperCase(), path: fullPath, line });
  });
  matches(/\b(?:__tablename__|db_table|table_name)\s*=\s*['"]([\w.]+)['"]/g,
    (m, line) => db.push({ object: m[1].toLowerCase(), kind: 'table', op: 'define', operation: 'ORM model', line }));
  matches(/\b(?:requests|httpx|session|client|aiohttp)\.(get|post|put|delete|patch|head)\s*\(\s*f?['"]([^'"]+)['"]/gi,
    (m, line) => calls.push({ method: m[1].toUpperCase(), path: m[2], line }));
  matches(/https?:\/\/[^\s"'\/]+:\d{2,5}[^\s"']*/g, (m, line) => {
    if (!calls.some(call => call.path === m[0] && call.line === line)) calls.push({ path: m[0], line });
  }, true);
  matches(/\b(?:uvicorn\.run|\w+\.run)\s*\([^)]{0,800}?\bport\s*=\s*(\d{2,5})\b|\b(?:bind|listen)\s*\(\s*\(\s*['"][^'"]*['"]\s*,\s*(\d{2,5})/g,
    (m, line) => listeners.push({ port: +(m[1] ?? m[2]), line }));
  matches(/\.(send_task|publish|subscribe|rpush|lpush|brpop|blpop)\s*\(\s*['"]([^'"]+)['"]/g,
    (m, line) => queues.push({ name: m[2], sends: ['send_task', 'publish', 'rpush', 'lpush'].includes(m[1]), line }));
  matches(/@(?:\w+\.)?(?:task|shared_task)\s*\([^)]*?\bname\s*=\s*['"]([^'"]+)['"]/g,
    (m, line) => queues.push({ name: m[1], sends: false, line }));
  matches(/(\.apply_async|@(?:\w+\.)?(?:shared_task|task))\s*\([^)]{0,800}?\bqueue\s*=\s*['"]([^'"]+)['"]/g,
    (m, line) => queues.push({ name: m[2], sends: m[1].startsWith('.'), line }));
  const models = new Map(), orm = [];
  let enclosingClass;
  const tablesByLine = new Map(db.filter(fact => fact.operation === 'ORM model').map(fact => [fact.line, fact.object]));
  for (const [i, row] of bare.split('\n').entries()) {
    if (/^[^\s]/.test(row)) enclosingClass = /^class\s+(\w+)/.exec(row)?.[1];
    const table = tablesByLine.get(i + 1);
    if (enclosingClass && table) models.set(enclosingClass, table);
  }
  const writes = new Set(['create', 'update', 'delete', 'insert', 'insert_many', 'bulk_create', 'bulk_update',
    'update_or_create', 'get_or_create', 'replace']);
  for (const m of bare.matchAll(/\b([A-Z]\w*)(?:\.objects)?\.(filter|get|all|exclude|select|create|update|delete|insert|insert_many|bulk_create|bulk_update|update_or_create|get_or_create|replace)\s*\([^\n;]*/g)) {
    const tail = /\)\.(update|delete)\s*\(/.exec(m[0]);
    const operation = tail?.[1] ?? m[2];
    orm.push({ symbol: m[1], op: writes.has(operation) ? 'write' : 'read', operation, line: lineAt(m.index) });
  }
  for (const m of bare.matchAll(/\b(select|query|insert|update|delete)\s*\(\s*([A-Z]\w*)\b/g)) {
    orm.push({ symbol: m[2], op: writes.has(m[1]) ? 'write' : 'read', operation: m[1], line: lineAt(m.index) });
  }
  return { imports, routes, calls, db, listeners, queues, models, orm, exports: [], routerMounts };
}
