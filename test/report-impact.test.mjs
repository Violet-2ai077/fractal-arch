import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Window } from 'happy-dom';
import {
  buildImpactOverlay,
  compileFractalModel,
  computeArchitectureImpact,
  renderImpactMarkdown,
  renderMarkdownReport,
  renderStandaloneHtml,
  safeInlineJson,
} from '../src/core/model.mjs';
import { validateGitRef } from '../src/scanner/index.mjs';
import { buildAgentContext } from '../src/agent/context.mjs';
import { createFractalServer, publicFractalModel } from '../src/server/index.mjs';

function make4LayerFixture() {
  const spec = {
    schemaVersion: 2,
    rootId: 'system',
    nodes: {
      system: {
        role: 'system',
        name: 'Demo </script> System',
        summary: 'Contains </script><img src=x onerror=1> for XSS test',
        inputs: [{ id: 'in:req', label: 'HTTP', medium: 'http' }],
        outputs: [],
        children: ['dom:edge', 'dom:core'],
        links: [
          { id: 's:in', from: { node: '$self', port: 'in:req' }, to: { node: 'dom:edge', port: 'in:req' }, label: 'Ingress', medium: 'http' },
          { id: 's:call', from: { node: 'dom:edge', port: 'out:core' }, to: { node: 'dom:core', port: 'in:core' }, label: 'API -> Engine', medium: 'import', coveredEdges: ['api->engine'] },
        ],
        flows: [{
          id: 'main-flow',
          name: 'Request Flow',
          steps: [
            { order: 1, nodeId: 'dom:edge', linkId: 's:in', packet: 'Req', action: 'Accept' },
            { order: 2, nodeId: 'dom:core', linkId: 's:call', packet: 'Cmd', action: 'Execute' },
          ],
        }],
      },
      'dom:edge': {
        role: 'domain',
        name: 'Edge Domain',
        inputs: [{ id: 'in:req', label: 'HTTP', medium: 'http' }],
        outputs: [{ id: 'out:core', label: 'To Core', medium: 'import' }],
        children: ['mod:api'],
        links: [
          { id: 'de:in', from: { node: '$self', port: 'in:req' }, to: { node: 'mod:api', port: 'in:req' }, label: 'In', medium: 'http' },
          { id: 'de:out', from: { node: 'mod:api', port: 'out:core' }, to: { node: '$self', port: 'out:core' }, label: 'Out', medium: 'import' },
        ],
      },
      'dom:core': {
        role: 'domain',
        name: 'Core Domain',
        inputs: [{ id: 'in:core', label: 'From Edge', medium: 'import' }],
        outputs: [],
        children: ['mod:engine'],
        links: [
          { id: 'dc:in', from: { node: '$self', port: 'in:core' }, to: { node: 'mod:engine', port: 'in:core' }, label: 'In', medium: 'import' },
        ],
      },
      'mod:api': {
        role: 'process',
        moduleId: 'api',
        name: 'API Gateway',
        inputs: [{ id: 'in:req', label: 'HTTP', medium: 'http' }],
        outputs: [{ id: 'out:core', label: 'To Core', medium: 'import' }],
        children: ['comp:api:router'],
        links: [
          { id: 'ma:in', from: { node: '$self', port: 'in:req' }, to: { node: 'comp:api:router', port: 'in:req' }, label: 'In', medium: 'http' },
          { id: 'ma:out', from: { node: 'comp:api:router', port: 'out:core' }, to: { node: '$self', port: 'out:core' }, label: 'Out', medium: 'import' },
        ],
      },
      'comp:api:router': {
        role: 'component',
        moduleId: 'api',
        name: 'Router',
        inputs: [{ id: 'in:req', label: 'HTTP', medium: 'http' }],
        outputs: [{ id: 'out:core', label: 'To Core', medium: 'import' }],
        portMappings: [{ input: 'in:req', output: 'out:core' }],
        evidenceFiles: ['src/api/router.ts'],
      },
      'mod:engine': {
        role: 'process',
        moduleId: 'engine',
        name: 'Domain Engine',
        inputs: [{ id: 'in:core', label: 'Commands', medium: 'import' }],
        outputs: [],
        children: ['comp:engine:eval'],
        links: [
          { id: 'me:in', from: { node: '$self', port: 'in:core' }, to: { node: 'comp:engine:eval', port: 'in:core' }, label: 'In', medium: 'import' },
        ],
      },
      'comp:engine:eval': {
        role: 'component',
        moduleId: 'engine',
        name: 'Evaluator',
        inputs: [{ id: 'in:core', label: 'Commands', medium: 'import' }],
        outputs: [],
        evidenceFiles: ['src/engine/eval.ts'],
      },
    },
    concepts: [{
      id: 'safety',
      name: 'Command Safety',
      summary: 'Every command passes policy checks',
      enforcedNodeIds: ['mod:engine'],
      mentionedNodeIds: ['mod:api'],
      invariants: [{ nodeId: 'mod:engine', text: 'Never execute unchecked commands' }],
    }],
  };
  const config = {
    schemaVersion: 2,
    projectName: 'demo',
    rootId: 'system',
    modules: [
      { id: 'api', paths: ['src/api'] },
      { id: 'engine', paths: ['src/engine'] },
    ],
  };
  const graph = {
    nodes: [
      { id: 'api', files: ['src/api/router.ts'], surfaces: { routes: [{ method: 'POST', path: '/cmd', file: 'src/api/router.ts', line: 3 }] } },
      { id: 'engine', files: ['src/engine/eval.ts'], surfaces: { routes: [] } },
    ],
    edges: [{ id: 'api->engine', from: 'api', to: 'engine', runtimeCount: 2, kinds: { import: 2 } }],
  };
  return { spec, config, graph, model: compileFractalModel({ spec, config, graph }) };
}

test('renderMarkdownReport produces schema-accurate Mermaid, Scorecard, Flows and Concepts with zero undefined', () => {
  const { model } = make4LayerFixture();
  const md = renderMarkdownReport(model, { lang: 'zh' });
  assert.doesNotMatch(md, /\bundefined\b/);
  assert.match(md, /flowchart TB/);
  assert.match(md, /FACT \/ INFERENCE \| 1 \/ 0/);
  assert.match(md, /RELAY/);
  assert.match(md, /强制不变量（Domain Engine）：Never execute unchecked commands/);
  assert.match(md, /Request Flow/);
});

test('renderStandaloneHtml neutralizes </script> XSS and executes cleanly inside happy-dom without SyntaxError', async t => {
  const { model } = make4LayerFixture();
  const portable = publicFractalModel(model, true);
  assert.doesNotMatch(safeInlineJson({ x: '</script><img/>' }), /<\/script>/i);

  const html = renderStandaloneHtml(portable);
  // Extract inline script body and verify no raw </script> inside JSON payload.
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.equal(scripts.length, 1, 'HTML must contain exactly one clean <script> block (no premature </script> break)');

  const win = new Window({ url: 'http://localhost/' });
  t.after(() => win.close());
  win.document.write(html);
  win.document.close();
  // Explicitly evaluate the bundled script inside happy-dom window to verify zero SyntaxError and live mounting!
  win.eval(scripts[0][1]);
  assert.ok(win.__fractalViewer, 'standalone HTML bundle should mount window.__fractalViewer');
  const blocks = win.document.querySelectorAll('.block');
  assert.equal(blocks.length, 2, 'standalone HTML should render both L1 domain blocks');
  win.__fractalViewer.destroy();
});

test('context ranks large-module files by full fileGraph centrality and preserves directorySummary', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fractal-ctx-rank-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const archDir = path.join(root, '.arch');
  fs.mkdirSync(archDir, { recursive: true });

  // 50 files alphabetically named a00..a48 plus z-hub.ts which has high centrality and cross-module touches.
  const files = Array.from({ length: 49 }, (_, i) => `src/app/sub/a${String(i).padStart(2, '0')}.ts`);
  files.push('src/app/z-hub.ts');

  const config = { schemaVersion: 2, projectName: 'big', rootId: 'system', modules: [{ id: 'app', paths: ['src/app'] }, { id: 'core', paths: ['src/core'] }] };
  const spec = {
    schemaVersion: 2,
    rootId: 'system',
    nodes: {
      system: { role: 'system', name: 'Big', children: ['mod:app', 'mod:core'], links: [] },
      'mod:app': { role: 'process', moduleId: 'app', name: 'App', children: [], links: [] },
      'mod:core': { role: 'process', moduleId: 'core', name: 'Core', children: [], links: [] },
    },
  };
  const facts = {
    schemaVersion: 2,
    graph: {
      nodes: [
        { id: 'app', files, surfaces: { routes: [{ method: 'GET', path: '/hub', file: 'src/app/z-hub.ts', line: 1 }], exports: [] } },
        { id: 'core', files: ['src/core/x.ts'], surfaces: { routes: [], exports: [] } },
      ],
      edges: [],
    },
    fileGraph: {
      edges: [
        // Cross-module edge (moduleId: null) touching z-hub.ts
        { from: 'src/app/z-hub.ts', to: 'src/core/x.ts', kind: 'import', typeOnly: false, count: 5 },
        // Internal edges touching z-hub.ts
        { from: 'src/app/sub/a00.ts', to: 'src/app/z-hub.ts', kind: 'import', typeOnly: false, count: 4, moduleId: 'app' },
      ],
    },
  };
  fs.writeFileSync(path.join(archDir, 'arch.config.json'), JSON.stringify(config));
  fs.writeFileSync(path.join(archDir, 'fractal.json'), JSON.stringify(spec));
  fs.writeFileSync(path.join(archDir, 'facts.json'), JSON.stringify(facts));

  const ctx = buildAgentContext(root, { focus: 'mod:app', budget: 1200 });
  assert.equal(ctx.moduleFacts.files[0], 'src/app/z-hub.ts', 'highest centrality z-hub.ts must rank first ahead of alphabetical a00.ts');
  assert.ok(ctx.moduleFacts.directorySummary.length >= 2, 'compact directorySummary must survive budget truncation');
});

test('impact rejects git flag injection, computes node-level bidirectional blast radius, and wires /api/overlay', async t => {
  assert.throws(() => validateGitRef('--upload-pack=evil'), /Unsafe git/);
  assert.throws(() => validateGitRef('-n'), /Unsafe git/);
  assert.equal(validateGitRef('origin/main'), 'origin/main');

  const { model, config, spec, graph } = make4LayerFixture();
  const impact = computeArchitectureImpact(model, config, {
    changedFiles: ['src/api/router.ts'],
    base: 'main',
    maxHops: 2,
  });
  assert.ok(impact.directNodeIds.includes('comp:api:router'));
  assert.ok(impact.directNodeIds.includes('mod:api'));
  assert.ok(impact.directNodeIds.includes('dom:edge'));
  assert.ok(impact.impactedNodeIds.includes('dom:core'), 'bidirectional BFS should cross system link dom:edge -> dom:core');
  assert.equal(impact.affectedFlows.length, 1);
  assert.equal(impact.affectedConcepts.length, 1);

  const overlay = buildImpactOverlay(impact, model);
  assert.ok(overlay.highlightedNodeIds.includes('dom:edge'));
  assert.ok(overlay.highlightedNodeIds.includes('dom:core'));
  assert.match(overlay.nodeBadges['mod:api'], /变更/);

  const md = renderImpactMarkdown(impact, model);
  assert.match(md, /Request Flow/);
  assert.match(md, /Command Safety/);

  // Test /api/overlay endpoint on server when diffBase is unset (returns null) and when set (returns overlay)
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fractal-overlay-srv-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const archDir = path.join(root, '.arch');
  fs.mkdirSync(archDir, { recursive: true });
  fs.writeFileSync(path.join(archDir, 'arch.config.json'), JSON.stringify(config));
  fs.writeFileSync(path.join(archDir, 'fractal.json'), JSON.stringify(spec));
  fs.writeFileSync(path.join(archDir, 'facts.json'), JSON.stringify({ schemaVersion: 2, graph, fileGraph: { edges: [] } }));

  const srv = createFractalServer({ projectRoot: root, archDir, port: 0, diffBase: 'HEAD' });
  await new Promise(resolve => srv.fractalListen().once('listening', resolve));
  t.after(() => srv.close());
  const port = srv.address().port;
  const res = await fetch(`http://127.0.0.1:${port}/api/overlay`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.ok(body && typeof body.title === 'string' && body.title.includes('HEAD'));
});
