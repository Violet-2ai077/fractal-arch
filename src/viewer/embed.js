import { layoutLevel, separateLabels, tracePortPath, decodeDisplayText, visualUnits, truncateVisual, wrapVisualLines, splitProseParagraphs, tokenizeRichText } from '../core/layout.mjs';

let instanceCount = 0;
export function mountFractalViewer(container, options = {}) {
  if (!container || typeof container.replaceChildren !== 'function') throw new TypeError('A DOM container is required');
  const root = document.createElement('div');
  root.className = 'fractal-root' + (options.compact ? ' fractal-compact' : '');
  root.tabIndex = -1;
  root.innerHTML = `<header>
    <div class="brand">
      <span class="logo">✳</span>
      <strong id="brand-name">分形架构</strong>
    </div>
    <button id="back-level" hidden>← 上一级</button>
    <nav id="crumbs" aria-label="架构层级"></nav>
    <div class="search-wrap">
      <input id="search" placeholder="搜索节点、路由、数据对象…  /" aria-label="搜索架构">
      <div id="results" class="results" hidden></div>
    </div>
    <button id="truth" class="truth"></button>
    <button id="theme" title="切换主题">◐</button>
    <button id="scan">↻ 重扫</button>
  </header>
  <div class="toolbar">
    <div id="flows" class="flows"></div>
    <div class="controls">
      <select id="filter" aria-label="交互筛选">
        <option value="all">全部交互</option>
        <option value="primary">核心主干</option>
        <option value="fact">实证 FACT</option>
        <option value="inference">推导 INFERENCE</option>
        <option value="debt">治理债 DEBT</option>
        <option value="gaps">缺口与冲突 GAPS</option>
      </select>
      <select id="concept" aria-label="概念防线投影"><option value="">概念防线投影…</option></select>
      <div class="view-switch" role="group" aria-label="视图模式">
        <button id="view-diagram" class="active" type="button">架构图</button>
        <button id="view-matrix" type="button">交互矩阵</button>
      </div>
      <button id="bundle-toggle" title="合并同向多条连线，点击通道或进入内部可查看完整端口明细">合并通道</button>
      <button id="reset-layout" hidden>↺ 重置布局</button>
      <button id="fullscreen" title="全屏查看 (F)" aria-pressed="false">全屏</button>
      <button id="fit">适应视图 <kbd>R</kbd></button>
      <button id="minus" aria-label="缩小">−</button>
      <button id="plus" aria-label="放大">＋</button>
      <button id="legend">图例</button>
      <button id="drawer-toggle">检视 ☰</button>
    </div>
  </div>
  <main>
    <section id="viewport" aria-label="架构画布">
      <div id="matrix-view" class="matrix-view" hidden></div>
      <svg id="canvas" xmlns="http://www.w3.org/2000/svg"><g id="scene"></g></svg>
      <div class="canvas-hint">左键拖卡片/连线/标签 · 右键拖动画布 · 右键/点空白退回全局 · 滚轮缩放 · 双击进入/空白适配</div>
      <div id="story" class="story" hidden></div>
      <div id="legend-panel" class="legend" hidden></div>
    </section>
    <aside id="drawer">
      <div class="tabs">
        <button id="inspect-tab" class="active">当前检视</button>
        <button id="truth-tab">真相与变更</button>
        <button id="close-drawer" aria-label="关闭检视">×</button>
      </div>
      <div id="inspector"></div>
    </aside>
  </main>`;
  container.replaceChildren(root);
  const instanceId = `fractal-${++instanceCount}`;
  const apiBase = (options.apiBase || '').replace(/\/$/, '');
  const embedded = options.model != null;
  let overlay = options.overlay || null, destroyed = false, events = null;
  const abort = new AbortController();
  const on = (target, type, handler, settings = {}) => target.addEventListener(type, handler, { ...settings, signal: abort.signal });
const $ = id => root.querySelector(`[id="${id}"]`),
  ns = 'http://www.w3.org/2000/svg';
const colors = {
  http: '#2563eb',
  contract: '#0d9488',
  write: '#ea580c',
  read: '#0284c7',
  fn: '#7c3aed',
  event: '#ca8a04',
  file: '#475569',
  debt: '#d97706'
};
const state = {
  model: null,
  viewMode: 'diagram',
  id: null,
  flow: null,
  peel: null,
  concept: null,
  step: 0,
  selected: null,
  hover: null,
  tab: 'inspect',
  filter: 'all',
  view: null,
  playing: null,
  bundled: {},
  nodeOffsets: {},
  edgeOffsets: {},
  labelOffsets: {},
  expandedPairs: {}
};
const el = (tag, text, cls) => {
  const e = document.createElement(tag);
  if (text !== undefined) e.textContent = decodeDisplayText(text);
  if (cls) e.className = cls;
  return e;
};
const svg = (tag, attrs = {}, text) => {
  const e = document.createElementNS(ns, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (text !== undefined) e.textContent = decodeDisplayText(text);
  return e;
};
const button = (text, action, cls) => {
  const b = el('button', text, cls);
  b.addEventListener('click', action);
  return b;
};
const node = () => state.model.nodes[state.id];
const flow = () => node().flows.find(f => f.id === state.flow);
let evidenceSeq = 0, refreshSeq = 0;
function stopPlayback() { clearInterval(state.playing); state.playing = null; }
function resolvedSelection() {
  const s = state.selected;
  if (!s) return null;
  let data;
  if (s.type === 'matrix') { const members = s.ids.map(id => node().links.find(link => link.id === id)).filter(Boolean); data = members.length ? { ...members[0], members, count: members.length, bundled: members.length > 1 } : null; }
  else if (s.type === 'node') data = state.model.nodes[s.id];
  else if (s.type === 'link') data = state.layout?.links.find(link => link.id === s.id);
  else {
    const owner = s.ownerNodeId === '$self' ? node() : state.model.nodes[s.ownerNodeId];
    data = owner?.[s.side === 'in' ? 'inputs' : 'outputs'].find(port => port.id === s.portId);
  }
  return data ? { ...s, data } : null;
}
function matchesFocus(link, focus) {
  if (!focus) return true;
  if (focus.type === 'node') return link.from.node === focus.data.id || link.to.node === focus.data.id;
  if (focus.type === 'link') return link.id === focus.data.id;
  const endpoint = focus.side === 'in' ? (focus.ownerNodeId === '$self' ? 'from' : 'to') : (focus.ownerNodeId === '$self' ? 'to' : 'from');
  return (link.members || [link]).some(member => member[endpoint].node === focus.ownerNodeId && member[endpoint].port === focus.portId);
}
const concept = () => state.model.concepts.find(c => c.id === state.concept);
function conceptMatches(id) {
  const c = concept();
  if (!c) return false;
  const target = state.model.nodes[id];
  return c.enforcedNodeIds.includes(id) || target.children.some(conceptMatches);
}
function peelProjection() {
  const nodes = new Map(), links = new Set(), terminals = new Set();
  if (!state.peel) return { nodes, links, terminals };
  terminals.add(state.peel.port.id);
  for (const hop of state.peel.trace.hops.filter(h => h.hop <= state.peel.depth)) {
    for (const id of hop.nodeIds) if (!nodes.has(id)) nodes.set(id, hop.hop);
    for (const id of hop.linkIds) links.add(id);
    for (const id of hop.terminalPorts) terminals.add(id);
  }
  return { nodes, links, terminals };
}
function visibleLink(link) {
  if (state.filter === 'primary') return link.kind === 'primary';
  if (state.filter === 'fact') return link.epistemic.kind === 'FACT';
  if (state.filter === 'inference') return link.epistemic.kind === 'INFERENCE';
  if (state.filter === 'debt') return link.epistemic.kind === 'DEBT';
  if (state.filter === 'gaps') return ['DEBT', 'CONFLICT'].includes(link.epistemic.kind) || [link.from.node, link.to.node].some(id => {
    const target = state.model.nodes[id];
    if (!target) return false;
    const status = target.status;
    return status.brokenEvidence.length > 0 || status.violations.length > 0 || status.uncoveredAddedFiles.length > 0 ||
      state.model.validation.warnings.some(w => w.nodeId === id || (target.moduleId && [w.from, w.to].includes(target.moduleId)));
  });
  return true;
}
function clearProjectionFilter() { state.filter = 'all'; $('filter').value = 'all'; }
function startPeel(port, direction) {
  state.viewMode = 'diagram';
  stopPlayback();
  state.flow = null; state.concept = null; state.hover = null;
  clearProjectionFilter();
  const trace = tracePortPath(state.model, state.id, port.id, direction);
  state.peel = { port, direction, depth: trace.maxHop ? 1 : 0, trace };
  state.selected = { type: 'port', ownerNodeId: '$self', portId: port.id, side: direction === 'forward' ? 'in' : 'out' };
  state.tab = 'inspect'; $('drawer').classList.remove('hidden');
  syncHash(); render();
}
function peelStep(delta) {
  if (!state.peel || !state.peel.trace.maxHop) return;
  state.peel.depth = Math.max(1, Math.min(state.peel.trace.maxHop, state.peel.depth + delta));
  render();
}
function syncHash() {
  options.onNavigate?.(state.id);
}
function navigate(id, push = true) {
  if (!state.model.nodes[id]) return;
  stopPlayback();
  state.id = id;
  state.peel = null;
  state.flow = null;
  state.selected = null;
  state.hover = null;
  state.step = 0;
  if (push) syncHash();
  render(true);
}
function setFlow(id) {
  if (id) state.viewMode = 'diagram';
  stopPlayback();
  state.flow = id;
  state.peel = null;
  state.concept = null;
  clearProjectionFilter();
  state.hover = null;
  state.step = 0;
  state.selected = null;
  syncHash();
  render();
}
function fit() {
  const v = $('viewport'),
    l = state.layout;
  if (!l || !v.clientWidth || !v.clientHeight) return;
  const objects = [...l.blocks, ...l.inputRail, ...l.outputRail];
  const points = l.links.flatMap(link => link.points || []);
  if (!objects.length && !points.length) { state.view = { scale: 1, x: 0, y: 0 }; transform(); return; }
  const minX = Math.min(...objects.map(o => o.x), ...points.map(p => p.x));
  const minY = Math.min(...objects.map(o => o.y), ...points.map(p => p.y));
  const maxX = Math.max(...objects.map(o => o.x + o.width), ...points.map(p => p.x));
  const maxY = Math.max(...objects.map(o => o.y + o.height), ...points.map(p => p.y));
  const scale = Math.min((v.clientWidth - 50) / (maxX - minX), (v.clientHeight - 70) / (maxY - minY));
  state.view = { scale, x: (v.clientWidth - (maxX - minX) * scale) / 2 - minX * scale, y: (v.clientHeight - (maxY - minY) * scale) / 2 - minY * scale };
  transform();
}
function transform() {
  const v = state.view;
  $('scene').setAttribute('transform', `translate(${v.x} ${v.y}) scale(${v.scale})`);
}
function select(type, data, ownerNodeId = '$self', side = 'in') {
  state.selected = type === 'port' ? { type, ownerNodeId, portId: data.id, side } : { type, id: data.id };
  state.tab = 'inspect';
  if (type === 'node') options.onSelectNode?.(data);
  $('drawer').classList.remove('hidden');
  for (const g of $('scene').querySelectorAll('.block, .terminal')) {
    g.classList.toggle('selected', type === 'node' ? g.dataset.node === data.id : type === 'port' && ownerNodeId === '$self' && g.dataset.port === data.id && g.dataset.direction === (side === 'in' ? 'from' : 'to'));
  }
  highlight(null);
  renderInspector();
}
function renderHeader() {
  const cur = node();
  const rootNode = state.model.nodes[state.model.rootId];
  $('crumbs').replaceChildren();
  $('back-level').hidden = !cur?.parentId;
  $('brand-name').textContent = rootNode?.name || state.model.rootId || '无效模型';
  if (cur) {
    const chain = [];
    for (let n = cur; n; n = state.model.nodes[n.parentId]) chain.unshift(n);
    chain.forEach((n, i) => {
      if (i) $('crumbs').append(el('span', '›'));
      $('crumbs').append(button(`L${n.level} ${n.name}`, () => navigate(n.id)));
    });
  }
  const errCount = state.model.validation.errors?.length || 0;
  $('truth').textContent = state.model.validation.ok
    ? `端口守恒 ✓ · ${state.model.validation.warnings.length} 项真相提示 · ${(state.model.diff?.dirtyModules?.length ?? 0)} 变更`
    : `端口守恒 ✕ (${errCount} 错误) · ${state.model.validation.warnings.length} 提示`;
  $('scan').disabled = state.model.preview;
  $('scan').title = state.model.preview ? '预览模式仅支持只读浏览' : '';
  const conceptSelect = $('concept');
  conceptSelect.replaceChildren(el('option', '概念防线投影…'));
  conceptSelect.firstChild.value = '';
  for (const c of state.model.concepts) {
    const option = el('option', `${c.name} (${c.nodeIds.length})`);
    option.value = c.id; conceptSelect.append(option);
  }
  conceptSelect.value = state.concept || '';
  conceptSelect.hidden = !state.model.concepts.length;
  $('scan').hidden = embedded;
  $('flows').replaceChildren();
  const all = button('全景结构', () => setFlow(null), state.flow ? '' : 'active');
  $('flows').append(all);
  for (const f of cur?.flows || []) $('flows').append(button(f.name, () => setFlow(f.id), state.flow === f.id ? 'active' : ''));
}
function wrapText(text, maxUnits = 22) {
  const tokens = text.match(/[A-Za-z0-9_./-]+|\s+|[^\s]/gu) || [];
  const units = value => [...value].reduce((sum, char) => sum + (char.codePointAt(0) < 128 ? 0.55 : 1), 0);
  const lines = [];
  let line = '';
  for (const token of tokens) {
    if (line && units(line + token) > maxUnits) {
      lines.push(line.trim());
      line = token.trimStart();
    } else line += token;
  }
  if (line.trim()) lines.push(line.trim());
  if (lines.length > 2) {
    lines.length = 2;
    while (units(lines[1] + '…') > maxUnits) lines[1] = lines[1].slice(0, -1);
    lines[1] += '…';
  }
  return lines;
}
function hasCustomLayout(id = state.id) {
  return Boolean(
    Object.keys(state.nodeOffsets[id] || {}).length ||
    Object.keys(state.edgeOffsets[id] || {}).length ||
    Object.keys(state.labelOffsets[id] || {}).length ||
    state.expandedPairs[id]?.size
  );
}
function renderCanvas() {
  const preferredBundle = state.bundled[state.id] ?? (node().level === 0 || node().links.length > 14);
  const bundled = preferredBundle && !state.flow && !state.peel && state.filter === 'all';
  const l = state.layout = layoutLevel(state.model, state.id, { bundled, offsets: state.nodeOffsets[state.id], edgeOffsets: state.edgeOffsets[state.id], expandedPairs: state.expandedPairs[state.id] }),
    scene = $('scene');
  scene.replaceChildren();
  $('bundle-toggle').textContent = bundled ? '合并通道' : '摊开明细';
  $('bundle-toggle').classList.toggle('active', bundled);
  $('bundle-toggle').title = (state.flow || state.peel || state.filter !== 'all') ? '当前追踪或筛选显示逐条明细' : '合并同向多条连线，点击通道或进入内部可查看完整端口明细';
  $('reset-layout').hidden = !hasCustomLayout();
  $('bundle-toggle').disabled = !!(state.flow || state.peel);
  $('bundle-toggle').setAttribute('aria-disabled', String(!!(state.flow || state.peel)));
  const defs = svg('defs');
  for (const [medium, color] of Object.entries(colors)) {
    const marker = svg('marker', {
      id: `${instanceId}-arrow-${medium}`,
      viewBox: '0 0 10 10',
      refX: 9,
      refY: 5,
      markerWidth: 6,
      markerHeight: 6,
      orient: 'auto-start-reverse'
    });
    marker.append(svg('path', {
      d: 'M 0 0 L 10 5 L 0 10 z',
      fill: medium === 'file' && (root.classList.contains('dark') || document.body.classList.contains('dark')) ? '#94a3b8' : color
    }));
    defs.append(marker);
  }
  for (const [id, cls] of [['calm', 'calm-arrow'], ['calm-in', 'calm-arrow-in'], ['calm-out', 'calm-arrow-out'], ['calm-store', 'calm-arrow-store']]) {
    const marker = svg('marker', { id: `${instanceId}-arrow-${id}`, viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 6, markerHeight: 6, orient: 'auto' });
    marker.append(svg('path', { d: 'M 0 0 L 10 5 L 0 10 z', class: cls }));
    defs.append(marker);
  }
  scene.append(defs);
  for (const z of l.zones) {
    const role = z.role || 'main';
    scene.append(svg('rect', {
      ...Object.fromEntries(['x', 'y', 'width', 'height'].map(k => [k, z[k]])),
      rx: 12,
      class: `zone zone-${role}`
    }), svg('text', {
      x: z.x + 14,
      y: z.y + 22,
      class: `zone-label zone-label-${role}`
    }, z.label));
  }
  const focus = state.hover || resolvedSelection(),
    f = flow();
  const relevant = link => matchesFocus(link, focus);
  const flowLinks = new Set([...(f?.steps.map(s => s.linkId) || []), f?.outputLinkId]);
  const labelsLayer = svg('g', { class: 'edge-labels-layer' });
  for (const link of l.links) {
    if (!visibleLink(link)) continue;
    const semanticEdge = link.kind === 'debt' ? 'debt'
      : link.from.node === '$self' ? 'in'
      : link.to.node === '$self' ? 'out'
      : (state.model.nodes[link.from.node]?.role === 'store' || state.model.nodes[link.to.node]?.role === 'store') ? 'store'
      : 'internal';
    const active = (!f || flowLinks.has(link.id)) && relevant(link),
      g = svg('g', {
        class: 'edge' + (semanticEdge !== 'internal' ? ` edge-${semanticEdge}` : '') + (active ? '' : ' fade')
      });
    const medium = link.kind === 'debt' ? 'debt' : colors[link.medium] ? link.medium : 'contract';
    const color = medium === 'file' && (root.classList.contains('dark') || document.body.classList.contains('dark')) ? '#94a3b8' : colors[medium];
    g.append(svg('path', { d: link.path, class: 'edge-halo' }), svg('circle', { cx: link.fromPin.x, cy: link.fromPin.y, r: 3.5, fill: color, class: 'edge-start' }), svg('path', {
      d: link.path,
      stroke: color,
      class: 'edge-path' + (f && f.steps[state.step]?.linkId === link.id ? ' pulse' : ''),
      'stroke-dasharray': link.kind === 'debt' ? '7 5' : '',
      'marker-end': `url(#${instanceId}-arrow-${medium})`
    }), svg('path', {
      d: link.path,
      class: 'edge-hit'
    }));
    g.dataset.medium = medium;
    g.dataset.semantic = semanticEdge;
    g.dataset.from = link.from.node;
    g.dataset.to = link.to.node;
    g.dataset.fromPort = link.from.port || '';
    g.dataset.toPort = link.to.port || '';
    g.dataset.link = link.id;
    const currentStep = f?.steps.find(step => step.linkId === link.id);
    const displayLabel = currentStep?.packet || link.label;
    const clampedLabel = truncateVisual(displayLabel, 24);
    const badgeWidth = link.epistemic.kind.length * 7 + 12;
    const labelWidth = visualUnits(clampedLabel) * 11 + badgeWidth + 20;
    const label = svg('g', {
      class: 'edge-label-group'
    });
    const left = link.labelX - labelWidth / 2;
    const labelBaseY = link.bundled && link.count > 1 ? link.labelY - 16 : link.labelY;
    label.append(svg('rect', { x: left, y: labelBaseY - 20, width: labelWidth, height: 22, rx: 7, class: 'edge-label-bg' }),
      svg('rect', { x: left + 2, y: labelBaseY - 18, width: badgeWidth, height: 18, rx: 5, class: `epistemic-badge ${link.epistemic.kind.toLowerCase()}` }),
      svg('text', { x: left + 2 + badgeWidth / 2, y: labelBaseY - 5, 'text-anchor': 'middle', class: 'epistemic-badge-text' }, link.epistemic.kind),
      svg('text', { x: left + badgeWidth + 8, y: labelBaseY - 5, class: 'edge-label' }, clampedLabel), svg('title', {}, `${link.epistemic.kind} · ${decodeDisplayText(displayLabel)}`));
    label.classList.add('epistemic-' + link.epistemic.kind.toLowerCase());
    const leader = svg('line', { x1: link.labelX, y1: link.labelY, x2: link.labelX, y2: labelBaseY, class: 'label-leader', visibility: 'hidden' });
    labelsLayer.append(leader);
    label._leader = leader;
    label.dataset.link = link.id;
    label.dataset.labelKey = link.id;
    label.dataset.x = link.labelX;
    label.dataset.y = labelBaseY;
    label.dataset.anchorX = link.labelX;
    label.dataset.anchorY = link.labelY;
    label.dataset.width = labelWidth;
    label.addEventListener('click', () => select('link', link));
    label.addEventListener('mouseenter', () => highlight({ type: 'link', data: link }));
    label.addEventListener('mouseleave', () => highlight(null));
    labelsLayer.append(label);
    if (link.bundled && link.count > 1) {
      const pill = svg('g', { class: 'bundle-pill' });
      const pillLeader = svg('line', { x1: link.labelX, y1: link.labelY, x2: link.labelX, y2: link.labelY, class: 'label-leader', visibility: 'hidden' });
      labelsLayer.append(pillLeader);
      pill._leader = pillLeader;
      pill.dataset.link = link.id; pill.dataset.labelKey = 'pill:' + link.id; pill.dataset.x = link.labelX; pill.dataset.y = link.labelY + 10; pill.dataset.anchorX = link.labelX; pill.dataset.anchorY = link.labelY; pill.dataset.width = 30;
      pill.append(
        svg('rect', { x: link.labelX - 15, y: link.labelY - 10, width: 30, height: 20, rx: 10, class: 'edge-label-bg', stroke: color }),
        svg('text', { x: link.labelX, y: link.labelY + 4, 'text-anchor': 'middle', class: 'edge-label', fill: color }, `×${link.count}`)
      );
      pill.addEventListener('click', () => select('link', link));
      pill.addEventListener('mouseenter', () => highlight({ type: 'link', data: link }));
      pill.addEventListener('mouseleave', () => highlight(null));
      labelsLayer.append(pill);
    }
    g.addEventListener('click', () => select('link', link));
    g.addEventListener('mouseenter', () => highlight({
      type: 'link',
      data: link
    }));
    g.addEventListener('mouseleave', () => highlight(null));
    scene.append(g);
  }
  function clipCard(g, rect, key) {
    const id = `${instanceId}-clip-${key}`;
    const clip = svg('clipPath', { id });
    clip.append(svg('rect', { x: rect.x + 2, y: rect.y + 2, width: Math.max(0, rect.width - 4), height: Math.max(0, rect.height - 4), rx: 8 }));
    defs.append(clip);
    const inner = svg('g', { 'clip-path': `url(#${id})` });
    for (const child of [...g.children]) if (child.tagName.toLowerCase() === 'text' && !child.classList.contains('endpoint-role')) inner.append(child);
    g.append(inner);
  }
  function terminal(t, dir) {
    const isIn = dir === '输入';
    const sideCls = isIn ? 'in' : 'out';
    const compact = t.height <= 44;
    const textX = t.x + (isIn ? 13 : 14);
    const titleY = t.y + (compact ? 17 : 20);
    const subTop = t.y + (compact ? 23 : 27);
    const g = svg('g', {
      class: `terminal terminal-${sideCls}` + (focus?.type === 'port' && focus.ownerNodeId === '$self' && focus.portId === t.port.id ? ' selected' : ''), tabindex: 0, role: 'button'
    });
    const metaText = [t.port.medium, t.port.counterpart].filter(Boolean).join(' · ');
    g.append(svg('rect', {
      x: t.x,
      y: t.y,
      width: t.width,
      height: t.height,
      rx: 8,
      class: 'card'
    }), svg('path', {
      d: `M ${isIn ? t.x + 2.5 : t.x + t.width - 2.5} ${t.y + 6} V ${t.y + t.height - 6}`,
      class: `term-accent-${sideCls}`
    }), svg('text', {
      x: textX,
      y: titleY,
      class: 'terminal-label'
    }, truncateVisual(t.port.label, (t.width - 30) / 13.6)), svg('rect', {
      x: textX,
      y: subTop,
      width: 28,
      height: 14,
      rx: 4,
      class: `term-pill-${sideCls}`
    }), svg('text', {
      x: textX + 14,
      y: subTop + 10.5,
      'text-anchor': 'middle',
      class: `term-pill-text term-pill-text-${sideCls}`
    }, dir), svg('text', {
      x: textX + 34,
      y: subTop + 10.5,
      class: 'meta'
    }, truncateVisual(metaText, (t.width - 62) / 11)), svg('circle', {
      cx: t.pin.x,
      cy: t.pin.y,
      r: 5,
      fill: isIn ? 'var(--sem-in)' : 'var(--sem-out)',
      class: 'pin'
    }));
    g.append(svg('title', {}, [t.port.label, t.port.medium, t.port.protocol, t.port.counterpart].filter(Boolean).join(' · ')));
    clipCard(g, t, `terminal-${dir}-${l.inputRail.indexOf(t)}-${l.outputRail.indexOf(t)}`);
    g.dataset.port = t.port.id;
    g.dataset.direction = isIn ? 'from' : 'to';
    g.addEventListener('click', () => startPeel(t.port, isIn ? 'forward' : 'backward'));
    g.addEventListener('mouseenter', () => highlight({
      type: 'port', ownerNodeId: '$self', portId: t.port.id, side: sideCls, data: t.port
    }));
    g.addEventListener('mouseleave', () => highlight(null));
    scene.append(g);
  }
  l.inputRail.forEach(t => terminal(t, '输入'));
  l.outputRail.forEach(t => terminal(t, '输出'));
  for (const b of l.blocks) {
    const n = b.node,
      belongs = !f || f.steps.some(s => s.nodeId === n.id),
      match = !focus || focus.type !== 'node' || focus.data.id === n.id || l.links.some(link => relevant(link) && (link.from.node === n.id || link.to.node === n.id));
    const roleKind = n.role === 'store' ? 'store' : n.role === 'foundation' ? 'foundation' : n.role === 'station' ? (n.stage || 'process') : 'process';
    const g = svg('g', {
      tabindex: 0, role: 'button', class: `block block-${roleKind}` + (!belongs || !match ? ' fade' : '') + (state.selected?.type === 'node' && state.selected.id === n.id ? ' selected' : '')
    });
    g.dataset.node = n.id;
    g.append(svg('text', { x: b.x + b.width - 15, y: b.y - 8, 'text-anchor': 'end', class: 'endpoint-role source-role' }, '发出'),
      svg('text', { x: b.x + b.width - 15, y: b.y - 8, 'text-anchor': 'end', class: 'endpoint-role target-role' }, '接收'));
    const reachedHop = peelProjection().nodes.get(n.id);
    if (f?.steps[state.step]?.nodeId === n.id || (state.peel && reachedHop === state.peel.depth)) g.classList.add('flow-active-card');
    const roleColor = {
      store: 'var(--sem-store)',
      foundation: 'var(--sem-found)',
      entry: 'var(--sem-in)',
      check: 'var(--sem-store)',
      output: 'var(--sem-out)',
      process: 'var(--sem-proc)'
    }[roleKind] || 'var(--sem-proc)';
    const statusColor = n.status?.state === 'violation' || n.status?.state === 'stale' ? 'var(--sem-err)' : n.status?.dirty || n.status?.state === 'changed' ? 'var(--sem-warn)' : 'var(--sem-ok)';
    const metaEl = svg('text', { x: b.x + 28, y: b.y + 28, class: 'meta' });
    metaEl.append(svg('tspan', { class: `role-tag role-tag-${roleKind}` }, (n.role === 'station' && n.stage ? n.stage : n.role).toUpperCase()),
      svg('tspan', {}, `  ·  L${n.level}  ·  ${n.status?.state || 'clean'}`));
    const hasTopBadge = Boolean(state.peel || state.concept || f);
    const titleLines = wrapVisualLines(n.name, Math.max(8, (b.width - 16 - (hasTopBadge ? 64 : 16)) / 16.8), b.height >= 140 ? 2 : 1);
    const footerY = b.y + b.height - 32;
    g.append(svg('rect', {
      x: b.x,
      y: b.y,
      width: b.width,
      height: b.height,
      rx: 10,
      class: 'card'
    }), svg('path', {
      d: `M ${b.x + 10} ${b.y + 2} H ${b.x + b.width - 10}`,
      stroke: roleColor,
      'stroke-width': 4,
      'stroke-linecap': 'round'
    }), svg('circle', {
      cx: b.x + 18,
      cy: b.y + 24,
      r: 4,
      fill: statusColor
    }), metaEl);
    titleLines.forEach((line, i) => { const title = svg('text', { x: b.x + 16, y: b.y + 46 + i * 19, class: 'card-title' }, line); title.append(svg('title', {}, n.name)); g.append(title); });
    const contextual = f && (f.steps[state.step]?.nodeId === n.id ? f.steps[state.step] : f.steps.find(step => step.nodeId === n.id));
    const description = contextual ? `[本链路] ${contextual.packet} → ${contextual.action}` : n.summary || '';
    const summaryStartY = b.y + 64 + (titleLines.length - 1) * 19;
    const portSummary = l.bundled && !l.layered;
    const bottomLimitY = Math.min(portSummary ? footerY - 26 : footerY - 8, !l.bundled ? b.y + 106 : Infinity);
    const room = bottomLimitY - summaryStartY;
    const summaryLines = wrapVisualLines(description, Math.max(10, (b.width - 32) / 13.4), room >= 30 ? 2 : room >= 14 ? 1 : 0);
    summaryLines.forEach((line, i) => g.append(svg('text', { x: b.x + 16, y: summaryStartY + i * 15, class: contextual ? 'card-summary context-role' : 'card-summary' }, line)));
    if (portSummary) g.append(svg('text', { x: b.x + 16, y: footerY - 11, class: 'port-summary' }, `输入 ${n.inputs.length} · 输出 ${n.outputs.length}`));
    if (!l.bundled) for (const [ports, pins, side] of [[n.inputs, b.inPins, 'in'], [n.outputs, b.outPins, 'out']]) {
      for (const p of ports) {
        const pin = pins[p.id];
        const portMaxUnits = Math.max(6, ((side === 'in' ? n.outputs : n.inputs).length ? b.width / 2 - 22 : b.width - 34) / 10.2);
        const text = svg('text', {
          x: pin.x + (side === 'in' ? 10 : -10),
          y: pin.y + 3,
          'text-anchor': side === 'in' ? 'start' : 'end',
          class: `port-label port-label-${side}`
        }, truncateVisual(p.label, portMaxUnits));
        text.append(svg('title', {}, [p.label, p.medium, p.protocol, p.counterpart].filter(Boolean).join(' · ')));
        const dot = svg('circle', { cx: pin.x, cy: pin.y, r: 6, fill: colors[p.medium] || colors.contract, class: 'pin port-target', tabindex: 0, role: 'button' });
        const portFocus = { type: 'port', ownerNodeId: n.id, portId: p.id, side, data: p };
        for (const item of [dot, text]) {
          item.classList.add('port-target');
          item.addEventListener('mouseenter', e => { e.stopPropagation(); highlight(portFocus); });
          item.addEventListener('mouseleave', e => { e.stopPropagation(); highlight(null); });
          item.addEventListener('click', e => { e.stopPropagation(); select('port', p, n.id, side); });
        }
        dot.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); select('port', p, n.id, side); } });
        g.append(dot, text);
      }
    }
    g.append(svg('line', {
      x1: b.x + 12,
      y1: footerY,
      x2: b.x + b.width - 12,
      y2: footerY,
      class: 'footer-divider'
    }));
    const metrics = n.metrics || {};
    const metric = metrics.dirtyFileCount ? `${metrics.dirtyFileCount} 变更` : metrics.fileCount ? `${metrics.fileCount} 文件${metrics.routeCount ? ` · ${metrics.routeCount} 路由` : ''}` : metrics.dbTableCount ? `${metrics.dbTableCount} 表` : '暂无指标';
    g.append(svg('text', {
      x: b.x + 16, y: footerY + 20,
      class: metrics.dirtyFileCount || (state.filter === 'gaps' && n.cognition.gapCount) ? 'footer-metric dirty' : 'footer-metric'
    }, truncateVisual(state.filter === 'gaps' && n.cognition.gapCount ? `${n.cognition.gapCount} 缺口` : metric, Math.max(0, (b.width - 32 - (n.children.length ? 96 : 0) - (overlay?.nodeBadges?.[n.id] ? 70 : 0)) / 10))));
    const projectionBadge = state.peel && reachedHop ? `H${reachedHop}` : state.concept && conceptMatches(n.id) ? (concept().enforcedNodeIds.includes(n.id) ? '🛡防线' : '子树') : null;
    if (projectionBadge) {
      g.append(svg('rect', { x: b.x + b.width - 54, y: b.y + 12, width: 42, height: 22, rx: 11, class: state.peel ? 'peel-badge' : 'concept-badge' }),
        svg('text', { x: b.x + b.width - 33, y: b.y + 27, 'text-anchor': 'middle', class: 'flow-badge-text' }, projectionBadge));
    }
    if (n.children.length) {
      const enter = svg('text', {
        x: b.x + b.width - 15,
        y: footerY + 20,
        'text-anchor': 'end',
        class: 'enter'
      }, `进入内部 (${n.children.length}) →`);
      enter.addEventListener('click', e => {
        e.stopPropagation();
        navigate(n.id);
      });
      g.append(enter);
    }
    if (f) {
      const steps = f.steps.map((step, index) => step.nodeId === n.id ? index + 1 : null).filter(Boolean);
      if (steps.length) {
        const text = steps.join(' · '),
          badgeWidth = Math.max(25, text.length * 7 + 16);
        const active = steps.includes(state.step + 1);
        g.append(svg('rect', {
          x: b.x + b.width - badgeWidth - 12,
          y: b.y + 12,
          width: badgeWidth,
          height: 22,
          rx: 11,
          class: active ? 'flow-badge active' : 'flow-badge'
        }), svg('text', {
          x: b.x + b.width - 12 - badgeWidth / 2,
          y: b.y + 27,
          'text-anchor': 'middle',
          class: 'flow-badge-text'
        }, text));
      }
    }
    const marked = overlay?.highlightedNodeIds?.includes(n.id);
    g.classList.toggle('overlay-highlight', !!marked);
    const badge = overlay?.nodeBadges?.[n.id];
    if (badge) { const label = String(badge); const width = Math.min(b.width - 20, Math.max(46, label.length * 12 + 14)); g.append(svg('rect', { x: b.x + b.width - width - 10, y: footerY + 5, width, height: 22, rx: 6, class: 'overlay-badge' }), svg('text', { x: b.x + b.width - width / 2 - 10, y: footerY + 20, 'text-anchor': 'middle', class: 'overlay-badge-text' }, label)); }
    clipCard(g, b, `block-${l.blocks.indexOf(b)}`);
    g.addEventListener('click', () => select('node', n));

    g.addEventListener('mouseenter', () => highlight({
      type: 'node',
      data: n
    }));
    g.addEventListener('mouseleave', () => highlight(null));
    scene.append(g);
  }
  scene.append(labelsLayer);
  highlight(state.hover, true);
}
function positionLabel(labelEl, tx, ty) {
  labelEl.setAttribute('transform', `translate(${tx} ${ty})`);
  labelEl.dataset.tx = tx;
  labelEl.dataset.ty = ty;
  if (labelEl._leader) {
    const x2 = Number(labelEl.dataset.x) + tx;
    const y2 = Number(labelEl.dataset.y) - 10 + ty;
    const dist = Math.hypot(x2 - Number(labelEl.dataset.anchorX), y2 - Number(labelEl.dataset.anchorY));
    labelEl._leader.setAttribute('x2', x2);
    labelEl._leader.setAttribute('y2', y2);
    labelEl._leader.setAttribute('visibility', dist > 18 ? 'visible' : 'hidden');
  }
}
function highlight(hover, force = false) {
  if (drag?.moved && !force) return;
  const selected = resolvedSelection();
  if (hover?.type === 'link' && selected && selected.type !== 'link') {
    state.hover = null;
    if (!force) return;
  } else {
    state.hover = hover;
  }
  const focus = state.hover || selected;
  const currentFlow = flow();
  const matches = link => matchesFocus(link, focus);
  const calmMode = !focus && !currentFlow && !state.peel && !state.concept && state.filter === 'all' && state.layout.links.length > 8;
  $('scene').classList.toggle('calm-canvas', calmMode);
  const projection = peelProjection();
  const activeLinks = state.layout.links.filter(link => visibleLink(link) && (
    state.peel ? projection.links.has(link.id) : state.concept ? false :
      matches(link) && (!currentFlow || (currentFlow.outputLinkId === link.id || currentFlow.steps.some(step => step.linkId === link.id)))));
  const activeIds = new Set(activeLinks.map(link => link.id));
  for (const g of $('scene').querySelectorAll('.edge')) {
    const active = activeIds.has(g.dataset.link);
    g.classList.toggle('fade', !active);
    const sem = g.dataset.semantic;
    const calmArrow = sem === 'in' ? 'calm-in' : sem === 'out' ? 'calm-out' : sem === 'store' ? 'calm-store' : 'calm';
    g.querySelector('.edge-path').setAttribute('marker-end', `url(#${instanceId}-arrow-${calmMode && sem !== 'debt' ? calmArrow : g.dataset.medium})`);
    g.classList.toggle('edge-active', !!focus && active);

  }
  const showFullLabels = state.layout.links.length <= 10 || Boolean(focus || currentFlow || state.peel);
  const customLabels = state.labelOffsets[state.id] || {};
  const visibleLabels = [];
  for (const label of $('scene').querySelectorAll('.edge-label-group, .bundle-pill')) {
    const visible = activeIds.has(label.dataset.link) && showFullLabels;
    label.style.display = visible ? '' : 'none';
    label._leader?.setAttribute('visibility', 'hidden');
    if (!visible) continue;
    const custom = customLabels[label.dataset.labelKey];
    if (custom) positionLabel(label, custom.dx, custom.dy);
    else {
      positionLabel(label, 0, 0);
      visibleLabels.push({ element: label, x: Number(label.dataset.x), y: Number(label.dataset.y), width: Number(label.dataset.width) });
    }
  }
  const obstacles = [...state.layout.blocks, ...state.layout.inputRail, ...state.layout.outputRail];
  for (const label of separateLabels(visibleLabels, obstacles)) {
    const dy = label.y - Number(label.element.dataset.y);
    positionLabel(label.element, 0, dy);
  }
  for (const g of $('scene').querySelectorAll('.block')) {
    g.classList.toggle('role-source', focus?.type === 'link' && focus.data.from.node === g.dataset.node);
    g.classList.toggle('role-target', focus?.type === 'link' && focus.data.to.node === g.dataset.node);
    const related = activeLinks.some(link => link.from.node === g.dataset.node || link.to.node === g.dataset.node);
    const direct = focus?.type === 'node' && focus.data.id === g.dataset.node;
    const inFlow = currentFlow?.steps.some(step => step.nodeId === g.dataset.node);
    g.classList.toggle('overlay-dim', !!overlay?.dimUnmatched && !overlay.highlightedNodeIds?.includes(g.dataset.node));
    g.classList.toggle('fade', state.peel ? !projection.nodes.has(g.dataset.node) : state.concept ? !conceptMatches(g.dataset.node) : focus ? !(related || direct) : currentFlow ? !(related || inFlow) : false);
  }
  for (const g of $('scene').querySelectorAll('.terminal')) {
    const related = activeLinks.some(link => link[g.dataset.direction].node === '$self' && link[g.dataset.direction].port === g.dataset.port);
    const direct = focus?.type === 'port' && focus.ownerNodeId === '$self' && focus.portId === g.dataset.port;
    g.classList.toggle('fade', state.peel ? !projection.terminals.has(g.dataset.port) : state.concept ? true : focus || currentFlow ? !(related || direct) : false);
  }
}
function section(root, title) {
  root.append(el('h3', title));
}
function listing(root, items, render) {
  for (const item of items || []) root.append(render(item));
}
async function evidence(url) {
  const seq = ++evidenceSeq;
  const root = $('inspector');
  let box = $('evidence-view');
  if (!box) {
    box = el('div');
    box.id = 'evidence-view';
    root.append(box);
  }
  box.textContent = '正在读取证据…';
  try {
    const parsed = new URL(url, 'http://viewer.local');
    const req = parsed.pathname.endsWith('sql-evidence') ? { kind: 'sql', target: parsed.searchParams.get('target') } : { kind: 'file', file: parsed.searchParams.get('file'), line: Number(parsed.searchParams.get('line') || 1) };
    let data;
    if (options.onReadEvidence) data = await options.onReadEvidence(req);
    else if (embedded) throw new Error('当前宿主未提供证据预览');
    else { const r = await fetch(apiBase + url); data = await r.json(); if (!r.ok) throw new Error(data.error || '证据读取失败'); }
    if (seq !== evidenceSeq || !box.isConnected) return;
    box.replaceChildren();
    for (const item of Array.isArray(data) ? data : [data]) {
      const snippet = item.snippet || item;
      const head = el('div', undefined, 'evidence-head'); head.append(el('strong', `${item.operation || '源码'} · ${snippet.file || item.file || ''}`), button('关闭 ×', () => box.remove())); box.append(head);
      if (snippet.kind === 'directory') box.append(el('pre', snippet.entries.join('\n'), 'code')); else { const pre = el('pre', undefined, 'code'); const highlight = snippet.highlightLine || item.highlightLine || req.line; (snippet.content || '').split('\n').forEach((line, i) => { const number = (snippet.startLine || 1) + i; pre.append(el('div', `${String(number).padStart(5)}  ${line}`, number === highlight ? 'evidence-highlight' : '')); }); box.append(pre); }
    }
    box.scrollIntoView({
      block: 'nearest'
    });
  } catch (e) {
    if (seq === evidenceSeq && box.isConnected) box.textContent = e.message;
  }
}
const evidenceButton = (file, line = 1, label = file) => button(label, () => evidence(`/api/evidence?file=${encodeURIComponent(file)}&line=${line}`), 'item');
function rich(target, text) {
  for (const token of tokenizeRichText(decodeDisplayText(text))) target.append(token.kind === 'code' ? el('code', token.value, 'inline-code') : document.createTextNode(token.value));
}
function inspectorCard(title) {
  const card = el('details', undefined, 'insp-card');
  card.open = true;
  card.append(el('summary', title));
  return card;
}
function inspectorRow(label, value) {
  const row = el('div', undefined, 'insp-kv');
  const content = el('span');
  rich(content, value);
  row.append(el('span', label), content);
  return row;
}
function linkEvidenceCard(edges) {
  const card = inspectorCard('证据边');
  if (!edges.length) card.append(el('p', '暂无扫描证据边'));
  for (const edge of edges) card.append(inspectorRow(edge.kind, edge.id));
  return card;
}
function prose(text) {
  const box = el('div', undefined, 'insp-prose'); const paragraphs = splitProseParagraphs(text);
  const content = el('div'); const draw = expanded => { content.replaceChildren(); const parts = expanded ? paragraphs : [truncateVisual(paragraphs[0] || '', 180)]; for (const part of parts) { const p = el('p'); rich(p, part); content.append(p); } };
  box.append(content); const long = decodeDisplayText(text).length > 220; draw(!long);
  if (long) { let expanded = false; const toggle = button(`展开完整说明（共 ${decodeDisplayText(text).length} 字）`, () => { expanded = !expanded; draw(expanded); toggle.textContent = expanded ? '收起说明' : `展开完整说明（共 ${decodeDisplayText(text).length} 字）`; }, 'prose-toggle'); box.append(toggle); } return box;
}
function truthItem(item) {
  const card = el('div', undefined, 'truth-item'); card.append(el('span', item.code || 'validation', 'badge'));
  const id = item.nodeId || item.moduleId; if (id) card.append(el('strong', state.model.nodes[id]?.name || id));
  for (const [key, value] of Object.entries(item)) { if (['code', 'nodeId', 'moduleId'].includes(key) || value == null) continue; const p = el('p'); rich(p, `${key}: ${typeof value === 'object' ? Object.entries(value).map(([k,v]) => `${k}: ${v}`).join(' · ') : value}`); card.append(p); } return card;
}
function renderInspector() {
  const root = $('inspector');
  evidenceSeq++;
  root.replaceChildren();
  $('inspect-tab').classList.toggle('active', state.tab === 'inspect');
  $('truth-tab').classList.toggle('active', state.tab === 'truth');
  if (state.tab === 'truth') {
    const c = state.model.nodes[state.model.rootId]?.cognition || {
      factLinkCount: state.model.validation?.epistemicSummary?.FACT || 0,
      inferenceLinkCount: state.model.validation?.epistemicSummary?.INFERENCE || 0,
      debtLinkCount: state.model.validation?.epistemicSummary?.DEBT || 0,
      conflictLinkCount: state.model.validation?.epistemicSummary?.CONFLICT || 0,
    };
    const breakdown = el('div', undefined, 'epistemic-breakdown');
    for (const [kind, count] of [['FACT', c.factLinkCount], ['INFERENCE', c.inferenceLinkCount], ['DEBT', c.debtLinkCount], ['CONFLICT', c.conflictLinkCount]]) breakdown.append(el('span', `${kind} ${count}`, `epistemic-pill ${kind.toLowerCase()}`));
    root.append(breakdown);
    section(root, '端口守恒校验');
    root.append(el('p', state.model.validation.ok ? '✓ 校验通过 · 0 错误' : `${state.model.validation.errors.length} 个错误`));
    listing(root, state.model.validation.errors, truthItem);
    section(root, '未声明的真实耦合');
    root.append(el('p', '以下依赖来自静态扫描，是真实代码中尚未明确绘入概念连线的耦合。'));
    listing(root, state.model.validation.warnings.filter(w => w.code === 'undeclared_coupling'), w => {
      const d = el('details'),
        s = el('summary', `${w.from} → ${w.to} · ${w.runtimeCount} 处`);
      d.append(s);
      for (const sample of w.samples || []) if (sample.from) d.append(evidenceButton(sample.from, 1, `${sample.from} → ${sample.to}${sample.typeOnly ? ' [type]' : ''}`));
      return d;
    });
    const otherWarnings = state.model.validation.warnings.filter(w => w.code !== 'undeclared_coupling');
    for (const code of [...new Set(otherWarnings.map(w => w.code))]) {
      section(root, code);
      for (const warning of otherWarnings.filter(w => w.code === code)) root.append(truthItem(warning));
    }
    section(root, '扫描变更摘要 (facts.diff)');
    const diff = state.model.diff || {};
    root.append(el('p', `状态：${diff.status || 'clean'} · 变更模块：${(diff.dirtyModules || []).length} · 新增边：${(diff.addedEdges || []).length} · 移除边：${(diff.removedEdges || []).length}`));
    if (diff.addedNodes?.length) root.append(el('p', `新增模块：${diff.addedNodes.join(', ')}`));
    if (diff.removedNodes?.length) root.append(el('p', `移除模块：${diff.removedNodes.join(', ')}`));
    if (diff.addedEdges?.length) root.append(el('p', `新增依赖：${diff.addedEdges.join(', ')}`));
    if (diff.removedEdges?.length) root.append(el('p', `移除依赖：${diff.removedEdges.join(', ')}`));
    section(root, '未纳管源码目录');
    const unmapped = state.model.unmappedTerritories || [];
    if (!unmapped.length) root.append(el('p', '✓ 无未纳管源码目录'));
    for (const item of unmapped) {
      root.append(truthItem({ code: 'unmapped_territory', path: item.path, trackedSourceFiles: item.trackedSourceFiles }));
    }
    section(root, '受影响模块');
    for (const n of Object.values(state.model.nodes).filter(n => n.status?.dirty && n.moduleId && n.role !== 'station' && n.role !== 'component')) {
      root.append(button(`L${n.level} · ${n.name} · ${n.status.state}`, () => { if (n.children.length) navigate(n.id); else { navigate(n.parentId); select('node', n); } }, 'item'));
    }
    return;
  }
  if (state.concept) {
    const c = concept();
    const header = el('div', undefined, 'insp-header');
    header.append(el('span', '概念防线投影', 'badge'), el('h2', c.name));
    const invariants = inspectorCard(`防线不变量 · ${c.invariants.length}`);
    for (const invariant of c.invariants) invariants.append(button(`${invariant.nodeName} · ${invariant.text}`, () => {
      const target = state.model.nodes[invariant.nodeId];
      if (target.id === state.id) { state.selected = null; render(); }
      else { navigate(target.parentId || target.id); select('node', target); }
    }, 'item'));
    root.append(header, prose(c.summary), invariants);
    if (!state.selected) return;
  }
  const s = resolvedSelection(),
    data = s?.data || node();
  if (s?.type === 'matrix') {
    const header = el('div', undefined, 'insp-header');
    header.append(el('h2', `交互矩阵 · ${data.count} 条契约`));
    root.append(header);
    for (const link of data.members) {
      const part = el('div', undefined, 'member-contract');
      const endpoint = (ref, from) => { const n = ref.node === '$self' ? node() : state.model.nodes[ref.node]; const ports = ref.node === '$self' ? (from ? n.inputs : n.outputs) : (from ? n.outputs : n.inputs); return `${n.name} · ${ports.find(p => p.id === ref.port)?.label || ref.port || '无端口'}`; };
      const endpoints = el('p');
      rich(endpoints, `${endpoint(link.from, true)} → ${endpoint(link.to, false)}`);
      const reason = el('p');
      rich(reason, link.epistemic.reason);
      part.append(el('strong', link.label), endpoints, el('span', link.epistemic.kind, `epistemic-pill ${link.epistemic.kind.toLowerCase()}`), reason);
      for (const evidence of link.epistemic.evidenceEdges) part.append(el('p', `${evidence.kind} · ${evidence.id}`));
      root.append(part);
    }
    return;
  }
  if (s?.type === 'link' || s?.type === 'port') {
    const isLink = s.type === 'link';
    const topLabel = isLink ? '交互契约' : s.side === 'in' ? '输入端口' : '输出端口';
    const topCls = isLink ? 'badge badge-process' : s.side === 'in' ? 'badge badge-in' : 'badge badge-out';
    const header = el('div', undefined, 'insp-header');
    header.append(el('span', topLabel, topCls), el('h2', data.label));
    if (isLink) {
      const formatEnd = (ref, from) => {
        const owner = ref.node === '$self' ? node() : state.model.nodes[ref.node];
        const ports = ref.node === '$self' ? (from ? owner.inputs : owner.outputs) : (from ? owner.outputs : owner.inputs);
        return `${owner.name} (${ports.find(port => port.id === ref.port)?.label || ref.port || '无端口'})`;
      };
      const endpoints = el('p');
      rich(endpoints, `${formatEnd(data.from, true)} → ${formatEnd(data.to, false)}`);
      header.append(endpoints);
    }
    root.append(header);
    if (data.detail) {
      const detail = el('p');
      rich(detail, data.detail);
      root.append(detail);
    }
    if (isLink && data.bundled) {
      const name = ref => ref.node === '$self' ? '边界' : state.model.nodes[ref.node].name;
      root.append(el('h3', `${name(data.from)} → ${name(data.to)} · 聚合通道 (${data.count} 条交互)`));
      root.append(button(`在画布摊开这 ${data.count} 条明细线`, () => {
        (state.expandedPairs[state.id] ||= new Set()).add(`${data.from.node}=>${data.to.node}`);
        state.selected = null; state.hover = null; render();
      }, 'item'));
      for (const ref of [data.from, data.to]) {
        const target = state.model.nodes[ref.node];
        if (target?.children.length) root.append(button(`进入「${target.name}」内部查看 →`, () => navigate(target.id), 'item'));
      }
      for (const member of data.members) {
        const detail = el('div', undefined, 'member-contract');
        const portName = (ref, side) => {
          const target = ref.node === '$self' ? node() : state.model.nodes[ref.node];
          const ports = ref.node === '$self' ? (side === 'from' ? target.inputs : target.outputs) : (side === 'from' ? target.outputs : target.inputs);
          return ports.find(port => port.id === ref.port)?.label || ref.port || target.name;
        };
        const endpoints = el('p');
        rich(endpoints, `${portName(member.from, 'from')} → ${portName(member.to, 'to')}`);
        const reason = el('p');
        rich(reason, member.epistemic.reason);
        detail.append(el('strong', member.label), endpoints, el('span', member.medium, 'badge'),
          el('span', member.epistemic.kind, `epistemic-pill ${member.epistemic.kind.toLowerCase()}`), reason);
        if (member.epistemic.evidenceEdges.length) detail.append(linkEvidenceCard(member.epistemic.evidenceEdges));
        root.append(detail);
      }
    }
    if (isLink) {
      const pair = `${data.from.node}=>${data.to.node}`;
      if (state.expandedPairs[state.id]?.has(pair)) root.append(button('收回为聚合通道', () => { state.expandedPairs[state.id].delete(pair); state.selected = null; state.hover = null; render(); }, 'item'));
      const e = data.epistemic;
      const titles = { FACT: '✓ FACT · 静态扫描实证', INFERENCE: '◎ INFERENCE · 跨边界语义推导', DEBT: '⚠ DEBT · 治理债', CONFLICT: '⚠ CONFLICT · 证据冲突' };
      const reason = el('p');
      rich(reason, e.reason);
      root.append(el('p', titles[e.kind], `epistemic-pill ${e.kind.toLowerCase()}`), reason, linkEvidenceCard(e.evidenceEdges));
    }
    const metadata = inspectorCard(isLink ? '契约信息' : '端口信息');
    for (const [key, label] of [['medium', '媒介'], ['protocol', '协议'], ['counterpart', '对端'], ['kind', '类型'], ['coveredEdges', '覆盖依赖']]) {
      const value = data[key];
      if (value) metadata.append(inspectorRow(label, typeof value === 'object' ? JSON.stringify(value) : value));
    }
    if (metadata.childElementCount > 1) root.append(metadata);
    return;
  }
  const nodeState = data.status?.state || 'clean';
  const header = el('div', undefined, 'insp-header');
  header.append(el('span', data.role, `badge badge-${data.role}`), el('span', `L${data.level}`, 'badge'), el('span', nodeState, `badge badge-${nodeState}`), el('h2', data.name));
  if (data.subtitle) header.append(el('p', data.subtitle));
  if (data.children.length && data.id !== state.id) header.append(button(`进入内部结构 (${data.children.length}) →`, () => navigate(data.id), 'item'));
  root.append(header);
  const m = data.metrics || {}, cognition = data.cognition; const grid = el('div', undefined, 'insp-kpi-grid');
  for (const [label, value] of [['文件', `${m.fileCount || 0}${m.dirtyFileCount ? ` · ${m.dirtyFileCount} 变更` : ''}`], ['路由', m.routeCount || 0], ['数据库', m.dbTableCount ? `表 ${m.dbTableCount}` : `读${m.dbReadCount || 0}/写${m.dbWriteCount || 0}`], ['实证 / 推导', `${cognition.factLinkCount} / ${cognition.inferenceLinkCount}`]]) { const tile = el('div'); tile.append(el('small', label), el('strong', String(value))); grid.append(tile); } root.append(grid, prose(data.summary));
  const contextualSteps = flow()?.steps.filter(step => step.nodeId === data.id) || [];
  if (contextualSteps.length) {
    const box = el('div', undefined, 'context-box'); box.append(el('strong', '本链路上下文角色'));
    for (const step of contextualSteps) box.append(el('p', `第 ${step.order} 步 · 收到：${step.packet} → 动作：${step.action}`));
    root.append(box);
  }
  const why = el('details', undefined, 'insp-card'); why.open = Boolean(data.why); why.append(el('summary', '为什么这样设计'), prose(data.why || '暂无说明')); root.append(why);
  for (const [key, title] of [['owns', '核心职责'], ['invariants', '关键不变量']]) {
    const card = el('details', undefined, 'insp-card'); card.open = Boolean(data[key].length); card.append(el('summary', `${title} · ${data[key].length}`));
    const ul = el('ul');
    listing(ul, data[key], v => { const li = el('li'); rich(li, v); return li; });
    card.append(ul); root.append(card);
  }
  if (state.concept) root.append(el('p', concept().enforcedNodeIds.includes(data.id) ? '直接执行不变量' : '子树包含防线或概念提及'));
  for (const [key, title, side] of [['inputs', '输入端口', 'in'], ['outputs', '输出端口', 'out']]) {
    const card = el('details', undefined, 'insp-card'); card.open = data[key].length > 0 && data[key].length <= 8; card.append(el('summary', `${title} · ${data[key].length}`));
    const list = el('div'); let expanded = false;
    const draw = () => { list.replaceChildren(); for (const p of expanded ? data[key] : data[key].slice(0, 6)) {
      const btn = button('', () => data.id === state.id ? startPeel(p, side === 'in' ? 'forward' : 'backward') : select('port', p, data.id, side), `item port-item port-${side}`);
      const top = el('div'); top.append(el('span', side === 'in' ? '输入' : '输出', `port-dir-tag ${side}`), el('span', ` ${p.medium}${p.counterpart ? ` · ${p.counterpart}` : ''}`));
      btn.append(top, el('div', p.label)); list.append(btn);
    } if (data[key].length > 6) list.append(button(expanded ? '收起端口' : `显示其余 ${data[key].length - 6} 个端口`, () => { expanded = !expanded; draw(); }, 'item')); };
    draw(); card.append(list); root.append(card);
  }
  const details = el('details', undefined, 'insp-card'); details.append(el('summary', '详细 SQL 与认知指标'));
  for (const [field, title] of [['dbInitiated', '发起 SQL'], ['dbReceived', '收到 SQL']]) { const db = m[field]; details.append(el('p', db ? `${title}：读 ${db.read} / 写 ${db.write} / 函数 ${db.fn}` : `${title}：不适用`)); }
  details.append(el('p', `冲突 ${cognition.conflictLinkCount} · 缺口 ${cognition.gapCount}`)); root.append(details);
  const groups = [['源码文件', data.evidenceFiles || [], e => evidenceButton(e)], ['HTTP 路由', m.routes || [], r => evidenceButton(r.file, r.line, `${r.method} ${r.path}`)], ['数据库对象', m.topDbObjects || [], o => { const name = typeof o === 'string' ? o : o.id || o.name || o.target; return button(name, () => evidence('/api/sql-evidence?target=' + encodeURIComponent(name)), 'item'); }]];
  const evidenceCard = el('details', undefined, 'insp-card'); evidenceCard.open = true; evidenceCard.append(el('summary', `真实代码与 SQL 证据 · ${groups.reduce((n, g) => n + g[1].length, 0)}`));
  for (const [title, items, renderItem] of groups) { if (!items.length) continue; evidenceCard.append(el('h4', title)); const list = el('div'); let expanded = false; const draw = () => { list.replaceChildren(); for (const item of expanded ? items : items.slice(0, 8)) { const entry = renderItem(item); entry.classList.add('evidence-item'); list.append(entry); } if (items.length > 8) list.append(button(expanded ? '收起' : `显示全部 ${items.length} 项`, () => { expanded = !expanded; draw(); }, 'item')); }; draw(); evidenceCard.append(list); } root.append(evidenceCard);

}
function renderStory() {
  const bar = $('story'),
    f = flow();
  bar.hidden = !f && !state.peel;
  if (state.peel) {
    bar.replaceChildren();
    const p = state.peel, hop = p.trace.hops.find(h => h.hop === p.depth);
    const prev = button('◀ 收回一跳', () => peelStep(-1)); prev.disabled = p.depth <= 1;
    const next = button('继续剥开 ▶', () => peelStep(1)); next.disabled = p.depth >= p.trace.maxHop;
    const all = button('展开全链', () => { p.depth = p.trace.maxHop; render(); }); all.disabled = !p.trace.maxHop;
    bar.append(prev, next, all, button('退出追踪', () => { state.peel = null; state.selected = null; render(); }));
    bar.append(el('strong', `${p.direction === 'forward' ? '输入剥洋葱' : '输出逆向溯源'} · ${p.port.label} · 第 ${p.depth} / ${p.trace.maxHop} 跳`));
    const names = (hop?.nodeIds || []).map(id => state.model.nodes[id].name);
    const terminals = (hop?.terminalPorts || []).map(id => [...node().inputs, ...node().outputs].find(port => port.id === id)?.label || id);
    const links = (hop?.linkIds || []).map(id => node().links.find(link => link.id === id)?.label || id);
    bar.append(el('div', [...names, ...terminals].join('、') + (links.length ? ` · ${links.join('、')}` : '暂无可追踪的交互')));
    for (const stopped of p.trace.stoppedNodes || []) bar.append(el('div', `止步于 ${state.model.nodes[stopped.nodeId]?.name || stopped.nodeId}：${stopped.reason}`));
    return;
  }
  if (!f) return;
  bar.replaceChildren();
  const step = f.steps[state.step];
  bar.append(button('‹', () => stepBy(-1)), button('›', () => stepBy(1)), button(state.playing ? '暂停' : '自动播放', () => {
    if (state.playing) {
      clearInterval(state.playing);
      state.playing = null;
    } else state.playing = setInterval(() => stepBy(1), 2200);
    renderStory();
  }), el('strong', ` ${state.step + 1} / ${f.steps.length} · ${state.model.nodes[step.nodeId].name} · ${step.packet}`), el('div', step.action));
}
function stepBy(d) {
  const f = flow();
  if (!f) return;
  state.step = (state.step + d + f.steps.length) % f.steps.length;
  renderCanvas();
  renderInspector();
  transform();
  renderStory();
}
function renderMatrix() {
  const root = $('matrix-view');
  root.replaceChildren();
  root.append(el('p', '纵轴为发出方 · 横轴为接收方 · 点击任意数字格查看具体输入输出契约 · 零连线零交叉', 'matrix-description'));
  const table = el('table', undefined, 'matrix-table'), head = el('thead'), header = el('tr');
  header.append(el('th', '发出方 ↓ / 接收方 →'));
  const children = node().children.map(id => state.model.nodes[id]);
  function nodeHeader(n) {
    const roleKind = n.role === 'store' ? 'store' : n.role === 'foundation' ? 'foundation' : n.role === 'station' ? (n.stage || 'process') : 'process';
    const cell = el('th'), selectButton = button('', () => select('node', n), 'matrix-node');
    selectButton.append(el('span', '', `matrix-role-dot ${roleKind}`), document.createTextNode(n.name));
    selectButton.addEventListener('dblclick', () => { if (n.children.length) navigate(n.id); });
    const marked = overlay?.highlightedNodeIds?.includes(n.id);
    cell.classList.toggle('overlay-highlight', !!marked);
    cell.classList.toggle('overlay-dim', !!overlay?.dimUnmatched && !marked);
    cell.append(selectButton);
    if (overlay?.nodeBadges?.[n.id]) cell.append(el('span', String(overlay.nodeBadges[n.id]), 'overlay-matrix-badge'));
    if (n.children.length) cell.append(button('进入 →', () => navigate(n.id), 'matrix-enter'));
    return cell;
  }
  for (const child of children) header.append(nodeHeader(child));
  if (node().outputs.length) header.append(el('th', '外部输出', 'matrix-boundary-out'));
  head.append(header); table.append(head);
  const body = el('tbody');
  const rows = [...(node().inputs.length ? [null] : []), ...children];
  const cols = [...children, ...(node().outputs.length ? [null] : [])];
  for (const row of rows) {
    const tr = el('tr'); tr.append(row ? nodeHeader(row) : el('th', '外部输入', 'matrix-boundary-in'));
    for (const col of cols) {
      const td = el('td');
      if (row && col && row.id === col.id) { td.textContent = '—'; tr.append(td); continue; }
      const links = node().links.filter(link => link.from.node === (row?.id || '$self') && link.to.node === (col?.id || '$self') && visibleLink(link));
      if (!links.length) td.textContent = '·';
      else {
        const cellRole = !row ? ' cell-in' : !col ? ' cell-out' : (row.role === 'store' || col.role === 'store') ? ' cell-store' : '';
        const cell = button(String(links.length), () => {
          state.selected = { type:'matrix', ids:links.map(link => link.id) }; state.tab = 'inspect';
          $('drawer').classList.remove('hidden'); renderInspector();
        }, 'matrix-cell' + cellRole);
        cell.title = links.map(link => link.label).join('\n');
        for (const kind of [...new Set(links.map(link => link.epistemic.kind))]) cell.append(el('span', '●', `matrix-dot ${kind.toLowerCase()}`));
        td.append(cell);
      }
      tr.append(td);
    }
    body.append(tr);
  }
  table.append(body); root.append(table);
}
function applyViewMode() {
  const matrix = state.viewMode === 'matrix';
  $('canvas').style.display = matrix ? 'none' : '';
  $('matrix-view').hidden = !matrix;
  root.querySelector('.canvas-hint').hidden = matrix;
  if (matrix) { $('legend-panel').hidden = true; renderMatrix(); }
  $('view-diagram').classList.toggle('active', !matrix);
  $('view-matrix').classList.toggle('active', matrix);
}
function renderParseError(message) {
  let banner = root.querySelector('.parse-error-banner');
  if (!message) { banner?.remove(); return; }
  if (!banner) { banner = el('div', undefined, 'overlay-banner parse-error-banner'); $('viewport').append(banner); }
  banner.replaceChildren(el('strong', 'JSON 解析错误'), el('span', message), button('×', () => banner.remove(), 'overlay-dismiss'));
}
function render(doFit = false) {
  renderOverlay();
  renderHeader();
  if (!node()) {
    $('scene').replaceChildren();
    $('matrix-view').hidden = true;
    $('canvas').style.display = 'none';
    state.tab = 'truth';
    $('drawer').classList.remove('hidden');
    renderParseError(`模型根节点 "${state.model.rootId}" 缺失或无效（invalid_root），请查看右侧「真相与变更」排错。`);
    renderInspector();
    return;
  }
  renderParseError(null);
  renderCanvas();
  renderInspector();
  renderStory();
  applyViewMode();
  if (doFit || !state.view) fit();else transform();
}
async function refresh() {
  const seq = ++refreshSeq;
  const res = await fetch(apiBase + '/api/fractal');
  if (!res.ok) throw new Error('架构模型加载失败');
  const model = await res.json();
  if (seq !== refreshSeq) return;
  setModel(model);
}
function setModel(model) {
  if (destroyed) return;
  if (!model || typeof model !== 'object') throw new TypeError('Invalid FractalModel');
  const rawNodes = model.nodes || {};
  state.model = {
    ...model,
    concepts: model.concepts || [],
    validation: model.validation || { ok: true, errors: [], warnings: [] },
    nodes: Object.fromEntries(Object.entries(rawNodes).map(([id, n]) => [id, {
      ...n,
      flows: n.flows || [],
      cognition: n.cognition || { factLinkCount: 0, inferenceLinkCount: 0, debtLinkCount: 0, conflictLinkCount: 0, gapCount: 0 },
    }])),
  };
  options.onModelChange?.(state.model);
  if (!state.model.nodes[state.model.rootId]) {
    state.id = null;
    state.selected = null;
    state.hover = null;
    state.flow = null;
    state.peel = null;
    state.tab = 'truth';
    drag = null; if (dragFrame) { cancelAnimationFrame(dragFrame); dragFrame = null; }
    render(false);
    return;
  }
  if (!state.model.nodes[state.id]) state.id = state.model.rootId;
  if (state.concept && !concept()) state.concept = null;
  if (state.flow && !flow()) { state.flow = null; stopPlayback(); }
  if (flow()) state.step = Math.min(state.step, flow().steps.length - 1);
  if (state.peel) {
    const port = [...node().inputs, ...node().outputs].find(p => p.id === state.peel.port.id);
    if (!port) state.peel = null;
    else { state.peel.port = port; state.peel.trace = tracePortPath(state.model, state.id, port.id, state.peel.direction); state.peel.depth = Math.min(state.peel.depth, state.peel.trace.maxHop); }
  }
  if (state.selected?.type === 'node' && !state.model.nodes[state.selected.id]) state.selected = null;
  drag = null; if (dragFrame) { cancelAnimationFrame(dragFrame); dragFrame = null; }
  render(!state.view);
}
$('truth').onclick = () => {
  state.tab = 'truth';
  $('drawer').classList.remove('hidden');
  renderInspector();
};
$('inspect-tab').onclick = () => {
  state.tab = 'inspect';
  renderInspector();
};
$('truth-tab').onclick = () => {
  state.tab = 'truth';
  renderInspector();
};
$('close-drawer').onclick = () => { $('drawer').classList.add('hidden'); requestAnimationFrame(fit); };
$('drawer-toggle').onclick = () => { $('drawer').classList.toggle('hidden'); requestAnimationFrame(fit); };
$('back-level').onclick = () => { if (node().parentId) navigate(node().parentId); };
$('theme').onclick = () => {
  root.classList.toggle('dark');
};
if (options.theme === 'dark' || ((options.theme || 'auto') === 'auto' && window.matchMedia?.('(prefers-color-scheme: dark)').matches)) root.classList.add('dark');
if (options.defaultDrawerOpen === false || (options.defaultDrawerOpen === undefined && window.innerWidth <= 1000)) $('drawer').classList.add('hidden');
$('view-diagram').onclick = () => { state.viewMode = 'diagram'; if (state.selected?.type === 'matrix') state.selected = null; render(); fit(); };
$('view-matrix').onclick = () => { stopPlayback(); state.flow = null; state.peel = null; state.selected = null; state.hover = null; state.viewMode = 'matrix'; syncHash(); render(); };
$('fit').onclick = fit;
$('plus').onclick = () => zoom(1.2);
$('minus').onclick = () => zoom(1 / 1.2);
$('filter').onchange = e => {
  stopPlayback(); state.flow = null; state.peel = null; state.selected = null; state.hover = null;
  state.filter = e.target.value; syncHash(); render();
};
$('concept').onchange = e => {
  stopPlayback();
  state.concept = e.target.value || null; state.peel = null; state.flow = null;
  state.hover = null; state.selected = null; state.tab = 'inspect';
  clearProjectionFilter(); $('drawer').classList.remove('hidden'); syncHash(); render();
};
$('bundle-toggle').onclick = () => {
  if (state.flow || state.peel) return;
  state.bundled[state.id] = !state.layout.bundled;
  state.hover = null; state.selected = null; render();
};
$('reset-layout').onclick = () => {
  delete state.nodeOffsets[state.id];
  delete state.edgeOffsets[state.id];
  delete state.labelOffsets[state.id];
  delete state.expandedPairs[state.id];
  state.hover = null;
  render();
};
$('legend').onclick = () => {
  const p = $('legend-panel');
  p.hidden = !p.hidden;
  p.replaceChildren();
  p.append(el('div', '结构语义色（默认静默态一眼区分）', 'legend-section'));
  for (const [label, cssVar] of [
    ['输入 / 入口边界（外部进入）', 'var(--sem-in)'],
    ['输出 / 对外交付（系统产出）', 'var(--sem-out)'],
    ['核心处理与编排模块', 'var(--sem-proc)'],
    ['状态与数据仓（落库 / 读库）', 'var(--sem-store)'],
    ['共享契约与底座工具', 'var(--sem-found)'],
    ['变更 / 治理债虚线', 'var(--sem-warn)']
  ]) {
    const row = el('div');
    const swatch = el('span', '', 'legend-swatch');
    swatch.style.background = cssVar;
    row.append(swatch, document.createTextNode(label));
    p.append(row);
  }
  p.append(el('div', '聚焦点亮后的连线媒介', 'legend-section'));
  for (const [name, color] of Object.entries(colors)) {
    const row = el('div', `● ──▶  ${name}`);
    row.style.color = name === 'file' && (root.classList.contains('dark') || document.body.classList.contains('dark')) ? '#94a3b8' : color;
    p.append(row);
  }
  p.append(el('div', '底色断口：线路交叉 · ×N：聚合通道 · FACT / INFERENCE / DEBT / CONFLICT：证据分类'));
};
$('scan').onclick = async () => {
  $('scan').disabled = true;
  try {
    const r = await fetch(apiBase + '/api/scan', {
        method: 'POST'
      }),
      result = await r.json();
    if (!r.ok || result.code !== 0) alert(`扫描退出码 ${result.code ?? r.status}\n${result.output || result.error}`);
    await refresh();
  } catch (e) {
    alert(e.message);
  } finally {
    $('scan').disabled = state.model.preview;
  }
};
function zoom(factor, x = $('viewport').clientWidth / 2, y = $('viewport').clientHeight / 2) {
  const v = state.view,
    next = Math.max(.1, Math.min(4, v.scale * factor)),
    ratio = next / v.scale;
  v.x = x - (x - v.x) * ratio;
  v.y = y - (y - v.y) * ratio;
  v.scale = next;
  transform();
}
function clearFocusToOverview() {
  const hadProjection = Boolean(state.flow || state.peel || state.concept);
  const hadSelection = Boolean(state.selected);
  if (!hadProjection && !hadSelection) {
    if (state.hover) highlight(null);
    return false;
  }
  stopPlayback();
  state.selected = null;
  state.hover = null;
  state.flow = null;
  state.peel = null;
  state.concept = null;
  if (hadProjection) {
    syncHash();
    render();
  } else {
    for (const g of $('scene').querySelectorAll('.selected')) g.classList.remove('selected');
    highlight(null);
    renderInspector();
  }
  return true;
}
$('canvas').addEventListener('contextmenu', e => e.preventDefault());
$('canvas').addEventListener('auxclick', e => { if (e.button === 1) e.preventDefault(); });
$('canvas').addEventListener('dblclick', e => {
  const block = e.target.closest('.block');
  if (block) {
    if (state.model.nodes[block.dataset.node]?.children.length) navigate(block.dataset.node);
    return;
  }
  if (!e.target.closest('.terminal, .edge, .edge-label-group, .bundle-pill, .enter, .port-target')) fit();
});
$('scene').addEventListener('keydown', e => {
  if (!['Enter', ' '].includes(e.key)) return;
  const block = e.target.closest('.block'), terminal = e.target.closest('.terminal');
  if (block) { e.preventDefault(); select('node', state.model.nodes[block.dataset.node]); }
  if (terminal) { e.preventDefault(); const port = [...node().inputs, ...node().outputs].find(p => p.id === terminal.dataset.port); startPeel(port, terminal.dataset.direction === 'from' ? 'forward' : 'backward'); }
});
$('canvas').addEventListener('wheel', e => {
  e.preventDefault();
  const r = $('canvas').getBoundingClientRect();
  zoom(e.deltaY < 0 ? 1.12 : 1 / 1.12, e.clientX - r.left, e.clientY - r.top);
}, {
  passive: false
});
function nearestSegment(points, wx, wy) {
  let best = { seg: 0, axis: 'y', dist: Infinity };
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i], b = points[i + 1];
    const horiz = Math.abs(a.y - b.y) < 1;
    const dist = horiz
      ? Math.hypot(wx < Math.min(a.x, b.x) ? Math.min(a.x, b.x) - wx : wx > Math.max(a.x, b.x) ? wx - Math.max(a.x, b.x) : 0, wy - a.y)
      : Math.hypot(wx - a.x, wy < Math.min(a.y, b.y) ? Math.min(a.y, b.y) - wy : wy > Math.max(a.y, b.y) ? wy - Math.max(a.y, b.y) : 0);
    if (dist < best.dist) best = { seg: i, axis: horiz ? 'y' : 'x', dist };
  }
  return best;
}
let drag, dragFrame, suppressClick = false;
$('canvas').addEventListener('click', e => {
  if (suppressClick) { suppressClick = false; e.preventDefault(); e.stopImmediatePropagation(); }
}, true);
$('canvas').addEventListener('pointerdown', e => {
  root.focus({ preventScroll: true });
  const isPanButton = e.button === 2 || e.button === 1;
  if (!isPanButton && (e.button !== 0 || e.target.closest('.enter, .port-target'))) return;
  if (e.button === 1) e.preventDefault();
  if (isPanButton) {
    drag = { kind: 'pan', button: e.button, x: e.clientX, y: e.clientY, moved: false, lastX: e.clientX, lastY: e.clientY };
    $('canvas').classList.add('panning');
    return;
  }
  const labelEl = e.target.closest('.edge-label-group, .bundle-pill');
  if (labelEl) {
    drag = {
      kind: 'label', button: 0, element: labelEl, linkId: labelEl.dataset.link, labelKey: labelEl.dataset.labelKey,
      x: e.clientX, y: e.clientY, original: { dx: Number(labelEl.dataset.tx || 0), dy: Number(labelEl.dataset.ty || 0) },
      moved: false, lastX: e.clientX, lastY: e.clientY
    };
    $('canvas').classList.add('dragging');
    return;
  }
  const edgeEl = e.target.closest('.edge');
  if (edgeEl) {
    const link = state.layout?.links.find(item => item.id === edgeEl.dataset.link);
    if (!link?.points?.length) return;
    const rect = $('canvas').getBoundingClientRect();
    const wx = (e.clientX - rect.left - state.view.x) / state.view.scale;
    const wy = (e.clientY - rect.top - state.view.y) / state.view.scale;
    const hit = nearestSegment(link.points, wx, wy);
    drag = {
      kind: 'edge', button: 0, linkId: link.id, seg: hit.seg, axis: hit.axis, edit: null, origDelta: 0,
      x: e.clientX, y: e.clientY, moved: false, lastX: e.clientX, lastY: e.clientY
    };
    $('canvas').classList.add('dragging');
    return;
  }
  const item = e.target.closest('.block, .terminal');
  let key = null;
  if (item?.classList.contains('block')) key = item.dataset.node;
  else if (item) key = (item.dataset.direction === 'from' ? 'in:' : 'out:') + item.dataset.port;
  const original = key ? state.nodeOffsets[state.id]?.[key] || { dx: 0, dy: 0 } : null;
  drag = { kind: key ? 'node' : 'pan', button: 0, key, x: e.clientX, y: e.clientY, original, moved: false, lastX: e.clientX, lastY: e.clientY };
  $('canvas').classList.add(key ? 'dragging' : 'panning');
});
$('canvas').addEventListener('pointermove', e => {
  if (!drag) return;
  const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
  if (!drag.moved && Math.hypot(dx, dy) > 5) {
    drag.moved = true;
    $('canvas').setPointerCapture(e.pointerId);
    if (drag.kind === 'node') {
      const edits = state.edgeOffsets[state.id];
      if (edits) for (const link of state.layout?.links || []) {
        const match = drag.key.startsWith('in:') ? link.from.node === '$self' && link.from.port === drag.key.slice(3)
          : drag.key.startsWith('out:') ? link.to.node === '$self' && link.to.port === drag.key.slice(4)
          : link.from.node === drag.key || link.to.node === drag.key;
        if (match) delete edits[link.id];
      }
    } else if (drag.kind === 'edge') {
      const list = (state.edgeOffsets[state.id] ||= {})[drag.linkId] ||= [];
      const link = state.layout?.links.find(item => item.id === drag.linkId);
      const last = list.at(-1);
      if (last && last.seg === drag.seg && last.axis === drag.axis && drag.seg > 0 && drag.seg < (link?.points.length || 0) - 2) {
        drag.edit = last;
        drag.origDelta = last.delta;
      } else {
        drag.edit = { seg: drag.seg, axis: drag.axis, delta: 0 };
        drag.origDelta = 0;
        list.push(drag.edit);
      }
      if (link && !state.selected) state.hover = { type: 'link', data: link };
    } else if (drag.kind === 'label') {
      const link = state.layout?.links.find(item => item.id === drag.linkId);
      if (link && !state.selected) state.hover = { type: 'link', data: link };
    }
  }
  if (!drag.moved) return;
  if (drag.kind === 'node') {
    (state.nodeOffsets[state.id] ||= {})[drag.key] = { dx: drag.original.dx + dx / state.view.scale, dy: drag.original.dy + dy / state.view.scale };
    if (!dragFrame) dragFrame = requestAnimationFrame(() => { dragFrame = null; renderCanvas(); transform(); });
  } else if (drag.kind === 'edge') {
    drag.edit.delta = drag.origDelta + (drag.axis === 'y' ? dy : dx) / state.view.scale;
    if (!dragFrame) dragFrame = requestAnimationFrame(() => { dragFrame = null; renderCanvas(); transform(); });
  } else if (drag.kind === 'label') {
    const next = { dx: drag.original.dx + dx / state.view.scale, dy: drag.original.dy + dy / state.view.scale };
    (state.labelOffsets[state.id] ||= {})[drag.labelKey] = next;
    positionLabel(drag.element, next.dx, next.dy);
    $('reset-layout').hidden = false;
  } else {
    state.view.x += e.clientX - drag.lastX; state.view.y += e.clientY - drag.lastY; transform();
  }
  drag.lastX = e.clientX; drag.lastY = e.clientY;
});
function finishDrag(e) {
  if (!drag) return;
  const finished = drag;
  drag = null;
  $('canvas').classList.remove('dragging', 'panning');
  if (finished.kind === 'edge' && finished.edit && Math.abs(finished.edit.delta) < 0.5) {
    const list = state.edgeOffsets[state.id]?.[finished.linkId];
    if (list) {
      const idx = list.indexOf(finished.edit);
      if (idx >= 0) list.splice(idx, 1);
      if (!list.length) delete state.edgeOffsets[state.id][finished.linkId];
      $('reset-layout').hidden = !hasCustomLayout();
    }
  }
  if (finished.button === 0 && finished.moved) {
    suppressClick = true;
    setTimeout(() => { suppressClick = false; }, 0);
  }
  if (e?.type === 'pointerup' && !finished.moved) {
    if (finished.button === 2) clearFocusToOverview();
    else if (finished.button === 0 && finished.kind === 'pan' && !e.target.closest('.block, .terminal, .edge, .edge-label-group, .bundle-pill, .enter, .port-target')) clearFocusToOverview();
  }
}
$('canvas').addEventListener('pointerup', finishDrag);
$('canvas').addEventListener('pointercancel', finishDrag);
$('search').addEventListener('input', e => {
  const q = e.target.value.trim().toLowerCase(),
    out = $('results');
  out.replaceChildren();
  out.hidden = !q;
  if (!q) return;
  const matches = [];
  for (const record of state.model.searchIndex?.dbObjects || []) if (record.name.toLowerCase().includes(q)) matches.push({ n: state.model.nodes[record.nodeId], label: record.name, detail: `数据库 · ${record.kind}`, record, kind: 'db' });
  for (const record of state.model.searchIndex?.routes || []) if ((record.path + ' ' + record.file).toLowerCase().includes(q)) matches.push({ n: state.model.nodes[record.nodeId], label: `${record.method} ${record.path}`, detail: record.file, record, kind: 'route' });
  for (const n of Object.values(state.model.nodes)) {
    if ([n.name, n.id, n.summary, ...n.evidenceFiles].some(v => v?.toLowerCase().includes(q))) matches.push({
      n,
      label: n.name,
      detail: n.id
    });

  }
  for (const m of matches.slice(0, 25)) {
    const b = button(m.label, () => {
      if (!m.n) return;
      if (m.kind) {
        navigate(m.n.parentId || m.n.id); select('node', m.n);
        if (m.kind === 'db') evidence('/api/sql-evidence?target=' + encodeURIComponent(m.record.name));
        else evidence(`/api/evidence?file=${encodeURIComponent(m.record.file)}&line=${m.record.line}`);
      } else { navigate(m.n.children.length ? m.n.id : m.n.parentId); if (!m.n.children.length) select('node', m.n); }
      out.hidden = true;
      $('search').value = '';
    });
    b.append(el('small', m.detail));
    out.append(b);
  }
  if (!matches.length) out.append(el('p', '没有匹配结果'));
});
function syncFullscreen(active) {
  const changed = root.classList.contains('is-fullscreen') !== active;
  root.classList.toggle('is-fullscreen', active); $('fullscreen').textContent = active ? '退出全屏' : '全屏'; $('fullscreen').setAttribute('aria-pressed', String(active));
  if (changed) options.onFullscreenChange?.(active); requestAnimationFrame(() => { if (state.model && !destroyed) fit(); });
}
function setFullscreen(active) {
  if (active === root.classList.contains('is-fullscreen')) return;
  syncFullscreen(active);
  try { const result = active ? root.requestFullscreen?.() : document.fullscreenElement === root ? document.exitFullscreen?.() : null; result?.catch(() => {}); } catch {}
}
$('fullscreen').onclick = () => setFullscreen(!root.classList.contains('is-fullscreen'));
on(document, 'fullscreenchange', () => { if (document.fullscreenElement === root) syncFullscreen(true); else if (root.classList.contains('is-fullscreen')) syncFullscreen(false); });
on(document, 'keydown', e => {
  if (e.key === 'Escape' && root.classList.contains('is-fullscreen')) { e.preventDefault(); setFullscreen(false); }
}, true);
on(root, 'keydown', e => {
  const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName);
  if (e.key === '/' && !typing || (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    $('search').focus();
    return;
  }
  if (typing) return;
  if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === 'f') { e.preventDefault(); setFullscreen(!root.classList.contains('is-fullscreen')); return; }
  if (e.key === 'Escape' && root.classList.contains('is-fullscreen') && !document.fullscreenElement) { setFullscreen(false); return; }
  if (e.key === 'Escape') stopPlayback();
  if (state.peel && ['Escape', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
    e.preventDefault();
    if (e.key === 'Escape') clearFocusToOverview();
    else peelStep(e.key === 'ArrowLeft' ? -1 : 1);
    return;
  }
  if (e.key === 'Escape' || e.key === 'Backspace') {
    e.preventDefault();
    if (e.key === 'Escape') clearFocusToOverview();
    else if (!clearFocusToOverview() && node().parentId) navigate(node().parentId);
  } else if (e.key.toLowerCase() === 'r') fit();else if (e.key === 'ArrowLeft') stepBy(-1);else if (e.key === 'ArrowRight') stepBy(1);
});
on(window, 'resize', fit);
function renderOverlay() {
  let banner = root.querySelector('.overlay-banner');
  if (!overlay) { banner?.remove(); return; }
  if (!banner) { banner = el('div', undefined, 'overlay-banner'); $('viewport').append(banner); }
  banner.replaceChildren();
  const text = el('div');
  if (overlay.title) text.append(el('strong', overlay.title));
  if (overlay.summary) text.append(el('div', overlay.summary));
  banner.append(text, button('×', () => { overlay = null; render(); }, 'overlay-dismiss'));
}
const controller = {
  setModel(model) { ++refreshSeq; setModel(model); },
  setOverlay(value) { overlay = value || null; if (state.model) render(); },
  navigate(id) { if (state.model) navigate(id); },
  selectNode(id) { const target = state.model?.nodes[id]; if (!target) return; if (id !== state.id && target.parentId && target.parentId !== state.id) navigate(target.parentId); select('node', target); },
  fit() { if (state.model) fit(); },
  toggleFullscreen() { setFullscreen(!root.classList.contains('is-fullscreen')); },
  setFullscreen,
  isFullscreen() { return root.classList.contains('is-fullscreen'); },
  destroy() { if (document.fullscreenElement === root) { try { document.exitFullscreen?.()?.catch(() => {}); } catch {} } root.classList.remove('is-fullscreen'); destroyed = true; ++refreshSeq; ++evidenceSeq; stopPlayback(); abort.abort(); events?.close(); if (dragFrame) cancelAnimationFrame(dragFrame); root.remove(); }
};
if (options.model) setModel(options.model);
else refresh().catch(e => { if (!destroyed) $('inspector').textContent = e.message; });
if ((options.enableSse ?? !embedded) && typeof EventSource !== 'undefined') {
  events = new EventSource(apiBase + '/events');
  events.onmessage = ev => {
    let payload = null;
    try { payload = JSON.parse(ev.data); } catch {}
    if (payload?.type === 'parse-error') {
      if (!destroyed) renderParseError(payload.message || '配置文件解析错误，已保留上一个有效快照');
      return;
    }
    if (!destroyed) renderParseError(null);
    refresh().catch(error => { if (!destroyed) renderParseError(error.message); });
  };
}
return controller;
}
