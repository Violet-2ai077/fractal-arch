import fs from 'node:fs';
import { isUtf8 } from 'node:buffer';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { scaffoldConfig, scaffoldFractalSpec } from '../core/scaffold.mjs';
import { blueprintStatus, readBlueprints } from './blueprint-status.mjs';
import { gitStatus } from './git-status.mjs';
import { extractJs } from './extractors/ts-js.mjs';
import { extractPython } from './extractors/python.mjs';
import { databaseSummary, extractSql } from './extractors/sql.mjs';

const noise = new Set(('.git .arch .codex .codex-tasks .agents .bugfixops node_modules .venv venv __pycache__ .pytest_cache ' +
  '.mypy_cache dist build target coverage artifacts tasks site-packages vendor .nuxt .next .claude .cursor .idea .vscode .gradle .mvn out tmp logs').split(' '));
const artifact = /(?:\.min\.js|\.(?:py[co]|whl|zip|png|jpe?g|docx|pdf|map|jar|wasm|exe|dll|so|class|tar|gz|otf|ttf|woff2?|eot|gguf|bin|pt|pth|onnx|safetensors|db|sqlite3?|parquet|h5|pkl|npy|npz|bz2|xz|7z|rar|dmg|iso|mp4|mp3|wav|avi|mov|webp|ico|gif|bmp|tiff|tgz))$/i;
const js = /\.(?:[cm]?[jt]sx?|vue)$/i;
const source = /\.(?:[cm]?[jt]sx?|vue|py|sql|go|rs|rb|php|svelte|java|kt|swift|cs|cpp|cc|c|h|sh|scala|exs?|lua|dart|zig)$/i;
const smallFile = file => {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  return Boolean(stat?.isFile() && stat.size <= 512 * 1024);
};
const sortedEntries = dir => fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const under = (file, dir) => dir === '.' || file === dir || file.startsWith(dir + '/');
const safePath = file => typeof file === 'string' && file.length && !/^[\\/]|[\\:\0]/.test(file) && !file.split('/').includes('..');
const normalize = value => value.toLowerCase().replace(/-/g, '_');
const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function ignoreRules(root, archDir, config) {
  const custom = path.relative(root, archDir).split(path.sep).join('/');
  const patterns = (config.ignore ?? []).map(rule => {
    const segments = rule.replace(/^\.\//, '').replace(/\/$/, '').split('/');
    const pattern = segments.map(part => part === '**' ? '(?:[^/]+/)*' :
      part.split('*').map(escape).join('[^/]*') + '/').join('');
    return new RegExp((segments.length === 1 ? '(?:^|/)' : '^') + pattern);
  });
  const excluded = (config.exclude ?? []).map(pattern => new RegExp(pattern));
  return file => file.split('/').some(part => noise.has(part) || part.startsWith('.')) ||
    /(?:^|\/)(?:lib\/python\d(?:\.\d+)?|dist-packages)\//.test(file) ||
    (custom && custom !== '.' && under(file, custom)) || artifact.test(file) ||
    patterns.some(pattern => pattern.test(file + '/')) || excluded.some(pattern => pattern.test(file));
}

// Only scalar mappings and project-list entries in the two recognized YAML sections are read.
function workspaceManifest(text) {
  const result = { projects: [] };
  let section, sectionIndent, listIndent, itemIndent, itemFieldIndent, item;
  for (const raw of text.split(/\r?\n/)) {
    const row = /^( *)(-\s+)?([\w-]+)\s*:\s*(.*?)\s*$/.exec(raw);
    if (!row) continue;
    const [, spaces, dash, key, rawValue] = row;
    const indent = spaces.length;
    let value = rawValue.replace(/\s+#.*$/, '').trim();
    const quoted = /^(?:"((?:\\.|[^"])*)"|'((?:''|[^'])*)')(?:\s+#.*)?$/.exec(rawValue);
    if (quoted) value = quoted[1] ?? quoted[2].replace(/''/g, "'");
    if (!indent && !dash) {
      section = key;
      sectionIndent = listIndent = itemIndent = undefined;
      continue;
    }
    sectionIndent ??= indent;
    if (section === 'metadata' && indent === sectionIndent && ['id', 'name'].includes(key)) result[key] = value;
    if (section !== 'spec') continue;
    if (!dash && indent === sectionIndent) {
      listIndent = key === 'projects' && !value ? indent : undefined;
      itemIndent = undefined;
      continue;
    }
    if (listIndent === undefined || indent < listIndent) continue;
    if (dash && (itemIndent === undefined || itemIndent === indent)) {
      itemIndent = indent;
      itemFieldIndent = indent + dash.length;
      item = {};
      result.projects.push(item);
    } else if (!item || dash || indent !== itemFieldIndent) continue;
    if (['name', 'id', 'path'].includes(key)) item[key] = value;
  }
  return result;
}

function checkModules(root, config) {
  const ids = new Set();
  return config.modules.map(module => {
    const paths = module.paths ?? [module.path];
    if (typeof module.id !== 'string' || !module.id || ids.has(module.id)) throw new Error('Expected unique module ids');
    ids.add(module.id);
    if (!Array.isArray(paths) || !paths.length || !paths.every(safePath)) throw new Error('Invalid module paths for ' + module.id);
    for (const rel of paths) {
      const absolute = path.resolve(root, rel);
      if (fs.existsSync(absolute) && fs.realpathSync(absolute) !== absolute) throw new Error('Symlinked module path: ' + rel);
    }
    return { ...module, label: module.label ?? module.name ?? module.id, paths: paths.map(p => path.posix.normalize(p).replace(/\/$/, '') || '.') };
  });
}

export function discoverProject(projectRoot = '.', options = {}) {
  const root = fs.realpathSync(projectRoot);
  const archDir = path.resolve(root, options.archDir ?? '.arch');
  const configFile = path.join(archDir, 'arch.config.json');
  let config;
  if (fs.existsSync(configFile)) config = readJson(configFile);
  else if (smallFile(path.join(root, 'systemsmith.yaml'))) {
    const manifest = workspaceManifest(fs.readFileSync(path.join(root, 'systemsmith.yaml'), 'utf8'));
    if (manifest.projects.length) config = scaffoldConfig({ modules: manifest.projects, ...manifest });
  }
  if (!config) {
    const ignored = ignoreRules(root, archDir, {});
    const entries = sortedEntries(root).filter(entry => !ignored(entry.name));
    const dirs = entries.filter(entry => entry.isDirectory()).map(entry => entry.name);
    let paths = dirs.filter(dir => fs.existsSync(path.join(root, dir, '.git')));
    if (!paths.length) paths = dirs.filter(dir => ['apps', 'packages', 'services'].includes(dir)).flatMap(dir =>
      sortedEntries(path.join(root, dir)).filter(entry => entry.isDirectory() && !ignored(dir + '/' + entry.name))
        .map(entry => dir + '/' + entry.name));
    if (!paths.length) paths = dirs.filter(dir => !['docs', 'examples', 'assets', 'public'].includes(dir));
    if (!paths.length || entries.some(entry => entry.isFile() && source.test(entry.name))) paths.push('.');
    const ids = new Set();
    const modules = paths.map(rel => {
      let id = rel === '.' ? path.basename(root) || 'root' : path.basename(rel);
      if (ids.has(id)) id = rel === '.' ? 'root' : rel.replaceAll('/', '-');
      while (ids.has(id)) id += '-module';
      ids.add(id);
      return { id, paths: [rel] };
    });
    config = scaffoldConfig({ projectName: path.basename(root), modules });
  }
  return { ...config, projectName: config.projectName ?? path.basename(root), modules: checkModules(root, config) };
}

function inventory(root, config, ignored) {
  const prefixes = config.modules.flatMap(module => module.paths.map(dir => [dir, module.id]))
    .sort(([a], [b]) => (b === '.' ? 0 : b.length) - (a === '.' ? 0 : a.length));
  const owner = file => prefixes.find(([dir]) => under(file, dir))?.[1];
  const records = new Map(), visited = new Set();
  let skippedOversizeFiles = 0;
  function walk(rel) {
    if (visited.has(rel) || (rel !== '.' && ignored(rel))) return;
    visited.add(rel);
    const file = path.join(root, rel);
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!stat || stat.isSymbolicLink()) return;
    if (stat.isDirectory()) {
      for (const entry of sortedEntries(file)) walk(path.posix.join(rel, entry.name));
    } else if (stat.isFile() && stat.size > 512 * 1024) {
      skippedOversizeFiles++;
    } else if (stat.isFile()) {
      const bytes = fs.readFileSync(file);
      if (bytes.includes(0) || !isUtf8(bytes)) return;
      const parse = source.test(rel) || /(?:^|\/)(?:package\.json|pyproject\.toml|setup\.cfg|tsconfig[^/]*\.json|Dockerfile|docker-compose\.ya?ml|compose\.ya?ml)$/.test(rel);
      records.set(rel, { file: rel, moduleId: owner(rel), text: parse ? bytes.toString('utf8') : '' });
    }
  }
  for (const [dir] of prefixes) walk(dir);
  return { records, owner, skippedOversizeFiles };
}

function append(map, key, value) {
  if (!map.has(key)) map.set(key, []);
  map.get(key).push(value);
}

function readTsPaths(text, dir) {
  try {
    const json = text.replace(/"(?:\\.|[^"\\])*"|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, token => token.startsWith('/') ? '' : token);
    const opts = JSON.parse(json.replace(/,\s*([}\]])/g, '$1')).compilerOptions ?? {};
    return Object.entries(opts.paths ?? {}).flatMap(([pattern, targets]) => targets.map(target => ({
      dir, pattern: new RegExp('^' + pattern.split('*').map(escape).join('(.*)') + '$'),
      target: path.posix.join(dir, opts.baseUrl ?? '.', target),
    })));
  } catch { return []; }
}

const pyIgnoreTop = new Set((
  'abc argparse ast asyncio base64 bisect collections concurrent configparser contextlib copy csv ctypes dataclasses datetime decimal ' +
  'email enum errno fnmatch fractions functools glob gzip hashlib heapq hmac html http importlib inspect io itertools json logging math ' +
  'mimetypes multiprocessing operator os pathlib platform queue random re secrets select shlex shutil signal socket sqlite3 ssl stat ' +
  'string struct subprocess sys tempfile textwrap threading time traceback types typing unittest urllib uuid warnings weakref xml zipfile zlib ' +
  'aiohttp celery click cryptography django fastapi flask httpx jinja2 numpy pandas peewee pydantic pytest redis requests sqlalchemy starlette ' +
  'toml urllib3 uvicorn yaml tests test fixtures scripts models middleware utils common'
).split(' '));

function resolveImports(root, modules, records) {
  const packages = new Map(), aliases = [], pythonDirs = new Map();
  const moduleRoots = new Map(modules.map(m => [m.id, m.paths]));
  const addPackage = (name, entry) => { if (name) append(packages, normalize(name), entry); };
  for (const module of modules) for (const dir of module.paths) {
    const entry = { moduleId: module.id, file: dir };
    addPackage(module.id, entry);
    if (dir !== '.') addPackage(path.posix.basename(dir), entry);
  }
  for (const { file, moduleId, text } of records.values()) {
    const entry = { file, moduleId }, dir = path.posix.dirname(file);
    if (path.posix.basename(file) === 'package.json') {
      try { addPackage(JSON.parse(text).name, entry); } catch { /* An incomplete manifest has no usable name. */ }
    } else if (file.endsWith('pyproject.toml') || file.endsWith('setup.cfg')) {
      addPackage(/^name\s*=\s*['"]?([\w.-]+)/m.exec(text)?.[1], entry);
    } else if (file.endsWith('__init__.py') && !/(?:^|\/)(?:lib\/python\d|dist-packages|tests?|fixtures?|scripts)\//.test(file)) {
      const modPaths = moduleRoots.get(moduleId) ?? [];
      const rel = modPaths.map(p => p === '.' ? dir : dir === p ? '' : dir.startsWith(p + '/') ? dir.slice(p.length + 1) : null).find(v => v !== null);
      const parts = rel ? rel.split('/').filter(Boolean) : [];
      const pkgName = path.posix.basename(dir);
      if (parts.length > 0 && parts.length <= 2 && !pyIgnoreTop.has(pkgName.toLowerCase())) {
        append(pythonDirs, pkgName, { moduleId, file });
      }
    }
    if (/(^|\/)tsconfig[^/]*\.json$/.test(file)) aliases.push(...readTsPaths(text, dir));
  }
  const rootTs = path.join(root, 'tsconfig.json');
  if (!records.has('tsconfig.json') && smallFile(rootTs)) aliases.push(...readTsPaths(fs.readFileSync(rootTs, 'utf8'), '.'));
  aliases.sort((a, b) => b.dir.length - a.dir.length);
  const uniqueOwner = entries => entries?.length && entries.every(entry => entry.moduleId === entries[0].moduleId) ? entries[0] : null;
  function resolveFile(base) {
    const plain = base.replace(/\.[mc]?js$/, '');
    for (const candidate of [base, ...['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts', '.vue', '.py', '/__init__.py',
      '/index.ts', '/index.tsx', '/index.js', '/index.mjs'].map(ext => plain + ext)]) {
      if (records.has(candidate)) return records.get(candidate);
    }
  }
  return (file, specifier, member) => {
    const dir = path.posix.dirname(file);
    if (file.endsWith('.py')) {
      const dots = /^\.+/.exec(specifier)?.[0].length ?? 0;
      const rel = specifier.slice(dots).replaceAll('.', '/');
      if (dots) {
        const base = path.posix.join(dir, '../'.repeat(dots - 1), rel);
        return resolveFile(path.posix.join(base, member ?? '')) ?? resolveFile(base);
      }
      const top = specifier.split('.')[0];
      const init = uniqueOwner(pythonDirs.get(top));
      const sibling = init && resolveFile(path.posix.join(path.posix.dirname(init.file), ...specifier.split('.').slice(1)));
      return resolveFile(rel) ?? sibling ?? uniqueOwner(packages.get(normalize(top))) ?? init;
    }
    if (specifier.startsWith('.')) return resolveFile(path.posix.join(dir, specifier));
    for (const alias of aliases) {
      if (!under(file, alias.dir)) continue;
      const match = alias.pattern.exec(specifier);
      if (match) {
        const result = resolveFile(alias.target.replace('*', match[1] ?? ''));
        if (result) return result;
      }
    }
    const name = specifier.startsWith('@') ? specifier.split('/').slice(0, 2).join('/') : specifier.split('/')[0];
    return uniqueOwner(packages.get(normalize(name)));
  };
}

function scanGraph(root, config, records, git, owner) {
  const resolveImport = resolveImports(root, config.modules, records);
  const nodes = config.modules.map(({ id, label, paths }) => ({ id, label, paths, files: [],
    dirtyFiles: git.dirtyFiles.filter(file => owner(file) === id),
    surfaces: { routes: [], exports: [], calls: [] } }));
  const byId = new Map(nodes.map(node => [node.id, node]));
  const fileEdges = new Map(), pythonFiles = new Map();
  const edges = new Map(), routes = new Map(), listeners = new Map(), queues = new Map(), sql = [];
  function connect(from, to, kind, fromFile, toFile, line, detail, typeOnly = false) {
    if (!to || from === to || (typeOnly && config.ignoreTypeOnlyEdges)) return;
    const id = from + '->' + to;
    if (!edges.has(id)) edges.set(id, { id, from, to, kind, runtimeCount: 0, typeOnlyCount: 0, kinds: {}, runtimeKinds: {}, samples: [] });
    const edge = edges.get(id);
    edge[typeOnly ? 'typeOnlyCount' : 'runtimeCount']++;
    if (!typeOnly) edge.runtimeKinds[kind] = (edge.runtimeKinds[kind] ?? 0) + 1;
    edge.kinds[kind] = (edge.kinds[kind] ?? 0) + 1;
    if (edge.samples.length < 16 || !edge.samples.some(sample => sample.kind === kind)) {
      edge.samples.push({ from: fromFile, to: toFile, line, kind, detail, typeOnly });
    }
  }
  for (const record of records.values()) {
    const { file, moduleId, text } = record, node = byId.get(moduleId);
    const facts = js.test(file) ? extractJs(file, text) : file.endsWith('.py') ? extractPython(file, text)
      : file.endsWith('.sql') ? { db: extractSql(text) } : {};
    node.files.push(file);
    if (facts.db?.length) sql.push({ file, moduleId, facts: facts.db });
    node.surfaces.exports.push(...(facts.exports ?? []));
    const bindings = new Map();
    if (facts.models) pythonFiles.set(file, { ...facts, moduleId, bindings });
    for (const entry of facts.imports ?? []) {
      const target = resolveImport(file, entry.specifier, entry.member);
      if (!target) continue;
      if (entry.member) bindings.set(entry.alias, { file: target.file, name: entry.member });
      if (moduleId === target.moduleId && target.file !== file && records.has(target.file)) {
        const typeOnly = Boolean(entry.typeOnly);
        fileEdges.set(JSON.stringify([file, target.file, typeOnly]), { from: file, to: target.file, typeOnly, moduleId });
      }
      connect(moduleId, target.moduleId, 'import', file, target.file, entry.line, entry.specifier, entry.typeOnly);
    }
    for (const route of facts.routes ?? []) {
      const site = { ...route, file };
      node.surfaces.routes.push(site);
      if (route.method !== 'VIEW') append(routes, route.path.split('?')[0].replace(/\/$/, ''), { ...site, moduleId });
    }
    for (const call of facts.calls ?? []) node.surfaces.calls.push({ ...call, file });
    for (const { port, line } of facts.listeners ?? []) append(listeners, port, { moduleId, file, line });
    if (/(?:^|\/)(?:Dockerfile|[^/]+\.sh|compose\.ya?ml|docker-compose\.ya?ml)$/.test(file)) {
      for (const match of text.matchAll(/^\s*EXPOSE\s+(\d{2,5})\b|\b(?:uvicorn|gunicorn|runserver)\b[^\n#]*(?:--port[= ]|:)(\d{2,5})\b/gmi)) {
        append(listeners, +(match[1] ?? match[2]), { moduleId, file });
      }
    }
    for (const queue of facts.queues ?? []) append(queues, queue.name, { ...queue, moduleId, file });
    if ((file.endsWith('pyproject.toml') || file.endsWith('/setup.py')) &&
        !node.surfaces.routes.length) node.packageMetadata = true;
  }
  // Resolve ORM queries only against a model declared locally or imported from its defining file.
  for (const [file, facts] of pythonFiles) {
    const touches = [];
    for (const { symbol, ...site } of facts.orm) {
      const binding = facts.bindings.get(symbol);
      const table = facts.models.get(symbol) ?? (binding && pythonFiles.get(binding.file)?.models.get(binding.name));
      if (table) touches.push({ ...site, object: table, kind: 'table' });
    }
    if (touches.length) sql.push({ file, moduleId: facts.moduleId, facts: touches });
  }
  for (const node of nodes) {
    node.files.sort();
    node.fileCount = node.files.length;
    node.evidenceFiles = node.files.filter(file => source.test(file)).slice(0, 24);
    node.surfaces.routeCount = node.surfaces.routes.length;
    node.library = Boolean(node.packageMetadata && !node.surfaces.routeCount);
    delete node.packageMetadata;
    for (const call of node.surfaces.calls) {
      let url;
      try { url = new URL(call.path, 'http://localhost'); } catch { continue; }
      const matches = routes.get(url.pathname.replace(/\/$/, '')) ?? [];
      const byRoute = matches.filter(route => !call.method || ['ANY', 'ALL', call.method].includes(route.method));
      // A port on an unrelated public host does not identify a workspace service.
      const localHost = /^(?:localhost$|\[::1\]$|127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(url.hostname);
      const portOwners = localHost ? listeners.get(+url.port) ?? [] : [];
      const service = nodes.find(other => normalize(other.id) === normalize(url.hostname));
      // A host/port binding disambiguates common paths such as /health.
      const targets = service ? [{ moduleId: service.id, file: service.paths[0] }]
        : portOwners.length ? portOwners : !/^https?:\/\//i.test(call.path) ? byRoute : [];
      if (!targets.length || !targets.every(target => target.moduleId === targets[0].moduleId)) {
        if (/^https?:\/\//i.test(call.path)) node.externalHttp = true;
        continue;
      }
      const target = byRoute.find(route => route.moduleId === targets[0].moduleId) ?? targets[0];
      connect(node.id, target.moduleId, 'http', call.file, target.file, call.line, url.pathname);
    }
  }
  for (const [name, sites] of queues) {
    for (const sender of sites.filter(site => site.sends)) for (const receiver of sites.filter(site => !site.sends)) {
      connect(sender.moduleId, receiver.moduleId, 'queue', sender.file, receiver.file, sender.line, name);
    }
  }
  const database = databaseSummary(sql);
  for (const object of database.database.objects) {
    if (object.bay) byId.get(object.bay).definesDbObjects = true;
    const users = Object.entries(object.references);
    for (const [moduleId, ref] of users) {
      const sample = (ref.samplesByKind.write ?? ref.samplesByKind.read ?? ref.samplesByKind.fn)?.[0];
      if (object.bay && sample) connect(moduleId, object.bay, 'database', sample.file, object.definedIn, sample.line, object.name);
      if (!ref.counts.write) continue;
      for (const [reader, reads] of users) if (reads.counts.read) {
        connect(moduleId, reader, 'shared-db', sample.file, reads.samplesByKind.read[0].file, sample.line, object.name);
      }
    }
  }
  const sorted = [...edges.values()].sort((a, b) => a.id.localeCompare(b.id));
  const violations = [];
  for (const rule of config.forbidden ?? []) {
    for (const edge of sorted) if (edge.runtimeCount && edge.from === rule.from && edge.to === rule.to) {
      violations.push({ edge: edge.id, reason: rule.reason, samples: edge.samples });
    }
  }
  return { projectName: config.projectName, rootId: config.rootId, nodes, edges: sorted, fileEdges: [...fileEdges.values()], violations, ...database };
}

function writeArtifact(directory, name, value, createOnly = false) {
  const dest = path.join(directory, name), temp = path.join(directory, randomUUID() + '.tmp');
  try {
    fs.writeFileSync(temp, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
    if (createOnly) {
      try { fs.linkSync(temp, dest); } catch (err) { if (err.code !== 'EEXIST') throw err; }
    } else fs.renameSync(temp, dest);
  } finally { fs.rmSync(temp, { force: true }); }
}

export function scanProject(projectRoot = '.', { archDir, init = false, write = true } = {}) {
  const root = fs.realpathSync(projectRoot);
  archDir = path.resolve(root, archDir ?? '.arch');
  const config = discoverProject(root, { archDir });
  const ignored = ignoreRules(root, archDir, config);
  const { records, owner, skippedOversizeFiles } = inventory(root, config, ignored);
  const git = gitStatus(root, config.modules, ignored);
  git.dirtyFiles = git.dirtyFiles.filter(file => records.has(file) || !fs.existsSync(path.join(root, file)));
  const graph = scanGraph(root, config, records, git, owner);
  graph.skippedOversizeFiles = skippedOversizeFiles;
  const specFile = path.join(archDir, 'fractal.json');
  const spec = fs.existsSync(specFile) ? readJson(specFile) : scaffoldFractalSpec({ graph, config });
  const blueprints = readBlueprints(path.join(archDir, 'blueprints'), new Set(config.modules.map(module => module.id)));
  const pathType = file => {
    const absolute = path.join(root, file);
    if (!fs.existsSync(absolute) || fs.realpathSync(absolute) !== absolute) return null;
    const stat = fs.statSync(absolute);
    return stat.isDirectory() ? 'directory' : stat.isFile() ? 'file' : null;
  };
  const status = blueprintStatus({ blueprints, spec, dirty: git.dirtyFiles, added: [...git.added].filter(file => records.has(file)),
    renames: git.renames, pathType, owner, isSource: file => source.test(file) });
  const baselineFile = path.join(archDir, 'baseline.json'), previous = path.join(archDir, 'graph.raw.json');
  let base = graph;
  if (fs.existsSync(baselineFile)) base = readJson(baselineFile);
  else if (fs.existsSync(previous)) {
    // A damaged derived artifact must not prevent a fresh scan from repairing it.
    try {
      const prior = readJson(previous);
      if (Array.isArray(prior?.nodes) && Array.isArray(prior?.edges)) base = prior;
    } catch (err) { if (!(err instanceof SyntaxError) && err.code !== 'ENOENT') throw err; }
  }
  const difference = (left, right) => {
    const ids = new Set(right.map(item => item.id));
    return left.map(item => item.id).filter(id => !ids.has(id)).sort();
  };
  const diff = { dirtyModules: graph.nodes.filter(node => node.dirtyFiles.length).map(node => node.id),
    addedNodes: difference(graph.nodes, base.nodes), removedNodes: difference(base.nodes, graph.nodes),
    addedEdges: difference(graph.edges, base.edges), removedEdges: difference(base.edges, graph.edges),
    violations: graph.violations };
  diff.status = graph.violations.length ? 'violations' : Object.values(diff).some(list => list.length) ? 'changed' : 'clean';
  if (write) {
    fs.mkdirSync(archDir, { recursive: true });
    if (init) {
      writeArtifact(archDir, 'arch.config.json', config, true);
      writeArtifact(archDir, 'fractal.json', spec, true);
    }
    writeArtifact(archDir, 'diff.summary.json', diff);
    writeArtifact(archDir, 'blueprint.status.json', status);
    writeArtifact(archDir, 'graph.raw.json', graph);
  }
  return { graph, config, spec, diff, blueprints, blueprintStatus: status };
}
