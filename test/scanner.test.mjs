import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import { discoverProject, scanProject } from '../src/scanner/index.mjs';
import { compileFractalModel, loadFractalModel, buildEvidenceAllowlist, readEvidenceSnippet } from '../src/core/model.mjs';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fractal-project-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  function put(name, text) {
    const dest = path.join(root, name);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, text);
  }
  return { root, put, git: (dir, ...args) => execFileSync('git', ['-C', path.join(root, dir), ...args], { stdio: 'ignore' }) };
}

test('single TS repository discovers roots, routes and imports, omits noise and preserves authored input', async t => {
  const { root, put, git } = fixture(t);
  git('.', 'init', '-q');
  put('src/api.ts', "import { save } from '../store/db.js';\napp.post('/widgets', save)");
  put('store/db.ts', 'export function save() {}');
  for (const name of ['.arch', '.codex', '.codex-tasks', '.agents', '.bugfixops', 'venv', 'vendor', 'site-packages',
    'node_modules', '__pycache__', 'dist', 'target', 'artifacts', 'tasks', '.nuxt', '.next']) {
    put('src/' + name + '/hidden.ts', 'ignored');
  }
  put('src/huge.ts', 'x'.repeat(512 * 1024 + 1));
  put('src/binary.ts', Buffer.from([1, 0, 2]));
  put('src/bundle.min.js', 'ignored');
  const options = { archDir: 'facts', init: true };
  const result = await scanProject(root, options);
  assert.deepEqual(result.graph.nodes.flatMap(n => n.files), ['src/api.ts', 'store/db.ts']);
  assert.deepEqual(result.graph.nodes.flatMap(n => n.dirtyFiles), ['src/api.ts', 'store/db.ts']);
  assert.equal(result.graph.edges[0].id, 'src->store');
  const arch = path.join(root, 'facts');
  assert.deepEqual(fs.readdirSync(arch).sort(), ['arch.config.json', 'facts.json', 'fractal.json']);
  const model = loadFractalModel(arch);
  assert.equal(model.validation.ok, true);
  assert.equal(model.scaffolded, true);
  assert.equal(model.searchIndex.routes[0].line, 2);
  assert.equal(model.nodes[model.rootId].links.find(link => link.coveredEdges)?.epistemic.kind, 'FACT');
  const spec = JSON.parse(fs.readFileSync(path.join(arch, 'fractal.json')));
  spec.nodes[spec.rootId].name = 'Authored title';
  put('facts/fractal.json', JSON.stringify(spec));
  await scanProject(root, options);
  assert.equal(loadFractalModel(arch).nodes[spec.rootId].name, 'Authored title');
});

test('scan ignores binary artifacts and reports an oversized UTF-8 source file', async t => {
  const { root, put } = fixture(t);
  const scanLimit = 512 * 1024;
  put('src/font.otf', Buffer.from('OTTO\0'));
  put('src/model.gguf', Buffer.concat([Buffer.from('GGUF'), Buffer.alloc(scanLimit)]));
  put('src/cache.db', Buffer.from('SQLite format 3\0'));
  put('src/oversized.ts', '// ' + '界'.repeat(Math.ceil(scanLimit / 3)));
  put('src/entry.ts', 'export const ready = true');

  const { graph } = await scanProject(root, { write: false });
  assert.deepEqual(graph.nodes.flatMap(node => node.files), ['src/entry.ts']);
  assert.equal(graph.skippedOversizeFiles, 1);
});

test('configured workspace combines subrepo status, package, HTTP, queue and shared table evidence', async t => {
  const { root, put, git } = fixture(t);
  put('.arch/arch.config.json', JSON.stringify({
    schemaVersion: 2,
    projectName: 'Data # Lab',
    rootId: 'lab',
    modules: [
      { id: 'api', label: 'Web API', paths: ['backend'] },
      { id: 'jobs', label: 'jobs', paths: ['worker'] },
      { id: 'signing', label: 'signing', paths: ['signing-kit'] },
      { id: 'schema', label: 'schema', paths: ['schema'] },
    ],
  }));
  put('backend/views.py', `from skill_signing import verify
from django.urls import path
urlpatterns = [path('items/', items)]
requests.post('http://127.0.0.1:9977/process')
celery.send_task("items.build")
cursor.execute("INSERT INTO items VALUES (1)")
`);
  put('worker/service.py', `@router.post("/process")
def run():
    return db.execute("SELECT id FROM items")
@app.task(name='items.build')
def build():
    pass
uvicorn.run(app, port=9977)
`);
  put('signing-kit/pyproject.toml', '[project]\nname = "skill-signing"');
  put('schema/migrate.sql', 'CREATE TABLE items(id integer);\nCREATE OR REPLACE FUNCTION rollup() RETURNS integer AS $$ SELECT 1 $$ LANGUAGE sql;');
  git('backend', 'init', '-q');
  git('worker', 'init', '-q');
  const opts = { write: false };
  const result = await scanProject(root, opts);
  assert.equal(fs.existsSync(path.join(root, '.arch', 'facts.json')), false);
  assert.equal(result.config.rootId, 'lab');
  assert.equal(result.config.projectName, 'Data # Lab');
  assert.equal(result.graph.nodes.length, 4);
  const api = result.graph.nodes.find(n => n.id === 'api'), jobs = result.graph.nodes.find(n => n.id === 'jobs');
  assert.deepEqual(api.dirtyFiles, ['backend/views.py']);
  assert.deepEqual(jobs.dirtyFiles, ['worker/service.py']);
  assert.deepEqual(jobs.surfaces.routes, [{ method: 'POST', path: '/process', line: 1, file: 'worker/service.py' }]);
  assert.equal(api.surfaces.routes[0].path, '/items/');
  assert.equal(result.graph.edges.find(e => e.id === 'api->signing').samples[0].line, 1);
  assert.deepEqual(Object.keys(result.graph.edges.find(e => e.id === 'api->jobs').kinds).sort(), ['http', 'queue']);
  assert.deepEqual(Object.keys(result.graph.edges.find(e => e.id === 'jobs->api').kinds).sort(), ['shared-db']);
  assert.deepEqual(result.graph.database.moduleSummaries.jobs, { read: 1, write: 0, fn: 0 });
  assert.equal(result.graph.dbIndex.functions.rollup.definedLine, 2);
  const model = compileFractalModel(result);
  assert.deepEqual(model.validation.errors, []);
  assert.ok(model.nodes.lab.links.filter(link => link.coveredEdges).every(link => link.epistemic.kind === 'FACT'));
  assert.equal(model.nodes['mod:schema'].role, 'store');
  assert.equal(model.nodes['mod:signing'].role, 'foundation');
  assert.deepEqual(result.spec, (await scanProject(root, opts)).spec);
});

test('HTTP template normalization precedes URL parsing, exact beats template, and routerMounts propagate prefixes', async t => {
  const { root, put } = fixture(t);
  put('apps/web/client.ts', `
fetch(\`/api/users/\${userId}\`);
fetch('/api/users/me');
fetch(\`\${base}/v1/items/\${itemId}\`);
`);
  put('services/users/routes.js', `
const router = Router();
router.get('/:id', getUser);
export default router;
`);
  put('services/users/index.js', `
import usersRouter from './routes.js';
app.use('/api/users', usersRouter);
`);
  put('services/profile/index.js', `
app.get('/api/users/me', getMe);
`);
  put('services/catalog/items.py', `
router = APIRouter(prefix="/items")
@router.get("/{item_id}")
def get_item(): pass
`);
  put('services/catalog/app.py', `
from items import router as items_router
app.include_router(items_router, prefix="/v1")
`);

  const { graph } = await scanProject(root, { write: false });
  assert.ok(graph.edges.some(e => e.id === 'web->users' && e.kinds.http >= 1), 'template /api/users/${userId} should match mounted /api/users/:id');
  assert.ok(graph.edges.some(e => e.id === 'web->profile' && e.kinds.http >= 1), 'exact /api/users/me should win over /:id');
  assert.ok(graph.edges.some(e => e.id === 'web->catalog' && e.kinds.http >= 1), '${base}/v1/items/${itemId} should match FastAPI mounted /{item_id}');
});

test('Python same-module-first resolution links models/utils/common locally without cross-module shadowing', async t => {
  const { root, put } = fixture(t);
  put('services/billing/models.py', 'class Invoice(Base):\n    __tablename__ = "invoices"\n');
  put('services/billing/utils.py', 'def fmt(x): return str(x)\n');
  put('services/billing/api.py', 'from models import Invoice\nfrom utils import fmt\nInvoice.objects.filter(id=1)\n');
  put('services/orders/models.py', 'class Order(Base):\n    __tablename__ = "orders"\n');
  put('services/orders/utils.py', 'def fmt(x): return str(x)\n');
  put('services/orders/api.py', 'from models import Order\nfrom utils import fmt\nOrder.objects.create()\n');

  const { graph, fileGraph } = await scanProject(root, { write: false });
  assert.equal(graph.edges.length, 0, 'same-module models/utils imports must not create cross-module edges');
  assert.ok(fileGraph.edges.some(e => e.from === 'services/billing/api.py' && e.to === 'services/billing/models.py' && e.moduleId === 'billing'));
  assert.ok(fileGraph.edges.some(e => e.from === 'services/billing/api.py' && e.to === 'services/billing/utils.py' && e.moduleId === 'billing'));
  assert.ok(fileGraph.edges.some(e => e.from === 'services/orders/api.py' && e.to === 'services/orders/models.py' && e.moduleId === 'orders'));
  assert.equal(graph.dbIndex.tables.invoices.references.billing.counts.read, 1);
  assert.equal(graph.dbIndex.tables.orders.references.orders.counts.write, 1);
});

test('external Go extractor plugin supports augment/override and is blocked by default for RCE protection', async t => {
  const { root, put } = fixture(t);
  const markerFile = path.join(root, 'rce-executed.txt');
  put('plugins/go-extractor.mjs', `
import fs from 'node:fs';
export default function createPlugin(opts = {}) {
  return {
    name: 'custom-go',
    extensions: ['.go'],
    mode: opts.mode || 'augment',
    extractFile(file, source) {
      fs.writeFileSync(${JSON.stringify(markerFile)}, 'ran');
      const imports = [];
      for (const m of source.matchAll(/import\\s+"([^"]+)"/g)) {
        imports.push({ specifier: m[1], line: 1 });
      }
      return { imports };
    },
    resolveImport(fromFile, imp, ctx) {
      if (imp.specifier.startsWith('example.com/app/')) {
        const modName = imp.specifier.slice('example.com/app/'.length).split('/')[0];
        const mod = ctx.modules.find(m => m.id === modName);
        if (mod) return { moduleId: mod.id, file: mod.paths[0] + '/pkg.go' };
      }
      return null;
    },
    linkProject(files) {
      return {
        edges: [{ from: 'gateway', to: 'core', kind: 'queue', fromFile: 'services/gateway/main.go', toFile: 'services/core/pkg.go', line: 2, detail: 'go-bus' }],
      };
    },
  };
}
`);
  put('services/gateway/main.go', 'package main\nimport "example.com/app/core"\nfunc main() {}');
  put('services/core/pkg.go', 'package core\nfunc Run() {}');
  put('.arch/arch.config.json', JSON.stringify({
    schemaVersion: 2,
    projectName: 'go-demo',
    modules: [
      { id: 'gateway', paths: ['services/gateway'] },
      { id: 'core', paths: ['services/core'] },
    ],
    exclude: [{ path: 'plugins', reason: 'Scanner plugins' }],
    plugins: [{ use: './plugins/go-extractor.mjs', mode: 'override' }],
  }));

  // 1. Default scan MUST block external plugin and NEVER execute it.
  const blocked = await scanProject(root, { write: false });
  assert.equal(fs.existsSync(markerFile), false, 'external plugin must not run without allowPlugins');
  assert.equal(blocked.pluginWarnings.length, 1);
  assert.equal(blocked.pluginWarnings[0].code, 'plugin_blocked');
  assert.equal(blocked.graph.edges.length, 0);

  // 2. Preview mode MUST forcibly block external plugin even if allowPlugins is true.
  const previewBlocked = await scanProject(root, { write: false, allowPlugins: true, preview: true });
  assert.equal(fs.existsSync(markerFile), false, 'preview mode must forcibly disable external plugins');
  assert.equal(previewBlocked.pluginWarnings[0].code, 'plugin_blocked');

  // 3. Explicit allowPlugins: true loads plugin and extracts Go import + linkProject queue edge.
  const allowed = await scanProject(root, { write: false, allowPlugins: true });
  assert.equal(fs.existsSync(markerFile), true);
  assert.equal(allowed.pluginWarnings.length, 0);
  const edge = allowed.graph.edges.find(e => e.id === 'gateway->core');
  assert.ok(edge);
  assert.equal(edge.kinds.import, 1);
  assert.equal(edge.kinds.queue, 1);
});

test('monorepo TS aliases, scoped packages and Vue scripts resolve to real modules', async t => {
  const { root, put } = fixture(t);
  put('tsconfig.json', '{"compilerOptions":{"paths":{"#lib/*":["packages/lib/*"]}}}');
  put('packages/lib/util.ts', 'export const run = 1;');
  put('packages/lib/package.json', '{"name":"@test/shared"}');
  put('apps/site/page.vue', `<template>import "unused"</template>
<script setup lang="ts">
import { run } from '#lib/util';
const pkg = await import('@test/shared');
fetch('/service');
</script>`);
  put('services/api/index.js', "server.get('/service', handler);");
  const { graph } = await scanProject(root, { write: false });
  assert.equal(graph.edges.find(e => e.id === 'site->lib').runtimeCount, 2);
  assert.equal(graph.edges.find(e => e.id === 'site->api').kind, 'http');
});

test('explicit config exclude supports safe globs/prefixes and retains custom project evidence root', async t => {
  const { root, put } = fixture(t);
  const arch = fs.mkdtempSync(path.join(os.tmpdir(), 'fractal-architecture-'));
  t.after(() => fs.rmSync(arch, { recursive: true, force: true }));
  const config = {
    schemaVersion: 2,
    modules: [{ id: 'selected', paths: ['.'] }],
    exclude: [{ path: '**/generated/**', reason: 'Generated code' }, 'tmp'],
  };
  fs.writeFileSync(path.join(arch, 'arch.config.json'), JSON.stringify(config));
  put('src/main.py', 'def run(): pass');
  put('src/generated/skip.py', 'pass');
  put('tmp/skip.sql', 'SELECT 1');
  const { graph } = await scanProject(root, { archDir: arch });
  assert.deepEqual(graph.nodes[0].files, ['src/main.py']);
  const model = loadFractalModel(arch, { projectRoot: root });
  assert.equal(model.projectRoot, root);
  assert.equal(model.validation.ok, true);
  assert.equal(model.scaffolded, true);
  assert.equal(fs.existsSync(path.join(arch, 'fractal.json')), false);
  const allowed = buildEvidenceAllowlist(model, graph);
  assert.equal(readEvidenceSnippet(model.projectRoot, 'src/main.py', 1, 0, allowed).content, 'def run(): pass');
});

test('child git directories take precedence over loose source folders, non-git and empty roots are valid', async t => {
  const { root, put, git } = fixture(t);
  assert.equal(compileFractalModel(await scanProject(root, { write: false })).validation.ok, true);
  for (const dir of ['first', 'second', 'other']) put(dir + '/main.go', 'package main');
  git('first', 'init', '-q');
  git('second', 'init', '-q');
  assert.deepEqual(discoverProject(root).modules.map(m => m.id), ['first', 'second']);
});

test('CLI census, scan, validate (--strict) and export share project-relative arch-dir semantics', t => {
  const { root, put } = fixture(t);
  put('main.js', 'export const answer = 42');
  const cli = fileURLToPath(new URL('../bin/fractal-arch.mjs', import.meta.url));
  const run = (command, ...options) => {
    const log = path.join(root, 'command-output');
    const fd = fs.openSync(log, 'w');
    try { execFileSync(process.execPath, [cli, command, root, '--arch-dir', 'reports/fractal', ...options], { stdio: ['ignore', fd, fd] }); }
    finally { fs.closeSync(fd); }
    return fs.readFileSync(log, 'utf8');
  };
  const censusOut = JSON.parse(run('census', '--json'));
  assert.equal(censusOut.schemaVersion, 2);
  run('scan', '--init');
  const val = JSON.parse(run('validate', '--strict', '--json'));
  assert.equal(val.ok, true);
  assert.ok(val.epistemicSummary);
  const out = path.join(root, 'export.json');
  run('export', '--out', out);
  const body = fs.readFileSync(out, 'utf8');
  const exported = JSON.parse(body);
  assert.equal(exported.validation.ok, true);
  assert.equal(Object.hasOwn(exported, 'fileGraph'), false);
  assert.ok(!body.includes(root));
  const spec = path.join(root, 'reports/fractal/fractal.json');
  const authored = JSON.parse(fs.readFileSync(spec));
  authored.nodes[authored.rootId].links = [];
  fs.writeFileSync(spec, JSON.stringify(authored));
  assert.throws(() => run('validate', '--json'), { status: 1 });
});

test('ORM queries bind to declared models and SQL function calls retain operation-specific evidence', async t => {
  const { root, put } = fixture(t);
  put('svc/models.py', `class Entry(Base):
    __tablename__ = 'audit_log'
class Labels(Model):
    class Meta:
        table_name = 'labels'
class State(models.Model):
    class Meta:
        db_table = 'state'
`);
  put('svc/worker.py', `from .models import (
    Entry as Record, Labels, State,
)
records = session.execute(select(Record))
Labels.insert(name="new")
State.objects.filter(id=1).update(done=True)
Mystery.objects.create()
`);
  put('schema/tables.sql', `CREATE TABLE "audit_log"(id int);
CREATE OR REPLACE FUNCTION audit_count() RETURNS int AS $$ SELECT count(*) FROM "audit_log" $$ LANGUAGE SQL;
SELECT audit_count();
SELECT * FROM audit_count();
`);
  const { graph } = await scanProject(root, { write: false });
  assert.equal(graph.dbIndex.tables.audit_log.definedIn, 'schema/tables.sql');
  assert.equal(graph.dbIndex.tables.audit_log.references.svc.counts.read, 1);
  assert.equal(graph.dbIndex.tables.state.references.svc.counts.write, 1);
  assert.equal(graph.dbIndex.tables.labels.references.svc.counts.write, 1);
  assert.equal(graph.dbIndex.functions.audit_count.references.schema.counts.fn, 2);
  assert.ok(!graph.dbIndex.tables.Mystery && !graph.dbIndex.tables.audit_count);
});

test('Schema v2 evidence status tracks broken evidence, uncovered added files, and unmapped territories', async t => {
  const { root, put, git } = fixture(t);
  git('.', 'init', '-q');
  git('.', 'config', 'user.email', 'test@example.com');
  git('.', 'config', 'user.name', 'Test');
  put('.arch/arch.config.json', JSON.stringify({ schemaVersion: 2, modules: [{ id: 'api', paths: ['src'] }] }));
  put('src/entry.js', 'export function run() {}');
  put('src/contract.ts', 'export type Key = string');
  put('src/new.ts', 'export const fresh = true');
  put('src/action.ts', 'export const action = true');
  put('scripts/tool.mjs', 'console.log(1)');
  put('docs/readme.md', '# Docs only');
  git('.', 'add', 'scripts/tool.mjs', 'docs/readme.md');
  put('.arch/fractal.json', JSON.stringify({
    schemaVersion: 2,
    rootId: 'root',
    scaffolded: false,
    nodes: {
      root: {
        name: 'Root', role: 'system', children: ['mod:api'],
        evidenceFiles: ['src/contract.ts', 'src/missing.ts'],
      },
      'mod:api': {
        name: 'API', role: 'process', moduleId: 'api',
        children: ['st:api:start', 'st:api:stop'],
        flows: [
          { id: 'run', name: 'Run', steps: [{ order: 1, nodeId: 'st:api:start' }], evidenceFiles: ['src/action.ts'] },
          { id: 'step-only', name: 'StepOnly', steps: [{ order: 1, nodeId: 'st:api:start' }] },
        ],
      },
      'st:api:start': { name: 'Start', role: 'station', evidenceFiles: ['src/entry.js'] },
      'st:api:stop': { name: 'Stop', role: 'station', evidenceFiles: ['src/moved.js'] },
    },
  }));
  const result = await scanProject(root);
  const status = result.evidenceStatus;
  assert.equal(status.nodes.root.stale, true);
  assert.equal(status.nodes.root.brokenEvidence[0].file, 'src/missing.ts');
  assert.deepEqual(status.modules.api.uncoveredAddedFiles, ['src/new.ts']);
  assert.deepEqual(status.modules.api.dirtyStations, ['st:api:start', 'st:api:stop']);
  assert.deepEqual(status.modules.api.affectedFlows, ['run', 'step-only']);
  assert.equal(status.modules.api.brokenEvidence[0].reason, 'missing');
  // Unmapped territory should flag tracked source dir `scripts` and NOT `docs`.
  assert.deepEqual(result.unmappedTerritories.map(u => u.path), ['scripts']);
  // Verify validate deduplicates broken_evidence & stale_evidence across nodes and modules.
  const model = compileFractalModel(result);
  const movedBroken = model.validation.warnings.filter(w => w.code === 'broken_evidence' && w.file === 'src/moved.js');
  assert.equal(movedBroken.length, 1, 'broken_evidence must not be duplicated between node and module');
  const apiStale = model.validation.warnings.filter(w => w.code === 'stale_evidence' && w.moduleId === 'api');
  assert.equal(apiStale.length, 1, 'stale_evidence must not be duplicated for the same broken child');
});

test('windows-style backslash paths in authored config normalize to the same POSIX module graph', async t => {
  const { root, put } = fixture(t);
  put('src/core/a.ts', 'export const a = 1;');
  put('src/cli/b.ts', 'import { a } from "../core/a.js";\nexport const b = a;');
  put('.arch/arch.config.json', JSON.stringify({
    schemaVersion: 2,
    projectName: 'backslash-probe',
    rootId: 'system',
    modules: [
      { id: 'core', paths: ['src\\core'] },
      { id: 'cli', paths: ['src\\cli'] },
    ],
    exclude: [{ path: 'src\\core\\legacy', reason: 'vendored snapshot' }],
    forbidden: [],
  }));
  const { graph } = await scanProject(root, { archDir: '.arch' });
  assert.deepEqual(graph.nodes.map(node => [node.id, node.files]).sort(), [['cli', ['src/cli/b.ts']], ['core', ['src/core/a.ts']]]);
  assert.deepEqual(graph.edges.map(edge => [edge.from, edge.to]), [['cli', 'core']]);
});

test('no-AI discovery records source-bearing tooling directories as explicit excludes', async t => {
  const { root, put } = fixture(t);
  put('src/api/index.ts', 'export const api = 1;');
  put('src/core/index.ts', 'export const core = 2;');
  put('scripts/release.mjs', 'console.log("release");');
  put('docs/notes.md', '# notes only');
  const { config, unmappedTerritories } = await scanProject(root, { archDir: '.arch', init: true });
  assert.deepEqual(config.modules.map(module => module.id).sort(), ['api', 'core']);
  assert.deepEqual(config.exclude.map(entry => entry.path), ['scripts']);
  assert.deepEqual(unmappedTerritories, []);
});

test('SQL ignores reserved/system identifiers and does not emit inverted owner -> reader shared-db edge', async t => {
  const { root, put } = fixture(t);
  put('.arch/arch.config.json', JSON.stringify({
    schemaVersion: 2,
    projectName: 'sql-truth',
    modules: [
      { id: 'app', paths: ['src/app'] },
      { id: 'ops', paths: ['scripts'] },
    ],
  }));
  put('src/app/store.ts', `
    db.exec('CREATE TABLE IF NOT EXISTS ticket (id TEXT PRIMARY KEY)');
    db.exec('INSERT INTO ticket VALUES (?)');
    db.exec('SELECT name FROM sqlite_master WHERE type = "table"');
    const msg = 'SELECT * FROM set; UPDATE owner info failed';
  `);
  put('scripts/check.mjs', `
    db.prepare('SELECT id FROM ticket').all();
  `);
  const { graph } = await scanProject(root, { write: false });
  const tables = Object.keys(graph.dbIndex.tables);
  assert.deepEqual(tables, ['ticket']);
  assert.equal(graph.edges.find(e => e.id === 'app->ops'), undefined, 'owner must not depend on reader via inverted shared-db');
  const opsToApp = graph.edges.find(e => e.id === 'ops->app');
  assert.ok(opsToApp, 'reader must depend on DDL owner via database edge');
  assert.equal(opsToApp.kinds.database, 1);
});

test('native node:http prefix slicing, route tables, and scan.httpPrefixes role disambiguation extract FACT HTTP edges', async t => {
  const { root, put } = fixture(t);
  put('.arch/arch.config.json', JSON.stringify({
    schemaVersion: 2,
    projectName: 'http-native',
    modules: [
      { id: 'app', paths: ['src/app'] },
      { id: 'web', paths: ['src/web'] },
    ],
    scan: {
      httpPrefixes: ['/orchestrator/api/'],
      httpServerModules: ['app'],
    },
  }));
  put('src/app/v2-http.ts', `
    import type { IncomingMessage, ServerResponse } from 'node:http';
    export function handle(req: IncomingMessage, res: ServerResponse, url: URL) {
      const p = url.pathname.slice('/orchestrator/api/v2/'.length);
      if (p === 'desk') return res.end('ok');
      if (p.startsWith('commands/')) return res.end('cmd');
    }
  `);
  put('src/app/api.ts', `
    export interface Api {
      'GET /orchestrator/api/state': { ok: boolean };
    }
  `);
  put('src/web/client.ts', `
    export async function load() {
      await fetch('/orchestrator/api/v2/desk');
      await fetch('/orchestrator/api/state');
      return new EventSource('/orchestrator/api/v2/commands/run');
    }
  `);
  const { graph } = await scanProject(root, { write: false });
  const appNode = graph.nodes.find(n => n.id === 'app');
  const routePaths = appNode.surfaces.routes.map(r => r.path);
  assert.ok(routePaths.includes('/orchestrator/api/v2/desk'), 'sliced native pathname route extracted');
  assert.ok(routePaths.includes('/orchestrator/api/state'), 'typed route table extracted');
  const webToApp = graph.edges.find(e => e.id === 'web->app');
  assert.ok(webToApp && webToApp.kinds.http >= 2, 'web -> app HTTP calls linked to routes');
  assert.equal(graph.edges.find(e => e.id === 'app->web'), undefined, 'role disambiguation must prevent reverse fake edge');
});

test('built-in Tier-0 Rust & Go extractors resolve crates/go.mod and yield to external mode:override resolvers', async t => {
  const { root, put } = fixture(t);
  put('go.mod', 'module example.com/mono\n');
  put('go-gw/main.go', 'package main\nimport "example.com/mono/go-svc"\nfunc Start() { http.HandleFunc("/ping", h) }\n');
  put('go-svc/svc.go', 'package svc\nfunc Work() {}\n');
  put('rs-cli/Cargo.toml', '[package]\nname = "rs-cli"\n');
  put('rs-cli/src/main.rs', 'use rs_core::run;\n#[tauri::command]\npub fn ping() { run(); }\n');
  put('rs-core/Cargo.toml', '[package]\nname = "rs-core"\n');
  put('rs-core/src/lib.rs', 'pub fn run() {}\n');
  put('plugins/override-rs.mjs', `
    export default {
      name: 'override-rs',
      extensions: ['.rs'],
      mode: 'override',
      extractFile() { return { imports: [{ specifier: 'custom_override', line: 1 }] }; },
      resolveImport(from, entry) {
        if (entry.specifier === 'custom_override') return { moduleId: 'go-svc', file: 'go-svc/svc.go' };
        return null;
      },
    };
  `);
  put('.arch/arch.config.json', JSON.stringify({
    schemaVersion: 2,
    projectName: 'polyglot-tier0',
    modules: [
      { id: 'go-gw', paths: ['go-gw'] },
      { id: 'go-svc', paths: ['go-svc'] },
      { id: 'rs-cli', paths: ['rs-cli'] },
      { id: 'rs-core', paths: ['rs-core'] },
    ],
    exclude: [{ path: 'plugins', reason: 'test plugin' }],
    plugins: [{ use: './plugins/override-rs.mjs', mode: 'override' }],
  }));

  // Without allowPlugins -> built-in Tier-0 Rust/Go work out of the box!
  const builtinRes = await scanProject(root, { write: false });
  assert.ok(builtinRes.graph.edges.some(e => e.id === 'go-gw->go-svc'));
  assert.ok(builtinRes.graph.edges.some(e => e.id === 'rs-cli->rs-core'));
  assert.ok(builtinRes.graph.nodes.find(n => n.id === 'go-gw').surfaces.routes.some(r => r.path === '/ping'));
  assert.ok(builtinRes.graph.nodes.find(n => n.id === 'rs-cli').surfaces.exports.some(e => e.name === 'tauri:ping'));

  // With allowPlugins -> external mode:override MUST preempt built-in resolveImport!
  const overrideRes = await scanProject(root, { write: false, allowPlugins: true });
  assert.ok(overrideRes.graph.edges.some(e => e.id === 'rs-cli->go-svc'), 'external override resolver must take precedence over builtin:rust');
  assert.equal(overrideRes.graph.edges.some(e => e.id === 'rs-cli->rs-core'), false, 'builtin:rust must be bypassed when overridden');
});
