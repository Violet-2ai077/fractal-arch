// Keep project paths relative so a generated configuration can travel with the source.
export function scaffoldConfig(discovered, options = {}) {
  return {
    projectName: options.projectName ?? discovered.projectName ?? discovered.name,
    rootId: options.rootId ?? discovered.rootId ?? discovered.id ?? 'system',
    modules: discovered.modules.map(({ path, name, ...module }) => ({
      ...module, label: module.label ?? name ?? module.id, paths: module.paths ?? [path ?? '.'],
    })),
    ignore: options.ignore ?? discovered.ignore ?? [],
  };
}

function roleFor(module, scan) {
  if (module.role) return module.role;
  const words = [module.id, module.label, ...(module.paths ?? [])].join(' ');
  if (/(?:^|[\s/_-])(?:db|sql|database|schemas?|migrations?)(?=$|[\s/_-])/i.test(words) ||
      (scan?.files?.length && scan.files.every(file => file.endsWith('.sql')))) return 'store';
  if (/(?:^|[\s/_-])(?:shared|common|libs?|libraries|packaging|pack|tools?|tooling|sdk)(?=$|[\s/_-])/i.test(words) ||
      scan?.library) return 'foundation';
  return 'process';
}

const port = (id, label, medium) => ({ id, label, medium });
const endpoint = (node, port) => ({ node, port });
const link = (id, from, to, label, medium) => ({ id, from, to, label, medium, kind: 'primary' });

export function scaffoldFractalSpec({ graph = {}, config = {}, projectName, rootId = config.rootId ?? graph.rootId ?? 'system' }) {
  const modules = [...(config.modules ?? graph.nodes ?? [])].sort((a, b) => a.id.localeCompare(b.id));
  const scans = new Map((graph.nodes ?? []).map(node => [node.id, node]));
  const nodes = Object.create(null);
  const root = nodes[rootId] = {
    name: projectName ?? config.projectName ?? graph.projectName ?? rootId, role: 'system',
    children: [], inputs: [], outputs: [], links: [],
  };
  const units = new Map();
  const vacant = id => { while (Object.hasOwn(nodes, id) || id === '$self') id = '_' + id; return id; };
  for (const module of modules) {
    const scan = scans.get(module.id);
    const id = vacant('unit:' + module.id);
    const role = roleFor(module, scan);
    const unit = nodes[id] = {
      name: module.label ?? module.name ?? module.id, role, moduleId: module.id,
      inputs: [], outputs: [], children: [], links: [],
      ...(module.tier !== undefined && { tier: module.tier }),
      ...((role === 'store' || scan?.definesDbObjects) && { dbBay: module.id }),
    };
    const impl = vacant('source:' + module.id);
    nodes[impl] = { name: 'Implementation', role: 'process', inputs: [], outputs: [],
      evidenceFiles: [...new Set([...(scan?.surfaces?.routes ?? []).map(route => route.file), ...(scan?.evidenceFiles ?? scan?.files ?? [])])]
        .filter(Boolean).slice(0, 24) };
    unit.children.push(impl);
    root.children.push(id);
    units.set(module.id, { id, unit, impl });
  }

  // An implementation leaf is opaque. Its external ports do not imply internal causality.
  function wire(moduleId, direction, key, label, medium) {
    const { id, unit, impl } = units.get(moduleId);
    const field = direction === 'in' ? 'inputs' : 'outputs';
    const item = port(direction + ':' + key, label, medium);
    unit[field].push(item);
    nodes[impl][field].push({ ...item });
    const self = endpoint('$self', item.id), child = endpoint(impl, item.id);
    unit.links.push(link(item.id, direction === 'in' ? self : child, direction === 'in' ? child : self, label, medium));
    return endpoint(id, item.id);
  }
  const incoming = new Set(), outgoing = new Set();
  const edges = [...(graph.edges ?? [])].sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
  for (const edge of edges) {
    if (edge.from === edge.to || !units.has(edge.from) || !units.has(edge.to)) continue;
    for (const medium of Object.keys(edge.kinds ?? { [edge.medium ?? edge.kind ?? 'import']: 1 }).sort()) {
      const key = 'edge:' + root.links.length;
      const label = edge.from + ' → ' + edge.to;
      root.links.push({ ...link(key, wire(edge.from, 'out', key, label, medium),
        wire(edge.to, 'in', key, label, medium), label, medium), coveredEdges: [edge.from + '->' + edge.to] });
    }
    incoming.add(edge.to);
    outgoing.add(edge.from);
  }
  for (const module of modules) {
    const scan = scans.get(module.id);
    const route = scan?.surfaces?.routes?.[0];
    for (const direction of ['in', 'out']) {
      const isInput = direction === 'in';
      const entry = scan?.files?.some(file => /(?:^|\/)(?:main|index|__main__)\.\w+$/.test(file));
      const external = !isInput && scan?.externalHttp;
      if (!route && !external && (isInput ? incoming.has(module.id) && !entry : outgoing.has(module.id))) continue;
      const medium = route || external ? 'http' : 'contract';
      const label = route ? (isInput ? route.method + ' ' + route.path : module.id + ' response')
        : module.id + (external ? ' outbound HTTP' : isInput ? ' entry' : ' output');
      const item = port(direction + ':' + module.id, label, medium);
      const ref = wire(module.id, direction, 'boundary', label, medium);
      const self = endpoint('$self', item.id);
      root[isInput ? 'inputs' : 'outputs'].push(item);
      root.links.push(link(item.id, isInput ? self : ref, isInput ? ref : self, label, medium));
    }
  }
  return { rootId, scaffolded: true, nodes, concepts: [] };
}
