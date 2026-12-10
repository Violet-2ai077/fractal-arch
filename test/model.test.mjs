import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import {
  buildEvidenceAllowlist,
  compileFractalModel,
  hasStrictFailures,
  isInternalNode,
  isInternalRole,
  isModuleContainer,
  loadFractalModel,
  readEvidenceSnippet,
  tracePortPath,
} from '../src/core/model.mjs';
import { tempDir, trySymlink } from './helpers/platform.mjs';

const port = (id, label = id, medium = 'contract') => ({ id, medium, label });
const link = (id, fromNode, fromPort, toNode, toPort, extra = {}) => ({
  id, label: id, medium: 'contract', kind: 'primary',
  from: { node: fromNode, port: fromPort },
  to: { node: toNode, port: toPort },
  ...extra,
});

function makeModuleSpec(moduleId, { role = 'process', stationFiles = [`src/${moduleId}/work.mjs`] } = {}) {
  const modId = 'mod:' + moduleId;
  const stId = 'st:' + moduleId + ':work';
  return {
    [modId]: {
      name: moduleId[0].toUpperCase() + moduleId.slice(1),
      role,
      moduleId,
      summary: 'Transform a packet.',
      why: 'One owner.',
      inputs: [port('in:0', 'Intake')],
      outputs: [port('out:0', 'Result')],
      children: [stId],
      links: [
        link('step:1', '$self', 'in:0', stId, 'in:0'),
        link('step:2', stId, 'out:0', '$self', 'out:0'),
      ],
      flows: [{
        id: 'work',
        name: 'Work',
        summary: 'Complete the request.',
        steps: [{ order: 1, nodeId: stId, linkId: 'step:1', packet: 'Packet', action: 'Transform' }],
        outputLinkId: 'step:2',
        evidenceFiles: stationFiles,
      }],
      evidenceFiles: stationFiles,
    },
    [stId]: {
      name: 'Work',
      role: 'station',
      stage: 'process',
      summary: 'Transform.',
      why: 'One operation.',
      inputs: [port('in:0', 'Packet')],
      outputs: [port('out:0', 'Result')],
      evidenceFiles: stationFiles,
    },
  };
}

// Default 4-layer fixture (L0 system -> L1 domain -> L2 module -> L3 station)
function fixture4Layer() {
  return {
    spec: {
      schemaVersion: 2,
      rootId: 'system',
      nodes: {
        system: {
          name: 'System', role: 'system',
          inputs: [port('in:root')], outputs: [port('out:root')],
          children: ['domain:area'],
          links: [
            link('in', '$self', 'in:root', 'domain:area', 'in:area'),
            link('out', 'domain:area', 'out:area', '$self', 'out:root'),
          ],
        },
        'domain:area': {
          name: 'Area', role: 'domain',
          inputs: [port('in:area')], outputs: [port('out:area')],
          children: ['mod:widget'],
          links: [
            link('in', '$self', 'in:area', 'mod:widget', 'Intake'),
            link('out', 'mod:widget', 'out:0', '$self', 'out:area'),
          ],
        },
        ...makeModuleSpec('widget'),
      },
    },
    config: { schemaVersion: 2, modules: [{ id: 'widget', paths: ['src/widget'] }] },
  };
}

// Default 3-layer fixture (L0 system -> L1 module -> L2 component/station)
function fixture3Layer() {
  return {
    spec: {
      schemaVersion: 2,
      rootId: 'system',
      nodes: {
        system: {
          name: 'System', role: 'system',
          inputs: [port('in:root')], outputs: [port('out:root')],
          children: ['mod:widget'],
          links: [
            link('in', '$self', 'in:root', 'mod:widget', 'in:0'),
            link('out', 'mod:widget', 'out:0', '$self', 'out:root'),
          ],
        },
        ...makeModuleSpec('widget'),
      },
    },
    config: { schemaVersion: 2, modules: [{ id: 'widget', paths: ['src/widget'] }] },
  };
}

test('schema JSON files are valid and declare Schema v2 roles including domain', () => {
  const cfgSchema = JSON.parse(fs.readFileSync(new URL('../schemas/arch.config.schema.json', import.meta.url), 'utf8'));
  const fractalSchema = JSON.parse(fs.readFileSync(new URL('../schemas/fractal.schema.json', import.meta.url), 'utf8'));
  assert.equal(cfgSchema.properties.schemaVersion.const, 2);
  assert.equal(fractalSchema.properties.schemaVersion.const, 2);
  assert.ok(fractalSchema.$defs.role.enum.includes('domain'));
  assert.ok(fractalSchema.$defs.role.enum.includes('component'));
  assert.equal(isInternalRole('station'), true);
  assert.equal(isInternalRole('component'), true);
  assert.equal(isInternalRole('domain'), false);
  assert.equal(isModuleContainer({ moduleId: 'api', role: 'process' }), true);
  assert.equal(isModuleContainer({ moduleId: 'api', role: 'component' }), false);
  assert.equal(isInternalNode({ role: 'component' }), true);
});

test('loader reads Schema v2 facts.json + arch.config.json + fractal.json cleanly', t => {
  const temporary = tempDir(t, 'fractal-loader-');
  const { spec, config } = fixture3Layer();
  const facts = {
    schemaVersion: 2,
    graph: { nodes: [{ id: 'widget', files: ['src/widget/work.mjs'] }], edges: [] },
    fileGraph: { edges: [] },
    diff: { status: 'clean', dirtyModules: [] },
    evidenceStatus: { modules: {}, nodes: {} },
    unmappedTerritories: [],
  };
  fs.writeFileSync(path.join(temporary, 'fractal.json'), JSON.stringify(spec));
  fs.writeFileSync(path.join(temporary, 'arch.config.json'), JSON.stringify(config));
  fs.writeFileSync(path.join(temporary, 'facts.json'), JSON.stringify(facts));
  const snapshot = loadFractalModel(temporary);
  assert.equal(snapshot.validation.ok, true);
  assert.equal(snapshot.schemaVersion, 2);
  assert.equal(Object.hasOwn(snapshot, 'delta'), false);
  assert.equal(snapshot.nodes['st:widget:work'].moduleId, 'widget');
});

test('3-layer and 4-layer models both ground internal links to FACT via fileGraph.edges', () => {
  for (const make of [fixture3Layer, fixture4Layer]) {
    const input = make();
    const mod = input.spec.nodes['mod:widget'];
    mod.children = ['comp:widget:a', 'comp:widget:b'];
    mod.links = [
      link('l1', '$self', 'in:0', 'comp:widget:a', 'in:0'),
      link('l2', 'comp:widget:a', 'out:0', 'comp:widget:b', 'in:0'),
      link('l3', 'comp:widget:b', 'out:0', '$self', 'out:0'),
    ];
    mod.flows = [];
    delete input.spec.nodes['st:widget:work'];
    input.spec.nodes['comp:widget:a'] = {
      name: 'A', role: 'component', inputs: [port('in:0')], outputs: [port('out:0')],
      evidenceFiles: ['src/widget/a.mjs'],
    };
    input.spec.nodes['comp:widget:b'] = {
      name: 'B', role: 'component', inputs: [port('in:0')], outputs: [port('out:0')],
      evidenceFiles: ['src/widget/b.mjs'],
    };
    input.facts = {
      graph: { nodes: [{ id: 'widget', files: ['src/widget/a.mjs', 'src/widget/b.mjs'] }], edges: [] },
      fileGraph: { edges: [{ from: 'src/widget/a.mjs', to: 'src/widget/b.mjs', kind: 'import', typeOnly: false, count: 1, line: 1, moduleId: 'widget' }] },
    };
    const model = compileFractalModel(input);
    assert.equal(model.validation.ok, true);
    const handoff = model.nodes['mod:widget'].links.find(l => l.id === 'l2');
    assert.equal(handoff.epistemic.kind, 'FACT');
    assert.deepEqual(handoff.epistemic.evidenceEdges, [{
      id: 'src/widget/a.mjs->src/widget/b.mjs',
      kind: 'file',
      count: 1,
      samples: [{ from: 'src/widget/a.mjs', to: 'src/widget/b.mjs', line: 1 }],
    }]);
    assert.ok(model.validation.epistemicSummary.FACT >= 1);
    assert.ok(model.validation.epistemicSummary.factRatio > 0);
  }
});

test('missing boundary input/output wiring and unconnected domain/module ports fail conservation', () => {
  const input = fixture4Layer();
  input.spec.nodes.system.links = [];
  const { validation } = compileFractalModel(input);
  assert.equal(validation.ok, false);
  for (const [code, portId] of [['port_conservation_input', 'in:root'], ['port_conservation_output', 'out:root']]) {
    assert.ok(validation.errors.some(error => error.code === code && error.nodeId === 'system' && error.portId === portId));
  }
  assert.ok(validation.errors.some(error => error.code === 'unconnected_child_port' && error.nodeId === 'domain:area'));

  // In 4-layer model, an unconnected L2 module port must also error while an internal L3 station port may stay local.
  const input2 = fixture4Layer();
  input2.spec.nodes['mod:widget'].outputs.push(port('out:extra'));
  input2.spec.nodes['mod:widget'].links.push(link('extra-out', 'st:widget:work', 'out:0', '$self', 'out:extra'));
  input2.spec.nodes['st:widget:work'].inputs.push(port('in:local'));
  const v2 = compileFractalModel(input2).validation;
  assert.ok(v2.errors.some(e => e.code === 'unconnected_child_port' && e.nodeId === 'mod:widget' && e.portId === 'out:extra'));
  assert.ok(!v2.errors.some(e => e.code === 'unconnected_child_port' && e.nodeId === 'st:widget:work'));
});

test('leaf store module with paths: [] defaults dbBay to moduleId and needs no internal links', () => {
  const input = fixture3Layer();
  input.config.modules.push({ id: 'postgres', role: 'store', paths: [] });
  input.spec.nodes.system.children.push('mod:postgres');
  input.spec.nodes['mod:postgres'] = {
    name: 'Postgres', role: 'store', moduleId: 'postgres',
    inputs: [port('in:write', 'Write', 'write')], outputs: [], children: [], links: [],
  };
  input.spec.nodes.system.links.push(
    link('w', 'mod:widget', 'out:0', 'mod:postgres', 'in:write', { medium: 'write' }),
  );
  input.facts = {
    graph: {
      nodes: [{ id: 'widget', files: ['src/widget/work.mjs'] }, { id: 'postgres', files: [] }],
      edges: [],
      dbEdges: [{ from: 'widget', to: 'db:bay:postgres', level: 'bay', count: 3, writeCount: 3 }],
    },
  };
  const model = compileFractalModel(input);
  assert.equal(model.validation.ok, true);
  assert.equal(model.nodes['mod:postgres'].dbBay, 'postgres');
  assert.equal(model.nodes.system.links.find(l => l.id === 'w').epistemic.kind, 'FACT');
});

test('dangling and wrong-direction ports, indirect child references and self loops are errors', () => {
  const input = fixture4Layer();
  const area = input.spec.nodes['domain:area'];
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
  const input = fixture4Layer();
  input.config.modules.push({ id: 'missing', paths: ['src/missing'] });
  input.spec.nodes['domain:area'].inputs.push(port('in:area'));
  input.spec.nodes['domain:area'].flows = [{ id: 'bad-flow', name: 'Bad', steps: [{ order: 1, nodeId: 'system', linkId: 'missing-link' }] }];
  const { validation } = compileFractalModel(input);
  for (const code of ['duplicate_port_id', 'unmapped_module', 'invalid_flow_node', 'invalid_flow_link']) {
    assert.ok(validation.errors.some(error => error.code === code), code);
  }
});

test('overbroad coveredEdges warn and cannot mask undeclared_coupling or fake FACT', () => {
  const input = fixture3Layer();
  Object.assign(input.spec.nodes, makeModuleSpec('peer'));
  input.config.modules.push({ id: 'peer', paths: ['src/peer'] });
  input.spec.nodes.system.children.push('mod:peer');
  input.spec.nodes.system.links.push(
    link('wild', 'mod:widget', 'out:0', 'mod:peer', 'in:0', { coveredEdges: ['*->*', '*'] }),
    link('peer-out', 'mod:peer', 'out:0', '$self', 'out:root'),
  );
  input.facts = {
    graph: {
      edges: [
        { from: 'widget', to: 'peer', runtimeCount: 1 },
        { from: 'peer', to: 'widget', runtimeCount: 2 },
      ],
    },
  };
  const { validation } = compileFractalModel(input);
  assert.equal(validation.ok, true);
  assert.equal(validation.warnings.filter(w => w.code === 'overbroad_covered_edge').length, 2);
  assert.ok(validation.warnings.some(w => w.code === 'undeclared_coupling' && w.from === 'peer' && w.to === 'widget'));
  assert.equal(hasStrictFailures(validation), true);
});

test('cross_module_evidence, unmapped_territory, and stale_evidence warnings trigger strict failure', () => {
  const input = fixture3Layer();
  Object.assign(input.spec.nodes, makeModuleSpec('peer'));
  input.config.modules.push({ id: 'peer', paths: ['src/peer'] });
  input.spec.nodes.system.children.push('mod:peer');
  input.spec.nodes.system.links.push(
    link('wp', 'mod:widget', 'out:0', 'mod:peer', 'in:0'),
    link('peer-out', 'mod:peer', 'out:0', '$self', 'out:root'),
  );
  input.spec.nodes['st:widget:work'].evidenceFiles.push('src/peer/work.mjs');
  input.facts = {
    graph: { edges: [{ from: 'widget', to: 'peer', runtimeCount: 1 }] },
    evidenceStatus: { modules: { widget: { stale: true, brokenEvidence: [] } } },
    unmappedTerritories: [{ path: 'scripts', trackedSourceFiles: 4, sampleFiles: ['scripts/run.mjs'] }],
  };
  const { validation } = compileFractalModel(input);
  assert.equal(validation.ok, true);
  assert.ok(validation.warnings.some(w => w.code === 'cross_module_evidence' && w.nodeId === 'st:widget:work' && w.ownerModuleId === 'peer'));
  assert.ok(validation.warnings.some(w => w.code === 'stale_evidence' && w.moduleId === 'widget'));
  assert.ok(validation.warnings.some(w => w.code === 'unmapped_territory' && w.path === 'scripts'));
  assert.equal(hasStrictFailures(validation), true);
});

test('an exact module endpoint or a scoped covered edge pattern explains a runtime dependency', () => {
  const input = fixture4Layer();
  Object.assign(input.spec.nodes, makeModuleSpec('peer'));
  input.config.modules.push({ id: 'peer', paths: ['src/peer'] });
  input.spec.nodes['domain:area'].children.push('mod:peer');
  input.spec.nodes['domain:area'].links.push(
    link('exact', 'mod:widget', 'Result', 'mod:peer', 'Intake', { coveredEdges: ['peer->external-*'] }),
    link('peer-out', 'mod:peer', 'out:0', '$self', 'out:area'),
  );
  input.graph = {
    edges: [
      { from: 'widget', to: 'peer', runtimeCount: 1 },
      { from: 'peer', to: 'external-a', runtimeCount: 1 },
      { from: 'peer', to: 'widget', runtimeCount: 1 },
    ],
  };
  const { validation } = compileFractalModel(input);
  assert.equal(validation.ok, true);
  assert.deepEqual(
    validation.warnings.map(({ code, from, to }) => [code, from, to]),
    [['undeclared_coupling', 'peer', 'widget']],
  );
});

test('a route visible on the registrar is deduplicated when its defining module has a capped sample', () => {
  const input = fixture4Layer();
  Object.assign(input.spec.nodes, makeModuleSpec('registrar'));
  input.config.modules.push({ id: 'registrar', paths: ['src/registrar'] });
  input.spec.nodes['domain:area'].children.push('mod:registrar');
  const route = (routePath, line) => ({ method: 'GET', path: routePath, line, file: 'src/widget/routes.mjs' });
  input.graph = {
    nodes: [
      { id: 'widget', fileCount: 1, files: ['src/widget/routes.mjs'], surfaces: { routeCount: 3, routes: [route('/alpha', 20)] } },
      {
        id: 'registrar', fileCount: 1, files: ['src/registrar.mjs'], surfaces: {
          routeCount: 1, routes: [{ ...route('/beta', 30), registeredIn: 'src/registrar.mjs' }],
        },
      },
    ],
  };
  const { nodes } = compileFractalModel(input);
  assert.equal(nodes['mod:widget'].metrics.routeCount, 3);
  assert.equal(nodes.system.metrics.routeCount, 3);
  assert.deepEqual(nodes.system.metrics.routes.map(r => r.path), ['/alpha', '/beta']);
});

test('dirty station, stale evidence and violations roll up with descending state precedence', () => {
  const input = fixture4Layer();
  const compile = () => compileFractalModel(input);
  assert.equal(compile().nodes.system.status.state, 'clean');
  input.diff = { dirtyModules: ['widget'], status: 'changed' };
  input.graph = { nodes: [{ id: 'widget', fileCount: 1, files: ['src/widget/work.mjs'], dirtyFiles: ['src/widget/work.mjs'] }] };
  input.evidenceStatus = { modules: { widget: { dirtyStations: ['st:widget:work'], affectedFlows: ['work'] } } };
  const changed = compile();
  assert.equal(changed.nodes.system.status.state, 'changed');
  assert.equal(changed.nodes['domain:area'].status.state, 'changed');
  assert.equal(changed.nodes['st:widget:work'].status.state, 'changed');
  assert.equal(changed.nodes.system.metrics.dirtyFileCount, 1);
  assert.equal(changed.nodes.system.metrics.fileCount, 1);
  assert.deepEqual(changed.nodes.system.status.affectedFlows, ['mod:widget/work']);

  const brokenEvidence = { nodeId: 'st:widget:work', file: 'src/widget/work.mjs', reason: 'renamed', renamedTo: 'src/widget/new.mjs' };
  Object.assign(input.evidenceStatus.modules.widget, { stale: true, brokenEvidence: [brokenEvidence] });
  const stale = compile();
  assert.equal(stale.nodes.system.status.state, 'stale');
  assert.equal(stale.nodes['mod:widget'].status.state, 'stale');
  assert.deepEqual(stale.nodes.system.status.brokenEvidence, [brokenEvidence]);
  assert.ok(stale.validation.warnings.some(warning => warning.code === 'broken_evidence'));
  assert.ok(stale.validation.warnings.some(warning => warning.code === 'stale_evidence'));

  input.graph.violations = [{ edge: 'widget->other', reason: 'Forbidden' }];
  const violation = compile();
  assert.equal(violation.nodes.system.status.state, 'violation');
  assert.equal(violation.nodes['domain:area'].status.state, 'violation');
  assert.equal(violation.nodes.system.status.stale, true);
  assert.equal(violation.nodes.system.status.dirty, true);
  assert.deepEqual(violation.nodes.system.status.violations, input.graph.violations);
  assert.ok(violation.validation.warnings.some(warning => warning.code === 'architecture_violation'));
});

test('a large container warns about eight children and identifies isolated process children', () => {
  const input = fixture4Layer();
  const { nodes } = input.spec;
  for (let i = 1; i < 8; i++) {
    const id = 'area-' + i;
    nodes.system.children.push(id);
    nodes[id] = { role: i === 7 ? 'foundation' : 'process', name: id };
  }
  const { validation } = compileFractalModel(input);
  assert.equal(validation.ok, true);
  assert.deepEqual(
    validation.warnings.filter(warning => warning.code === 'cognitive_overload'),
    [{ code: 'cognitive_overload', nodeId: 'system', childCount: 8 }],
  );
  assert.equal(validation.warnings.filter(warning => warning.code === 'isolated_child').length, 6);
  assert.equal(hasStrictFailures(validation), false);
});

test('evidence reader rejects traversal, absolute paths and external symlinks including sibling paths', t => {
  const temporary = tempDir(t, 'fractal-traversal-');
  const root = path.join(temporary, 'repo');
  const sibling = path.join(temporary, 'repo-other');
  fs.mkdirSync(root);
  fs.mkdirSync(sibling);
  const external = path.join(sibling, 'external.txt');
  fs.writeFileSync(external, 'outside');
  for (const file of ['../repo-other/external.txt', external, '..\\secret']) {
    assert.throws(() => readEvidenceSnippet(root, file), /证据路径必须位于仓库内/);
  }
  const fileAlias = trySymlink(external, path.join(root, 'escape.txt'));
  const dirAlias = trySymlink(sibling, path.join(root, 'escape'), 'junction');
  const aliased = [...(fileAlias ? ['escape.txt'] : []), ...(dirAlias ? ['escape/external.txt'] : [])];
  if (!aliased.length) t.diagnostic('symlink privilege unavailable; skipping filesystem alias escape assertions');
  for (const file of aliased) {
    assert.throws(() => readEvidenceSnippet(root, file), /证据路径必须位于仓库内/);
  }
});

test('epistemic grounding resolves wildcard aliases, automatic SQL reads and runtime edges', () => {
  const input = fixture4Layer();
  const area = input.spec.nodes['domain:area'];
  Object.assign(input.spec.nodes, makeModuleSpec('peer'));
  input.config.modules.push({ id: 'peer', paths: ['src/peer'] });
  area.children.push('mod:peer', 'warehouse');
  input.spec.nodes.warehouse = {
    role: 'store', name: 'Warehouse', dbBay: 'archive',
    inputs: [port('in:data')], outputs: [port('out:rows')],
  };
  area.links.push(
    link('code', 'mod:widget', 'Result', 'mod:peer', 'Intake', { coveredEdges: ['widget->p*'] }),
    link('types', 'mod:peer', 'Result', 'mod:widget', 'Intake', { coveredEdges: ['peer->widget'] }),
    link('read', 'warehouse', 'out:rows', 'mod:widget', 'Intake', { medium: 'read' }),
    link('unobserved-read', 'warehouse', 'out:rows', 'mod:peer', 'Intake', { medium: 'read' }),
    link('write', 'mod:widget', 'Result', 'warehouse', 'in:data', {
      medium: 'write', coveredEdges: ['widget->db:bay:arch*', 'widget->db:bay:archive'],
    }),
    link('fn', 'mod:widget', 'Result', 'warehouse', 'in:data', {
      medium: 'fn', coveredEdges: ['widget->db:bay:archive'],
    }),
    link('debt', 'mod:peer', 'Result', 'mod:widget', 'Intake', { kind: 'debt' }),
  );
  input.graph = {
    edges: [
      { from: 'widget', to: 'peer', runtimeCount: 3, typeOnlyCount: 5 },
      { from: 'peer', to: 'widget', runtimeCount: 0, typeOnlyCount: 4 },
    ],
    dbEdges: [
      { from: 'widget', to: 'db:bay:archive', level: 'bay', count: 8, readCount: 2, writeCount: 6, fnCount: 0 },
      { from: 'widget', to: 'public.rows', level: 'object', count: 8, writeCount: 8 },
      { from: 'peer', to: 'db:bay:archive', level: 'bay', count: 8, readCount: 0 },
    ],
  };
  const { nodes, validation } = compileFractalModel(input);
  assert.equal(validation.ok, true);
  const result = Object.fromEntries(nodes['domain:area'].links.map(l => [l.id, l.epistemic]));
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
  const input = fixture4Layer();
  const mod = input.spec.nodes['mod:widget'];
  mod.children = ['st:widget:first', 'st:widget:next'];
  mod.links = [
    link('step:1', '$self', 'in:0', 'st:widget:first', 'in:0'),
    link('step:2', 'st:widget:first', 'out:0', 'st:widget:next', 'in:0'),
    link('step:3', 'st:widget:next', 'out:0', '$self', 'out:0'),
  ];
  mod.flows = [];
  delete input.spec.nodes['st:widget:work'];
  input.spec.nodes['st:widget:first'] = {
    name: 'First', role: 'station', inputs: [port('in:0')], outputs: [port('out:0')], evidenceFiles: ['src/first.mjs'],
  };
  input.spec.nodes['st:widget:next'] = {
    name: 'Next', role: 'station', inputs: [port('in:0')], outputs: [port('out:0')], evidenceFiles: ['src/next.mjs'],
  };
  const fileEdges = [
    { from: 'src/next.mjs', to: 'src/first.mjs', typeOnly: false, moduleId: 'widget' },
    { from: 'src/first.mjs', to: 'src/next.mjs', typeOnly: true, moduleId: 'widget' },
  ];
  input.graph = { nodes: [{ id: 'widget', files: ['src/first.mjs', 'src/next.mjs'] }] };
  input.fileGraph = { edges: fileEdges };
  const classify = () => compileFractalModel(input).nodes['mod:widget'].links[1].epistemic;
  assert.equal(classify().kind, 'INFERENCE');
  fileEdges[1].typeOnly = false;
  assert.deepEqual(classify().evidenceEdges, [{ kind: 'file', id: 'src/first.mjs->src/next.mjs', count: 1 }]);
  input.spec.nodes['st:widget:next'].evidenceFiles = ['src/first.mjs'];
  assert.match(classify().reason, /同文件流转/);
  input.evidenceStatus = {
    modules: {
      widget: { stale: true, brokenEvidence: [{ nodeId: 'st:widget:next', file: 'src/first.mjs', reason: 'missing' }] },
    },
  };
  assert.equal(classify().kind, 'CONFLICT');
  assert.deepEqual(classify().evidenceEdges, []);
});

test('an observed architecture violation supersedes authored debt', () => {
  const input = fixture4Layer();
  Object.assign(input.spec.nodes, makeModuleSpec('peer'));
  input.config.modules.push({ id: 'peer', paths: ['src/peer'] });
  input.spec.nodes['domain:area'].children.push('mod:peer');
  input.spec.nodes['domain:area'].links.push(link('observed-debt', 'mod:widget', 'Result', 'mod:peer', 'Intake', { kind: 'debt' }));
  input.graph = { edges: [{ from: 'widget', to: 'peer', runtimeCount: 4 }] };
  const epistemic = () => compileFractalModel(input).nodes['domain:area'].links.at(-1).epistemic;
  assert.equal(epistemic().kind, 'DEBT');
  assert.equal(epistemic().confidence, 'high');
  input.graph.violations = [{ edge: 'widget->peer', reason: 'Forbidden' }];
  assert.equal(epistemic().kind, 'CONFLICT');
  assert.match(epistemic().reason, /widget->peer/);
});

test('cognition counts a coupling touching both branches once and retains each other gap category', () => {
  const input = fixture4Layer();
  Object.assign(input.spec.nodes, makeModuleSpec('peer'), makeModuleSpec('spare'));
  input.config.modules.push({ id: 'peer', paths: ['src/peer'] }, { id: 'spare', paths: ['src/spare'] });
  input.spec.nodes.system.children.push('other');
  input.spec.nodes.other = { role: 'domain', name: 'Other', children: ['mod:peer', 'mod:spare'], links: [] };
  input.spec.nodes['domain:area'].links[0].kind = 'debt';
  const edge = { from: 'widget', to: 'peer', runtimeCount: 1 };
  input.graph = { edges: [edge, { ...edge }], violations: [{ edge: 'widget->peer', reason: 'Forbidden' }] };
  input.evidenceStatus = {
    modules: {
      widget: {
        stale: true,
        brokenEvidence: [{ nodeId: 'st:widget:work', file: 'src/widget', reason: 'missing' }],
        uncoveredAddedFiles: ['src/new.mjs', 'src/new.mjs'],
      },
      spare: { uncoveredAddedFiles: ['src/new.mjs'] },
    },
  };
  const { nodes } = compileFractalModel(input);
  assert.deepEqual(nodes.system.cognition, {
    evidenceState: 'conflict', gapCount: 5, undeclaredCouplingCount: 1,
    factLinkCount: 0, inferenceLinkCount: 0, conflictLinkCount: 2, debtLinkCount: 1, relayLinkCount: 7,
  });
  for (const id of ['domain:area', 'other', 'mod:widget', 'mod:peer']) {
    assert.equal(nodes[id].cognition.undeclaredCouplingCount, 1);
    assert.equal(nodes[id].cognition.evidenceState, 'conflict');
  }
  assert.equal(nodes['mod:spare'].cognition.evidenceState, 'partial');
  assert.equal(nodes['st:spare:work'].cognition.evidenceState, 'verified');
});

test('custom concept patterns are projected and match owns and station invariants', () => {
  const input = fixture4Layer();
  input.spec.nodes.system.invariants = ['Root custody'];
  input.spec.nodes['domain:area'].owns = ['Local custody'];
  input.spec.nodes['st:widget:work'].invariants = ['Station custody'];
  input.spec.concepts = [
    { id: 'contract-boundary', name: 'Custody', summary: 'Custody at each level.', pattern: /custody/gi },
    { id: 'single-node', name: 'Single match', summary: 'An isolated match.', pattern: 'Station custody' },
  ];
  const { concepts } = compileFractalModel(input);
  assert.deepEqual(concepts, [{
    id: 'contract-boundary', name: 'Custody', summary: 'Custody at each level.',
    nodeIds: ['system', 'domain:area', 'st:widget:work'],
    enforcedNodeIds: ['system', 'st:widget:work'], mentionedNodeIds: ['domain:area'],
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
  const station = (id, role = 'station') => ({ id, role, links: [], inputs: [port('in:' + id)], outputs: [port('out:' + id)] });
  const model = {
    nodes: {
      area,
      a: station('a', 'station'),
      b: station('b', 'component'),
      storage: { role: 'store', links: [], inputs: [port('in:write')], outputs: [port('out:read')] },
    },
  };
  const original = structuredClone(model);
  const forward = tracePortPath(model, 'area', 'in:x', 'forward', 20);
  assert.equal(forward.maxHop, 3);
  assert.deepEqual(forward.hops[2], {
    hop: 3, nodeIds: ['storage'], linkIds: ['ba', 'leave', 'storage'], terminalPorts: ['out:y'],
  });
  assert.deepEqual(forward.stoppedNodes.map(node => node.nodeId), ['storage']);
  const backward = tracePortPath(model, 'area', 'out:y', 'backward', 20);
  assert.deepEqual(backward.hops[2].terminalPorts, ['in:x']);
  assert.equal(tracePortPath(model, 'area', 'in:x', 'forward', 2).maxHop, 2);
  assert.equal(tracePortPath(model, 'area', 'in:x', 'forward', 0).maxHop, 0);
  assert.equal(tracePortPath(model, 'area', 'out:y').maxHop, 0);
  assert.equal(tracePortPath(area, 'in:x').maxHop, 1);
  assert.throws(() => tracePortPath(model, 'area', 'in:x', 'forward', -1), RangeError);
  assert.deepEqual(model, original);
});

test('evidence allowlist limits exact and directory paths without following unauthorized aliases', t => {
  const root = tempDir(t, 'fractal-allowlist-');
  fs.mkdirSync(path.join(root, 'evidence/nested'), { recursive: true });
  for (const file of ['ordinary.txt', 'evidence/source.mjs', 'evidence/nested/unsafe.txt', 'evidence/.env.local', 'evidence/identity.pem']) {
    fs.writeFileSync(path.join(root, file), 'fixture');
  }
  const aliased = trySymlink('../ordinary.txt', path.join(root, 'evidence/alias.txt'));
  const input = fixture4Layer();
  input.spec.nodes['st:widget:work'].evidenceFiles = ['evidence/'];
  const snapshot = compileFractalModel(input);
  const allowlist = buildEvidenceAllowlist(snapshot, {}, root);
  const read = file => readEvidenceSnippet(root, file, 1, 2, allowlist);
  assert.deepEqual(read('evidence').entries, ['source.mjs']);
  assert.equal(read('evidence/source.mjs').content, 'fixture');
  const denied = ['ordinary.txt', 'evidence/nested', 'evidence/nested/unsafe.txt',
    'evidence/.env.local', 'evidence/identity.pem'];
  if (aliased) denied.push('evidence/alias.txt');
  else t.diagnostic('symlink privilege unavailable; skipping aliased evidence assertion');
  for (const file of denied) {
    assert.throws(() => read(file), { status: 403, message: '该文件不在架构证据清单中' });
  }
});

test('recursive traces follow only proven internal ports and retain canonical flow outputs', () => {
  const input = fixture4Layer();
  input.spec.nodes.system.summary = '授权';
  input.spec.nodes['domain:area'].invariants = ['授权'];
  const model = compileFractalModel(input);
  assert.deepEqual(model.concepts, []);
  assert.deepEqual(tracePortPath(model, 'system', 'in:root').hops.at(-1).terminalPorts, ['out:root']);
  assert.deepEqual(tracePortPath(model, 'system', 'out:root', 'backward').hops.at(-1).terminalPorts, ['in:root']);
  const moduleNode = model.nodes['mod:widget'];
  assert.deepEqual(moduleNode.links.find(l => l.id === moduleNode.flows[0].outputLinkId).to, { node: '$self', port: 'out:0' });
  input.spec.nodes['st:widget:work'].outputs = [port('out:0'), port('out:other')];
  assert.deepEqual(tracePortPath(compileFractalModel(input), 'system', 'in:root').stoppedNodes.map(row => row.nodeId), ['domain:area']);
});

test('object-only database projections ground only observed operations and count each site once', () => {
  const input = fixture4Layer();
  const area = input.spec.nodes['domain:area'];
  area.children.push('store');
  input.spec.nodes.store = { name: 'Store', role: 'store', dbBay: 'records', inputs: [port('in:db')] };
  area.links.push(link('write', 'mod:widget', 'Result', 'store', 'in:db', { medium: 'write' }));
  input.graph = {
    database: {
      objects: [{ name: 'records.items', kind: 'table', bay: 'records', definedIn: 'db.sql', definedLine: 4 }],
      objectLinks: [{ from: 'widget', to: 'records.items', counts: { read: 0, write: 2 } }],
    },
  };
  const model = compileFractalModel(input);
  assert.equal(model.nodes['domain:area'].links.at(-1).epistemic.kind, 'FACT');
  assert.equal(model.nodes.store.metrics.dbInitiated, null);
  assert.equal(model.nodes.store.metrics.dbReceived.write, 2);
  assert.equal(model.nodes.system.metrics.dbInitiated.write, 2);
  assert.deepEqual(model.searchIndex.dbObjects.map(obj => [obj.nodeId, obj.line]), [['store', 4]]);
});

test('an observed protocol grounds its own port contract independently of type-only imports on the same pair', () => {
  const input = fixture4Layer();
  const area = input.spec.nodes['domain:area'];
  Object.assign(input.spec.nodes, makeModuleSpec('peer'));
  input.config.modules.push({ id: 'peer', paths: ['src/peer'] });
  area.children.push('mod:peer');
  for (const medium of ['http', 'import', 'queue']) {
    area.links.push(link(medium, 'mod:widget', 'Result', 'mod:peer', 'Intake', { medium }));
  }
  input.graph = { edges: [{ from: 'widget', to: 'peer', runtimeCount: 2, typeOnlyCount: 1, runtimeKinds: { http: 2 } }] };
  const labels = compileFractalModel(input).nodes['domain:area'].links.slice(-3).map(l => l.epistemic.kind);
  assert.deepEqual(labels, ['FACT', 'INFERENCE', 'INFERENCE']);
});
