import fs from 'node:fs';
import path from 'node:path';
import { scaffoldFractalSpec } from './scaffold.mjs';
import {
  SCHEMA_VERSION,
  addDbCounts,
  byKey,
  copyLinks,
  dbCounts,
  edgeId,
  emptyDbCounts,
  endpointPort,
  isInternalNode,
  isInternalRole,
  isModuleContainer,
  portDirection,
  under,
  unique,
  withDatabase,
} from './schema.mjs';
import { attachEpistemic } from './epistemic.mjs';
import { validateFractalModel } from './validate.mjs';
import { attachCognition } from './cognition.mjs';
import { indexConcepts } from './concepts.mjs';

const routeKey = route => route.method + ' ' + route.path;
const routeEvidenceKey = route => JSON.stringify([routeKey(route), route.file, route.line]);
const routeEvidence = ({ method, path: routePath, file, line }) => ({
  method, path: routePath, file, ...(line !== undefined && { line }),
});

const measurement = () => ({
  files: [], unknownFiles: 0, dirtyFiles: [], routes: [], unknownRoutes: 0, exports: [],
  dbReadCount: 0, dbWriteCount: 0, dbFnCount: 0, dbObjects: [], dbReceived: emptyDbCounts(),
});

const emptyStatus = () => ({
  state: 'clean', dirty: false, stale: false, dirtyStations: [], affectedFlows: [],
  brokenEvidence: [], uncoveredAddedFiles: [], violations: [],
});

const statusLists = ['dirtyStations', 'affectedFlows', 'brokenEvidence', 'uncoveredAddedFiles', 'violations'];

function makeNode(definition, level, parentId, inheritedModuleId = null) {
  const {
    id, role = 'process', name, subtitle = '', summary = '', why = '', owns = [], invariants = [],
    stage = null, inputs = [], outputs = [], children = [],
    links = [], flows = [], evidenceFiles = [], portMappings = [],
  } = definition;
  const moduleId = definition.moduleId ?? (isInternalRole(role) ? inheritedModuleId : null);
  const dbBay = definition.dbBay ?? (role === 'store' ? moduleId : null);
  return {
    id,
    level,
    parentId,
    role,
    name: name ?? id,
    subtitle,
    summary,
    why,
    owns: Array.isArray(owns) ? [...owns] : [],
    invariants: Array.isArray(invariants) ? [...invariants] : [],
    moduleId,
    dbBay,
    stage,
    tier: definition.tier ?? null,
    layout: definition.layout ?? null,
    inputs: (inputs ?? []).map(port => ({ ...port, direction: 'in' })),
    outputs: (outputs ?? []).map(port => ({ ...port, direction: 'out' })),
    children: [...(children ?? [])],
    links: copyLinks(links),
    portMappings: Array.isArray(portMappings) ? portMappings.map(m => ({ ...m })) : [],
    flows: Array.isArray(flows) ? flows.map(flow => ({ ...flow })) : [],
    evidenceFiles: Array.isArray(evidenceFiles) ? evidenceFiles.filter(file => typeof file === 'string' && file) : [],
    metrics: {},
    status: emptyStatus(),
  };
}

function databaseObjects(index) {
  return ['tables', 'functions'].flatMap(group => Object.entries(index[group] ?? {}).map(([name, object]) => {
    const refs = Object.values(object.references ?? {});
    const ops = ['read', 'write', 'fn'].filter(op => refs.some(ref => ref.counts?.[op] > 0));
    return {
      name,
      kind: object.kind ?? (group === 'tables' ? 'table' : 'function'),
      ops,
      bay: object.bay,
      file: object.definedIn,
      line: object.definedLine,
      weight: refs.reduce((sum, ref) => sum + (ref.count ?? 0), 0),
    };
  })).sort((a, b) => b.weight - a.weight || a.name.localeCompare(b.name));
}

function dbTouches(edges) {
  const initiated = new Map();
  const received = new Map();
  const seen = new Set();
  for (const edge of edges) {
    if (edge.level === 'object') continue;
    const target = edge.to;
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
    return file === evidencePath || (directories.has(evidencePath) && under(file, evidencePath));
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
  const exports = byKey(
    entries.flatMap(value => value.exports),
    symbol => JSON.stringify([symbol.entry, symbol.file, symbol.name]),
  );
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
    fileCount: files.length + unknownFiles,
    dirtyFileCount: dirtyFiles.length,
    routeCount: new Set(routes.map(routeKey)).size + unknownRoutes,
    exportCount: exports.length,
    dbReadCount,
    dbWriteCount,
    dbFnCount,
    dbTableCount: dbObjects.filter(object => object.kind === 'table').length,
    dbInitiated: node.role === 'store' ? null : { read: dbReadCount, write: dbWriteCount, fn: dbFnCount },
    dbReceived,
    dirtyFiles,
    routes,
    topDbObjects: topObjects(dbObjects).map(({ name, kind, ops }) => ({ name, kind, ops })),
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

function attachModuleEvidenceStatus(node, moduleStatus, isInternal, flows = []) {
  if (!moduleStatus) return;
  const status = node.status;
  const moduleNodeId = isInternal ? node.parentId : node.id;
  const dirtyList = moduleStatus.dirtyNodes ?? moduleStatus.dirtyStations ?? [];
  status.dirtyStations = dirtyList.filter(id => !isInternal || id === node.id);
  status.brokenEvidence = (moduleStatus.brokenEvidence ?? [])
    .filter(item => !isInternal || item.nodeId === node.id || item.stationId === node.id)
    .map(item => ({ ...item }));
  status.affectedFlows = (moduleStatus.affectedFlows ?? [])
    .filter(id => !isInternal || flows.some(flow => flow.id === id && flow.steps?.some(step => step.nodeId === node.id)))
    .map(id => (id.includes('/') ? id : moduleNodeId + '/' + id));
  status.uncoveredAddedFiles = isInternal ? [] : (moduleStatus.uncoveredAddedFiles ?? []);
  status.dirty ||= status.dirtyStations.length > 0 || status.uncoveredAddedFiles.length > 0;
  status.stale ||= status.brokenEvidence.length > 0 || (!isInternal && Boolean(moduleStatus.stale));
}

function attachFacts(model, { graph, diff, evidenceStatus }) {
  const scans = new Map((graph.nodes ?? []).map(node => [node.id, node]));
  const objects = databaseObjects(graph.dbIndex ?? {});
  const touches = dbTouches(graph.dbEdges ?? []);
  const dirtyModules = new Set(diff.dirtyModules ?? []);
  const violations = graph.violations ?? [];
  const modules = new Map();
  const owners = new Map();

  // Per-file SQL read/write/fn summaries: prefer exact scanner `fileSummaries`, fallback to object/edge samples for older facts.json.
  const fileSqlSummaries = new Map();
  const rawFileSummaries = graph.database?.fileSummaries;
  if (rawFileSummaries && typeof rawFileSummaries === 'object') {
    for (const [file, counts] of Object.entries(rawFileSummaries)) {
      fileSqlSummaries.set(file, {
        read: counts.read ?? 0,
        write: counts.write ?? 0,
        fn: counts.fn ?? 0,
        defines: counts.defines ?? 0,
      });
    }
  } else {
    const bump = (file, field) => {
      if (!file) return;
      const cur = fileSqlSummaries.get(file) ?? { read: 0, write: 0, fn: 0, defines: 0 };
      cur[field]++;
      fileSqlSummaries.set(file, cur);
    };
    for (const obj of objects) {
      if (obj.file) bump(obj.file, 'defines');
    }
    for (const edge of graph.dbEdges ?? []) {
      if (edge.level !== 'object') continue;
      for (const [op, samples] of Object.entries(edge.samplesByKind ?? {})) {
        if (!['read', 'write', 'fn'].includes(op)) continue;
        for (const s of samples ?? []) bump(s.file, op);
      }
    }
  }
  const dbObjectsByFile = new Map();
  for (const obj of objects) {
    if (!obj.file) continue;
    const list = dbObjectsByFile.get(obj.file) ?? [];
    list.push(obj);
    dbObjectsByFile.set(obj.file, list);
  }

  for (const node of Object.values(model.nodes)) {
    if (!isModuleContainer(node)) continue;
    const scan = scans.get(node.moduleId);
    const files = unique(scan?.files ?? []);
    const dirty = scan?.dirtyFiles ?? [];
    const routes = (scan?.surfaces?.routes ?? []).map(routeEvidence);
    for (const file of files) owners.set(file, node.moduleId);
    modules.set(node.moduleId, {
      scan,
      files,
      dirty,
      routes,
      exports: scan?.surfaces?.exports ?? [],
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
    const moduleStatus = evidenceStatus.modules?.[node.moduleId];
    if (module) {
      const { scan, files, dirty, routes, exports, directories } = module;
      if (isInternalNode(node)) {
        const match = file => typeof file === 'string' && matchesEvidence(file, node.evidenceFiles, directories);
        facts.files = files.filter(match);
        facts.dirtyFiles = dirty.filter(match);
        facts.routes = routes.filter(route => match(route.file));
        facts.exports = exports.filter(symbol => match(symbol.file) || match(symbol.entry));
        const componentDbObjects = [];
        for (const file of facts.files) {
          const sqlCounts = fileSqlSummaries.get(file);
          if (sqlCounts) {
            facts.dbReadCount += sqlCounts.read;
            facts.dbWriteCount += sqlCounts.write;
            facts.dbFnCount += sqlCounts.fn;
          }
          for (const obj of dbObjectsByFile.get(file) ?? []) componentDbObjects.push(obj);
        }
        if (componentDbObjects.length) {
          facts.dbObjects = byKey(componentDbObjects, o => o.kind + ':' + o.name);
        }
        attachModuleEvidenceStatus(node, moduleStatus, true, model.nodes[node.parentId]?.flows ?? []);
      } else {
        const sql = touches.initiated.get(node.moduleId) ?? emptyDbCounts();
        Object.assign(facts, {
          files,
          unknownFiles: Math.max(0, (scan?.fileCount ?? 0) - files.length),
          dirtyFiles: dirty,
          routes,
          unknownRoutes: Math.max(0, (scan?.surfaces?.routeCount ?? 0) - new Set(routes.map(routeKey)).size),
          exports,
          dbReadCount: sql.read,
          dbWriteCount: sql.write,
          dbFnCount: sql.fn,
        });
        node.status.dirty = dirtyModules.has(node.moduleId);
        node.status.violations = violations
          .filter(violation => violation.edge.split('->').includes(node.moduleId))
          .map(({ edge, reason }) => ({ edge, reason }));
        attachModuleEvidenceStatus(node, moduleStatus, false);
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
    const authoredStatus = evidenceStatus.nodes?.[node.id];
    if (authoredStatus) {
      node.status.stale ||= Boolean(authoredStatus.stale);
      node.status.dirty ||= Boolean(authoredStatus.dirty);
      node.status.brokenEvidence.push(...(authoredStatus.brokenEvidence ?? []));
    }
    const children = node.children
      .map(id => model.nodes[id])
      .filter(child => child?.parentId === node.id && aggregates.has(child.id));
    const childFacts = children.map(child => aggregates.get(child.id));
    // Internal component/station facts are projections of the authoritative module surface.
    aggregates.set(node.id, rollUp(node, facts, isModuleContainer(node) ? [] : childFacts));
    rollUpStatus(node, children);
  }

  const bayNodes = new Map(Object.values(model.nodes).filter(node => node.dbBay).map(node => [node.dbBay, node.id]));
  const moduleNodes = new Map(Object.values(model.nodes).filter(isModuleContainer).map(node => [node.moduleId, node.id]));
  const routes = new Map();
  for (const [moduleId, surface] of modules) {
    for (const route of surface.routes) {
      const owner = owners.get(route.file) ?? moduleId;
      routes.set(JSON.stringify([routeKey(route), route.file]), {
        ...route,
        moduleId: owner,
        nodeId: moduleNodes.get(owner) ?? null,
        line: route.line ?? null,
      });
    }
  }

  model.searchIndex = {
    dbObjects: objects.map(({ name, kind, bay, file, line }) => ({
      name,
      kind,
      bay,
      nodeId: bayNodes.get(bay) ?? null,
      file,
      line: line ?? null,
    })),
    routes: [...routes.values()],
  };
}

/**
 * Compile a Schema v2 fractal spec with deterministic scan facts.
 */
export function compileFractalModel({
  archDir,
  projectRoot,
  spec = {},
  config = {},
  facts = null,
  graph = facts?.graph ?? {},
  fileGraph = facts?.fileGraph ?? graph?.fileGraph,
  diff = facts?.diff ?? {},
  evidenceStatus = facts?.evidenceStatus ?? {},
  unmappedTerritories = facts?.unmappedTerritories ?? [],
  database = graph?.database,
}) {
  graph = withDatabase(graph ?? {}, database);
  const nodes = Object.create(null);
  const errors = [];
  const authored = new Map(Object.entries(spec.nodes ?? {}));
  const rootId = spec.rootId;

  function add(node) {
    if (Object.hasOwn(nodes, node.id)) {
      errors.push({ code: 'duplicate_node', nodeId: node.id });
      return false;
    }
    nodes[node.id] = node;
    return true;
  }

  function visit(id, level, parentId, inheritedModuleId = null) {
    const definition = authored.get(id);
    if (!definition) return;
    const node = makeNode({ ...definition, id }, level, parentId, inheritedModuleId);
    if (add(node)) {
      const nextModuleId = isModuleContainer(node) ? node.moduleId : inheritedModuleId;
      for (const child of node.children) visit(child, level + 1, id, nextModuleId);
    }
  }

  visit(rootId, 0, null, null);

  for (const id of authored.keys()) {
    if (!nodes[id]) errors.push({ code: 'unreachable_node', nodeId: id });
  }

  for (const node of Object.values(nodes)) {
    for (const link of node.links) {
      for (const side of ['from', 'to']) {
        const endpoint = link[side];
        if (!endpoint) continue;
        const target = endpoint.node === '$self' ? node : nodes[endpoint.node];
        const direction = portDirection(side, endpoint.node);
        const port = endpointPort(target, direction, endpoint.port);
        if (port) endpoint.port = port.id;
      }
    }
  }

  const model = {
    schemaVersion: SCHEMA_VERSION,
    rootId,
    nodes,
    archDir,
    projectRoot,
    scaffolded: spec.scaffolded === true,
    diff,
    unmappedTerritories,
    commit: facts?.commit ?? graph.commit ?? null,
    truth: { ...(config.truth ?? {}), ...(spec.truth ?? {}) },
  };

  attachFacts(model, { graph, diff, evidenceStatus });
  attachEpistemic(nodes, graph, fileGraph);
  model.validation = validateFractalModel(model, { graph, config, evidenceStatus, unmappedTerritories });
  model.validation.errors.unshift(...errors);
  model.validation.ok = model.validation.errors.length === 0;
  model.validation.summary.errors = model.validation.errors.length;
  attachCognition(model);
  model.concepts = indexConcepts(nodes, spec.concepts);
  return model;
}

/** Load the Schema v2 specification and derived facts without running or writing a scan. */
export function loadFractalModel(archDir = path.resolve('.arch'), { projectRoot = path.dirname(path.resolve(archDir)), facts, graph } = {}) {
  archDir = path.resolve(archDir);
  projectRoot = path.resolve(projectRoot);
  const read = (file, fallback) => {
    try {
      return JSON.parse(fs.readFileSync(path.join(archDir, file), 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT' && fallback !== undefined) return fallback;
      throw error;
    }
  };
  const resolvedFacts = facts ?? read('facts.json', null);
  const resolvedGraph = graph ?? resolvedFacts?.graph ?? {};
  const config = read('arch.config.json', { modules: resolvedGraph?.nodes ?? [] });
  const spec = read('fractal.json', null) ?? scaffoldFractalSpec({
    graph: resolvedGraph,
    fileGraph: resolvedFacts?.fileGraph,
    config,
    projectName: config.projectName ?? resolvedGraph?.projectName ?? path.basename(projectRoot),
  });
  return compileFractalModel({
    archDir,
    projectRoot,
    spec,
    config,
    facts: resolvedFacts,
    graph: resolvedGraph,
    diff: resolvedFacts?.diff ?? {},
    evidenceStatus: resolvedFacts?.evidenceStatus ?? {},
    unmappedTerritories: resolvedFacts?.unmappedTerritories ?? [],
  });
}
