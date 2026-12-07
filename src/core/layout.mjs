export function decodeDisplayText(text) {
  return String(text ?? '').replace(/&(?:lt|gt|quot|#39|apos|amp);/g, entity => ({
    '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&apos;': "'", '&amp;': '&',
  }[entity]));
}

export function visualUnits(text) {
  return [...String(text ?? '')].reduce((n, c) => n + (
    c.codePointAt(0) > 255 ? 1 : 'WMGOQDHNU'.includes(c) ? 0.68 : "ilI1.:;|'`,!/-()[] ".includes(c) ? 0.34 : 0.56
  ), 0);
}

export function truncateVisual(text, maxUnits) {
  const value = decodeDisplayText(text);
  if (visualUnits(value) <= maxUnits) return value;
  if (maxUnits < 1) return '';
  let out = '';
  for (const c of value) {
    if (visualUnits(out + c) + 1 > maxUnits + 1e-9) break;
    out += c;
  }
  return out.trimEnd() + '…';
}

export function wrapVisualLines(text, maxUnits, maxLines = 2) {
  const value = decodeDisplayText(text);
  if (maxUnits <= 0 || maxLines <= 0) return [];
  const lines = [];
  let line = '';
  const remaining = [...value];
  while (remaining.length && lines.length < maxLines) {
    const c = remaining.shift();
    if (visualUnits(line + c) <= maxUnits + 1e-9 && c !== '\n') { line += c; continue; }
    if (line) {
      lines.push(line.trimEnd());
      line = '';
      if (c !== '\n') remaining.unshift(c);
    } else if (c === '\n') {
      lines.push('');
    }
  }
  if (line && lines.length < maxLines) lines.push(line.trimEnd());
  if (remaining.length && lines.length) {
    lines[lines.length - 1] = truncateVisual(lines.at(-1) + remaining.join(''), maxUnits);
  }
  return lines;
}

export function splitProseParagraphs(text) {
  return decodeDisplayText(text).replace(/\r\n?/g, '\n').split(/\n+/).filter(Boolean).flatMap(p => {
    if (p.length <= 180) return [p];
    const sentences = p.split(/(?<=[。！？])|(?<=\.)(?= )/);
    const out = [];
    let chunk = '';
    let count = 0;
    for (const part of sentences) {
      if (!part) continue;
      if (chunk && count >= 2) {
        out.push(chunk);
        chunk = '';
        count = 0;
      }
      chunk += part;
      count++;
    }
    if (chunk) out.push(chunk);
    return out;
  });
}

export function tokenizeRichText(text) {
  const value = String(text ?? '');
  const re = /(?:\$[A-Za-z_][\w]*\/[^\s，。；、）]+|(?:[\w.-]+\/|\/)[\w.\/*<>-]+|\b[\w-]+\.(?:sh|json|xml|sql|py|ts|js|mjs|yaml|yml|toml|md)\b|\b[A-Za-z][A-Za-z0-9]*(?:_[A-Za-z0-9]+)+\b)/g;
  const result = [];
  let last = 0;
  for (const match of value.matchAll(re)) {
    if (match.index > last) result.push({ kind: 'text', value: value.slice(last, match.index) });
    result.push({ kind: 'code', value: match[0] });
    last = match.index + match[0].length;
  }
  if (last < value.length) result.push({ kind: 'text', value: value.slice(last) });
  return result;
}

const isInternalRole = role => role === 'station' || role === 'component';

// Order upstream processes first; cycle edges are broken deterministically.
function orderProcesses(children, links, ranks = new Map()) {
  if (children.every(child => isInternalRole(child.role))) return children;
  const ids = new Set(children.map(child => child.id));
  const pending = new Set(ids);
  for (const child of children) ranks.set(child.id, 0);
  const edges = (links ?? []).filter(link => link?.from && link?.to && ids.has(link.from.node) && ids.has(link.to.node) && link.from.node !== link.to.node);
  while (pending.size) {
    let ready = children.filter(child => pending.has(child.id) && !edges.some(edge => edge.to.node === child.id && pending.has(edge.from.node)));
    if (!ready.length) {
      ready = children.filter(child => pending.has(child.id)).sort((a, b) => {
        const score = child => (links.some(link => link.from.node === '$self' && link.to.node === child.id) ? -1000 : 0) +
          edges.filter(edge => edge.to.node === child.id && pending.has(edge.from.node)).length;
        return score(a) - score(b);
      }).slice(0, 1);
    }
    for (const child of ready) {
      pending.delete(child.id);
      for (const edge of edges.filter(edge => edge.from.node === child.id && pending.has(edge.to.node))) {
        ranks.set(edge.to.node, Math.max(ranks.get(edge.to.node), ranks.get(child.id) + 1));
      }
    }
  }
  return [...children].sort((a, b) => ranks.get(a.id) - ranks.get(b.id));
}

export function simplifyOrthogonal(points, tol = 0.01) {
  const clean = [];
  for (const p of points) {
    const prev = clean.at(-1);
    if (!prev || Math.hypot(p.x - prev.x, p.y - prev.y) > tol) clean.push({ x: p.x, y: p.y });
  }
  const pts = [];
  for (const p of clean) {
    while (pts.length >= 2) {
      const a = pts.at(-2), b = pts.at(-1);
      const collinear = (Math.abs(a.x - b.x) <= tol && Math.abs(b.x - p.x) <= tol) ||
        (Math.abs(a.y - b.y) <= tol && Math.abs(b.y - p.y) <= tol);
      if (collinear) pts.pop();
      else break;
    }
    pts.push(p);
  }
  return pts;
}

const BEND_PENALTY = 90;
const CROSS_PENALTY = 140;
const OVERLAP_PENALTY = 480;
const DEFAULT_MAX_EXPANSIONS = 4000;

export function applyEdgeEdits(rawPoints, fromStub, toStub, edits) {
  if (!edits?.length || rawPoints.length < 2) return rawPoints;
  let pts = simplifyOrthogonal(rawPoints, 0.01);
  if (pts.length < 2) return rawPoints;
  for (const edit of edits) {
    const { seg, axis, delta } = edit;
    if (!Number.isFinite(delta) || Math.abs(delta) < 0.5) continue;
    if (!Number.isInteger(seg) || seg < 0 || seg >= pts.length - 1 || !['x', 'y'].includes(axis)) continue;
    const a = pts[seg], b = pts[seg + 1];
    const isHoriz = Math.abs(a.y - b.y) <= 0.01;
    const isVert = Math.abs(a.x - b.x) <= 0.01;
    if (axis === 'y' && !isHoriz) continue;
    if (axis === 'x' && !isVert) continue;
    if (seg > 0 && seg < pts.length - 2) {
      pts = pts.map(p => ({ ...p }));
      if (axis === 'y') { pts[seg].y += delta; pts[seg + 1].y += delta; }
      else { pts[seg].x += delta; pts[seg + 1].x += delta; }
    } else if (pts.length === 2) {
      if (axis === 'y') {
        const y = a.y + delta;
        pts = [a, { x: fromStub.x, y: a.y }, { x: fromStub.x, y }, { x: toStub.x, y }, { x: toStub.x, y: b.y }, b];
      } else {
        const x = a.x + delta;
        pts = [a, { x: a.x, y: fromStub.y }, { x, y: fromStub.y }, { x, y: toStub.y }, { x: b.x, y: toStub.y }, b];
      }
    } else if (seg === 0) {
      const rest = pts.slice(2).map(p => ({ ...p }));
      if (axis === 'y') {
        const y = a.y + delta;
        pts = [a, { x: fromStub.x, y: a.y }, { x: fromStub.x, y }, { x: b.x, y }, ...rest];
      } else {
        const x = a.x + delta;
        pts = [a, { x: a.x, y: fromStub.y }, { x, y: fromStub.y }, { x, y: b.y }, ...rest];
      }
    } else {
      const head = pts.slice(0, seg).map(p => ({ ...p }));
      if (axis === 'y') {
        const y = b.y + delta;
        pts = [...head, { x: a.x, y }, { x: toStub.x, y }, { x: toStub.x, y: b.y }, b];
      } else {
        const x = b.x + delta;
        pts = [...head, { x, y: a.y }, { x, y: toStub.y }, { x: b.x, y: toStub.y }, b];
      }
    }
    pts = simplifyOrthogonal(pts, 0.01);
  }
  return pts;
}

// Build a corner-safe rounded polyline: every bend retreats strictly along its real incoming/outgoing segments.
export function roundedPolyline(points, maxRadius = 10) {
  const pts = simplifyOrthogonal(points, 0.5);
  if (pts.length < 2) return '';
  if (pts.length === 2) return `M ${pts[0].x} ${pts[0].y} L ${pts[1].x} ${pts[1].y}`;
  let d = `M ${pts[0].x} ${pts[0].y}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const prev = pts[i - 1], curr = pts[i], next = pts[i + 1];
    const v1x = prev.x - curr.x, v1y = prev.y - curr.y, l1 = Math.hypot(v1x, v1y);
    const v2x = next.x - curr.x, v2y = next.y - curr.y, l2 = Math.hypot(v2x, v2y);
    const r = Math.min(maxRadius, l1 / 2, l2 / 2);
    const p1x = curr.x + (v1x / l1) * r, p1y = curr.y + (v1y / l1) * r;
    const p2x = curr.x + (v2x / l2) * r, p2y = curr.y + (v2y / l2) * r;
    d += ` L ${p1x} ${p1y} Q ${curr.x} ${curr.y} ${p2x} ${p2y}`;
  }
  const last = pts.at(-1);
  return d + ` L ${last.x} ${last.y}`;
}

// Place labels in stable top-to-bottom order without covering another visible label.
export function separateLabels(labels, obstacles = []) {
  const sorted = [...labels].sort((a, b) => a.y - b.y || a.x - b.x);
  const placed = [];
  for (const label of sorted) {
    let y = label.y;
    while (placed.some(other => Math.abs(label.x - other.x) < (label.width + other.width) / 2 + 8 && Math.abs(y - other.y) < 24) ||
      obstacles.some(rect => label.x + label.width / 2 + 4 > rect.x && label.x - label.width / 2 - 4 < rect.x + rect.width && y + 2 > rect.y && y - 22 < rect.y + rect.height)) {
      y += 24;
    }
    placed.push({ ...label, y });
  }
  return placed;
}

// Binary min-heap for O(log N) A* open-set operations.
class MinHeap {
  constructor() { this.items = []; }
  get size() { return this.items.length; }
  push(node) {
    const a = this.items;
    a.push(node);
    let i = a.length - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (a[parent].estimate <= a[i].estimate) break;
      const tmp = a[parent]; a[parent] = a[i]; a[i] = tmp;
      i = parent;
    }
  }
  pop() {
    const a = this.items;
    if (!a.length) return undefined;
    const top = a[0];
    const last = a.pop();
    if (a.length) {
      a[0] = last;
      let i = 0;
      const n = a.length;
      while (true) {
        const l = (i << 1) + 1;
        const r = l + 1;
        let smallest = i;
        if (l < n && a[l].estimate < a[smallest].estimate) smallest = l;
        if (r < n && a[r].estimate < a[smallest].estimate) smallest = r;
        if (smallest === i) break;
        const tmp = a[i]; a[i] = a[smallest]; a[smallest] = tmp;
        i = smallest;
      }
    }
    return top;
  }
}

function lowerBound(arr, target) {
  let lo = 0, hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (arr[mid] <= target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function insertSortedUnique(arr, value) {
  let lo = 0, hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (arr[mid] < value) lo = mid + 1;
    else hi = mid;
  }
  if (arr[lo] !== value) arr.splice(lo, 0, value);
}

// Spatial bucket index for routed orthogonal segments: O(1) overlap + binary-searched crossing checks.
class UsedSegmentIndex {
  constructor() {
    this.hByY = new Map();
    this.vByX = new Map();
    this.hYs = [];
    this.vXs = [];
  }
  addSegment(a, b) {
    if (a.y === b.y) {
      const y = a.y, min = Math.min(a.x, b.x), max = Math.max(a.x, b.x);
      if (min === max) return;
      let bucket = this.hByY.get(y);
      if (!bucket) { bucket = []; this.hByY.set(y, bucket); insertSortedUnique(this.hYs, y); }
      bucket.push([min, max]);
    } else if (a.x === b.x) {
      const x = a.x, min = Math.min(a.y, b.y), max = Math.max(a.y, b.y);
      if (min === max) return;
      let bucket = this.vByX.get(x);
      if (!bucket) { bucket = []; this.vByX.set(x, bucket); insertSortedUnique(this.vXs, x); }
      bucket.push([min, max]);
    }
  }
  penalty(a, b) {
    let sum = 0;
    if (a.y === b.y) {
      const y = a.y, minX = Math.min(a.x, b.x), maxX = Math.max(a.x, b.x);
      const sameBucket = this.hByY.get(y);
      if (sameBucket) {
        for (let k = 0; k < sameBucket.length; k++) {
          const [cMin, cMax] = sameBucket[k];
          if (Math.min(maxX, cMax) > Math.max(minX, cMin)) sum += OVERLAP_PENALTY;
        }
      }
      const vXs = this.vXs;
      for (let idx = lowerBound(vXs, minX); idx < vXs.length && vXs[idx] < maxX; idx++) {
        const vBucket = this.vByX.get(vXs[idx]);
        for (let k = 0; k < vBucket.length; k++) {
          if (y > vBucket[k][0] && y < vBucket[k][1]) sum += CROSS_PENALTY;
        }
      }
    } else {
      const x = a.x, minY = Math.min(a.y, b.y), maxY = Math.max(a.y, b.y);
      const sameBucket = this.vByX.get(x);
      if (sameBucket) {
        for (let k = 0; k < sameBucket.length; k++) {
          const [cMin, cMax] = sameBucket[k];
          if (Math.min(maxY, cMax) > Math.max(minY, cMin)) sum += OVERLAP_PENALTY;
        }
      }
      const hYs = this.hYs;
      for (let idx = lowerBound(hYs, minY); idx < hYs.length && hYs[idx] < maxY; idx++) {
        const hBucket = this.hByY.get(hYs[idx]);
        for (let k = 0; k < hBucket.length; k++) {
          if (x > hBucket[k][0] && x < hBucket[k][1]) sum += CROSS_PENALTY;
        }
      }
    }
    return sum;
  }
}

function fastOrthogonalPreview(fromStub, toStub) {
  if (fromStub.x === toStub.x || fromStub.y === toStub.y) return [fromStub, toStub];
  const midX = (fromStub.x + toStub.x) / 2;
  return [fromStub, { x: midX, y: fromStub.y }, { x: midX, y: toStub.y }, toStub];
}

// Visibility-grid A* with binary min-heap, spatial bucketed penalties, and step cutoff fallback.
function routeOrthogonal(start, end, boxes, usedIndex, maxExpansions = DEFAULT_MAX_EXPANSIONS) {
  const xs = new Set([start.x, end.x]), ys = new Set([start.y, end.y]);
  for (const b of boxes) {
    xs.add(b.x - 18); xs.add(b.x + b.width + 18);
    ys.add(b.y - 18); ys.add(b.y + b.height + 18);
  }
  const X = [...xs].sort((a, b) => a - b), Y = [...ys].sort((a, b) => a - b);
  const xLen = X.length, yLen = Y.length;
  const blocked = (a, b) => {
    const minX = Math.min(a.x, b.x), maxX = Math.max(a.x, b.x);
    const minY = Math.min(a.y, b.y), maxY = Math.max(a.y, b.y);
    const vert = a.x === b.x;
    for (let k = 0; k < boxes.length; k++) {
      const r = boxes[k];
      const left = r.x - 12, right = r.x + r.width + 12, top = r.y - 12, bottom = r.y + r.height + 12;
      if (vert) {
        if (a.x > left && a.x < right && maxY > top && minY < bottom) return true;
      } else {
        if (a.y > top && a.y < bottom && maxX > left && minX < right) return true;
      }
    }
    return false;
  };
  const si = X.indexOf(start.x), sj = Y.indexOf(start.y), ei = X.indexOf(end.x), ej = Y.indexOf(end.y);
  const stateKey = (i, j, dir) => ((i * yLen + j) * 3) + dir;
  const open = new MinHeap();
  open.push({ i: si, j: sj, dir: 0, cost: 0, estimate: Math.abs(start.x - end.x) + Math.abs(start.y - end.y), prev: null });
  const best = new Map([[stateKey(si, sj, 0), 0]]);
  let expansions = 0;

  while (open.size) {
    const current = open.pop();
    const curKey = stateKey(current.i, current.j, current.dir);
    if (current.cost !== best.get(curKey)) continue;
    if (current.i === ei && current.j === ej) {
      const points = [];
      for (let n = current; n; n = n.prev) points.push({ x: X[n.i], y: Y[n.j] });
      return points.reverse();
    }
    if (++expansions > maxExpansions) {
      return fastOrthogonalPreview(start, end);
    }
    const a = { x: X[current.i], y: Y[current.j] };
    for (const [di, dj, dir] of [[1, 0, 1], [-1, 0, 1], [0, 1, 2], [0, -1, 2]]) {
      const i = current.i + di, j = current.j + dj;
      if (i < 0 || j < 0 || i >= xLen || j >= yLen) continue;
      const b = { x: X[i], y: Y[j] };
      if (blocked(a, b)) continue;
      const cost = current.cost + Math.abs(a.x - b.x) + Math.abs(a.y - b.y) +
        (current.dir && current.dir !== dir ? BEND_PENALTY : 0) + usedIndex.penalty(a, b);
      const k = stateKey(i, j, dir);
      if (cost >= (best.get(k) ?? Infinity)) continue;
      best.set(k, cost);
      open.push({ i, j, dir, cost, estimate: cost + Math.abs(b.x - end.x) + Math.abs(b.y - end.y), prev: current });
    }
  }
  return fastOrthogonalPreview(start, end);
}

// Deterministic geometry shared by the browser and the Node integration tests.
export function layoutLevel(model, nodeId, options = {}) {
  const node = model?.nodes?.[nodeId];
  if (!node) throw new Error('Unknown node: ' + nodeId);
  const nodeInputs = node.inputs ?? [];
  const nodeOutputs = node.outputs ?? [];
  const nodeLinks = node.links ?? [];
  const children = [...new Set(node.children ?? [])].map(id => model.nodes[id]).filter(Boolean);
  const ranks = new Map();
  const groups = [
    orderProcesses(children.filter(n => n.role !== 'store' && n.role !== 'foundation'), nodeLinks, ranks),
    children.filter(n => n.role === 'store'),
    children.filter(n => n.role === 'foundation'),
  ];
  const bundled = options.bundled ?? (node.role === 'system' || nodeLinks.length > 14);
  const fastPreview = Boolean(options.fastPreview);
  const maxExpansions = options.maxExpansions ?? DEFAULT_MAX_EXPANSIONS;
  const offsets = options.offsets || {};
  const edgeOffsets = options.edgeOffsets || {};
  const expandedPairs = options.expandedPairs || new Set();
  const cardWidth = 350, gapX = 180, gapY = 135;
  const [main, stores, foundations] = groups;
  const layered = (node.role === 'system' || node.layout === 'layered') && main.length >= 2 &&
    (stores.length > 0 || foundations.length > 0);
  const tiers = new Map();
  for (const child of main) {
    const tier = Number.isInteger(child.tier) && child.tier >= 0 ? child.tier : ranks.get(child.id) ?? 0;
    if (!tiers.has(tier)) tiers.set(tier, []);
    tiers.get(tier).push(child);
  }
  const rows = [];
  for (const [, tier] of [...tiers].sort(([a], [b]) => a - b)) {
    const rowCount = Math.ceil(tier.length / 3);
    for (let i = 0; i < rowCount; i++) {
      rows.push(tier.slice(Math.round(i * tier.length / rowCount), Math.round((i + 1) * tier.length / rowCount)));
    }
  }
  const maxRowCols = Math.max(1, ...rows.map(row => row.length));
  // Non-layered mode wraps wide groups into 3-4 balanced columns instead of an infinite horizontal strip.
  const rawCols = Math.max(1, main.length, stores.length, foundations.length);
  const columns = rawCols <= 4 ? rawCols : rawCols <= 6 ? 3 : 4;
  const stageX = layered ? 330 : 350;
  const stageWidth = layered ? Math.max(870, maxRowCols * 390 + (maxRowCols - 1) * 70)
    : columns * cardWidth + (columns - 1) * gapX;
  const blocks = [], zones = [];
  let y = 100;

  function addRow(rowNodes, x, rowY) {
    if (!rowNodes.length) return 0;
    const heights = rowNodes.map(n => bundled ? 184 : Math.max(196, 122 + Math.max(1, n.inputs.length, n.outputs.length) * 22 + 42));
    rowNodes.forEach((child, col) => {
      const delta = offsets[child.id] || { dx: 0, dy: 0 };
      const left = x + col * (cardWidth + gapX) + delta.dx, top = rowY + delta.dy, height = heights[col];
      const pins = (ports, px) => Object.fromEntries(ports.map((p, i) => [p.id, { x: px, y: top + (bundled ? 100 + i * 35 / Math.max(1, ports.length - 1) : 118 + i * 22) }]));
      blocks.push({
        node: child, x: left, y: top, width: cardWidth, height,
        inPins: pins(child.inputs, left), outPins: pins(child.outputs, left + cardWidth),
      });
    });
    return Math.max(...heights);
  }

  function addGroup(group, label, role, groupColumns) {
    if (!group.length) return;
    const start = y;
    const cols = Math.min(groupColumns, group.length);
    for (let row = 0; row < Math.ceil(group.length / cols); row++) {
      const rowNodes = group.slice(row * cols, (row + 1) * cols);
      const rowWidth = rowNodes.length * cardWidth + (rowNodes.length - 1) * gapX;
      y += addRow(rowNodes, stageX + (stageWidth - rowWidth) / 2, y) + gapY;
    }
    zones.push({ x: stageX - 22, y: start - 40, width: stageWidth + 44, height: y - start - gapY + 65, label, role });
    y += 20;
  }

  if (layered) {
    function place(child, left, top, width, compactHeight) {
      const delta = offsets[child.id] || { dx: 0, dy: 0 };
      const height = bundled ? compactHeight : Math.max(196, 122 + Math.max(1, child.inputs.length, child.outputs.length) * 22 + 42);
      left += delta.dx; top += delta.dy;
      const pins = (ports, x) => Object.fromEntries(ports.map((port, i) => [port.id, { x, y: top + (bundled ? height * (0.3 + 0.4 * (i + 1) / (ports.length + 1)) : 118 + i * 22) }]));
      blocks.push({ node: child, x: left, y: top, width, height, inPins: pins(child.inputs, left), outPins: pins(child.outputs, left + width) });
      return height;
    }
    y = 70;
    for (const row of rows) {
      const left = stageX + (stageWidth - row.length * 390 - (row.length - 1) * 70) / 2;
      y += Math.max(...row.map((child, i) => place(child, left + i * 460, y, 390, 140))) + 100;
    }
    for (const child of stores) y += place(child, stageX, y, stageWidth, 124) + 84;
    for (const child of foundations) y += place(child, stageX, y, stageWidth, 114) + 84;
  } else {
    addGroup(main, '处理与工作流', 'main', columns);
    addGroup(stores, '状态与数据媒介', 'store', columns);
    addGroup(foundations, '横切底座与工程工具', 'foundation', columns);
  }

  const byCenter = new Map(blocks.map(block => [block.node.id, block.y + block.height / 2]));
  const orderRail = (ports, side) => ports.map((port, index) => {
    const values = nodeLinks.filter(link => link?.[side]?.node === '$self' && link[side].port === port.id)
      .map(link => byCenter.get(link[side === 'from' ? 'to' : 'from']?.node)).filter(Number.isFinite);
    return { port, index, average: values.length ? values.reduce((a, b) => a + b, 0) / values.length : Infinity };
  }).sort((a, b) => a.average - b.average || a.index - b.index).map(item => item.port);

  const railHeight = Math.max(nodeInputs.length, nodeOutputs.length) * 62;
  const height = Math.max(400, y + 30, railHeight + 120);
  const rightX = stageX + stageWidth + (layered ? 64 : 100);
  const width = rightX + 270;
  const rail = (ports, x, input) => ports.map((port, i) => {
    const delta = offsets[(input ? 'in:' : 'out:') + port.id] || { dx: 0, dy: 0 };
    const top = (height - ports.length * 62) / 2 + i * 62 + delta.dy;
    const left = x + delta.dx;
    return { x: left, y: top, width: 230, height: 48, port, pin: { x: left + (input ? 230 : 0), y: top + 24 } };
  });

  function tierRail(ports, input) {
    const side = input ? 'from' : 'to';
    const grouped = new Map();
    for (const port of ports) {
      const edge = nodeLinks.find(link => link?.[side]?.node === '$self' && link[side].port === port.id);
      const target = blocks.find(block => block.node.id === edge?.[input ? 'to' : 'from']?.node);
      const key = target?.node.id || '';
      if (!grouped.has(key)) grouped.set(key, { target, ports: [] });
      grouped.get(key).ports.push(port);
    }
    const result = [];
    let bottom = 0;
    for (const group of [...grouped.values()].sort((a, b) => (a.target?.y || 0) - (b.target?.y || 0))) {
      const center = group.target ? group.target.y + group.target.height / 2 : height / 2;
      const start = Math.max(bottom, center - (group.ports.length * 50 - 8) / 2);
      group.ports.forEach((port, i) => {
        const delta = offsets[(input ? 'in:' : 'out:') + port.id] || { dx: 0, dy: 0 };
        const left = (input ? 36 : rightX) + delta.dx, top = start + i * 50 + delta.dy;
        result.push({ x: left, y: top, width: 236, height: 42, port, pin: { x: left + (input ? 236 : 0), y: top + 21 } });
      });
      bottom = start + group.ports.length * 50;
    }
    return result;
  }

  const inputRail = layered ? tierRail(nodeInputs, true) : rail(orderRail(nodeInputs, 'from'), 40, true);
  const outputRail = layered ? tierRail(nodeOutputs, false) : rail(orderRail(nodeOutputs, 'to'), rightX, false);
  const byId = Object.fromEntries(blocks.map(b => [b.node.id, b]));
  const inputRailByPort = new Map(inputRail.map(item => [item.port.id, item]));
  const outputRailByPort = new Map(outputRail.map(item => [item.port.id, item]));

  const validLinks = nodeLinks.filter(link => {
    if (!link?.from || !link?.to) return false;
    const fromOk = link.from.node === '$self' ? inputRailByPort.has(link.from.port) : Boolean(byId[link.from.node]);
    const toOk = link.to.node === '$self' ? outputRailByPort.has(link.to.port) : Boolean(byId[link.to.node]);
    return fromOk && toOk;
  });

  const grouped = new Map();
  for (const link of validLinks) {
    const pair = `${link.from.node}=>${link.to.node}`;
    const boundary = `${link.from.node === '$self' ? ':' + link.from.port : ''}${link.to.node === '$self' ? ':' + link.to.port : ''}`;
    const key = `${pair}${boundary}::${link.kind === 'debt' ? 'debt' : 'normal'}`;
    const groupKey = bundled && !expandedPairs.has(pair) ? key : `single:${link.id}`;
    if (!grouped.has(groupKey)) grouped.set(groupKey, []);
    grouped.get(groupKey).push(link);
  }

  const channels = [...grouped.entries()].map(([key, members]) => {
    const first = members[0];
    if (members.length === 1) return { ...first, bundled: false, members, count: 1 };
    const kind = members.some(link => link.kind === 'debt') ? 'debt' : members.some(link => link.kind === 'primary') ? 'primary' : first.kind;
    const epistemicKind = ['CONFLICT', 'DEBT', 'FACT', 'INFERENCE'].find(k => members.some(link => link.epistemic?.kind === k)) || 'INFERENCE';
    const media = new Map();
    for (const link of members) media.set(link.medium, (media.get(link.medium) || 0) + 1);
    const medium = [...media].sort((a, b) => b[1] - a[1])[0][0];
    const evidenceEdges = [...new Map(members.flatMap(link => link.epistemic?.evidenceEdges || []).map(edge => [JSON.stringify([edge.kind, edge.id]), edge])).values()];
    return {
      ...first,
      id: 'bundle:' + key,
      bundled: true,
      members,
      count: members.length,
      kind,
      medium,
      label: `${[...(first.label ?? first.id)].slice(0, 12).join('')} 等 ×${members.length}`,
      epistemic: {
        kind: epistemicKind,
        reason: `聚合 ${members.length} 条交互：包含 ${members.filter(link => link.epistemic?.kind === 'FACT').length} 条实证、${members.filter(link => link.epistemic?.kind === 'INFERENCE').length} 条推导、${members.filter(link => link.epistemic?.kind === 'DEBT').length} 条治理债和 ${members.filter(link => link.epistemic?.kind === 'CONFLICT').length} 条冲突。`,
        evidenceEdges,
      },
    };
  });

  const routed = channels.map(link => {
    const endpoint = (ref, from) => {
      if (ref.node === '$self') return (from ? inputRailByPort : outputRailByPort).get(ref.port)?.pin;
      const block = byId[ref.node];
      return (from ? block.outPins : block.inPins)[ref.port] ?? { x: block.x + (from ? block.width : 0), y: block.y + block.height / 2 };
    };
    let fromPin = endpoint(link.from, true), toPin = endpoint(link.to, false);
    const source = byId[link.from.node], target = byId[link.to.node];
    if (bundled && source && target) {
      const sx = source.x + source.width / 2, sy = source.y + source.height / 2;
      const tx = target.x + target.width / 2, ty = target.y + target.height / 2;
      if (Math.abs(ty - sy) > 80 && (layered ? Math.max(source.x, target.x) + 30 < Math.min(source.x + source.width, target.x + target.width) - 30 : Math.abs(tx - sx) < cardWidth / 2)) {
        const down = ty > sy, lane = down ? -22 : 22;
        const sharedX = layered ? Math.max(Math.max(source.x, target.x) + 30, Math.min(Math.min(source.x + source.width, target.x + target.width) - 30, (sx + tx) / 2)) : null;
        fromPin = { x: (sharedX ?? sx) + lane, y: source.y + (down ? source.height : 0) };
        toPin = { x: (sharedX ?? tx) + lane, y: target.y + (down ? 0 : target.height) };
      } else if (Math.abs(ty - sy) < 80 && Math.abs(tx - sx) < cardWidth + gapX + 40) {
        const right = tx > sx, lane = right ? -18 : 18;
        fromPin = { x: source.x + (right ? source.width : 0), y: sy + lane };
        toPin = { x: target.x + (right ? 0 : target.width), y: ty + lane };
      }
    }
    return { link, fromPin, toPin, source, target };
  });

  const sideGroups = new Map();
  function sideFor(item, from) {
    const block = from ? item.source : item.target;
    if (!block) return null;
    const p = from ? item.fromPin : item.toPin;
    if (Math.abs(p.x - block.x) < 0.01) return 'west';
    if (Math.abs(p.x - block.x - block.width) < 0.01) return 'east';
    if (Math.abs(p.y - block.y) < 0.01) return 'north';
    return 'south';
  }
  if (bundled) {
    for (const item of routed) {
      for (const from of [true, false]) {
        const block = from ? item.source : item.target, side = sideFor(item, from);
        if (!block) continue;
        const key = block.node.id + ':' + side;
        if (!sideGroups.has(key)) sideGroups.set(key, []);
        sideGroups.get(key).push({ item, from, block, side });
      }
    }
  }
  for (const entries of sideGroups.values()) {
    const vertical = ['east', 'west'].includes(entries[0].side);
    entries.sort((a, b) => {
      const pa = a.from ? a.item.toPin : a.item.fromPin, pb = b.from ? b.item.toPin : b.item.fromPin;
      return vertical ? pa.y - pb.y : pa.x - pb.x;
    });
    entries.forEach(({ item, from, block, side }, i) => {
      const length = vertical ? block.height : block.width;
      const pad = Math.min(20, length * 0.14);
      const span = Math.max(0, length - pad * 2);
      const coordinate = (vertical ? block.y : block.x) + pad + span * (i + 1) / (entries.length + 1);
      const pin = vertical
        ? { x: side === 'west' ? block.x : block.x + block.width, y: coordinate }
        : { x: coordinate, y: side === 'north' ? block.y : block.y + block.height };
      if (from) item.fromPin = pin; else item.toPin = pin;
    });
  }

  const usedIndex = new UsedSegmentIndex();
  const rectangles = [...blocks, ...inputRail, ...outputRail];
  const links = routed.map(item => {
    const { link, fromPin, toPin } = item;
    const fromRect = item.source || inputRailByPort.get(link.from.port);
    const toRect = item.target || outputRailByPort.get(link.to.port);
    function stub(pin, rect) {
      if (Math.abs(pin.x - rect.x) < 0.01) return { x: pin.x - 16, y: pin.y };
      if (Math.abs(pin.x - rect.x - rect.width) < 0.01) return { x: pin.x + 16, y: pin.y };
      if (Math.abs(pin.y - rect.y) < 0.01) return { x: pin.x, y: pin.y - 16 };
      return { x: pin.x, y: pin.y + 16 };
    }
    const fromStub = stub(fromPin, fromRect), toStub = stub(toPin, toRect);
    const middle = fastPreview
      ? fastOrthogonalPreview(fromStub, toStub)
      : routeOrthogonal(fromStub, toStub, rectangles, usedIndex, maxExpansions);
    const rawPoints = simplifyOrthogonal([fromPin, ...(middle || [fromStub, toStub]), toPin], 0.01);
    const points = applyEdgeEdits(rawPoints, fromStub, toStub, edgeOffsets[link.id]);
    if (!fastPreview) {
      for (let i = 1; i < points.length; i++) usedIndex.addSegment(points[i - 1], points[i]);
    }
    const segment = points.slice(1).map((point, i) => ({
      a: points[i],
      b: point,
      length: Math.abs(point.x - points[i].x) + Math.abs(point.y - points[i].y),
    })).sort((a, b) => b.length - a.length)[0] ?? { a: fromPin, b: toPin };
    const labelX = (segment.a.x + segment.b.x) / 2, labelY = (segment.a.y + segment.b.y) / 2;
    const path = roundedPolyline(points, 8);
    return { ...link, fromPin, toPin, path, points, labelX, labelY };
  });

  const bottom = Math.max(height, ...rectangles.map(rect => rect.y + rect.height + 24));
  const right = Math.max(width, ...rectangles.map(rect => rect.x + rect.width + 24));
  return { node, width: right, height: bottom, inputRail, outputRail, blocks, links, zones, bundled, layered };
}

const unique = values => [...new Set(values)];

export function tracePortPath(modelOrNode, containerOrPort, portOrDirection, directionOrHops, maxHops = 6) {
  const model = modelOrNode.nodes ? modelOrNode : null;
  const node = model ? model.nodes[containerOrPort] : modelOrNode;
  const portId = model ? portOrDirection : containerOrPort;
  const direction = (model ? directionOrHops : portOrDirection) ?? 'forward';
  const limit = (model ? maxHops : directionOrHops) ?? 6;
  if (direction !== 'forward' && direction !== 'backward') throw new RangeError('未知的端口追踪方向');
  if (!Number.isSafeInteger(limit) || limit < 0) throw new RangeError('端口追踪跳数必须为非负整数');
  const forward = direction === 'forward';
  const startSide = forward ? 'from' : 'to';
  const endSide = forward ? 'to' : 'from';
  const startPorts = forward ? 'inputs' : 'outputs';
  const endPorts = forward ? 'outputs' : 'inputs';
  const memo = new Map();

  function exits(child, entry) {
    if (!child?.[startPorts].some(port => port.id === entry)) return [];
    const declared = (child.portMappings ?? []).filter(mapping => mapping[forward ? 'input' : 'output'] === entry)
      .map(mapping => mapping[forward ? 'output' : 'input']);
    if (declared.length) return declared.filter(id => child[endPorts].some(port => port.id === id));
    if (isInternalRole(child.role) && child.inputs.length === 1 && child.outputs.length === 1) {
      return [child[endPorts][0].id];
    }
    if (!child.links.length) return [];
    const key = JSON.stringify([child.id, entry]);
    if (memo.has(key)) return memo.get(key);
    memo.set(key, []);
    const { hops } = traverse(child, entry, child.links.length);
    const reachable = unique(hops.flatMap(hop => hop.terminalPorts));
    memo.set(key, reachable);
    return reachable;
  }

  function traverse(container, entry, depth) {
    const hops = [], stopped = new Map();
    if (!container?.[startPorts].some(port => port.id === entry)) return { hops, stoppedNodes: [] };
    const byOrigin = new Map();
    const key = ({ node: n, port }) => JSON.stringify([n, port]);
    for (const link of container.links) {
      const origin = key(link[startSide]);
      const links = byOrigin.get(origin) ?? [];
      links.push(link);
      byOrigin.set(origin, links);
    }
    const seenArrivals = new Set(), seenLinks = new Set(), seenNodes = new Set();
    let frontier = byOrigin.get(key({ node: '$self', port: entry })) ?? [];
    for (let hop = 1; hop <= depth && frontier.length; hop++) {
      const nodeIds = [], linkIds = [], terminalPorts = new Set(), next = [];
      for (const link of frontier) {
        if (seenLinks.has(link.id)) continue;
        seenLinks.add(link.id);
        const end = link[endSide];
        if (hop === 1 && end.node === '$self') continue;
        linkIds.push(link.id);
        if (end.node === '$self') {
          if (container[endPorts].some(port => port.id === end.port)) terminalPorts.add(end.port);
          continue;
        }
        const arrival = key(end);
        if (seenArrivals.has(arrival)) continue;
        seenArrivals.add(arrival);
        if (!seenNodes.has(end.node)) {
          nodeIds.push(end.node);
          seenNodes.add(end.node);
        }
        const ports = exits(model?.nodes[end.node], end.port);
        if (!ports.length) stopped.set(end.node, { nodeId: end.node, reason: '没有声明与该端口相连的内部传递路径' });
        for (const port of ports) next.push(...(byOrigin.get(key({ node: end.node, port })) ?? []));
      }
      if (!linkIds.length) break;
      hops.push({ hop, nodeIds, linkIds, terminalPorts: [...terminalPorts] });
      frontier = next;
    }
    return { hops, stoppedNodes: [...stopped.values()] };
  }

  const { hops, stoppedNodes } = traverse(node, portId, limit);
  return { portId, direction, maxHop: hops.length, hops, stoppedNodes };
}
