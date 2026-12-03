import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { buildEvidenceAllowlist, compileFractalModel, loadFractalModel, readEvidenceSnippet, tracePortPath, validateFractalModel } from '../src/core/model.mjs';
const port = (id, label = id) => ({ id, medium: 'contract', label });
const link = (id, fromNode, fromPort, toNode, toPort) => ({
  id, label: id, medium: 'contract', kind: 'primary',
  from: { node: fromNode, port: fromPort }, to: { node: toNode, port: toPort },
});
function fixture() {
  const blueprint = {
    moduleId: 'widget', title: 'Widget', summary: 'Transform a packet.', whyDesignedThisWay: 'One owner.',
    inputs: [{ label: 'Intake', kind: 'contract' }], outputs: [{ label: 'Result', kind: 'contract' }],
    stations: [{ id: 'work', order: 1, stage: 'process', name: 'Work', role: 'Transform.',
      why: 'One operation.', inputDesc: 'Packet', outputDesc: 'Result', evidenceFiles: ['src/widget'] }],
    flows: [{ id: 'work', name: 'Work', description: 'Complete the request.', inputPort: 'Intake',
      outputPort: 'Result', steps: [{ stationId: 'work', packetLabel: 'Packet', action: 'Transform' }] }],
  };
  return {
    spec: {
      rootId: 'system',
      nodes: {
        system: {
          name: 'System', role: 'system', inputs: [port('in:root')], outputs: [port('out:root')], children: ['area'],
          links: [link('in', '$self', 'in:root', 'area', 'in:area'), link('out', 'area', 'out:area', '$self', 'out:root')],
        },
        area: {
          name: 'Area', role: 'process', inputs: [port('in:area')], outputs: [port('out:area')], children: ['mod:widget'],
          links: [link('in', '$self', 'in:area', 'mod:widget', 'Intake'), link('out', 'mod:widget', 'out:0', '$self', 'out:area')],
        },
      },
    },
    config: { modules: [{ id: 'widget', paths: ['src/widget'] }] },
    blueprints: [blueprint],
  };
}

test('loader accepts a fresh scan without local architecture commentary', t => {
  const temporary = fs.mkdtempSync('/tmp/fractal-loader-');
  t.after(() => fs.rmSync(temporary, { recursive: true, force: true }));
  const { spec, config, blueprints } = fixture();
  fs.mkdirSync(path.join(temporary, 'blueprints'));
  const artifacts = {
    'fractal.json': spec, 'arch.config.json': config, 'blueprints/widget.json': blueprints[0],
    'arch.catalog.json': {}, 'graph.raw.json': {}, 'subgraphs.json': {}, 'diff.summary.json': {},
    'blueprint.status.json': {},
  };
  for (const [file, value] of Object.entries(artifacts)) {
    fs.writeFileSync(path.join(temporary, file), JSON.stringify(value));
  }
  const snapshot = loadFractalModel(temporary);
  assert.equal(snapshot.validation.ok, true);
  assert.equal(snapshot.delta, null);
});

test('missing boundary input and output wiring fails conservation', () => {
  const input = fixture();
  input.spec.nodes.system.links = [];
  const { validation } = compileFractalModel(input);
  assert.equal(validation.ok, false);
  for (const [code, portId] of [['port_conservation_input', 'in:root'], ['port_conservation_output', 'out:root']]) {
    assert.ok(validation.errors.some(error => error.code === code && error.nodeId === 'system' && error.portId === portId));
  }
  assert.ok(validation.errors.some(error => error.code === 'unconnected_child_port' && error.nodeId === 'area'));
});

test('dangling and wrong-direction ports, indirect child references and self loops are errors', () => {
  const input = fixture();
  const area = input.spec.nodes.area;
  area.links[0].to.port = 'missing port label';
  area.links.push(link('wrong-direction', '$self', 'in:area', 'mod:widget', 'out:0'));
  area.links.push(link('loop', '$self', 'in:area', '$self', 'out:area'));
  input.spec.nodes.system.links.push(link('skip-level', '$self', 'in:root', 'mod:widget', 'in:0'));
  const { errors } = compileFractalModel(input).validation;
  const has = (code, linkId) => errors.some(error => error.code === code && error.linkId === linkId);
  assert.ok(has('dangling_link_port', 'in'));
  assert.ok(has('dangling_link_port', 'wrong-direction'));
  assert.ok(has('dangling_link_node', 'skip-level'));
  assert.ok(has('self_loop_boundary', 'loop'));
});

test('duplicate port IDs, missing module, and invalid flow references are detected', () => {
  const input = fixture();
  input.config.modules.push({ id: 'missing' });
  input.spec.nodes.area.inputs.push(port('in:area'));
  input.spec.nodes.area.flows = [{ id: 'bad-flow', steps: [{ order: 1, nodeId: 'system', linkId: 'missing-link' }] }];
  const { validation } = compileFractalModel(input);
  for (const code of ['duplicate_port_id', 'unmapped_module', 'invalid_flow_node', 'invalid_flow_link']) {
    assert.ok(validation.errors.some(error => error.code === code), code);
  }
});

test('an exact L1 endpoint or a covered edge pattern explains a runtime dependency', () => {
  const input = fixture();
  const another = structuredClone(input.blueprints[0]);
  another.moduleId = 'peer';
  input.blueprints.push(another);
  input.spec.nodes.area.children.push('mod:peer');
  input.spec.nodes.area.links.push({
    ...link('exact', 'mod:widget', 'Result', 'mod:peer', 'Intake'),
    coveredEdges: ['peer->external-*'],
  });
  input.graph = { edges: [
    { from: 'widget', to: 'peer', runtimeCount: 1 },
    { from: 'peer', to: 'external-a', runtimeCount: 1 },
    { from: 'peer', to: 'widget', runtimeCount: 1 },
  ] };
  const { validation } = compileFractalModel(input);
  assert.equal(validation.ok, true);
  assert.deepEqual(validation.warnings.map(({ code, from, to }) => [code, from, to]),
    [['undeclared_coupling', 'peer', 'widget']]);
});

test('a route visible on the registrar is deduplicated when its defining module has a capped sample', () => {
  const input = fixture();
  input.spec.nodes.area.children.push('mod:registrar');
  input.blueprints.push({ ...input.blueprints[0], moduleId: 'registrar' });
  const route = (path, line) => ({ method: 'GET', path, line, file: 'src/widget/routes.mjs' });
  input.graph = { nodes: [
    { id: 'widget', fileCount: 1, surfaces: { routeCount: 3, routes: [route('/alpha', 20)] } },
    { id: 'registrar', fileCount: 1, surfaces: { routeCount: 1, routes: [
      { ...route('/beta', 30), registeredIn: 'src/registrar.mjs' },
    ] } },
  ] };
  input.subgraphs = {
    widget: { nodes: [{ files: ['src/widget/routes.mjs'] }] },
    registrar: { nodes: [{ files: ['src/registrar.mjs'] }] },
  };
  const { nodes } = compileFractalModel(input);
  assert.equal(nodes['mod:widget'].metrics.routeCount, 3);
  assert.equal(nodes.system.metrics.routeCount, 3);
  assert.deepEqual(nodes.system.metrics.routes.map(route => route.path), ['/alpha', '/beta']);
});

test('dirty station, stale evidence and violations roll up with descending state precedence', () => {
  const input = fixture();
  const { blueprints, spec } = input;
  const compile = () => compileFractalModel(input);
  assert.equal(compile().nodes.system.status.state, 'clean');
  input.diff = { dirtyModules: ['widget'], status: 'changed' };
  input.graph = { nodes: [{ id: 'widget', fileCount: 1, dirtyFiles: ['src/widget/work.mjs'] }] };
  input.subgraphs = { widget: { nodes: [{ files: ['src/widget/work.mjs'] }] } };
  input.blueprintStatus = { modules: { widget: { dirtyStations: ['work'], affectedFlows: ['work'] } } };
  blueprints[0].stations.push({ ...blueprints[0].stations[0], id: 'copy', order: 2 });
  blueprints[0].flows[0].steps.push({ ...blueprints[0].flows[0].steps[0], stationId: 'copy' });
  const changed = compile();
  assert.equal(changed.nodes.system.status.state, 'changed');
  assert.equal(changed.nodes.area.status.state, 'changed');
  assert.equal(changed.nodes['st:widget:work'].status.state, 'changed');
  assert.equal(changed.nodes.system.metrics.dirtyFileCount, 1);
  assert.equal(changed.nodes.system.metrics.fileCount, 1);
  assert.deepEqual(changed.nodes.system.status.affectedFlows, ['mod:widget/work']);

  const brokenEvidence = { stationId: 'work', file: 'src/widget/work.mjs', reason: 'renamed', renamedTo: 'src/widget/new.mjs' };
  Object.assign(input.blueprintStatus.modules.widget, { stale: true, brokenEvidence: [brokenEvidence] });
  const stale = compile();
  assert.equal(stale.nodes.system.status.state, 'stale');
  assert.equal(stale.nodes[spec.nodes.area.children[0]].status.state, 'stale');
  assert.deepEqual(stale.nodes.system.status.brokenEvidence, [{ ...brokenEvidence, stationId: 'st:widget:work' }]);
  assert.ok(stale.validation.warnings.some(warning => warning.code === 'broken_evidence'));
  assert.ok(stale.validation.warnings.some(warning => warning.code === 'stale_blueprint'));

  input.graph.violations = [{ edge: 'widget->other', reason: 'Forbidden' }];
  const violation = compile();
  assert.equal(violation.nodes.system.status.state, 'violation');
  assert.equal(violation.nodes.area.status.state, 'violation');
  assert.equal(violation.nodes.system.status.stale, true);
  assert.equal(violation.nodes.system.status.dirty, true);
  assert.deepEqual(violation.nodes.system.status.violations, input.graph.violations);
  assert.ok(violation.validation.warnings.some(warning => warning.code === 'architecture_violation'));
});

test('a large container warns about eight children and identifies isolated process children', () => {
  const input = fixture();
  const { nodes } = input.spec;
  for (let i = 1; i < 8; i++) {
    const id = 'area-' + i;
    nodes.system.children.push(id);
    nodes[id] = { role: i === 7 ? 'foundation' : 'process', name: id };
  }
  const { validation } = compileFractalModel(input);
  assert.equal(validation.ok, true);
  assert.deepEqual(validation.warnings.filter(warning => warning.code === 'cognitive_overload'),
    [{ code: 'cognitive_overload', nodeId: 'system', childCount: 8 }]);
  assert.equal(validation.warnings.filter(warning => warning.code === 'isolated_child').length, 6);
});

test('evidence reader rejects traversal, absolute paths and external symlinks including sibling paths', t => {
  const temporary = fs.mkdtempSync('/tmp/fractal-traversal-');
  t.after(() => fs.rmSync(temporary, { recursive: true, force: true }));
  const root = path.join(temporary, 'repo');
  const sibling = path.join(temporary, 'repo-other');
  fs.mkdirSync(root);
  fs.mkdirSync(sibling);
  const external = path.join(sibling, 'external.txt');
  fs.writeFileSync(external, 'outside');
  fs.symlinkSync(external, path.join(root, 'escape.txt'));
  fs.symlinkSync(sibling, path.join(root, 'escape'));
  for (const file of ['../repo-other/external.txt', external, 'escape.txt', 'escape/external.txt', '..\\secret']) {
    assert.throws(() => readEvidenceSnippet(root, file), /证据路径必须位于仓库内/);
  }
});

test('epistemic grounding resolves wildcard aliases, automatic SQL reads and runtime edges', () => {
  const input = fixture();
  const { area } = input.spec.nodes;
  area.children.push('mod:peer', 'warehouse');
  input.blueprints.push({ ...input.blueprints[0], moduleId: 'peer' });
  input.spec.nodes.warehouse = {
    role: 'store', name: 'Warehouse', dbBay: 'archive', inputs: [port('in:data')], outputs: [port('out:rows')],
  };
  area.links.push(
    { ...link('code', 'mod:widget', 'Result', 'mod:peer', 'Intake'), coveredEdges: ['widget->p*'] },
    { ...link('types', 'mod:peer', 'Result', 'mod:widget', 'Intake'), coveredEdges: ['peer->widget'] },
    { ...link('read', 'warehouse', 'out:rows', 'mod:widget', 'Intake'), medium: 'read' },
    { ...link('unobserved-read', 'warehouse', 'out:rows', 'mod:peer', 'Intake'), medium: 'read' },
    { ...link('write', 'mod:widget', 'Result', 'warehouse', 'in:data'), medium: 'write',
      coveredEdges: ['widget->pg:arch*', 'widget->db:bay:archive'] },
    { ...link('fn', 'mod:widget', 'Result', 'warehouse', 'in:data'), medium: 'fn',
      coveredEdges: ['widget->pg:archive'] },
    { ...link('debt', 'mod:peer', 'Result', 'mod:widget', 'Intake'), kind: 'debt' },
  );
  input.graph = {
    edges: [
      { from: 'widget', to: 'peer', runtimeCount: 3, typeOnlyCount: 5 },
      { from: 'peer', to: 'widget', runtimeCount: 0, typeOnlyCount: 4 },
    ],
    dbEdges: [
      { from: 'widget', to: 'pg:archive', level: 'bay', count: 8, readCount: 2, writeCount: 6, fnCount: 0 },
      { from: 'widget', to: 'public.rows', level: 'object', count: 8, writeCount: 8 },
      { from: 'peer', to: 'db:bay:archive', level: 'bay', count: 8, readCount: 0 },
    ],
  };
  const { nodes, validation } = compileFractalModel(input);
  assert.equal(validation.ok, true);
  const result = Object.fromEntries(nodes.area.links.map(link => [link.id, link.epistemic]));
  assert.deepEqual(result.code.evidenceEdges, [{ id: 'widget->peer', kind: 'code', count: 3 }]);
  assert.deepEqual(result.read.evidenceEdges, [{ id: 'widget->db:bay:archive', kind: 'db', count: 2 }]);
  assert.deepEqual(result.write.evidenceEdges, [{ id: 'widget->db:bay:archive', kind: 'db', count: 6 }]);
  assert.equal(result.fn.kind, 'INFERENCE');
  assert.match(result.fn.reason, /未观测到 fn/);
  assert.equal(result.types.kind, 'INFERENCE');
  assert.equal(result['unobserved-read'].kind, 'INFERENCE');
  assert.equal(result.debt.kind, 'DEBT');
  assert.equal(result.debt.confidence, 'medium');
  assert.deepEqual(result.debt.evidenceEdges, []);
});

test('files alone do not prove a station handoff, and only forward runtime imports or a shared file ground it', () => {
  const input = fixture();
  const blueprint = input.blueprints[0];
  blueprint.stations[0].evidenceFiles = ['src/first.mjs'];
  blueprint.stations.push({ ...blueprint.stations[0], id: 'next', order: 2, evidenceFiles: ['src/next.mjs'] });
  blueprint.flows[0].steps.push({ ...blueprint.flows[0].steps[0], stationId: 'next' });
  const interior = { nodes: [{ file: 'src/first.mjs' }, { file: 'src/next.mjs' }],
    edges: [{ from: 'src/next.mjs', to: 'src/first.mjs', typeOnly: false },
    { from: 'src/first.mjs', to: 'src/next.mjs', typeOnly: true }] };
  input.interiors = { widget: interior };
  const classify = () => compileFractalModel(input).nodes['mod:widget'].links[1].epistemic;
  assert.equal(classify().kind, 'INFERENCE');
  interior.edges[1].typeOnly = false;
  assert.deepEqual(classify().evidenceEdges, [{ kind: 'file', id: 'src/first.mjs->src/next.mjs', count: 1 }]);
  blueprint.stations[1].evidenceFiles = ['src/first.mjs'];
  assert.match(classify().reason, /同文件流转/);
  input.blueprintStatus = { modules: { widget: { stale: true,
    brokenEvidence: [{ stationId: 'next', file: 'src/first.mjs', reason: 'missing' }] } } };
  assert.equal(classify().kind, 'CONFLICT');
  assert.deepEqual(classify().evidenceEdges, []);
});

test('an observed architecture violation supersedes authored debt', () => {
  const input = fixture();
  input.spec.nodes.area.children.push('mod:peer');
  input.blueprints.push({ ...input.blueprints[0], moduleId: 'peer' });
  input.spec.nodes.area.links.push({ ...link('observed-debt', 'mod:widget', 'Result', 'mod:peer', 'Intake'), kind: 'debt' });
  input.graph = { edges: [{ from: 'widget', to: 'peer', runtimeCount: 4 }] };
  const epistemic = () => compileFractalModel(input).nodes.area.links.at(-1).epistemic;
  assert.equal(epistemic().kind, 'DEBT');
  assert.equal(epistemic().confidence, 'high');
  input.graph.violations = [{ edge: 'widget->peer', reason: 'Forbidden' }];
  assert.equal(epistemic().kind, 'CONFLICT');
  assert.match(epistemic().reason, /widget->peer/);
});

test('cognition counts a coupling touching both branches once and retains each other gap category', () => {
  const input = fixture();
  input.spec.nodes.system.children.push('other');
  input.spec.nodes.other = { role: 'process', name: 'Other', children: ['mod:peer', 'mod:spare'], links: [] };
  input.blueprints.push(...['peer', 'spare'].map(moduleId => ({ ...input.blueprints[0], moduleId })));
  input.spec.nodes.area.links[0].kind = 'debt';
  const edge = { from: 'widget', to: 'peer', runtimeCount: 1 };
  input.graph = { edges: [edge, { ...edge }], violations: [{ edge: 'widget->peer', reason: 'Forbidden' }] };
  input.blueprintStatus = { modules: {
    widget: { stale: true, brokenEvidence: [{ stationId: 'work', file: 'src/widget', reason: 'missing' }],
      uncoveredAddedFiles: ['src/new.mjs', 'src/new.mjs'] },
    spare: { uncoveredAddedFiles: ['src/new.mjs'] },
  } };
  const { nodes } = compileFractalModel(input);
  assert.deepEqual(nodes.system.cognition, {
    evidenceState: 'conflict', gapCount: 5, undeclaredCouplingCount: 1,
    factLinkCount: 0, inferenceLinkCount: 7, conflictLinkCount: 2, debtLinkCount: 1,
  });
  for (const id of ['area', 'other', 'mod:widget', 'mod:peer']) {
    assert.equal(nodes[id].cognition.undeclaredCouplingCount, 1);
    assert.equal(nodes[id].cognition.evidenceState, 'conflict');
  }
  assert.equal(nodes['mod:spare'].cognition.evidenceState, 'partial');
  assert.equal(nodes['st:spare:work'].cognition.evidenceState, 'verified');
});

test('custom concept patterns are projected and match owns and station invariants', () => {
  const input = fixture();
  input.spec.nodes.system.invariants = ['Root custody'];
  input.spec.nodes.area.owns = ['Local custody'];
  input.blueprints[0].stations[0].invariants = ['Station custody'];
  input.spec.concepts = [
    { id: 'contract-boundary', name: 'Custody', summary: 'Custody at each level.', pattern: /custody/gi },
    { id: 'single-node', name: 'Single match', summary: 'An isolated match.', pattern: 'Station custody' },
  ];
  const { concepts } = compileFractalModel(input);
  assert.deepEqual(concepts, [{
    id: 'contract-boundary', name: 'Custody', summary: 'Custody at each level.',
    nodeIds: ['system', 'area', 'st:widget:work'],
    enforcedNodeIds: ['system', 'st:widget:work'], mentionedNodeIds: ['area'],
    invariants: [
      { nodeId: 'system', nodeName: 'System', text: 'Root custody' },
      { nodeId: 'st:widget:work', nodeName: 'Work', text: 'Station custody' },
    ],
  }]);
});

test('explicit concepts resolve separator variants, deduplicate nodes and hydrate invariants without a pattern', () => {
  const spec = {
    rootId: 'system',
    nodes: {
      system: { name: 'System', role: 'system', children: ['mod:api-gw', 'mod:data_store'] },
      'mod:api-gw': { name: 'API Gateway', role: 'process' },
      'mod:data_store': { name: 'Data Store', role: 'store' },
    },
    concepts: [{
      id: 'request-boundary', name: 'Request boundary', summary: 'Requests pass through the gateway.',
      enforcedNodeIds: ['mod:api_gw', 'mod:api-gw'],
      mentionedNodeIds: ['mod:data-store', 'mod:data_store', 'mod:api_gw'],
      nodeIds: ['system', 'mod:data-store', 'mod:api-gw'],
      invariants: [{ nodeId: 'mod:api_gw', text: 'Validate before forwarding.' }],
    }],
  };

  const { concepts } = compileFractalModel({ spec });
  assert.deepEqual(concepts, [{
    id: 'request-boundary', name: 'Request boundary', summary: 'Requests pass through the gateway.',
    enforcedNodeIds: ['mod:api-gw'],
    mentionedNodeIds: ['mod:data_store', 'system'],
    nodeIds: ['mod:api-gw', 'mod:data_store', 'system'],
    invariants: [{ nodeId: 'mod:api-gw', nodeName: 'API Gateway', text: 'Validate before forwarding.' }],
  }]);
});

test('a cycle is bounded by visited port pairs and store leaves stop without a declared mapping', () => {
  const area = {
    id: 'area', inputs: [port('in:x')], outputs: [port('out:y'), port('out:unrelated')], links: [
      link('enter', '$self', 'in:x', 'a', 'in:a'),
      link('ab', 'a', 'out:a', 'b', 'in:b'),
      link('ba', 'b', 'out:b', 'a', 'in:a'),
      link('leave', 'b', 'out:b', '$self', 'out:y'),
      link('storage', 'b', 'out:b', 'storage', 'in:write'),
      link('unrelated', 'storage', 'out:read', '$self', 'out:unrelated'),
    ],
  };
  const station = id => ({ id, role: 'station', links: [], inputs: [port('in:' + id)], outputs: [port('out:' + id)] });
  const fixture = { nodes: { area, a: station('a'), b: station('b'),
    storage: { role: 'store', links: [], inputs: [port('in:write')], outputs: [port('out:read')] } } };
  const original = structuredClone(fixture);
  const forward = tracePortPath(fixture, 'area', 'in:x', 'forward', 20);
  assert.equal(forward.maxHop, 3);
  assert.deepEqual(forward.hops[2], {
    hop: 3, nodeIds: ['storage'], linkIds: ['ba', 'leave', 'storage'], terminalPorts: ['out:y'],
  });
  assert.deepEqual(forward.stoppedNodes.map(node => node.nodeId), ['storage']);
  const backward = tracePortPath(fixture, 'area', 'out:y', 'backward', 20);
  assert.deepEqual(backward.hops[2].terminalPorts, ['in:x']);
  assert.equal(tracePortPath(fixture, 'area', 'in:x', 'forward', 2).maxHop, 2);
  assert.equal(tracePortPath(fixture, 'area', 'in:x', 'forward', 0).maxHop, 0);
  assert.equal(tracePortPath(fixture, 'area', 'out:y').maxHop, 0);
  assert.equal(tracePortPath(area, 'in:x').maxHop, 1);
  assert.throws(() => tracePortPath(fixture, 'area', 'in:x', 'forward', -1), RangeError);
  assert.deepEqual(fixture, original);
});

test('evidence allowlist limits exact and directory paths without following unauthorized aliases', t => {
  const root = fs.mkdtempSync('/tmp/fractal-allowlist-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'evidence/nested'), { recursive: true });
  for (const file of ['ordinary.txt', 'evidence/source.mjs', 'evidence/nested/unsafe.txt', 'evidence/.env.local', 'evidence/identity.pem']) {
    fs.writeFileSync(path.join(root, file), 'fixture');
  }
  fs.symlinkSync('../ordinary.txt', path.join(root, 'evidence/alias.txt'));
  const input = fixture();
  input.blueprints[0].stations[0].evidenceFiles = ['evidence/'];
  const snapshot = compileFractalModel(input);
  const allowlist = buildEvidenceAllowlist(snapshot, {}, root);
  const read = file => readEvidenceSnippet(root, file, 1, 2, allowlist);
  assert.deepEqual(read('evidence').entries, ['source.mjs']);
  assert.equal(read('evidence/source.mjs').content, 'fixture');
  for (const file of ['ordinary.txt', 'evidence/nested', 'evidence/nested/unsafe.txt',
    'evidence/.env.local', 'evidence/identity.pem', 'evidence/alias.txt']) {
    assert.throws(() => read(file), { status: 403, message: '该文件不在架构证据清单中' });
  }
});

test('recursive traces follow only proven internal ports and retain canonical flow outputs', () => {
  const input = fixture();
  input.spec.nodes.system.summary = '授权';
  input.spec.nodes.area.invariants = ['授权'];
  const model = compileFractalModel(input);
  assert.deepEqual(model.concepts, []);
  assert.deepEqual(tracePortPath(model, 'system', 'in:root').hops.at(-1).terminalPorts, ['out:root']);
  assert.deepEqual(tracePortPath(model, 'system', 'out:root', 'backward').hops.at(-1).terminalPorts, ['in:root']);
  const module = model.nodes['mod:widget'];
  assert.deepEqual(module.links.find(link => link.id === module.flows[0].outputLinkId).to, { node: '$self', port: 'out:0' });
  input.blueprints[0].stations[0].outputs = [port('out:0'), port('out:other')];
  assert.deepEqual(tracePortPath(compileFractalModel(input), 'system', 'in:root').stoppedNodes.map(row => row.nodeId), ['area']);
});

test('object-only database projections ground only observed operations and count each site once', () => {
  const input = fixture(), area = input.spec.nodes.area;
  area.children.push('store');
  input.spec.nodes.store = { name: 'Store', role: 'store', dbBay: 'records', inputs: [port('in:db')] };
  area.links.push({ ...link('write', 'mod:widget', 'Result', 'store', 'in:db'), medium: 'write' });
  input.graph = { database: { objects: [{ name: 'records.items', kind: 'table', bay: 'records', definedIn: 'db.sql', definedLine: 4 }],
    objectLinks: [{ from: 'widget', to: 'records.items', counts: { read: 0, write: 2 } }] } };
  const model = compileFractalModel(input);
  assert.equal(model.nodes.area.links.at(-1).epistemic.kind, 'FACT');
  assert.equal(model.nodes.store.metrics.dbInitiated, null);
  assert.equal(model.nodes.store.metrics.dbReceived.write, 2);
  assert.equal(model.nodes.system.metrics.dbInitiated.write, 2);
  assert.deepEqual(model.searchIndex.dbObjects.map(obj => [obj.nodeId, obj.line]), [['store', 4]]);
});

test('an observed protocol grounds its own port contract independently of type-only imports on the same pair', () => {
  const input = fixture(), area = input.spec.nodes.area;
  area.children.push('mod:peer');
  input.blueprints.push({ ...input.blueprints[0], moduleId: 'peer' });
  for (const medium of ['http', 'import', 'queue']) {
    area.links.push({ ...link(medium, 'mod:widget', 'Result', 'mod:peer', 'Intake'), medium });
  }
  input.graph = { edges: [{ from: 'widget', to: 'peer', runtimeCount: 2, typeOnlyCount: 1, runtimeKinds: { http: 2 } }] };
  const labels = compileFractalModel(input).nodes.area.links.slice(-3).map(l => l.epistemic.kind);
  assert.deepEqual(labels, ['FACT', 'INFERENCE', 'INFERENCE']);
});
