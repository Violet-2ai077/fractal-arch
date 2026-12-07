import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { scaffoldFractalSpec } from '../src/core/scaffold.mjs';
import { compileFractalModel, loadFractalModel, tracePortPath } from '../src/core/model.mjs';
import { scanProject } from '../src/scanner/index.mjs';

test('scaffold caps L2 clusters at 7, converges ports, and derives portMappings only on L2 leaves', () => {
  const dirs = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
  const files = dirs.map(d => `svc/${d}/index.ts`);
  files.push('svc/a/helper.ts', 'svc/a/isolated.ts');
  const graph = {
    nodes: [
      { id: 'svc', files, surfaces: { routes: [{ method: 'GET', path: '/items', file: 'svc/a/index.ts', line: 1 }] } },
      { id: 'downstream', files: ['down/main.ts'], surfaces: { routes: [] } },
    ],
    edges: [{
      id: 'svc->downstream', from: 'svc', to: 'downstream', kind: 'import', runtimeCount: 2, kinds: { import: 2 },
      samples: [
        { from: 'svc/a/helper.ts', to: 'down/main.ts', kind: 'import' },
        { from: 'svc/a/isolated.ts', to: 'down/main.ts', kind: 'import' },
      ],
    }],
  };
  const fileGraph = {
    edges: [
      { from: 'svc/a/index.ts', to: 'svc/a/helper.ts', kind: 'import', typeOnly: false, count: 1, moduleId: 'svc' },
      { from: 'svc/a/index.ts', to: 'svc/b/index.ts', kind: 'import', typeOnly: false, count: 2, moduleId: 'svc' },
      { from: 'svc/b/index.ts', to: 'svc/a/index.ts', kind: 'import', typeOnly: false, count: 1, moduleId: 'svc' },
    ],
  };
  const config = {
    schemaVersion: 2,
    projectName: 'demo',
    rootId: 'system',
    modules: [
      { id: 'svc', paths: ['svc'] },
      { id: 'downstream', paths: ['down'] },
    ],
  };
  const spec = scaffoldFractalSpec({ graph, fileGraph, config });
  const modSvc = spec.nodes['mod:svc'];
  assert.ok(modSvc.children.length <= 7);
  assert.equal(modSvc.portMappings, undefined, 'L1 module containers must never carry static portMappings');

  const compA = spec.nodes['comp:svc:a'];
  assert.ok(compA.portMappings?.length > 0, 'L2 leaf should derive portMappings via internal BFS');
  // Port convergence: a -> b has count 2 but only one internal link between comp:svc:a and comp:svc:b.
  const aToB = modSvc.links.filter(l => l.from.node === 'comp:svc:a' && l.to.node === 'comp:svc:b');
  const bToA = modSvc.links.filter(l => l.from.node === 'comp:svc:b' && l.to.node === 'comp:svc:a');
  assert.equal(aToB.length, 1);
  assert.equal(bToA.length, 1);

  const model = compileFractalModel({ spec, config, graph, fileGraph });
  assert.equal(model.validation.ok, true);
  assert.equal(model.validation.warnings.some(w => w.code === 'cognitive_overload'), false);
  // Internal links between comp:svc:a and comp:svc:b must be FACT grounded!
  const compiledAToB = model.nodes['mod:svc'].links.find(l => l.from.node === 'comp:svc:a' && l.to.node === 'comp:svc:b');
  assert.equal(compiledAToB.epistemic.kind, 'FACT');
});

test('no-AI scan --init on fractal-arch itself discovers bin/core/scanner/server/viewer (excluding test) with multi-hop FACT IOAYN', async t => {
  const repoRoot = fileURLToPath(new URL('../', import.meta.url));
  const tempArch = fs.mkdtempSync(path.join(os.tmpdir(), 'fractal-self-scan-'));
  t.after(() => fs.rmSync(tempArch, { recursive: true, force: true }));

  const result = await scanProject(repoRoot, { archDir: tempArch, init: true });
  const moduleIds = result.config.modules.map(m => m.id).sort();
  assert.deepEqual(moduleIds, ['agent', 'bin', 'core', 'scanner', 'server', 'viewer']);
  assert.ok(result.config.exclude.some(e => (typeof e === 'string' ? e : e.path) === 'test'));
  assert.deepEqual(result.unmappedTerritories, []);

  const model = loadFractalModel(tempArch, { projectRoot: repoRoot });
  assert.equal(model.validation.ok, true);

  // Verify L1 modules have non-empty L2 children and zero static portMappings on L1 containers.
  for (const modId of moduleIds) {
    const modNode = model.nodes['mod:' + modId];
    assert.ok(modNode, 'missing mod:' + modId);
    assert.ok(modNode.children.length >= 1, `mod:${modId} should have L2 children`);
    assert.deepEqual(modNode.portMappings, [], `L1 mod:${modId} must not have static portMappings`);
  }

  // Verify IOAYN tracePortPath runs multi-hop from bin entry through scanner/server/core!
  const trace = tracePortPath(model, model.rootId, 'in:bin', 'forward', 6);
  assert.ok(trace.maxHop >= 2, `expected multi-hop trace from in:bin, got ${trace.maxHop}`);
  const reachedNodes = new Set(trace.hops.flatMap(h => h.nodeIds));
  assert.ok(reachedNodes.has('mod:bin'));
  assert.ok(reachedNodes.has('mod:core'));
  assert.ok(reachedNodes.has('mod:scanner'));

  // Verify real FACT links exist both at L0 and inside L1 modules (e.g. mod:core / mod:scanner).
  const rootFacts = model.nodes[model.rootId].links.filter(l => l.epistemic.kind === 'FACT');
  assert.ok(rootFacts.length >= 4);
  const scannerInternalFacts = model.nodes['mod:scanner'].links.filter(l => l.epistemic.kind === 'FACT');
  assert.ok(scannerInternalFacts.length >= 1, 'expected FACT internal links inside mod:scanner');
  const coreInternalFacts = model.nodes['mod:core'].links.filter(l => l.epistemic.kind === 'FACT');
  assert.ok(coreInternalFacts.length >= 1, 'expected FACT internal links inside mod:core');
});
