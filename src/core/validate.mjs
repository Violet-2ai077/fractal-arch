import {
  NODE_ROLE_SET,
  buildModuleOwnerLookup,
  byKey,
  edgeId,
  isInternalNode,
  isModuleContainer,
  isOverbroadEdgePattern,
  matchEdgePatterns,
  portDirection,
  runtimeObservations,
  unique,
} from './schema.mjs';

export const STRICT_WARNING_CODES = new Set([
  'architecture_violation',
  'broken_evidence',
  'stale_evidence',
  'undeclared_coupling',
  'unmapped_territory',
  'overbroad_covered_edge',
]);

export function hasStrictFailures(validation) {
  if (!validation) return true;
  if (!validation.ok || (validation.errors?.length ?? 0) > 0) return true;
  return (validation.warnings ?? []).some(warning => STRICT_WARNING_CODES.has(warning.code));
}

function declaredEdges(model) {
  const edges = new Set();
  for (const node of Object.values(model.nodes)) {
    for (const link of node.links) {
      for (const edge of link.coveredEdges ?? []) {
        if (!isOverbroadEdgePattern(edge)) edges.add(edge);
      }
      const fromNode = model.nodes[link.from.node];
      const toNode = model.nodes[link.to.node];
      if (!isModuleContainer(node) && !isInternalNode(node) &&
          isModuleContainer(fromNode) && isModuleContainer(toNode) &&
          fromNode.moduleId !== toNode.moduleId) {
        edges.add(edgeId(fromNode.moduleId, toNode.moduleId));
      }
    }
  }
  return matchEdgePatterns([...edges]);
}

function computeEpistemicSummary(nodes) {
  const counts = { FACT: 0, INFERENCE: 0, DEBT: 0, CONFLICT: 0, RELAY: 0 };
  let groundedRelay = 0;
  for (const node of Object.values(nodes)) {
    for (const link of byKey(node.links ?? [], item => item.id)) {
      const kind = link.epistemic?.kind;
      if (kind && Object.hasOwn(counts, kind)) counts[kind]++;
      if (kind === 'RELAY' && link.epistemic?.grounded) groundedRelay++;
    }
  }
  const peerTotal = counts.FACT + counts.INFERENCE + counts.DEBT + counts.CONFLICT;
  return {
    ...counts,
    groundedRelay,
    factRatio: peerTotal ? Number((counts.FACT / peerTotal).toFixed(4)) : 0,
  };
}

/** Validate the compiled tree and compare its declared runtime wiring to a scan. */
export function validateFractalModel(model, {
  graph = {},
  config = {},
  evidenceStatus = {},
  unmappedTerritories = [],
} = {}) {
  const errors = [];
  const warnings = [];
  const byLevel = {};
  const { nodes } = model;
  const report = (target, code, nodeId, detail = {}) => target.push({ code, nodeId, ...detail });
  const mappedModules = new Map();
  const usedChildPorts = new Map();
  const root = nodes[model.rootId];
  if (!root || root.parentId !== null || root.level !== 0) report(errors, 'invalid_root', model.rootId);

  const moduleConfigs = new Map((config.modules ?? []).map(module => [module.id, module]));
  const ownerOf = buildModuleOwnerLookup(config);

  for (const node of Object.values(nodes)) {
    const { id, children, inputs, outputs, links, flows } = node;
    byLevel[node.level] = (byLevel[node.level] ?? 0) + 1;
    if (node.role && !NODE_ROLE_SET.has(node.role)) report(errors, 'invalid_node_role', id, { role: node.role });
    if (isModuleContainer(node)) mappedModules.set(node.moduleId, node);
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

    const linkIds = new Map();
    const usedBoundary = { in: new Set(), out: new Set() };
    const usedChildren = new Set();
    for (const link of links) {
      if (linkIds.has(link.id)) report(errors, 'duplicate_link_id', id, { linkId: link.id });
      linkIds.set(link.id, link);
      for (const pattern of link.coveredEdges ?? []) {
        if (isOverbroadEdgePattern(pattern)) {
          report(warnings, 'overbroad_covered_edge', id, { linkId: link.id, pattern });
        }
      }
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

    if (children.length > 0 || node.role === 'system' || node.role === 'domain') {
      for (const port of inputs) {
        if (!usedBoundary.in.has(port.id)) report(errors, 'port_conservation_input', id, { portId: port.id });
      }
      for (const port of outputs) {
        if (!usedBoundary.out.has(port.id)) report(errors, 'port_conservation_output', id, { portId: port.id });
      }
      // Advisory heuristic: warn when a non-leaf container fans out >10 boundary ports on one side to repeated children.
      for (const [side, ports] of [['in', inputs], ['out', outputs]]) {
        if (ports.length <= 10) continue;
        const targets = new Set(
          links
            .filter(l => (side === 'in' ? l.from.node === '$self' : l.to.node === '$self'))
            .map(l => (side === 'in' ? l.to.node : l.from.node)),
        );
        if (targets.size > 0 && ports.length > targets.size * 2) {
          report(warnings, 'port_fan_in_bloat', id, { side, portCount: ports.length, targetChildCount: targets.size });
        }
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
      for (const step of flow.steps ?? []) {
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

    // Check cross-module evidence files for non-store nodes belonging to a configured module with explicit paths.
    if (node.moduleId && node.role !== 'store') {
      const modCfg = moduleConfigs.get(node.moduleId);
      if (modCfg?.paths?.length) {
        const evidenceList = unique([
          ...(node.evidenceFiles ?? []),
          ...(node.flows ?? []).flatMap(flow => flow.evidenceFiles ?? []),
        ]);
        for (const rawFile of evidenceList) {
          const fileOwner = ownerOf(rawFile);
          if (fileOwner && fileOwner !== node.moduleId) {
            report(warnings, 'cross_module_evidence', id, {
              moduleId: node.moduleId,
              file: rawFile,
              ownerModuleId: fileOwner,
            });
          }
        }
      }
    }
  }

  for (const node of Object.values(nodes)) {
    if (isInternalNode(node) || node.parentId == null || !nodes[node.parentId]) continue;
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
  const excludedSources = new Set([
    ...(config.truth?.ignoreRuntimeFrom ?? []),
    ...(model.truth?.ignoreRuntimeFrom ?? []),
  ]);
  for (const edge of graph.edges ?? []) {
    const { from, to, typeOnlyCount = 0, samples = [] } = edge;
    const runtimeCount = runtimeObservations(edge);
    if (runtimeCount > 0 && from !== to && !excludedSources.has(from) &&
      mappedModules.get(to)?.role !== 'foundation' && !declared(edgeId(from, to))) {
      warnings.push({ code: 'undeclared_coupling', from, to, runtimeCount, typeOnlyCount, samples });
    }
  }

  const seenBroken = new Set();
  const reportedStaleNodes = new Set();
  const staleModulesFromNodes = new Set();
  const brokenKey = (targetNodeId, item) => JSON.stringify([targetNodeId ?? null, item.file ?? null, item.reason ?? null]);

  for (const [nodeId, status] of Object.entries(evidenceStatus.nodes ?? {})) {
    const modId = nodes[nodeId]?.moduleId ?? undefined;
    for (const item of status.brokenEvidence ?? []) {
      const targetId = item.nodeId ?? nodeId;
      const key = brokenKey(targetId, item);
      if (seenBroken.has(key)) continue;
      seenBroken.add(key);
      report(warnings, 'broken_evidence', targetId, { ...(modId && { moduleId: modId }), ...item });
    }
    if (status.stale && !reportedStaleNodes.has(nodeId)) {
      reportedStaleNodes.add(nodeId);
      if (modId) staleModulesFromNodes.add(modId);
      report(warnings, 'stale_evidence', nodeId, modId ? { moduleId: modId } : {});
    }
  }
  for (const [moduleId, status] of Object.entries(evidenceStatus.modules ?? {})) {
    const modNodeId = mappedModules.get(moduleId)?.id;
    let addedModuleBroken = false;
    for (const item of status.brokenEvidence ?? []) {
      const targetId = item.nodeId ?? modNodeId;
      const key = brokenKey(targetId, item);
      if (seenBroken.has(key)) continue;
      seenBroken.add(key);
      addedModuleBroken = true;
      report(warnings, 'broken_evidence', targetId, { moduleId, ...item });
    }
    const moduleOwnStale = addedModuleBroken ||
      (status.uncoveredAddedFiles?.length ?? 0) >= 3 ||
      !staleModulesFromNodes.has(moduleId);
    if (status.stale && moduleOwnStale && !reportedStaleNodes.has(modNodeId)) {
      if (modNodeId) reportedStaleNodes.add(modNodeId);
      report(warnings, 'stale_evidence', modNodeId, { moduleId });
    }
  }
  for (const territory of unmappedTerritories ?? []) {
    warnings.push({
      code: 'unmapped_territory',
      path: territory.path,
      trackedSourceFiles: territory.trackedSourceFiles ?? 0,
      ...(territory.sampleFiles && { sampleFiles: territory.sampleFiles }),
      ...(territory.reason && { reason: territory.reason }),
    });
  }
  for (const violation of graph.violations ?? []) {
    warnings.push({ code: 'architecture_violation', ...violation });
  }

  const epistemicSummary = computeEpistemicSummary(nodes);

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    epistemicSummary,
    summary: {
      nodeCount: Object.keys(nodes).length,
      byLevel,
      moduleCount: mappedModules.size,
      errors: errors.length,
      warnings: warnings.length,
      undeclaredCouplings: warnings.filter(warning => warning.code === 'undeclared_coupling').length,
      unmappedTerritories: warnings.filter(warning => warning.code === 'unmapped_territory').length,
    },
  };
}
