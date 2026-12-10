import { positionLabel } from './canvas.js';
import {
  MEDIA_VARS,
  button,
  currentNode,
  el,
  hasCustomLayout,
} from './state.js';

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

export function bindViewerInteractions(ctx) {
  const {
    root, $, state, apiBase, embedded, on,
    render, renderCanvas, renderInspector, highlight, evidence,
    fit, transform, navigate, select, startPeel, peelStep, stepBy,
    stopPlayback, clearProjectionFilter, syncHash, refresh, setFullscreen,
  } = ctx;

  let drag = null;
  let dragFrame = null;
  let suppressClick = false;

  function isDraggingMoved() {
    return Boolean(drag?.moved);
  }

  function resetDrag() {
    drag = null;
    if (dragFrame) {
      cancelAnimationFrame(dragFrame);
      dragFrame = null;
    }
  }

  function zoom(factor, x = $('viewport').clientWidth / 2, y = $('viewport').clientHeight / 2) {
    if (!state.view) return;
    const v = state.view;
    const next = Math.max(0.1, Math.min(4, v.scale * factor));
    const ratio = next / v.scale;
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
    if (hadProjection || state.layout?.backbone) {
      syncHash();
      render();
    } else {
      for (const g of $('scene').querySelectorAll('.selected')) g.classList.remove('selected');
      highlight(null);
      renderInspector();
    }
    return true;
  }

  $('truth').onclick = () => {
    state.tab = 'truth';
    $('drawer').classList.remove('hidden');
    renderInspector();
  };
  $('inspect-tab').onclick = () => { state.tab = 'inspect'; renderInspector(); };
  $('truth-tab').onclick = () => { state.tab = 'truth'; renderInspector(); };
  $('close-drawer').onclick = () => { $('drawer').classList.add('hidden'); requestAnimationFrame(fit); };
  $('drawer-toggle').onclick = () => { $('drawer').classList.toggle('hidden'); requestAnimationFrame(fit); };
  $('back-level').onclick = () => { const cur = currentNode(state); if (cur?.parentId) navigate(cur.parentId); };
  $('theme').onclick = () => { root.classList.toggle('dark'); };
  if ($('view-compound')) {
    $('view-compound').onclick = () => {
      state.viewMode = 'diagram';
      state.compoundOverview = true;
      state.selected = null; state.hover = null;
      render(true);
    };
  }
  $('view-diagram').onclick = () => {
    state.viewMode = 'diagram';
    if ($('view-compound') && !$('view-compound').hidden) state.compoundOverview = false;
    if (state.selected?.type === 'matrix') state.selected = null;
    state.hover = null;
    render(true);
  };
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
  $('wiring-toggle').onclick = () => {
    if (state.flow || state.peel || !state.layout) return;
    state.wiringMode[state.id] = state.layout.backbone ? 'full' : 'backbone';
    state.hover = null; state.selected = null; render();
  };
  $('bundle-toggle').onclick = () => {
    if (state.flow || state.peel || !state.layout) return;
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
    if (!p.hidden) $('results').hidden = true;
    p.replaceChildren();
    p.append(el('div', '结构语义色（默认静默态一眼区分）', 'legend-section'));
    for (const [label, cssVar] of [
      ['输入 / 入口边界（外部进入）', 'var(--sem-in)'],
      ['输出 / 对外交付（系统产出）', 'var(--sem-out)'],
      ['业务域分组（Domain）', 'var(--sem-domain)'],
      ['核心处理与编排模块', 'var(--sem-proc)'],
      ['状态与数据仓（落库 / 读库）', 'var(--sem-store)'],
      ['共享契约与底座工具', 'var(--sem-found)'],
      ['变更 / 治理债虚线', 'var(--sem-warn)'],
    ]) {
      const row = el('div');
      const swatch = el('span', '', 'legend-swatch');
      swatch.style.background = cssVar;
      row.append(swatch, document.createTextNode(label));
      p.append(row);
    }
    p.append(el('div', '聚焦点亮后的连线媒介', 'legend-section'));
    for (const [name, cssVar] of Object.entries(MEDIA_VARS)) {
      const row = el('div', `● ──▶  ${name}`);
      row.style.color = cssVar;
      p.append(row);
    }
    p.append(el('div', '底色断口：线路交叉 · ×N：聚合通道 · FACT / INFERENCE / DEBT / CONFLICT：证据分类'));
  };

  $('scan').onclick = async () => {
    $('scan').disabled = true;
    try {
      const r = await fetch(apiBase + '/api/scan', { method: 'POST' });
      const result = await r.json();
      if (!r.ok || result.code !== 0) alert(`扫描退出码 ${result.code ?? r.status}\n${result.output || result.error}`);
      await refresh();
    } catch (e) {
      alert(e.message);
    } finally {
      $('scan').disabled = Boolean(state.model?.preview);
    }
  };

  const canvas = $('canvas');
  canvas.addEventListener('contextmenu', e => e.preventDefault());
  canvas.addEventListener('auxclick', e => { if (e.button === 1) e.preventDefault(); });
  canvas.addEventListener('dblclick', e => {
    const block = e.target.closest('.block');
    if (block) {
      if (state.model?.nodes?.[block.dataset.node]?.children?.length) navigate(block.dataset.node);
      return;
    }
    if (!e.target.closest('.terminal, .edge, .edge-label-group, .bundle-pill, .enter, .port-target')) fit();
  });
  $('scene').addEventListener('keydown', e => {
    if (!['Enter', ' '].includes(e.key)) return;
    const block = e.target.closest('.block');
    const terminal = e.target.closest('.terminal');
    if (block) { e.preventDefault(); select('node', state.model.nodes[block.dataset.node]); }
    if (terminal) {
      e.preventDefault();
      const cur = currentNode(state);
      const port = [...(cur?.inputs || []), ...(cur?.outputs || [])].find(p => p.id === terminal.dataset.port);
      if (port) startPeel(port, terminal.dataset.direction === 'from' ? 'forward' : 'backward');
    }
  });
  canvas.addEventListener('wheel', e => {
    e.preventDefault();
    const r = canvas.getBoundingClientRect();
    zoom(e.deltaY < 0 ? 1.12 : 1 / 1.12, e.clientX - r.left, e.clientY - r.top);
  }, { passive: false });

  canvas.addEventListener('click', e => {
    if (suppressClick) { suppressClick = false; e.preventDefault(); e.stopImmediatePropagation(); }
  }, true);

  canvas.addEventListener('pointerdown', e => {
    root.focus?.({ preventScroll: true });
    const isPanButton = e.button === 2 || e.button === 1;
    if (!isPanButton && (e.button !== 0 || e.target.closest('.enter, .port-target'))) return;
    if (e.button === 1) e.preventDefault();
    if (isPanButton) {
      drag = { kind: 'pan', button: e.button, x: e.clientX, y: e.clientY, moved: false, lastX: e.clientX, lastY: e.clientY };
      canvas.classList.add('panning');
      return;
    }
    const labelEl = e.target.closest('.edge-label-group, .bundle-pill');
    if (labelEl) {
      drag = {
        kind: 'label', button: 0, element: labelEl, linkId: labelEl.dataset.link, labelKey: labelEl.dataset.labelKey,
        x: e.clientX, y: e.clientY, original: { dx: Number(labelEl.dataset.tx || 0), dy: Number(labelEl.dataset.ty || 0) },
        moved: false, lastX: e.clientX, lastY: e.clientY,
      };
      canvas.classList.add('dragging');
      return;
    }
    const edgeEl = e.target.closest('.edge');
    if (edgeEl && state.view) {
      const link = state.layout?.links.find(item => item.id === edgeEl.dataset.link);
      if (!link?.points?.length) return;
      const rect = canvas.getBoundingClientRect();
      const wx = (e.clientX - rect.left - state.view.x) / state.view.scale;
      const wy = (e.clientY - rect.top - state.view.y) / state.view.scale;
      const hit = nearestSegment(link.points, wx, wy);
      drag = {
        kind: 'edge', button: 0, linkId: link.id, seg: hit.seg, axis: hit.axis, edit: null, origDelta: 0,
        x: e.clientX, y: e.clientY, moved: false, lastX: e.clientX, lastY: e.clientY,
      };
      canvas.classList.add('dragging');
      return;
    }
    const item = e.target.closest('.block, .terminal');
    let key = null;
    if (item?.classList.contains('block')) key = item.dataset.node;
    else if (item) key = (item.dataset.direction === 'from' ? 'in:' : 'out:') + item.dataset.port;
    const original = key ? state.nodeOffsets[state.id]?.[key] || { dx: 0, dy: 0 } : null;
    drag = { kind: key ? 'node' : 'pan', button: 0, key, x: e.clientX, y: e.clientY, original, moved: false, lastX: e.clientX, lastY: e.clientY };
    canvas.classList.add(key ? 'dragging' : 'panning');
  });

  canvas.addEventListener('pointermove', e => {
    if (!drag || !state.view) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) > 5) {
      drag.moved = true;
      canvas.setPointerCapture?.(e.pointerId);
      if (drag.kind === 'node') {
        const edits = state.edgeOffsets[state.id];
        if (edits) {
          for (const link of state.layout?.links || []) {
            const match = drag.key.startsWith('in:') ? link.from.node === '$self' && link.from.port === drag.key.slice(3)
              : drag.key.startsWith('out:') ? link.to.node === '$self' && link.to.port === drag.key.slice(4)
              : link.from.node === drag.key || link.to.node === drag.key;
            if (match) delete edits[link.id];
          }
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
      // Lightweight preview routing while dragging; crisp A* runs on release.
      if (!dragFrame) dragFrame = requestAnimationFrame(() => { dragFrame = null; renderCanvas({ fastPreview: true }); transform(); });
    } else if (drag.kind === 'edge') {
      drag.edit.delta = drag.origDelta + (drag.axis === 'y' ? dy : dx) / state.view.scale;
      if (!dragFrame) dragFrame = requestAnimationFrame(() => { dragFrame = null; renderCanvas({ fastPreview: true }); transform(); });
    } else if (drag.kind === 'label') {
      const next = { dx: drag.original.dx + dx / state.view.scale, dy: drag.original.dy + dy / state.view.scale };
      (state.labelOffsets[state.id] ||= {})[drag.labelKey] = next;
      positionLabel(drag.element, next.dx, next.dy);
      $('reset-layout').hidden = false;
    } else {
      state.view.x += e.clientX - drag.lastX;
      state.view.y += e.clientY - drag.lastY;
      transform();
    }
    drag.lastX = e.clientX;
    drag.lastY = e.clientY;
  });

  function finishDrag(e) {
    if (!drag) return;
    const finished = drag;
    drag = null;
    canvas.classList.remove('dragging', 'panning');
    if (dragFrame) { cancelAnimationFrame(dragFrame); dragFrame = null; }
    if (finished.kind === 'edge' && finished.edit && Math.abs(finished.edit.delta) < 0.5) {
      const list = state.edgeOffsets[state.id]?.[finished.linkId];
      if (list) {
        const idx = list.indexOf(finished.edit);
        if (idx >= 0) list.splice(idx, 1);
        if (!list.length) delete state.edgeOffsets[state.id][finished.linkId];
        $('reset-layout').hidden = !hasCustomLayout(state);
      }
    }
    if (finished.moved && (finished.kind === 'node' || finished.kind === 'edge')) {
      renderCanvas({ fastPreview: false });
      transform();
    }
    if (finished.button === 0 && finished.moved) {
      suppressClick = true;
      setTimeout(() => { suppressClick = false; }, 0);
    }
    if (e?.type === 'pointerup' && !finished.moved) {
      if (finished.button === 2) clearFocusToOverview();
      else if (finished.button === 0 && finished.kind === 'pan' && !e.target.closest('.block, .terminal, .edge, .edge-label-group, .bundle-pill, .enter, .port-target')) {
        clearFocusToOverview();
      }
    }
  }
  canvas.addEventListener('pointerup', finishDrag);
  canvas.addEventListener('pointercancel', finishDrag);

  $('search').addEventListener('focus', () => { $('legend-panel').hidden = true; });
  $('search').addEventListener('input', e => {
    const q = e.target.value.trim().toLowerCase();
    const out = $('results');
    out.replaceChildren();
    out.hidden = !q;
    if (!q || !state.model) return;
    $('legend-panel').hidden = true;
    const matches = [];
    for (const record of state.model.searchIndex?.dbObjects || []) {
      if (record.name.toLowerCase().includes(q)) {
        matches.push({ n: record.nodeId ? state.model.nodes[record.nodeId] : null, label: record.name, detail: `数据库 · ${record.kind}`, record, kind: 'db' });
      }
    }
    for (const record of state.model.searchIndex?.routes || []) {
      if ((record.path + ' ' + record.file).toLowerCase().includes(q)) {
        matches.push({ n: record.nodeId ? state.model.nodes[record.nodeId] : null, label: `${record.method} ${record.path}`, detail: record.file, record, kind: 'route' });
      }
    }
    for (const n of Object.values(state.model.nodes || {})) {
      if ([n.name, n.id, n.summary, ...(n.evidenceFiles || [])].some(v => v?.toLowerCase().includes(q))) {
        matches.push({ n, label: n.name, detail: n.id });
      }
    }
    for (const m of matches.slice(0, 25)) {
      const b = button(m.label, () => {
        if (m.kind === 'db') {
          if (m.n) {
            navigate(m.n.parentId || m.n.id);
            select('node', m.n);
          } else {
            // External SQL object (nodeId === null): open drawer directly to SQL evidence.
            state.tab = 'inspect';
            $('drawer').classList.remove('hidden');
            renderInspector();
          }
          evidence('/api/sql-evidence?target=' + encodeURIComponent(m.record.name));
        } else if (m.kind === 'route') {
          if (m.n) {
            navigate(m.n.parentId || m.n.id);
            select('node', m.n);
          } else {
            state.tab = 'inspect';
            $('drawer').classList.remove('hidden');
            renderInspector();
          }
          evidence(`/api/evidence?file=${encodeURIComponent(m.record.file)}&line=${m.record.line || 1}`);
        } else if (m.n) {
          navigate(m.n.children.length ? m.n.id : m.n.parentId);
          if (!m.n.children.length) select('node', m.n);
        }
        out.hidden = true;
        $('search').value = '';
      });
      b.append(el('small', m.detail));
      out.append(b);
    }
    if (!matches.length) out.append(el('p', '没有匹配结果'));
  });

  $('fullscreen').onclick = () => setFullscreen(!root.classList.contains('is-fullscreen'));
  on(document, 'fullscreenchange', () => {
    if (document.fullscreenElement === root) ctx.syncFullscreen(true);
    else if (root.classList.contains('is-fullscreen')) ctx.syncFullscreen(false);
  });
  on(document, 'keydown', e => {
    if (e.key === 'Escape' && root.classList.contains('is-fullscreen')) { e.preventDefault(); setFullscreen(false); }
  }, true);

  // Standalone mode attaches keyboard shortcuts to window (works without clicking canvas first);
  // embedded mode scopes shortcuts strictly to root so multiple instances / host UI don't collide.
  const keyTarget = embedded ? root : window;
  on(keyTarget, 'keydown', e => {
    const activeEl = document.activeElement;
    const typing = Boolean(activeEl && ['INPUT', 'TEXTAREA', 'SELECT'].includes(activeEl.tagName));
    if ((e.key === '/' && !typing) || ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k')) {
      e.preventDefault();
      $('search').focus();
      return;
    }
    if (typing) return;
    if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      setFullscreen(!root.classList.contains('is-fullscreen'));
      return;
    }
    if (e.key === 'Escape' && root.classList.contains('is-fullscreen') && !document.fullscreenElement) {
      setFullscreen(false);
      return;
    }
    if (e.key === 'Escape') stopPlayback();
    if (state.peel && ['Escape', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
      e.preventDefault();
      if (e.key === 'Escape') clearFocusToOverview();
      else peelStep(e.key === 'ArrowLeft' ? -1 : 1);
      return;
    }
    if (e.key === 'Escape' || e.key === 'Backspace') {
      e.preventDefault();
      const cur = currentNode(state);
      if (e.key === 'Escape') clearFocusToOverview();
      else if (!clearFocusToOverview() && cur?.parentId) navigate(cur.parentId);
    } else if (e.key.toLowerCase() === 'r') {
      fit();
    } else if (e.key === 'ArrowLeft') {
      stepBy(-1);
    } else if (e.key === 'ArrowRight') {
      stepBy(1);
    }
  });

  // Draggable drawer width resizer (340px - 760px, double-click resets, persisted in localStorage).
  const drawer = $('drawer');
  const resizer = $('drawer-resizer');
  const STORAGE_KEY = 'fractal-arch:drawer-width';
  try {
    const savedW = Number(globalThis.localStorage?.getItem(STORAGE_KEY));
    if (Number.isFinite(savedW) && savedW >= 340 && savedW <= 760) drawer.style.width = `${savedW}px`;
  } catch {}
  if (resizer) {
    resizer.addEventListener('dblclick', () => {
      drawer.style.width = '';
      try { globalThis.localStorage?.removeItem(STORAGE_KEY); } catch {}
      requestAnimationFrame(fit);
    });
    resizer.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;
      e.preventDefault();
      const startX = e.clientX;
      const startW = drawer.getBoundingClientRect().width || 412;
      resizer.classList.add('dragging');
      const onMove = ev => {
        const nextW = Math.max(340, Math.min(760, Math.round(startW + (startX - ev.clientX))));
        drawer.style.width = `${nextW}px`;
      };
      const onUp = () => {
        resizer.classList.remove('dragging');
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        const finalW = Math.round(drawer.getBoundingClientRect().width || 412);
        try { globalThis.localStorage?.setItem(STORAGE_KEY, String(finalW)); } catch {}
        requestAnimationFrame(fit);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    });
  }

  on(window, 'resize', fit);

  return { isDraggingMoved, resetDrag };
}
