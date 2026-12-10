import {
  decodeDisplayText,
  hasCompoundDomains,
  layoutCompoundOverview,
  layoutLevel,
  separateLabels,
  shouldDefaultCompoundOverview,
  truncateVisual,
  visualUnits,
  wrapVisualLines,
} from '../core/layout.mjs';
import {
  MEDIA_VARS,
  conceptMatchKind,
  conceptMatches,
  currentFlow,
  currentNode,
  hasCustomLayout,
  matchesFocus,
  mediaColor,
  peelProjection,
  resolvedSelection,
  roleKindFor,
  svg,
  visibleLink,
} from './state.js';

export function positionLabel(labelEl, tx, ty) {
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

export function createCanvasRenderer(ctx) {
  const { $, state, instanceId, getOverlay, isDraggingMoved, select, startPeel, navigate } = ctx;

  function highlight(hover, force = false) {
    if (isDraggingMoved() && !force) return;
    if (!state.layout) return;
    const selected = resolvedSelection(state);
    // Decouple primary focus (selected node) from sub-hover (hovered link) so hovering a wire or
    // Inspector contract row highlights that specific edge & label without dropping node selection.
    if (hover?.type === 'link' && selected && selected.type === 'node') {
      state.hoveredLinkId = hover.data?.id ?? hover.id ?? null;
      state.hover = null;
    } else if (hover === null && selected && selected.type === 'node') {
      state.hoveredLinkId = null;
      state.hover = null;
    } else if (hover?.type === 'link' && selected && selected.type !== 'link') {
      state.hoveredLinkId = hover.data?.id ?? hover.id ?? null;
      state.hover = null;
    } else {
      state.hoveredLinkId = hover?.type === 'link' ? (hover.data?.id ?? null) : null;
      state.hover = hover;
    }
    const focus = state.hover || selected;
    const curFlow = currentFlow(state);
    const matches = link => matchesFocus(link, focus);
    const calmMode = !focus && !curFlow && !state.peel && !state.concept && state.filter === 'all' && state.layout.links.length > 8;
    const scene = $('scene');
    scene.classList.toggle('calm-canvas', calmMode);
    const projection = peelProjection(state);
    const flowLinkIds = curFlow ? new Set([...curFlow.steps.map(s => s.linkId), curFlow.outputLinkId].filter(Boolean)) : null;
    const linkMatchesFlow = link => (link.members || [link]).some(m =>
      flowLinkIds.has(m.id) || (m.sourceLinkId && flowLinkIds.has(m.sourceLinkId)));
    const activeLinks = state.layout.links.filter(link => visibleLink(state, link) && (
      state.peel ? projection.links.has(link.id) : state.concept ? false :
        matches(link) && (!curFlow || linkMatchesFlow(link))
    ));
    const activeIds = new Set(activeLinks.map(link => link.id));

    for (const g of scene.querySelectorAll('.edge')) {
      const active = activeIds.has(g.dataset.link);
      const isSubHovered = Boolean(state.hoveredLinkId && g.dataset.link === state.hoveredLinkId);
      g.classList.toggle('fade', !active);
      const sem = g.dataset.semantic;
      const calmArrow = sem === 'in' ? 'calm-in' : sem === 'out' ? 'calm-out' : sem === 'store' ? 'calm-store' : 'calm';
      g.querySelector('.edge-path')?.setAttribute('marker-end', `url(#${instanceId}-arrow-${calmMode && sem !== 'debt' ? calmArrow : g.dataset.medium})`);
      g.classList.toggle('edge-active', (!!focus && active && !state.hoveredLinkId) || isSubHovered);
      g.classList.toggle('edge-hovered', isSubHovered);
    }

    // Show concise labels by default whenever visible links <= 14 (such as Backbone mode) so diagrams speak without clicking!
    const showFullLabels = state.layout.links.length <= 14 || Boolean(focus || curFlow || state.peel);
    let labelAllowedIds = activeIds;
    if (!focus && !curFlow && !state.peel && state.layout.backbone) {
      // In calm Backbone mode, keep peer backbone labels visible and skip noisy RELAY labels unless hovered.
      labelAllowedIds = new Set(activeLinks.filter(l => l.epistemic?.kind !== 'RELAY').slice(0, 12).map(l => l.id));
    } else if (focus?.type === 'node' && !curFlow && !state.peel && activeLinks.length > 6) {
      const ranked = [...activeLinks].sort((a, b) =>
        (a.epistemic?.kind === 'RELAY' ? 0 : 1) < (b.epistemic?.kind === 'RELAY' ? 0 : 1) ? 1
          : (a.epistemic?.kind === 'RELAY' ? 0 : 1) > (b.epistemic?.kind === 'RELAY' ? 0 : 1) ? -1
            : (b.evidenceWeight || 0) - (a.evidenceWeight || 0));
      labelAllowedIds = new Set(ranked.slice(0, 4).map(l => l.id));
      if (state.hoveredLinkId && activeIds.has(state.hoveredLinkId)) labelAllowedIds.add(state.hoveredLinkId);
    }

    const customLabels = state.labelOffsets[state.id] || {};
    const visibleLabels = [];
    for (const label of scene.querySelectorAll('.edge-label-group, .bundle-pill')) {
      const isPill = label.classList.contains('bundle-pill');
      const allowed = isPill ? activeIds.has(label.dataset.link) : labelAllowedIds.has(label.dataset.link);
      const visible = allowed && showFullLabels;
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

    const overlay = getOverlay();
    for (const g of scene.querySelectorAll('.block')) {
      g.classList.toggle('role-source', focus?.type === 'link' && focus.data.from.node === g.dataset.node);
      g.classList.toggle('role-target', focus?.type === 'link' && focus.data.to.node === g.dataset.node);
      const related = activeLinks.some(link => link.from.node === g.dataset.node || link.to.node === g.dataset.node);
      const direct = focus?.type === 'node' && focus.data.id === g.dataset.node;
      const inFlow = curFlow?.steps.some(step =>
        step.nodeId === g.dataset.node || (state.layout?.compound && state.model.nodes[g.dataset.node]?.parentId === step.nodeId));
      g.classList.toggle('overlay-dim', !!overlay?.dimUnmatched && !overlay.highlightedNodeIds?.includes(g.dataset.node));
      g.classList.toggle('fade', state.peel
        ? !projection.nodes.has(g.dataset.node)
        : state.concept
          ? !conceptMatches(state, g.dataset.node)
          : focus ? !(related || direct) : curFlow ? !(related || inFlow) : false);
    }
    for (const g of scene.querySelectorAll('.terminal')) {
      const related = activeLinks.some(link => link[g.dataset.direction].node === '$self' && link[g.dataset.direction].port === g.dataset.port);
      const direct = focus?.type === 'port' && focus.ownerNodeId === '$self' && focus.portId === g.dataset.port;
      g.classList.toggle('fade', state.peel
        ? !projection.terminals.has(g.dataset.port)
        : state.concept
          ? true
          : focus || curFlow ? !(related || direct) : false);
    }
  }

  function renderCanvas({ fastPreview = false } = {}) {
    const cur = currentNode(state);
    if (!cur) return;
    const f = currentFlow(state);
    const compoundPref = state.compoundOverview ?? shouldDefaultCompoundOverview(state.model, state.id);
    const useCompound = compoundPref && hasCompoundDomains(state.model, state.id) && !state.peel;
    const preferredBundle = state.bundled[state.id] ?? (cur.role === 'system' || (cur.links?.length ?? 0) > 14);
    const defaultBackbone = useCompound || (cur.links?.length ?? 0) > 18;
    const preferredWiring = state.wiringMode[state.id] ?? (defaultBackbone ? 'backbone' : 'full');
    const backbone = preferredWiring === 'backbone' && !f && !state.peel && state.filter === 'all';
    const selectedNow = resolvedSelection(state);
    const revealNodeId = backbone && selectedNow?.type === 'node' ? selectedNow.data?.id : null;
    const revealPortId = backbone && selectedNow?.type === 'port' && selectedNow.ownerNodeId === '$self' ? selectedNow.portId : null;
    // Decouple compactCards from bundled: Flow mode keeps cards compact while expanding only flow-participating pairs.
    const bundled = useCompound || (f ? true : (preferredBundle && !state.peel && state.filter === 'all'));
    const compactCards = useCompound || (f ? true : bundled);
    const expandedPairs = new Set(state.expandedPairs[state.id] || []);
    if (f && !useCompound) {
      const flowIds = new Set([...f.steps.map(s => s.linkId), f.outputLinkId].filter(Boolean));
      for (const link of cur.links ?? []) {
        if (flowIds.has(link.id)) expandedPairs.add(`${link.from.node}=>${link.to.node}`);
      }
    }
    const l = state.layout = useCompound
      ? layoutCompoundOverview(state.model, state.id, {
          backbone,
          revealNodeId,
          revealPortId,
          fastPreview,
          offsets: state.nodeOffsets[state.id],
          edgeOffsets: state.edgeOffsets[state.id],
        })
      : layoutLevel(state.model, state.id, {
          bundled,
          backbone,
          revealNodeId,
          revealPortId,
          compactCards,
          fastPreview,
          offsets: state.nodeOffsets[state.id],
          edgeOffsets: state.edgeOffsets[state.id],
          expandedPairs,
        });
    const scene = $('scene');
    scene.replaceChildren();

    const wiringBtn = $('wiring-toggle');
    if (wiringBtn) {
      wiringBtn.textContent = backbone ? '主干视图' : '全量配线';
      wiringBtn.classList.toggle('active', backbone);
      wiringBtn.disabled = !!(state.flow || state.peel || state.filter !== 'all');
    }
    const pill = $('backbone-pill');
    if (pill) {
      if (backbone && l.hiddenLinkCount > 0 && state.viewMode === 'diagram') {
        pill.hidden = false;
        pill.replaceChildren(
          document.createTextNode(`主干视图 · 已收纳 ${l.hiddenLinkCount} 条次要引用与委派 `),
        );
        const expandBtn = document.createElement('button');
        expandBtn.textContent = '展开全量';
        expandBtn.onclick = () => { state.wiringMode[state.id] = 'full'; renderCanvas(); };
        pill.append(expandBtn);
      } else {
        pill.hidden = true;
      }
    }

    const bundleBtn = $('bundle-toggle');
    bundleBtn.textContent = bundled ? '合并通道' : '摊开明细';
    bundleBtn.classList.toggle('active', bundled);
    bundleBtn.title = (state.flow || state.peel || state.filter !== 'all')
      ? '当前追踪或筛选模式自动控制连线展开'
      : '合并同向多条连线，点击通道或进入内部可查看完整端口明细';
    $('reset-layout').hidden = !hasCustomLayout(state);
    bundleBtn.disabled = !!(state.flow || state.peel);
    bundleBtn.setAttribute('aria-disabled', String(!!(state.flow || state.peel)));

    const defs = svg('defs');
    for (const [medium, cssColor] of Object.entries(MEDIA_VARS)) {
      const marker = svg('marker', {
        id: `${instanceId}-arrow-${medium}`,
        viewBox: '0 0 10 10',
        refX: 9,
        refY: 5,
        markerWidth: 6,
        markerHeight: 6,
        orient: 'auto-start-reverse',
      });
      marker.append(svg('path', { d: 'M 0 0 L 10 5 L 0 10 z', fill: cssColor }));
      defs.append(marker);
    }
    for (const [id, cls] of [['calm', 'calm-arrow'], ['calm-in', 'calm-arrow-in'], ['calm-out', 'calm-arrow-out'], ['calm-store', 'calm-arrow-store']]) {
      const marker = svg('marker', { id: `${instanceId}-arrow-${id}`, viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 6, markerHeight: 6, orient: 'auto' });
      marker.append(svg('path', { d: 'M 0 0 L 10 5 L 0 10 z', class: cls }));
      defs.append(marker);
    }
    scene.append(defs);

    const overlayNow = getOverlay();
    for (const z of l.zones) {
      const role = z.role || 'main';
      const domBadge = z.domainId ? overlayNow?.nodeBadges?.[z.domainId] : null;
      const domHighlighted = z.domainId && overlayNow?.highlightedNodeIds?.includes(z.domainId);
      scene.append(
        svg('rect', {
          x: z.x,
          y: z.y,
          width: z.width,
          height: z.height,
          rx: 12,
          class: `zone zone-${role}` + (domHighlighted ? ' overlay-highlight' : ''),
          ...(z.domainId ? { 'data-domain-zone': z.domainId } : {}),
        }),
        svg('text', { x: z.x + 14, y: z.y + 24, class: `zone-label zone-label-${role}` }, z.label),
      );
      if (domBadge) {
        const bw = Math.max(54, String(domBadge).length * 7 + 16);
        const bx = z.x + z.width - 14 - (z.domainId ? 116 : 0) - bw;
        scene.append(
          svg('rect', { x: bx, y: z.y + 8, width: bw, height: 18, rx: 9, class: 'overlay-badge' }),
          svg('text', { x: bx + bw / 2, y: z.y + 20, 'text-anchor': 'middle', class: 'overlay-badge-text' }, domBadge),
        );
      }
      if (z.domainId) {
        const enterDom = svg('text', {
          x: z.x + z.width - 14,
          y: z.y + 24,
          'text-anchor': 'end',
          class: 'zone-enter',
        }, `查看域详情 (${z.childCount}) →`);
        enterDom.addEventListener('click', e => { e.stopPropagation(); navigate(z.domainId); });
        scene.append(enterDom);
      }
    }

    const focus = state.hover || resolvedSelection(state);
    const relevant = link => matchesFocus(link, focus);
    const flowLinks = new Set([...(f?.steps.map(s => s.linkId) || []), f?.outputLinkId].filter(Boolean));
    const flowStepIndexByLink = new Map();
    if (f) {
      f.steps.forEach((step, idx) => { if (step.linkId) flowStepIndexByLink.set(step.linkId, idx); });
      if (f.outputLinkId && !flowStepIndexByLink.has(f.outputLinkId)) flowStepIndexByLink.set(f.outputLinkId, f.steps.length);
    }
    const labelsLayer = svg('g', { class: 'edge-labels-layer' });

    for (const link of l.links) {
      if (!visibleLink(state, link)) continue;
      const semanticEdge = link.kind === 'debt' ? 'debt'
        : link.from.node === '$self' ? 'in'
        : link.to.node === '$self' ? 'out'
        : (state.model.nodes[link.from.node]?.role === 'store' || state.model.nodes[link.to.node]?.role === 'store') ? 'store'
        : 'internal';
      const members = link.members || [link];
      const matchesFlow = !f || members.some(m => flowLinks.has(m.id) || (m.sourceLinkId && flowLinks.has(m.sourceLinkId)));
      const active = matchesFlow && relevant(link);
      const epistemicKind = link.epistemic?.kind || 'INFERENCE';
      let flowStateCls = '';
      if (f && matchesFlow) {
        const matchedIdx = members.map(m => flowStepIndexByLink.get(m.id) ?? (m.sourceLinkId ? flowStepIndexByLink.get(m.sourceLinkId) : undefined)).find(idx => idx !== undefined);
        if (matchedIdx !== undefined) {
          flowStateCls = matchedIdx === state.step ? ' edge-flow-current'
            : matchedIdx < state.step ? ' edge-flow-done'
            : ' edge-flow-upcoming';
        }
      }
      const g = svg('g', {
        class: 'edge' + (semanticEdge !== 'internal' ? ` edge-${semanticEdge}` : '') +
          ` edge-ep-${epistemicKind.toLowerCase()}` +
          (epistemicKind === 'RELAY' && link.epistemic?.grounded ? ' edge-relay-grounded' : '') +
          flowStateCls +
          (active ? '' : ' fade'),
      });
      const medium = link.kind === 'debt' ? 'debt' : MEDIA_VARS[link.medium] ? link.medium : 'contract';
      const color = mediaColor(medium);
      const dash = link.kind === 'debt' ? '7 5'
        : flowStateCls === ' edge-flow-upcoming' ? '5 5'
        : epistemicKind === 'INFERENCE' ? '4 4' : '';
      // Logarithmic weight encoding for FACT/CONFLICT; RELAY is strictly locked to 1.1px hairline.
      const baseStroke = epistemicKind === 'RELAY'
        ? 1.1
        : epistemicKind === 'FACT' && (link.evidenceWeight || 0) > 0
          ? Number(Math.min(3.2, 1.4 + Math.log2(1 + link.evidenceWeight) * 0.36).toFixed(2))
          : epistemicKind === 'CONFLICT' ? 2.6 : 1.5;
      g.append(
        svg('path', { d: link.path, class: 'edge-halo' }),
        svg('circle', { cx: link.fromPin.x, cy: link.fromPin.y, r: epistemicKind === 'RELAY' ? 2.6 : 3.5, fill: color, class: 'edge-start' }),
        svg('path', {
          d: link.path,
          stroke: color,
          style: `stroke-width: ${baseStroke}px`,
          class: 'edge-path' + (flowStateCls === ' edge-flow-current' ? ' pulse' : ''),
          'stroke-dasharray': dash,
          ...(link.bidirectional && { 'marker-start': `url(#${instanceId}-arrow-${medium})` }),
          'marker-end': `url(#${instanceId}-arrow-${medium})`,
        }),
        svg('path', { d: link.path, class: 'edge-hit' }),
      );
      g.dataset.medium = medium;
      g.dataset.semantic = semanticEdge;
      g.dataset.epistemic = epistemicKind;
      g.dataset.from = link.from.node;
      g.dataset.to = link.to.node;
      g.dataset.fromPort = link.from.port || '';
      g.dataset.toPort = link.to.port || '';
      g.dataset.link = link.id;

      const currentStep = f?.steps.find(step => step.linkId === link.id);
      const displayLabel = currentStep?.packet || link.label;
      const clampedLabel = truncateVisual(displayLabel, 24);
      const badgeText = epistemicKind === 'RELAY' ? (link.epistemic?.grounded ? 'RELAY✓' : 'RELAY') : epistemicKind;
      const badgeWidth = badgeText.length * 7 + 12;
      const labelWidth = visualUnits(clampedLabel) * 11 + badgeWidth + 20;
      const label = svg('g', { class: 'edge-label-group' });
      const left = link.labelX - labelWidth / 2;
      const labelBaseY = link.bundled && link.count > 1 ? link.labelY - 16 : link.labelY;
      label.append(
        svg('rect', { x: left, y: labelBaseY - 20, width: labelWidth, height: 22, rx: 7, class: 'edge-label-bg' }),
        svg('rect', { x: left + 2, y: labelBaseY - 18, width: badgeWidth, height: 18, rx: 5, class: `epistemic-badge ${epistemicKind.toLowerCase()}` }),
        svg('text', { x: left + 2 + badgeWidth / 2, y: labelBaseY - 5, 'text-anchor': 'middle', class: 'epistemic-badge-text' }, badgeText),
        svg('text', { x: left + badgeWidth + 8, y: labelBaseY - 5, class: 'edge-label' }, clampedLabel),
        svg('title', {}, `${badgeText} · ${decodeDisplayText(displayLabel)}`),
      );
      label.classList.add('epistemic-' + epistemicKind.toLowerCase());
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
        pill.dataset.link = link.id;
        pill.dataset.labelKey = 'pill:' + link.id;
        pill.dataset.x = link.labelX;
        pill.dataset.y = link.labelY + 10;
        pill.dataset.anchorX = link.labelX;
        pill.dataset.anchorY = link.labelY;
        pill.dataset.width = 30;
        pill.append(
          svg('rect', { x: link.labelX - 15, y: link.labelY - 10, width: 30, height: 20, rx: 10, class: 'edge-label-bg', stroke: color }),
          svg('text', { x: link.labelX, y: link.labelY + 4, 'text-anchor': 'middle', class: 'edge-label', fill: color }, `×${link.count}`),
        );
        pill.addEventListener('click', () => select('link', link));
        pill.addEventListener('mouseenter', () => highlight({ type: 'link', data: link }));
        pill.addEventListener('mouseleave', () => highlight(null));
        labelsLayer.append(pill);
      }

      g.addEventListener('click', () => select('link', link));
      g.addEventListener('mouseenter', () => highlight({ type: 'link', data: link }));
      g.addEventListener('mouseleave', () => highlight(null));
      scene.append(g);
    }

    function clipCard(g, rect, key) {
      const id = `${instanceId}-clip-${key}`;
      const clip = svg('clipPath', { id });
      clip.append(svg('rect', { x: rect.x + 2, y: rect.y + 2, width: Math.max(0, rect.width - 4), height: Math.max(0, rect.height - 4), rx: 8 }));
      defs.append(clip);
      const inner = svg('g', { 'clip-path': `url(#${id})` });
      for (const child of [...g.children]) {
        if (child.tagName.toLowerCase() === 'text' && !child.classList.contains('endpoint-role')) inner.append(child);
      }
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
        class: `terminal terminal-${sideCls}` + (focus?.type === 'port' && focus.ownerNodeId === '$self' && focus.portId === t.port.id ? ' selected' : ''),
        tabindex: 0,
        role: 'button',
      });
      const metaText = [t.port.medium, t.port.counterpart].filter(Boolean).join(' · ');
      g.append(
        svg('rect', { x: t.x, y: t.y, width: t.width, height: t.height, rx: 8, class: 'card' }),
        svg('path', { d: `M ${isIn ? t.x + 2.5 : t.x + t.width - 2.5} ${t.y + 6} V ${t.y + t.height - 6}`, class: `term-accent-${sideCls}` }),
        svg('text', { x: textX, y: titleY, class: 'terminal-label' }, truncateVisual(t.port.label, (t.width - 30) / 13.6)),
        svg('rect', { x: textX, y: subTop, width: 28, height: 14, rx: 4, class: `term-pill-${sideCls}` }),
        svg('text', { x: textX + 14, y: subTop + 10.5, 'text-anchor': 'middle', class: `term-pill-text term-pill-text-${sideCls}` }, dir),
        svg('text', { x: textX + 34, y: subTop + 10.5, class: 'meta' }, truncateVisual(metaText, (t.width - 62) / 11)),
        svg('circle', { cx: t.pin.x, cy: t.pin.y, r: 5, fill: isIn ? 'var(--sem-in)' : 'var(--sem-out)', class: 'pin' }),
        svg('title', {}, [t.port.label, t.port.medium, t.port.protocol, t.port.counterpart].filter(Boolean).join(' · ')),
      );
      clipCard(g, t, `terminal-${dir}-${l.inputRail.indexOf(t)}-${l.outputRail.indexOf(t)}`);
      g.dataset.port = t.port.id;
      g.dataset.direction = isIn ? 'from' : 'to';
      g.addEventListener('click', () => startPeel(t.port, isIn ? 'forward' : 'backward'));
      g.addEventListener('mouseenter', () => highlight({ type: 'port', ownerNodeId: '$self', portId: t.port.id, side: sideCls, data: t.port }));
      g.addEventListener('mouseleave', () => highlight(null));
      scene.append(g);
    }

    l.inputRail.forEach(t => terminal(t, '输入'));
    l.outputRail.forEach(t => terminal(t, '输出'));

    const overlay = getOverlay();
    const roleColorMap = {
      store: 'var(--sem-store)',
      foundation: 'var(--sem-found)',
      domain: 'var(--sem-domain)',
      entry: 'var(--sem-in)',
      check: 'var(--sem-store)',
      output: 'var(--sem-out)',
      process: 'var(--sem-proc)',
    };

    for (const b of l.blocks) {
      const n = b.node;
      const belongs = !f || f.steps.some(s => s.nodeId === n.id || (l.compound && n.parentId === s.nodeId));
      const match = !focus || focus.type !== 'node' || focus.data.id === n.id ||
        l.links.some(link => relevant(link) && (link.from.node === n.id || link.to.node === n.id));
      const roleKind = roleKindFor(n);
      const g = svg('g', {
        tabindex: 0,
        role: 'button',
        class: `block block-${roleKind}` + (b.compactCard ? ' block-compact' : '') + (!belongs || !match ? ' fade' : '') + (state.selected?.type === 'node' && state.selected.id === n.id ? ' selected' : ''),
      });
      g.dataset.node = n.id;
      g.append(
        svg('text', { x: b.x + b.width - 15, y: b.y - 8, 'text-anchor': 'end', class: 'endpoint-role source-role' }, '发出'),
        svg('text', { x: b.x + b.width - 15, y: b.y - 8, 'text-anchor': 'end', class: 'endpoint-role target-role' }, '接收'),
      );
      const reachedHop = peelProjection(state).nodes.get(n.id);
      const activeFlowStep = f?.steps[state.step];
      if (activeFlowStep?.nodeId === n.id || (l.compound && activeFlowStep && n.parentId === activeFlowStep.nodeId) || (state.peel && reachedHop === state.peel.depth)) {
        g.classList.add('flow-active-card');
      }
      const roleColor = roleColorMap[roleKind] || 'var(--sem-proc)';
      const statusColor = n.status?.state === 'violation' || n.status?.state === 'stale' ? 'var(--sem-err)'
        : n.status?.dirty || n.status?.state === 'changed' ? 'var(--sem-warn)' : 'var(--sem-ok)';
      const metaEl = svg('text', { x: b.x + 28, y: b.y + 28, class: 'meta' });
      metaEl.append(
        svg('tspan', { class: `role-tag role-tag-${roleKind}` }, ((n.role === 'station' || n.role === 'component') && n.stage ? n.stage : n.role).toUpperCase()),
        svg('tspan', {}, `  ·  L${n.level}  ·  ${n.status?.state || 'clean'}`),
      );

      // Compute independent top-right badge slots so overlay-badge NEVER overlaps footer "进入内部".
      let topRightReserved = 16;
      const conceptKind = state.concept ? conceptMatchKind(state, n.id) : null;
      const projectionBadge = state.peel && reachedHop ? `H${reachedHop}`
        : conceptKind === 'direct' ? '🛡防线'
        : conceptKind === 'inherited' ? '继承防线'
        : conceptKind === 'descendant' ? '子树'
        : conceptKind === 'mentioned' ? '关联' : null;
      const flowSteps = f ? f.steps.map((step, index) => step.nodeId === n.id ? index + 1 : null).filter(Boolean) : [];
      const overlayBadgeText = overlay?.nodeBadges?.[n.id] != null ? String(overlay.nodeBadges[n.id]) : null;
      if (projectionBadge) topRightReserved += 48;
      if (flowSteps.length) topRightReserved += Math.max(25, flowSteps.join(' · ').length * 7 + 16) + 8;
      if (overlayBadgeText) topRightReserved += Math.min(130, Math.max(46, visualUnits(overlayBadgeText) * 10 + 18)) + 8;

      const titleLines = wrapVisualLines(n.name, Math.max(8, (b.width - 16 - topRightReserved) / 16.8), b.height >= 140 ? 2 : 1);
      const footerY = b.y + b.height - 32;
      g.append(
        svg('rect', { x: b.x, y: b.y, width: b.width, height: b.height, rx: 10, class: 'card' }),
        svg('path', { d: `M ${b.x + 10} ${b.y + 2} H ${b.x + b.width - 10}`, stroke: roleColor, 'stroke-width': 4, 'stroke-linecap': 'round' }),
        svg('circle', { cx: b.x + 18, cy: b.y + 24, r: 4, fill: statusColor }),
        metaEl,
      );
      titleLines.forEach((line, i) => {
        const title = svg('text', { x: b.x + 16, y: b.y + 46 + i * 19, class: 'card-title' }, line);
        title.append(svg('title', {}, n.name));
        g.append(title);
      });

      const contextual = f && (f.steps[state.step]?.nodeId === n.id ? f.steps[state.step] : f.steps.find(step => step.nodeId === n.id));
      const description = contextual ? `[本链路] ${contextual.packet} → ${contextual.action}` : n.summary || '';
      const summaryStartY = b.y + 64 + (titleLines.length - 1) * 19;
      const portSummary = l.compactCards && (!l.layered || l.compound);
      const bottomLimitY = Math.min(portSummary ? footerY - 22 : footerY - 8, !l.compactCards ? b.y + 106 : Infinity);
      const room = bottomLimitY - summaryStartY;
      const summaryLines = wrapVisualLines(description, Math.max(8, (b.width - 32) / (b.compactCard ? 12.2 : 13.4)), b.compactCard ? (room >= 14 ? 1 : 0) : (room >= 30 ? 2 : room >= 14 ? 1 : 0));
      summaryLines.forEach((line, i) => g.append(svg('text', {
        x: b.x + 16,
        y: summaryStartY + i * 15,
        class: contextual ? 'card-summary context-role' : 'card-summary',
      }, line)));
      const chips = l.chipsByNode?.[n.id] ?? [];
      if (portSummary) {
        const chipSummary = chips.length
          ? chips.slice(0, b.compactCard ? 2 : 3).map(c => (c.dir === 'in' ? '←' : '→') + c.label).join(' · ') + (chips.length > (b.compactCard ? 2 : 3) ? ` +${chips.length - (b.compactCard ? 2 : 3)}` : '')
          : (b.compactCard ? '' : `输入 ${n.inputs.length} · 输出 ${n.outputs.length}`);
        if (chipSummary) {
          g.append(svg('text', { x: b.x + 16, y: footerY - 9, class: chips.length ? 'port-summary dep-chips' : 'port-summary' }, truncateVisual(chipSummary, (b.width - 32) / 10.2)));
        }
      }

      if (!l.compactCards) {
        for (const [ports, pins, side] of [[n.inputs, b.inPins, 'in'], [n.outputs, b.outPins, 'out']]) {
          for (const p of ports) {
            const pin = pins[p.id];
            if (!pin) continue;
            const portMaxUnits = Math.max(6, ((side === 'in' ? n.outputs : n.inputs).length ? b.width / 2 - 22 : b.width - 34) / 10.2);
            const text = svg('text', {
              x: pin.x + (side === 'in' ? 10 : -10),
              y: pin.y + 3,
              'text-anchor': side === 'in' ? 'start' : 'end',
              class: `port-label port-label-${side}`,
            }, truncateVisual(p.label, portMaxUnits));
            text.append(svg('title', {}, [p.label, p.medium, p.protocol, p.counterpart].filter(Boolean).join(' · ')));
            const dot = svg('circle', { cx: pin.x, cy: pin.y, r: 6, fill: mediaColor(p.medium), class: 'pin port-target', tabindex: 0, role: 'button' });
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
      }

      g.append(svg('line', { x1: b.x + 12, y1: footerY, x2: b.x + b.width - 12, y2: footerY, class: 'footer-divider' }));
      const metrics = n.metrics || {};
      const metric = metrics.dirtyFileCount ? `${metrics.dirtyFileCount} 变更`
        : metrics.fileCount ? `${metrics.fileCount} 文件${metrics.routeCount ? ` · ${metrics.routeCount} 路由` : ''}${metrics.dbTableCount ? ` · ${metrics.dbTableCount} 表` : ''}`
        : metrics.dbTableCount ? `${metrics.dbTableCount} 表` : '暂无指标';
      g.append(svg('text', {
        x: b.x + 16,
        y: footerY + 20,
        class: metrics.dirtyFileCount || (state.filter === 'gaps' && n.cognition?.gapCount) ? 'footer-metric dirty' : 'footer-metric',
      }, truncateVisual(state.filter === 'gaps' && n.cognition?.gapCount ? `${n.cognition.gapCount} 缺口` : metric, Math.max(0, (b.width - 32 - (n.children.length ? 105 : 0)) / 10))));

      // Independent top-right badge lane (right-to-left placement, zero collision with footer "进入内部").
      let rightCursor = b.x + b.width - 12;
      if (projectionBadge) {
        const w = 42;
        rightCursor -= w;
        g.append(
          svg('rect', { x: rightCursor, y: b.y + 12, width: w, height: 22, rx: 11, class: state.peel ? 'peel-badge' : 'concept-badge' }),
          svg('text', { x: rightCursor + w / 2, y: b.y + 27, 'text-anchor': 'middle', class: 'flow-badge-text' }, projectionBadge),
        );
        rightCursor -= 6;
      }
      if (flowSteps.length) {
        const text = flowSteps.join(' · ');
        const w = Math.max(25, text.length * 7 + 16);
        const active = flowSteps.includes(state.step + 1);
        rightCursor -= w;
        g.append(
          svg('rect', { x: rightCursor, y: b.y + 12, width: w, height: 22, rx: 11, class: active ? 'flow-badge active' : 'flow-badge' }),
          svg('text', { x: rightCursor + w / 2, y: b.y + 27, 'text-anchor': 'middle', class: 'flow-badge-text' }, text),
        );
        rightCursor -= 6;
      }
      if (overlayBadgeText) {
        const clamped = truncateVisual(overlayBadgeText, 12);
        const w = Math.min(130, Math.max(46, visualUnits(clamped) * 10 + 18));
        rightCursor -= w;
        g.append(
          svg('rect', { x: rightCursor, y: b.y + 12, width: w, height: 22, rx: 6, class: 'overlay-badge' }),
          svg('text', { x: rightCursor + w / 2, y: b.y + 27, 'text-anchor': 'middle', class: 'overlay-badge-text' }, clamped),
        );
      }

      if (n.children.length) {
        const enterText = b.compactCard ? `进入 (${n.children.length}) →` : `进入内部 (${n.children.length}) →`;
        const enter = svg('text', { x: b.x + b.width - 14, y: footerY + 20, 'text-anchor': 'end', class: 'enter' }, enterText);
        enter.addEventListener('click', e => { e.stopPropagation(); navigate(n.id); });
        g.append(enter);
      }

      const marked = overlay?.highlightedNodeIds?.includes(n.id);
      g.classList.toggle('overlay-highlight', !!marked);
      clipCard(g, b, `block-${l.blocks.indexOf(b)}`);
      g.addEventListener('click', () => select('node', n));
      g.addEventListener('mouseenter', () => highlight({ type: 'node', data: n }));
      g.addEventListener('mouseleave', () => highlight(null));
      scene.append(g);
    }

    scene.append(labelsLayer);
    highlight(state.hover, true);
  }

  return { renderCanvas, highlight };
}
