import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter, once } from 'node:events';
import { createFractalServer } from '../src/server/index.mjs';
import { scanProject } from '../src/scanner/index.mjs';
import { trySymlink } from './helpers/platform.mjs';

async function fixture(t, options = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fractal-http-'));
  const projectRoot = path.join(directory, 'repo'), archDir = path.join(directory, 'model');
  const viewerDir = path.join(directory, 'viewer'), coreDir = path.join(directory, 'core');
  for (const dir of [projectRoot, viewerDir, coreDir]) fs.mkdirSync(dir);
  fs.writeFileSync(path.join(projectRoot, 'schema.sql'), 'CREATE TABLE ledger(id integer);\nINSERT INTO ledger VALUES (1);');
  fs.writeFileSync(path.join(projectRoot, 'private.pem'), 'private material');
  for (const name of ['index.html', 'styles.css', 'app.js', 'embed.js', 'state.js', 'canvas.js', 'interactions.js', 'inspector.js', 'matrix.js']) {
    fs.writeFileSync(path.join(viewerDir, name), name);
  }
  fs.writeFileSync(path.join(coreDir, 'layout.mjs'), 'export const layout = true');
  fs.writeFileSync(path.join(coreDir, 'model.mjs'), 'private implementation');
  await scanProject(projectRoot, { archDir, init: true });
  const server = createFractalServer({ projectRoot, archDir, viewerDir, coreDir, port: 0, ...options });
  t.after(() => { server.close(); fs.rmSync(directory, { recursive: true, force: true }); });
  return { server, projectRoot, archDir, directory };
}

async function request(server, url, { method = 'GET', headers, writable = true } = {}) {
  const res = Object.assign(new EventEmitter(), {
    headers: {}, writableLength: 0, chunks: [],
    setHeader(name, value) { this.headers[name] = value; },
    writeHead(status, headers) { this.status = status; this.headersSent = true; Object.assign(this.headers, headers); },
    end(body) { this.body = String(body); },
    write(chunk) { this.chunks.push(chunk); return writable; },
    destroy() { this.destroyed = true; this.emit('close'); },
  });
  await server.listeners('request')[0]({ url, method, headers: { host: 'localhost', ...headers } }, res);
  return res;
}

test('public model, allowlisted static assets and last-good fallback use the selected directories', async t => {
  const { server, archDir, directory } = await fixture(t);
  const snapshot = await request(server, '/api/fractal');
  assert.equal(snapshot.status, 200);
  const model = JSON.parse(snapshot.body);
  assert.equal(model.preview, false);
  assert.equal(model.validation.ok, true);
  assert.ok(!snapshot.body.includes(directory));
  for (const field of ['archDir', 'projectRoot', 'fileGraph']) assert.equal(Object.hasOwn(model, field), false);
  for (const [url, body] of [['/', 'index.html'], ['/viewer/app.js', 'app.js'], ['/viewer/embed.js', 'embed.js'],
    ['/viewer/state.js', 'state.js'], ['/viewer/canvas.js', 'canvas.js'], ['/viewer/interactions.js', 'interactions.js'],
    ['/viewer/inspector.js', 'inspector.js'], ['/viewer/matrix.js', 'matrix.js'],
    ['/viewer/styles.css', 'styles.css'], ['/core/layout.mjs', 'export const layout = true']]) {
    assert.equal((await request(server, url)).body, body);
  }
  assert.equal((await request(server, '/core/model.mjs')).status, 404);
  const factsFile = path.join(archDir, 'facts.json'), saved = fs.readFileSync(factsFile);
  fs.writeFileSync(factsFile, '{');
  assert.equal((await request(server, '/api/fractal')).body, snapshot.body);
  fs.writeFileSync(factsFile, saved);
  const specFile = path.join(archDir, 'fractal.json'), spec = JSON.parse(fs.readFileSync(specFile));
  spec.nodes[spec.rootId].name = 'Reloaded';
  fs.writeFileSync(specFile, JSON.stringify(spec));
  assert.equal(JSON.parse((await request(server, '/api/fractal')).body).nodes[spec.rootId].name, 'Reloaded');
});

test('evidence distinguishes invalid parameters from denied paths and drops unavailable SQL rows', async t => {
  const { server, projectRoot, archDir, directory } = await fixture(t);
  const factsFile = path.join(archDir, 'facts.json'), facts = JSON.parse(fs.readFileSync(factsFile));
  fs.writeFileSync(path.join(directory, 'outside.sql'), 'outside');
  const aliased = trySymlink(path.join(directory, 'outside.sql'), path.join(projectRoot, 'alias.sql'));
  facts.graph.dbEdges.find(e => e.to === 'ledger').samplesByKind.write = [
    { file: 'alias.sql', line: 1, operation: 'write' }, { file: 'private.pem', line: 1, operation: 'write' },
  ];
  fs.writeFileSync(factsFile, JSON.stringify(facts));
  const get = url => request(server, url);
  const ev = '/api/evidence?file=';
  assert.equal(JSON.parse((await get(ev + 'schema.sql&line=2&radius=0')).body).content, 'INSERT INTO ledger VALUES (1);');
  const denied = ['private.pem', '..%2Foutside.sql', '%2Ftmp%2Foutside.sql'];
  if (aliased) denied.push('alias.sql');
  else t.diagnostic('symlink privilege unavailable; skipping aliased SQL sample assertion');
  for (const suffix of denied) {
    assert.equal((await get(ev + suffix)).status, 403);
  }
  for (const url of [ev, ev + 'schema.sql&line=0', ev + 'schema.sql&radius=x', '/api/sql-evidence']) {
    assert.equal((await get(url)).status, 400);
  }
  const rows = JSON.parse((await get('/api/sql-evidence?target=ledger')).body);
  assert.deepEqual(rows.map(row => row.snippet.file), ['schema.sql']);
  assert.equal((await get('/api/sql-evidence?target=unknown')).status, 404);
});

test('preview and host checks apply before scanning, same-origin scans refresh the index in-process', async t => {
  const { server, projectRoot, archDir } = await fixture(t);
  assert.equal((await request(server, '/api/fractal', { headers: { host: 'other.test' } })).status, 403);
  for (const headers of [{ origin: 'https://other.test' }, { 'sec-fetch-site': 'cross-site' }]) {
    assert.equal((await request(server, '/api/scan', { method: 'POST', headers })).status, 403);
  }
  fs.writeFileSync(path.join(projectRoot, 'server.py'), '@app.get("/new")\ndef new(): pass\n');
  fs.writeFileSync(path.join(archDir, 'facts.json'), '{');
  const pending = request(server, '/api/scan', { method: 'POST', headers: { origin: 'http://localhost' } });
  // The POST registers the in-flight guard synchronously, so this observation never races the worker.
  assert.equal(server.scanInFlight(), true, 'the scan guard must be set before the concurrent request');
  assert.equal((await request(server, '/api/scan', { method: 'POST' })).status, 409);
  const done = await pending;
  assert.equal(done.status, 200, 'scan request failed: ' + done.body);
  assert.equal(JSON.parse(done.body).code, 0);
  assert.equal(server.scanInFlight(), false, 'the guard must be released once the scan finishes');
  const refreshed = await request(server, '/api/fractal');
  assert.equal(refreshed.status, 200, 'model request failed: ' + refreshed.body);
  assert.ok(JSON.parse(refreshed.body).searchIndex.routes.some(route => route.path === '/new'));
  const preview = (await fixture(t, { preview: true, allowedHosts: 'docs.test' })).server;
  assert.equal(JSON.parse((await request(preview, '/api/fractal', { headers: { host: 'docs.test' } })).body).preview, true);
  assert.equal((await request(preview, '/api/scan', { method: 'POST' })).status, 403);
});

test('SSE cap releases disconnected clients and backpressure closes a slow stream', async t => {
  const { server } = await fixture(t, { maxSseClients: 1 });
  const first = await request(server, '/events');
  assert.equal(first.headers['Content-Type'], 'text/event-stream');
  assert.equal((await request(server, '/events')).status, 503);
  first.destroy();
  const slow = await request(server, '/events', { writable: false });
  assert.equal(slow.destroyed, true);
  assert.equal((await request(server, '/events')).status, 200);
});

test('bound HTTP server serves a model and read-only preview when loopback listen is available', async t => {
  const { server } = await fixture(t, { preview: true });
  try {
    const ready = once(server, 'listening');
    server.fractalListen();
    await ready;
  } catch (err) {
    if (['EPERM', 'EACCES'].includes(err.code)) return t.skip('Loopback binding denied by runtime');
    throw err;
  }
  const base = 'http://127.0.0.1:' + server.address().port;
  assert.equal((await (await fetch(base + '/api/fractal')).json()).preview, true);
  assert.equal((await fetch(base + '/api/scan', { method: 'POST' })).status, 403);
});

test('server serves invalid models (port conservation & invalid_root), emits SSE data parse-error on corrupt JSON, and honors HTTPS proxy origin', async t => {
  const { server, archDir } = await fixture(t, { allowedHosts: 'docs.test' });

  // 1. Prime cache with valid model.
  const goodRes = await request(server, '/api/fractal');
  assert.equal(goodRes.status, 200);
  const specFile = path.join(archDir, 'fractal.json');
  const originalSpec = fs.readFileSync(specFile, 'utf8');

  // 2. Break port conservation -> server MUST still return 200 with validation.ok === false and errors.
  const brokenConservation = JSON.parse(originalSpec);
  brokenConservation.nodes[brokenConservation.rootId].links = [];
  fs.writeFileSync(specFile, JSON.stringify(brokenConservation));
  const invalidRes = await request(server, '/api/fractal');
  assert.equal(invalidRes.status, 200);
  const invalidModel = JSON.parse(invalidRes.body);
  assert.equal(invalidModel.validation.ok, false);
  assert.ok(invalidModel.validation.errors.length > 0);

  // 3. Break rootId -> server MUST still return 200 with invalid_root error.
  const brokenRoot = JSON.parse(originalSpec);
  brokenRoot.rootId = 'nonexistent-root';
  fs.writeFileSync(specFile, JSON.stringify(brokenRoot));
  const invalidRootRes = await request(server, '/api/fractal');
  assert.equal(invalidRootRes.status, 200);
  const invalidRootModel = JSON.parse(invalidRootRes.body);
  assert.equal(invalidRootModel.validation.ok, false);
  assert.ok(invalidRootModel.validation.errors.some(e => e.code === 'invalid_root'));

  // 4. Corrupt JSON -> /api/fractal preserves last-good cache AND SSE broadcasts parse-error on default data: channel (never event: error).
  const sse = await request(server, '/events');
  fs.writeFileSync(specFile, '{ broken json');
  const fallbackRes = await request(server, '/api/fractal');
  assert.equal(fallbackRes.status, 200);
  assert.equal(fallbackRes.body, invalidRootRes.body);
  server._broadcastChanges(['fractal.json']);
  const lastChunk = sse.chunks.at(-1);
  assert.ok(lastChunk.startsWith('data: '), 'SSE parse-error must use default data channel');
  assert.ok(!lastChunk.includes('event: error'), 'SSE must never use browser-reserved event: error');
  const payload = JSON.parse(lastChunk.slice(6).trim());
  assert.equal(payload.type, 'parse-error');
  assert.ok(payload.message.length > 0);

  // 5. Repair JSON -> SSE broadcasts update and /api/fractal recovers.
  fs.writeFileSync(specFile, originalSpec);
  server._broadcastChanges(['fractal.json']);
  const recoveredPayload = JSON.parse(sse.chunks.at(-1).slice(6).trim());
  assert.equal(recoveredPayload.type, 'update');
  const recoveredRes = await request(server, '/api/fractal');
  assert.equal(JSON.parse(recoveredRes.body).validation.ok, true);
  sse.destroy();

  // 6. Reverse-proxy HTTPS origin check allows https://docs.test and rejects cross-origin.
  const httpsScan = await request(server, '/api/scan', {
    method: 'POST',
    headers: { host: 'docs.test', origin: 'https://docs.test', 'x-forwarded-proto': 'https' },
  });
  assert.equal(httpsScan.status, 200);
  const evilScan = await request(server, '/api/scan', {
    method: 'POST',
    headers: { host: 'docs.test', origin: 'https://evil.test', 'x-forwarded-proto': 'https' },
  });
  assert.equal(evilScan.status, 403);
});


test('a failed scan releases the in-flight guard and reports the worker reason', async t => {
  const { server, archDir } = await fixture(t);
  const configFile = path.join(archDir, 'arch.config.json');
  const saved = fs.readFileSync(configFile);
  fs.writeFileSync(configFile, JSON.stringify({
    schemaVersion: 2, rootId: 'system', exclude: [], forbidden: [],
    modules: [{ id: 'boom', paths: ['..\\escaped'] }],
  }));
  const failed = await request(server, '/api/scan', { method: 'POST', headers: { origin: 'http://localhost' } });
  assert.equal(failed.status, 500);
  assert.match(JSON.parse(failed.body).error, /扫描失败/);
  assert.equal(server.scanInFlight(), false, 'a failed scan must release the guard');
  fs.writeFileSync(configFile, saved);
  const recovered = await request(server, '/api/scan', { method: 'POST', headers: { origin: 'http://localhost' } });
  assert.equal(recovered.status, 200, recovered.body);
  assert.equal(JSON.parse(recovered.body).code, 0);
});

