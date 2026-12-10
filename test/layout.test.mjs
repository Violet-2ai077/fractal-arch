import test from 'node:test';
import assert from 'node:assert/strict';
import { layoutLevel, roundedPolyline, simplifyOrthogonal, separateLabels, applyEdgeEdits } from '../src/core/layout.mjs';

const port = id => ({ id, label: id, medium: 'contract' });
function fixture(level = 0) {
  const nodes = {};
  const root = nodes.system = { id: 'system', level, role: level === 0 ? 'system' : 'process', children: [], links: [],
    inputs: [port('request')], outputs: [port('result')] };
  for (const [id, role] of [['engine', 'process'], ['ui', 'process'], ['worker', 'process'], ['index', 'store'],
    ['blob', 'store'], ['runtime', 'foundation'], ['sdk', 'foundation']]) {
    nodes[id] = { id, role, level: level + 1, inputs: [port('in')], outputs: [port('out')], links: [], children: [] };
    root.children.push(id);
  }
  for (const [from, to] of [['$self', 'ui'], ['ui', 'engine'], ['ui', 'engine'], ['ui', 'worker'],
    ['engine', 'index'], ['worker', 'blob'], ['index', 'runtime'], ['runtime', 'sdk'], ['worker', '$self']]) {
    root.links.push({ id: String(root.links.length), label: from + ' to ' + to, medium: 'contract',
      from: { node: from, port: from === '$self' ? 'request' : 'out' },
      to: { node: to, port: to === '$self' ? 'result' : 'in' } });
  }
  return { rootId: 'system', nodes };
}

test('generic root centers topological tiers, stacks every bus and aligns boundary rails', () => {
  const model = fixture(), layout = layoutLevel(model, 'system');
  const byId = Object.fromEntries(layout.blocks.map(b => [b.node.id, b]));
  assert.equal(layout.layered, true);
  assert.equal(layout.blocks.length, model.nodes.system.children.length);
  assert.ok(byId.ui.y < byId.engine.y);
  assert.equal(byId.engine.y, byId.worker.y);
  assert.equal(byId.ui.x + byId.ui.width / 2, byId.index.x + byId.index.width / 2);
  assert.deepEqual([byId.index.width, byId.index.height, byId.sdk.height], [870, 124, 114]);
  assert.ok(byId.blob.y > byId.index.y && byId.runtime.y > byId.blob.y && byId.sdk.y > byId.runtime.y);
  assert.equal(layout.inputRail[0].pin.y, byId.ui.y + byId.ui.height / 2);
  assert.equal(layout.outputRail[0].pin.y, byId.worker.y + byId.worker.height / 2);
  model.nodes.engine.tier = 0;
  model.nodes.ui.tier = 2;
  model.nodes.worker.tier = 0;
  assert.ok(layoutLevel(model, 'system').blocks.find(b => b.node.id === 'ui').y > byId.ui.y);
  for (const id of ['engine', 'worker', 'ui']) model.nodes[id].tier = 0;
  assert.equal(layoutLevel(model, 'system').blocks.find(b => b.node.role === 'store').width, 1310);
});

test('L1 and L2 process groups use a left-to-right pipeline, with an explicit layered override', () => {
  for (const level of [1, 2]) {
    const model = fixture(level);
    const linear = layoutLevel(model, 'system');
    assert.equal(linear.layered, false);
    const group = linear.blocks.filter(b => b.node.role === 'process');
    assert.equal(new Set(group.map(b => b.y)).size, 1);
    assert.equal(group[0].node.id, 'ui');
    assert.ok(group[0].x < group[1].x && group[1].x < group[2].x);
    model.nodes.system.layout = 'layered';
    assert.equal(layoutLevel(model, 'system').layered, true);
  }
});

test('bundling conserves links, expanded pairs use individual tracks and A* avoids every intervening card', () => {
  const model = fixture();
  const compact = layoutLevel(model, 'system');
  assert.equal(compact.links.flatMap(link => link.members).length, model.nodes.system.links.length);
  const expanded = layoutLevel(model, 'system', { expandedPairs: new Set(['ui=>engine']) });
  assert.equal(expanded.links.length, compact.links.length + 1);
  for (const layout of [compact, expanded, layoutLevel(model, 'system', { bundled: false, offsets: { engine: { dx: -5, dy: 20 } } })]) {
    for (const link of layout.links) {
      const obstacles = [...layout.blocks.filter(b => ![link.from.node, link.to.node].includes(b.node.id)),
        ...layout.inputRail.filter(r => link.from.node !== '$self' || r.port.id !== link.from.port),
        ...layout.outputRail.filter(r => link.to.node !== '$self' || r.port.id !== link.to.port)];
      for (let i = 1; i < link.points.length; i++) {
        const a = link.points[i - 1], b = link.points[i];
        assert.ok(a.x === b.x || a.y === b.y);
        for (const r of obstacles) {
          const inside = (v, min, max) => v > min && v < max;
          const overlaps = (a, b, min, max) => Math.max(a, b) > min && Math.min(a, b) < max;
          const hit = a.x === b.x ? inside(a.x, r.x, r.x + r.width) && overlaps(a.y, b.y, r.y, r.y + r.height)
            : inside(a.y, r.y, r.y + r.height) && overlaps(a.x, b.x, r.x, r.x + r.width);
          assert.equal(hit, false, link.label);
        }
      }
    }
  }
  const channel = compact.links.find(l => l.points.length >= 4);
  const [a, b] = channel.points.slice(1, 3);
  const edits = [{ seg: 1, axis: a.x === b.x ? 'x' : 'y', delta: 5 }];
  const edited = layoutLevel(model, 'system', { edgeOffsets: { [channel.id]: edits } }).links.find(l => l.id === channel.id);
  assert.notEqual(edited.path, channel.path);
  assert.deepEqual(edited.fromPin, channel.fromPin);
  assert.deepEqual(edited.toPin, channel.toPin);
});

test('bundled blocks keep ten pins per side inside the margins and ordered by the opposite endpoints', () => {
  const model = fixture();
  const root = model.nodes.system;
  root.children = ['engine'];
  root.inputs = Array.from({ length: 10 }, (_, i) => port(`request-${i}`));
  root.outputs = Array.from({ length: 10 }, (_, i) => port(`result-${i}`));
  root.links = root.inputs.flatMap(({ id }, i) => [
    { id, medium: 'contract', from: { node: '$self', port: id }, to: { node: 'engine', port: 'in' } },
    { id: root.outputs[i].id, medium: 'contract', from: { node: 'engine', port: 'out' }, to: { node: '$self', port: root.outputs[i].id } },
  ]).reverse();

  const layout = layoutLevel(model, root.id);
  const [block] = layout.blocks;
  assert.equal(layout.bundled, true);
  for (const [endpoint, pinKey, oppositePinKey, sideX] of [
    ['to', 'toPin', 'fromPin', block.x],
    ['from', 'fromPin', 'toPin', block.x + block.width],
  ]) {
    const edges = layout.links.filter(edge => edge[endpoint].node === block.node.id)
      .sort((a, b) => a[oppositePinKey].y - b[oppositePinKey].y);
    assert.equal(edges.length, 10);
    for (const [i, edge] of edges.entries()) {
      const pin = edge[pinKey];
      assert.equal(pin.x, sideX);
      assert.ok(pin.y > block.y + 10 && pin.y < block.y + block.height - 10, edge.id);
      if (i > 0) assert.ok(pin.y > edges[i - 1][pinKey].y, edge.id);
    }
  }
});

test('straight segment edits keep pins attached and tolerance preserves short real segments', () => {
  const points = [{ x: 10, y: 5 }, { x: 40, y: 5 }];
  assert.deepEqual(applyEdgeEdits(points, { x: 12 }, { x: 38 }, [{ seg: 0, axis: 'y', delta: 8 }]),
    [points[0], { x: 12, y: 5 }, { x: 12, y: 13 }, { x: 38, y: 13 }, { x: 38, y: 5 }, points[1]]);
  assert.equal(simplifyOrthogonal([{ x: 0, y: 0 }, { x: 0.02, y: 0 }, { x: 0.02, y: 1 }]).length, 3);
});

test('corner radius is bounded by adjacent segments and labels clear obstacles and other labels', () => {
  assert.equal(roundedPolyline([{ x: 0, y: 2 }, { x: 0, y: 0 }, { x: 6, y: 0 }], 10), 'M 0 2 L 0 1 Q 0 0 1 0 L 6 0');
  const labels = Array.from({ length: 6 }, () => ({ x: 10, y: 10, width: 50 }));
  const placed = separateLabels(labels, [{ x: 0, y: 0, width: 40, height: 20 }]);
  assert.ok(placed[0].y >= 42);
  assert.ok(placed.slice(1).every((label, i) => label.y - placed[i].y >= 24));
});

test('display text helpers fit and tokenize engineering prose', async () => {
  const { decodeDisplayText, visualUnits, truncateVisual, wrapVisualLines, splitProseParagraphs, tokenizeRichText } = await import('../src/core/layout.mjs');
  assert.equal(decodeDisplayText('$TASKS_DIR/&lt;task_id&gt;'), '$TASKS_DIR/<task_id>');
  assert.equal(visualUnits('中Wi'), 2.02);
  assert.ok(visualUnits(truncateVisual('中文long_identifier', 4)) <= 4);
  const lines = wrapVisualLines('中文long_identifier_without_spaces', 5, 2);
  assert.equal(lines.length, 2);
  assert.ok(lines.every(line => visualUnits(line) <= 5));
  assert.ok(lines[1].endsWith('…'));
  assert.deepEqual(splitProseParagraphs('第一段。\n第二段。'), ['第一段。', '第二段。']);
  const tokens = tokenizeRichText('/center/tasks/prepare dispatch_task.sh ai_center_task_link');
  assert.deepEqual(tokens.filter(t => t.kind === 'code').map(t => t.value), ['/center/tasks/prepare', 'dispatch_task.sh', 'ai_center_task_link']);
});

test('layoutLevel tolerates dangling children and dangling link endpoints without throwing', () => {
  const model = fixture();
  model.nodes.system.children.push('missing-child', 'engine');
  model.nodes.system.links.push(
    { id: 'bad-node', label: 'bad-node', medium: 'contract', from: { node: 'engine', port: 'out' }, to: { node: 'ghost', port: 'in' } },
    { id: 'bad-boundary', label: 'bad-boundary', medium: 'contract', from: { node: '$self', port: 'missing-in' }, to: { node: 'ui', port: 'in' } },
  );
  const layout = layoutLevel(model, 'system');
  assert.equal(layout.blocks.length, 7);
  assert.ok(!layout.links.some(l => l.id === 'bad-node' || l.id === 'bad-boundary'));
});

test('non-layered mode wraps wide child lists into 3-4 columns instead of a single strip', () => {
  const nodes = {
    mod: { id: 'mod', level: 1, role: 'process', inputs: [], outputs: [], children: [], links: [] },
  };
  for (let i = 0; i < 8; i++) {
    const id = 'c' + i;
    nodes[id] = { id, level: 2, role: 'component', inputs: [port('in')], outputs: [port('out')], children: [], links: [] };
    nodes.mod.children.push(id);
  }
  const layout = layoutLevel({ rootId: 'mod', nodes }, 'mod');
  assert.equal(layout.layered, false);
  const distinctYs = new Set(layout.blocks.map(b => b.y));
  assert.equal(distinctYs.size, 2, '8 non-layered children should wrap into 2 rows of 4');
});

test('large 24-node 48-edge graph routes quickly with binary-heap spatial-bucketed A* and fastPreview', () => {
  const nodes = {
    system: { id: 'system', level: 0, role: 'system', inputs: [port('in:0')], outputs: [port('out:0')], children: [], links: [] },
  };
  const N = 24;
  for (let i = 0; i < N; i++) {
    const id = 'n' + i;
    const role = i >= N - 2 ? 'foundation' : i >= N - 4 ? 'store' : 'process';
    nodes[id] = { id, level: 1, role, inputs: [port('in')], outputs: [port('out')], children: [], links: [] };
    nodes.system.children.push(id);
  }
  nodes.system.links.push({ id: 'l:in', label: 'in', medium: 'http', from: { node: '$self', port: 'in:0' }, to: { node: 'n0', port: 'in' } });
  nodes.system.links.push({ id: 'l:out', label: 'out', medium: 'http', from: { node: 'n19', port: 'out' }, to: { node: '$self', port: 'out:0' } });
  for (let i = 0; i < 48; i++) {
    const from = 'n' + (i % 20);
    const to = 'n' + ((i + 1 + (i % 5)) % N);
    if (from === to) continue;
    nodes.system.links.push({
      id: 'e:' + i, label: `${from}->${to}`, medium: 'import',
      from: { node: from, port: 'out' }, to: { node: to, port: 'in' },
    });
  }
  const model = { rootId: 'system', nodes };
  const t0 = performance.now();
  const full = layoutLevel(model, 'system', { bundled: false });
  const elapsedFull = performance.now() - t0;
  assert.equal(full.blocks.length, N);
  assert.ok(full.links.length >= 45);
  assert.ok(elapsedFull < 2000, `24-node/48-edge A* layout took ${elapsedFull.toFixed(1)}ms, expected < 2000ms`);

  const t1 = performance.now();
  const preview = layoutLevel(model, 'system', { bundled: false, fastPreview: true });
  const elapsedPreview = performance.now() - t1;
  assert.equal(preview.links.length, full.links.length);
  assert.ok(elapsedPreview < 250, `fastPreview took ${elapsedPreview.toFixed(1)}ms, expected < 250ms`);
});

test('Phase 3 layout: 7 children balance into 3 columns without redundant single-group zone, RELAY weight stays 0, and compactCards decouples from bundled', () => {
  const nodes = {
    mod: { id: 'mod', level: 1, role: 'process', inputs: [port('in:0')], outputs: [port('out:0')], children: [], links: [] },
  };
  for (let i = 0; i < 7; i++) {
    const id = 'c' + i;
    nodes[id] = { id, level: 2, role: 'component', inputs: [port('in')], outputs: [port('out')], children: [], links: [] };
    nodes.mod.children.push(id);
  }
  nodes.mod.links.push(
    { id: 'r1', label: 'in', medium: 'import', from: { node: '$self', port: 'in:0' }, to: { node: 'c0', port: 'in' }, epistemic: { kind: 'RELAY', grounded: true, evidenceEdges: [{ id: 'a->b', kind: 'code', count: 50 }] } },
    { id: 'f1', label: 'c0->c1', medium: 'import', from: { node: 'c0', port: 'out' }, to: { node: 'c1', port: 'in' }, epistemic: { kind: 'FACT', evidenceEdges: [{ id: 'f->g', kind: 'file', count: 12 }] } },
    { id: 'f2', label: 'c0->c1b', medium: 'http', from: { node: 'c0', port: 'out' }, to: { node: 'c1', port: 'in' }, epistemic: { kind: 'FACT', evidenceEdges: [{ id: 'f->h', kind: 'file', count: 3 }] } },
    { id: 'r2', label: 'out', medium: 'import', from: { node: 'c6', port: 'out' }, to: { node: '$self', port: 'out:0' }, epistemic: { kind: 'RELAY', grounded: true, evidenceEdges: [] } },
  );
  const layout = layoutLevel({ rootId: 'mod', nodes }, 'mod', { bundled: true });
  assert.equal(layout.zones.length, 0, 'single-group container must omit redundant zone wrapper');
  assert.equal(new Set(layout.blocks.map(b => b.y)).size, 3, '7 children should wrap into 3+3+1 rows for ~1.6 aspect ratio');
  const relayEdge = layout.links.find(l => l.id === 'r1');
  assert.equal(relayEdge.evidenceWeight, 0, 'RELAY links must never inflate stroke weight from inherited evidence');
  const factBundle = layout.links.find(l => l.bundled);
  assert.equal(factBundle.evidenceWeight, 15, 'FACT bundle aggregates evidence weight');

  // Decoupled compactCards=true with expandedPairs keeps cards compact while unbundling selected pairs (for Flow mode)
  const flowLike = layoutLevel({ rootId: 'mod', nodes }, 'mod', { bundled: true, compactCards: true, expandedPairs: new Set(['c0=>c1']) });
  assert.equal(flowLike.compactCards, true);
  assert.equal(flowLike.blocks[0].height, 176);
  assert.equal(flowLike.links.filter(l => l.from.node === 'c0' && l.to.node === 'c1').length, 2);
});
