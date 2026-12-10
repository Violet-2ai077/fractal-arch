import path from 'node:path';
import { SCHEMA_VERSION } from './schema.mjs';

const SOURCE_RE = /\.(?:[cm]?[jt]sx?|vue|py|sql|go|rs|rb|php|svelte|java|kt|swift|cs|cpp|cc|c|h|hpp|sh|scala|exs?|lua|dart|zig)$/i;
const ENTRY_RE = /(?:^|\/)(?:main|index|__main__|app|server|cli|fractal-arch)\.\w+$/i;

// Keep project paths relative so a generated configuration can travel with the source.
export function scaffoldConfig(discovered, options = {}) {
  return {
    schemaVersion: SCHEMA_VERSION,
    projectName: options.projectName ?? discovered.projectName ?? discovered.name,
    rootId: options.rootId ?? discovered.rootId ?? discovered.id ?? 'system',
    modules: (discovered.modules ?? []).map(({ path: singlePath, name, ...module }) => ({
      ...module,
      label: module.label ?? name ?? module.id,
      paths: module.paths ?? (singlePath !== undefined ? [singlePath] : []),
    })),
    exclude: options.exclude ?? discovered.exclude ?? [],
    forbidden: options.forbidden ?? discovered.forbidden ?? [],
    plugins: options.plugins ?? discovered.plugins ?? [],
    truth: options.truth ?? discovered.truth ?? { ignoreRuntimeFrom: [] },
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

const makePort = (id, label, medium) => ({ id, label, medium });
const endpoint = (node, port) => ({ node, port });
const makeLink = (id, from, to, label, medium, extra = {}) => ({
  id, from, to, label, medium, kind: 'primary', ...extra,
});

function sanitizeKey(name) {
  return String(name || 'root').replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'root';
}

function clusterModuleFiles(module, scan, internalEdges) {
  const allFiles = [...(scan?.files ?? [])].sort();
  const sourceFiles = allFiles.filter(f => SOURCE_RE.test(f));
  const primaryFiles = sourceFiles.length ? sourceFiles : allFiles;
  const modPaths = (module.paths ?? []).length ? module.paths : ['.'];

  if (!primaryFiles.length) {
    return {
      clusters: [{ key: 'root', label: 'Core', files: [] }],
      fileToCluster: new Map(),
    };
  }

  const edgeDegree = new Map();
  for (const edge of internalEdges) {
    edgeDegree.set(edge.from, (edgeDegree.get(edge.from) ?? 0) + 1);
    edgeDegree.set(edge.to, (edgeDegree.get(edge.to) ?? 0) + 1);
  }

  const rawGroups = new Map();
  const addFile = (key, label, file) => {
    if (!rawGroups.has(key)) rawGroups.set(key, { key, label, files: [] });
    rawGroups.get(key).files.push(file);
  };

  if (modPaths.length > 1) {
    // Multi-paths module: group by path root name first; drill down one level if one path dominates.
    const sortedPaths = [...modPaths].sort((a, b) => (b === '.' ? 0 : b.length) - (a === '.' ? 0 : a.length));
    const baseCounts = new Map();
    for (const p of modPaths) {
      const b = p === '.' ? 'root' : path.posix.basename(p);
      baseCounts.set(b, (baseCounts.get(b) ?? 0) + 1);
    }
    const pathName = p => {
      if (p === '.') return 'root';
      const b = path.posix.basename(p);
      return (baseCounts.get(b) ?? 0) > 1 ? sanitizeKey(p.replaceAll('/', '-')) : sanitizeKey(b);
    };
    const byPath = new Map();
    for (const file of primaryFiles) {
      const ownerPath = sortedPaths.find(p => p === '.' || file === p || file.startsWith(p + '/')) ?? sortedPaths[0];
      if (!byPath.has(ownerPath)) byPath.set(ownerPath, []);
      byPath.get(ownerPath).push(file);
    }
    for (const [ownerPath, files] of byPath) {
      const pKey = pathName(ownerPath);
      const subdirs = new Set();
      for (const f of files) {
        const rel = ownerPath === '.' ? f : f.startsWith(ownerPath + '/') ? f.slice(ownerPath.length + 1) : f;
        if (rel.includes('/')) subdirs.add(rel.split('/')[0]);
      }
      const shouldDrill = files.length > 12 && subdirs.size >= 2 && (byPath.size - 1 + subdirs.size + 1) <= 7;
      if (shouldDrill) {
        for (const f of files) {
          const rel = ownerPath === '.' ? f : f.startsWith(ownerPath + '/') ? f.slice(ownerPath.length + 1) : f;
          const sub = rel.includes('/') ? rel.split('/')[0] : 'root';
          const key = sanitizeKey(`${pKey}-${sub}`);
          addFile(key, `${pKey}/${sub}`, f);
        }
      } else {
        for (const f of files) addFile(pKey, ownerPath === '.' ? 'root' : path.posix.basename(ownerPath), f);
      }
    }
  } else {
    // Single-path module: group by immediate subdirectory (loose files in 'root').
    const baseDir = modPaths[0];
    const hasSubdir = primaryFiles.some(f => {
      const rel = baseDir === '.' ? f : f.startsWith(baseDir + '/') ? f.slice(baseDir.length + 1) : f;
      return rel.includes('/');
    });
    if (hasSubdir) {
      for (const f of primaryFiles) {
        const rel = baseDir === '.' ? f : f.startsWith(baseDir + '/') ? f.slice(baseDir.length + 1) : f;
        const group = rel.includes('/') ? rel.split('/')[0] : 'root';
        const key = sanitizeKey(group);
        addFile(key, group, f);
      }
    } else if (primaryFiles.length >= 2 && internalEdges.length > 0) {
      // Flat module without subdirectories but with internal runtime fileEdges: group by file stem.
      for (const f of primaryFiles) {
        const base = path.posix.basename(f, path.posix.extname(f));
        const key = sanitizeKey(base);
        addFile(key, base, f);
      }
    } else {
      for (const f of primaryFiles) addFile('root', 'root', f);
    }
  }

  // Sort by file count descending, then internal edge connectivity descending, then key ascending.
  const groupScore = g => g.files.reduce((sum, f) => sum + (edgeDegree.get(f) ?? 0), 0);
  const ranked = [...rawGroups.values()].sort((a, b) =>
    b.files.length - a.files.length || groupScore(b) - groupScore(a) || a.key.localeCompare(b.key));

  // Keep at most 6 primary clusters; merge remaining into 'other' so total children <= 7.
  let clusters;
  if (ranked.length <= 7) {
    clusters = ranked;
  } else {
    const top = ranked.slice(0, 6);
    const overflowFiles = ranked.slice(6).flatMap(g => g.files).sort();
    const otherKey = top.some(g => g.key === 'other') ? 'misc' : 'other';
    clusters = [...top, { key: otherKey, label: otherKey, files: overflowFiles }];
  }

  const fileToCluster = new Map();
  for (const c of clusters) {
    c.files.sort();
    for (const f of c.files) fileToCluster.set(f, c.key);
  }
  // Map any remaining non-source files to their directory's cluster or the first cluster.
  const fallbackKey = clusters[0].key;
  for (const f of allFiles) {
    if (fileToCluster.has(f)) continue;
    const dir = path.posix.dirname(f);
    const sibling = clusters.find(c => c.files.some(cf => path.posix.dirname(cf) === dir));
    fileToCluster.set(f, sibling ? sibling.key : fallbackKey);
  }

  return { clusters, fileToCluster };
}

function deriveLeafPortMappings(clusterFiles, internalEdges, inputs, outputs, inAnchors, outAnchors) {
  if (!inputs.length || !outputs.length) return [];
  const fileSet = new Set(clusterFiles);
  const adj = new Map();
  for (const edge of internalEdges) {
    if (!fileSet.has(edge.from) || !fileSet.has(edge.to)) continue;
    if (!adj.has(edge.from)) adj.set(edge.from, []);
    adj.get(edge.from).push(edge.to);
  }

  function reachableFrom(starts) {
    const visited = new Set();
    const queue = [];
    for (const f of starts) {
      if (fileSet.has(f) && !visited.has(f)) {
        visited.add(f);
        queue.push(f);
      }
    }
    while (queue.length) {
      const cur = queue.shift();
      for (const next of adj.get(cur) ?? []) {
        if (!visited.has(next)) {
          visited.add(next);
          queue.push(next);
        }
      }
    }
    return visited;
  }

  const mappings = [];
  for (const inPort of inputs) {
    const starts = inAnchors.get(inPort.id);
    if (!starts?.size) continue;
    const reached = reachableFrom(starts);
    for (const outPort of outputs) {
      const targets = outAnchors.get(outPort.id);
      if (!targets?.size) continue;
      let connected = false;
      for (const t of targets) {
        if (reached.has(t)) {
          connected = true;
          break;
        }
      }
      if (connected) mappings.push({ input: inPort.id, output: outPort.id });
    }
  }
  return mappings;
}

export function scaffoldFractalSpec({
  graph = {},
  fileGraph = graph?.fileGraph,
  config = {},
  projectName,
  rootId = config.rootId ?? graph.rootId ?? 'system',
}) {
  const modules = [...(config.modules ?? graph.nodes ?? [])].sort((a, b) => a.id.localeCompare(b.id));
  const scans = new Map((graph.nodes ?? []).map(node => [node.id, node]));
  const nodes = Object.create(null);
  const root = nodes[rootId] = {
    name: projectName ?? config.projectName ?? graph.projectName ?? rootId,
    role: 'system',
    children: [],
    inputs: [],
    outputs: [],
    links: [],
  };

  const vacant = id => {
    while (Object.hasOwn(nodes, id) || id === '$self') id = '_' + id;
    return id;
  };

  // Group intra-module runtime fileEdges by moduleId.
  const allFileEdges = [...(fileGraph?.edges ?? []), ...(graph.fileEdges ?? [])].filter(edge => !edge.typeOnly);
  const fileOwner = new Map();
  for (const scan of scans.values()) {
    for (const file of scan.files ?? []) fileOwner.set(file, scan.id);
  }
  const internalEdgesByModule = new Map();
  for (const edge of allFileEdges) {
    const modId = edge.moduleId ?? (fileOwner.get(edge.from) && fileOwner.get(edge.from) === fileOwner.get(edge.to) ? fileOwner.get(edge.from) : null);
    if (!modId) continue;
    if (!internalEdgesByModule.has(modId)) internalEdgesByModule.set(modId, []);
    internalEdgesByModule.get(modId).push(edge);
  }

  const units = new Map();

  for (const module of modules) {
    const scan = scans.get(module.id);
    const modNodeId = vacant('mod:' + module.id);
    const role = roleFor(module, scan);
    const modNode = nodes[modNodeId] = {
      name: module.label ?? module.name ?? module.id,
      role,
      moduleId: module.id,
      inputs: [],
      outputs: [],
      children: [],
      links: [],
      evidenceFiles: [...new Set([
        ...(scan?.surfaces?.routes ?? []).map(route => route.file),
        ...(scan?.evidenceFiles ?? scan?.files ?? []),
      ])].filter(Boolean).slice(0, 24),
      ...(module.tier !== undefined && { tier: module.tier }),
      ...((role === 'store' || scan?.definesDbObjects) && { dbBay: module.id }),
    };

    const internalEdges = internalEdgesByModule.get(module.id) ?? [];
    const isEmptyStore = role === 'store' && !(scan?.files?.length);
    const clusterRecords = new Map();
    let fileToCluster = new Map();

    if (!isEmptyStore) {
      const clustered = clusterModuleFiles(module, scan, internalEdges);
      fileToCluster = clustered.fileToCluster;
      for (const c of clustered.clusters) {
        const compId = vacant(`comp:${module.id}:${c.key}`);
        const compNode = nodes[compId] = {
          name: c.label === 'root' ? (module.label ?? module.id) + ' Core' : c.label,
          role: 'component',
          moduleId: module.id,
          inputs: [],
          outputs: [],
          evidenceFiles: c.files.slice(0, 24),
        };
        modNode.children.push(compId);
        clusterRecords.set(c.key, {
          key: c.key,
          label: c.label,
          id: compId,
          node: compNode,
          files: c.files,
          inAnchors: new Map(),
          outAnchors: new Map(),
          inDegree: 0,
          outDegree: 0,
        });
      }

      // Converge internal cluster-to-cluster fileEdges by (fromCluster, toCluster, medium).
      const internalChannels = new Map();
      for (const edge of internalEdges) {
        const cFrom = fileToCluster.get(edge.from);
        const cTo = fileToCluster.get(edge.to);
        if (!cFrom || !cTo || cFrom === cTo) continue;
        const medium = edge.kind || 'import';
        const chanKey = `${cFrom}=>${cTo}::${medium}`;
        if (!internalChannels.has(chanKey)) {
          internalChannels.set(chanKey, { cFrom, cTo, medium, fromFiles: new Set(), toFiles: new Set() });
        }
        const chan = internalChannels.get(chanKey);
        chan.fromFiles.add(edge.from);
        chan.toFiles.add(edge.to);
      }

      let intLinkSeq = 0;
      for (const chan of [...internalChannels.values()].sort((a, b) =>
        a.cFrom.localeCompare(b.cFrom) || a.cTo.localeCompare(b.cTo) || a.medium.localeCompare(b.medium))) {
        const fromC = clusterRecords.get(chan.cFrom);
        const toC = clusterRecords.get(chan.cTo);
        const outPortId = `out:to:${chan.cTo}:${chan.medium}`;
        const inPortId = `in:from:${chan.cFrom}:${chan.medium}`;
        const label = `${fromC.label} → ${toC.label}`;
        fromC.node.outputs.push(makePort(outPortId, label, chan.medium));
        toC.node.inputs.push(makePort(inPortId, label, chan.medium));
        fromC.outAnchors.set(outPortId, chan.fromFiles);
        toC.inAnchors.set(inPortId, chan.toFiles);
        fromC.outDegree++;
        toC.inDegree++;
        modNode.links.push(makeLink(
          `int:${intLinkSeq++}`,
          endpoint(fromC.id, outPortId),
          endpoint(toC.id, inPortId),
          label,
          chan.medium,
        ));
      }
    }

    root.children.push(modNodeId);
    units.set(module.id, {
      id: modNodeId,
      node: modNode,
      scan,
      internalEdges,
      clusters: clusterRecords,
      fileToCluster,
    });
  }

  function pickDefaultClusters(unit, direction) {
    if (!unit.clusters.size) return [];
    const list = [...unit.clusters.values()];
    const routeFiles = (unit.scan?.surfaces?.routes ?? []).map(r => r.file);
    const entryFiles = (unit.scan?.files ?? []).filter(f => ENTRY_RE.test(f));
    const preferredFiles = [...new Set([...routeFiles, ...entryFiles])];
    const preferred = [...new Set(preferredFiles.map(f => unit.fileToCluster.get(f)).filter(Boolean))]
      .map(key => unit.clusters.get(key))
      .filter(Boolean);
    if (preferred.length) return [preferred[0]];
    if (direction === 'in') {
      return [[...list].sort((a, b) => a.inDegree - b.inDegree || b.files.length - a.files.length || a.key.localeCompare(b.key))[0]];
    }
    return [[...list].sort((a, b) => a.outDegree - b.outDegree || b.files.length - a.files.length || a.key.localeCompare(b.key))[0]];
  }

  // Wire a boundary port on L1 module container to its owning L2 cluster(s) (NEVER static portMappings on L1!).
  // Supports idempotent capability port reuse (Fan-In) when called repeatedly with the same capability key.
  function wireModulePort(moduleId, direction, key, label, medium, anchorFiles = [], { capability = false } = {}) {
    const unit = units.get(moduleId);
    const field = direction === 'in' ? 'inputs' : 'outputs';

    // Attribute anchorFiles to L2 clusters first so capability ports can bucket stably by primary target cluster.
    const byCluster = new Map();
    for (const file of anchorFiles) {
      const cKey = unit.fileToCluster.get(file);
      if (!cKey || !unit.clusters.has(cKey)) continue;
      if (!byCluster.has(cKey)) byCluster.set(cKey, new Set());
      byCluster.get(cKey).add(file);
    }

    let targets;
    if (byCluster.size) {
      targets = [...byCluster.entries()]
        .sort(([aKey, aFiles], [bKey, bFiles]) => bFiles.size - aFiles.size || aKey.localeCompare(bKey))
        .map(([cKey, files]) => ({ cluster: unit.clusters.get(cKey), files }));
    } else {
      targets = pickDefaultClusters(unit, direction).map(cluster => ({
        cluster,
        files: new Set(cluster.files),
      }));
    }

    const effectiveKey = capability
      ? `cap:${targets[0]?.cluster?.key ?? 'root'}:${medium}`
      : key;
    const portId = `${direction}:${effectiveKey}`;
    const portLabel = capability
      ? (targets[0]?.cluster ? `${targets[0].cluster.label} (${medium})` : `${unit.node.name} (${medium})`)
      : label;

    if (!unit.node[field].some(p => p.id === portId)) {
      unit.node[field].push(makePort(portId, portLabel, medium));
    }

    if (!unit.clusters.size) return endpoint(unit.id, portId);

    const activeTargets = capability ? targets.slice(0, 1) : targets;
    activeTargets.forEach(({ cluster, files }, idx) => {
      const childPortId = `${direction}:b:${effectiveKey}`;
      if (!cluster.node[field].some(p => p.id === childPortId)) {
        cluster.node[field].push(makePort(childPortId, portLabel, medium));
      }
      const anchorMap = direction === 'in' ? cluster.inAnchors : cluster.outAnchors;
      const existingAnchors = anchorMap.get(childPortId) ?? new Set();
      for (const f of files) existingAnchors.add(f);
      anchorMap.set(childPortId, existingAnchors);

      const selfEnd = endpoint('$self', portId);
      const childEnd = endpoint(cluster.id, childPortId);
      const linkId = activeTargets.length === 1 ? `b:${portId}` : `b:${portId}:${idx}`;
      if (!unit.node.links.some(l => l.id === linkId)) {
        unit.node.links.push(makeLink(
          linkId,
          direction === 'in' ? selfEnd : childEnd,
          direction === 'in' ? childEnd : selfEnd,
          portLabel,
          medium,
        ));
      }
    });

    return endpoint(unit.id, portId);
  }

  const incoming = new Set();
  const outgoing = new Set();
  const edges = [...(graph.edges ?? [])].sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to));

  for (const edge of edges) {
    if (edge.from === edge.to || !units.has(edge.from) || !units.has(edge.to)) continue;
    for (const medium of Object.keys(edge.kinds ?? { [edge.medium ?? edge.kind ?? 'import']: 1 }).sort()) {
      const key = 'edge:' + root.links.length;
      const label = edge.from + ' → ' + edge.to;
      const matchingSamples = (edge.samples ?? []).filter(s => !s.kind || s.kind === medium);
      const samples = matchingSamples.length ? matchingSamples : (edge.samples ?? []);
      const fromFiles = samples.map(s => s.from).filter(Boolean);
      const toFiles = samples.map(s => s.to).filter(Boolean);
      root.links.push(makeLink(
        key,
        wireModulePort(edge.from, 'out', key, label, medium, fromFiles),
        wireModulePort(edge.to, 'in', key, label, medium, toFiles, { capability: true }),
        label,
        medium,
        { coveredEdges: [edge.from + '->' + edge.to] },
      ));
    }
    incoming.add(edge.to);
    outgoing.add(edge.from);
  }

  for (const module of modules) {
    const scan = scans.get(module.id);
    const route = scan?.surfaces?.routes?.[0];
    const routeFiles = (scan?.surfaces?.routes ?? []).map(r => r.file).filter(Boolean);
    const entryFiles = (scan?.files ?? []).filter(file => ENTRY_RE.test(file));
    for (const direction of ['in', 'out']) {
      const isInput = direction === 'in';
      const hasEntry = entryFiles.length > 0;
      const external = !isInput && scan?.externalHttp;
      if (!route && !external && (isInput ? incoming.has(module.id) && !hasEntry : outgoing.has(module.id))) continue;
      const medium = route || external ? 'http' : 'contract';
      const label = route
        ? (isInput ? route.method + ' ' + route.path : module.id + ' response')
        : module.id + (external ? ' outbound HTTP' : isInput ? ' entry' : ' output');
      const item = makePort(`${direction}:${module.id}`, label, medium);
      const anchors = routeFiles.length ? routeFiles : entryFiles;
      const ref = wireModulePort(module.id, direction, 'boundary', label, medium, anchors);
      const self = endpoint('$self', item.id);
      root[isInput ? 'inputs' : 'outputs'].push(item);
      root.links.push(makeLink(item.id, isInput ? self : ref, isInput ? ref : self, label, medium));
    }
  }

  // Derive portMappings ONLY on L2 leaf component nodes from internal fileEdges BFS + same-file co-occurrence.
  for (const unit of units.values()) {
    for (const cluster of unit.clusters.values()) {
      const mappings = deriveLeafPortMappings(
        cluster.files,
        unit.internalEdges,
        cluster.node.inputs,
        cluster.node.outputs,
        cluster.inAnchors,
        cluster.outAnchors,
      );
      if (mappings.length) cluster.node.portMappings = mappings;
    }
  }

  return { schemaVersion: SCHEMA_VERSION, rootId, scaffolded: true, nodes, concepts: [] };
}
