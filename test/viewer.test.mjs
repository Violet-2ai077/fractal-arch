import assert from 'node:assert/strict';
import test from 'node:test';
import { Window } from 'happy-dom';
import { compileFractalModel } from '../src/core/model.mjs';

function setupDom(t) {
  const win = new Window({ url: 'http://localhost/' });
  const prev = {
    window: globalThis.window,
    document: globalThis.document,
    requestAnimationFrame: globalThis.requestAnimationFrame,
    cancelAnimationFrame: globalThis.cancelAnimationFrame,
  };
  globalThis.window = win;
  globalThis.document = win.document;
  globalThis.requestAnimationFrame = cb => setTimeout(cb, 0);
  globalThis.cancelAnimationFrame = id => clearTimeout(id);
  t.after(() => {
    globalThis.window = prev.window;
    globalThis.document = prev.document;
    globalThis.requestAnimationFrame = prev.requestAnimationFrame;
    globalThis.cancelAnimationFrame = prev.cancelAnimationFrame;
    win.close();
  });
  return win;
}

function sampleModel() {
  const spec = {
    schemaVersion: 2,
    rootId: 'system',
    scaffolded: false,
    nodes: {
      system: {
        name: 'Sample System',
        role: 'system',
        summary: 'Root summary',
        inputs: [{ id: 'in:req', label: 'HTTP Request', medium: 'http' }],
        outputs: [{ id: 'out:res', label: 'HTTP Response', medium: 'http' }],
        children: ['domain:core', 'mod:db'],
        links: [
          { id: 'l1', from: { node: '$self', port: 'in:req' }, to: { node: 'domain:core', port: 'in:0' }, label: 'Ingress', medium: 'http', kind: 'primary' },
          { id: 'l2', from: { node: 'domain:core', port: 'out:db' }, to: { node: 'mod:db', port: 'in:write' }, label: 'Persist', medium: 'write', kind: 'primary' },
          { id: 'l3', from: { node: 'domain:core', port: 'out:0' }, to: { node: '$self', port: 'out:res' }, label: 'Egress', medium: 'http', kind: 'primary' },
        ],
      },
      'domain:core': {
        name: 'Core Domain',
        role: 'domain',
        summary: 'Business domain',
        inputs: [{ id: 'in:0', label: 'Req', medium: 'http' }],
        outputs: [
          { id: 'out:db', label: 'Write', medium: 'write' },
          { id: 'out:0', label: 'Resp', medium: 'http' },
        ],
        children: ['mod:api'],
        links: [
          { id: 'd1', from: { node: '$self', port: 'in:0' }, to: { node: 'mod:api', port: 'in:0' }, label: 'Route', medium: 'http', kind: 'primary' },
          { id: 'd2', from: { node: 'mod:api', port: 'out:db' }, to: { node: '$self', port: 'out:db' }, label: 'Save', medium: 'write', kind: 'primary' },
          { id: 'd3', from: { node: 'mod:api', port: 'out:0' }, to: { node: '$self', port: 'out:0' }, label: 'Reply', medium: 'http', kind: 'primary' },
        ],
      },
      'mod:api': {
        name: 'API Service',
        role: 'process',
        moduleId: 'api',
        inputs: [{ id: 'in:0', label: 'Req', medium: 'http' }],
        outputs: [
          { id: 'out:db', label: 'Write', medium: 'write' },
          { id: 'out:0', label: 'Resp', medium: 'http' },
        ],
        children: ['comp:api:handler'],
        links: [
          { id: 'a1', from: { node: '$self', port: 'in:0' }, to: { node: 'comp:api:handler', port: 'in:0' }, label: 'In', medium: 'http', kind: 'primary' },
          { id: 'a2', from: { node: 'comp:api:handler', port: 'out:db' }, to: { node: '$self', port: 'out:db' }, label: 'DB', medium: 'write', kind: 'primary' },
          { id: 'a3', from: { node: 'comp:api:handler', port: 'out:0' }, to: { node: '$self', port: 'out:0' }, label: 'Out', medium: 'http', kind: 'primary' },
        ],
        evidenceFiles: ['src/api/handler.ts'],
      },
      'comp:api:handler': {
        name: 'Handler',
        role: 'component',
        inputs: [{ id: 'in:0', label: 'In', medium: 'http' }],
        outputs: [
          { id: 'out:db', label: 'DB', medium: 'write' },
          { id: 'out:0', label: 'Out', medium: 'http' },
        ],
        portMappings: [{ input: 'in:0', output: 'out:0' }, { input: 'in:0', output: 'out:db' }],
        evidenceFiles: ['src/api/handler.ts'],
      },
      'mod:db': {
        name: 'Postgres',
        role: 'store',
        moduleId: 'db',
        inputs: [{ id: 'in:write', label: 'Write', medium: 'write' }],
        outputs: [],
        children: [],
        links: [],
      },
    },
  };
  const model = compileFractalModel({
    spec,
    config: { schemaVersion: 2, modules: [{ id: 'api', paths: ['src/api'] }, { id: 'db', role: 'store', paths: [] }] },
    graph: {
      nodes: [{ id: 'api', files: ['src/api/handler.ts'] }, { id: 'db', files: [] }],
      edges: [],
      database: {
        objects: [{ name: 'external_audit_log', kind: 'table', bay: null, definedIn: 'sql/ext.sql', definedLine: 1 }],
        objectLinks: [],
      },
    },
  });
  return model;
}

test('dual viewer instances on the same page have zero global HTML id collisions and isolated state', async t => {
  setupDom(t);
  const { mountFractalViewer } = await import('../src/viewer/embed.js');
  const hostA = document.createElement('div');
  const hostB = document.createElement('div');
  document.body.append(hostA, hostB);

  const modelA = sampleModel();
  const modelB = sampleModel();
  modelB.nodes.system.name = 'Second System';

  const navA = [];
  const navB = [];
  const selA = [];
  const viewerA = mountFractalViewer(hostA, { model: modelA, theme: 'light', onNavigate: id => navA.push(id), onSelectNode: n => selA.push(n.id) });
  const viewerB = mountFractalViewer(hostB, { model: modelB, theme: 'dark', onNavigate: id => navB.push(id) });

  // Zero HTML elements should carry global `id` attributes; only SVG defs carry unique instance-prefixed IDs.
  const allIds = [...document.querySelectorAll('[id]')].map(el => ({ tag: el.tagName.toLowerCase(), id: el.getAttribute('id') }));
  assert.ok(allIds.every(item => ['marker', 'clippath'].includes(item.tag)), 'Only SVG marker/clipPath defs may have IDs: ' + JSON.stringify(allIds));
  const uniqueIds = new Set(allIds.map(i => i.id));
  assert.equal(uniqueIds.size, allIds.length, 'All SVG def IDs must be globally unique across instances');

  // Verify independent themes and navigation state.
  assert.equal(hostA.querySelector('.fractal-root').classList.contains('dark'), false);
  assert.equal(hostB.querySelector('.fractal-root').classList.contains('dark'), true);

  viewerA.navigate('domain:core');
  assert.equal(navA.at(-1), 'domain:core');
  assert.equal(navB.length, 0);
  assert.equal(hostA.querySelector('[data-role="brand-name"]').textContent, 'Sample System');
  assert.equal(hostB.querySelector('[data-role="brand-name"]').textContent, 'Second System');

  // Verify domain role rendering & host Controller API backward compatibility.
  viewerB.selectNode('domain:core');
  assert.ok(hostB.querySelector('.block-domain'), 'domain role card should render with .block-domain');
  assert.equal(viewerA.isFullscreen(), false);
  viewerA.toggleFullscreen();
  assert.equal(viewerA.isFullscreen(), true);
  assert.equal(viewerB.isFullscreen(), false);
  viewerA.setFullscreen(false);
  assert.equal(viewerA.isFullscreen(), false);

  viewerA.destroy();
  viewerB.destroy();
  assert.equal(hostA.children.length, 0);
  assert.equal(hostB.children.length, 0);
});

test('overlay.nodeBadges does not collide with footer enter link, and external SQL search (nodeId: null) opens SQL evidence', async t => {
  setupDom(t);
  const { mountFractalViewer } = await import('../src/viewer/embed.js');
  const host = document.createElement('div');
  document.body.append(host);

  const evidenceRequests = [];
  const model = sampleModel();
  const viewer = mountFractalViewer(host, {
    model,
    defaultDrawerOpen: true,
    overlay: {
      title: 'Impact Overlay',
      highlightedNodeIds: ['domain:core'],
      nodeBadges: { 'domain:core': '3 commits' },
    },
    async onReadEvidence(req) {
      evidenceRequests.push(req);
      return [{ operation: '定义', file: 'sql/ext.sql', snippet: { kind: 'file', file: 'sql/ext.sql', startLine: 1, highlightLine: 1, content: 'CREATE TABLE external_audit_log();' } }];
    },
  });

  // Check overlay-badge y coordinate vs enter button y coordinate on domain:core card.
  const domainBlock = host.querySelector('.block[data-node="domain:core"]');
  const overlayBadge = domainBlock.querySelector('.overlay-badge');
  const enterLink = domainBlock.querySelector('.enter');
  assert.ok(overlayBadge && enterLink);
  const badgeBottom = Number(overlayBadge.getAttribute('y')) + Number(overlayBadge.getAttribute('height'));
  const enterY = Number(enterLink.getAttribute('y'));
  assert.ok(badgeBottom < enterY - 20, `overlay badge bottom (${badgeBottom}) must not overlap enter link (${enterY})`);

  // Search for external SQL object (nodeId === null) and click result -> must invoke onReadEvidence({ kind: 'sql', target }).
  const searchInput = host.querySelector('[data-role="search"]');
  searchInput.value = 'external_audit_log';
  searchInput.dispatchEvent(new window.Event('input'));
  const resultBtn = host.querySelector('[data-role="results"] button');
  assert.ok(resultBtn, 'expected search match for external_audit_log');
  resultBtn.click();
  await new Promise(r => setTimeout(r, 20));
  assert.deepEqual(evidenceRequests, [{ kind: 'sql', target: 'external_audit_log' }]);
  assert.ok(host.querySelector('[data-role="evidence-view"]')?.textContent.includes('CREATE TABLE external_audit_log'));

  // Test invalid_root graceful degradation: renders header + Truth error list without throwing.
  const invalidModel = compileFractalModel({ spec: { schemaVersion: 2, rootId: 'missing', nodes: {} } });
  const modelChangeCalled = false;
  viewer.setModel(invalidModel);
  assert.ok(host.querySelector('.parse-error-banner')?.textContent.includes('invalid_root'));
  assert.ok(host.querySelector('[data-role="inspector"]').textContent.includes('invalid_root'));
  assert.equal(modelChangeCalled, false);

  viewer.destroy();
});

test('standalone shortcuts bind to window without requiring initial canvas focus, while embedded stays scoped to root', async t => {
  setupDom(t);
  const { mountFractalViewer } = await import('../src/viewer/embed.js');

  // Embedded mode: window keydown 'f' does NOT toggle fullscreen; root keydown 'f' DOES.
  const hostEmb = document.createElement('div');
  document.body.append(hostEmb);
  const emb = mountFractalViewer(hostEmb, { model: sampleModel() });
  window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'f', bubbles: true }));
  assert.equal(emb.isFullscreen(), false);
  hostEmb.querySelector('.fractal-root').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'f', bubbles: true }));
  assert.equal(emb.isFullscreen(), true);
  emb.destroy();

  // Standalone mode (no options.model, fetched via apiBase): window keydown 'f' DOES toggle fullscreen immediately.
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, json: async () => sampleModel() });
  t.after(() => { globalThis.fetch = origFetch; });
  const hostStd = document.createElement('div');
  document.body.append(hostStd);
  const std = mountFractalViewer(hostStd, { apiBase: 'http://localhost', enableSse: false });
  await new Promise(r => setTimeout(r, 20));
  window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'f', bubbles: true }));
  assert.equal(std.isFullscreen(), true);
  std.destroy();
});

test('active SSE parse-error banner persists across interactive renders and clears only on update/recovery', async t => {
  setupDom(t);
  const { mountFractalViewer } = await import('../src/viewer/embed.js');

  const origFetch = globalThis.fetch;
  const origES = globalThis.EventSource;
  let lastES = null;
  globalThis.fetch = async () => ({ ok: true, json: async () => sampleModel() });
  globalThis.EventSource = class MockEventSource {
    constructor(url) { this.url = url; lastES = this; }
    close() { this.closed = true; }
  };
  t.after(() => {
    globalThis.fetch = origFetch;
    globalThis.EventSource = origES;
  });

  const host = document.createElement('div');
  document.body.append(host);
  const viewer = mountFractalViewer(host, { apiBase: 'http://localhost', enableSse: true });
  await new Promise(r => setTimeout(r, 20));
  assert.ok(lastES, 'EventSource should be connected');

  // 1. SSE delivers parse-error -> banner shown
  lastES.onmessage({ data: JSON.stringify({ type: 'parse-error', message: 'Unexpected token at line 4' }) });
  assert.ok(host.querySelector('.parse-error-banner')?.textContent.includes('Unexpected token'));

  // 2. User interacts with filter / selects a node (triggers render()) -> banner MUST NOT be cleared!
  const filter = host.querySelector('[data-role="filter"]');
  filter.value = 'primary';
  filter.dispatchEvent(new window.Event('change'));
  assert.ok(host.querySelector('.parse-error-banner')?.textContent.includes('Unexpected token'), 'parse-error banner must persist across UI render');

  // 3. SSE delivers update -> banner clears on recovery
  lastES.onmessage({ data: JSON.stringify({ type: 'update', changed: ['fractal.json'] }) });
  await new Promise(r => setTimeout(r, 20));
  assert.equal(host.querySelector('.parse-error-banner'), null, 'parse-error banner should clear after SSE update recovery');

  viewer.destroy();
});

test('Phase 4 workbench: DSM hides diagram controls, popovers stay mutually exclusive, edge evidence opens accordion preview, and truth shows explicit 0-gap state', async t => {
  setupDom(t);
  const { mountFractalViewer } = await import('../src/viewer/embed.js');
  const model = sampleModel();
  // Attach a concrete file-evidence sample onto system link l2 so link evidence is clickable.
  model.nodes.system.links.find(l => l.id === 'l2').epistemic = {
    kind: 'FACT',
    confidence: 'high',
    reason: '静态扫描实证',
    evidenceEdges: [{ id: 'api->db', kind: 'code', count: 2, samples: [{ from: 'src/api/handler.ts', to: 'src/db/repo.ts', line: 12 }] }],
  };

  const evidenceRequests = [];
  const host = document.createElement('div');
  document.body.append(host);
  const viewer = mountFractalViewer(host, {
    model,
    defaultDrawerOpen: true,
    async onReadEvidence(req) {
      evidenceRequests.push(req);
      return [
        { operation: '源码', snippet: { kind: 'file', file: req.file, startLine: 10, highlightLine: req.line, content: 'line10\nline11\nline12' } },
        { operation: '源码', snippet: { kind: 'file', file: req.file, startLine: 20, highlightLine: 21, content: 'line20\nline21' } },
      ];
    },
  });

  // 1. DSM hides diagram-only controls
  host.querySelector('[data-role="view-matrix"]').click();
  assert.equal(host.querySelector('[data-role="bundle-toggle"]').hidden, true);
  assert.equal(host.querySelector('[data-role="fit"]').hidden, true);
  assert.equal(host.querySelector('[data-role="legend"]').hidden, true);
  host.querySelector('[data-role="view-diagram"]').click();
  assert.equal(host.querySelector('[data-role="bundle-toggle"]').hidden, false);

  // 2. Popover exclusivity: open legend, then focus search -> legend auto-closes
  host.querySelector('[data-role="legend"]').click();
  assert.equal(host.querySelector('[data-role="legend-panel"]').hidden, false);
  host.querySelector('[data-role="search"]').dispatchEvent(new window.Event('focus'));
  assert.equal(host.querySelector('[data-role="legend-panel"]').hidden, true);

  // 3. Truth tab shows explicit 0 undeclared couplings
  host.querySelector('[data-role="truth-tab"]').click();
  assert.match(host.querySelector('[data-role="inspector"]').textContent, /0 项未声明耦合/);

  // 4. Select node -> hover edge highlights sub-hovered edge without dropping node selection
  viewer.selectNode('domain:core');
  const edgeEl = host.querySelector('.edge[data-link="l2"]');
  assert.ok(edgeEl);
  edgeEl.dispatchEvent(new window.Event('mouseenter'));
  assert.ok(edgeEl.classList.contains('edge-hovered'));
  assert.ok(host.querySelector('.block[data-node="domain:core"]').classList.contains('selected'));

  // 5. Click edge l2 -> click evidence button -> opens accordion preview in dedicated evidence-panel (first open, second collapsed)
  edgeEl.dispatchEvent(new window.Event('click', { bubbles: true }));
  const evBtn = host.querySelector('[data-role="inspector"] button.item');
  assert.ok(evBtn && evBtn.textContent.includes('src/api/handler.ts:12'));
  evBtn.click();
  await new Promise(r => setTimeout(r, 20));
  assert.equal(evidenceRequests.length, 1);
  assert.deepEqual(evidenceRequests[0], { kind: 'file', file: 'src/api/handler.ts', line: 12 });
  const accordions = host.querySelectorAll('[data-role="evidence-panel"] details.evidence-accordion');
  assert.equal(accordions.length, 2);
  assert.equal(accordions[0].open, true);
  assert.equal(accordions[1].open, false);

  viewer.destroy();
});
