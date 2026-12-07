import { button, currentNode, el, roleKindFor, visibleLink } from './state.js';

export function createMatrixRenderer(ctx) {
  const { $, state, getOverlay, select, navigate, renderInspector } = ctx;

  return function renderMatrix() {
    const cur = currentNode(state);
    if (!cur) return;
    const container = $('matrix-view');
    container.replaceChildren();
    container.append(el('p', '纵轴为发出方 · 横轴为接收方 · 点击任意数字格查看具体输入输出契约 · 零连线零交叉', 'matrix-description'));

    const table = el('table', undefined, 'matrix-table');
    const head = el('thead');
    const header = el('tr');
    header.append(el('th', '发出方 ↓ / 接收方 →'));

    const children = (cur.children ?? []).map(id => state.model.nodes[id]).filter(Boolean);
    const overlay = getOverlay();

    function nodeHeader(n) {
      const roleKind = roleKindFor(n);
      const cell = el('th');
      const selectButton = button('', () => select('node', n), 'matrix-node');
      selectButton.append(el('span', '', `matrix-role-dot ${roleKind}`), document.createTextNode(n.name));
      selectButton.addEventListener('dblclick', () => { if (n.children.length) navigate(n.id); });
      const marked = overlay?.highlightedNodeIds?.includes(n.id);
      cell.classList.toggle('overlay-highlight', !!marked);
      cell.classList.toggle('overlay-dim', !!overlay?.dimUnmatched && !marked);
      cell.append(selectButton);
      if (overlay?.nodeBadges?.[n.id] != null) cell.append(el('span', String(overlay.nodeBadges[n.id]), 'overlay-matrix-badge'));
      if (n.children.length) cell.append(button('进入 →', () => navigate(n.id), 'matrix-enter'));
      return cell;
    }

    for (const child of children) header.append(nodeHeader(child));
    if (cur.outputs.length) header.append(el('th', '外部输出', 'matrix-boundary-out'));
    head.append(header);
    table.append(head);

    const body = el('tbody');
    const rows = [...(cur.inputs.length ? [null] : []), ...children];
    const cols = [...children, ...(cur.outputs.length ? [null] : [])];
    for (const row of rows) {
      const tr = el('tr');
      tr.append(row ? nodeHeader(row) : el('th', '外部输入', 'matrix-boundary-in'));
      for (const col of cols) {
        const td = el('td');
        if (row && col && row.id === col.id) { td.textContent = '—'; tr.append(td); continue; }
        const links = (cur.links ?? []).filter(link =>
          link.from.node === (row?.id || '$self') &&
          link.to.node === (col?.id || '$self') &&
          visibleLink(state, link));
        if (!links.length) {
          td.textContent = '·';
        } else {
          const cellRole = !row ? ' cell-in' : !col ? ' cell-out' : (row.role === 'store' || col.role === 'store') ? ' cell-store' : '';
          const cell = button(String(links.length), () => {
            state.selected = { type: 'matrix', ids: links.map(link => link.id) };
            state.tab = 'inspect';
            $('drawer').classList.remove('hidden');
            renderInspector();
          }, 'matrix-cell' + cellRole);
          cell.title = links.map(link => link.label).join('\n');
          for (const kind of [...new Set(links.map(link => link.epistemic?.kind || 'INFERENCE'))]) {
            cell.append(el('span', '●', `matrix-dot ${kind.toLowerCase()}`));
          }
          td.append(cell);
        }
        tr.append(td);
      }
      body.append(tr);
    }
    table.append(body);
    container.append(table);
  };
}
