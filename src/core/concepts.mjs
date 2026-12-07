import { unique } from './schema.mjs';

/** spec.concepts accepts {id, name, summary, pattern}; pattern is a regex or its source string. */
export function indexConcepts(nodes, overrides = []) {
  const definitions = new Map();
  for (const concept of overrides ?? []) definitions.set(concept.id, { ...definitions.get(concept.id), ...concept });
  const concepts = [];
  for (const definition of definitions.values()) {
    const { id, name, summary, pattern } = definition;
    if (pattern == null) {
      const resolve = nodeId => {
        if (nodes[nodeId]) return nodeId;
        const matches = Object.keys(nodes).filter(key => key.replace(/-/g, '_') === String(nodeId).replace(/-/g, '_'));
        return matches.length === 1 ? matches[0] : null;
      };
      const enforcedNodeIds = unique((definition.enforcedNodeIds || []).map(resolve).filter(Boolean));
      const mentionedNodeIds = unique([...(definition.mentionedNodeIds || []), ...(definition.nodeIds || [])]
        .map(resolve).filter(nodeId => nodeId && !enforcedNodeIds.includes(nodeId)));
      const nodeIds = unique([...enforcedNodeIds, ...mentionedNodeIds]);
      const invariants = (definition.invariants || []).flatMap(item => {
        const nodeId = resolve(item.nodeId);
        return nodeId ? [{ ...item, nodeId, nodeName: item.nodeName || nodes[nodeId].name }] : [];
      });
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
