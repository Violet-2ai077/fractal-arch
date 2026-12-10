import { decodeDisplayText } from '../core/layout.mjs';

export const SVG_NS = 'http://www.w3.org/2000/svg';

export const MEDIA_VARS = Object.freeze({
  http: 'var(--med-http)',
  contract: 'var(--med-contract)',
  import: 'var(--med-import)',
  queue: 'var(--med-queue)',
  database: 'var(--med-database)',
  'shared-db': 'var(--med-shared-db)',
  read: 'var(--med-read)',
  write: 'var(--med-write)',
  fn: 'var(--med-fn)',
  event: 'var(--med-event)',
  file: 'var(--med-file)',
  debt: 'var(--med-debt)',
});

export function mediaColor(medium) {
  return MEDIA_VARS[medium] || MEDIA_VARS.contract;
}

export function roleKindFor(node) {
  if (!node) return 'process';
  if (node.role === 'store') return 'store';
  if (node.role === 'foundation') return 'foundation';
  if (node.role === 'domain') return 'domain';
  if (node.role === 'station' || node.role === 'component') {
    return node.stage || ((node.metrics?.dbTableCount ?? 0) > 0 ? 'store' : 'process');
  }
  return 'process';
}

export function el(tag, text, cls) {
  const e = document.createElement(tag);
  if (text !== undefined) e.textContent = decodeDisplayText(text);
  if (cls) e.className = cls;
  return e;
}

export function svg(tag, attrs = {}, text) {
  const e = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (text !== undefined) e.textContent = decodeDisplayText(text);
  return e;
}

export function button(text, action, cls) {
  const b = el('button', text, cls);
  b.addEventListener('click', action);
  return b;
}

export function createViewerState() {
  return {
    model: null,
    viewMode: 'diagram',
    id: null,
    flow: null,
    peel: null,
    concept: null,
    step: 0,
    selected: null,
    hover: null,
    hoveredLinkId: null,
    tab: 'inspect',
    filter: 'all',
    view: null,
    layout: null,
    playing: null,
    bundled: {},
    wiringMode: {},
    compoundOverview: null,
    nodeOffsets: {},
    edgeOffsets: {},
    labelOffsets: {},
    expandedPairs: {},
    parseError: null,
  };
}

export function currentNode(state) {
  return state.model?.nodes?.[state.id] ?? null;
}

export function currentFlow(state) {
  const n = currentNode(state);
  return n?.flows?.find(f => f.id === state.flow) ?? null;
}

export function currentConcept(state) {
  return state.model?.concepts?.find(c => c.id === state.concept) ?? null;
}

export function conceptMatchKind(state, id) {
  const c = currentConcept(state);
  if (!c || !state.model?.nodes) return null;
  const target = state.model.nodes[id];
  if (!target) return null;
  if (c.enforcedNodeIds.includes(id)) return 'direct';
  const hasEnforcedDescendant = node => (node.children ?? []).some(childId => {
    const child = state.model.nodes[childId];
    return child && (c.enforcedNodeIds.includes(childId) || hasEnforcedDescendant(child));
  });
  if (hasEnforcedDescendant(target)) return 'descendant';
  // Propagate ancestor enforcement downwards when zoomed inside an enforced module/domain.
  for (let cur = state.model.nodes[target.parentId]; cur && cur.id !== state.model.rootId; cur = state.model.nodes[cur.parentId]) {
    if (c.enforcedNodeIds.includes(cur.id)) return 'inherited';
  }
  if ((c.mentionedNodeIds ?? []).includes(id)) return 'mentioned';
  for (let cur = state.model.nodes[target.parentId]; cur && cur.id !== state.model.rootId; cur = state.model.nodes[cur.parentId]) {
    if ((c.mentionedNodeIds ?? []).includes(cur.id)) return 'mentioned';
  }
  return null;
}

export function conceptMatches(state, id) {
  return Boolean(conceptMatchKind(state, id));
}

export function resolvedSelection(state) {
  const s = state.selected;
  if (!s || !state.model) return null;
  const cur = currentNode(state);
  let data;
  if (s.type === 'matrix') {
    const members = (s.ids ?? []).map(id => cur?.links?.find(link => link.id === id)).filter(Boolean);
    data = members.length ? { ...members[0], members, count: members.length, bundled: members.length > 1 } : null;
  } else if (s.type === 'node') {
    data = state.model.nodes[s.id];
  } else if (s.type === 'link') {
    data = state.layout?.links?.find(link => link.id === s.id);
  } else {
    const owner = s.ownerNodeId === '$self' ? cur : state.model.nodes[s.ownerNodeId];
    data = owner?.[s.side === 'in' ? 'inputs' : 'outputs']?.find(port => port.id === s.portId);
  }
  return data ? { ...s, data } : null;
}

export function matchesFocus(link, focus) {
  if (!focus) return true;
  if (focus.type === 'node') return link.from.node === focus.data.id || link.to.node === focus.data.id;
  if (focus.type === 'link') return link.id === focus.data.id;
  const endpoint = focus.side === 'in'
    ? (focus.ownerNodeId === '$self' ? 'from' : 'to')
    : (focus.ownerNodeId === '$self' ? 'to' : 'from');
  return (link.members || [link]).some(member => member[endpoint].node === focus.ownerNodeId && member[endpoint].port === focus.portId);
}

export function peelProjection(state) {
  const nodes = new Map();
  const links = new Set();
  const terminals = new Set();
  if (!state.peel) return { nodes, links, terminals };
  terminals.add(state.peel.port.id);
  for (const hop of state.peel.trace.hops.filter(h => h.hop <= state.peel.depth)) {
    for (const id of hop.nodeIds) if (!nodes.has(id)) nodes.set(id, hop.hop);
    for (const id of hop.linkIds) links.add(id);
    for (const id of hop.terminalPorts) terminals.add(id);
  }
  return { nodes, links, terminals };
}

export function visibleLink(state, link) {
  if (state.filter === 'primary') return link.kind === 'primary';
  if (state.filter === 'fact') return link.epistemic?.kind === 'FACT';
  if (state.filter === 'inference') return link.epistemic?.kind === 'INFERENCE';
  if (state.filter === 'relay') return link.epistemic?.kind === 'RELAY';
  if (state.filter === 'debt') return link.epistemic?.kind === 'DEBT';
  if (state.filter === 'gaps') {
    return ['DEBT', 'CONFLICT'].includes(link.epistemic?.kind) || [link.from.node, link.to.node].some(id => {
      const target = state.model.nodes[id];
      if (!target) return false;
      const status = target.status ?? {};
      return (status.brokenEvidence?.length ?? 0) > 0 ||
        (status.violations?.length ?? 0) > 0 ||
        (status.uncoveredAddedFiles?.length ?? 0) > 0 ||
        (state.model.validation?.warnings ?? []).some(w =>
          w.nodeId === id || (target.moduleId && [w.from, w.to].includes(target.moduleId)));
    });
  }
  return true;
}

export function hasCustomLayout(state, id = state.id) {
  return Boolean(
    Object.keys(state.nodeOffsets[id] || {}).length ||
    Object.keys(state.edgeOffsets[id] || {}).length ||
    Object.keys(state.labelOffsets[id] || {}).length ||
    state.expandedPairs[id]?.size,
  );
}
