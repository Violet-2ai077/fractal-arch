// Map regex offsets back to source lines without repeatedly scanning a whole file.
export function lineLocator(text) {
  const starts = [0];
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
  return offset => {
    let lo = 0, hi = starts.length;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >>> 1;
      if (starts[mid] <= offset) lo = mid;
      else hi = mid;
    }
    return lo + 1;
  };
}

const identifier = '(?:"[^"\n]+"|`[^`\n]+`|\\[[^\\]\n]+\\]|[a-z_][\\w$]*)';
const qualified = identifier + '(?:\\s*\\.\\s*' + identifier + '){0,2}';
const operations = new RegExp(
  '\\b(CREATE\\s+(?:OR\\s+REPLACE\\s+)?(?:TEMP(?:ORARY)?\\s+)?(?:TABLE|FUNCTION)|ALTER\\s+TABLE|INSERT\\s+(?:OR\\s+\\w+\\s+)?INTO|DELETE\\s+FROM|FROM|JOIN)\\s+(?:IF\\s+NOT\\s+EXISTS\\s+|IF\\s+EXISTS\\s+|ONLY\\s+)?(' + qualified + ')' +
  '|\\b(UPDATE)\\s+(?:OR\\s+\\w+\\s+)?(' + qualified + ')(?=\\s+(?:(?:AS\\s+)?[a-z_][\\w$]*\\s+)?SET\\b)',
  'gi',
);
const blank = match => match.replace(/[^\n]/g, ' ');

const SQL_NON_OBJECTS = new Set([
  'sqlite_master', 'sqlite_schema', 'sqlite_temp_master', 'sqlite_temp_schema', 'sqlite_sequence',
  'information_schema', 'pg_catalog', 'dual', 'excluded', 'new', 'old',
  'set', 'values', 'where', 'select', 'from', 'join', 'into', 'table', 'index', 'view', 'trigger',
  'null', 'true', 'false', 'default', 'primary', 'key', 'exists', 'not', 'case', 'when', 'then',
  'else', 'end', 'and', 'or', 'as', 'on', 'by', 'in', 'is', 'the', 'a', 'an', 'this', 'that',
  'json_each', 'json_tree', 'unnest', 'generate_series',
]);

function isIgnoredSqlObject(object) {
  const parts = object.split('.');
  const leaf = parts.at(-1);
  if (SQL_NON_OBJECTS.has(object) || SQL_NON_OBJECTS.has(leaf)) return true;
  if (parts.length > 1 && (parts[0] === 'information_schema' || parts[0] === 'pg_catalog' || parts[0] === 'sys')) return true;
  return false;
}

export function extractSql(text, startLine = 1) {
  const sql = text.replace(/--[^\n]*|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'/g, blank);
  const lineAt = lineLocator(sql);
  const facts = [];
  const localNames = new Set([...sql.matchAll(/(?:\bWITH(?:\s+RECURSIVE)?|,)\s*([\w]+)\s+AS\s*\(/gi)].map(m => m[1].toLowerCase()));
  for (const match of sql.matchAll(operations)) {
    const rawOp = match[1] ?? match[3];
    const rawObj = match[2] ?? match[4];
    const operation = rawOp.toUpperCase().replace(/\s+/g, ' ');
    const object = rawObj.replace(/["`[\]\s]/g, '').toLowerCase();
    if (!object || isIgnoredSqlObject(object)) continue;
    const definition = operation.startsWith('CREATE');
    const read = ['FROM', 'JOIN'].includes(operation);
    if (read && localNames.has(object)) continue;
    const functionCall = read && /^\s*\(/.test(sql.slice(match.index + match[0].length));
    facts.push({ object, kind: functionCall || operation.endsWith('FUNCTION') ? 'function' : 'table',
      op: definition ? 'define' : functionCall ? 'fn' : read ? 'read' : 'write',
      operation, line: startLine + lineAt(match.index) - 1 });
  }
  const calls = new RegExp('\\b(SELECT|CALL)\\s+(' + qualified + ')\\s*\\(', 'gi');
  for (const match of sql.matchAll(calls)) {
    const object = match[2].replace(/["`[\]\s]/g, '').toLowerCase();
    if (!object || isIgnoredSqlObject(object)) continue;
    facts.push({ object, kind: 'function', op: 'fn',
      knownOnly: match[1].toUpperCase() === 'SELECT', operation: match[1].toUpperCase(), line: startLine + lineAt(match.index) - 1 });
  }
  return facts;
}

export function databaseSummary(records) {
  const objects = new Map(), edges = new Map(), summaries = new Map(), fileSummaries = new Map();
  const counts = () => ({ read: 0, write: 0, fn: 0 });
  const fileCounts = () => ({ read: 0, write: 0, fn: 0, defines: 0 });
  const objectKey = fact => fact.kind + ':' + fact.object;
  for (const { file, moduleId, facts } of records) {
    for (const fact of facts) {
      if (fact.op !== 'define') continue;
      if (!fileSummaries.has(file)) fileSummaries.set(file, fileCounts());
      fileSummaries.get(file).defines++;
      const previous = objects.get(objectKey(fact));
      if (previous && (previous.definedIn.endsWith('.sql') || !file.endsWith('.sql'))) continue;
      objects.set(objectKey(fact), { name: fact.object, kind: fact.kind, bay: moduleId,
        definedIn: file, definedLine: fact.line, references: Object.create(null) });
    }
  }
  // Resolve an unqualified name only when one schema supplies that object.
  const shorthand = new Map();
  for (const entry of objects.values()) {
    const key = entry.kind + ':' + entry.name.split('.').at(-1);
    shorthand.set(key, shorthand.has(key) ? null : entry);
  }
  function record(edge, sample) {
    edge.counts[sample.op]++;
    edge.count++;
    const samples = edge.samplesByKind[sample.op] ??= [];
    if (samples.length < 8) samples.push(sample);
  }
  for (const { file, moduleId, facts } of records) for (const fact of facts) {
    if (fact.op === 'define') continue;
    const key = objectKey(fact);
    let entry = objects.get(key) ?? (!fact.object.includes('.') && shorthand.get(key));
    if (!entry && fact.knownOnly) continue;
    if (!entry) {
      entry = { name: fact.object, kind: fact.kind, bay: null, references: Object.create(null) };
      objects.set(key, entry);
    }
    const sample = { file, line: fact.line, op: fact.op, operation: fact.operation, object: entry.name };
    const newRef = () => ({ counts: counts(), count: 0, samplesByKind: {} });
    record(entry.references[moduleId] ??= newRef(), sample);
    for (const [level, to] of [['object', entry.name], ['bay', 'db:bay:' + (entry.bay ?? '$external')]]) {
      const id = moduleId + '->' + to;
      if (!edges.has(id)) edges.set(id, { id, from: moduleId, to, level, kind: 'db', ...newRef() });
      record(edges.get(id), sample);
    }
    if (!summaries.has(moduleId)) summaries.set(moduleId, counts());
    summaries.get(moduleId)[fact.op]++;
    if (!fileSummaries.has(file)) fileSummaries.set(file, fileCounts());
    fileSummaries.get(file)[fact.op]++;
  }
  const dbEdges = [...edges.values()];
  const values = [...objects.values()].sort((a, b) => a.name.localeCompare(b.name));
  const index = kind => Object.fromEntries(values.filter(o => o.kind === kind).map(o => [o.name, o]));
  return { dbEdges, dbIndex: { tables: index('table'), functions: index('function') },
    database: { objects: values, objectLinks: dbEdges.filter(edge => edge.level === 'object'),
      moduleSummaries: Object.fromEntries(summaries), fileSummaries: Object.fromEntries(fileSummaries) } };
}
