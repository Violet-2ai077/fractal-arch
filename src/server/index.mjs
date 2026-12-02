import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { Worker, workerData, parentPort } from 'node:worker_threads';
import { scanProject } from '../scanner/index.mjs';
import { fileURLToPath } from 'node:url';
import { buildEvidenceAllowlist, loadFractalModel, readEvidenceSnippet, withDatabase } from '../core/model.mjs';

const sourceDir = fileURLToPath(new URL('../', import.meta.url));
const snapshotArtifacts = ['fractal.json', 'arch.config.json', 'arch.catalog.json', 'graph.raw.json',
  'subgraphs.json', 'diff.summary.json', 'blueprint.status.json'];
const artifactDirectories = ['blueprints', 'interiors'];
// The scan shares the process but leaves its HTTP event loop available to other clients.
if (parentPort && workerData?.operation === 'fractal-scan') {
  const { graph } = scanProject(workerData.projectRoot, { archDir: workerData.archDir });
  parentPort.postMessage({ code: 0, output: graph.nodes.length + ' modules, ' + graph.edges.length + ' edges' });
}

export function publicFractalModel({ archDir, projectRoot, ...model }, preview = false) {
  // Authored evidence can be stale or contain machine-local paths. Preserve URL paths on routes.
  const pathFields = new Set(['file', 'entry', 'definedIn', 'renamedTo', 'dirtyFiles', 'evidenceFiles',
    'uncoveredAddedFiles', 'from', 'to']);
  const localRoots = [archDir, projectRoot].filter(root => root && path.isAbsolute(root) && root !== path.parse(root).root)
    .sort((a, b) => b.length - a.length);
  function portable(value, field) {
    if (typeof value === 'string') {
      if (pathFields.has(field) && (path.isAbsolute(value) || path.win32.isAbsolute(value))) return null;
      for (const root of localRoots) value = value.replaceAll(root + path.sep, '').replaceAll(root, '.');
    } else if (Array.isArray(value)) {
      return value.map(item => portable(item, field)).filter(item => item !== null);
    } else if (value && typeof value === 'object') {
      const entries = Object.entries(value);
      return Object.fromEntries(entries.map(([key, item]) => [key, portable(item, key)]));
    }
    return value;
  }
  return { ...portable(model), preview };
}
const maxSseBacklog = 65536;
const maxSqlRows = 40;
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const json = (res, value, status = 200) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(value));
};

function snapshotCache(archDir, rootDir, preview) {
  const artifact = file => path.join(archDir, file);
  function fingerprint() {
    const files = [...snapshotArtifacts, 'arch.delta.json'];
    for (const directory of artifactDirectories) {
      if (!fs.existsSync(artifact(directory))) continue;
      for (const entry of fs.readdirSync(artifact(directory), { withFileTypes: true })) {
        if (entry.isFile() && entry.name.endsWith('.json')) files.push(directory + '/' + entry.name);
      }
    }
    return JSON.stringify(files.sort().map(file => {
      const stat = fs.statSync(artifact(file), { throwIfNoEntry: file === 'graph.raw.json' });
      return [file, stat?.ctimeMs, stat?.ino, stat?.size];
    }));
  }

  let cached, failed;
  return () => {
    let key;
    try {
      key = fingerprint();
      if (key === cached?.key || (cached && key === failed)) return cached;
      const graph = withDatabase(JSON.parse(fs.readFileSync(artifact('graph.raw.json'), 'utf8')));
      if (!Array.isArray(graph.nodes) || !Array.isArray(graph.edges) ||
          (graph.dbEdges !== undefined && !Array.isArray(graph.dbEdges))) throw new Error('Invalid scan');
      const model = loadFractalModel(archDir, { graph, projectRoot: rootDir });
      if (!model.validation.ok) throw new Error('Invalid model');
      const allowlist = buildEvidenceAllowlist(model, graph, rootDir);
      const dbByTarget = new Map();
      for (const edge of graph.dbEdges ?? []) {
        const edges = dbByTarget.get(edge.to) ?? [];
        edges.push(edge);
        dbByTarget.set(edge.to, edges);
      }
      if (fingerprint() !== key) throw new Error('扫描产物正在更新');
      cached = { key, allowlist, dbByTarget, dbIndex: graph.dbIndex ?? { tables: {}, functions: {} }, body: JSON.stringify(publicFractalModel(model, preview)) };
      failed = undefined;
      return cached;
    } catch {
      if (cached) {
        failed = key;
        return cached;
      }
      fail(503, '架构快照暂不可用');
    }
  };
}

function privateIpv4(host) {
  return /^10\.|^192\.168\.|^172\.(?:1[6-9]|2\d|3[01])\./.test(host) &&
    /^(?:\d{1,3}\.){3}\d{1,3}$/.test(host) && host.split('.').every(octet => Number(octet) <= 255);
}

function numberParam(params, key, fallback, min) {
  const value = params.get(key);
  if (value === null) return fallback;
  const number = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(number) || number < min) fail(400, '行号或范围无效');
  return number;
}

function sqlRows(snapshot, target, rootDir) {
  const { dbIndex, dbByTarget, allowlist } = snapshot;
  const object = Object.hasOwn(dbIndex.tables, target) ? dbIndex.tables[target]
    : Object.hasOwn(dbIndex.functions, target) ? dbIndex.functions[target] : null;
  const edges = dbByTarget.get(target) ?? [];
  if (!object && !edges.length) fail(404, '扫描中没有该对象');
  const rows = object ? [{ file: object.definedIn, line: object.definedLine, operation: '定义' }] : [];
  for (const edge of edges) for (const samples of Object.values(edge.samplesByKind ?? {})) {
    for (const sample of samples.slice(0, 2)) rows.push({ ...sample, moduleId: edge.from });
  }
  for (const link of object?.viaFunctions ?? []) {
    rows.push({ file: link.file, line: link.line, operation: link.operation, moduleId: link.functionId });
    for (const ref of Object.values(dbIndex.functions[link.functionId]?.references ?? {})) {
      const sample = ref.samples?.find(row => row.op === 'fn');
      if (sample) rows.push({ ...sample, operation: '调用 ' + link.functionId });
    }
  }
  const fileCache = new Map();
  const seen = new Set();
  const result = [];
  for (const row of rows) {
    if (result.length === maxSqlRows) break;
    const key = JSON.stringify([row.file, row.line, row.operation, row.moduleId]);
    if (seen.has(key)) continue;
    seen.add(key);
    try {
      const snippet = readEvidenceSnippet(rootDir, row.file, row.line, 2, allowlist, fileCache);
      if (snippet.kind === 'file') result.push({ ...row, snippet });
    } catch (err) {
      // Evidence may have moved since the scan. Keep the rows that can still be read.
      if (err.status !== 403 && err.code !== 'ENOENT') throw err;
    }
  }
  return result;
}

export function createFractalServer({
  projectRoot, archDir, viewerDir = path.join(sourceDir, 'viewer'), coreDir = path.join(sourceDir, 'core'),
  host = '127.0.0.1', port = 4312, preview = !['127.0.0.1', 'localhost', '::1'].includes(host),
  allowedHosts = [], maxSseClients = 64,
} = {}) {
  archDir = path.resolve(projectRoot ?? '.', archDir ?? '.arch');
  const rootDir = path.resolve(projectRoot ?? path.dirname(archDir));
  const configured = (typeof allowedHosts === 'string' ? allowedHosts.split(',') : allowedHosts)
    .map(name => name.trim().toLowerCase()).filter(Boolean);
  const bound = host.includes(':') ? '[' + host.toLowerCase() + ']' : host.toLowerCase();
  const hosts = new Set(['127.0.0.1', 'localhost', '[::1]', ...configured]);
  if (host !== '0.0.0.0' && host !== '::') hosts.add(bound);
  const fallbackPrivate = host === '0.0.0.0' && configured.length === 0;
  const snapshot = snapshotCache(archDir, rootDir, preview);
  const clients = new Set(), changes = new Set();
  let timer, scanner;
  function sendEvent(client, data) {
    const ready = client.writableLength <= maxSseBacklog && client.write(data) !== false;
    if (!ready || client.writableLength > maxSseBacklog) {
      clients.delete(client);
      client.destroy();
    }
  }
  const watchers = new Map();
  function watchArtifacts() {
    for (const dir of ['', ...artifactDirectories]) {
      const location = path.join(archDir, dir);
      if (!fs.statSync(location, { throwIfNoEntry: false })?.isDirectory()) {
        watchers.get(dir)?.close();
        watchers.delete(dir);
        continue;
      }
      if (watchers.has(dir)) continue;
      watchers.set(dir, fs.watch(location, (_, name) => {
        if (!dir && artifactDirectories.includes(name)) watchArtifacts();
        else if (!name?.endsWith('.json')) return;
        changes.add(dir ? dir + '/' + name : name);
        clearTimeout(timer);
        timer = setTimeout(() => {
          const data = 'data: ' + JSON.stringify({ changed: [...changes] }) + '\n\n';
          for (const client of clients) sendEvent(client, data);
          changes.clear();
        }, 200);
      }));
    }
  }
  watchArtifacts();

  const server = http.createServer(async (req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      const authority = req.headers.host;
      if (!authority || !/^(?:\[[a-f\d:]+\]|[a-z\d.-]+)(?::\d+)?$/i.test(authority)) fail(403, 'Host 不受信任');
      const origin = 'http://' + authority;
      let hostname;
      try { hostname = new URL(origin).hostname; }
      catch { fail(403, 'Host 不受信任'); }
      if (!hosts.has(hostname) && !(fallbackPrivate && privateIpv4(hostname))) fail(403, 'Host 不受信任');
      const url = new URL(req.url, origin);
      const route = decodeURIComponent(url.pathname);
      if (req.method === 'POST') {
        if (preview) fail(403, '预览模式仅支持只读浏览');
        if ((req.headers.origin && req.headers.origin !== origin) || req.headers['sec-fetch-site'] === 'cross-site') {
          fail(403, '仅允许同源写入');
        }
        if (route !== '/api/scan') fail(404, '未找到');
        if (scanner) fail(409, '扫描进行中');
        const result = await new Promise((resolve, reject) => {
          scanner = new Worker(new URL(import.meta.url), {
            workerData: { operation: 'fractal-scan', projectRoot: rootDir, archDir },
            execArgv: [],
          });
          let result;
          scanner.once('message', message => { result = message; });
          scanner.once('error', reject);
          scanner.once('exit', code => {
            scanner = null;
            if (code || !result) reject(new Error('Scan failed'));
            else resolve(result);
          });
        });
        watchArtifacts();
        return json(res, result);
      }
      if (req.method !== 'GET') fail(405, '请求方法无效');
      if (route === '/api/fractal') {
        const { body } = snapshot();
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(body);
      }
      if (route === '/api/evidence') {
        const file = url.searchParams.get('file');
        if (!file) fail(400, 'Missing file');
        const line = numberParam(url.searchParams, 'line', 1, 1);
        const radius = numberParam(url.searchParams, 'radius', 16, 0);
        return json(res, readEvidenceSnippet(rootDir, file, line, radius, snapshot().allowlist));
      }
      if (route === '/api/sql-evidence') {
        const target = url.searchParams.get('target');
        if (!target) fail(400, 'Missing SQL target');
        return json(res, sqlRows(snapshot(), target, rootDir));
      }
      if (route === '/events') {
        if (clients.size >= maxSseClients) fail(503, '事件连接数已达上限');
        res.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'keep-alive' });
        clients.add(res);
        res.on('close', () => clients.delete(res));
        sendEvent(res, 'retry: 1500\n: connected\n\n');
        return;
      }
      if (['/', '/viewer/styles.css', '/viewer/app.js', '/viewer/embed.js', '/core/layout.mjs'].includes(route)) {
        const relative = route === '/' ? 'index.html' : path.posix.basename(route);
        const base = fs.realpathSync(route.startsWith('/core/') ? coreDir : viewerDir);
        const file = fs.realpathSync(path.join(base, relative));
        if (!file.startsWith(base + path.sep)) fail(403, '路径无效');
        const mime = { '.html': 'text/html', '.mjs': 'application/javascript', '.js': 'application/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' }[path.extname(file)];
        if (!mime) fail(404, '文件不存在');
        const body = fs.readFileSync(file);
        res.writeHead(200, { 'Content-Type': mime + '; charset=utf-8' });
        return res.end(body);
      }
      fail(404, '未找到');
    } catch (err) {
      if (res.headersSent) return res.destroy();
      const status = err.status ?? (err.code === 'ENOENT' ? 404 : err instanceof URIError ? 400 : 500);
      const message = err.status ? err.message : status === 404 ? '未找到' : status === 400 ? '请求参数无效' : '读取失败';
      return json(res, { error: message }, status);
    }
  });
  const cleanup = () => {
    clearTimeout(timer);
    for (const watcher of watchers.values()) watcher.close();
    watchers.clear();
    for (const client of clients) client.destroy();
    clients.clear();
  };
  server.on('close', cleanup);
  server.on('error', cleanup);
  const close = server.close.bind(server);
  server.close = (...args) => { cleanup(); return close(...args); };
  server.fractalListen = () => server.listen(port, host);
  return server;
}
