import assert from 'node:assert/strict';
import test from 'node:test';
import { Window } from 'happy-dom';
import { extractSql, databaseSummary } from '../src/scanner/extractors/sql.mjs';
import { compileFractalModel, renderStandaloneHtml } from '../src/core/model.mjs';
import {
  buildCompoundOverviewGraph,
  hasCompoundDomains,
  layoutCompoundOverview,
  layoutLevel,
  shouldDefaultCompoundOverview,
} from '../src/core/layout.mjs';
import { conceptMatchKind, roleKindFor } from '../src/viewer/state.js';

function setupDom(t) {
  const win = new Window({ url: 'http://127.0.0.1:4173/' });
  const prev = {
    window: globalThis.window,
    document: globalThis.document,
    Node: globalThis.Node,
    HTMLElement: globalThis.HTMLElement,
    SVGElement: globalThis.SVGElement,
    Event: globalThis.Event,
    KeyboardEvent: globalThis.KeyboardEvent,
    MouseEvent: globalThis.MouseEvent,
    CustomEvent: globalThis.CustomEvent,
    requestAnimationFrame: globalThis.requestAnimationFrame,
    cancelAnimationFrame: globalThis.cancelAnimationFrame,
    ResizeObserver: globalThis.ResizeObserver,
  };
  Object.assign(globalThis, {
    window: win,
    document: win.document,
    Node: win.Node,
    HTMLElement: win.HTMLElement,
    SVGElement: win.SVGElement,
    Event: win.Event,
    KeyboardEvent: win.KeyboardEvent,
    MouseEvent: win.MouseEvent,
    CustomEvent: win.CustomEvent,
    requestAnimationFrame: fn => setTimeout(fn, 0),
    cancelAnimationFrame: id => clearTimeout(id),
    ResizeObserver: class { observe() {} disconnect() {} },
  });
  t.after(() => {
    Object.assign(globalThis, prev);
    win.close();
  });
  return win;
}

test('Phase 1: L3 SQL per-file slicing (fileSummaries + legacy fallback), store landmark inference, and concept inheritance', () => {
  const recStore = {
    moduleId: 'app',
    file: 'packages/app/src/store/sqlite.ts',
    facts: extractSql(`
      CREATE TABLE tickets (id TEXT PRIMARY KEY);
      SELECT * FROM tickets;
      INSERT INTO tickets (id) VALUES ('t1');
    `),
  };
  const recApi = {
    moduleId: 'app',
    file: 'packages/app/src/api/server.ts',
    facts: extractSql('export function health() { return { ok: true }; }'),
  };
  const { dbEdges, dbIndex, database: dbSummary } = databaseSummary([recStore, recApi]);
  assert.ok(dbSummary.fileSummaries['packages/app/src/store/sqlite.ts']);
  assert.equal(dbSummary.fileSummaries['packages/app/src/store/sqlite.ts'].defines, 1);
  assert.equal(dbSummary.fileSummaries['packages/app/src/store/sqlite.ts'].write, 1);
  assert.equal(dbSummary.fileSummaries['packages/app/src/store/sqlite.ts'].read, 1);

  const spec = {
    schemaVersion: 2,
    rootId: 'system',
    concepts: [{ id: 'c:guard', name: '安全防线', enforcedNodeIds: ['mod:app'] }],
    nodes: {
      system: {
        id: 'system', name: 'Sys', role: 'system', level: 0, parentId: null,
        children: ['mod:app'],
        inputs: [{ id: 'in:req', label: 'Req', medium: 'http' }],
        outputs: [{ id: 'out:res', label: 'Res', medium: 'http' }],
        links: [
          { id: 'l1', from: { node: '$self', port: 'in:req' }, to: { node: 'mod:app', port: 'in:req' }, medium: 'http', label: 'in' },
          { id: 'l2', from: { node: 'mod:app', port: 'out:res' }, to: { node: '$self', port: 'out:res' }, medium: 'http', label: 'out' },
        ],
      },
      'mod:app': {
        id: 'mod:app', name: 'App', role: 'module', level: 1, parentId: 'system', moduleId: 'app',
        children: ['comp:app:api', 'comp:app:store'],
        inputs: [{ id: 'in:req', label: 'Req', medium: 'http' }],
        outputs: [{ id: 'out:res', label: 'Res', medium: 'http' }],
        links: [
          { id: 'la', from: { node: '$self', port: 'in:req' }, to: { node: 'comp:app:api', port: 'in:req' }, medium: 'http', label: 'in' },
          { id: 'lb', from: { node: 'comp:app:api', port: 'out:db' }, to: { node: 'comp:app:store', port: 'in:db' }, medium: 'import', label: 'save' },
          { id: 'lc', from: { node: 'comp:app:api', port: 'out:res' }, to: { node: '$self', port: 'out:res' }, medium: 'http', label: 'out' },
        ],
      },
      'comp:app:api': {
        id: 'comp:app:api', name: 'API', role: 'component', level: 2, parentId: 'mod:app', moduleId: 'app',
        evidenceFiles: ['packages/app/src/api/server.ts'],
        children: [],
        inputs: [{ id: 'in:req', label: 'Req', medium: 'http' }],
        outputs: [{ id: 'out:db', label: 'DB', medium: 'import' }, { id: 'out:res', label: 'Res', medium: 'http' }],
        links: [],
      },
      'comp:app:store': {
        id: 'comp:app:store', name: 'SQLite Store', role: 'component', level: 2, parentId: 'mod:app', moduleId: 'app',
        evidenceFiles: ['packages/app/src/store/sqlite.ts'],
        children: [],
        inputs: [{ id: 'in:db', label: 'DB', medium: 'import' }],
        outputs: [],
        links: [],
      },
    },
  };

  const graph = {
    nodes: [{ id: 'app', files: ['packages/app/src/api/server.ts', 'packages/app/src/store/sqlite.ts'] }],
    edges: [],
    dbEdges,
    dbIndex,
    database: dbSummary,
  };
  const model = compileFractalModel({ spec, config: { schemaVersion: 2, modules: [{ id: 'app', paths: ['packages/app'] }] }, graph });

  // Exact per-file SQL slicing: store gets SQL metrics, api stays at 0.
  assert.equal(model.nodes['comp:app:store'].metrics.dbTableCount, 1);
  assert.equal(model.nodes['comp:app:store'].metrics.dbReadCount, 1);
  assert.equal(model.nodes['comp:app:store'].metrics.dbWriteCount, 1);
  assert.equal(model.nodes['comp:app:api'].metrics.dbTableCount, 0);
  assert.equal(roleKindFor(model.nodes['comp:app:store']), 'store');
  assert.equal(roleKindFor(model.nodes['comp:app:api']), 'process');

  // Legacy facts.json fallback without fileSummaries still slices from objects/objectLinks.
  const legacyDb = { ...dbSummary };
  delete legacyDb.fileSummaries;
  const legacyModel = compileFractalModel({ spec, config: { schemaVersion: 2, modules: [{ id: 'app', paths: ['packages/app'] }] }, graph: { ...graph, database: legacyDb } });
  assert.equal(legacyModel.nodes['comp:app:store'].metrics.dbTableCount, 1);
  assert.equal(legacyModel.nodes['comp:app:api'].metrics.dbTableCount, 0);

  // Ancestor Concept Projection inheritance: L2 components under enforced mod:app inherit protection.
  const state = { model, concept: 'c:guard' };
  assert.equal(conceptMatchKind(state, 'mod:app'), 'direct');
  assert.equal(conceptMatchKind(state, 'comp:app:api'), 'inherited');
  assert.equal(conceptMatchKind(state, 'comp:app:store'), 'inherited');
});

test('Phase 2: Flow-aware L2 ordering, bidirectional pair folding, Backbone collapse & instant reveal', () => {
  const spec = {
    schemaVersion: 2,
    rootId: 'system',
    nodes: {
      system: {
        id: 'system', name: 'Sys', role: 'system', level: 0, parentId: null,
        children: ['mod:core'],
        inputs: [{ id: 'in:ev', label: 'Ev', medium: 'http' }],
        outputs: [{ id: 'out:act', label: 'Act', medium: 'http' }],
        links: [
          { id: 's1', from: { node: '$self', port: 'in:ev' }, to: { node: 'mod:core', port: 'in:ev' }, medium: 'http', label: 'in' },
          { id: 's2', from: { node: 'mod:core', port: 'out:act' }, to: { node: '$self', port: 'out:act' }, medium: 'http', label: 'out' },
        ],
      },
      'mod:core': {
        id: 'mod:core', name: 'Core', role: 'module', level: 1, parentId: 'system', moduleId: 'core',
        // Deliberately reverse children order vs Flow order
        children: ['c:dispatch', 'c:triage', 'c:ingest', 'c:util'],
        inputs: [{ id: 'in:ev', label: 'Ev', medium: 'http' }],
        outputs: [{ id: 'out:act', label: 'Act', medium: 'http' }],
        flows: [{
          id: 'flow:main', name: 'Main Flow',
          steps: [
            { nodeId: 'c:ingest', linkId: 'k1', packet: 'event', action: 'ingest' },
            { nodeId: 'c:triage', linkId: 'k2', packet: 'score', action: 'triage' },
            { nodeId: 'c:dispatch', linkId: 'k3', packet: 'plan', action: 'dispatch' },
          ],
          outputLinkId: 'k4',
        }],
        links: [
          { id: 'k1', from: { node: '$self', port: 'in:ev' }, to: { node: 'c:ingest', port: 'in:a' }, medium: 'http', label: 'in' },
          { id: 'k2', from: { node: 'c:ingest', port: 'out:b' }, to: { node: 'c:triage', port: 'in:b' }, medium: 'import', label: 'ingest->triage' },
          { id: 'k3', from: { node: 'c:triage', port: 'out:c' }, to: { node: 'c:dispatch', port: 'in:c' }, medium: 'import', label: 'triage->dispatch' },
          { id: 'k3rev', from: { node: 'c:dispatch', port: 'out:fb' }, to: { node: 'c:triage', port: 'in:fb' }, medium: 'import', label: 'feedback' },
          { id: 'k4', from: { node: 'c:dispatch', port: 'out:act' }, to: { node: '$self', port: 'out:act' }, medium: 'http', label: 'out' },
          { id: 'ku1', from: { node: 'c:ingest', port: 'out:u' }, to: { node: 'c:util', port: 'in:u' }, medium: 'import', label: 'util' },
          { id: 'ku2', from: { node: 'c:triage', port: 'out:u' }, to: { node: 'c:util', port: 'in:u' }, medium: 'import', label: 'util' },
          { id: 'ku3', from: { node: 'c:dispatch', port: 'out:u' }, to: { node: 'c:util', port: 'in:u' }, medium: 'import', label: 'util' },
        ],
      },
      'c:ingest': { id: 'c:ingest', name: 'Ingest', role: 'component', level: 2, parentId: 'mod:core', moduleId: 'core', children: [], inputs: [{ id: 'in:a', label: 'A', medium: 'http' }], outputs: [{ id: 'out:b', label: 'B', medium: 'import' }, { id: 'out:u', label: 'U', medium: 'import' }], links: [] },
      'c:triage': { id: 'c:triage', name: 'Triage', role: 'component', level: 2, parentId: 'mod:core', moduleId: 'core', children: [], inputs: [{ id: 'in:b', label: 'B', medium: 'import' }, { id: 'in:fb', label: 'FB', medium: 'import' }], outputs: [{ id: 'out:c', label: 'C', medium: 'import' }, { id: 'out:u', label: 'U', medium: 'import' }], links: [] },
      'c:dispatch': { id: 'c:dispatch', name: 'Dispatch', role: 'component', level: 2, parentId: 'mod:core', moduleId: 'core', children: [], inputs: [{ id: 'in:c', label: 'C', medium: 'import' }], outputs: [{ id: 'out:fb', label: 'FB', medium: 'import' }, { id: 'out:act', label: 'Act', medium: 'http' }, { id: 'out:u', label: 'U', medium: 'import' }], links: [] },
      'c:util': { id: 'c:util', name: 'Shared Util', role: 'foundation', level: 2, parentId: 'mod:core', moduleId: 'core', children: [], inputs: [{ id: 'in:u', label: 'U', medium: 'import' }], outputs: [], links: [] },
    },
  };
  const model = compileFractalModel({ spec, config: { schemaVersion: 2, modules: [{ id: 'core', paths: ['src/core'] }] }, graph: { nodes: [{ id: 'core', files: [] }], edges: [] } });

  const layoutBackbone = layoutLevel(model, 'mod:core', { bundled: true, backbone: true, compactCards: true });
  const xOf = id => layoutBackbone.blocks.find(b => b.node.id === id).x;
  assert.ok(xOf('c:ingest') < xOf('c:triage'), 'Flow step 1 (ingest) must be left of step 2 (triage)');
  assert.ok(xOf('c:triage') < xOf('c:dispatch'), 'Flow step 2 (triage) must be left of step 3 (dispatch)');

  // Bidirectional pair c:triage <-> c:dispatch should fold into a single bidirectional edge.
  const bidir = layoutBackbone.links.find(l => l.bidirectional);
  assert.ok(bidir, 'Mutual pair must fold into a single bidirectional edge');
  assert.ok(bidir.label.includes('↔'));

  // Foundation utility edges collapse into chipsByNode in backbone mode.
  assert.ok(layoutBackbone.hiddenLinkCount >= 3, 'Foundation links should collapse into card chips in backbone mode');
  assert.ok((layoutBackbone.chipsByNode['c:ingest'] ?? []).some(c => c.targetNodeId === 'c:util'));

  // Instant reveal restores links touching c:util when c:util is selected.
  const layoutReveal = layoutLevel(model, 'mod:core', { bundled: true, backbone: true, compactCards: true, revealNodeId: 'c:util' });
  const utilLinks = layoutReveal.links.filter(l => l.to.node === 'c:util');
  assert.equal(utilLinks.length, 3, 'Selecting c:util must immediately reveal all 3 incoming links');
});

test('Phase 3: L0 Compound Domain Overview derives exact cross-domain links, layers swimlanes, toggles 3-state view, and exports cleanly', async t => {
  const spec = {
    schemaVersion: 2,
    rootId: 'system',
    nodes: {
      system: {
        id: 'system', name: 'MultiDomain', role: 'system', level: 0, parentId: null,
        children: ['dom:ui', 'dom:rt', 'dom:kernel'],
        inputs: [{ id: 'in:user', label: 'User', medium: 'http' }],
        outputs: [{ id: 'out:reply', label: 'Reply', medium: 'http' }],
        links: [
          { id: 'r1', from: { node: '$self', port: 'in:user' }, to: { node: 'dom:ui', port: 'in:user' }, medium: 'http', label: 'User Request' },
          { id: 'r2', from: { node: 'dom:ui', port: 'out:api' }, to: { node: 'dom:rt', port: 'in:api' }, medium: 'http', label: 'Admin API', coveredEdges: ['web->app'] },
          { id: 'r3', from: { node: 'dom:rt', port: 'out:core' }, to: { node: 'dom:kernel', port: 'in:core' }, medium: 'import', label: 'Core Engine', coveredEdges: ['app->core'] },
          { id: 'r4', from: { node: 'dom:rt', port: 'out:reply' }, to: { node: '$self', port: 'out:reply' }, medium: 'http', label: 'Reply' },
        ],
      },
      'dom:ui': {
        id: 'dom:ui', name: '界面域', role: 'domain', level: 1, parentId: 'system',
        children: ['mod:web', 'mod:cli'],
        inputs: [{ id: 'in:user', label: 'User', medium: 'http' }],
        outputs: [{ id: 'out:api', label: 'API', medium: 'http' }],
        links: [
          { id: 'u1', from: { node: '$self', port: 'in:user' }, to: { node: 'mod:web', port: 'in:user' }, medium: 'http', label: 'web' },
          { id: 'u2', from: { node: 'mod:web', port: 'out:api' }, to: { node: '$self', port: 'out:api' }, medium: 'http', label: 'api' },
          { id: 'u3', from: { node: 'mod:cli', port: 'out:api' }, to: { node: '$self', port: 'out:api' }, medium: 'http', label: 'api' },
        ],
      },
      'dom:rt': {
        id: 'dom:rt', name: '运行时域', role: 'domain', level: 1, parentId: 'system',
        children: ['mod:app', 'mod:gateway'],
        inputs: [{ id: 'in:api', label: 'API', medium: 'http' }],
        outputs: [{ id: 'out:core', label: 'Core', medium: 'import' }, { id: 'out:reply', label: 'Reply', medium: 'http' }],
        links: [
          { id: 't1', from: { node: '$self', port: 'in:api' }, to: { node: 'mod:app', port: 'in:api' }, medium: 'http', label: 'api' },
          { id: 't2', from: { node: 'mod:app', port: 'out:core' }, to: { node: '$self', port: 'out:core' }, medium: 'import', label: 'core' },
          { id: 't3', from: { node: 'mod:gateway', port: 'out:reply' }, to: { node: '$self', port: 'out:reply' }, medium: 'http', label: 'reply' },
          { id: 't4', from: { node: 'mod:app', port: 'out:gw' }, to: { node: 'mod:gateway', port: 'in:gw' }, medium: 'import', label: 'dispatch' },
        ],
      },
      'dom:kernel': {
        id: 'dom:kernel', name: '内核域', role: 'domain', level: 1, parentId: 'system',
        children: ['mod:core', 'mod:db'],
        inputs: [{ id: 'in:core', label: 'Core', medium: 'import' }],
        outputs: [],
        links: [
          { id: 'k1', from: { node: '$self', port: 'in:core' }, to: { node: 'mod:core', port: 'in:core' }, medium: 'import', label: 'core' },
          { id: 'k2', from: { node: 'mod:core', port: 'out:db' }, to: { node: 'mod:db', port: 'in:db' }, medium: 'database', label: 'sql' },
        ],
      },
      'mod:web': { id: 'mod:web', name: 'Web', role: 'module', level: 2, parentId: 'dom:ui', moduleId: 'web', children: [], inputs: [{ id: 'in:user', label: 'User', medium: 'http' }], outputs: [{ id: 'out:api', label: 'API', medium: 'http' }], links: [] },
      'mod:cli': { id: 'mod:cli', name: 'CLI', role: 'module', level: 2, parentId: 'dom:ui', moduleId: 'cli', children: [], inputs: [], outputs: [{ id: 'out:api', label: 'API', medium: 'http' }], links: [] },
      'mod:app': { id: 'mod:app', name: 'App', role: 'module', level: 2, parentId: 'dom:rt', moduleId: 'app', children: [], inputs: [{ id: 'in:api', label: 'API', medium: 'http' }], outputs: [{ id: 'out:core', label: 'Core', medium: 'import' }, { id: 'out:gw', label: 'GW', medium: 'import' }], links: [] },
      'mod:gateway': { id: 'mod:gateway', name: 'Gateway', role: 'module', level: 2, parentId: 'dom:rt', moduleId: 'gateway', children: [], inputs: [{ id: 'in:gw', label: 'GW', medium: 'import' }], outputs: [{ id: 'out:reply', label: 'Reply', medium: 'http' }], links: [] },
      'mod:core': { id: 'mod:core', name: 'Core', role: 'domain', level: 2, parentId: 'dom:kernel', moduleId: 'core', children: [], inputs: [{ id: 'in:core', label: 'Core', medium: 'import' }], outputs: [{ id: 'out:db', label: 'DB', medium: 'database' }], links: [] },
      'mod:db': { id: 'mod:db', name: 'DB', role: 'store', level: 2, parentId: 'dom:kernel', moduleId: 'db', children: [], inputs: [{ id: 'in:db', label: 'DB', medium: 'database' }], outputs: [], links: [] },
    },
  };
  const model = compileFractalModel({
    spec,
    config: { schemaVersion: 2, modules: ['web', 'cli', 'app', 'gateway', 'core', 'db'].map(id => ({ id, paths: [`src/${id}`] })) },
    graph: { nodes: ['web', 'cli', 'app', 'gateway', 'core', 'db'].map(id => ({ id, files: [] })), edges: [] },
  });

  assert.equal(hasCompoundDomains(model, 'system'), true);
  assert.equal(shouldDefaultCompoundOverview(model, 'system'), true);

  // Exact cross-domain derivation: r2 has coveredEdges=['web->app'], so mod:cli must NOT receive a fake Cartesian edge to mod:app.
  const graph = buildCompoundOverviewGraph(model, 'system');
  assert.ok(graph.links.some(l => l.from.node === 'mod:web' && l.to.node === 'mod:app'));
  assert.ok(!graph.links.some(l => l.from.node === 'mod:cli' && l.to.node === 'mod:app'), 'Must not emit Cartesian false link from mod:cli -> mod:app');
  assert.ok(graph.links.some(l => l.from.node === '$self' && l.to.node === 'mod:web'), 'External input rail must wire directly to target module');

  const compound = layoutCompoundOverview(model, 'system', { backbone: true });
  assert.equal(compound.blocks.length, 6, 'All 6 modules across 3 domains should be visible at L0');
  assert.equal(compound.zones.length, 3, 'All 3 domain swimlanes should be rendered');
  const uiY = compound.zones.find(z => z.domainId === 'dom:ui').y;
  const kernelY = compound.zones.find(z => z.domainId === 'dom:kernel').y;
  assert.ok(uiY < kernelY, 'Surface/UI domain swimlane must sit above Kernel/Store domain swimlane');

  // Verify 3-state view switcher & domain overlay badge in happy-dom
  const win = setupDom(t);
  const { mountFractalViewer } = await import('../src/viewer/embed.js');
  const host = win.document.createElement('div');
  win.document.body.append(host);
  const viewer = mountFractalViewer(host, {
    model,
    overlay: { title: 'Diff', highlightedNodeIds: ['dom:ui'], nodeBadges: { 'dom:ui': '2 files' } },
  });
  assert.equal(host.querySelector('[data-role="view-compound"]').classList.contains('active'), true);
  assert.equal(host.querySelectorAll('.zone-domain').length, 3);
  assert.ok(host.querySelector('[data-domain-zone="dom:ui"].overlay-highlight'), 'Compound overview should highlight affected domain swimlane');
  assert.equal(host.querySelectorAll('.block').length, 6);

  // Switch to folded domain diagram
  host.querySelector('[data-role="view-diagram"]').click();
  assert.equal(host.querySelector('[data-role="view-diagram"]').classList.contains('active'), true);
  assert.equal(host.querySelectorAll('.block-domain').length, 3);
  viewer.destroy();

  // Verify standalone HTML export executes cleanly with Compound Overview active
  const html = renderStandaloneHtml(model);
  const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(scriptMatch, 'Expected inline script in exported HTML');
  win.document.body.innerHTML = '<div id="app"></div>';
  win.eval(scriptMatch[1]);
  assert.ok(win.document.querySelectorAll('#app .zone-domain').length === 3, 'Standalone HTML export should mount Compound Overview without SyntaxError');
});
