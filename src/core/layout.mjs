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
  const re = /(?:\$[A-Za-z_][\w]*\/[^\s，。；、）]+|(?:[\w.-]+\/|\/)[\w./*<>-]+|\b[\w-]+\.(?:sh|json|xml|sql|py|ts|js|mjs|yaml|yml|toml|md)\b|\b[A-Za-z][A-Za-z0-9]*(?:_[A-Za-z0-9]+)+\b)/g;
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

// Order upstream processes first using primary Flow steps, dominant edge directions, and ingress/store bias.
function orderProcesses(children, links, ranks = new Map(), flows = []) {
  const ids = new Set(children.map(child => child.id));
  const peerLinks = (links ?? []).filter(link => link?.from && link?.to && ids.has(link.from.node) && ids.has(link.to.node) && link.from.node !== link.to.node);
  const primaryFlowSteps = flows?.[0]?.steps ?? [];
  if (children.every(child => isInternalRole(child.role)) && !peerLinks.length && !primaryFlowSteps.length) {
    return children;
  }

  const flowRank = new Map();
  primaryFlowSteps.forEach((step, idx) => {
    if (ids.has(step.nodeId) && !flowRank.has(step.nodeId)) flowRank.set(step.nodeId, idx);
  });

  // For mutual pairs (A->B and B->A), retain only the dominant direction for ranking to avoid collapsing everything to rank 0.
  const pairWeight = new Map();
  for (const l of peerLinks) {
    const key = `${l.from.node}=>${l.to.node}`;
    const w = (l.epistemic?.evidenceEdges ?? []).reduce((s, e) => s + (e.count ?? 1), 0) || 1;
    pairWeight.set(key, (pairWeight.get(key) ?? 0) + w);
  }
  const edges = peerLinks.filter(l => {
    const revKey = `${l.to.node}=>${l.from.node}`;
    if (!pairWeight.has(revKey)) return true;
    const fA = flowRank.get(l.from.node), fB = flowRank.get(l.to.node);
    if (fA !== undefined && fB !== undefined && fA !== fB) return fA < fB;
    const fwdW = pairWeight.get(`${l.from.node}=>${l.to.node}`) ?? 1;
    const revW = pairWeight.get(revKey) ?? 1;
    return fwdW > revW || (fwdW === revW && l.from.node < l.to.node);
  });

  const pending = new Set(ids);
  for (const child of children) ranks.set(child.id, 0);
  while (pending.size) {
    let ready = children.filter(child => pending.has(child.id) && !edges.some(edge => edge.to.node === child.id && pending.has(edge.from.node)));
    if (!ready.length) {
      ready = children.filter(child => pending.has(child.id)).sort((a, b) => {
        const score = child =>
          (flowRank.has(child.id) ? -2000 + flowRank.get(child.id) * 10 : 0) +
          (links.some(link => link.from.node === '$self' && link.to.node === child.id) ? -1000 : 0) +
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
  if (flowRank.size >= 2) {
    // Align flow participants monotonically in left-to-right / top-to-bottom sequence.
    return [...children].sort((a, b) => {
      const fa = flowRank.get(a.id), fb = flowRank.get(b.id);
      if (fa !== undefined && fb !== undefined) return fa - fb;
      if (fa !== undefined) return -1;
      if (fb !== undefined) return 1;
      const storeBias = c => (c.metrics?.dbTableCount > 0 || c.role === 'store' ? 1 : 0);
      return (ranks.get(a.id) - ranks.get(b.id)) || (storeBias(a) - storeBias(b));
    });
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
    const pad = b.margin !== undefined ? b.margin + 4 : 18;
    xs.add(b.x - pad); xs.add(b.x + b.width + pad);
    ys.add(b.y - pad); ys.add(b.y + b.height + pad);
  }
  const X = [...xs].sort((a, b) => a - b), Y = [...ys].sort((a, b) => a - b);
  const xLen = X.length, yLen = Y.length;
  const blocked = (a, b) => {
    const minX = Math.min(a.x, b.x), maxX = Math.max(a.x, b.x);
    const minY = Math.min(a.y, b.y), maxY = Math.max(a.y, b.y);
    const vert = a.x === b.x;
    for (let k = 0; k < boxes.length; k++) {
      const r = boxes[k];
      const m = r.margin ?? 12;
      const left = r.x - m, right = r.x + r.width + m, top = r.y - m, bottom = r.y + r.height + m;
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
    orderProcesses(children.filter(n => n.role !== 'store' && n.role !== 'foundation'), nodeLinks, ranks, node.flows ?? []),
    children.filter(n => n.role === 'store'),
    children.filter(n => n.role === 'foundation'),
  ];
  const bundled = options.bundled ?? (node.role === 'system' || nodeLinks.length > 14);
  const backbone = Boolean(options.backbone);
  const revealNodeId = options.revealNodeId ?? null;
  const revealPortId = options.revealPortId ?? null;
  const compactCards = options.compactCards ?? bundled;
  const fastPreview = Boolean(options.fastPreview);
  const maxExpansions = options.maxExpansions ?? DEFAULT_MAX_EXPANSIONS;
  const offsets = options.offsets || {};
  const edgeOffsets = options.edgeOffsets || {};
  const expandedPairs = options.expandedPairs || new Set();
  const cardWidth = 320, gapX = 140, gapY = 115;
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
  // Fixed target aspect (~1.6): 5-7 children use 3 balanced columns (e.g. 3+3+1) instead of an ultra-wide 4+3 strip.
  const rawCols = Math.max(1, main.length, stores.length, foundations.length);
  const columns = rawCols <= 4 ? rawCols : rawCols <= 7 ? 3 : 4;
  const activeGroupCount = [main, stores, foundations].filter(g => g.length > 0).length;
  const showZones = !layered && activeGroupCount > 1;
  const stageX = layered ? 330 : 340;
  const stageWidth = layered ? Math.max(870, maxRowCols * 390 + (maxRowCols - 1) * 70)
    : columns * cardWidth + (columns - 1) * gapX;
  const blocks = [], zones = [];
  let y = showZones ? 110 : 80;

  function addRow(rowNodes, x, rowY) {
    if (!rowNodes.length) return 0;
    const heights = rowNodes.map(n => compactCards ? 176 : Math.max(196, 122 + Math.max(1, n.inputs.length, n.outputs.length) * 22 + 42));
    rowNodes.forEach((child, col) => {
      const delta = offsets[child.id] || { dx: 0, dy: 0 };
      const left = x + col * (cardWidth + gapX) + delta.dx, top = rowY + delta.dy, height = heights[col];
      const pins = (ports, px) => Object.fromEntries(ports.map((p, i) => [p.id, { x: px, y: top + (compactCards ? 96 + i * 35 / Math.max(1, ports.length - 1) : 118 + i * 22) }]));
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
    if (showZones) {
      zones.push({ x: stageX - 22, y: start - 54, width: stageWidth + 44, height: y - start - gapY + 78, label, role });
      y += 28;
    }
  }

  if (layered) {
    function place(child, left, top, width, compactHeight) {
      const delta = offsets[child.id] || { dx: 0, dy: 0 };
      const height = compactCards ? compactHeight : Math.max(196, 122 + Math.max(1, child.inputs.length, child.outputs.length) * 22 + 42);
      left += delta.dx; top += delta.dy;
      const pins = (ports, x) => Object.fromEntries(ports.map((port, i) => [port.id, { x, y: top + (compactCards ? height * (0.3 + 0.4 * (i + 1) / (ports.length + 1)) : 118 + i * 22) }]));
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
  const portGroupKey = (port, side) => {
    const edge = nodeLinks.find(link => link?.[side]?.node === '$self' && link[side].port === port.id);
    return edge?.[side === 'from' ? 'to' : 'from']?.node ?? '';
  };
  const orderRail = (ports, side) => ports.map((port, index) => {
    const values = nodeLinks.filter(link => link?.[side]?.node === '$self' && link[side].port === port.id)
      .map(link => byCenter.get(link[side === 'from' ? 'to' : 'from']?.node)).filter(Number.isFinite);
    return { port, index, group: portGroupKey(port, side), average: values.length ? values.reduce((a, b) => a + b, 0) / values.length : Infinity };
  }).sort((a, b) => a.average - b.average || a.group.localeCompare(b.group) || a.index - b.index).map(item => item.port);

  const railHeight = Math.max(nodeInputs.length, nodeOutputs.length) * 62;
  const height = Math.max(400, y + 30, railHeight + 140);
  const rightX = stageX + stageWidth + (layered ? 64 : 96);
  const width = rightX + 266;
  const rail = (ports, x, input) => {
    const side = input ? 'from' : 'to';
    const groupedBreaks = ports.length > 6;
    const step = ports.length > 10 ? 54 : 60;
    const itemHeight = ports.length > 10 ? 44 : 48;
    let extra = 0;
    const offsetsY = ports.map((port, i) => {
      if (groupedBreaks && i > 0 && portGroupKey(port, side) !== portGroupKey(ports[i - 1], side)) extra += 10;
      return i * step + extra;
    });
    const totalSpan = ports.length ? offsetsY.at(-1) + itemHeight : 0;
    const baseTop = Math.max(36, (height - totalSpan) / 2);
    return ports.map((port, i) => {
      const delta = offsets[(input ? 'in:' : 'out:') + port.id] || { dx: 0, dy: 0 };
      const top = baseTop + offsetsY[i] + delta.dy;
      const left = x + delta.dx;
      return { x: left, y: top, width: 230, height: itemHeight, port, pin: { x: left + (input ? 230 : 0), y: top + itemHeight / 2 } };
    });
  };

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

  const linkEvidenceWeight = link => {
    if (link.epistemic?.kind === 'RELAY') return 0;
    return (link.epistemic?.evidenceEdges ?? []).reduce((sum, ev) => sum + (ev.count ?? 1), 0);
  };

  // Backbone dual-layer selection: keep Flows, protocols, stores, CONFLICT/DEBT, and top dominant edges per node;
  // fold dense boundary RELAYs & low-weight import chatter into card dependency chips (with instant reveal on focus).
  const chipsByNode = new Map();
  let activeValidLinks = validLinks;
  let hiddenLinkCount = 0;

  if (backbone) {
    const flowLinkIds = new Set(
      (node.flows ?? []).flatMap(f => [...(f.steps ?? []).map(s => s.linkId), f.outputLinkId]).filter(Boolean),
    );
    const keepIds = new Set();
    const peerImports = [];
    const boundaryCount = nodeInputs.length + nodeOutputs.length;

    const addChip = (nodeId, chip) => {
      if (!nodeId || nodeId === '$self') return;
      const list = chipsByNode.get(nodeId) ?? [];
      if (!list.some(c => c.key === chip.key)) list.push(chip);
      chipsByNode.set(nodeId, list);
    };

    for (const link of validLinks) {
      const isBoundary = link.from.node === '$self' || link.to.node === '$self';
      const ep = link.epistemic?.kind;
      const touchesReveal = (revealNodeId && (link.from.node === revealNodeId || link.to.node === revealNodeId)) ||
        (revealPortId && ((link.from.node === '$self' && link.from.port === revealPortId) || (link.to.node === '$self' && link.to.port === revealPortId)));
      const touchesStore = (byId[link.from.node]?.node?.role === 'store' || byId[link.to.node]?.node?.role === 'store' ||
        (byId[link.to.node]?.node?.metrics?.dbTableCount ?? 0) > 0);

      if (touchesReveal || flowLinkIds.has(link.id) || ep === 'CONFLICT' || ep === 'DEBT' || link.kind === 'debt') {
        keepIds.add(link.id);
        continue;
      }
      if (isBoundary) {
        const port = link.from.node === '$self'
          ? inputRailByPort.get(link.from.port)?.port
          : outputRailByPort.get(link.to.port)?.port;
        const childId = link.from.node === '$self' ? link.to.node : link.from.node;
        const dir = link.from.node === '$self' ? 'in' : 'out';
        if (boundaryCount <= 4 || ['http', 'file', 'queue', 'database', 'read', 'write'].includes(link.medium)) {
          keepIds.add(link.id);
        } else {
          addChip(childId, {
            key: `${dir}:${port?.id || link.id}`,
            dir,
            label: (port?.label || link.label || link.id).replace(/^[←→]\s*/, '').slice(0, 14),
            portId: port?.id,
          });
        }
        continue;
      }
      if (link.medium !== 'import' || touchesStore) {
        keepIds.add(link.id);
      } else {
        peerImports.push(link);
      }
    }

    // For dense import graphs, pick each node's dominant outgoing + incoming backbone edge (preferring non-foundation).
    const sortedImports = [...peerImports].sort((a, b) =>
      linkEvidenceWeight(b) - linkEvidenceWeight(a) || a.id.localeCompare(b.id));
    const outPicked = new Map(), inPicked = new Map();
    for (const link of sortedImports) {
      const toFoundation = byId[link.to.node]?.node?.role === 'foundation';
      const oc = outPicked.get(link.from.node) ?? 0;
      const ic = inPicked.get(link.to.node) ?? 0;
      if (!toFoundation && (oc < 1 || ic < 1)) {
        keepIds.add(link.id);
        outPicked.set(link.from.node, oc + 1);
        inPicked.set(link.to.node, ic + 1);
      } else if (toFoundation) {
        addChip(link.from.node, {
          key: `dep:${link.to.node}`,
          dir: 'out',
          label: (byId[link.to.node]?.node?.name || link.to.node).slice(0, 10),
          targetNodeId: link.to.node,
        });
      }
    }

    activeValidLinks = validLinks.filter(l => keepIds.has(l.id));
    hiddenLinkCount = validLinks.length - activeValidLinks.length;
  }

  const grouped = new Map();
  for (const link of activeValidLinks) {
    const pair = `${link.from.node}=>${link.to.node}`;
    const boundary = `${link.from.node === '$self' ? ':' + link.from.port : ''}${link.to.node === '$self' ? ':' + link.to.port : ''}`;
    const key = `${pair}${boundary}::${link.kind === 'debt' ? 'debt' : 'normal'}`;
    const groupKey = bundled && !expandedPairs.has(pair) ? key : `single:${link.id}`;
    if (!grouped.has(groupKey)) grouped.set(groupKey, []);
    grouped.get(groupKey).push(link);
  }

  let channels = [...grouped.entries()].map(([key, members]) => {
    const first = members[0];
    if (members.length === 1) return { ...first, bundled: false, members, count: 1, evidenceWeight: linkEvidenceWeight(first) };
    const kind = members.some(link => link.kind === 'debt') ? 'debt' : members.some(link => link.kind === 'primary') ? 'primary' : first.kind;
    const epistemicKind = ['CONFLICT', 'DEBT', 'FACT', 'INFERENCE', 'RELAY'].find(k => members.some(link => link.epistemic?.kind === k)) || 'INFERENCE';
    const media = new Map();
    for (const link of members) media.set(link.medium, (media.get(link.medium) || 0) + 1);
    const medium = [...media].sort((a, b) => b[1] - a[1])[0][0];
    const evidenceEdges = [...new Map(members.flatMap(link => link.epistemic?.evidenceEdges || []).map(edge => [JSON.stringify([edge.kind, edge.id]), edge])).values()];
    const relayCount = members.filter(link => link.epistemic?.kind === 'RELAY').length;
    const grounded = epistemicKind === 'RELAY' ? members.some(link => link.epistemic?.grounded) : undefined;
    const evidenceWeight = epistemicKind === 'RELAY' ? 0 : members.reduce((sum, m) => sum + linkEvidenceWeight(m), 0);
    return {
      ...first,
      id: 'bundle:' + key,
      bundled: true,
      members,
      count: members.length,
      evidenceWeight,
      kind,
      medium,
      label: `${[...(first.label ?? first.id)].slice(0, 12).join('')} 等 ×${members.length}`,
      epistemic: {
        kind: epistemicKind,
        ...(grounded !== undefined && { grounded }),
        reason: `聚合 ${members.length} 条交互：包含 ${members.filter(link => link.epistemic?.kind === 'FACT').length} 条实证、${members.filter(link => link.epistemic?.kind === 'INFERENCE').length} 条推导、${relayCount} 条委派、${members.filter(link => link.epistemic?.kind === 'DEBT').length} 条治理债和 ${members.filter(link => link.epistemic?.kind === 'CONFLICT').length} 条冲突。`,
        evidenceEdges,
      },
    };
  });

  // Bidirectional pair folding (A <-> B) in backbone mode: merge mutual peer channels into one clean double-arrow edge.
  if (backbone && bundled) {
    const byDirPair = new Map();
    for (const ch of channels) {
      if (ch.from.node === '$self' || ch.to.node === '$self' || ch.kind === 'debt') continue;
      const p = `${ch.from.node}=>${ch.to.node}`;
      if (!expandedPairs.has(p)) byDirPair.set(p, ch);
    }
    const merged = [];
    const consumed = new Set();
    for (const ch of channels) {
      if (consumed.has(ch.id)) continue;
      if (ch.from.node !== '$self' && ch.to.node !== '$self' && ch.kind !== 'debt') {
        const rev = byDirPair.get(`${ch.to.node}=>${ch.from.node}`);
        if (rev && !consumed.has(rev.id)) {
          const dominant = (ch.evidenceWeight ?? 0) >= (rev.evidenceWeight ?? 0) ? ch : rev;
          const secondary = dominant === ch ? rev : ch;
          const members = [...dominant.members, ...secondary.members];
          const epistemicKind = ['CONFLICT', 'DEBT', 'FACT', 'INFERENCE', 'RELAY'].find(k => members.some(m => m.epistemic?.kind === k)) || 'INFERENCE';
          const evidenceEdges = [...new Map(members.flatMap(m => m.epistemic?.evidenceEdges || []).map(e => [JSON.stringify([e.kind, e.id]), e])).values()];
          const aName = byId[dominant.from.node]?.node?.name || dominant.from.node;
          const bName = byId[dominant.to.node]?.node?.name || dominant.to.node;
          merged.push({
            ...dominant,
            id: `bidir:${dominant.from.node}<=>${dominant.to.node}`,
            bundled: true,
            bidirectional: true,
            members,
            count: members.length,
            evidenceWeight: (dominant.evidenceWeight ?? 0) + (secondary.evidenceWeight ?? 0),
            label: `${aName.slice(0, 6)} ↔ ${bName.slice(0, 6)}`,
            epistemic: {
              kind: epistemicKind,
              reason: `双向协作通道（${members.length} 条交互）`,
              evidenceEdges,
            },
          });
          consumed.add(ch.id);
          consumed.add(rev.id);
          continue;
        }
      }
      merged.push(ch);
      consumed.add(ch.id);
    }
    channels = merged;
  }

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
  const zoneLabelBoxes = zones.map(z => ({
    x: z.x + 12,
    y: z.y + 8,
    width: Math.ceil(visualUnits(z.label) * 12) + 12,
    height: 18,
    margin: 4,
  }));
  const rectangles = [...blocks, ...inputRail, ...outputRail];
  const routingBoxes = [...rectangles, ...zoneLabelBoxes];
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
      : routeOrthogonal(fromStub, toStub, routingBoxes, usedIndex, maxExpansions);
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
  return {
    node,
    width: right,
    height: bottom,
    inputRail,
    outputRail,
    blocks,
    links,
    zones,
    bundled,
    backbone,
    hiddenLinkCount,
    chipsByNode: Object.fromEntries(chipsByNode),
    compactCards,
    layered,
  };
}

const unique = values => [...new Set(values)];

export function hasCompoundDomains(model, nodeId = model?.rootId) {
  const root = model?.nodes?.[nodeId];
  if (!root || nodeId !== model?.rootId) return false;
  return (root.children ?? []).some(id => {
    const child = model.nodes[id];
    return child?.role === 'domain' && (child.children?.length ?? 0) > 0;
  });
}

export function shouldDefaultCompoundOverview(model, nodeId = model?.rootId) {
  const root = model?.nodes?.[nodeId];
  if (!root || nodeId !== model?.rootId) return false;
  let domainCount = 0;
  let domainModuleCount = 0;
  for (const id of unique(root.children ?? [])) {
    const child = model.nodes[id];
    if (child?.role === 'domain' && (child.children?.length ?? 0) > 0) {
      domainCount++;
      domainModuleCount += child.children.length;
    }
  }
  return domainCount >= 2 || domainModuleCount >= 3;
}

/**
 * Deterministically derive module-level cross-domain, intra-domain, and system-boundary links
 * from a 4-level Schema v2 model without requiring any schema modification.
 */
export function buildCompoundOverviewGraph(model, rootId = model?.rootId) {
  const root = model?.nodes?.[rootId];
  if (!root) throw new Error('Unknown root node: ' + rootId);
  const domains = [];
  const standaloneModules = [];
  const moduleNodes = new Map();
  const domainOfModule = new Map();

  for (const childId of unique(root.children ?? [])) {
    const child = model.nodes[childId];
    if (!child) continue;
    if (child.role === 'domain' && (child.children?.length ?? 0) > 0) {
      const mods = unique(child.children).map(id => model.nodes[id]).filter(Boolean);
      domains.push({ domain: child, modules: mods });
      for (const m of mods) {
        moduleNodes.set(m.id, m);
        domainOfModule.set(m.id, child.id);
      }
    } else {
      standaloneModules.push(child);
      moduleNodes.set(child.id, child);
      domainOfModule.set(child.id, child.id);
    }
  }

  const moduleByModId = new Map();
  for (const m of moduleNodes.values()) {
    if (m.moduleId) moduleByModId.set(m.moduleId, m);
  }

  const derivedLinks = [];
  const seenKey = new Set();
  const pushLink = (lk) => {
    const key = `${lk.from.node}:${lk.from.port ?? ''}=>${lk.to.node}:${lk.to.port ?? ''}::${lk.medium}::${lk.label ?? ''}`;
    if (seenKey.has(key)) return;
    seenKey.add(key);
    derivedLinks.push(lk);
  };

  // 1. Intra-domain module-to-module peer links.
  for (const { domain } of domains) {
    for (const l of domain.links ?? []) {
      if (l.from?.node === '$self' || l.to?.node === '$self') continue;
      if (!moduleNodes.has(l.from?.node) || !moduleNodes.has(l.to?.node)) continue;
      pushLink({ ...l, id: `co:in:${domain.id}:${l.id}`, sourceDomainId: domain.id });
    }
  }

  const resolveDomainPortTargets = (domainNode, portId, side) => {
    if (!domainNode) return [];
    const results = [];
    for (const l of domainNode.links ?? []) {
      if (side === 'in' && l.from?.node === '$self' && l.from.port === portId && moduleNodes.has(l.to?.node)) {
        results.push(l.to.node);
      } else if (side === 'out' && l.to?.node === '$self' && l.to.port === portId && moduleNodes.has(l.from?.node)) {
        results.push(l.from.node);
      }
    }
    return unique(results);
  };

  // 2. System-level links: resolve cross-domain module edges and direct external boundary ingress/egress.
  for (const sl of root.links ?? []) {
    if (!sl.from || !sl.to) continue;
    if (sl.from.node === '$self') {
      const targetNode = model.nodes[sl.to.node];
      if (!targetNode) continue;
      const targets = targetNode.role === 'domain' && targetNode.children?.length
        ? resolveDomainPortTargets(targetNode, sl.to.port, 'in')
        : (moduleNodes.has(targetNode.id) ? [targetNode.id] : []);
      for (const tid of targets) {
        pushLink({
          ...sl,
          id: `co:ext-in:${sl.id}:${tid}`,
          from: { node: '$self', port: sl.from.port },
          to: { node: tid, port: undefined },
          sourceLinkId: sl.id,
        });
      }
      continue;
    }
    if (sl.to.node === '$self') {
      const sourceNode = model.nodes[sl.from.node];
      if (!sourceNode) continue;
      const sources = sourceNode.role === 'domain' && sourceNode.children?.length
        ? resolveDomainPortTargets(sourceNode, sl.from.port, 'out')
        : (moduleNodes.has(sourceNode.id) ? [sourceNode.id] : []);
      for (const sid of sources) {
        pushLink({
          ...sl,
          id: `co:ext-out:${sl.id}:${sid}`,
          from: { node: sid, port: undefined },
          to: { node: '$self', port: sl.to.port },
          sourceLinkId: sl.id,
        });
      }
      continue;
    }

    // Cross-domain or root peer link
    const fromContainer = model.nodes[sl.from.node];
    const toContainer = model.nodes[sl.to.node];
    if (!fromContainer || !toContainer) continue;
    const fromCandidates = fromContainer.role === 'domain' && fromContainer.children?.length
      ? resolveDomainPortTargets(fromContainer, sl.from.port, 'out')
      : (moduleNodes.has(fromContainer.id) ? [fromContainer.id] : []);
    const toCandidates = toContainer.role === 'domain' && toContainer.children?.length
      ? resolveDomainPortTargets(toContainer, sl.to.port, 'in')
      : (moduleNodes.has(toContainer.id) ? [toContainer.id] : []);

    // Prefer exact module pairs backed by coveredEdges or evidenceEdges to avoid Cartesian false links.
    const exactPairs = [];
    for (const pat of [...(sl.coveredEdges ?? []), ...(sl.epistemic?.evidenceEdges ?? []).filter(e => e.kind === 'code').map(e => e.id)]) {
      const arrow = typeof pat === 'string' ? pat.indexOf('->') : -1;
      if (arrow === -1 || pat.includes('*')) continue;
      const fm = moduleByModId.get(pat.slice(0, arrow));
      const tm = moduleByModId.get(pat.slice(arrow + 2));
      if (fm && tm && fromCandidates.includes(fm.id) && toCandidates.includes(tm.id)) {
        exactPairs.push([fm.id, tm.id]);
      }
    }
    const pairs = exactPairs.length
      ? exactPairs
      : (fromCandidates.length === 1 || toCandidates.length === 1)
        ? fromCandidates.flatMap(f => toCandidates.map(t => [f, t]))
        : fromCandidates.slice(0, 1).flatMap(f => toCandidates.slice(0, 1).map(t => [f, t]));

    for (const [fid, tid] of pairs) {
      if (fid === tid) continue;
      pushLink({
        ...sl,
        id: `co:x:${sl.id}:${fid}=>${tid}`,
        from: { node: fid, port: undefined },
        to: { node: tid, port: undefined },
        sourceLinkId: sl.id,
      });
    }
  }

  return { root, domains, standaloneModules, moduleNodes, domainOfModule, links: derivedLinks };
}

/**
 * Horizontal Stacked Domain Swimlanes layout for 4-level L0 Compound Overview:
 * surfaces all real modules inside top-to-bottom architectural layers (~1.5:1 aspect ratio)
 * with Backbone selection, foundation Dependency Chips, and zero-collision routing.
 */
export function layoutCompoundOverview(model, rootId = model?.rootId, options = {}) {
  const { root, domains, standaloneModules, domainOfModule, links: allLinks } = buildCompoundOverviewGraph(model, rootId);
  const backbone = options.backbone ?? true;
  const revealNodeId = options.revealNodeId ?? null;
  const revealPortId = options.revealPortId ?? null;
  const fastPreview = Boolean(options.fastPreview);
  const maxExpansions = options.maxExpansions ?? DEFAULT_MAX_EXPANSIONS;
  const offsets = options.offsets || {};
  const edgeOffsets = options.edgeOffsets || {};

  // Compute domain swimlane layer ordering (generic architectural heuristics, no hardcoded names):
  // Top = UI/surface/outbound; Middle = runtime orchestration hub (both ingress & egress); Bottom = core/domain/store kernel.
  const domStats = new Map();
  for (const { domain, modules } of domains) {
    domStats.set(domain.id, { extIn: 0, extOut: 0, crossIn: 0, crossOut: 0, coreRatio: 0 });
    const coreCount = modules.filter(m => ['domain', 'store', 'foundation'].includes(m.role)).length;
    domStats.get(domain.id).coreRatio = modules.length ? coreCount / modules.length : 0;
  }
  for (const lk of allLinks) {
    if (lk.from.node === '$self') {
      const d = domainOfModule.get(lk.to.node);
      if (domStats.has(d)) domStats.get(d).extIn++;
    } else if (lk.to.node === '$self') {
      const d = domainOfModule.get(lk.from.node);
      if (domStats.has(d)) domStats.get(d).extOut++;
    } else {
      const fd = domainOfModule.get(lk.from.node);
      const td = domainOfModule.get(lk.to.node);
      if (fd && td && fd !== td) {
        if (domStats.has(fd)) domStats.get(fd).crossOut++;
        if (domStats.has(td)) domStats.get(td).crossIn++;
      }
    }
  }

  const orderedDomains = [...domains].sort((a, b) => {
    const sa = domStats.get(a.domain.id), sb = domStats.get(b.domain.id);
    // Assign layer tier: 0 = surface/outbound, 1 = runtime hub, 2 = kernel/sink
    const layerTier = s => {
      if (s.coreRatio >= 0.5 && s.crossIn > s.crossOut) return 2;
      if (s.extIn > 0 && s.extOut > 0 && (s.crossIn + s.crossOut) >= 4) return 1;
      if (s.crossOut > s.crossIn) return 0;
      return s.crossIn > s.crossOut ? 2 : 1;
    };
    const ta = layerTier(sa), tb = layerTier(sb);
    if (ta !== tb) return ta - tb;
    return (sb.crossOut - sb.crossIn) - (sa.crossOut - sa.crossIn) || a.domain.id.localeCompare(b.domain.id);
  });

  const laneGroups = [
    ...orderedDomains.map(({ domain, modules }) => ({
      id: domain.id,
      label: domain.name,
      subtitle: domain.summary || '',
      role: 'domain',
      domainNode: domain,
      modules,
    })),
    ...(standaloneModules.length ? [{
      id: 'standalone',
      label: standaloneModules.every(m => m.role === 'store') ? '状态与数据存储' : '直属模块',
      subtitle: '',
      role: standaloneModules.every(m => m.role === 'store') ? 'store' : 'main',
      domainNode: null,
      modules: standaloneModules,
    }] : []),
  ];

  const cardWidth = 216, cardHeight = 126, gapX = 34, lanePadX = 22, lanePadTop = 44, lanePadBottom = 20, laneGapY = 72;
  const maxCols = Math.max(3, Math.min(5, ...laneGroups.map(g => g.modules.length)));
  const maxLaneCards = Math.max(1, ...laneGroups.map(g => Math.min(5, g.modules.length)));
  const stageWidth = Math.max(maxCols, maxLaneCards) * cardWidth + (Math.max(maxCols, maxLaneCards) - 1) * gapX + lanePadX * 2;
  const stageX = 258;
  const blocks = [], zones = [];
  let y = 56;

  for (const lane of laneGroups) {
    // Order non-foundation modules using intra-domain links & domain flows; place foundation modules cleanly at the right end.
    const primaryMods = lane.modules.filter(m => m.role !== 'foundation');
    const foundMods = lane.modules.filter(m => m.role === 'foundation');
    const laneLinks = lane.domainNode?.links ?? [];
    const sortedPrimary = orderProcesses(primaryMods, laneLinks, new Map(), lane.domainNode?.flows ?? []);
    const orderedMods = [...sortedPrimary, ...foundMods];
    const cols = Math.min(5, Math.max(1, orderedMods.length));
    const laneStartY = y;
    let curY = laneStartY + lanePadTop;

    for (let row = 0; row < Math.ceil(orderedMods.length / cols); row++) {
      const rowMods = orderedMods.slice(row * cols, (row + 1) * cols);
      const rowW = rowMods.length * cardWidth + (rowMods.length - 1) * gapX;
      const startX = stageX + (stageWidth - rowW) / 2;
      rowMods.forEach((mod, col) => {
        const delta = offsets[mod.id] || { dx: 0, dy: 0 };
        const left = startX + col * (cardWidth + gapX) + delta.dx;
        const top = curY + delta.dy;
        blocks.push({
          node: mod,
          x: left,
          y: top,
          width: cardWidth,
          height: cardHeight,
          compactCard: true,
          domainId: lane.id,
          inPins: {},
          outPins: {},
        });
      });
      curY += cardHeight + 36;
    }
    const laneH = (curY - 36) - laneStartY + lanePadBottom;
    zones.push({
      x: stageX,
      y: laneStartY,
      width: stageWidth,
      height: laneH,
      label: lane.label,
      role: lane.role,
      domainId: lane.domainNode?.id ?? null,
      childCount: lane.modules.length,
    });
    y = laneStartY + laneH + laneGapY;
  }

  const byId = Object.fromEntries(blocks.map(b => [b.node.id, b]));
  const nodeInputs = root.inputs ?? [];
  const nodeOutputs = root.outputs ?? [];

  const railAvgY = (portId, side) => {
    const ys = allLinks
      .filter(l => l[side]?.node === '$self' && l[side].port === portId)
      .map(l => byId[l[side === 'from' ? 'to' : 'from']?.node])
      .filter(Boolean)
      .map(b => b.y + b.height / 2);
    return ys.length ? ys.reduce((a, b) => a + b, 0) / ys.length : y / 2;
  };
  const placeRail = (ports, x, input) => {
    const side = input ? 'from' : 'to';
    const sorted = [...ports].sort((a, b) => railAvgY(a.id, side) - railAvgY(b.id, side));
    const result = [];
    let cursorY = 48;
    for (const port of sorted) {
      const targetY = railAvgY(port.id, side) - 22;
      const top = Math.max(cursorY, targetY);
      const delta = offsets[(input ? 'in:' : 'out:') + port.id] || { dx: 0, dy: 0 };
      const left = x + delta.dx;
      const finalY = top + delta.dy;
      result.push({ x: left, y: finalY, width: 204, height: 44, port, pin: { x: left + (input ? 204 : 0), y: finalY + 22 } });
      cursorY = top + 56;
    }
    return result;
  };

  const rightX = stageX + stageWidth + 56;
  const inputRail = placeRail(nodeInputs, 24, true);
  const outputRail = placeRail(nodeOutputs, rightX, false);
  const inputRailByPort = new Map(inputRail.map(item => [item.port.id, item]));
  const outputRailByPort = new Map(outputRail.map(item => [item.port.id, item]));

  const linkWeight = l => {
    if (l.epistemic?.kind === 'RELAY') return 0;
    return (l.epistemic?.evidenceEdges ?? []).reduce((s, e) => s + (e.count ?? 1), 0);
  };

  // Deduplicate module pairs & select Backbone vs Full wiring
  const pairMap = new Map();
  for (const l of allLinks) {
    const fromOk = l.from.node === '$self' ? inputRailByPort.has(l.from.port) : Boolean(byId[l.from.node]);
    const toOk = l.to.node === '$self' ? outputRailByPort.has(l.to.port) : Boolean(byId[l.to.node]);
    if (!fromOk || !toOk) continue;
    const key = l.from.node === '$self'
      ? `$in:${l.from.port}=>${l.to.node}`
      : l.to.node === '$self'
        ? `${l.from.node}=>$out:${l.to.port}`
        : `${l.from.node}=>${l.to.node}`;
    if (!pairMap.has(key)) pairMap.set(key, []);
    pairMap.get(key).push(l);
  }

  const allChannels = [...pairMap.entries()].map(([key, members]) => {
    const first = members[0];
    const epistemicKind = ['CONFLICT', 'DEBT', 'FACT', 'INFERENCE', 'RELAY'].find(k => members.some(m => m.epistemic?.kind === k)) || 'INFERENCE';
    const evidenceEdges = [...new Map(members.flatMap(m => m.epistemic?.evidenceEdges || []).map(e => [JSON.stringify([e.kind, e.id]), e])).values()];
    const evidenceWeight = epistemicKind === 'RELAY' ? 0 : members.reduce((s, m) => s + linkWeight(m), 0);
    const medium = members.find(m => ['http', 'queue', 'database', 'shared-db', 'file'].includes(m.medium))?.medium ?? first.medium;
    const fromName = truncateVisual(byId[first.from.node]?.node?.name ?? '', 7);
    const toName = truncateVisual(byId[first.to.node]?.node?.name ?? '', 7);
    const cleanLabel = first.label && !first.label.includes('→')
      ? first.label
      : (medium === 'http' ? '管理 API' : medium === 'file' ? '读取配置/提示词' : medium === 'database' ? 'SQL 仓储' : `${fromName} → ${toName}`);
    return {
      ...first,
      id: `co-ch:${key}`,
      bundled: members.length > 1,
      members,
      count: members.length,
      medium,
      label: cleanLabel,
      evidenceWeight,
      epistemic: {
        ...first.epistemic,
        kind: epistemicKind,
        evidenceEdges,
      },
    };
  });

  const chipsByNode = new Map();
  const addChip = (nodeId, chip) => {
    if (!nodeId || nodeId === '$self') return;
    const list = chipsByNode.get(nodeId) ?? [];
    if (!list.some(c => c.key === chip.key)) list.push(chip);
    chipsByNode.set(nodeId, list);
  };

  let activeChannels = allChannels;
  let hiddenLinkCount = 0;
  if (backbone) {
    const kept = [];
    const candidateImports = [];
    for (const ch of allChannels) {
      const touchesReveal = (revealNodeId && (ch.from.node === revealNodeId || ch.to.node === revealNodeId)) ||
        (revealPortId && ((ch.from.node === '$self' && ch.from.port === revealPortId) || (ch.to.node === '$self' && ch.to.port === revealPortId)));
      if (touchesReveal || ch.from.node === '$self' || ch.to.node === '$self' ||
          ['CONFLICT', 'DEBT'].includes(ch.epistemic?.kind) || ch.kind === 'debt' ||
          ['http', 'queue', 'database', 'shared-db', 'file', 'event'].includes(ch.medium)) {
        kept.push(ch);
        continue;
      }
      const targetMod = byId[ch.to.node]?.node;
      if (targetMod?.role === 'foundation') {
        addChip(ch.from.node, { key: `f:${targetMod.id}`, dir: 'out', label: targetMod.name.slice(0, 8), targetNodeId: targetMod.id });
        continue;
      }
      candidateImports.push(ch);
    }
    // Keep highest-weight non-foundation inter-module edges (up to 8) so overview stays crisp and immediately legible.
    const sortedCands = [...candidateImports].sort((a, b) => (b.evidenceWeight ?? 0) - (a.evidenceWeight ?? 0) || a.id.localeCompare(b.id));
    const perNodeOut = new Map();
    for (const ch of sortedCands) {
      const oc = perNodeOut.get(ch.from.node) ?? 0;
      if (oc < 2 && kept.length < 18) {
        kept.push(ch);
        perNodeOut.set(ch.from.node, oc + 1);
      } else {
        const targetMod = byId[ch.to.node]?.node;
        if (targetMod) addChip(ch.from.node, { key: `m:${targetMod.id}`, dir: 'out', label: targetMod.name.slice(0, 8), targetNodeId: targetMod.id });
      }
    }
    hiddenLinkCount = allChannels.length - kept.length;
    activeChannels = kept;
  }

  // Fold mutual bidirectional channels in compound overview
  if (backbone) {
    const byPair = new Map();
    for (const ch of activeChannels) {
      if (ch.from.node === '$self' || ch.to.node === '$self') continue;
      byPair.set(`${ch.from.node}=>${ch.to.node}`, ch);
    }
    const merged = [], used = new Set();
    for (const ch of activeChannels) {
      if (used.has(ch.id)) continue;
      const rev = ch.from.node !== '$self' && ch.to.node !== '$self' ? byPair.get(`${ch.to.node}=>${ch.from.node}`) : null;
      if (rev && !used.has(rev.id)) {
        const dom = (ch.evidenceWeight ?? 0) >= (rev.evidenceWeight ?? 0) ? ch : rev;
        const sec = dom === ch ? rev : ch;
        const members = [...dom.members, ...sec.members];
        merged.push({
          ...dom,
          id: `co-bidir:${dom.from.node}<=>${dom.to.node}`,
          bundled: true,
          bidirectional: true,
          members,
          count: members.length,
          evidenceWeight: (dom.evidenceWeight ?? 0) + (sec.evidenceWeight ?? 0),
          label: `${truncateVisual(byId[dom.from.node]?.node?.name || '', 7)} ↔ ${truncateVisual(byId[dom.to.node]?.node?.name || '', 7)}`,
        });
        used.add(ch.id); used.add(rev.id);
        continue;
      }
      merged.push(ch); used.add(ch.id);
    }
    activeChannels = merged;
  }

  // Compute smart side pins (north/south for cross-lane vertical connections, east/west for same-lane or rails)
  const routed = activeChannels.map(link => {
    const source = byId[link.from.node];
    const target = byId[link.to.node];
    let fromPin, toPin;
    if (link.from.node === '$self') {
      fromPin = inputRailByPort.get(link.from.port).pin;
      toPin = { x: target.x, y: target.y + target.height / 2 };
    } else if (link.to.node === '$self') {
      fromPin = { x: source.x + source.width, y: source.y + source.height / 2 };
      toPin = outputRailByPort.get(link.to.port).pin;
    } else {
      const sameRow = Math.abs(source.y - target.y) < 40;
      if (sameRow) {
        const right = target.x > source.x;
        fromPin = { x: source.x + (right ? source.width : 0), y: source.y + source.height / 2 };
        toPin = { x: target.x + (right ? 0 : target.width), y: target.y + target.height / 2 };
      } else {
        const down = target.y > source.y;
        fromPin = { x: source.x + source.width / 2, y: source.y + (down ? source.height : 0) };
        toPin = { x: target.x + target.width / 2, y: target.y + (down ? 0 : target.height) };
      }
    }
    return { link, fromPin, toPin, source, target };
  });

  // Spread pins along each card edge so parallel wires never overlap pins
  const sideGroups = new Map();
  const sideFor = (item, from) => {
    const b = from ? item.source : item.target;
    if (!b) return null;
    const p = from ? item.fromPin : item.toPin;
    if (Math.abs(p.x - b.x) < 0.5) return 'west';
    if (Math.abs(p.x - b.x - b.width) < 0.5) return 'east';
    if (Math.abs(p.y - b.y) < 0.5) return 'north';
    return 'south';
  };
  for (const item of routed) {
    for (const from of [true, false]) {
      const b = from ? item.source : item.target, s = sideFor(item, from);
      if (!b || !s) continue;
      const k = b.node.id + ':' + s;
      if (!sideGroups.has(k)) sideGroups.set(k, []);
      sideGroups.get(k).push({ item, from, block: b, side: s });
    }
  }
  for (const entries of sideGroups.values()) {
    const vertical = ['east', 'west'].includes(entries[0].side);
    entries.sort((a, b) => {
      const pa = a.from ? a.item.toPin : a.item.fromPin, pb = b.from ? b.item.toPin : b.item.fromPin;
      return vertical ? pa.y - pb.y : pa.x - pb.x;
    });
    entries.forEach(({ item, from, block, side }, i) => {
      const len = vertical ? block.height : block.width;
      const pad = Math.min(20, len * 0.16);
      const coord = (vertical ? block.y : block.x) + pad + Math.max(0, len - pad * 2) * (i + 1) / (entries.length + 1);
      const pin = vertical
        ? { x: side === 'west' ? block.x : block.x + block.width, y: coord }
        : { x: coord, y: side === 'north' ? block.y : block.y + block.height };
      if (from) item.fromPin = pin; else item.toPin = pin;
    });
  }

  const usedIndex = new UsedSegmentIndex();
  const zoneLabelBoxes = zones.map(z => ({
    x: z.x + 12,
    y: z.y + 8,
    width: Math.ceil(visualUnits(z.label) * 12) + 12,
    height: 18,
    margin: 4,
  }));
  const rectangles = [...blocks, ...inputRail, ...outputRail];
  const routingBoxes = [...rectangles, ...zoneLabelBoxes];
  const links = routed.map(item => {
    const { link, fromPin, toPin } = item;
    const fromRect = item.source || inputRailByPort.get(link.from.port);
    const toRect = item.target || outputRailByPort.get(link.to.port);
    const stub = (pin, rect) => {
      if (Math.abs(pin.x - rect.x) < 0.5) return { x: pin.x - 16, y: pin.y };
      if (Math.abs(pin.x - rect.x - rect.width) < 0.5) return { x: pin.x + 16, y: pin.y };
      if (Math.abs(pin.y - rect.y) < 0.5) return { x: pin.x, y: pin.y - 16 };
      return { x: pin.x, y: pin.y + 16 };
    };
    const fromStub = stub(fromPin, fromRect), toStub = stub(toPin, toRect);
    const middle = fastPreview
      ? fastOrthogonalPreview(fromStub, toStub)
      : routeOrthogonal(fromStub, toStub, routingBoxes, usedIndex, maxExpansions);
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
    return {
      ...link,
      fromPin,
      toPin,
      path: roundedPolyline(points, 8),
      points,
      labelX: (segment.a.x + segment.b.x) / 2,
      labelY: (segment.a.y + segment.b.y) / 2,
    };
  });

  const bottom = Math.max(460, y - laneGapY + 40, ...rectangles.map(r => r.y + r.height + 28));
  const right = Math.max(rightX + 228, ...rectangles.map(r => r.x + r.width + 28));
  return {
    compound: true,
    node: root,
    width: right,
    height: bottom,
    inputRail,
    outputRail,
    blocks,
    links,
    zones,
    bundled: true,
    backbone,
    hiddenLinkCount,
    chipsByNode: Object.fromEntries(chipsByNode),
    compactCards: true,
    layered: true,
  };
}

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
