import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  buildEvidenceAllowlist,
  compileFractalModel,
  readEvidenceSnippet,
} from '../src/core/model.mjs';
import { layoutLevel } from '../src/core/layout.mjs';
import { scaffoldFractalSpec } from '../src/core/scaffold.mjs';

test('two-pass top-down RELAY propagation works across 4-layer system -> domain -> module -> component and purifies factRatio', () => {
  const spec = {
    schemaVersion: 2,
    rootId: 'system',
    nodes: {
      system: {
        role: 'system',
        name: 'System',
        inputs: [{ id: 'in:http', label: 'HTTP Ingress', medium: 'http' }],
        outputs: [],
        children: ['dom:edge', 'dom:core'],
        links: [
          { id: 's:in', from: { node: '$self', port: 'in:http' }, to: { node: 'dom:edge', port: 'in:http' }, label: 'HTTP', medium: 'http' },
          { id: 's:fact', from: { node: 'dom:edge', port: 'out:call' }, to: { node: 'dom:core', port: 'in:api' }, label: 'Edge -> Core', medium: 'import', coveredEdges: ['api->engine'] },
          { id: 's:inf', from: { node: 'dom:edge', port: 'out:rpc' }, to: { node: 'dom:core', port: 'in:rpc' }, label: 'Unverified RPC', medium: 'http' },
        ],
      },
      'dom:edge': {
        role: 'domain',
        name: 'Edge Domain',
        inputs: [{ id: 'in:http', label: 'HTTP', medium: 'http' }],
        outputs: [
          { id: 'out:call', label: 'Call Core', medium: 'import' },
          { id: 'out:rpc', label: 'RPC Core', medium: 'http' },
        ],
        children: ['mod:api'],
        links: [
          { id: 'de:in', from: { node: '$self', port: 'in:http' }, to: { node: 'mod:api', port: 'in:http' }, label: 'HTTP', medium: 'http' },
          { id: 'de:out1', from: { node: 'mod:api', port: 'out:call' }, to: { node: '$self', port: 'out:call' }, label: 'Call', medium: 'import' },
          { id: 'de:out2', from: { node: 'mod:api', port: 'out:rpc' }, to: { node: '$self', port: 'out:rpc' }, label: 'RPC', medium: 'http' },
        ],
      },
      'dom:core': {
        role: 'domain',
        name: 'Core Domain',
        inputs: [
          { id: 'in:api', label: 'API', medium: 'import' },
          { id: 'in:rpc', label: 'RPC', medium: 'http' },
        ],
        outputs: [],
        children: ['mod:engine'],
        links: [
          { id: 'dc:in1', from: { node: '$self', port: 'in:api' }, to: { node: 'mod:engine', port: 'in:api' }, label: 'API', medium: 'import' },
          { id: 'dc:in2', from: { node: '$self', port: 'in:rpc' }, to: { node: 'mod:engine', port: 'in:rpc' }, label: 'RPC', medium: 'http' },
        ],
      },
      'mod:api': {
        role: 'process',
        moduleId: 'api',
        name: 'API',
        inputs: [{ id: 'in:http', label: 'HTTP', medium: 'http' }],
        outputs: [
          { id: 'out:call', label: 'Call', medium: 'import' },
          { id: 'out:rpc', label: 'RPC', medium: 'http' },
        ],
        children: ['comp:api:handler'],
        links: [
          { id: 'ma:in', from: { node: '$self', port: 'in:http' }, to: { node: 'comp:api:handler', port: 'in:http' }, label: 'HTTP', medium: 'http' },
          { id: 'ma:out1', from: { node: 'comp:api:handler', port: 'out:call' }, to: { node: '$self', port: 'out:call' }, label: 'Call', medium: 'import' },
          { id: 'ma:out2', from: { node: 'comp:api:handler', port: 'out:rpc' }, to: { node: '$self', port: 'out:rpc' }, label: 'RPC', medium: 'http' },
        ],
      },
      'comp:api:handler': {
        role: 'component',
        moduleId: 'api',
        name: 'Handler',
        inputs: [{ id: 'in:http', label: 'HTTP', medium: 'http' }],
        outputs: [
          { id: 'out:call', label: 'Call', medium: 'import' },
          { id: 'out:rpc', label: 'RPC', medium: 'http' },
        ],
        evidenceFiles: ['src/api/server.ts'],
      },
      'mod:engine': {
        role: 'process',
        moduleId: 'engine',
        name: 'Engine',
        inputs: [
          { id: 'in:api', label: 'API', medium: 'import' },
          { id: 'in:rpc', label: 'RPC', medium: 'http' },
        ],
        outputs: [],
        children: ['comp:engine:core'],
        links: [
          { id: 'me:in1', from: { node: '$self', port: 'in:api' }, to: { node: 'comp:engine:core', port: 'in:api' }, label: 'API', medium: 'import' },
          { id: 'me:in2', from: { node: '$self', port: 'in:rpc' }, to: { node: 'comp:engine:core', port: 'in:rpc' }, label: 'RPC', medium: 'http' },
        ],
      },
      'comp:engine:core': {
        role: 'component',
        moduleId: 'engine',
        name: 'Core',
        inputs: [
          { id: 'in:api', label: 'API', medium: 'import' },
          { id: 'in:rpc', label: 'RPC', medium: 'http' },
        ],
        outputs: [],
        evidenceFiles: ['src/engine/core.ts'],
      },
    },
  };

  const graph = {
    nodes: [
      { id: 'api', files: ['src/api/server.ts'], surfaces: { routes: [{ method: 'GET', path: '/health', file: 'src/api/server.ts', line: 5 }] } },
      { id: 'engine', files: ['src/engine/core.ts'], surfaces: { routes: [] } },
    ],
    edges: [{
      id: 'api->engine',
      from: 'api',
      to: 'engine',
      runtimeCount: 3,
      kinds: { import: 3 },
      samples: [{ from: 'src/api/server.ts', to: 'src/engine/core.ts', line: 2, kind: 'import' }],
    }],
  };
  const config = {
    schemaVersion: 2,
    projectName: 'relay-4layer',
    rootId: 'system',
    modules: [
      { id: 'api', paths: ['src/api'] },
      { id: 'engine', paths: ['src/engine'] },
    ],
  };

  const model = compileFractalModel({ spec, config, graph });
  assert.equal(model.validation.ok, true);

  // Root HTTP ingress -> dom:edge -> mod:api must ground via descendant module routes across 4 layers.
  assert.equal(model.nodes.system.links.find(l => l.id === 's:in').epistemic.kind, 'RELAY');
  assert.equal(model.nodes.system.links.find(l => l.id === 's:in').epistemic.grounded, true);
  assert.equal(model.nodes['dom:edge'].links.find(l => l.id === 'de:in').epistemic.kind, 'RELAY');
  assert.equal(model.nodes['dom:edge'].links.find(l => l.id === 'de:in').epistemic.grounded, true);
  assert.equal(model.nodes['mod:api'].links.find(l => l.id === 'ma:in').epistemic.grounded, true);

  // FACT propagates top-down: system(FACT) -> dom:core(RELAY grounded) -> mod:engine(RELAY grounded).
  assert.equal(model.nodes.system.links.find(l => l.id === 's:fact').epistemic.kind, 'FACT');
  assert.equal(model.nodes['dom:core'].links.find(l => l.id === 'dc:in1').epistemic.kind, 'RELAY');
  assert.equal(model.nodes['dom:core'].links.find(l => l.id === 'dc:in1').epistemic.grounded, true);
  assert.equal(model.nodes['mod:engine'].links.find(l => l.id === 'me:in1').epistemic.kind, 'RELAY');
  assert.equal(model.nodes['mod:engine'].links.find(l => l.id === 'me:in1').epistemic.grounded, true);

  // Unverified INFERENCE propagates as RELAY grounded: false.
  assert.equal(model.nodes.system.links.find(l => l.id === 's:inf').epistemic.kind, 'INFERENCE');
  assert.equal(model.nodes['dom:core'].links.find(l => l.id === 'dc:in2').epistemic.kind, 'RELAY');
  assert.equal(model.nodes['dom:core'].links.find(l => l.id === 'dc:in2').epistemic.grounded, false);
  assert.equal(model.nodes['mod:engine'].links.find(l => l.id === 'me:in2').epistemic.grounded, false);

  // Denominator purity: only peer links (1 FACT + 1 INFERENCE) count toward factRatio = 0.5, NOT RELAY!
  assert.equal(model.validation.epistemicSummary.FACT, 1);
  assert.equal(model.validation.epistemicSummary.INFERENCE, 1);
  assert.equal(model.validation.epistemicSummary.RELAY, 11);
  assert.equal(model.validation.epistemicSummary.factRatio, 0.5);
  assert.equal(model.nodes.system.cognition.relayLinkCount, 11);

  // Bundled RELAY links in layoutLevel stay RELAY and do not regress to INFERENCE.
  const layout = layoutLevel(model, 'mod:engine', { bundled: true });
  for (const l of layout.links) {
    assert.equal(l.epistemic.kind, 'RELAY');
  }
});

test('evidence allowlist permits file-kind evidence edges and samples without 403', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fractal-file-allow-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'src/mod'), { recursive: true });
  fs.writeFileSync(path.join(root, 'src/mod/a.ts'), 'import "./b.ts";\nexport const a = 1;\n');
  fs.writeFileSync(path.join(root, 'src/mod/b.ts'), 'export const b = 2;\n');

  const spec = {
    schemaVersion: 2,
    rootId: 'system',
    nodes: {
      system: { role: 'system', name: 'Sys', children: ['mod:m'], links: [] },
      'mod:m': {
        role: 'process',
        moduleId: 'm',
        name: 'M',
        children: ['comp:m:a', 'comp:m:b'],
        links: [
          { id: 'ab', from: { node: 'comp:m:a', port: 'out' }, to: { node: 'comp:m:b', port: 'in' }, medium: 'import', label: 'A -> B' },
        ],
      },
      'comp:m:a': { role: 'component', moduleId: 'm', name: 'A', outputs: [{ id: 'out', label: 'Out', medium: 'import' }], evidenceFiles: ['src/mod/a.ts'] },
      'comp:m:b': { role: 'component', moduleId: 'm', name: 'B', inputs: [{ id: 'in', label: 'In', medium: 'import' }], evidenceFiles: ['src/mod/b.ts'] },
    },
  };
  // Deliberately clear evidenceFiles after compile simulation? No: test deep nested file edge outside evidenceFiles list!
  const fileGraph = {
    edges: [{ from: 'src/mod/a.ts', to: 'src/mod/b.ts', kind: 'import', typeOnly: false, line: 1, count: 1, moduleId: 'm' }],
  };
  const model = compileFractalModel({
    spec,
    config: { modules: [{ id: 'm', paths: ['src/mod'] }] },
    graph: { nodes: [{ id: 'm', files: ['src/mod/a.ts', 'src/mod/b.ts'] }], edges: [] },
    fileGraph,
    projectRoot: root,
  });
  const ab = model.nodes['mod:m'].links.find(l => l.id === 'ab');
  assert.equal(ab.epistemic.kind, 'FACT');
  assert.deepEqual(ab.epistemic.evidenceEdges[0].samples, [{ from: 'src/mod/a.ts', to: 'src/mod/b.ts', line: 1 }]);

  // Even if node.evidenceFiles were truncated, file-kind evidenceEdges allowlist permits reading the files.
  model.nodes['comp:m:a'].evidenceFiles = [];
  model.nodes['comp:m:b'].evidenceFiles = [];
  const allowlist = buildEvidenceAllowlist(model, {}, root);
  const snippet = readEvidenceSnippet(root, 'src/mod/a.ts', 1, 2, allowlist);
  assert.equal(snippet.kind, 'file');
  assert.match(snippet.content, /import "\.\/b\.ts"/);
});

test('scaffold capability Fan-In collapses multi-caller ports into one reusable capability port with union anchors', () => {
  const graph = {
    nodes: [
      { id: 'c1', files: ['src/c1/index.ts'], surfaces: { routes: [] } },
      { id: 'c2', files: ['src/c2/index.ts'], surfaces: { routes: [] } },
      { id: 'c3', files: ['src/c3/index.ts'], surfaces: { routes: [] } },
      { id: 'core', files: ['src/core/a.ts', 'src/core/b.ts'], surfaces: { routes: [] } },
    ],
    edges: [
      { id: 'c1->core', from: 'c1', to: 'core', runtimeCount: 2, kinds: { import: 2 }, samples: [{ from: 'src/c1/index.ts', to: 'src/core/a.ts', kind: 'import' }] },
      { id: 'c2->core', from: 'c2', to: 'core', runtimeCount: 3, kinds: { import: 3 }, samples: [{ from: 'src/c2/index.ts', to: 'src/core/a.ts', kind: 'import' }] },
      { id: 'c3->core', from: 'c3', to: 'core', runtimeCount: 1, kinds: { import: 1 }, samples: [{ from: 'src/c3/index.ts', to: 'src/core/a.ts', kind: 'import' }] },
    ],
  };
  const config = {
    schemaVersion: 2,
    projectName: 'fan-in',
    rootId: 'system',
    modules: [
      { id: 'c1', paths: ['src/c1'] },
      { id: 'c2', paths: ['src/c2'] },
      { id: 'c3', paths: ['src/c3'] },
      { id: 'core', paths: ['src/core'] },
    ],
  };

  const spec = scaffoldFractalSpec({ graph, config });
  // 3 callers all targeting core/a.ts (import) collapse into 1 capability input port on mod:core!
  assert.equal(spec.nodes['mod:core'].inputs.length, 1);
  assert.equal(spec.nodes['mod:core'].links.filter(l => l.from.node === '$self').length, 1);

  const model = compileFractalModel({ spec, config, graph });
  assert.equal(model.validation.ok, true);
  assert.equal(model.validation.errors.length, 0);
  assert.equal(model.validation.epistemicSummary.FACT, 3);
  assert.equal(model.validation.epistemicSummary.INFERENCE, 0);
  assert.equal(model.validation.epistemicSummary.factRatio, 1);
});
