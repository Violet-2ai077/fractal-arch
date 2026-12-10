import {
  bayEndpoint,
  byKey,
  dbCounts,
  dbOperations,
  edgeId,
  endpointPort,
  isInternalNode,
  isModuleContainer,
  matchEdgePatterns,
  runtimeObservations,
} from './schema.mjs';

function boundaryTouches(moduleNode, port, side, linkId) {
  const links = new Map(moduleNode.links.map(link => [link.id, link]));
  return (moduleNode.flows ?? []).flatMap(flow => {
    const id = side === 'from' ? flow.outputLinkId : flow.steps?.[0]?.linkId;
    const boundary = links.get(id)?.[side === 'from' ? 'to' : 'from'];
    if (boundary?.node !== '$self' || boundary.port !== port || (linkId && id !== linkId)) return [];
    return Object.entries(dbOperations).flatMap(([op, field]) =>
      (flow.touchesDb?.[field] ?? []).map(target => ({ op, target })));
  });
}

function dbPort(node, direction, id) {
  const port = endpointPort(node, direction, id);
  return port && (Object.hasOwn(dbOperations, port.medium) || /^db:bay:/.test(port.counterpart ?? ''));
}

function objectInBay(index, target, bay) {
  return (index?.tables?.[target] ?? index?.functions?.[target])?.bay === bay;
}

function classifyEvidence(link, evidenceEdges, conflict, sameFile, unobservedOps) {
  const suffix = evidenceEdges.length ? ' · ' + evidenceEdges.length + ' 项静态证据' : '';
  if (conflict) return { kind: 'CONFLICT', confidence: 'high', reason: conflict, evidenceEdges };
  if (link.kind === 'debt') {
    return {
      kind: 'DEBT',
      confidence: evidenceEdges.length ? 'high' : 'medium',
      reason: '架构标注的治理债' + suffix,
      evidenceEdges,
    };
  }
  if (evidenceEdges.length) {
    return {
      kind: 'FACT',
      confidence: 'high',
      reason: (sameFile ? '同文件流转' : '静态扫描实证') + suffix,
      evidenceEdges,
    };
  }
  const reason = unobservedOps.size
    ? '扫描边 ' + [...unobservedOps].join('、') + ' 未观测到 ' + link.medium + ' 操作'
    : '跨边界协议或语义建模，缺少匹配的静态证据';
  return { kind: 'INFERENCE', confidence: 'medium', reason, evidenceEdges };
}

function compactCodeSamples(edge, medium) {
  const raw = edge?.samples ?? [];
  if (!raw.length) return [];
  const filtered = ['http', 'queue', 'import', 'database', 'shared-db'].includes(medium)
    ? raw.filter(s => !s.kind || s.kind === medium)
    : raw;
  const chosen = (filtered.length ? filtered : raw).filter(s => !s.typeOnly && s.from);
  const out = [];
  const seen = new Set();
  for (const s of chosen) {
    const key = `${s.from}|${s.to ?? ''}|${s.line ?? 1}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ from: s.from, ...(s.to && { to: s.to }), line: s.line ?? 1 });
    if (out.length >= 4) break;
  }
  return out;
}

function compactDbSamples(edge, op) {
  const byKind = edge?.samplesByKind;
  if (!byKind) return [];
  const list = op ? (byKind[op] ?? []) : Object.values(byKind).flat();
  const out = [];
  const seen = new Set();
  for (const s of list) {
    if (!s?.file) continue;
    const key = `${s.file}|${s.line ?? 1}|${s.operation ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ file: s.file, line: s.line ?? 1, ...(s.operation && { operation: s.operation }) });
    if (out.length >= 4) break;
  }
  return out;
}

export function attachEpistemic(nodes, graph = {}, fileGraph = graph?.fileGraph) {
  const code = new Map(
    (graph.edges ?? [])
      .filter(edge => runtimeObservations(edge) > 0)
      .map(edge => [edgeId(edge.from, edge.to), edge]),
  );
  const database = new Map();
  for (const edge of graph.dbEdges ?? []) {
    const id = edgeId(edge.from, edge.to);
    if (!database.has(id)) {
      database.set(id, {
        id,
        from: edge.from,
        target: edge.to,
        counts: dbCounts(edge),
        ...(edge.samplesByKind && { samplesByKind: edge.samplesByKind }),
      });
    }
  }
  const violations = (graph.violations ?? []).map(violation => violation.edge);
  const normalizeFile = file => typeof file === 'string' ? file.replace(/\/$/, '') : file;

  const allFileEdges = [...(fileGraph?.edges ?? []), ...(graph.fileEdges ?? [])].filter(edge => !edge.typeOnly);
  const scanNodes = new Map((graph.nodes ?? []).map(node => [node.id, node]));
  const scanFiles = new Map((graph.nodes ?? []).map(node => [node.id, node.files ?? []]));

  const files = new Map();
  const scannedFiles = new Map();
  const references = new Map();
  const modules = new Map();

  for (const node of Object.values(nodes).sort((a, b) => b.level - a.level)) {
    modules.set(
      node.id,
      new Set([node.moduleId, ...node.children.flatMap(id => [...(modules.get(id) ?? [])])].filter(Boolean)),
    );
    if (isModuleContainer(node)) {
      const modId = node.moduleId;
      const scanned = new Set(scanFiles.get(modId) ?? []);
      const modEdges = [];
      for (const edge of allFileEdges) {
        if (edge.moduleId === modId) {
          modEdges.push(edge);
          scanned.add(edge.from);
          scanned.add(edge.to);
        }
      }
      for (const edge of allFileEdges) {
        if (!edge.moduleId && scanned.has(edge.from) && scanned.has(edge.to)) {
          modEdges.push(edge);
        }
      }
      references.set(node.id, byKey(modEdges, edge => edgeId(edge.from, edge.to)));
      scannedFiles.set(modId, scanned);
    }
    if (!isInternalNode(node)) continue;
    const broken = new Set((node.status?.brokenEvidence ?? []).map(item => normalizeFile(item.file)));
    files.set(node.id, new Set((node.evidenceFiles ?? []).filter(file => !file.endsWith('/') && !broken.has(file))));
  }

  // Pass 1: evaluate direct evidence for all links; finalize non-boundary links and stage boundary links.
  const boundaryMeta = new Map();
  for (const node of Object.values(nodes)) {
    const isContainerOfModules = !isModuleContainer(node) && !isInternalNode(node);
    for (const link of node.links) {
      const isBoundary = link.from.node === '$self' || link.to.node === '$self';
      const candidates = [];
      const unobservedOps = new Set();
      const from = nodes[link.from.node];
      const to = nodes[link.to.node];
      const covered = link.coveredEdges ?? [];
      const matchesCode = matchEdgePatterns(covered);
      const matchesDb = matchEdgePatterns(covered);
      const codeDirection = (source, target) => (!from || modules.get(from.id)?.has(source)) &&
        (!to || modules.get(to.id)?.has(target));
      const directCode = isContainerOfModules && isModuleContainer(from) && isModuleContainer(to) && from.moduleId !== to.moduleId
        ? edgeId(from.moduleId, to.moduleId)
        : null;
      const coversCode = (id, source, target) => id === directCode || (matchesCode(id) && codeDirection(source, target));
      const medium = link.medium;
      const isSql = Object.hasOwn(dbOperations, medium);

      if (!isSql) {
        for (const [id, edge] of code) {
          const typed = edge.runtimeKinds && ['http', 'queue', 'import', 'database', 'shared-db'].includes(medium);
          const count = typed ? edge.runtimeKinds[medium] ?? 0 : runtimeObservations(edge);
          if (count > 0 && coversCode(id, edge.from, edge.to)) {
            const samples = compactCodeSamples(edge, medium);
            candidates.push({ id, kind: 'code', count, ...(samples.length && { samples }) });
          }
        }
      }

      const addSql = (edge, op) => {
        const count = op ? edge.counts[op] : Object.values(edge.counts).reduce((sum, value) => sum + value, 0);
        if (count > 0) {
          const samples = compactDbSamples(edge, op);
          candidates.push({ id: edge.id, kind: 'db', count, ...(samples.length && { samples }) });
        } else if (op) {
          unobservedOps.add(edge.id);
        }
      };

      if (isSql || medium === 'contract') {
        const store = [from, to].find(endpoint => endpoint?.dbBay || endpoint?.role === 'store');
        const caller = store === from ? to : from;
        const directDb = isContainerOfModules && (
          isModuleContainer(from) && to?.dbBay
            ? edgeId(from.moduleId, bayEndpoint(to.dbBay))
            : medium === 'read' && from?.dbBay && isModuleContainer(to)
              ? edgeId(to.moduleId, bayEndpoint(from.dbBay))
              : null
        );
        for (const edge of database.values()) {
          const compatibleBay = !store?.dbBay || edge.target === bayEndpoint(store.dbBay) ||
            objectInBay(graph.dbIndex, edge.target, store.dbBay);
          const compatibleCaller = !store || !caller || modules.get(caller.id)?.has(edge.from);
          const compatibleDirection = !store || medium !== 'write' || store === to;
          if (edge.id === directDb || ((!from || !to || store) && compatibleBay && compatibleCaller && compatibleDirection && matchesDb(edge.id))) {
            addSql(edge, isSql ? medium : null);
          }
        }
        for (const [side, moduleNode, other] of [['from', from, to], ['to', to, from]]) {
          if (!isContainerOfModules || !isModuleContainer(moduleNode) || (other && !other.dbBay)) continue;
          if (other && (side === 'from' ? medium === 'read' : medium === 'write')) continue;
          if (!dbPort(moduleNode, side === 'from' ? 'out' : 'in', link[side].port)) continue;
          for (const { op, target } of boundaryTouches(moduleNode, link[side].port, side)) {
            if ((isSql && op !== medium) || (other?.dbBay && !objectInBay(graph.dbIndex, target, other.dbBay))) continue;
            const edge = database.get(edgeId(moduleNode.moduleId, target));
            if (edge) addSql(edge, op);
          }
        }
        if (isModuleContainer(node) && (!from || !to)) {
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
      if (isModuleContainer(node) && isInternalNode(from) && isInternalNode(to)) {
        const left = files.get(from.id) ?? new Set();
        const right = files.get(to.id) ?? new Set();
        for (const edge of references.get(node.id) ?? []) {
          if (left.has(edge.from) && right.has(edge.to)) {
            const samples = edge.line ? [{ from: edge.from, to: edge.to, line: edge.line }] : [];
            candidates.push({
              id: edgeId(edge.from, edge.to),
              kind: 'file',
              count: edge.count ?? 1,
              ...(samples.length && { samples }),
            });
          }
        }
        for (const file of left) {
          if (right.has(file) && scannedFiles.get(node.moduleId)?.has(file)) {
            sameFile = true;
            candidates.push({ id: file, kind: 'file', count: 1 });
          }
        }
      }

      const broken = [from, to].some(endpoint => isInternalNode(endpoint) && (endpoint.status?.brokenEvidence?.length ?? 0) > 0);
      const violation = violations.find(id => coversCode(id, ...id.split('->')) || (database.has(id) && matchesDb(id)));
      const evidence = byKey(candidates, ({ kind, id }) => JSON.stringify([kind, id]));
      const reason = violation ? '扫描命中架构红线 · ' + violation : broken ? '连线组件存在失效证据' : null;
      if (isBoundary) {
        boundaryMeta.set(link, { evidence, reason });
      } else {
        link.epistemic = classifyEvidence(link, evidence, reason, sameFile, unobservedOps);
      }
    }
  }

  // Pass 2: top-down level-order propagation for boundary delegation links (RELAY).
  for (const node of Object.values(nodes).sort((a, b) => a.level - b.level)) {
    const parent = node.parentId != null ? nodes[node.parentId] : null;
    for (const link of node.links) {
      const meta = boundaryMeta.get(link);
      if (!meta) continue;
      if (meta.reason) {
        link.epistemic = { kind: 'CONFLICT', confidence: 'high', reason: meta.reason, evidenceEdges: meta.evidence };
        continue;
      }
      if (link.kind === 'debt') {
        const suffix = meta.evidence.length ? ' · ' + meta.evidence.length + ' 项静态证据' : '';
        link.epistemic = {
          kind: 'DEBT',
          confidence: meta.evidence.length ? 'high' : 'medium',
          reason: '架构标注的治理债' + suffix,
          evidenceEdges: meta.evidence,
        };
        continue;
      }

      const isIn = link.from.node === '$self';
      const selfPort = isIn ? link.from.port : link.to.port;
      const childNodeId = isIn ? link.to.node : link.from.node;
      let grounded = meta.evidence.length > 0;
      const inherited = [...meta.evidence];

      if (parent) {
        const parentLinks = (parent.links ?? []).filter(pl =>
          isIn
            ? pl.to.node === node.id && pl.to.port === selfPort
            : pl.from.node === node.id && pl.from.port === selfPort);
        for (const pl of parentLinks) {
          const ep = pl.epistemic;
          if (ep?.kind === 'FACT' || (ep?.kind === 'RELAY' && ep.grounded)) {
            grounded = true;
            for (const ev of ep.evidenceEdges ?? []) inherited.push(ev);
          }
        }
      } else {
        // Root container (system): inspect descendant modules (works across both 3-layer and 4-layer domain trees).
        const descendantMods = modules.get(childNodeId) ?? new Set();
        const medium = link.medium;
        for (const modId of descendantMods) {
          const scan = scanNodes.get(modId);
          if (!scan) continue;
          if (medium === 'http') {
            if ((scan.surfaces?.routes?.length ?? 0) > 0 || (!isIn && scan.externalHttp)) grounded = true;
          } else if (Object.hasOwn(dbOperations, medium) || medium === 'database') {
            if (scan.definesDbObjects || [...database.values()].some(e => e.from === modId || e.target === bayEndpoint(modId))) {
              grounded = true;
            }
          }
        }
      }

      const evidenceEdges = byKey(inherited, ({ kind, id }) => JSON.stringify([kind, id])).slice(0, 6);
      const suffix = evidenceEdges.length ? ' · ' + evidenceEdges.length + ' 项静态证据' : '';
      link.epistemic = {
        kind: 'RELAY',
        grounded,
        confidence: grounded ? 'high' : 'medium',
        reason: (grounded ? '边界端口委派（承接实证链路）' : '边界端口委派（承接跨边界推导）') + suffix,
        evidenceEdges,
      };
    }
  }
}
