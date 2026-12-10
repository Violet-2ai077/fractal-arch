import { byKey, edgeId, isModuleContainer, unique } from './schema.mjs';

export function attachCognition(model) {
  const nodes = Object.values(model.nodes).sort((a, b) => b.level - a.level);
  const byModule = new Map(nodes.filter(isModuleContainer).map(node => [node.moduleId, node.id]));
  const couplings = new Map(nodes.map(node => [node.id, new Set()]));
  for (const { code, from, to } of model.validation.warnings) {
    if (code !== 'undeclared_coupling') continue;
    const key = edgeId(from, to);
    for (const id of [model.rootId, byModule.get(from), byModule.get(to)]) couplings.get(id)?.add(key);
  }
  for (const node of nodes) {
    const observed = couplings.get(node.id);
    const counts = { FACT: 0, INFERENCE: 0, DEBT: 0, CONFLICT: 0, RELAY: 0 };
    for (const link of byKey(node.links, link => link.id)) {
      const kind = link.epistemic?.kind ?? 'INFERENCE';
      counts[kind] = (counts[kind] ?? 0) + 1;
    }
    for (const id of unique(node.children)) {
      const child = model.nodes[id];
      if (child?.parentId !== node.id) continue;
      for (const key of couplings.get(id)) observed.add(key);
      counts.FACT += child.cognition.factLinkCount;
      counts.INFERENCE += child.cognition.inferenceLinkCount;
      counts.CONFLICT += child.cognition.conflictLinkCount;
      counts.DEBT += child.cognition.debtLinkCount;
      counts.RELAY += child.cognition.relayLinkCount ?? 0;
    }
    const { status } = node;
    const uncovered = new Set(status.uncoveredAddedFiles).size;
    const broken = byKey(status.brokenEvidence, ({ stationId, nodeId, file, reason, renamedTo }) =>
      JSON.stringify([stationId ?? nodeId, file, reason, renamedTo])).length;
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
      relayLinkCount: counts.RELAY,
    };
  }
}
