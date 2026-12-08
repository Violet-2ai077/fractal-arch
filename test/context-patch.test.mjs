import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import { scanProject } from '../src/scanner/index.mjs';
import { buildAgentContext } from '../src/agent/context.mjs';
import { patchFractalSpec } from '../src/agent/patch.mjs';
import { installBuiltinSkill, readBuiltinSkill } from '../src/agent/skill.mjs';

function makeRepo(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fractal-agent-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const put = (rel, text) => {
    const dest = path.join(root, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, text);
  };
  return { root, put };
}

test('context builds overview and focused evidence packs with deterministic token budget truncation', async t => {
  const { root, put } = makeRepo(t);
  put('src/api/server.ts', "import { query } from '../store/db.js';\napp.get('/items', query);\nexport function start() {}");
  put('src/api/helper.ts', 'export const a = 1; export const b = 2;');
  put('src/store/db.ts', 'export function query() { return 1; }');
  for (let i = 0; i < 25; i++) put(`src/api/extra-${i}.ts`, `export const v${i} = ${i};`);
  await scanProject(root, { init: true });

  const overview = buildAgentContext(root, { budget: 6000 });
  assert.equal(overview.mode, 'overview');
  assert.equal(overview.focus, 'system');
  assert.ok(overview.modules.length === 2);
  assert.ok(overview.missingSemantics.length >= 1);

  const focused = buildAgentContext(root, { focus: 'mod:api', budget: 6000 });
  assert.equal(focused.mode, 'focus');
  assert.equal(focused.focus, 'mod:api');
  assert.equal(focused.moduleFacts.moduleId, 'api');
  assert.ok(focused.moduleFacts.files.length >= 25);

  // Small budget triggers deterministic truncation and reports truncatedCount > 0.
  const tight = buildAgentContext(root, { focus: 'mod:api', budget: 400 });
  assert.ok(tight.budget.truncatedCount > 0);
  assert.ok(tight.moduleFacts.files.length < focused.moduleFacts.files.length);
});

test('patch supports shallow merge, full replace, removeNode, concept upsert, scaffolded flag, and atomic batch', async t => {
  const { root, put } = makeRepo(t);
  put('src/api/index.ts', "import { save } from '../db/repo.js';\nexport function handle() { return save(); }");
  put('src/db/repo.ts', 'export function save() { return true; }');
  await scanProject(root, { init: true });

  // 1. Default shallow merge preserves existing children/links/ports while updating summary & why.
  const m1 = patchFractalSpec(root, {
    operations: [{ op: 'mergeNode', nodeId: 'mod:api', value: { summary: 'Handles HTTP requests', why: 'Single entry' } }],
  });
  assert.equal(m1.ok, true);
  let spec = JSON.parse(fs.readFileSync(path.join(root, '.arch/fractal.json'), 'utf8'));
  assert.equal(spec.nodes['mod:api'].summary, 'Handles HTTP requests');
  assert.ok(spec.nodes['mod:api'].children.length >= 1, 'shallow merge must preserve children');

  // 2. Atomic batch: upsert concept + set scaffolded: false + merge root summary in one write.
  const m2 = patchFractalSpec(root, {
    scaffolded: false,
    operations: [
      { op: 'mergeNode', nodeId: 'system', value: { summary: 'Demo system', invariants: ['Strict boundaries'] } },
      { op: 'mergeNode', nodeId: 'mod:db', value: { invariants: ['Strict boundaries for storage'] } },
      { op: 'upsertConcept', id: 'boundaries', value: { name: 'Strict Boundaries', summary: 'Boundary defense', pattern: 'Strict boundaries' } },
    ],
  });
  assert.equal(m2.ok, true);
  assert.equal(m2.scaffolded, false);

  // 3. Invalid batch operation must NOT partially mutate fractal.json on disk.
  const before = fs.readFileSync(path.join(root, '.arch/fractal.json'), 'utf8');
  assert.throws(() => patchFractalSpec(root, {
    operations: [
      { op: 'mergeNode', nodeId: 'system', value: { name: 'ShouldRollback' } },
      { op: 'replaceNode', nodeId: 'mod:api', value: { name: '', role: 'invalid-role' } },
    ],
  }));
  assert.equal(fs.readFileSync(path.join(root, '.arch/fractal.json'), 'utf8'), before);

  // 4. Replace and removeNode operations.
  patchFractalSpec(root, {
    operations: [
      { op: 'replaceNode', nodeId: 'comp:temp', value: { name: 'Temp', role: 'component', inputs: [], outputs: [] } },
      { op: 'removeNode', nodeId: 'comp:temp' },
    ],
  });
  spec = JSON.parse(fs.readFileSync(path.join(root, '.arch/fractal.json'), 'utf8'));
  assert.equal(spec.nodes['comp:temp'], undefined);
});

test('skill module and CLI commands (context, patch --batch, skill --print/--install) work end-to-end', async t => {
  const { root, put } = makeRepo(t);
  put('src/app/index.ts', "import { calc } from '../lib/math.js';\nexport const out = calc();");
  put('src/lib/math.ts', 'export function calc() { return 42; }');

  const skillText = readBuiltinSkill();
  assert.ok(skillText.includes('fractal-arch census'));
  assert.ok(skillText.includes('fractal-arch patch'));
  const installDir = path.join(root, 'installed-skills');
  const installedPath = installBuiltinSkill(installDir);
  assert.equal(fs.readFileSync(installedPath, 'utf8'), skillText);

  const cli = fileURLToPath(new URL('../bin/fractal-arch.mjs', import.meta.url));
  const runCli = (args, input) => execFileSync(process.execPath, [cli, ...args], {
    encoding: 'utf8',
    ...(input !== undefined && { input }),
  });

  assert.equal(runCli(['skill', '--print']), skillText);
  runCli(['scan', root, '--arch-dir', 'custom-arch', '--init', '--json']);
  const ctx = JSON.parse(runCli(['context', root, '--arch-dir', 'custom-arch', '--focus', 'mod:app', '--json']));
  assert.equal(ctx.focus, 'mod:app');

  const batchPayload = JSON.stringify({
    scaffolded: false,
    operations: [
      { op: 'mergeNode', nodeId: 'system', value: { summary: 'CLI synthesized system' } },
      { op: 'mergeNode', nodeId: 'mod:app', value: { summary: 'App entry' } },
    ],
  });
  const patchRes = JSON.parse(runCli(['patch', root, '--arch-dir', 'custom-arch', '--batch', '-', '--json'], batchPayload));
  assert.equal(patchRes.ok, true);
  assert.equal(patchRes.scaffolded, false);

  const valRes = JSON.parse(runCli(['validate', root, '--arch-dir', 'custom-arch', '--strict', '--json']));
  assert.equal(valRes.ok, true);

  // Fresh clone scenario: delete facts.json and run `context` -> must auto-scan in-memory and populate moduleFacts.
  const factsPath = path.join(root, 'custom-arch', 'facts.json');
  fs.rmSync(factsPath);
  assert.equal(fs.existsSync(factsPath), false);
  const freshCtx = JSON.parse(runCli(['context', root, '--arch-dir', 'custom-arch', '--focus', 'mod:app', '--json']));
  assert.equal(fs.existsSync(factsPath), false, 'context fallback scan should remain read-only');
  assert.ok(freshCtx.moduleFacts.files.includes('src/app/index.ts'));
  assert.ok(freshCtx.moduleFacts.crossModuleEdges.some(e => e.id === 'app->lib'));
});
