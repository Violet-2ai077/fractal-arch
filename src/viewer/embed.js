import { hasCompoundDomains, shouldDefaultCompoundOverview, tracePortPath } from '../core/layout.mjs';
import {
  button,
  createViewerState,
  currentConcept,
  currentFlow,
  currentNode,
  el,
  hasCustomLayout,
} from './state.js';
import { createCanvasRenderer } from './canvas.js';
import { createMatrixRenderer } from './matrix.js';
import { createInspectorRenderer } from './inspector.js';
import { bindViewerInteractions } from './interactions.js';

let instanceCount = 0;

export function mountFractalViewer(container, options = {}) {
  if (!container || typeof container.replaceChildren !== 'function') {
    throw new TypeError('A DOM container is required');
  }

  const root = document.createElement('div');
  root.className = 'fractal-root' + (options.compact ? ' fractal-compact' : '');
  root.tabIndex = -1;
  root.innerHTML = `<header>
    <div class="brand">
      <span class="logo">✳</span>
      <strong data-role="brand-name">分形架构</strong>
    </div>
    <button data-role="back-level" hidden>← 上一级</button>
    <nav data-role="crumbs" aria-label="架构层级"></nav>
    <div class="search-wrap">
      <input data-role="search" placeholder="搜索节点、路由、数据对象…  /" aria-label="搜索架构">
      <div data-role="results" class="results" hidden></div>
    </div>
    <button data-role="truth" class="truth"></button>
    <button data-role="theme" title="切换主题">◐</button>
    <button data-role="scan">↻ 重扫</button>
  </header>
  <div class="toolbar">
    <div data-role="flows" class="flows"></div>
    <div class="controls">
      <select data-role="filter" aria-label="交互筛选">
        <option value="all">全部交互</option>
        <option value="primary">核心主干</option>
        <option value="fact">实证 FACT</option>
        <option value="inference">推导 INFERENCE</option>
        <option value="relay">边界委派 RELAY</option>
        <option value="debt">治理债 DEBT</option>
        <option value="gaps">缺口与冲突 GAPS</option>
      </select>
      <select data-role="concept" aria-label="概念防线投影"><option value="">概念防线投影…</option></select>
      <div class="view-switch" role="group" aria-label="视图模式">
        <button data-role="view-compound" type="button" hidden>透视全景</button>
        <button data-role="view-diagram" class="active" type="button">架构图</button>
        <button data-role="view-matrix" type="button">交互矩阵</button>
      </div>
      <button data-role="wiring-toggle" title="主干视图隐藏次要引用与高扇出委派线；全量配线显示全部静态依赖">主干视图</button>
      <button data-role="bundle-toggle" title="合并同向多条连线，点击通道或进入内部可查看完整端口明细">合并通道</button>
      <button data-role="reset-layout" hidden>↺ 重置布局</button>
      <button data-role="fullscreen" title="全屏查看 (F)" aria-pressed="false">全屏</button>
      <button data-role="fit">适应视图 <kbd>R</kbd></button>
      <button data-role="minus" aria-label="缩小">−</button>
      <button data-role="plus" aria-label="放大">＋</button>
      <button data-role="legend">图例</button>
      <button data-role="drawer-toggle">检视 ☰</button>
    </div>
  </div>
  <main>
    <section data-role="viewport" aria-label="架构画布">
      <div data-role="matrix-view" class="matrix-view" hidden></div>
      <svg data-role="canvas" xmlns="http://www.w3.org/2000/svg"><g data-role="scene"></g></svg>
      <div class="canvas-hint">左键拖卡片/连线/标签 · 右键拖动画布 · 右键/点空白退回全局 · 滚轮缩放 · 双击进入/空白适配</div>
      <div data-role="backbone-pill" class="backbone-pill" hidden></div>
      <div data-role="story" class="story" hidden></div>
      <div data-role="legend-panel" class="legend" hidden></div>
    </section>
    <aside data-role="drawer">
      <div data-role="drawer-resizer" class="drawer-resizer" title="拖拽调整宽度（双击复位）"></div>
      <div class="drawer-inner">
        <div class="tabs">
          <button data-role="inspect-tab" class="active">当前检视</button>
          <button data-role="truth-tab">真相与变更</button>
          <button data-role="close-drawer" aria-label="关闭检视">×</button>
        </div>
        <div class="drawer-scroll">
          <div data-role="evidence-panel" class="evidence-panel" hidden></div>
          <div data-role="inspector"></div>
        </div>
      </div>
    </aside>
  </main>`;
  container.replaceChildren(root);

  const instanceId = `fractal-${++instanceCount}`;
  const apiBase = (options.apiBase || '').replace(/\/$/, '');
  const embedded = options.model != null;
  let overlay = options.overlay || null;
  let destroyed = false;
  let events = null;
  let refreshSeq = 0;

  const abort = new AbortController();
  const on = (target, type, handler, settings = {}) => target.addEventListener(type, handler, { ...settings, signal: abort.signal });
  const $ = role => root.querySelector(`[data-role="${role}"]`);
  const state = createViewerState();

  function stopPlayback() {
    clearInterval(state.playing);
    state.playing = null;
  }

  function clearProjectionFilter() {
    state.filter = 'all';
    $('filter').value = 'all';
  }

  function syncHash() {
    options.onNavigate?.(state.id);
  }

  function transform() {
    const v = state.view;
    if (!v) return;
    $('scene').setAttribute('transform', `translate(${v.x} ${v.y}) scale(${v.scale})`);
  }

  function fit() {
    const v = $('viewport');
    const l = state.layout;
    if (!l || !v.clientWidth || !v.clientHeight) return;
    const objects = [...l.blocks, ...l.inputRail, ...l.outputRail];
    const points = l.links.flatMap(link => link.points || []);
    if (!objects.length && !points.length) {
      state.view = { scale: 1, x: 0, y: 0 };
      transform();
      return;
    }
    const minX = Math.min(...objects.map(o => o.x), ...points.map(p => p.x));
    const minY = Math.min(...objects.map(o => o.y), ...points.map(p => p.y));
    const maxX = Math.max(...objects.map(o => o.x + o.width), ...points.map(p => p.x));
    const maxY = Math.max(...objects.map(o => o.y + o.height), ...points.map(p => p.y));
    const scale = Math.min((v.clientWidth - 50) / Math.max(1, maxX - minX), (v.clientHeight - 70) / Math.max(1, maxY - minY));
    state.view = {
      scale,
      x: (v.clientWidth - (maxX - minX) * scale) / 2 - minX * scale,
      y: (v.clientHeight - (maxY - minY) * scale) / 2 - minY * scale,
    };
    transform();
  }

  function syncFullscreen(active) {
    const changed = root.classList.contains('is-fullscreen') !== active;
    root.classList.toggle('is-fullscreen', active);
    $('fullscreen').textContent = active ? '退出全屏' : '全屏';
    $('fullscreen').setAttribute('aria-pressed', String(active));
    if (changed) options.onFullscreenChange?.(active);
    requestAnimationFrame(() => { if (state.model && !destroyed) fit(); });
  }

  function setFullscreen(active) {
    if (active === root.classList.contains('is-fullscreen')) return;
    syncFullscreen(active);
    try {
      const result = active ? root.requestFullscreen?.() : document.fullscreenElement === root ? document.exitFullscreen?.() : null;
      result?.catch?.(() => {});
    } catch {}
  }

  function renderParseError(message = state.parseError) {
    let banner = root.querySelector('.parse-error-banner');
    if (!message) { banner?.remove(); return; }
    if (!banner) {
      banner = el('div', undefined, 'overlay-banner parse-error-banner');
      $('viewport').append(banner);
    }
    banner.replaceChildren(el('strong', 'JSON 解析错误'), el('span', message), button('×', () => {
      state.parseError = null;
      banner.remove();
    }, 'overlay-dismiss'));
  }

  function renderOverlay() {
    let banner = root.querySelector('.overlay-banner:not(.parse-error-banner)');
    if (!overlay) { banner?.remove(); return; }
    if (!banner) {
      banner = el('div', undefined, 'overlay-banner');
      $('viewport').append(banner);
    }
    banner.replaceChildren();
    const text = el('div');
    if (overlay.title) text.append(el('strong', overlay.title));
    if (overlay.summary) text.append(el('div', overlay.summary));
    banner.append(text, button('×', () => { overlay = null; render(); }, 'overlay-dismiss'));
  }

  let interactionsApi = { isDraggingMoved: () => false, resetDrag: () => {} };

  const sharedCtx = {
    root,
    $,
    state,
    options,
    instanceId,
    apiBase,
    embedded,
    on,
    getOverlay: () => overlay,
    isDraggingMoved: () => interactionsApi.isDraggingMoved(),
    fit,
    transform,
    syncHash,
    stopPlayback,
    clearProjectionFilter,
    syncFullscreen,
    setFullscreen,
    navigate,
    select,
    startPeel,
    peelStep,
    stepBy,
    render,
    refresh,
    renderCanvas: opts => canvasApi.renderCanvas(opts),
    highlight: (h, f) => canvasApi.highlight(h, f),
    renderInspector: () => inspectorApi.renderInspector(),
    evidence: url => inspectorApi.evidence(url),
  };

  const canvasApi = createCanvasRenderer(sharedCtx);
  const inspectorApi = createInspectorRenderer(sharedCtx);
  const renderMatrix = createMatrixRenderer(sharedCtx);
  interactionsApi = bindViewerInteractions(sharedCtx);

  function select(type, data, ownerNodeId = '$self', side = 'in') {
    state.selected = type === 'port' ? { type, ownerNodeId, portId: data.id, side } : { type, id: data.id };
    state.hoveredLinkId = null;
    state.tab = 'inspect';
    if (type === 'node') options.onSelectNode?.(data);
    $('drawer').classList.remove('hidden');
    if (state.layout?.backbone && (type === 'node' || type === 'port')) {
      canvasApi.renderCanvas();
      transform();
    } else {
      for (const g of $('scene').querySelectorAll('.block, .terminal')) {
        g.classList.toggle('selected', type === 'node'
          ? g.dataset.node === data.id
          : type === 'port' && ownerNodeId === '$self' && g.dataset.port === data.id && g.dataset.direction === (side === 'in' ? 'from' : 'to'));
      }
      canvasApi.highlight(null);
    }
    inspectorApi.renderInspector();
  }

  function startPeel(port, direction) {
    state.viewMode = 'diagram';
    stopPlayback();
    state.flow = null; state.concept = null; state.hover = null;
    clearProjectionFilter();
    const trace = tracePortPath(state.model, state.id, port.id, direction);
    state.peel = { port, direction, depth: trace.maxHop ? 1 : 0, trace };
    state.selected = { type: 'port', ownerNodeId: '$self', portId: port.id, side: direction === 'forward' ? 'in' : 'out' };
    state.tab = 'inspect';
    $('drawer').classList.remove('hidden');
    syncHash();
    render();
  }

  function peelStep(delta) {
    if (!state.peel || !state.peel.trace.maxHop) return;
    state.peel.depth = Math.max(1, Math.min(state.peel.trace.maxHop, state.peel.depth + delta));
    render();
  }

  function navigate(id, push = true) {
    if (!state.model?.nodes?.[id]) return;
    stopPlayback();
    state.id = id;
    state.peel = null;
    state.flow = null;
    state.selected = null;
    state.hover = null;
    state.hoveredLinkId = null;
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

  function stepBy(d) {
    const f = currentFlow(state);
    if (!f) return;
    state.step = (state.step + d + f.steps.length) % f.steps.length;
    canvasApi.renderCanvas();
    inspectorApi.renderInspector();
    transform();
    renderStory();
  }

  function renderHeader() {
    const cur = currentNode(state);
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
    $('scan').disabled = Boolean(state.model.preview);
    $('scan').title = state.model.preview ? '预览模式仅支持只读浏览' : '';
    const conceptSelect = $('concept');
    conceptSelect.replaceChildren(el('option', '概念防线投影…'));
    conceptSelect.firstChild.value = '';
    for (const c of state.model.concepts) {
      const option = el('option', `${c.name} (${c.nodeIds.length})`);
      option.value = c.id;
      conceptSelect.append(option);
    }
    conceptSelect.value = state.concept || '';
    conceptSelect.hidden = !state.model.concepts.length;
    $('scan').hidden = embedded;
    $('flows').replaceChildren();
    $('flows').append(button('全景结构', () => setFlow(null), state.flow ? '' : 'active'));
    for (const f of cur?.flows || []) {
      $('flows').append(button(f.name, () => setFlow(f.id), state.flow === f.id ? 'active' : ''));
    }
  }

  function renderStory() {
    const bar = $('story');
    const cur = currentNode(state);
    const f = currentFlow(state);
    bar.hidden = !f && !state.peel;
    $('viewport').classList.toggle('has-story', !bar.hidden);
    if (state.peel) {
      bar.replaceChildren();
      const p = state.peel;
      const hop = p.trace.hops.find(h => h.hop === p.depth);
      const prev = button('◀ 收回一跳', () => peelStep(-1)); prev.disabled = p.depth <= 1;
      const next = button('继续剥开 ▶', () => peelStep(1)); next.disabled = p.depth >= p.trace.maxHop;
      const all = button('展开全链', () => { p.depth = p.trace.maxHop; render(); }); all.disabled = !p.trace.maxHop;
      bar.append(prev, next, all, button('退出追踪', () => { state.peel = null; state.selected = null; render(); }));
      bar.append(el('strong', `${p.direction === 'forward' ? '输入剥洋葱' : '输出逆向溯源'} · ${p.port.label} · 第 ${p.depth} / ${p.trace.maxHop} 跳`));
      const names = (hop?.nodeIds || []).map(id => state.model.nodes[id]?.name || id);
      const terminals = (hop?.terminalPorts || []).map(id => [...(cur?.inputs || []), ...(cur?.outputs || [])].find(port => port.id === id)?.label || id);
      const links = (hop?.linkIds || []).map(id => cur?.links?.find(link => link.id === id)?.label || id);
      bar.append(el('div', [...names, ...terminals].join('、') + (links.length ? ` · ${links.join('、')}` : '暂无可追踪的交互')));
      for (const stopped of p.trace.stoppedNodes || []) {
        bar.append(el('div', `止步于 ${state.model.nodes[stopped.nodeId]?.name || stopped.nodeId}：${stopped.reason}`));
      }
      return;
    }
    if (!f) return;
    bar.replaceChildren();
    const step = f.steps[state.step];
    bar.append(
      button('‹', () => stepBy(-1)),
      button('›', () => stepBy(1)),
      button(state.playing ? '暂停' : '自动播放', () => {
        if (state.playing) { stopPlayback(); }
        else state.playing = setInterval(() => stepBy(1), 2200);
        renderStory();
      }),
      el('strong', ` ${state.step + 1} / ${f.steps.length} · ${state.model.nodes[step.nodeId]?.name || step.nodeId} · ${step.packet}`),
      el('div', step.action),
    );
  }

  function applyViewMode() {
    const matrix = state.viewMode === 'matrix';
    const supportsCompound = hasCompoundDomains(state.model, state.id);
    const compoundPref = state.compoundOverview ?? shouldDefaultCompoundOverview(state.model, state.id);
    const compoundActive = !matrix && supportsCompound && compoundPref && !state.peel;
    $('canvas').style.display = matrix ? 'none' : '';
    $('matrix-view').hidden = !matrix;
    root.querySelector('.canvas-hint').hidden = matrix;
    for (const role of ['wiring-toggle', 'bundle-toggle', 'fit', 'minus', 'plus', 'legend']) {
      const btn = $(role);
      if (btn) btn.hidden = matrix;
    }
    if ($('bundle-toggle') && compoundActive) $('bundle-toggle').hidden = true;
    if ($('backbone-pill')) $('backbone-pill').hidden = matrix || !(state.layout?.hiddenLinkCount > 0);
    if (matrix) {
      $('reset-layout').hidden = true;
      $('legend-panel').hidden = true;
      renderMatrix();
    } else {
      $('reset-layout').hidden = !hasCustomLayout(state);
    }
    const compBtn = $('view-compound');
    if (compBtn) {
      compBtn.hidden = !supportsCompound;
      compBtn.classList.toggle('active', compoundActive);
    }
    $('view-diagram').textContent = supportsCompound ? '域折叠' : '架构图';
    $('view-diagram').classList.toggle('active', !matrix && !compoundActive);
    $('view-matrix').classList.toggle('active', matrix);
  }

  function render(doFit = false) {
    if (!state.model) return;
    renderOverlay();
    renderHeader();
    if (!currentNode(state)) {
      $('scene').replaceChildren();
      $('matrix-view').hidden = true;
      $('canvas').style.display = 'none';
      state.tab = 'truth';
      $('drawer').classList.remove('hidden');
      renderParseError(`模型根节点 "${state.model.rootId}" 缺失或无效（invalid_root），请查看右侧「真相与变更」排错。`);
      inspectorApi.renderInspector();
      return;
    }
    renderParseError(state.parseError);
    canvasApi.renderCanvas();
    inspectorApi.renderInspector();
    renderStory();
    applyViewMode();
    if (doFit || !state.view) fit();
    else transform();
  }

  async function refresh() {
    const seq = ++refreshSeq;
    const res = await fetch(apiBase + '/api/fractal');
    if (!res.ok) throw new Error('架构模型加载失败');
    const model = await res.json();
    if (seq !== refreshSeq) return;
    state.parseError = null;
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
        inputs: n.inputs || [],
        outputs: n.outputs || [],
        children: n.children || [],
        links: n.links || [],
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
      interactionsApi.resetDrag();
      render(false);
      return;
    }
    if (!state.model.nodes[state.id]) state.id = state.model.rootId;
    if (state.concept && !currentConcept(state)) state.concept = null;
    if (state.flow && !currentFlow(state)) { state.flow = null; stopPlayback(); }
    if (currentFlow(state)) state.step = Math.min(state.step, currentFlow(state).steps.length - 1);
    if (state.peel) {
      const cur = currentNode(state);
      const port = [...cur.inputs, ...cur.outputs].find(p => p.id === state.peel.port.id);
      if (!port) state.peel = null;
      else {
        state.peel.port = port;
        state.peel.trace = tracePortPath(state.model, state.id, port.id, state.peel.direction);
        state.peel.depth = Math.min(state.peel.depth, state.peel.trace.maxHop);
      }
    }
    if (state.selected?.type === 'node' && !state.model.nodes[state.selected.id]) state.selected = null;
    interactionsApi.resetDrag();
    render(!state.view);
  }

  // Initial theme and drawer visibility.
  if (options.theme === 'dark' || ((options.theme || 'auto') === 'auto' && window.matchMedia?.('(prefers-color-scheme: dark)').matches)) {
    root.classList.add('dark');
  }
  if (options.defaultDrawerOpen === false || (options.defaultDrawerOpen === undefined && window.innerWidth <= 1000)) {
    $('drawer').classList.add('hidden');
  }

  const controller = {
    setModel(model) { ++refreshSeq; setModel(model); },
    setOverlay(value) { overlay = value || null; if (state.model) render(); },
    navigate(id) { if (state.model) navigate(id); },
    selectNode(id) {
      const target = state.model?.nodes?.[id];
      if (!target) return;
      if (id !== state.id && target.parentId && target.parentId !== state.id) navigate(target.parentId);
      select('node', target);
    },
    fit() { if (state.model) fit(); },
    toggleFullscreen() { setFullscreen(!root.classList.contains('is-fullscreen')); },
    setFullscreen,
    isFullscreen() { return root.classList.contains('is-fullscreen'); },
    destroy() {
      if (document.fullscreenElement === root) {
        try { document.exitFullscreen?.()?.catch?.(() => {}); } catch {}
      }
      root.classList.remove('is-fullscreen');
      destroyed = true;
      ++refreshSeq;
      inspectorApi.bumpEvidenceSeq();
      stopPlayback();
      abort.abort();
      events?.close();
      interactionsApi.resetDrag();
      root.remove();
    },
  };

  if (options.model) setModel(options.model);
  else refresh().catch(e => { if (!destroyed) $('inspector').textContent = e.message; });

  if ((options.enableSse ?? !embedded) && typeof EventSource !== 'undefined') {
    events = new EventSource(apiBase + '/events');
    events.onmessage = ev => {
      let payload = null;
      try { payload = JSON.parse(ev.data); } catch {}
      if (payload?.type === 'parse-error') {
        if (!destroyed) {
          state.parseError = payload.message || '配置文件解析错误，已保留上一个有效快照';
          renderParseError(state.parseError);
        }
        return;
      }
      if (!destroyed) {
        state.parseError = null;
        renderParseError(null);
      }
      refresh().catch(error => {
        if (!destroyed) {
          state.parseError = error.message;
          renderParseError(state.parseError);
        }
      });
    };
  }

  return controller;
}
