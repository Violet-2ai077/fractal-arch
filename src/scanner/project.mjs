import fs from 'node:fs';
import path from 'node:path';
import { databaseSummary } from './extractors/sql.mjs';
import { runExtractors, runPluginProjectLinks } from './plugin-loader.mjs';
import { ENV_AND_CACHE_DIRS, SOURCE_EXT_RE } from './census.mjs';
import { toPosixPath } from '../core/schema.mjs';

const ARTIFACT_RE = /(?:\.min\.js|\.(?:py[co]|whl|zip|png|jpe?g|docx?|pdf|map|jar|wasm|exe|dll|so|dylib|class|tar|gz|tgz|otf|ttf|woff2?|eot|gguf|bin|pt|pth|onnx|safetensors|db|sqlite3?|parquet|h5|pkl|npy|npz|bz2|xz|7z|rar|dmg|iso|mp4|mp3|wav|avi|mov|webp|ico|gif|bmp|tiff))$/i;

const under = (file, dir) => dir === '.' || file === dir || file.startsWith(dir + '/');
const normalize = value => String(value ?? '').toLowerCase().replace(/-/g, '_');
const escapeRe = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const smallFile = file => {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  return Boolean(stat?.isFile() && stat.size <= 512 * 1024);
};

function append(map, key, value) {
  if (!map.has(key)) map.set(key, []);
  map.get(key).push(value);
}

/**
 * Compile deterministic safe exclude rules (path prefix or safe glob with * / ** only).
 * Raw RegExp patterns are explicitly rejected to prevent ReDoS.
 */
export function compileExcludeMatcher(excludeList = []) {
  const matchers = [];
  for (const item of excludeList ?? []) {
    const raw = typeof item === 'string' ? item : item?.path;
    if (typeof raw !== 'string') continue;
    const cleaned = toPosixPath(raw).replace(/^\.\//, '').replace(/\/+$/, '');
    if (!cleaned || cleaned.includes('\0')) continue;
    if (cleaned.includes('*')) {
      const segments = cleaned.split('/').filter(Boolean);
      const regexSrc = segments.map(part => {
        if (part === '**') return '(?:[^/]+/)*';
        return part.split('*').map(escapeRe).join('[^/]*') + '/';
      }).join('');
      const prefix = segments.length === 1 && segments[0] !== '**' ? '(?:^|/)' : '^';
      const re = new RegExp(prefix + regexSrc);
      matchers.push(file => re.test(file + '/'));
    } else {
      matchers.push(file => under(file, cleaned));
    }
  }
  return file => matchers.some(fn => fn(file));
}

export function createIgnoreMatcher(root, archDir, config = {}) {
  const custom = path.relative(root, archDir).split(path.sep).join('/');
  const excludeEntries = [...(config.exclude ?? []), ...(config.ignore ?? [])];
  const matchesExclude = compileExcludeMatcher(excludeEntries);
  return file => {
    if (!file || file === '.') return false;
    if (file.split('/').some(part => ENV_AND_CACHE_DIRS.has(part) || part.startsWith('.'))) return true;
    if (/(?:^|\/)(?:lib\/python\d(?:\.\d+)?|dist-packages)\//.test(file)) return true;
    if (custom && custom !== '.' && !custom.startsWith('..') && under(file, custom)) return true;
    if (ARTIFACT_RE.test(file)) return true;
    return matchesExclude(file);
  };
}

/**
 * Normalize HTTP route / call templates BEFORE passing to `new URL()`.
 * Replaces `${...}`, `:param`, `{param}`, and `<type:param>` with `__param__`.
 */
export function normalizeRouteInput(raw) {
  if (typeof raw !== 'string') return '';
  let text = raw.trim();
  // Strip dynamic origin prefix like `${apiBase}/users/${id}` -> `/users/${id}`
  if (/^\$\{[^}]+\}\//.test(text)) {
    text = text.replace(/^\$\{[^}]+\}/, '');
  }
  // Replace template literal placeholders `${...}` BEFORE new URL() so they aren't percent-encoded.
  text = text.replace(/\$\{[^}]*\}/g, '__param__');
  // Replace FastAPI/OpenAPI `{id}` or `{id:int}` placeholders
  text = text.replace(/\{[^}/?#]+\}/g, '__param__');
  // Replace Django/Flask `<int:id>` or `<id>` placeholders
  text = text.replace(/<[^>/#?]+>/g, '__param__');
  // Replace Express/Fastify `:id` path segments (only after `/`, preserving protocol port `:8080`)
  text = text.replace(/\/:[^/?#]+/g, '/__param__');
  return text;
}

export function routePathname(raw, { template = false } = {}) {
  const prepared = template ? normalizeRouteInput(raw) : String(raw ?? '').trim();
  if (!prepared) return null;
  try {
    const url = new URL(prepared, 'http://localhost');
    return {
      url,
      pathname: url.pathname.replace(/\/+$/, '') || '/',
    };
  } catch {
    return null;
  }
}

function readTsPaths(text, dir) {
  try {
    const json = text.replace(/"(?:\\.|[^"\\])*"|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, token => token.startsWith('/') ? '' : token);
    const opts = JSON.parse(json.replace(/,\s*([}\]])/g, '$1')).compilerOptions ?? {};
    return Object.entries(opts.paths ?? {}).flatMap(([pattern, targets]) => targets.map(target => ({
      dir,
      pattern: new RegExp('^' + pattern.split('*').map(escapeRe).join('(.*)') + '$'),
      target: path.posix.join(dir, opts.baseUrl ?? '.', target),
    })));
  } catch {
    return [];
  }
}

// Note: common, utils, models, middleware, scripts are intentionally NOT ignored
// so same-module-first Python import resolution can link them accurately.
const pyIgnoreTop = new Set((
  'abc argparse ast asyncio base64 bisect collections concurrent configparser contextlib copy csv ctypes dataclasses datetime decimal ' +
  'email enum errno fnmatch fractions functools glob gzip hashlib heapq hmac html http importlib inspect io itertools json logging math ' +
  'mimetypes multiprocessing operator os pathlib platform queue random re secrets select shlex shutil signal socket sqlite3 ssl stat ' +
  'string struct subprocess sys tempfile textwrap threading time traceback types typing unittest urllib uuid warnings weakref xml zipfile zlib ' +
  'aiohttp celery click cryptography django fastapi flask httpx jinja2 numpy pandas peewee pydantic pytest redis requests sqlalchemy starlette ' +
  'toml urllib3 uvicorn yaml tests test fixtures'
).split(' '));

function buildImportResolver(root, modules, records, plugins) {
  const packages = new Map();
  const aliases = [];
  const pythonDirs = new Map();
  const moduleRoots = new Map(modules.map(m => [m.id, m.paths ?? []]));
  const addPackage = (name, entry) => { if (name) append(packages, normalize(name), entry); };

  for (const module of modules) {
    for (const dir of module.paths ?? []) {
      const entry = { moduleId: module.id, file: dir };
      addPackage(module.id, entry);
      if (dir !== '.') addPackage(path.posix.basename(dir), entry);
    }
  }

  for (const { file, moduleId, text } of records.values()) {
    const entry = { file, moduleId };
    const dir = path.posix.dirname(file);
    if (path.posix.basename(file) === 'package.json') {
      try { addPackage(JSON.parse(text).name, entry); } catch { /* ignore malformed */ }
    } else if (file.endsWith('pyproject.toml') || file.endsWith('setup.cfg')) {
      addPackage(/^name\s*=\s*['"]?([\w.-]+)/m.exec(text)?.[1], entry);
    } else if (file.endsWith('__init__.py') && !/(?:^|\/)(?:lib\/python\d|dist-packages|tests?|fixtures?)\//.test(file)) {
      const modPaths = moduleRoots.get(moduleId) ?? [];
      const rel = modPaths
        .map(p => (p === '.' ? dir : dir === p ? '' : dir.startsWith(p + '/') ? dir.slice(p.length + 1) : null))
        .find(v => v !== null);
      const parts = rel ? rel.split('/').filter(Boolean) : [];
      const pkgName = path.posix.basename(dir);
      if (parts.length > 0 && parts.length <= 2 && !pyIgnoreTop.has(pkgName.toLowerCase())) {
        append(pythonDirs, pkgName, { moduleId, file });
      }
    }
    if (/(^|\/)tsconfig[^/]*\.json$/.test(file)) aliases.push(...readTsPaths(text, dir));
  }

  const rootTs = path.join(root, 'tsconfig.json');
  if (!records.has('tsconfig.json') && smallFile(rootTs)) {
    aliases.push(...readTsPaths(fs.readFileSync(rootTs, 'utf8'), '.'));
  }
  aliases.sort((a, b) => b.dir.length - a.dir.length);

  const uniqueOwner = entries => entries?.length && entries.every(entry => entry.moduleId === entries[0].moduleId) ? entries[0] : null;

  function resolveFile(base) {
    if (!base) return null;
    const clean = path.posix.normalize(base);
    const plain = clean.replace(/\.[mc]?js$/, '');
    const candidates = [
      clean,
      ...['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts', '.vue', '.py', '.go', '.rs',
        '/__init__.py', '/index.ts', '/index.tsx', '/index.js', '/index.mjs'].map(ext => plain + ext),
    ];
    for (const candidate of candidates) {
      if (records.has(candidate)) return records.get(candidate);
    }
    return null;
  }

  const pluginResolvers = (plugins ?? []).filter(p => typeof p.resolveImport === 'function');
  const resolveCtx = { root, modules, records, resolveFile, packages };

  return (file, entry) => {
    const specifier = entry.specifier;
    const member = entry.member;
    const ext = path.posix.extname(file).toLowerCase();

    const matchingResolvers = pluginResolvers.filter(plugin => plugin.extensions.includes(ext));
    const externalOverrideResolvers = matchingResolvers.filter(plugin => !plugin.builtin && plugin.mode === 'override');
    const activeResolvers = externalOverrideResolvers.length
      ? [...externalOverrideResolvers, ...matchingResolvers.filter(plugin => !plugin.builtin && plugin.mode === 'augment')]
      : matchingResolvers;
    for (const plugin of activeResolvers) {
      const custom = plugin.resolveImport(file, entry, resolveCtx);
      if (custom?.moduleId) return custom;
    }

    const dir = path.posix.dirname(file);
    if (file.endsWith('.py')) {
      const dots = /^\.+/.exec(specifier)?.[0].length ?? 0;
      const rel = specifier.slice(dots).replaceAll('.', '/');
      if (dots) {
        const base = path.posix.join(dir, '../'.repeat(dots - 1), rel);
        return resolveFile(member ? path.posix.join(base, member) : '') ?? resolveFile(base);
      }
      const top = specifier.split('.')[0];
      if (pyIgnoreTop.has(top.toLowerCase())) return null;

      // 1) Same-module-first resolution across current module's roots (prevents cross-module shadowing).
      const currentModuleId = records.get(file)?.moduleId;
      for (const modRoot of moduleRoots.get(currentModuleId) ?? []) {
        const bases = modRoot === '.' ? [rel, path.posix.join('src', rel)] : [path.posix.join(modRoot, rel), path.posix.join(modRoot, 'src', rel)];
        for (const base of bases) {
          const hit = (member ? resolveFile(path.posix.join(base, member)) : null) ?? resolveFile(base);
          if (hit) return hit;
        }
      }

      // 2) Cross-module uniqueOwner fallback.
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

function joinRoutePrefix(prefix, routePath) {
  const p = String(prefix ?? '').replace(/\/+$/, '');
  const r = String(routePath ?? '').replace(/^\/+/, '');
  if (!p) return '/' + r;
  if (!r) return p || '/';
  return p + '/' + r;
}

export async function projectScanGraph(root, config, records, git, owner, plugins) {
  const resolveImport = buildImportResolver(root, config.modules, records, plugins);
  const nodes = config.modules.map(({ id, label, paths }) => ({
    id,
    label,
    paths,
    files: [],
    dirtyFiles: git.dirtyFiles.filter(file => owner(file) === id),
    surfaces: { routes: [], exports: [], calls: [] },
  }));
  const byId = new Map(nodes.map(node => [node.id, node]));

  const aggregatedFileEdges = new Map();
  const edges = new Map();
  const exactRoutes = new Map();
  const templateRoutes = new Map();
  const listeners = new Map();
  const queues = new Map();
  const sql = [];
  const fileFactsMap = new Map();
  const fileBindings = new Map();
  const pythonFiles = new Map();

  function addFileEdge(from, to, kind, typeOnly, line, moduleId) {
    if (!from || !to || from === to) return;
    const key = JSON.stringify([from, to, kind, Boolean(typeOnly)]);
    const existing = aggregatedFileEdges.get(key);
    if (existing) {
      existing.count++;
    } else {
      aggregatedFileEdges.set(key, {
        from,
        to,
        kind,
        typeOnly: Boolean(typeOnly),
        count: 1,
        ...(line !== undefined && { line }),
        ...(moduleId && { moduleId }),
      });
    }
  }

  function connect(from, to, kind, fromFile, toFile, line, detail, typeOnly = false) {
    if (!to || from === to || (typeOnly && config.ignoreTypeOnlyEdges)) return;
    const id = from + '->' + to;
    if (!edges.has(id)) {
      edges.set(id, { id, from, to, kind, runtimeCount: 0, typeOnlyCount: 0, kinds: {}, runtimeKinds: {}, samples: [] });
    }
    const edge = edges.get(id);
    edge[typeOnly ? 'typeOnlyCount' : 'runtimeCount']++;
    if (!typeOnly) edge.runtimeKinds[kind] = (edge.runtimeKinds[kind] ?? 0) + 1;
    edge.kinds[kind] = (edge.kinds[kind] ?? 0) + 1;
    if (edge.samples.length < 16 || !edge.samples.some(sample => sample.kind === kind)) {
      edge.samples.push({ from: fromFile, to: toFile, line, kind, detail, typeOnly });
    }
  }

  function registerRoute(site, moduleId) {
    if (site.method === 'VIEW') return;
    const exact = routePathname(site.path, { template: false });
    if (exact) append(exactRoutes, exact.pathname, { ...site, moduleId });
    const tmpl = routePathname(site.path, { template: true });
    if (tmpl) append(templateRoutes, tmpl.pathname, { ...site, moduleId });
  }

  const extractCtx = { root, config, modules: config.modules };
  for (const record of records.values()) {
    const { file, moduleId, text } = record;
    const node = byId.get(moduleId);
    if (!node) continue;
    node.files.push(file);

    const facts = text ? await runExtractors(plugins, file, text, { ...extractCtx, moduleId }) : {};
    fileFactsMap.set(file, { ...facts, file, moduleId });

    if (facts.db?.length) sql.push({ file, moduleId, facts: facts.db });
    node.surfaces.exports.push(...(facts.exports ?? []));

    const bindings = new Map();
    fileBindings.set(file, bindings);
    if (facts.models || facts.orm?.length) {
      pythonFiles.set(file, { ...facts, models: facts.models ?? new Map(), orm: facts.orm ?? [], moduleId, bindings });
    }

    for (const entry of facts.imports ?? []) {
      const target = resolveImport(file, entry);
      if (!target) continue;
      if (entry.member) bindings.set(entry.alias ?? entry.member, { file: target.file, name: entry.member });
      for (const b of entry.bindings ?? []) {
        bindings.set(b.alias, { file: target.file, name: b.name });
      }
      if (records.has(target.file) && target.file !== file) {
        addFileEdge(
          file,
          target.file,
          'import',
          Boolean(entry.typeOnly),
          entry.line,
          moduleId === target.moduleId ? moduleId : null,
        );
      }
      connect(moduleId, target.moduleId, 'import', file, target.file, entry.line, entry.specifier, Boolean(entry.typeOnly));
    }

    for (const route of facts.routes ?? []) {
      const site = { ...route, file };
      node.surfaces.routes.push(site);
      registerRoute(site, moduleId);
    }
    for (const call of facts.calls ?? []) node.surfaces.calls.push({ ...call, file });
    for (const { port, line } of facts.listeners ?? []) append(listeners, port, { moduleId, file, line });
    if (/(?:^|\/)(?:Dockerfile|[^/]+\.sh|compose\.ya?ml|docker-compose\.ya?ml)$/.test(file)) {
      for (const match of text.matchAll(/^\s*EXPOSE\s+(\d{2,5})\b|\b(?:uvicorn|gunicorn|runserver)\b[^\n#]*(?:--port[= ]|:)(\d{2,5})\b/gmi)) {
        append(listeners, +(match[1] ?? match[2]), { moduleId, file });
      }
    }
    for (const queue of facts.queues ?? []) append(queues, queue.name, { ...queue, moduleId, file });
    if ((file.endsWith('pyproject.toml') || file.endsWith('/setup.py')) && !node.surfaces.routes.length) {
      node.packageMetadata = true;
    }
  }

  // Built-in cross-file linkProject stage 1: Express / FastAPI routerMounts prefix propagation.
  for (const [file, facts] of fileFactsMap) {
    const bindings = fileBindings.get(file);
    if (!facts.routerMounts?.length || !bindings) continue;
    for (const mount of facts.routerMounts) {
      const target = bindings.get(mount.symbol);
      if (!target) continue;
      const targetFacts = fileFactsMap.get(target.file);
      if (!targetFacts?.routes?.length) continue;
      const hostNode = byId.get(facts.moduleId);
      for (const route of targetFacts.routes) {
        const mountedPath = joinRoutePrefix(mount.prefix, route.path);
        const site = {
          method: route.method,
          path: mountedPath,
          line: route.line,
          file: target.file,
          registeredIn: file,
        };
        if (hostNode && !hostNode.surfaces.routes.some(r => r.method === site.method && r.path === site.path && r.file === site.file)) {
          hostNode.surfaces.routes.push(site);
        }
        registerRoute(site, facts.moduleId);
      }
    }
  }

  // Built-in cross-file linkProject stage 2: Python ORM model binding.
  for (const [file, facts] of pythonFiles) {
    const touches = [];
    for (const { symbol, ...site } of facts.orm) {
      const binding = facts.bindings.get(symbol);
      const table = facts.models.get(symbol) ?? (binding && pythonFiles.get(binding.file)?.models.get(binding.name));
      if (table) touches.push({ ...site, object: table, kind: 'table' });
    }
    if (touches.length) sql.push({ file, moduleId: facts.moduleId, facts: touches });
  }

  // External plugin linkProject hooks.
  const pluginDeltas = await runPluginProjectLinks(plugins, fileFactsMap, {
    root,
    config,
    modules: config.modules,
    owner,
    records,
  });
  for (const delta of pluginDeltas) {
    for (const route of delta.routes ?? []) {
      const modId = route.moduleId ?? owner(route.file);
      const node = byId.get(modId);
      if (node) node.surfaces.routes.push(route);
      if (modId) registerRoute(route, modId);
    }
    for (const call of delta.calls ?? []) {
      const modId = call.moduleId ?? owner(call.file);
      const node = byId.get(modId);
      if (node) node.surfaces.calls.push(call);
    }
    for (const queue of delta.queues ?? []) {
      const modId = queue.moduleId ?? owner(queue.file);
      if (modId) append(queues, queue.name, { ...queue, moduleId: modId });
    }
    for (const dbEntry of delta.db ?? []) {
      const modId = dbEntry.moduleId ?? owner(dbEntry.file);
      if (modId && dbEntry.facts?.length) sql.push({ file: dbEntry.file, moduleId: modId, facts: dbEntry.facts });
    }
    for (const fe of delta.fileEdges ?? []) {
      const fromMod = owner(fe.from);
      const toMod = owner(fe.to);
      addFileEdge(fe.from, fe.to, fe.kind ?? 'import', Boolean(fe.typeOnly), fe.line, fromMod === toMod ? fromMod : null);
      if (fromMod && toMod && fromMod !== toMod) {
        connect(fromMod, toMod, fe.kind ?? 'import', fe.from, fe.to, fe.line, fe.detail ?? fe.to, Boolean(fe.typeOnly));
      }
    }
    for (const edge of delta.edges ?? []) {
      connect(edge.from, edge.to, edge.kind ?? 'import', edge.fromFile, edge.toFile, edge.line, edge.detail, Boolean(edge.typeOnly));
    }
  }

  // HTTP call matching with exact-path-first, template-path-second precedence.
  for (const node of nodes) {
    node.files.sort();
    node.fileCount = node.files.length;
    node.evidenceFiles = node.files.filter(file => SOURCE_EXT_RE.test(file)).slice(0, 24);
    node.surfaces.routeCount = node.surfaces.routes.length;
    node.library = Boolean(node.packageMetadata && !node.surfaces.routeCount);
    delete node.packageMetadata;

    for (const call of node.surfaces.calls) {
      const parsedTemplate = routePathname(call.path, { template: true });
      if (!parsedTemplate) continue;
      const parsedExact = routePathname(call.path, { template: false });
      const { url } = parsedTemplate;

      const methodMatches = route => !call.method || ['ANY', 'ALL', call.method].includes(route.method);
      const exactHits = parsedExact ? (exactRoutes.get(parsedExact.pathname) ?? []).filter(methodMatches) : [];
      const templateHits = (templateRoutes.get(parsedTemplate.pathname) ?? []).filter(methodMatches);
      const byRoute = exactHits.length ? exactHits : templateHits;

      const localHost = /^(?:localhost$|\[::1\]$|127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(url.hostname);
      const portOwners = localHost ? listeners.get(+url.port) ?? [] : [];
      const service = nodes.find(other => normalize(other.id) === normalize(url.hostname));
      const targets = service
        ? [{ moduleId: service.id, file: service.paths[0] ?? service.id }]
        : portOwners.length
          ? portOwners
          : !/^https?:\/\//i.test(call.path)
            ? byRoute
            : [];
      if (!targets.length || !targets.every(target => target.moduleId === targets[0].moduleId)) {
        if (/^https?:\/\//i.test(call.path)) node.externalHttp = true;
        continue;
      }
      const target = byRoute.find(route => route.moduleId === targets[0].moduleId) ?? targets[0];
      connect(node.id, target.moduleId, 'http', call.file, target.file, call.line, parsedTemplate.pathname);
    }
  }

  for (const [name, sites] of queues) {
    for (const sender of sites.filter(site => site.sends)) {
      for (const receiver of sites.filter(site => !site.sends)) {
        connect(sender.moduleId, receiver.moduleId, 'queue', sender.file, receiver.file, sender.line, name);
      }
    }
  }

  const database = databaseSummary(sql);
  for (const object of database.database.objects) {
    if (object.bay && byId.has(object.bay)) byId.get(object.bay).definesDbObjects = true;
    const users = Object.entries(object.references);
    for (const [moduleId, ref] of users) {
      const sample = (ref.samplesByKind.write ?? ref.samplesByKind.read ?? ref.samplesByKind.fn)?.[0];
      if (object.bay && sample) connect(moduleId, object.bay, 'database', sample.file, object.definedIn, sample.line, object.name);
      if (!ref.counts.write) continue;
      // Do not emit an inverted owner -> reader shared-db edge when the writer already owns the DDL bay
      // (readers already depend on the bay via reader -> owner `database`).
      if (object.bay && object.bay === moduleId) continue;
      for (const [reader, reads] of users) {
        if (reader === moduleId || (object.bay && reader === object.bay)) continue;
        if (reads.counts.read) {
          const readSample = reads.samplesByKind.read[0];
          connect(reader, moduleId, 'shared-db', readSample.file, sample.file, readSample.line, object.name);
        }
      }
    }
  }

  const sortedEdges = [...edges.values()].sort((a, b) => a.id.localeCompare(b.id));
  const sortedFileEdges = [...aggregatedFileEdges.values()].sort((a, b) =>
    a.from.localeCompare(b.from) || a.to.localeCompare(b.to) || a.kind.localeCompare(b.kind));

  const violations = [];
  for (const rule of config.forbidden ?? []) {
    for (const edge of sortedEdges) {
      if (edge.runtimeCount && edge.from === rule.from && edge.to === rule.to) {
        violations.push({ edge: edge.id, reason: rule.reason, samples: edge.samples });
      }
    }
  }

  return {
    graph: {
      projectName: config.projectName,
      rootId: config.rootId,
      nodes,
      edges: sortedEdges,
      violations,
      ...database,
    },
    fileGraph: {
      edges: sortedFileEdges,
    },
  };
}

const validPath = file => typeof file === 'string' && !/[\\:\0]/.test(file) &&
  file.split('/').every(part => part && part !== '.' && part !== '..');

function renamedPath(file, dirty, renames) {
  if (renames.has(file)) return renames.get(file);
  const children = dirty.filter(item => item.startsWith(file + '/'));
  const destinations = new Set(children.map(child => {
    const suffix = child.slice(file.length);
    const next = renames.get(child);
    return next?.endsWith(suffix) ? next.slice(0, -suffix.length) : undefined;
  }));
  if (destinations.size === 1) return destinations.values().next().value;
}

const emptyModStatus = () => ({
  dirtyStations: [],
  affectedFlows: [],
  brokenEvidence: [],
  uncoveredAddedFiles: [],
  stale: false,
});

/**
 * Pure Schema v2 evidence freshness and drift tracker (replaces blueprint-status.mjs).
 */
export function computeEvidenceStatus({ spec = {}, dirty = [], added = [], renames = new Map(), pathType, owner, isSource }) {
  const modules = Object.create(null);
  const nodes = Object.create(null);
  const files = [...dirty];
  const dirtySet = new Set(files);
  const coverage = new Map();

  function check(evidence, coverageKey, broken, context = {}) {
    if (!coverage.has(coverageKey)) coverage.set(coverageKey, { exact: new Set(), dirs: new Set() });
    const { exact, dirs } = coverage.get(coverageKey);
    let changed = false;
    for (const raw of new Set(evidence)) {
      const file = typeof raw === 'string' ? raw.replace(/\/$/, '') : '';
      const type = validPath(file) && pathType(file);
      if (!type || (raw.endsWith('/') && type !== 'directory')) {
        const renamedTo = renamedPath(file, files, renames);
        broken.push({ ...context, file: raw, reason: renamedTo ? 'renamed' : 'missing', ...(renamedTo && { renamedTo }) });
        changed = true;
      } else if (type === 'directory') {
        dirs.add(file + '/');
        changed ||= dirtySet.has(file) || files.some(f => f.startsWith(file + '/'));
      } else {
        exact.add(file);
        changed ||= dirtySet.has(file);
      }
    }
    return changed;
  }

  // Inherit moduleId from parent module container for internal nodes without explicit moduleId.
  const parentModule = new Map();
  const specNodes = spec.nodes ?? {};
  for (const node of Object.values(specNodes)) {
    if (node.moduleId && node.role !== 'station' && node.role !== 'component') {
      for (const childId of node.children ?? []) parentModule.set(childId, node.moduleId);
    }
  }

  // Pass 1: evaluate node-level evidenceFiles first so all child/station dirty states are ready.
  for (const [id, node] of Object.entries(specNodes)) {
    const modId = node.moduleId ?? parentModule.get(id) ?? null;
    if (!spec.scaffolded && modId) modules[modId] ??= emptyModStatus();
    const isInternal = node.role === 'station' || node.role === 'component';
    const nodeEvidence = node.evidenceFiles ?? [];
    const flowEvidence = (node.flows ?? []).flatMap(flow => flow.evidenceFiles ?? []);
    const allEvidence = [...nodeEvidence, ...flowEvidence];

    if (allEvidence.length) {
      const brokenEvidence = [];
      const changed = check(allEvidence, modId, brokenEvidence, { nodeId: id });
      nodes[id] = { dirty: changed, stale: brokenEvidence.length > 0, brokenEvidence };
      if (modId && isInternal) {
        const modStatus = modules[modId] ??= emptyModStatus();
        if (changed) modStatus.dirtyStations.push(id);
        modStatus.brokenEvidence.push(...brokenEvidence);
      }
    }
  }

  // Pass 2: evaluate affectedFlows after every node's dirty flag has been populated,
  // regardless of parent/child key order in fractal.json.
  for (const [id, node] of Object.entries(specNodes)) {
    const modId = node.moduleId ?? parentModule.get(id) ?? null;
    if (!modId || !(node.flows ?? []).length) continue;
    const modStatus = modules[modId] ??= emptyModStatus();
    for (const flow of node.flows ?? []) {
      const flowBroken = [];
      const flowDirty = check(flow.evidenceFiles ?? [], modId, flowBroken, { flowId: flow.id });
      const stepDirty = (flow.steps ?? []).some(step => nodes[step.nodeId]?.dirty);
      if (flowDirty || stepDirty) modStatus.affectedFlows.push(flow.id);
    }
  }

  for (const file of added) {
    const modId = owner(file);
    if (!modId || !modules[modId]) continue;
    const covered = [coverage.get(null), coverage.get(modId)].some(entry =>
      entry && (entry.exact.has(file) || [...entry.dirs].some(prefix => file.startsWith(prefix))));
    if (!covered) modules[modId].uncoveredAddedFiles.push(file);
  }

  for (const status of Object.values(modules)) {
    status.dirtyStations = [...new Set(status.dirtyStations)].sort();
    status.affectedFlows = [...new Set(status.affectedFlows)].sort();
    status.uncoveredAddedFiles = [...new Set(status.uncoveredAddedFiles)].sort();
    status.stale = Boolean(status.brokenEvidence.length || status.uncoveredAddedFiles.filter(isSource).length >= 3);
  }

  return { modules, nodes };
}

/**
 * Find directories containing tracked source files (or source files in non-git repos)
 * that are neither mapped to any module nor excluded by config.exclude / built-in ignores.
 */
export function findUnmappedTerritories(census, config, ignored) {
  const mappedPrefixes = (config.modules ?? []).flatMap(m => m.paths ?? []);
  const hasRootFallback = mappedPrefixes.includes('.');
  const isMapped = rel => mappedPrefixes.some(prefix => under(rel, prefix));

  const candidates = [];
  for (const dir of census?.directories ?? []) {
    if (dir.path === '.' || dir.gitIgnored || dir.truncated) continue;
    if (ignored(dir.path)) continue;
    if (isMapped(dir.path)) continue;
    const sourceCount = dir.hasGit ? dir.trackedFiles : dir.trackedFiles + dir.untrackedFiles;
    const hasSource = Object.keys(dir.extHistogram ?? {}).some(ext => ext !== '(no-ext)' && ext !== '.d.ts' && SOURCE_EXT_RE.test('x' + ext));
    if (!hasSource || sourceCount === 0) continue;
    // Skip container directories if all their subdirectories are mapped or excluded.
    const hasMappedDescendant = mappedPrefixes.some(p => p !== '.' && p.startsWith(dir.path + '/'));
    if (hasMappedDescendant) continue;
    candidates.push({
      path: dir.path,
      trackedSourceFiles: sourceCount,
      sampleFiles: dir.sampleFiles ?? [],
    });
  }

  // Collapse nested directories to the shallowest unmapped ancestor.
  candidates.sort((a, b) => a.path.length - b.path.length || a.path.localeCompare(b.path));
  const collapsed = [];
  for (const item of candidates) {
    if (collapsed.some(parent => under(item.path, parent.path))) continue;
    collapsed.push(item);
  }

  const hints = [];
  if (hasRootFallback) {
    const topSourceDirs = (census?.directories ?? []).filter(dir =>
      dir.depth === 1 && !dir.gitIgnored && !ignored(dir.path) &&
      Object.keys(dir.extHistogram ?? {}).some(ext => ext !== '(no-ext)' && SOURCE_EXT_RE.test('x' + ext)),
    );
    if (topSourceDirs.length >= 2) {
      hints.push({
        code: 'root_fallback_masks_subdirs',
        directories: topSourceDirs.map(d => d.path),
        message: 'A module with paths: ["."] masks independent top-level source directories.',
      });
    }
  }

  return { unmappedTerritories: collapsed, territoryHints: hints };
}
