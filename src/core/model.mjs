import fs from 'node:fs';
import path from 'node:path';
import { scaffoldFractalSpec } from './scaffold.mjs';
export { tracePortPath } from './layout.mjs';

const unique = values => [...new Set(values)];
const byKey = (values, key) => [...new Map(values.map(value => [key(value), value])).values()];
const edgeId = (from, to) => from + '->' + to;
const stationId = (moduleId, id) => 'st:' + moduleId + ':' + id;
const under = (file, root) => file === root || file.startsWith(root + '/');
const copyLinks = links => links.map(link => ({ ...link, from: { ...link.from }, to: { ...link.to } }));
const routeKey = route => route.method + ' ' + route.path;
const routeEvidenceKey = route => JSON.stringify([routeKey(route), route.file, route.line]);
const routeEvidence = ({ method, path, file, line }) => ({
  method, path, file, ...(line !== undefined && { line }),
});
const measurement = () => ({
  files: [], unknownFiles: 0, dirtyFiles: [], routes: [], unknownRoutes: 0, exports: [],
  dbReadCount: 0, dbWriteCount: 0, dbFnCount: 0, dbObjects: [], dbReceived: emptyDbCounts(),
});
const emptyDbCounts = () => ({ read: 0, write: 0, fn: 0 });
const emptyStatus = () => ({
  state: 'clean', dirty: false, stale: false, dirtyStations: [], affectedFlows: [],
  brokenEvidence: [], uncoveredAddedFiles: [], violations: [],
});
const statusLists = ['dirtyStations', 'affectedFlows', 'brokenEvidence', 'uncoveredAddedFiles', 'violations'];

function makeNode(definition, level, parentId) {
  const {
    id, role, name, subtitle = '', summary = '', why = '', owns = [], invariants = [],
    moduleId = null, dbBay = null, stage = null, inputs = [], outputs = [], children = [],
    links = [], flows = [], evidenceFiles = [], portMappings = [],
  } = definition;
  return {
    id, level, parentId, role, name, subtitle, summary, why, owns, invariants, moduleId, dbBay, stage, tier: definition.tier ?? null, layout: definition.layout ?? null,
    inputs: inputs.map(port => ({ ...port, direction: 'in' })),
    outputs: outputs.map(port => ({ ...port, direction: 'out' })),
    children: [...children], links: copyLinks(links), portMappings,
    flows,
    evidenceFiles: Array.isArray(evidenceFiles) ? evidenceFiles.filter(file => typeof file === 'string' && file) : [],
    metrics: {}, status: emptyStatus(),
  };
}

function blueprintPorts(ports, direction) {
  return ports.map(({ label, kind, protocol, detail, source, target }, index) => ({
    id: direction + ':' + index, label, medium: kind, detail,
    ...(protocol && { protocol }),
    ...((source ?? target) && { counterpart: source ?? target }),
  }));
}

function endpointPort(node, direction, ref) {
  if (!node || typeof ref !== 'string') return undefined;
  const ports = direction === 'in' ? node.inputs : node.outputs;
  const exactId = ports.find(port => port.id === ref);
  if (exactId) return exactId;
  const label = ref.startsWith(direction + ':') ? ref.slice(direction.length + 1) : ref;
  const exactLabels = ports.filter(port => port.label === ref);
  const matches = exactLabels.length || label === ref ? exactLabels : ports.filter(port => port.label === label);
  return matches.length === 1 ? matches[0] : undefined;
}

function blueprintNodes(blueprint, id, parentId, level, config, catalog, supplement) {
  const { moduleId } = blueprint;
  const role = supplement.role ?? 'process';
  const stations = [...(blueprint.stations ?? []), ...(supplement.extraStations ?? [])].sort((a, b) => a.order - b.order).map(station => makeNode({
    id: stationId(moduleId, station.id), role: 'station', moduleId, stage: station.stage,
    name: station.name, subtitle: station.id, summary: station.role, why: station.why,
    owns: station.owns, invariants: station.invariants,
    inputs: [...(station.inputs ?? [{ id: 'in:0', label: station.inputDesc, medium: 'contract' }]),
      ...(supplement.stationPorts?.[station.id]?.extraInputs ?? [])],
    outputs: [...(station.outputs ?? [{ id: 'out:0', label: station.outputDesc, medium: 'contract' }]),
      ...(supplement.stationPorts?.[station.id]?.extraOutputs ?? [])],
    portMappings: supplement.stationPorts?.[station.id]?.portMappings ?? station.portMappings,
    evidenceFiles: station.evidenceFiles,
  }, level + 1, id));
  const node = makeNode({
    id, role, moduleId, tier: supplement.tier, layout: supplement.layout, name: blueprint.title, summary: blueprint.summary, why: blueprint.whyDesignedThisWay,
    subtitle: supplement.subtitle ?? config.paths?.slice(0, 2).join(' · '),
    owns: catalog.owns, invariants: catalog.invariants,
    inputs: blueprintPorts([...(blueprint.inputs ?? []), ...(supplement.extraInputs ?? [])], 'in'),
    outputs: blueprintPorts([...(blueprint.outputs ?? []), ...(supplement.extraOutputs ?? [])], 'out'),
    children: stations.map(station => station.id),
    evidenceFiles: unique(stations.flatMap(station => station.evidenceFiles)),
  }, level, parentId);
  const linksByEndpoints = new Map();
  function addLink(from, to, label, medium) {
    const key = JSON.stringify([from.node, from.port, to.node, to.port]);
    if (!linksByEndpoints.has(key)) {
      const link = { id: 'step:' + (linksByEndpoints.size + 1), from, to, label, medium, kind: 'primary' };
      linksByEndpoints.set(key, link);
    }
    return linksByEndpoints.get(key).id;
  }
  node.flows = [...(blueprint.flows ?? []), ...(supplement.extraFlows ?? [])].map(flow => {
    const input = endpointPort(node, 'in', flow.inputPort);
    const output = endpointPort(node, 'out', flow.outputPort);
    let from = { node: '$self', port: input?.id ?? flow.inputPort };
    const steps = flow.steps.map((step, index) => {
      const nodeId = stationId(moduleId, step.stationId);
      const linkId = addLink(from, { node: nodeId, port: 'in:0' }, step.packetLabel,
        index === 0 ? input?.medium ?? 'contract' : 'contract');
      from = { node: nodeId, port: 'out:0' };
      return { order: index + 1, nodeId, linkId, packet: step.packetLabel, action: step.action };
    });
    const outputLinkId = addLink(from, { node: '$self', port: output?.id ?? flow.outputPort },
      output?.label ?? flow.outputPort, output?.medium ?? 'contract');
    return {
      id: flow.id, name: flow.name, summary: flow.description, steps, outputLinkId,
      ...(flow.touchesDb && { touchesDb: flow.touchesDb }),
      evidenceFiles: flow.evidenceFiles ?? unique(steps.flatMap(step =>
        stations.find(station => station.id === step.nodeId)?.evidenceFiles ?? [])),
    };
  });
  node.links = [...linksByEndpoints.values(), ...copyLinks(supplement.links ?? [])];
  return [node, ...stations];
}

function databaseObjects(index) {
  return ['tables', 'functions'].flatMap(group => Object.entries(index[group] ?? {}).map(([name, object]) => {
    const refs = Object.values(object.references ?? {});
    const ops = ['read', 'write', 'fn'].filter(op => refs.some(ref => ref.counts?.[op] > 0));
    return {
      name, kind: object.kind ?? (group === 'tables' ? 'table' : 'function'), ops,
      bay: object.bay, file: object.definedIn, line: object.definedLine,
      weight: refs.reduce((sum, ref) => sum + (ref.count ?? 0), 0),
    };
  })).sort((a, b) => b.weight - a.weight || a.name.localeCompare(b.name));
}

const normalizeBay = target => target?.replace(/^pg:/, 'db:bay:');
const dbCounts = edge => ({
  read: edge.readCount ?? edge.counts?.read ?? 0,
  write: edge.writeCount ?? edge.counts?.write ?? 0,
  fn: edge.fnCount ?? edge.counts?.fn ?? 0,
});
// Accept both object-level scanner facts and the prototype's indexed SQL projections.
export function withDatabase(graph, database = graph.database) {
  if (!database || (graph.dbEdges && graph.dbIndex)) return graph;
  const objects = database.objects ?? [];
  const index = kind => Object.fromEntries(objects.filter(object => object.kind === kind)
    .map(object => [object.name, object]));
  const dbIndex = graph.dbIndex ?? { tables: index('table'), functions: index('function') };
  const objectLinks = (database.objectLinks ?? []).map(edge => ({ ...edge, level: 'object' }));
  const bays = new Map();
  for (const edge of objectLinks) {
    const object = dbIndex.tables[edge.to] ?? dbIndex.functions[edge.to];
    const to = 'db:bay:' + (object?.bay ?? '$external');
    const id = edgeId(edge.from, to);
    if (!bays.has(id)) bays.set(id, { id, from: edge.from, to, level: 'bay', counts: emptyDbCounts() });
    addDbCounts(bays.get(id).counts, dbCounts(edge));
  }
  return { ...graph, dbIndex, dbEdges: graph.dbEdges ?? [...objectLinks, ...bays.values()] };
}

function addDbCounts(total, counts) {
  for (const op of Object.keys(total)) total[op] += counts[op];
  return total;
}

function dbTouches(edges) {
  const initiated = new Map(), received = new Map(), seen = new Set();
  for (const edge of edges) {
    // Bay and object edges are alternate projections of the same SQL sites.
    if (edge.level === 'object') continue;
    const target = normalizeBay(edge.to);
    const id = edgeId(edge.from, target);
    if (seen.has(id)) continue;
    seen.add(id);
    const counts = dbCounts(edge);
    initiated.set(edge.from, addDbCounts(initiated.get(edge.from) ?? emptyDbCounts(), counts));
    if (target?.startsWith('db:bay:')) {
      const bay = target.slice('db:bay:'.length);
      received.set(bay, addDbCounts(received.get(bay) ?? emptyDbCounts(), counts));
    }
  }
  return { initiated, received };
}

function matchesEvidence(file, evidence, directories) {
  return evidence.some(item => {
    const evidencePath = item.replace(/\/$/, '');
    return file === evidencePath || directories.has(evidencePath) && under(file, evidencePath);
  });
}

function topObjects(objects) {
  const representatives = new Map();
  for (const object of objects) {
    if (!representatives.has(object.kind)) representatives.set(object.kind, object);
  }
  const examples = new Set(representatives.values());
  const other = objects.filter(object => !examples.has(object)).slice(0, Math.max(0, 12 - examples.size));
  for (const object of other) examples.add(object);
  return objects.filter(object => examples.has(object));
}

function rollUp(node, facts, children) {
  const entries = [facts, ...children];
  const files = unique(entries.flatMap(value => value.files));
  const dirtyFiles = unique(entries.flatMap(value => value.dirtyFiles)).sort();
  const routes = byKey(entries.flatMap(value => value.routes), routeEvidenceKey);
  const exports = byKey(entries.flatMap(value => value.exports),
    symbol => JSON.stringify([symbol.entry, symbol.file, symbol.name]));
  const dbObjects = byKey(entries.flatMap(value => value.dbObjects), object => object.kind + ':' + object.name)
    .sort((a, b) => b.weight - a.weight || a.name.localeCompare(b.name));
  const sum = key => entries.reduce((total, value) => total + value[key], 0);
  const unknownFiles = sum('unknownFiles');
  const unknownRoutes = sum('unknownRoutes');
  const dbReadCount = sum('dbReadCount');
  const dbWriteCount = sum('dbWriteCount');
  const dbFnCount = sum('dbFnCount');
  const dbReceived = entries.reduce((total, value) => addDbCounts(total, value.dbReceived), emptyDbCounts());
  node.metrics = {
    fileCount: files.length + unknownFiles, dirtyFileCount: dirtyFiles.length,
    routeCount: new Set(routes.map(routeKey)).size + unknownRoutes, exportCount: exports.length,
    dbReadCount, dbWriteCount, dbFnCount, dbTableCount: dbObjects.filter(object => object.kind === 'table').length,
    dbInitiated: node.role === 'store' ? null : { read: dbReadCount, write: dbWriteCount, fn: dbFnCount },
    dbReceived,
    dirtyFiles, routes, topDbObjects: topObjects(dbObjects).map(({ name, kind, ops }) => ({ name, kind, ops })),
  };
  return { files, unknownFiles, dirtyFiles, routes, unknownRoutes, exports, dbReadCount, dbWriteCount, dbFnCount, dbObjects, dbReceived };
}

function rollUpStatus(node, children) {
  const own = node.status;
  for (const key of statusLists) {
    own[key] = byKey([...own[key], ...children.flatMap(child => child.status[key])], value => JSON.stringify(value));
  }
  own.dirty ||= node.metrics.dirtyFileCount > 0 || children.some(child => child.status.dirty);
  own.stale ||= children.some(child => child.status.stale);
  own.state = own.violations.length ? 'violation' : own.stale ? 'stale' : own.dirty ? 'changed' : 'clean';
}

/**
 * Compile a spec with {rootId, nodes, moduleSupplements, truth, concepts}. Spec nodes use
 * the same ports/links as the result, and refer to blueprint children by mod:<id>.
 * truth.ignoreRuntimeFrom lists module ids for repository-only tooling.
 */
export function compileFractalModel({
  archDir, projectRoot, spec, config = {}, catalog = {}, graph = {}, subgraphs = {}, interiors = {}, diff = {}, delta = null,
  blueprintStatus = {}, blueprints = [], database = graph.database,
}) {
  graph = withDatabase(graph, database);
  const nodes = Object.create(null);
  const errors = [];
  const configured = new Map((config.modules ?? []).map(module => [module.id, module]));
  const authored = new Map(Object.entries(spec.nodes ?? {}));
  const blueprintsByNode = new Map((Array.isArray(blueprints) ? blueprints : Object.values(blueprints))
    .filter(blueprint => blueprint.moduleId).map(blueprint => ['mod:' + blueprint.moduleId, blueprint]));
  const rootId = spec.rootId;
  function add(node) {
    if (Object.hasOwn(nodes, node.id)) {
      errors.push({ code: 'duplicate_node', nodeId: node.id });
      return false;
    }
    nodes[node.id] = node;
    return true;
  }
  function visit(id, level, parentId) {
    const definition = authored.get(id);
    const blueprint = blueprintsByNode.get(id);
    if (blueprint) {
      const { moduleId } = blueprint;
      const workshop = blueprintNodes(blueprint, id, parentId, level, configured.get(moduleId) ?? {},
        catalog.modules?.[moduleId] ?? {}, spec.moduleSupplements?.[moduleId] ?? {});
      if (add(workshop[0])) for (const station of workshop.slice(1)) add(station);
    } else if (definition) {
      const node = makeNode({ ...definition, id }, level, parentId);
      if (add(node)) for (const child of node.children) visit(child, level + 1, id);
    }
  }
  visit(rootId, 0, null);
  for (const id of authored.keys()) {
    if (!nodes[id]) errors.push({ code: 'unreachable_node', nodeId: id });
  }
  for (const node of Object.values(nodes)) {
    for (const link of node.links) {
      for (const side of ['from', 'to']) {
        const endpoint = link[side];
        const target = endpoint.node === '$self' ? node : nodes[endpoint.node];
        const direction = portDirection(side, endpoint.node);
        const port = endpointPort(target, direction, endpoint.port);
        if (port) endpoint.port = port.id;
      }
    }
  }

  const model = {
    rootId, nodes, archDir, projectRoot, scaffolded: spec.scaffolded === true, diff, delta, commit: graph.commit ?? null,
    truth: spec.truth ?? {},
  };
  attachFacts(model, { graph, subgraphs, interiors, diff, blueprintStatus });
  model.validation = validateFractalModel(model, { graph, config, blueprintStatus });
  model.validation.errors.unshift(...errors);
  model.validation.ok = model.validation.errors.length === 0;
  model.validation.summary.errors = model.validation.errors.length;
  attachEpistemic(nodes, graph, subgraphs, interiors);
  attachCognition(model);
  model.concepts = indexConcepts(nodes, spec.concepts);
  return model;
}

function attachFacts(model, { graph, subgraphs, interiors, diff, blueprintStatus }) {
  const scans = new Map((graph.nodes ?? []).map(node => [node.id, node]));
  const objects = databaseObjects(graph.dbIndex ?? {});
  const touches = dbTouches(graph.dbEdges ?? []);
  const dirtyModules = new Set(diff.dirtyModules ?? []);
  const violations = graph.violations ?? [];
  const modules = new Map();
  const owners = new Map();
  for (const node of Object.values(model.nodes)) {
    if (!node.moduleId || node.role === 'station') continue;
    const scan = scans.get(node.moduleId);
    const files = unique([...(scan?.files ?? []), ...(subgraphs[node.moduleId]?.nodes ?? []).flatMap(part => part.files ?? [])]);
    const dirty = scan?.dirtyFiles ?? [];
    const routes = (scan?.surfaces?.routes ?? []).map(routeEvidence);
    for (const file of files) owners.set(file, node.moduleId);
    modules.set(node.moduleId, {
      scan, files, dirty, routes, exports: scan?.surfaces?.exports ?? [],
      directories: new Set([...files, ...dirty].flatMap(file => {
        const parts = file.split('/');
        return parts.slice(1).map((_, index) => parts.slice(0, index + 1).join('/'));
      })),
    });
  }
  // A registrar can show a route omitted from its defining module's capped sample.
  for (const { scan } of modules.values()) {
    for (const route of scan?.surfaces?.routes ?? []) {
      if (route.registeredIn) modules.get(owners.get(route.file))?.routes.push(routeEvidence(route));
    }
  }
  const aggregates = new Map();
  for (const node of Object.values(model.nodes).sort((a, b) => b.level - a.level)) {
    const facts = measurement();
    const module = modules.get(node.moduleId);
    const blueprint = blueprintStatus.modules?.[node.moduleId];
    if (module) {
      const { scan, files, dirty, routes, exports, directories } = module;
      if (node.role === 'station') {
        const match = file => typeof file === 'string' && matchesEvidence(file, node.evidenceFiles, directories);
        const localId = node.id.slice(stationId(node.moduleId, '').length);
        facts.files = files.filter(match);
        facts.dirtyFiles = dirty.filter(match);
        facts.routes = routes.filter(route => match(route.file));
        facts.exports = exports.filter(symbol => match(symbol.file) || match(symbol.entry));
        attachBlueprintStatus(node, blueprint, localId, model.nodes[node.parentId]?.flows ?? []);
      } else {
        const sql = touches.initiated.get(node.moduleId) ?? emptyDbCounts();
        Object.assign(facts, {
          files, unknownFiles: Math.max(0, (scan?.fileCount ?? 0) - files.length),
          dirtyFiles: dirty, routes,
          unknownRoutes: Math.max(0, (scan?.surfaces?.routeCount ?? 0) - new Set(routes.map(routeKey)).size),
          exports, dbReadCount: sql.read, dbWriteCount: sql.write, dbFnCount: sql.fn,
        });
        node.status.dirty = dirtyModules.has(node.moduleId);
        node.status.violations = violations.filter(violation => violation.edge.split('->').includes(node.moduleId))
          .map(({ edge, reason }) => ({ edge, reason }));
        attachBlueprintStatus(node, blueprint);
      }
    }
    if (node.dbBay) {
      facts.dbReceived = touches.received.get(node.dbBay) ?? emptyDbCounts();
      facts.dbObjects = objects.filter(object => object.bay === node.dbBay);
      facts.files = unique([...facts.files, ...facts.dbObjects.map(object => object.file).filter(Boolean)]);
      const definingFiles = topObjects(facts.dbObjects).map(object => object.file);
      node.evidenceFiles = unique([...node.evidenceFiles, ...definingFiles.filter(Boolean)]);
    }
    if (node.id === model.rootId) {
      node.status.violations = violations.map(({ edge, reason }) => ({ edge, reason }));
      node.status.dirty = diff.status === 'changed';
    }
    const authoredStatus = blueprintStatus.nodes?.[node.id];
    if (authoredStatus) {
      node.status.stale ||= authoredStatus.stale;
      node.status.dirty ||= authoredStatus.dirty;
      node.status.brokenEvidence.push(...(authoredStatus.brokenEvidence ?? []));
    }
    const children = node.children.map(id => model.nodes[id])
      .filter(child => child?.parentId === node.id && aggregates.has(child.id));
    const childFacts = children.map(child => aggregates.get(child.id));
    // Station file/route/export facts are projections of the authoritative module surface.
    aggregates.set(node.id, rollUp(node, facts, module ? [] : childFacts));
    rollUpStatus(node, children);
  }
  const bayNodes = new Map(Object.values(model.nodes).filter(node => node.dbBay).map(node => [node.dbBay, node.id]));
  const moduleNodes = new Map(Object.values(model.nodes).filter(node => node.moduleId && node.role !== 'station')
    .map(node => [node.moduleId, node.id]));
  const routes = new Map();
  for (const [moduleId, surface] of modules) {
    for (const route of surface.routes) {
      const owner = owners.get(route.file) ?? moduleId;
      routes.set(JSON.stringify([routeKey(route), route.file]), { ...route, moduleId: owner, nodeId: moduleNodes.get(owner), line: route.line ?? null });
    }
  }
  // The object graph only samples routes. Interiors retain every extracted method/path by source file.
  for (const [moduleId, interior] of Object.entries(interiors)) {
    for (const { file, routes: registered = [] } of interior.nodes ?? []) for (const key of registered) {
      const split = key.indexOf(' ');
      const identity = JSON.stringify([key, file]);
      if (split < 1 || routes.has(identity)) continue;
      routes.set(identity, { method: key.slice(0, split), path: key.slice(split + 1), file, line: null,
        moduleId, nodeId: moduleNodes.get(moduleId) });
    }
  }
  model.searchIndex = {
    dbObjects: objects.map(({ name, kind, bay, file, line }) =>
      ({ name, kind, bay, nodeId: bayNodes.get(bay) ?? null, file, line: line ?? null })),
    routes: [...routes.values()],
  };
}

function attachBlueprintStatus(node, blueprint, localId, flows = []) {
  if (!blueprint) return;
  const status = node.status;
  const moduleNodeId = localId === undefined ? node.id : node.parentId;
  const station = id => stationId(node.moduleId, id);
  status.dirtyStations = (blueprint.dirtyStations ?? []).filter(id => localId === undefined || id === localId).map(station);
  status.brokenEvidence = (blueprint.brokenEvidence ?? []).filter(item => localId === undefined || item.stationId === localId)
    .map(item => ({ ...item, ...(item.stationId != null && { stationId: station(item.stationId) }) }));
  status.affectedFlows = (blueprint.affectedFlows ?? []).filter(id => localId === undefined ||
    flows.some(flow => flow.id === id && flow.steps.some(step => step.nodeId === node.id)))
    .map(id => moduleNodeId + '/' + id);
  status.uncoveredAddedFiles = localId === undefined ? blueprint.uncoveredAddedFiles ?? [] : [];
  status.dirty ||= status.dirtyStations.length > 0 || status.uncoveredAddedFiles.length > 0;
  status.stale = status.brokenEvidence.length > 0 || (localId === undefined && Boolean(blueprint.stale));
}

function portDirection(side, nodeId) {
  return (side === 'from') === (nodeId === '$self') ? 'in' : 'out';
}

function matchEdgePatterns(entries) {
  const exact = new Set(entries);
  const patterns = entries.filter(edge => edge.includes('*')).map(edge =>
    new RegExp('^' + edge.split('*').map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$'));
  return id => exact.has(id) || patterns.some(pattern => pattern.test(id));
}

function runtimeObservations(edge) {
  if (edge.runtimeCount !== undefined) return edge.runtimeCount;
  if (edge.typeOnly || !['import', 'package-import', 'http', 'queue', 'shared-db', 'database'].includes(edge.kind)) return 0;
  return edge.count ?? (edge.samples?.length || (edge.file && edge.line ? 1 : 0));
}

function declaredEdges(model) {
  const edges = new Set();
  for (const node of Object.values(model.nodes)) {
    for (const link of node.links) {
      for (const edge of link.coveredEdges ?? []) edges.add(edge);
      const from = model.nodes[link.from.node]?.moduleId;
      const to = model.nodes[link.to.node]?.moduleId;
      if (node.level <= 1 && from && to) edges.add(edgeId(from, to));
    }
  }
  return matchEdgePatterns([...edges]);
}

/** Validate the compiled tree and compare its declared runtime wiring to a scan. */
export function validateFractalModel(model, { graph = {}, config = {}, blueprintStatus = {} } = {}) {
  const errors = [], warnings = [], byLevel = {};
  const { nodes } = model;
  const report = (target, code, nodeId, detail = {}) => target.push({ code, nodeId, ...detail });
  const mappedModules = new Map();
  const usedChildPorts = new Map();
  const root = nodes[model.rootId];
  if (!root || root.parentId !== null || root.level !== 0) report(errors, 'invalid_root', model.rootId);

  for (const node of Object.values(nodes)) {
    const { id, children, inputs, outputs, links, flows } = node;
    byLevel[node.level] = (byLevel[node.level] ?? 0) + 1;
    if (node.moduleId && node.role !== 'station') mappedModules.set(node.moduleId, node);
    if (children.length > 7) report(warnings, 'cognitive_overload', id, { childCount: children.length });
    if (node.level > 3) report(errors, 'invalid_node_level', id, { level: node.level });
    const parent = nodes[node.parentId];
    if (id !== model.rootId && (!parent?.children.includes(id) || parent.level + 1 !== node.level)) {
      report(errors, 'invalid_parent', id, { parentId: node.parentId });
    }
    for (const child of unique(children)) {
      if (nodes[child]?.parentId !== id || children.indexOf(child) !== children.lastIndexOf(child)) {
        report(errors, 'invalid_child', id, { childId: child });
      }
    }
    const seenPorts = new Set();
    for (const port of [...inputs, ...outputs]) {
      if (seenPorts.has(port.id)) report(errors, 'duplicate_port_id', id, { portId: port.id });
      seenPorts.add(port.id);
    }
    for (const { input, output } of node.portMappings ?? []) {
      if (!inputs.some(port => port.id === input) || !outputs.some(port => port.id === output)) {
        report(errors, 'invalid_port_mapping', id, { input, output });
      }
    }

    const linkIds = new Map(), usedBoundary = { in: new Set(), out: new Set() }, usedChildren = new Set();
    for (const link of links) {
      if (linkIds.has(link.id)) report(errors, 'duplicate_link_id', id, { linkId: link.id });
      linkIds.set(link.id, link);
      const boundaryLoop = link.from.node === '$self' && link.to.node === '$self';
      if (boundaryLoop) report(errors, 'self_loop_boundary', id, { linkId: link.id });
      const endpoints = ['from', 'to'].map(side => {
        const ref = link[side];
        const detail = { linkId: link.id, endpoint: side, targetId: ref.node, portId: ref.port };
        const target = ref.node === '$self' ? node : nodes[ref.node];
        if (!target || (ref.node !== '$self' && !children.includes(ref.node))) {
          report(errors, 'dangling_link_node', id, detail);
          return null;
        }
        const direction = portDirection(side, ref.node);
        const ports = direction === 'in' ? target.inputs : target.outputs;
        const unportedChild = ref.node !== '$self' && ref.port === undefined && ports.length === 0;
        if (!unportedChild && !ports.some(port => port.id === ref.port)) {
          report(errors, 'dangling_link_port', id, detail);
          return null;
        }
        return { ref, direction };
      });
      if (boundaryLoop || endpoints.includes(null)) continue;
      for (const { ref, direction } of endpoints) {
        if (ref.node === '$self') {
          usedBoundary[direction].add(ref.port);
        } else {
          usedChildren.add(ref.node);
          const ports = usedChildPorts.get(ref.node) ?? new Set();
          ports.add(ref.port);
          usedChildPorts.set(ref.node, ports);
        }
      }
    }
    if (children.length || node.level < 2 || (node.level === 2 && node.moduleId)) {
      for (const port of inputs) {
        if (!usedBoundary.in.has(port.id)) report(errors, 'port_conservation_input', id, { portId: port.id });
      }
      for (const port of outputs) {
        if (!usedBoundary.out.has(port.id)) report(errors, 'port_conservation_output', id, { portId: port.id });
      }
    }
    for (const child of children) {
      if (nodes[child] && nodes[child].role !== 'foundation' && !usedChildren.has(child)) {
        report(warnings, 'isolated_child', id, { childId: child });
      }
    }
    for (const flow of flows) {
      if (flow.outputLinkId !== undefined && !linkIds.has(flow.outputLinkId)) {
        report(errors, 'invalid_flow_link', id, { flowId: flow.id, linkId: flow.outputLinkId });
      }
      for (const step of flow.steps) {
        const details = { flowId: flow.id, step: step.order, targetId: step.nodeId };
        if (!children.includes(step.nodeId) || !nodes[step.nodeId]) report(errors, 'invalid_flow_node', id, details);
        if (step.linkId !== undefined) {
          const link = linkIds.get(step.linkId);
          if (!link || (link.from.node !== step.nodeId && link.to.node !== step.nodeId)) {
            report(errors, 'invalid_flow_link', id, { ...details, linkId: step.linkId });
          }
        }
      }
    }
  }
  for (const node of Object.values(nodes)) {
    // L1 is the published system boundary. L2 may expose additional local interfaces.
    if (node.level !== 1 || !nodes[node.parentId]) continue;
    for (const port of [...node.inputs, ...node.outputs]) {
      if (!usedChildPorts.get(node.id)?.has(port.id)) {
        report(errors, 'unconnected_child_port', node.id, { portId: port.id, parentId: node.parentId });
      }
    }
  }
  for (const { id } of config.modules ?? []) {
    if (!mappedModules.has(id)) errors.push({ code: 'unmapped_module', moduleId: id });
  }
  const declared = declaredEdges(model);
  const excludedSources = new Set(model.truth?.ignoreRuntimeFrom ?? []);
  for (const edge of graph.edges ?? []) {
    const { from, to, typeOnlyCount = 0, samples = [] } = edge;
    const runtimeCount = runtimeObservations(edge);
    if (runtimeCount > 0 && from !== to && !excludedSources.has(from) &&
      mappedModules.get(to)?.role !== 'foundation' && !declared(edgeId(from, to))) {
      warnings.push({ code: 'undeclared_coupling', from, to, runtimeCount, typeOnlyCount, samples });
    }
  }
  for (const [moduleId, status] of Object.entries(blueprintStatus.modules ?? {})) {
    const nodeId = mappedModules.get(moduleId)?.id;
    for (const item of status.brokenEvidence ?? []) {
      report(warnings, 'broken_evidence', nodeId, { moduleId, ...item });
    }
    if (status.stale) report(warnings, 'stale_blueprint', nodeId, { moduleId });
  }
  for (const [nodeId, status] of Object.entries(blueprintStatus.nodes ?? {})) {
    for (const item of status.brokenEvidence ?? []) report(warnings, 'broken_evidence', nodeId, item);
    if (status.stale) report(warnings, 'stale_blueprint', nodeId);
  }
  for (const violation of graph.violations ?? []) warnings.push({ code: 'architecture_violation', ...violation });

  return {
    ok: errors.length === 0, errors, warnings,
    summary: {
      nodeCount: Object.keys(nodes).length, byLevel, moduleCount: mappedModules.size,
      errors: errors.length, warnings: warnings.length,
      undeclaredCouplings: warnings.filter(warning => warning.code === 'undeclared_coupling').length,
    },
  };
}

const bayEndpoint = bay => 'db:bay:' + bay;
const dbOperations = { read: 'reads', write: 'writes', fn: 'functions' };

function boundaryTouches(module, port, side, linkId) {
  const links = new Map(module.links.map(link => [link.id, link]));
  return module.flows.flatMap(flow => {
    const id = side === 'from' ? flow.outputLinkId : flow.steps[0]?.linkId;
    const boundary = links.get(id)?.[side === 'from' ? 'to' : 'from'];
    if (boundary?.node !== '$self' || boundary.port !== port || (linkId && id !== linkId)) return [];
    return Object.entries(dbOperations).flatMap(([op, field]) =>
      (flow.touchesDb?.[field] ?? []).map(target => ({ op, target })));
  });
}

function runtimeFileReferences(interior, subgraph) {
  const direct = (interior?.edges ?? []).filter(edge => edge.typeOnly === false);
  const sampled = (subgraph?.edges ?? []).flatMap(edge => (edge.samples ?? []).filter(sample => sample.typeOnly === false));
  return byKey([...direct, ...sampled], edge => edgeId(edge.from, edge.to));
}

function dbPort(node, direction, id) {
  const port = endpointPort(node, direction, id);
  return port && (Object.hasOwn(dbOperations, port.medium) || /^(?:pg:|db:bay:)/.test(port.counterpart ?? ''));
}

function attachEpistemic(nodes, graph, subgraphs, interiors) {
  const code = new Map((graph.edges ?? []).filter(edge => runtimeObservations(edge) > 0)
    .map(edge => [edgeId(edge.from, edge.to), edge]));
  const database = new Map();
  for (const edge of graph.dbEdges ?? []) {
    const target = normalizeBay(edge.to);
    const id = edgeId(edge.from, target);
    if (!database.has(id)) database.set(id, { id, from: edge.from, target, counts: dbCounts(edge) });
  }
  const violations = (graph.violations ?? []).map(violation => violation.edge);
  const normalizeFile = file => typeof file === 'string' ? file.replace(/\/$/, '') : file;
  const files = new Map(), scannedFiles = new Map();
  const moduleFiles = new Map();
  for (const edge of graph.fileEdges ?? []) {
    if (edge.typeOnly) continue;
    if (!moduleFiles.has(edge.moduleId)) moduleFiles.set(edge.moduleId, []);
    moduleFiles.get(edge.moduleId).push(edge);
  }
  const scanFiles = new Map((graph.nodes ?? []).map(node => [node.id, node.files ?? []]));
  const references = new Map();
  const modules = new Map();
  for (const node of Object.values(nodes).sort((a, b) => b.level - a.level)) {
    modules.set(node.id, new Set([node.moduleId, ...node.children.flatMap(id => [...(modules.get(id) ?? [])])].filter(Boolean)));
    if (node.level === 2 && node.moduleId) {
      references.set(node.id, [...runtimeFileReferences(interiors[node.moduleId], subgraphs[node.moduleId]),
        ...(moduleFiles.get(node.moduleId) ?? [])]);
      scannedFiles.set(node.moduleId, new Set([
        ...(scanFiles.get(node.moduleId) ?? []),
        ...(interiors[node.moduleId]?.nodes ?? []).map(entry => entry.file),
        ...(subgraphs[node.moduleId]?.nodes ?? []).flatMap(entry => entry.files ?? []),
      ]));
    }
    if (node.role !== 'station') continue;
    const broken = new Set(node.status.brokenEvidence.map(item => normalizeFile(item.file)));
    files.set(node.id, new Set(node.evidenceFiles.filter(file => !file.endsWith('/') && !broken.has(file))));
  }

  for (const node of Object.values(nodes)) {
    for (const link of node.links) {
      const candidates = [];
      const unobservedOps = new Set();
      const from = nodes[link.from.node], to = nodes[link.to.node];
      const covered = link.coveredEdges ?? [];
      const matchesCode = matchEdgePatterns(covered);
      const matchesDb = matchEdgePatterns(covered.map(id => id.replace(/->pg:/, '->db:bay:')));
      const codeDirection = (source, target) => (!from || modules.get(from.id).has(source)) &&
        (!to || modules.get(to.id).has(target));
      const directCode = node.level <= 1 && from?.moduleId && to?.moduleId ? edgeId(from.moduleId, to.moduleId) : null;
      const coversCode = (id, source, target) => id === directCode || (matchesCode(id) && codeDirection(source, target));
      const medium = link.medium;
      const isSql = Object.hasOwn(dbOperations, medium);
      if (!isSql) for (const [id, edge] of code) {
        const typed = edge.runtimeKinds && ['http', 'queue', 'import', 'database', 'shared-db'].includes(medium);
        const count = typed ? edge.runtimeKinds[medium] ?? 0 : runtimeObservations(edge);
        if (count > 0 && coversCode(id, edge.from, edge.to)) candidates.push({ id, kind: 'code', count });
      }
      const addSql = (edge, op) => {
        const count = op ? edge.counts[op] : Object.values(edge.counts).reduce((sum, value) => sum + value, 0);
        if (count > 0) candidates.push({ id: edge.id, kind: 'db', count });
        else if (op) unobservedOps.add(edge.id);
      };
      if (isSql || medium === 'contract') {
        const store = [from, to].find(endpoint => endpoint?.dbBay || endpoint?.role === 'store');
        const caller = store === from ? to : from;
        const directDb = node.level <= 1 && (from?.moduleId && to?.dbBay
          ? edgeId(from.moduleId, bayEndpoint(to.dbBay))
          : medium === 'read' && from?.dbBay && to?.moduleId ? edgeId(to.moduleId, bayEndpoint(from.dbBay)) : null);
        for (const edge of database.values()) {
          const compatibleBay = !store?.dbBay || edge.target === bayEndpoint(store.dbBay) ||
            objectInBay(graph.dbIndex, edge.target, store.dbBay);
          const compatibleCaller = !store || !caller || modules.get(caller.id).has(edge.from);
          const compatibleDirection = !store || medium !== 'write' || store === to;
          if (edge.id === directDb || ((!from || !to || store) && compatibleBay && compatibleCaller && compatibleDirection && matchesDb(edge.id))) {
            addSql(edge, isSql ? medium : null);
          }
        }
        for (const [side, module, other] of [['from', from, to], ['to', to, from]]) {
          if (node.level > 1 || !module?.moduleId || (other && !other.dbBay)) continue;
          if (other && (side === 'from' ? medium === 'read' : medium === 'write')) continue;
          if (!dbPort(module, side === 'from' ? 'out' : 'in', link[side].port)) continue;
          for (const { op, target } of boundaryTouches(module, link[side].port, side)) {
            if ((isSql && op !== medium) || (other?.dbBay && !objectInBay(graph.dbIndex, target, other.dbBay))) continue;
            const edge = database.get(edgeId(module.moduleId, target));
            if (edge) addSql(edge, op);
          }
        }
        if (node.level === 2 && node.moduleId && (!from || !to)) {
          const side = from ? 'from' : 'to';
          const boundary = from ? link.to : link.from;
          if (boundary.node === '$self' && dbPort(node, from ? 'out' : 'in', boundary.port)) {
            for (const { op, target } of boundaryTouches(node, boundary.port, side, link.id)) {
              if (isSql && op !== medium) continue;
              const edge = database.get(edgeId(node.moduleId, target));
              if (edge) addSql(edge, op);
            }
          }
        }
      }
      let sameFile = false;
      if (node.level === 2 && from?.role === 'station' && to?.role === 'station') {
        const left = files.get(from.id), right = files.get(to.id);
        for (const edge of references.get(node.id) ?? []) {
          if (left.has(edge.from) && right.has(edge.to)) candidates.push({ id: edgeId(edge.from, edge.to), kind: 'file', count: 1 });
        }
        for (const file of left) if (right.has(file) && scannedFiles.get(node.moduleId)?.has(file)) {
          sameFile = true;
          candidates.push({ id: file, kind: 'file', count: 1 });
        }
      }
      const broken = [from, to].some(endpoint => endpoint?.role === 'station' && endpoint.status.brokenEvidence.length);
      const violation = violations.find(id => coversCode(id, ...id.split('->')) ||
        (database.has(id) && matchesDb(id)));
      const evidence = byKey(candidates, ({ kind, id }) => JSON.stringify([kind, id]));
      const reason = violation ? '扫描命中架构红线 · ' + violation : broken ? '连线工站存在失效证据' : null;
      link.epistemic = classifyEvidence(link, evidence, reason, sameFile, unobservedOps);
    }
  }
}

function objectInBay(index, target, bay) {
  return (index?.tables?.[target] ?? index?.functions?.[target])?.bay === bay;
}

function classifyEvidence(link, evidenceEdges, conflict, sameFile, unobservedOps) {
  const suffix = evidenceEdges.length ? ' · ' + evidenceEdges.length + ' 项静态证据' : '';
  if (conflict) return { kind: 'CONFLICT', confidence: 'high', reason: conflict, evidenceEdges };
  if (link.kind === 'debt') {
    return { kind: 'DEBT', confidence: evidenceEdges.length ? 'high' : 'medium',
      reason: '架构标注的治理债' + suffix, evidenceEdges };
  }
  if (evidenceEdges.length) {
    return { kind: 'FACT', confidence: 'high', reason: (sameFile ? '同文件流转' : '静态扫描实证') + suffix, evidenceEdges };
  }
  const reason = unobservedOps.size ? '扫描边 ' + [...unobservedOps].join('、') + ' 未观测到 ' + link.medium + ' 操作'
    : '跨边界协议或语义建模，缺少匹配的静态证据';
  return { kind: 'INFERENCE', confidence: 'medium', reason, evidenceEdges };
}

function attachCognition(model) {
  const nodes = Object.values(model.nodes).sort((a, b) => b.level - a.level);
  const byModule = new Map(nodes.filter(node => node.moduleId && node.role !== 'station')
    .map(node => [node.moduleId, node.id]));
  const couplings = new Map(nodes.map(node => [node.id, new Set()]));
  for (const { code, from, to } of model.validation.warnings) {
    if (code !== 'undeclared_coupling') continue;
    const key = edgeId(from, to);
    for (const id of [model.rootId, byModule.get(from), byModule.get(to)]) couplings.get(id)?.add(key);
  }
  for (const node of nodes) {
    const observed = couplings.get(node.id);
    const counts = { FACT: 0, INFERENCE: 0, DEBT: 0, CONFLICT: 0 };
    for (const link of byKey(node.links, link => link.id)) counts[link.epistemic.kind]++;
    for (const id of unique(node.children)) {
      const child = model.nodes[id];
      if (child?.parentId !== node.id) continue;
      for (const key of couplings.get(id)) observed.add(key);
      counts.FACT += child.cognition.factLinkCount;
      counts.INFERENCE += child.cognition.inferenceLinkCount;
      counts.CONFLICT += child.cognition.conflictLinkCount;
      counts.DEBT += child.cognition.debtLinkCount;
    }
    const { status } = node;
    const uncovered = new Set(status.uncoveredAddedFiles).size;
    const broken = byKey(status.brokenEvidence, ({ stationId, file, reason, renamedTo }) =>
      JSON.stringify([stationId, file, reason, renamedTo])).length;
    const violations = byKey(status.violations, ({ edge, reason }) => JSON.stringify([edge, reason])).length;
    const conflict = violations > 0 || status.stale || observed.size > 0 || counts.CONFLICT > 0;
    const verified = uncovered === 0 && (node.evidenceFiles.length > 0 || counts.FACT > 0);
    node.cognition = {
      evidenceState: conflict ? 'conflict' : verified ? 'verified' : 'partial',
      gapCount: broken + uncovered + violations + observed.size + counts.DEBT,
      undeclaredCouplingCount: observed.size,
      factLinkCount: counts.FACT,
      inferenceLinkCount: counts.INFERENCE,
      conflictLinkCount: counts.CONFLICT,
      debtLinkCount: counts.DEBT,
    };
  }
}

/** spec.concepts accepts {id, name, summary, pattern}; pattern is a regex or its source string. */
function indexConcepts(nodes, overrides = []) {
  const definitions = new Map();
  for (const concept of overrides) definitions.set(concept.id, { ...definitions.get(concept.id), ...concept });
  const concepts = [];
  for (const definition of definitions.values()) {
    const { id, name, summary, pattern } = definition;
    if (pattern == null) {
      const resolve = id => { if (nodes[id]) return id; const matches = Object.keys(nodes).filter(key => key.replace(/-/g, '_') === String(id).replace(/-/g, '_')); return matches.length === 1 ? matches[0] : null; };
      const enforcedNodeIds = unique((definition.enforcedNodeIds || []).map(resolve).filter(Boolean));
      const mentionedNodeIds = unique([...(definition.mentionedNodeIds || []), ...(definition.nodeIds || [])].map(resolve).filter(id => id && !enforcedNodeIds.includes(id)));
      const nodeIds = unique([...enforcedNodeIds, ...mentionedNodeIds]);
      const invariants = (definition.invariants || []).flatMap(item => { const nodeId = resolve(item.nodeId); return nodeId ? [{ ...item, nodeId, nodeName: item.nodeName || nodes[nodeId].name }] : []; });
      concepts.push({ id, name, summary, nodeIds, enforcedNodeIds, mentionedNodeIds, invariants });
      continue;
    }
    const matcher = pattern instanceof RegExp
      ? new RegExp(pattern.source, pattern.flags.replace(/[gy]/g, ''))
      : new RegExp(pattern);
    const matches = Object.values(nodes).filter(node =>
      [...node.invariants, ...node.owns, node.why, node.summary].some(text => matcher.test(text)));
    if (matches.length < 2) continue;
    const nodeIds = matches.map(node => node.id);
    const invariants = matches.flatMap(node => unique(node.invariants.filter(text => matcher.test(text)))
      .map(text => ({ nodeId: node.id, nodeName: node.name, text })));
    const enforcedNodeIds = unique(invariants.map(item => item.nodeId));
    const mentionedNodeIds = matches.filter(node => !enforcedNodeIds.includes(node.id)).map(node => node.id);
    concepts.push({ id, name, summary, nodeIds, enforcedNodeIds, mentionedNodeIds, invariants });
  }
  return concepts.sort((a, b) => b.nodeIds.length - a.nodeIds.length || a.id.localeCompare(b.id)).slice(0, 8);
}

/** Load the specification and scanner artifacts without running or writing a scan. */
export function loadFractalModel(archDir = path.resolve('.arch'), { projectRoot = path.dirname(path.resolve(archDir)), graph } = {}) {
  archDir = path.resolve(archDir);
  projectRoot = path.resolve(projectRoot);
  const read = (file, fallback) => {
    try { return JSON.parse(fs.readFileSync(path.join(archDir, file), 'utf8')); }
    catch (error) { if (error.code === 'ENOENT' && fallback !== undefined) return fallback; throw error; }
  };
  function entries(dir) {
    if (!fs.existsSync(path.join(archDir, dir))) return [];
    return fs.readdirSync(path.join(archDir, dir), { withFileTypes: true })
      .filter(entry => entry.isFile() && entry.name.endsWith('.json'))
      .map(entry => entry.name).sort().map(file => [file.slice(0, -5), read(dir + '/' + file)]);
  }
  graph ??= read('graph.raw.json');
  const config = read('arch.config.json', { modules: graph.nodes ?? [] });
  const spec = read('fractal.json', null) ?? scaffoldFractalSpec({
    graph, config, projectName: config.projectName ?? graph.projectName ?? path.basename(projectRoot),
  });
  return compileFractalModel({
    archDir, projectRoot, spec, config, graph, blueprints: entries('blueprints').map(([, value]) => value),
    interiors: Object.fromEntries(entries('interiors')), catalog: read('arch.catalog.json', {}),
    subgraphs: read('subgraphs.json', {}), diff: read('diff.summary.json', {}),
    delta: read('arch.delta.json', null), blueprintStatus: read('blueprint.status.json', {}),
  });
}

function evidencePath(file) {
  if (typeof file !== 'string' || !file || path.isAbsolute(file) || /[\\:\0]/.test(file) ||
      file.split('/').includes('..')) return null;
  return path.posix.normalize(file).replace(/\/$/, '');
}

const safeEvidence = relative => relative && relative.split('/').every(part =>
  !part.startsWith('.') && !/\.(?:key|pem|p12|pfx)$/i.test(part) &&
  !/^id_(?:rsa|dsa|ecdsa|ed25519)$/i.test(part));

/** Derive the evidence service's permitted file and directory paths from one snapshot. */
export function buildEvidenceAllowlist(model, graph = {}, repoRoot = model.projectRoot ?? path.dirname(model.archDir ?? path.resolve('.arch'))) {
  graph = withDatabase(graph);
  const root = fs.realpathSync(repoRoot);
  const files = new Set(), dirs = new Set();
  function add(raw, declared = false) {
    const relative = evidencePath(raw);
    if (!safeEvidence(relative)) return;
    if (declared && fs.statSync(path.join(root, relative), { throwIfNoEntry: false })?.isDirectory()) {
      dirs.add(relative);
    } else if (!raw.endsWith('/')) {
      files.add(relative);
    }
  }
  const observedEdges = new Map((graph.edges ?? []).map(edge => [edgeId(edge.from, edge.to), edge]));
  for (const node of Object.values(model.nodes)) {
    for (const link of node.links) for (const evidence of link.epistemic?.evidenceEdges ?? []) {
      if (evidence.kind !== 'code') continue;
      for (const sample of observedEdges.get(evidence.id)?.samples ?? []) {
        add(sample.from);
        add(sample.to);
      }
    }
    for (const file of node.evidenceFiles) add(file, true);
    for (const flow of node.flows) for (const file of flow.evidenceFiles ?? []) add(file, true);
    for (const route of node.metrics.routes) add(route.file);
  }
  for (const route of model.searchIndex?.routes ?? []) add(route.file);
  for (const group of ['tables', 'functions']) for (const object of Object.values(graph.dbIndex?.[group] ?? {})) {
    add(object.definedIn);
    for (const link of object.viaFunctions ?? []) add(link.file);
  }
  for (const edge of graph.dbEdges ?? []) for (const samples of Object.values(edge.samplesByKind ?? {})) {
    for (const sample of samples) add(sample.file);
  }
  for (const warning of model.validation.warnings) if (warning.code === 'undeclared_coupling') {
    for (const sample of warning.samples) {
      add(sample.from);
      add(sample.to);
    }
  }
  return { files, dirs };
}

const evidenceDenied = () => Object.assign(new Error('该文件不在架构证据清单中'), { status: 403 });

/** Read a bounded excerpt or list approved immediate directory entries. */
export function readEvidenceSnippet(repoRoot, relativeFile, line = 1, radius = 12, allowlist, cache) {
  const requested = evidencePath(relativeFile);
  if (!requested) throw allowlist ? evidenceDenied() : new Error('证据路径必须位于仓库内');
  if (!Number.isSafeInteger(line) || line < 1 || !Number.isSafeInteger(radius) || radius < 0) {
    throw new RangeError('证据行号或范围无效');
  }
  const permittedFile = relative => safeEvidence(relative) &&
    (allowlist.files.has(relative) || allowlist.dirs.has(path.posix.dirname(relative)));
  const permittedDir = relative => safeEvidence(relative) && allowlist.dirs.has(relative);
  if (allowlist && !permittedFile(requested) && !permittedDir(requested)) throw evidenceDenied();
  const root = fs.realpathSync(repoRoot);
  const file = fs.realpathSync(path.resolve(root, requested));
  const relative = path.relative(root, file).split(path.sep).join('/');
  if (path.isAbsolute(relative) || relative === '..' || relative.startsWith('../')) {
    throw allowlist ? evidenceDenied() : new Error('证据路径必须位于仓库内');
  }
  const stat = fs.statSync(file);
  if (stat.isDirectory()) {
    if (allowlist && (!permittedDir(requested) || !permittedDir(relative))) throw evidenceDenied();
    const entries = fs.readdirSync(file, { withFileTypes: true }).filter(entry => {
      if (!allowlist) return true;
      const child = relative + '/' + entry.name;
      return entry.isDirectory() ? permittedDir(child) : entry.isFile() && permittedFile(child);
    }).map(entry => entry.name).sort().slice(0, 50);
    return { kind: 'directory', file: relativeFile, entries };
  }
  if (allowlist && (!permittedFile(requested) || !permittedFile(relative))) throw evidenceDenied();
  const readableFile = stat => stat.isFile() && stat.size <= 8 * 1024 * 1024;
  if (!readableFile(stat)) throw new Error('证据文件类型或大小超出读取范围');
  let lines = cache?.get(file);
  if (!lines) {
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    let source;
    try {
      if (!readableFile(fs.fstatSync(fd))) throw new Error('证据文件类型或大小超出读取范围');
      source = fs.readFileSync(fd, 'utf8');
    }
    finally { fs.closeSync(fd); }
    if (source.includes('\0')) throw new Error('证据文件必须为文本');
    lines = source ? source.replace(/(?:\r\n|\r|\n)$/, '').split(/\r\n|\r|\n/) : [];
    cache?.set(file, lines);
  }
  const totalLines = lines.length;
  const anchor = Math.min(line, totalLines);
  const startLine = totalLines ? Math.max(1, anchor - Math.min(radius, 39)) : 0;
  const endLine = Math.min(totalLines, anchor + Math.min(radius, 40));
  const content = lines.slice(Math.max(0, startLine - 1), endLine).map(text => text.slice(0, 4096)).join('\n');
  return { kind: 'file', file: relativeFile, totalLines, startLine, endLine, highlightLine: line, content };
}
