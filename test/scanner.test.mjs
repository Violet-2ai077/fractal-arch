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

test('single TS repository discovers roots, routes and imports, omits noise and preserves authored input', t => {
  const { root, put, git } = fixture(t);
  git('.', 'init', '-q');
  put('src/api.ts', "import { save } from '../store/db.js';\napp.post('/widgets', save)");
  put('store/db.ts', 'export function save() {}');
  for (const name of ['.arch', '.codex', '.codex-tasks', '.agents', '.bugfixops', 'venv', 'vendor', 'site-packages',
    'node_modules', '__pycache__', 'dist', 'target', 'artifacts', 'tasks', '.nuxt', '.next']) put('src/' + name + '/hidden.ts', 'ignored');
  put('src/huge.ts', 'x'.repeat(512 * 1024 + 1));
  put('src/binary.ts', Buffer.from([1, 0, 2]));
  put('src/bundle.min.js', 'ignored');
  const options = { archDir: 'facts', init: true };
  const result = scanProject(root, options);
  assert.deepEqual(result.graph.nodes.flatMap(n => n.files), ['src/api.ts', 'store/db.ts']);
  assert.deepEqual(result.graph.nodes.flatMap(n => n.dirtyFiles), ['src/api.ts', 'store/db.ts']);
  assert.equal(result.graph.edges[0].id, 'src->store');
  const arch = path.join(root, 'facts');
  assert.deepEqual(fs.readdirSync(arch).sort(), ['arch.config.json', 'blueprint.status.json', 'diff.summary.json', 'fractal.json', 'graph.raw.json']);
  const model = loadFractalModel(arch);
  assert.equal(model.validation.ok, true);
  assert.equal(model.scaffolded, true);
  assert.equal(model.searchIndex.routes[0].line, 2);
  assert.equal(model.nodes[model.rootId].links.find(link => link.coveredEdges)?.epistemic.kind, 'FACT');
  const spec = JSON.parse(fs.readFileSync(path.join(arch, 'fractal.json')));
  spec.nodes[spec.rootId].name = 'Authored title';
  put('facts/fractal.json', JSON.stringify(spec));
  scanProject(root, options);
  assert.equal(loadFractalModel(arch).nodes[spec.rootId].name, 'Authored title');
});

test('scan ignores binary artifacts and reports an oversized UTF-8 source file', t => {
  const { root, put } = fixture(t);
  const scanLimit = 512 * 1024;
  put('src/font.otf', Buffer.from('OTTO\0'));
  put('src/model.gguf', Buffer.concat([Buffer.from('GGUF'), Buffer.alloc(scanLimit)]));
  put('src/cache.db', Buffer.from('SQLite format 3\0'));
  put('src/oversized.ts', '// ' + '界'.repeat(Math.ceil(scanLimit / 3)));
  put('src/entry.ts', 'export const ready = true');

  const { graph } = scanProject(root, { write: false });
  assert.deepEqual(graph.nodes.flatMap(node => node.files), ['src/entry.ts']);
  assert.equal(graph.skippedOversizeFiles, 1);
});

test('manifest workspace combines subrepo status, package, HTTP, queue and shared table evidence', t => {
  const { root, put, git } = fixture(t);
  put('systemsmith.yaml', `metadata:
  id: lab
  name: 'Data # Lab'
spec:
  projects:
    - id: api
      path: backend
      name: Web API
    - path: worker
      id: jobs
    - id: signing
      path: signing-kit
    - id: schema
      path: schema
  services:
    - name: ignored
      path: somewhere-else
`);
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
  const result = scanProject(root, opts);
  assert.equal(fs.existsSync(path.join(root, '.arch')), false);
  assert.equal(result.config.rootId, 'lab');
  assert.equal(result.config.projectName, 'Data # Lab');
  assert.equal(result.graph.nodes.length, 4);
  const api = result.graph.nodes.find(n => n.id === 'api'), jobs = result.graph.nodes.find(n => n.id === 'jobs');
  assert.deepEqual(api.dirtyFiles, ['backend/views.py']);
  assert.deepEqual(jobs.dirtyFiles, ['worker/service.py']);
  assert.deepEqual(jobs.surfaces.routes, [{ method: 'POST', path: '/process', line: 1, file: 'worker/service.py' }]);
  assert.equal(api.surfaces.routes[0].path, '/items/');
  assert.equal(result.graph.edges.find(e => e.id === 'api->signing').samples[0].line, 1);
  assert.deepEqual(Object.keys(result.graph.edges.find(e => e.id === 'api->jobs').kinds).sort(), ['http', 'queue', 'shared-db']);
  assert.deepEqual(result.graph.database.moduleSummaries.jobs, { read: 1, write: 0, fn: 0 });
  assert.equal(result.graph.dbIndex.functions.rollup.definedLine, 2);
  const model = compileFractalModel(result);
  assert.deepEqual(model.validation.errors, []);
  assert.ok(model.nodes.lab.links.filter(link => link.coveredEdges).every(link => link.epistemic.kind === 'FACT'));
  assert.equal(model.nodes['unit:schema'].role, 'store');
  assert.equal(model.nodes['unit:signing'].role, 'foundation');
  assert.deepEqual(result.spec, scanProject(root, opts).spec);
});

test('monorepo TS aliases, scoped packages and Vue scripts resolve to real modules', t => {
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
  const { graph } = scanProject(root, { write: false });
  assert.equal(graph.edges.find(e => e.id === 'site->lib').runtimeCount, 2);
  assert.equal(graph.edges.find(e => e.id === 'site->api').kind, 'http');
});

test('explicit config wins over a manifest and custom architecture directories retain the project evidence root', t => {
  const { root, put } = fixture(t);
  const arch = fs.mkdtempSync(path.join(os.tmpdir(), 'fractal-architecture-'));
  t.after(() => fs.rmSync(arch, { recursive: true, force: true }));
  const config = { modules: [{ id: 'selected', paths: ['.'] }], ignore: ['**/generated/**', 'tmp'] };
  fs.writeFileSync(path.join(arch, 'arch.config.json'), JSON.stringify(config));
  put('systemsmith.yaml', 'spec:\n  projects:\n    - path: other\n      id: other');
  put('src/main.py', 'def run(): pass');
  put('src/generated/skip.py', 'pass');
  put('tmp/skip.sql', 'SELECT 1');
  const { graph } = scanProject(root, { archDir: arch });
  assert.deepEqual(graph.nodes[0].files, ['src/main.py', 'systemsmith.yaml']);
  const model = loadFractalModel(arch, { projectRoot: root });
  assert.equal(model.projectRoot, root);
  assert.equal(model.validation.ok, true);
  assert.equal(model.scaffolded, true);
  assert.equal(fs.existsSync(path.join(arch, 'fractal.json')), false);
  const allowed = buildEvidenceAllowlist(model, graph);
  assert.equal(readEvidenceSnippet(model.projectRoot, 'src/main.py', 1, 0, allowed).content, 'def run(): pass');
});

test('child git directories take precedence over loose source folders, non-git and empty roots are valid', t => {
  const { root, put, git } = fixture(t);
  assert.equal(compileFractalModel(scanProject(root, { write: false })).validation.ok, true);
  for (const dir of ['first', 'second', 'other']) put(dir + '/main.go', 'package main');
  git('first', 'init', '-q');
  git('second', 'init', '-q');
  assert.deepEqual(discoverProject(root).modules.map(m => m.id), ['first', 'second']);
});

test('CLI scan, validate and export share project-relative arch-dir semantics', t => {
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
  run('scan', '--init');
  assert.equal(JSON.parse(run('validate', '--json')).ok, true);
  const out = path.join(root, 'export.json');
  run('export', '--out', out);
  const body = fs.readFileSync(out, 'utf8');
  assert.equal(JSON.parse(body).validation.ok, true);
  assert.ok(!body.includes(root));
  const spec = path.join(root, 'reports/fractal/fractal.json');
  const authored = JSON.parse(fs.readFileSync(spec));
  authored.nodes[authored.rootId].links = [];
  fs.writeFileSync(spec, JSON.stringify(authored));
  assert.throws(() => run('validate', '--json'), { status: 1 });
});

test('ORM queries bind to declared models and SQL function calls retain operation-specific evidence', t => {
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
  const { graph } = scanProject(root, { write: false });
  assert.equal(graph.dbIndex.tables.audit_log.definedIn, 'schema/tables.sql');
  assert.equal(graph.dbIndex.tables.audit_log.references.svc.counts.read, 1);
  assert.equal(graph.dbIndex.tables.state.references.svc.counts.write, 1);
  assert.equal(graph.dbIndex.tables.labels.references.svc.counts.write, 1);
  assert.equal(graph.dbIndex.functions.audit_count.references.schema.counts.fn, 2);
  assert.ok(!graph.dbIndex.tables.Mystery && !graph.dbIndex.tables.audit_count);
});

test('blueprint stations, flows, and authored node evidence share coverage and report staleness', t => {
  const { root, put, git } = fixture(t);
  git('.', 'init', '-q');
  put('.arch/arch.config.json', JSON.stringify({ modules: [{ id: 'api', paths: ['src'] }] }));
  put('src/entry.js', 'export function run() {}');
  put('src/contract.ts', 'export type Key = string');
  put('src/new.ts', 'export const fresh = true');
  put('src/action.ts', 'export const action = true');
  put('.arch/blueprints/pipeline.json', JSON.stringify({ moduleId: 'api', stations: [
    { id: 'start', evidenceFiles: ['src/entry.js'] }, { id: 'stop', evidenceFiles: ['src/moved.js'] }],
    flows: [{ id: 'run', steps: [{ stationId: 'start' }], evidenceFiles: ['src/action.ts'] }] }));
  put('.arch/fractal.json', JSON.stringify({ rootId: 'root', nodes: { root: { children: ['mod:api'],
    evidenceFiles: ['src/contract.ts', 'src/missing.ts'] } } }));
  const { blueprintStatus: status } = scanProject(root);
  assert.equal(status.nodes.root.stale, true);
  assert.equal(status.nodes.root.brokenEvidence[0].file, 'src/missing.ts');
  assert.deepEqual(status.modules.api.uncoveredAddedFiles, ['src/new.ts']);
  assert.deepEqual(status.modules.api.dirtyStations, ['start', 'stop']);
  assert.deepEqual(status.modules.api.affectedFlows, ['run']);
  assert.equal(status.modules.api.brokenEvidence[0].reason, 'missing');
});
