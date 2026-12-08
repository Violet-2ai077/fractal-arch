import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import { censusProject, scanProject } from '../src/scanner/index.mjs';
import { compileFractalModel } from '../src/core/model.mjs';

function makeRepo(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fractal-census-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const put = (rel, content = '') => {
    const dest = path.join(root, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, content);
  };
  const git = (dir, ...args) => execFileSync('git', ['-C', path.join(root, dir), ...args], { stdio: 'ignore' });
  return { root, put, git };
}

test('census reports gitIgnored directories without descending and counts tracked vs untracked files', t => {
  const { root, put, git } = makeRepo(t);
  git('.', 'init', '-q');
  git('.', 'config', 'user.email', 'test@example.com');
  git('.', 'config', 'user.name', 'Test');
  put('.gitignore', 'ignored_dir/\n*.log\n');
  put('ignored_dir/deep/secret.py', 'print("should never walk")');
  put('services/api/index.ts', 'export const ok = true;');
  put('services/api/package.json', '{"name":"api"}');
  put('services/api/untracked.ts', 'export const draft = 1;');
  git('.', 'add', '.gitignore', 'services/api/index.ts', 'services/api/package.json');

  const census = censusProject(root, { depth: 2 });
  assert.equal(census.hasGit, true);
  assert.equal(census.truncated, false);
  const ignored = census.directories.find(d => d.path === 'ignored_dir');
  assert.equal(ignored.gitIgnored, true);
  assert.equal(ignored.trackedFiles, 0);
  assert.equal(ignored.untrackedFiles, 0);
  assert.equal(census.directories.some(d => d.path.startsWith('ignored_dir/')), false);

  const api = census.directories.find(d => d.path === 'services/api');
  assert.equal(api.trackedFiles, 2);
  assert.equal(api.untrackedFiles, 1);
  assert.ok(api.markers.includes('package.json'));
  assert.equal(api.extHistogram['.ts'], 2);
});

test('non-git directory walk enforces maxEntriesPerDir / maxTotalWalk and marks truncated', t => {
  const { root, put } = makeRepo(t);
  for (let i = 0; i < 30; i++) put(`huge/file-${i}.py`, 'x = 1');
  const census = censusProject(root, { depth: 2, maxEntriesPerDir: 10, maxTotalWalk: 15 });
  assert.equal(census.hasGit, false);
  assert.equal(census.truncated, true);
  const huge = census.directories.find(d => d.path === 'huge');
  assert.equal(huge.truncated, true);
  assert.equal(huge.hint, 'truncated-large-dir');
});

test('multi-subproject repo with stray vendored Python package supports exclude and merge with zero pollution', async t => {
  const { root, put, git } = makeRepo(t);
  git('.', 'init', '-q');
  git('.', 'config', 'user.email', 'test@example.com');
  git('.', 'config', 'user.name', 'Test');
  put('services/api/package.json', '{"name":"@corp/api"}');
  put('services/api/src/server.ts', "import { sign } from '@corp/sdk';\napp.get('/orders', sign);");
  put('services/api-py-helper/helper.py', 'def enrich(): return 1');
  put('services/py-vendor-pkg/vendored.py', 'import os\ndef external_lib(): pass');
  put('packages/sdk/package.json', '{"name":"@corp/sdk"}');
  put('packages/sdk/index.ts', 'export function sign() {}');
  put('docs/guide.md', '# Guide');
  git('.', 'add', '.');

  const census = censusProject(root, { depth: 2 });
  assert.ok(census.directories.some(d => d.path === 'services/py-vendor-pkg'));
  assert.ok(census.directories.some(d => d.path === 'services/api-py-helper'));

  // Author arch.config.json: merge api-py-helper into api, explicitly exclude py-vendor-pkg, declare virtual store.
  put('.arch/arch.config.json', JSON.stringify({
    schemaVersion: 2,
    projectName: 'corp-monorepo',
    rootId: 'system',
    modules: [
      { id: 'api', label: 'API Service', role: 'process', paths: ['services/api', 'services/api-py-helper'] },
      { id: 'sdk', label: 'Shared SDK', role: 'foundation', paths: ['packages/sdk'] },
      { id: 'postgres', label: 'Main DB', role: 'store', paths: [] },
    ],
    exclude: [
      { path: 'services/py-vendor-pkg', reason: 'Vendored third-party Python package' },
    ],
  }, null, 2));

  const result = await scanProject(root, { init: true });
  assert.deepEqual(result.graph.nodes.map(n => n.id), ['api', 'sdk', 'postgres']);
  const apiNode = result.graph.nodes.find(n => n.id === 'api');
  assert.ok(apiNode.files.includes('services/api/src/server.ts'));
  assert.ok(apiNode.files.includes('services/api-py-helper/helper.py'));
  assert.ok(!result.graph.nodes.flatMap(n => n.files).some(f => f.includes('py-vendor-pkg')));
  assert.deepEqual(result.unmappedTerritories, []);

  const model = compileFractalModel(result);
  assert.equal(model.validation.ok, true);
  assert.equal(model.nodes['mod:postgres'].dbBay, 'postgres');
  assert.deepEqual(model.nodes['mod:postgres'].children, []);
});

test('non-git workspace containing nested git subrepo respects subrepo .gitignore in root stats', t => {
  const { root, put, git } = makeRepo(t);
  put('service-a/.gitignore', 'secret_build/\n');
  put('service-a/app.ts', 'export const a = 1;');
  put('service-a/secret_build/generated.ts', 'export const noise = 1;');
  git('service-a', 'init', '-q');
  git('service-a', 'config', 'user.email', 'test@example.com');
  git('service-a', 'config', 'user.name', 'Test');
  git('service-a', 'add', '.gitignore', 'app.ts');

  const census = censusProject(root, { depth: 2 });
  const rootEntry = census.directories.find(d => d.path === '.');
  assert.equal(rootEntry.trackedFiles, 2);
  assert.equal(rootEntry.untrackedFiles, 0);
  assert.ok(!rootEntry.sampleFiles.some(f => f.includes('secret_build')));
});
