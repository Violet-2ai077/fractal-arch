export const SCHEMA_VERSION = 2;

export const NODE_ROLES = Object.freeze([
  'system',
  'domain',
  'process',
  'store',
  'foundation',
  'station',
  'component',
]);

export const NODE_ROLE_SET = new Set(NODE_ROLES);

export const dbOperations = Object.freeze({
  read: 'reads',
  write: 'writes',
  fn: 'functions',
});

export const isInternalRole = role => role === 'station' || role === 'component';
export const isInternalNode = node => Boolean(node && isInternalRole(node.role));
export const isModuleContainer = node => Boolean(node?.moduleId && !isInternalRole(node.role));

/**
 * Authored repository paths (arch.config.json modules/exclude, fractal.json evidenceFiles) are
 * always POSIX-relative. Windows users routinely paste native paths with backslashes, so fold
 * them to one representation before validation instead of failing with a cryptic schema error.
 */
export const toPosixPath = value => String(value ?? '').trim().replace(/\\/g, '/');

export const unique = values => [...new Set(values)];
export const byKey = (values, key) => [...new Map(values.map(value => [key(value), value])).values()];
export const edgeId = (from, to) => from + '->' + to;
export const bayEndpoint = bay => 'db:bay:' + bay;
export const under = (file, root) => root === '.' || file === root || file.startsWith(root + '/');
export const copyLinks = links => (links ?? []).map(link => ({
  ...link,
  from: link.from ? { ...link.from } : { node: '', port: undefined },
  to: link.to ? { ...link.to } : { node: '', port: undefined },
}));

export const emptyDbCounts = () => ({ read: 0, write: 0, fn: 0 });

export function addDbCounts(total, counts) {
  for (const op of Object.keys(total)) total[op] += counts[op] ?? 0;
  return total;
}

export const dbCounts = edge => ({
  read: edge.readCount ?? edge.counts?.read ?? 0,
  write: edge.writeCount ?? edge.counts?.write ?? 0,
  fn: edge.fnCount ?? edge.counts?.fn ?? 0,
});

export function withDatabase(graph = {}, database = graph?.database) {
  if (!database || (graph.dbEdges && graph.dbIndex)) return graph;
  const objects = database.objects ?? [];
  const index = kind => Object.fromEntries(
    objects.filter(object => object.kind === kind).map(object => [object.name, object]),
  );
  const dbIndex = graph.dbIndex ?? { tables: index('table'), functions: index('function') };
  const objectLinks = (database.objectLinks ?? []).map(edge => ({ ...edge, level: 'object' }));
  const bays = new Map();
  for (const edge of objectLinks) {
    const object = dbIndex.tables[edge.to] ?? dbIndex.functions[edge.to];
    const to = bayEndpoint(object?.bay ?? '$external');
    const id = edgeId(edge.from, to);
    if (!bays.has(id)) bays.set(id, { id, from: edge.from, to, level: 'bay', counts: emptyDbCounts() });
    addDbCounts(bays.get(id).counts, dbCounts(edge));
  }
  return { ...graph, dbIndex, dbEdges: graph.dbEdges ?? [...objectLinks, ...bays.values()] };
}

export function portDirection(side, nodeId) {
  return (side === 'from') === (nodeId === '$self') ? 'in' : 'out';
}

export function endpointPort(node, direction, ref) {
  if (!node || typeof ref !== 'string') return undefined;
  const ports = direction === 'in' ? node.inputs : node.outputs;
  const exactId = ports.find(port => port.id === ref);
  if (exactId) return exactId;
  const label = ref.startsWith(direction + ':') ? ref.slice(direction.length + 1) : ref;
  const exactLabels = ports.filter(port => port.label === ref);
  const matches = exactLabels.length || label === ref ? exactLabels : ports.filter(port => port.label === label);
  return matches.length === 1 ? matches[0] : undefined;
}

export function isOverbroadEdgePattern(pattern) {
  if (typeof pattern !== 'string') return false;
  const trimmed = pattern.trim();
  if (!trimmed.includes('*')) return false;
  const arrow = trimmed.indexOf('->');
  if (arrow === -1) return trimmed.replace(/\*/g, '').length === 0;
  const left = trimmed.slice(0, arrow).replace(/\*/g, '').trim();
  const right = trimmed.slice(arrow + 2).replace(/^db:bay:/, '').replace(/\*/g, '').trim();
  return left.length === 0 && right.length === 0;
}

export function matchEdgePatterns(entries, { allowOverbroad = false } = {}) {
  const usable = (entries ?? []).filter(edge => typeof edge === 'string' && edge && (allowOverbroad || !isOverbroadEdgePattern(edge)));
  const exact = new Set(usable);
  const patterns = usable.filter(edge => edge.includes('*')).map(edge =>
    new RegExp('^' + edge.split('*').map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$'));
  return id => exact.has(id) || patterns.some(pattern => pattern.test(id));
}

export function runtimeObservations(edge) {
  if (edge.runtimeCount !== undefined) return edge.runtimeCount;
  if (edge.typeOnly || !['import', 'package-import', 'http', 'queue', 'shared-db', 'database'].includes(edge.kind)) return 0;
  return edge.count ?? (edge.samples?.length || (edge.file && edge.line ? 1 : 0));
}

export function buildModuleOwnerLookup(config = {}) {
  const prefixes = (config.modules ?? [])
    .flatMap(module => (module.paths ?? []).map(dir => [String(dir).replace(/\/$/, '') || '.', module.id]))
    .sort(([a], [b]) => (b === '.' ? 0 : b.length) - (a === '.' ? 0 : a.length));
  return file => {
    const clean = typeof file === 'string' ? file.replace(/\/$/, '') : '';
    if (!clean) return null;
    return prefixes.find(([dir]) => under(clean, dir))?.[1] ?? null;
  };
}
