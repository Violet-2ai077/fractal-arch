import { buildModuleOwnerLookup, isInternalNode, isModuleContainer, toPosixPath, under, unique } from './schema.mjs';

function fileMatchesNode(file, node) {
  return (node.evidenceFiles ?? []).some(ev => {
    const clean = toPosixPath(ev).replace(/\/$/, '');
    return clean && (file === clean || under(file, clean));
  });
}

/**
 * Node-level bidirectional blast-radius BFS across parent.links, boundary delegations, and leaf portMappings.
 */
export function computeArchitectureImpact(model, config, {
  changedFiles = [],
  base = null,
  head = null,
  maxHops = 2,
} = {}) {
  const nodes = model.nodes ?? {};
  const ownerOf = buildModuleOwnerLookup(config ?? {});
  const directSet = new Set();
  const changedFilesByNode = new Map();

  const recordDirect = (nodeId, file) => {
    directSet.add(nodeId);
    if (!changedFilesByNode.has(nodeId)) changedFilesByNode.set(nodeId, new Set());
    changedFilesByNode.get(nodeId).add(file);
  };

  const moduleNodeByModId = new Map(
    Object.values(nodes).filter(isModuleContainer).map(n => [n.moduleId, n]),
  );

  for (const rawFile of changedFiles) {
    const file = toPosixPath(rawFile);
    const modId = ownerOf(file);
    let matchedLeaf = false;
    for (const node of Object.values(nodes)) {
      if (!isInternalNode(node)) continue;
      if (modId && node.moduleId && node.moduleId !== modId) continue;
      if (fileMatchesNode(file, node)) {
        recordDirect(node.id, file);
        matchedLeaf = true;
      }
    }
    if (modId && moduleNodeByModId.has(modId)) {
      const modNode = moduleNodeByModId.get(modId);
      recordDirect(modNode.id, file);
      if (!matchedLeaf && modNode.parentId && nodes[modNode.parentId]?.role === 'domain') {
        recordDirect(modNode.parentId, file);
      }
    }
  }

  // Propagate direct status to enclosing domain ancestors so domain overview highlights too.
  for (const id of [...directSet]) {
    let cur = nodes[id];
    while (cur?.parentId && cur.parentId !== model.rootId) {
      const parent = nodes[cur.parentId];
      if (!parent) break;
      directSet.add(parent.id);
      cur = parent;
    }
  }

  // Build node-level bidirectional adjacency (respecting portMappings on leaves and sibling links in containers).
  const downstream = new Map();
  const upstream = new Map();
  const connectDir = (fromId, toId) => {
    if (!fromId || !toId || fromId === toId || !nodes[fromId] || !nodes[toId]) return;
    if (!downstream.has(fromId)) downstream.set(fromId, new Set());
    if (!upstream.has(toId)) upstream.set(toId, new Set());
    downstream.get(fromId).add(toId);
    upstream.get(toId).add(fromId);
  };

  for (const container of Object.values(nodes)) {
    const links = container.links ?? [];
    for (const link of links) {
      const from = link.from?.node;
      const to = link.to?.node;
      if (!from || !to) continue;
      if (from !== '$self' && to !== '$self') {
        connectDir(from, to);
      } else if (container.parentId && nodes[container.parentId]) {
        // Bridge across container boundary to parent-level peers touching the same boundary port.
        const parent = nodes[container.parentId];
        if (to === '$self') {
          const outPort = link.to.port;
          for (const pl of parent.links ?? []) {
            if (pl.from?.node === container.id && pl.from?.port === outPort && pl.to?.node !== '$self') {
              connectDir(from, pl.to.node);
            }
          }
        } else if (from === '$self') {
          const inPort = link.from.port;
          for (const pl of parent.links ?? []) {
            if (pl.to?.node === container.id && pl.to?.port === inPort && pl.from?.node !== '$self') {
              connectDir(pl.from.node, to);
            }
          }
        }
      }
    }
  }

  function bfs(adj, seeds, limit) {
    const dist = new Map();
    const queue = [];
    for (const id of seeds) {
      dist.set(id, 0);
      queue.push(id);
    }
    while (queue.length) {
      const cur = queue.shift();
      const d = dist.get(cur);
      if (d >= limit) continue;
      for (const next of adj.get(cur) ?? []) {
        if (!dist.has(next)) {
          dist.set(next, d + 1);
          queue.push(next);
        }
      }
    }
    return dist;
  }

  const downDist = bfs(downstream, directSet, maxHops);
  const upDist = bfs(upstream, directSet, maxHops);
  const hopByNode = {};
  for (const id of unique([...downDist.keys(), ...upDist.keys()])) {
    const d1 = downDist.get(id) ?? Infinity;
    const d2 = upDist.get(id) ?? Infinity;
    hopByNode[id] = Math.min(d1, d2);
  }

  // Roll impacted ancestors up so L0/L1 overview stays coherent when L2/L3 is impacted.
  for (const [id, hop] of Object.entries({ ...hopByNode })) {
    let cur = nodes[id];
    while (cur?.parentId && cur.parentId !== model.rootId) {
      const pid = cur.parentId;
      if (hopByNode[pid] === undefined || hop < hopByNode[pid]) hopByNode[pid] = hop;
      cur = nodes[pid];
    }
  }

  const directNodeIds = [...directSet].sort();
  const impactedNodeIds = Object.keys(hopByNode).filter(id => hopByNode[id] > 0).sort();
  const allAffectedSet = new Set([...directNodeIds, ...impactedNodeIds]);

  const affectedFlows = [];
  for (const node of Object.values(nodes)) {
    for (const flow of node.flows ?? []) {
      const hitSteps = (flow.steps ?? []).filter(step => allAffectedSet.has(step.nodeId));
      if (hitSteps.length) {
        affectedFlows.push({
          ownerNodeId: node.id,
          flowId: flow.id,
          flowName: flow.name,
          hitNodeIds: unique(hitSteps.map(s => s.nodeId)),
        });
      }
    }
  }

  const affectedConcepts = [];
  for (const c of model.concepts ?? []) {
    const hits = unique([...(c.enforcedNodeIds ?? []), ...(c.nodeIds ?? [])]).filter(id => allAffectedSet.has(id));
    if (hits.length) {
      affectedConcepts.push({
        id: c.id,
        name: c.name,
        hitNodeIds: hits,
        invariants: (c.invariants ?? []).filter(inv => allAffectedSet.has(inv.nodeId)),
      });
    }
  }

  return {
    base,
    head,
    maxHops,
    changedFiles: [...changedFiles].sort(),
    directNodeIds,
    impactedNodeIds,
    hopByNode,
    changedFilesByNode: Object.fromEntries([...changedFilesByNode.entries()].map(([k, v]) => [k, [...v].sort()])),
    affectedFlows,
    affectedConcepts,
  };
}

export function buildImpactOverlay(impact, model) {
  if (!impact) return null;
  const highlightedNodeIds = unique([...impact.directNodeIds, ...impact.impactedNodeIds]);
  const nodeBadges = {};
  for (const id of impact.directNodeIds) {
    const fileCount = impact.changedFilesByNode?.[id]?.length ?? 0;
    nodeBadges[id] = fileCount ? `变更 · ${fileCount}文件` : '直接变更';
  }
  for (const id of impact.impactedNodeIds) {
    if (nodeBadges[id]) continue;
    nodeBadges[id] = `波及 H${impact.hopByNode[id]}`;
  }
  const refLabel = impact.base ? `${impact.base}..${impact.head || 'WORKTREE'}` : 'Diff';
  return {
    title: `变更影响面 (${refLabel})`,
    summary: `${impact.changedFiles.length} 个变更文件 · ${impact.directNodeIds.length} 直接节点 · ${impact.impactedNodeIds.length} 关联波及 · ${impact.affectedFlows.length} 条流程 · ${impact.affectedConcepts.length} 项概念防线`,
    highlightedNodeIds,
    nodeBadges,
    dimUnmatched: highlightedNodeIds.length > 0,
    ...(model?.rootId && { rootId: model.rootId }),
  };
}

export function renderImpactMarkdown(impact, model) {
  const nameOf = id => model?.nodes?.[id]?.name ? `${model.nodes[id].name} (\`${id}\`)` : `\`${id}\``;
  const lines = [
    `# Architecture Impact Analysis (${impact.base || 'diff'}..${impact.head || 'WORKTREE'})`,
    '',
    `- **Changed files**: ${impact.changedFiles.length}`,
    `- **Directly affected nodes**: ${impact.directNodeIds.length}`,
    `- **Blast radius (≤ ${impact.maxHops} hops)**: ${impact.impactedNodeIds.length}`,
    `- **Affected flows**: ${impact.affectedFlows.length}`,
    `- **Affected concept invariants**: ${impact.affectedConcepts.length}`,
    '',
  ];
  if (impact.directNodeIds.length) {
    lines.push('## Directly Changed Nodes');
    for (const id of impact.directNodeIds) {
      const files = impact.changedFilesByNode?.[id] ?? [];
      lines.push(`- ${nameOf(id)}${files.length ? ` — ${files.length} file(s)` : ''}`);
    }
    lines.push('');
  }
  if (impact.impactedNodeIds.length) {
    lines.push('## Downstream / Upstream Blast Radius');
    for (const id of impact.impactedNodeIds) {
      lines.push(`- [H${impact.hopByNode[id]}] ${nameOf(id)}`);
    }
    lines.push('');
  }
  if (impact.affectedFlows.length) {
    lines.push('## Affected Flows');
    for (const f of impact.affectedFlows) {
      lines.push(`- **${f.flowName}** (\`${f.ownerNodeId}\`) — touches ${f.hitNodeIds.map(nameOf).join(', ')}`);
    }
    lines.push('');
  }
  if (impact.affectedConcepts.length) {
    lines.push('## Concept Invariants to Review');
    for (const c of impact.affectedConcepts) {
      lines.push(`- **${c.name}** — ${c.hitNodeIds.map(nameOf).join(', ')}`);
      for (const inv of c.invariants) {
        lines.push(`  - Invariant (${inv.nodeName || nameOf(inv.nodeId)}): ${inv.text}`);
      }
    }
    lines.push('');
  }
  return lines.join('\n').trimEnd() + '\n';
}
