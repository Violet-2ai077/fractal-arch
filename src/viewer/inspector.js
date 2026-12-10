import {
  decodeDisplayText,
  splitProseParagraphs,
  tokenizeRichText,
  truncateVisual,
} from '../core/layout.mjs';
import {
  button,
  conceptMatchKind,
  currentConcept,
  currentFlow,
  currentNode,
  el,
  resolvedSelection,
} from './state.js';

export function createInspectorRenderer(ctx) {
  const { $, state, options, apiBase, embedded, select, startPeel, navigate, highlight, render } = ctx;
  let evidenceSeq = 0;

  function bumpEvidenceSeq() {
    evidenceSeq++;
  }

  function section(parent, title) {
    parent.append(el('h3', title));
  }

  function listing(parent, items, renderItem) {
    for (const item of items || []) parent.append(renderItem(item));
  }

  function rich(target, text) {
    for (const token of tokenizeRichText(decodeDisplayText(text))) {
      target.append(token.kind === 'code' ? el('code', token.value, 'inline-code') : document.createTextNode(token.value));
    }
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

  function renderEvidenceEdgeButtons(parent, edges) {
    if (!edges?.length) {
      parent.append(el('p', '暂无扫描证据边'));
      return;
    }
    for (const edge of edges) {
      if (edge.kind === 'db') {
        const arrow = typeof edge.id === 'string' ? edge.id.indexOf('->') : -1;
        const target = arrow !== -1 ? edge.id.slice(arrow + 2) : edge.id;
        if (target && !target.startsWith('db:bay:')) {
          parent.append(button(`SQL · ${target} (${edge.count ?? 1})`, () => evidence('/api/sql-evidence?target=' + encodeURIComponent(target)), 'item evidence-item'));
        } else if (edge.samples?.length) {
          for (const s of edge.samples) {
            if (s.file) parent.append(evidenceButton(s.file, s.line || 1, `${s.operation || 'SQL'} · ${s.file}:${s.line || 1}`));
          }
        } else {
          parent.append(inspectorRow(edge.kind, edge.id));
        }
        continue;
      }
      if (edge.samples?.length) {
        for (const s of edge.samples) {
          if (s.from) {
            const label = `${s.from}:${s.line || 1}${s.to ? ` → ${s.to}` : ''}`;
            parent.append(evidenceButton(s.from, s.line || 1, label));
          } else if (s.file) {
            parent.append(evidenceButton(s.file, s.line || 1, `${s.file}:${s.line || 1}`));
          }
        }
        continue;
      }
      if (edge.kind === 'file' && typeof edge.id === 'string') {
        const arrow = edge.id.indexOf('->');
        const fromFile = arrow !== -1 ? edge.id.slice(0, arrow) : edge.id;
        parent.append(evidenceButton(fromFile, 1, edge.id));
        continue;
      }
      parent.append(inspectorRow(edge.kind, edge.id));
    }
  }

  function linkEvidenceCard(edges) {
    const card = inspectorCard(`证据边 · ${edges?.length || 0}`);
    renderEvidenceEdgeButtons(card, edges);
    return card;
  }

  function prose(text) {
    const box = el('div', undefined, 'insp-prose');
    const paragraphs = splitProseParagraphs(text);
    const content = el('div');
    const draw = expanded => {
      content.replaceChildren();
      const parts = expanded ? paragraphs : [truncateVisual(paragraphs[0] || '', 180)];
      for (const part of parts) {
        const p = el('p');
        rich(p, part);
        content.append(p);
      }
    };
    box.append(content);
    const decodedLen = decodeDisplayText(text).length;
    const long = decodedLen > 220;
    draw(!long);
    if (long) {
      let expanded = false;
      const toggle = button(`展开完整说明（共 ${decodedLen} 字）`, () => {
        expanded = !expanded;
        draw(expanded);
        toggle.textContent = expanded ? '收起说明' : `展开完整说明（共 ${decodedLen} 字）`;
      }, 'prose-toggle');
      box.append(toggle);
    }
    return box;
  }

  async function evidence(url) {
    const seq = ++evidenceSeq;
    const panel = $('evidence-panel') || $('inspector');
    let box = $('evidence-view');
    if (!box) {
      box = el('div');
      box.dataset.role = 'evidence-view';
      panel.replaceChildren(box);
    }
    if (panel.dataset.role === 'evidence-panel') panel.hidden = false;
    box.textContent = '正在读取证据…';
    try {
      const parsed = new URL(url, 'http://viewer.local');
      const req = parsed.pathname.endsWith('sql-evidence')
        ? { kind: 'sql', target: parsed.searchParams.get('target') }
        : { kind: 'file', file: parsed.searchParams.get('file'), line: Number(parsed.searchParams.get('line') || 1) };
      let data;
      if (options.onReadEvidence) {
        data = await options.onReadEvidence(req);
      } else if (embedded) {
        throw new Error('当前宿主未提供证据预览');
      } else {
        const r = await fetch(apiBase + url);
        data = await r.json();
        if (!r.ok) throw new Error(data.error || '证据读取失败');
      }
      if (seq !== evidenceSeq || !box.isConnected) return;
      const items = Array.isArray(data) ? data : [data];
      box.replaceChildren();
      const closeAll = () => {
        box.remove();
        if (panel.dataset.role === 'evidence-panel') panel.hidden = true;
      };
      const topBar = el('div', undefined, 'evidence-bar');
      topBar.append(
        el('strong', `证据预览 · ${items.length} 项`),
        button('关闭 ×', closeAll, 'evidence-close-all'),
      );
      box.append(topBar);
      items.forEach((item, idx) => {
        const snippet = item.snippet || item;
        const details = el('details', undefined, 'evidence-accordion');
        details.open = idx === 0;
        const summary = el('summary', `${item.operation || '源码'} · ${snippet.file || item.file || ''}${snippet.highlightLine ? `:${snippet.highlightLine}` : ''}`);
        details.append(summary);
        if (snippet.kind === 'directory') {
          details.append(el('pre', (snippet.entries || []).join('\n'), 'code'));
        } else {
          const pre = el('pre', undefined, 'code');
          const hl = snippet.highlightLine || item.highlightLine || req.line;
          (snippet.content || '').split('\n').forEach((line, i) => {
            const number = (snippet.startLine || 1) + i;
            pre.append(el('div', `${String(number).padStart(5)}  ${line}`, number === hl ? 'evidence-highlight' : ''));
          });
          details.append(pre);
        }
        box.append(details);
      });
      panel.scrollIntoView?.({ block: 'nearest' });
    } catch (e) {
      if (seq === evidenceSeq && box.isConnected) box.textContent = e.message;
    }
  }

  const evidenceButton = (file, line = 1, label = file) =>
    button(label, () => evidence(`/api/evidence?file=${encodeURIComponent(file)}&line=${line}`), 'item');

  function truthItem(item) {
    const card = el('div', undefined, 'truth-item');
    card.append(el('span', item.code || 'validation', 'badge'));
    const id = item.nodeId || item.moduleId;
    if (id) card.append(el('strong', state.model.nodes[id]?.name || id));
    for (const [key, value] of Object.entries(item)) {
      if (['code', 'nodeId', 'moduleId'].includes(key) || value == null) continue;
      const p = el('p');
      rich(p, `${key}: ${typeof value === 'object' ? Object.entries(value).map(([k, v]) => `${k}: ${v}`).join(' · ') : value}`);
      card.append(p);
    }
    return card;
  }

  function renderInspector() {
    const inspector = $('inspector');
    evidenceSeq++;
    inspector.replaceChildren();
    $('inspect-tab').classList.toggle('active', state.tab === 'inspect');
    $('truth-tab').classList.toggle('active', state.tab === 'truth');

    if (state.tab === 'truth') {
      const c = state.model.nodes[state.model.rootId]?.cognition || {
        factLinkCount: state.model.validation?.epistemicSummary?.FACT || 0,
        inferenceLinkCount: state.model.validation?.epistemicSummary?.INFERENCE || 0,
        relayLinkCount: state.model.validation?.epistemicSummary?.RELAY || 0,
        debtLinkCount: state.model.validation?.epistemicSummary?.DEBT || 0,
        conflictLinkCount: state.model.validation?.epistemicSummary?.CONFLICT || 0,
      };
      const breakdown = el('div', undefined, 'epistemic-breakdown');
      for (const [kind, count] of [
        ['FACT', c.factLinkCount],
        ['INFERENCE', c.inferenceLinkCount],
        ['RELAY', c.relayLinkCount ?? state.model.validation?.epistemicSummary?.RELAY ?? 0],
        ['DEBT', c.debtLinkCount],
        ['CONFLICT', c.conflictLinkCount],
      ]) {
        breakdown.append(el('span', `${kind} ${count}`, `epistemic-pill ${kind.toLowerCase()}`));
      }
      inspector.append(breakdown);

      section(inspector, '端口守恒校验');
      inspector.append(el('p', state.model.validation.ok ? '✓ 校验通过 · 0 错误' : `${state.model.validation.errors.length} 个错误`));
      listing(inspector, state.model.validation.errors, truthItem);

      section(inspector, '未声明的真实耦合');
      inspector.append(el('p', '以下依赖来自静态扫描，是真实代码中尚未明确绘入概念连线的耦合。'));
      const undeclared = state.model.validation.warnings.filter(w => w.code === 'undeclared_coupling');
      if (!undeclared.length) {
        inspector.append(el('p', '✓ 0 项未声明耦合', 'truth-ok'));
      }
      listing(inspector, undeclared, w => {
        const d = el('details');
        d.append(el('summary', `${w.from} → ${w.to} · ${w.runtimeCount} 处`));
        for (const sample of w.samples || []) {
          if (sample.from) d.append(evidenceButton(sample.from, 1, `${sample.from} → ${sample.to}${sample.typeOnly ? ' [type]' : ''}`));
        }
        return d;
      });

      const otherWarnings = state.model.validation.warnings.filter(w => w.code !== 'undeclared_coupling');
      for (const code of [...new Set(otherWarnings.map(w => w.code))]) {
        section(inspector, code);
        for (const warning of otherWarnings.filter(w => w.code === code)) inspector.append(truthItem(warning));
      }

      section(inspector, '扫描变更摘要 (facts.diff)');
      const diff = state.model.diff || {};
      inspector.append(el('p', `状态：${diff.status || 'clean'} · 变更模块：${(diff.dirtyModules || []).length} · 新增边：${(diff.addedEdges || []).length} · 移除边：${(diff.removedEdges || []).length}`));
      if (diff.addedNodes?.length) inspector.append(el('p', `新增模块：${diff.addedNodes.join(', ')}`));
      if (diff.removedNodes?.length) inspector.append(el('p', `移除模块：${diff.removedNodes.join(', ')}`));
      if (diff.addedEdges?.length) inspector.append(el('p', `新增依赖：${diff.addedEdges.join(', ')}`));
      if (diff.removedEdges?.length) inspector.append(el('p', `移除依赖：${diff.removedEdges.join(', ')}`));

      section(inspector, '未纳管源码目录');
      const unmapped = state.model.unmappedTerritories || [];
      if (!unmapped.length) inspector.append(el('p', '✓ 无未纳管源码目录'));
      for (const item of unmapped) {
        inspector.append(truthItem({ code: 'unmapped_territory', path: item.path, trackedSourceFiles: item.trackedSourceFiles }));
      }

      section(inspector, '受影响模块');
      for (const n of Object.values(state.model.nodes).filter(n => n.status?.dirty && n.moduleId && n.role !== 'station' && n.role !== 'component')) {
        inspector.append(button(`L${n.level} · ${n.name} · ${n.status.state}`, () => {
          if (n.children.length) navigate(n.id);
          else { navigate(n.parentId); select('node', n); }
        }, 'item'));
      }
      return;
    }

    if (state.concept) {
      const c = currentConcept(state);
      if (c) {
        const header = el('div', undefined, 'insp-header');
        header.append(el('span', '概念防线投影', 'badge'), el('h2', c.name));
        const invariants = inspectorCard(`防线不变量 · ${c.invariants.length}`);
        for (const invariant of c.invariants) {
          invariants.append(button(`${invariant.nodeName} · ${invariant.text}`, () => {
            const target = state.model.nodes[invariant.nodeId];
            if (!target) return;
            if (target.id === state.id) { state.selected = null; render(); }
            else { navigate(target.parentId || target.id); select('node', target); }
          }, 'item'));
        }
        inspector.append(header, prose(c.summary || ''), invariants);
        if (!state.selected) return;
      }
    }

    const cur = currentNode(state);
    const s = resolvedSelection(state);
    const data = s?.data || cur;
    if (!data) return;

    if (s?.type === 'matrix') {
      const header = el('div', undefined, 'insp-header');
      header.append(el('h2', `交互矩阵 · ${data.count} 条契约`));
      inspector.append(header);
      for (const link of data.members) {
        const part = el('div', undefined, 'member-contract');
        const endpointText = (ref, from) => {
          const n = ref.node === '$self' ? cur : state.model.nodes[ref.node];
          const ports = ref.node === '$self' ? (from ? n.inputs : n.outputs) : (from ? n.outputs : n.inputs);
          return `${n.name} · ${ports.find(p => p.id === ref.port)?.label || ref.port || '无端口'}`;
        };
        const endpoints = el('p');
        rich(endpoints, `${endpointText(link.from, true)} → ${endpointText(link.to, false)}`);
        const reason = el('p');
        rich(reason, link.epistemic?.reason || '');
        const kind = link.epistemic?.kind || 'INFERENCE';
        part.append(el('strong', link.label), endpoints, el('span', kind, `epistemic-pill ${kind.toLowerCase()}`), reason);
        if (link.epistemic?.evidenceEdges?.length) renderEvidenceEdgeButtons(part, link.epistemic.evidenceEdges);
        inspector.append(part);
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
          const owner = ref.node === '$self' ? cur : state.model.nodes[ref.node];
          const ports = ref.node === '$self' ? (from ? owner.inputs : owner.outputs) : (from ? owner.outputs : owner.inputs);
          return `${owner.name} (${ports.find(port => port.id === ref.port)?.label || ref.port || '无端口'})`;
        };
        const endpoints = el('p');
        rich(endpoints, `${formatEnd(data.from, true)} → ${formatEnd(data.to, false)}`);
        header.append(endpoints);
      }
      inspector.append(header);
      if (data.detail) {
        const detail = el('p');
        rich(detail, data.detail);
        inspector.append(detail);
      }
      if (isLink && data.bundled) {
        const name = ref => ref.node === '$self' ? '边界' : state.model.nodes[ref.node].name;
        inspector.append(el('h3', `${name(data.from)} → ${name(data.to)} · 聚合通道 (${data.count} 条交互)`));
        inspector.append(button(`在画布摊开这 ${data.count} 条明细线`, () => {
          (state.expandedPairs[state.id] ||= new Set()).add(`${data.from.node}=>${data.to.node}`);
          state.selected = null; state.hover = null; render();
        }, 'item'));
        for (const ref of [data.from, data.to]) {
          const target = state.model.nodes[ref.node];
          if (target?.children.length) inspector.append(button(`进入「${target.name}」内部查看 →`, () => navigate(target.id), 'item'));
        }
        for (const member of data.members) {
          const detail = el('div', undefined, 'member-contract');
          const portName = (ref, side) => {
            const target = ref.node === '$self' ? cur : state.model.nodes[ref.node];
            const ports = ref.node === '$self' ? (side === 'from' ? target.inputs : target.outputs) : (side === 'from' ? target.outputs : target.inputs);
            return ports.find(port => port.id === ref.port)?.label || ref.port || target.name;
          };
          const endpoints = el('p');
          rich(endpoints, `${portName(member.from, 'from')} → ${portName(member.to, 'to')}`);
          const reason = el('p');
          rich(reason, member.epistemic?.reason || '');
          const kind = member.epistemic?.kind || 'INFERENCE';
          detail.append(el('strong', member.label), endpoints, el('span', member.medium, 'badge'),
            el('span', kind, `epistemic-pill ${kind.toLowerCase()}`), reason);
          if (member.epistemic?.evidenceEdges?.length) detail.append(linkEvidenceCard(member.epistemic.evidenceEdges));
          inspector.append(detail);
        }
      }
      if (isLink) {
        const pair = `${data.from.node}=>${data.to.node}`;
        if (state.expandedPairs[state.id]?.has(pair)) {
          inspector.append(button('收回为聚合通道', () => {
            state.expandedPairs[state.id].delete(pair);
            state.selected = null; state.hover = null; render();
          }, 'item'));
        }
        const e = data.epistemic || { kind: 'INFERENCE', reason: '', evidenceEdges: [] };
        const titles = {
          FACT: '✓ FACT · 静态扫描实证',
          INFERENCE: '◎ INFERENCE · 跨边界语义推导',
          RELAY: e.grounded ? '↳ RELAY · 边界端口委派（承接实证）' : '↳ RELAY · 边界端口委派（承接推导）',
          DEBT: '⚠ DEBT · 治理债',
          CONFLICT: '⚠ CONFLICT · 证据冲突',
        };
        const reason = el('p');
        rich(reason, e.reason);
        inspector.append(el('p', titles[e.kind] || e.kind, `epistemic-pill ${e.kind.toLowerCase()}`), reason, linkEvidenceCard(e.evidenceEdges));
      }
      const metadata = inspectorCard(isLink ? '契约信息' : '端口信息');
      for (const [key, label] of [['medium', '媒介'], ['protocol', '协议'], ['counterpart', '对端'], ['kind', '类型'], ['coveredEdges', '覆盖依赖']]) {
        const value = data[key];
        if (value) metadata.append(inspectorRow(label, typeof value === 'object' ? JSON.stringify(value) : value));
      }
      if (metadata.childElementCount > 1) inspector.append(metadata);
      if (!isLink) {
        const endpointSide = s.side === 'in'
          ? (s.ownerNodeId === '$self' ? 'from' : 'to')
          : (s.ownerNodeId === '$self' ? 'to' : 'from');
        const touchingLinks = (cur?.links ?? []).filter(l => l[endpointSide]?.node === s.ownerNodeId && l[endpointSide]?.port === s.portId);
        const portLinksCard = inspectorCard(`关联契约 · ${touchingLinks.length}`);
        if (!touchingLinks.length) portLinksCard.append(el('p', '当前层级无直接关联连线'));
        for (const l of touchingLinks) {
          const kind = l.epistemic?.kind || 'INFERENCE';
          const row = button(`[${kind}] ${l.label || l.id}`, () => select('link', state.layout?.links?.find(x => (x.members || [x]).some(m => m.id === l.id)) || l), 'item');
          portLinksCard.append(row);
        }
        inspector.append(portLinksCard);
        if (state.peel && state.peel.port?.id === s.portId) {
          const traceCard = inspectorCard(`IOAYN 追踪路径 · ${state.peel.trace.maxHop} 跳`);
          for (const hop of state.peel.trace.hops) {
            const names = hop.nodeIds.map(id => state.model.nodes[id]?.name || id).join('、') || '边界端口';
            traceCard.append(inspectorRow(`第 ${hop.hop} 跳`, names));
          }
          for (const stop of state.peel.trace.stoppedNodes || []) {
            traceCard.append(inspectorRow('止步诊断', `${state.model.nodes[stop.nodeId]?.name || stop.nodeId}：${stop.reason}`));
          }
          inspector.append(traceCard);
        }
      }
      return;
    }

    const nodeState = data.status?.state || 'clean';
    const header = el('div', undefined, 'insp-header');
    header.append(el('span', data.role, `badge badge-${data.role}`), el('span', `L${data.level}`, 'badge'), el('span', nodeState, `badge badge-${nodeState}`), el('h2', data.name));
    if (data.subtitle) header.append(el('p', data.subtitle));
    if (data.children.length && data.id !== state.id) header.append(button(`进入内部结构 (${data.children.length}) →`, () => navigate(data.id), 'item'));
    inspector.append(header);

    const m = data.metrics || {};
    const cognition = data.cognition || { factLinkCount: 0, inferenceLinkCount: 0, conflictLinkCount: 0, gapCount: 0 };
    const grid = el('div', undefined, 'insp-kpi-grid');
    for (const [label, value] of [
      ['文件', `${m.fileCount || 0}${m.dirtyFileCount ? ` · ${m.dirtyFileCount}变` : ''}`],
      ['路由', m.routeCount || 0],
      ['数据库', m.dbTableCount ? `表 ${m.dbTableCount}` : `R${m.dbReadCount || 0} / W${m.dbWriteCount || 0}`],
      ['实证 / 推导', `${cognition.factLinkCount} / ${cognition.inferenceLinkCount}`],
    ]) {
      const tile = el('div');
      tile.append(el('small', label), el('strong', String(value)));
      grid.append(tile);
    }
    inspector.append(grid, prose(data.summary || ''));

    // When a child node is selected on canvas, show its inbound/outbound contracts with bidirectional edge hover.
    if (s?.type === 'node' && state.layout?.links?.length) {
      const nodeLinks = state.layout.links.filter(l => l.from.node === data.id || l.to.node === data.id);
      if (nodeLinks.length) {
        const relCard = el('details', undefined, 'insp-card');
        relCard.open = nodeLinks.length <= 8;
        relCard.append(el('summary', `关联交互契约 · ${nodeLinks.length}`));
        const list = el('div');
        for (const link of nodeLinks) {
          const dir = link.from.node === data.id ? '发出 →' : '← 接收';
          const peerId = link.from.node === data.id ? link.to.node : link.from.node;
          const peerName = peerId === '$self' ? '边界' : (state.model.nodes[peerId]?.name || peerId);
          const ep = link.epistemic?.kind || 'INFERENCE';
          const btn = button(`${dir} ${peerName} · ${link.label || link.id} [${ep}]`, () => select('link', link), 'item contract-hover-row');
          btn.addEventListener('mouseenter', () => highlight?.({ type: 'link', data: link }));
          btn.addEventListener('mouseleave', () => highlight?.(null));
          list.append(btn);
        }
        relCard.append(list);
        inspector.append(relCard);
      }
    }

    const contextualSteps = currentFlow(state)?.steps.filter(step => step.nodeId === data.id) || [];
    if (contextualSteps.length) {
      const box = el('div', undefined, 'context-box');
      box.append(el('strong', '本链路上下文角色'));
      for (const step of contextualSteps) box.append(el('p', `第 ${step.order} 步 · 收到：${step.packet} → 动作：${step.action}`));
      inspector.append(box);
    }

    const why = el('details', undefined, 'insp-card');
    why.open = Boolean(data.why);
    why.append(el('summary', '为什么这样设计'), prose(data.why || '暂无说明'));
    inspector.append(why);

    for (const [key, title] of [['owns', '核心职责'], ['invariants', '关键不变量']]) {
      const items = data[key] || [];
      const card = el('details', undefined, 'insp-card');
      card.open = Boolean(items.length);
      card.append(el('summary', `${title} · ${items.length}`));
      const ul = el('ul');
      listing(ul, items, v => { const li = el('li'); rich(li, v); return li; });
      card.append(ul);
      inspector.append(card);
    }

    if (state.concept) {
      const kind = conceptMatchKind(state, data.id);
      const labels = {
        direct: '🛡 直接执行防线不变量',
        inherited: '🛡 继承自所属模块/域的防线不变量',
        descendant: '子树包含防线执行节点',
        mentioned: '概念关联节点',
      };
      if (kind) inspector.append(el('p', labels[kind]));
    }

    for (const [key, title, side] of [['inputs', '输入端口', 'in'], ['outputs', '输出端口', 'out']]) {
      const ports = data[key] || [];
      const card = el('details', undefined, 'insp-card');
      card.open = ports.length > 0 && ports.length <= 8;
      card.append(el('summary', `${title} · ${ports.length}`));
      const list = el('div');
      let expanded = false;
      const draw = () => {
        list.replaceChildren();
        for (const p of expanded ? ports : ports.slice(0, 6)) {
          const btn = button('', () => data.id === state.id ? startPeel(p, side === 'in' ? 'forward' : 'backward') : select('port', p, data.id, side), `item port-item port-${side}`);
          const top = el('div');
          top.append(el('span', side === 'in' ? '输入' : '输出', `port-dir-tag ${side}`), el('span', ` ${p.medium}${p.counterpart ? ` · ${p.counterpart}` : ''}`));
          btn.append(top, el('div', p.label));
          list.append(btn);
        }
        if (ports.length > 6) {
          list.append(button(expanded ? '收起端口' : `显示其余 ${ports.length - 6} 个端口`, () => { expanded = !expanded; draw(); }, 'item'));
        }
      };
      draw();
      card.append(list);
      inspector.append(card);
    }

    const details = el('details', undefined, 'insp-card');
    details.append(el('summary', '详细 SQL 与认知指标'));
    for (const [field, title] of [['dbInitiated', '发起 SQL'], ['dbReceived', '收到 SQL']]) {
      const db = m[field];
      details.append(el('p', db ? `${title}：读 ${db.read} / 写 ${db.write} / 函数 ${db.fn}` : `${title}：不适用`));
    }
    details.append(el('p', `冲突 ${cognition.conflictLinkCount} · 缺口 ${cognition.gapCount}`));
    inspector.append(details);

    const groups = [
      ['源码文件', data.evidenceFiles || [], e => evidenceButton(e)],
      ['HTTP 路由', m.routes || [], r => evidenceButton(r.file, r.line, `${r.method} ${r.path}`)],
      ['数据库对象', m.topDbObjects || [], o => {
        const name = typeof o === 'string' ? o : o.id || o.name || o.target;
        return button(name, () => evidence('/api/sql-evidence?target=' + encodeURIComponent(name)), 'item');
      }],
    ];
    const evidenceCard = el('details', undefined, 'insp-card');
    evidenceCard.open = true;
    evidenceCard.append(el('summary', `真实代码与 SQL 证据 · ${groups.reduce((n, g) => n + g[1].length, 0)}`));
    for (const [title, items, renderItem] of groups) {
      if (!items.length) continue;
      evidenceCard.append(el('h4', title));
      const list = el('div');
      let expanded = false;
      const draw = () => {
        list.replaceChildren();
        for (const item of expanded ? items : items.slice(0, 8)) {
          const entry = renderItem(item);
          entry.classList.add('evidence-item');
          list.append(entry);
        }
        if (items.length > 8) {
          list.append(button(expanded ? '收起' : `显示全部 ${items.length} 项`, () => { expanded = !expanded; draw(); }, 'item'));
        }
      };
      draw();
      evidenceCard.append(list);
    }
    inspector.append(evidenceCard);
  }

  return { renderInspector, evidence, bumpEvidenceSeq };
}
