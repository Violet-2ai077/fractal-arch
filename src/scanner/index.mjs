import fs from 'node:fs';
import { isUtf8 } from 'node:buffer';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { SCHEMA_VERSION, toPosixPath } from '../core/schema.mjs';
import { scaffoldConfig, scaffoldFractalSpec } from '../core/scaffold.mjs';
import {
  DOC_AND_META_DIRS,
  ENV_AND_CACHE_DIRS,
  SOURCE_EXT_RE,
  TEST_DIRS,
  censusProject,
} from './census.mjs';
import { gitCommit, gitStatus } from './git-status.mjs';
import { loadExtractorPlugins } from './plugin-loader.mjs';
import {
  computeEvidenceStatus,
  createIgnoreMatcher,
  findUnmappedTerritories,
  projectScanGraph,
} from './project.mjs';

export { censusProject } from './census.mjs';
export { runGit, gitCommit, gitStatus, validateGitRef, collectChangedFiles } from './git-status.mjs';
export { loadExtractorPlugins } from './plugin-loader.mjs';

const sortedEntries = dir => fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const under = (file, dir) => dir === '.' || file === dir || file.startsWith(dir + '/');
const safePath = file => typeof file === 'string' && file.length > 0 && !/^[\\/]|[\\:\0]/.test(file) && !file.split('/').includes('..');
const TOOLING_CONFIG_RE = /^(?:\..*|.*\.config\.[cm]?[jt]s)$/i;

function hasSourceFiles(dirEntry) {
  return Object.keys(dirEntry.extHistogram ?? {}).some(ext => ext !== '(no-ext)' && ext !== '.d.ts' && SOURCE_EXT_RE.test('x' + ext));
}

function checkModules(root, config) {
  const ids = new Set();
  return (config.modules ?? []).map(module => {
    const declaredPaths = module.paths ?? (module.path !== undefined ? [module.path] : []);
    const rawPaths = Array.isArray(declaredPaths) ? declaredPaths.map(toPosixPath) : declaredPaths;
    if (typeof module.id !== 'string' || !module.id || ids.has(module.id)) {
      throw new Error('Expected unique module ids');
    }
    ids.add(module.id);
    const allowEmpty = module.role === 'store';
    if (!Array.isArray(rawPaths) || (!allowEmpty && !rawPaths.length) || !rawPaths.every(safePath)) {
      throw new Error('Invalid module paths for ' + module.id);
    }
    for (const rel of rawPaths) {
      const absolute = path.resolve(root, rel);
      if (fs.existsSync(absolute) && fs.realpathSync(absolute) !== absolute) {
        throw new Error('Symlinked module path: ' + rel);
      }
    }
    return {
      ...module,
      label: module.label ?? module.name ?? module.id,
      paths: rawPaths.map(p => path.posix.normalize(p).replace(/\/$/, '') || '.'),
    };
  });
}

function makeModulesFromPaths(root, relPaths) {
  const ids = new Set();
  return relPaths.map(rel => {
    let id = rel === '.' ? path.basename(root) || 'root' : path.posix.basename(rel);
    if (ids.has(id)) id = rel === '.' ? 'root' : rel.replaceAll('/', '-');
    while (ids.has(id)) id += '-module';
    ids.add(id);
    return { id, paths: [rel] };
  });
}

export function discoverProject(projectRoot = '.', options = {}) {
  const root = fs.realpathSync(projectRoot);
  const archDir = path.resolve(root, options.archDir ?? '.arch');
  const configFile = path.join(archDir, 'arch.config.json');
  let config;
  let census = options.census ?? null;

  if (fs.existsSync(configFile)) {
    config = readJson(configFile);
  } else {
    census ??= censusProject(root, { archDir, depth: 2 });
    const exclude = [];
    const seenExclude = new Set();
    const addExclude = (relPath, reason) => {
      if (seenExclude.has(relPath)) return;
      seenExclude.add(relPath);
      exclude.push({ path: relPath, reason });
    };

    const depth1 = census.directories.filter(d => d.depth === 1);
    const activeDepth1 = [];
    for (const dir of depth1) {
      const base = path.posix.basename(dir.path);
      const lower = base.toLowerCase();
      if (base.startsWith('.') || ENV_AND_CACHE_DIRS.has(base) || ENV_AND_CACHE_DIRS.has(lower)) {
        if (dir.gitIgnored && !base.startsWith('.')) addExclude(dir.path, 'Git 忽略目录');
        continue;
      }
      if (dir.gitIgnored) {
        addExclude(dir.path, 'Git 忽略目录');
        continue;
      }
      if (dir.truncated) {
        addExclude(dir.path, '超大目录（自动排除）');
        continue;
      }
      if (TEST_DIRS.has(lower)) {
        addExclude(dir.path, '测试目录');
        continue;
      }
      if ((lower === 'examples' || lower === 'example') && hasSourceFiles(dir)) {
        addExclude(dir.path, '示例目录');
        continue;
      }
      activeDepth1.push(dir);
    }

    const isChildExcluded = dir => {
      const base = path.posix.basename(dir.path);
      const lower = base.toLowerCase();
      return dir.gitIgnored || dir.truncated || base.startsWith('.') ||
        ENV_AND_CACHE_DIRS.has(base) || ENV_AND_CACHE_DIRS.has(lower) || TEST_DIRS.has(lower);
    };

    const depth2ByParent = new Map();
    for (const dir of census.directories.filter(d => d.depth === 2)) {
      const parent = path.posix.dirname(dir.path);
      if (!depth2ByParent.has(parent)) depth2ByParent.set(parent, []);
      if (!isChildExcluded(dir)) depth2ByParent.get(parent).push(dir);
    }

    // 1. Nested git sub-repositories take precedence.
    let modulePaths = activeDepth1.filter(d => d.isGitRepo).map(d => d.path);

    // 2. Monorepo containers (apps/, packages/, services/).
    if (!modulePaths.length) {
      const containerDirs = activeDepth1.filter(d => ['apps', 'packages', 'services'].includes(d.path));
      const expanded = containerDirs.flatMap(d => (depth2ByParent.get(d.path) ?? []).map(sub => sub.path));
      if (expanded.length) modulePaths = expanded;
    }

    // 3. src/ with >= 2 source subdirectories expands to L1 modules, preserving sibling source/entry dirs (e.g. bin/).
    if (!modulePaths.length) {
      const srcDir = activeDepth1.find(d => d.path === 'src');
      const srcSourceSubs = srcDir ? (depth2ByParent.get('src') ?? []).filter(hasSourceFiles) : [];
      if (srcSourceSubs.length >= 2) {
        const siblings = activeDepth1
          .filter(d => d.path !== 'src' && hasSourceFiles(d) && !DOC_AND_META_DIRS.has(d.path.toLowerCase()))
          .map(d => d.path);
        modulePaths = [...siblings, ...srcSourceSubs.map(d => d.path)].sort();
      }
    }

    // 4. General top-level directories fallback.
    if (!modulePaths.length) {
      modulePaths = activeDepth1
        .filter(d => !DOC_AND_META_DIRS.has(d.path.toLowerCase()) || hasSourceFiles(d))
        .map(d => d.path);
    }

    // Include root '.' if no modules found, or root contains direct loose source files without subrepo/src expansion.
    // Tooling manifests (eslint.config.js, vite.config.ts, any dotfile) are repository metadata, not entry points.
    const rootDirectSources = fs.readdirSync(root, { withFileTypes: true })
      .some(entry => entry.isFile() && !TOOLING_CONFIG_RE.test(entry.name) && SOURCE_EXT_RE.test(entry.name));
    if (!modulePaths.length || (rootDirectSources && !activeDepth1.some(d => d.isGitRepo))) {
      if (!modulePaths.includes('.')) modulePaths.push('.');
    }

    // Directories discovery deliberately refuses to model (docs, schemas, skills, scripts) must still be
    // spelled out as excludes, otherwise every no-AI run ships configs that fail the unmapped_territory gate.
    const covered = rel => modulePaths.some(dir => under(rel, dir));
    for (const dir of activeDepth1) {
      if (!hasSourceFiles(dir) || covered(dir.path)) continue;
      if (!DOC_AND_META_DIRS.has(dir.path.toLowerCase())) continue;
      addExclude(dir.path, '文档 / 工具 / 元数据目录');
    }

    const modules = makeModulesFromPaths(root, modulePaths);
    config = scaffoldConfig({ projectName: path.basename(root), modules, exclude });
  }

  return {
    schemaVersion: SCHEMA_VERSION,
    ...config,
    projectName: config.projectName ?? path.basename(root),
    rootId: config.rootId ?? 'system',
    modules: checkModules(root, config),
  };
}

function inventory(root, config, ignored) {
  const prefixes = config.modules
    .flatMap(module => module.paths.map(dir => [dir, module.id]))
    .sort(([a], [b]) => (b === '.' ? 0 : b.length) - (a === '.' ? 0 : a.length));
  const owner = file => prefixes.find(([dir]) => under(file, dir))?.[1];
  const records = new Map();
  const visited = new Set();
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
      const parse = SOURCE_EXT_RE.test(rel) ||
        /(?:^|\/)(?:package\.json|pyproject\.toml|setup\.cfg|tsconfig[^/]*\.json|Dockerfile|docker-compose\.ya?ml|compose\.ya?ml|go\.mod|Cargo\.toml)$/.test(rel);
      records.set(rel, { file: rel, moduleId: owner(rel), text: parse ? bytes.toString('utf8') : '' });
    }
  }

  for (const [dir] of prefixes) walk(dir);
  return { records, owner, skippedOversizeFiles };
}

function writeArtifact(directory, name, value, { createOnly = false, compact = false } = {}) {
  const dest = path.join(directory, name);
  const temp = path.join(directory, randomUUID() + '.tmp');
  const serialized = (compact ? JSON.stringify(value) : JSON.stringify(value, null, 2)) + '\n';
  try {
    fs.writeFileSync(temp, serialized, { flag: 'wx' });
    if (createOnly) {
      try { fs.linkSync(temp, dest); } catch (err) { if (err.code !== 'EEXIST') throw err; }
    } else {
      fs.renameSync(temp, dest);
    }
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

export async function scanProject(projectRoot = '.', {
  archDir,
  init = false,
  write = true,
  allowPlugins = false,
  preview = false,
} = {}) {
  const root = fs.realpathSync(projectRoot);
  archDir = path.resolve(root, archDir ?? '.arch');
  const census = censusProject(root, { archDir, depth: 2 });
  const config = discoverProject(root, { archDir, census });
  const ignored = createIgnoreMatcher(root, archDir, config);
  const { plugins, warnings: pluginWarnings } = await loadExtractorPlugins(root, config.plugins, {
    allowPlugins: preview ? false : allowPlugins,
    preview,
  });

  const { records, owner, skippedOversizeFiles } = inventory(root, config, ignored);
  const git = gitStatus(root, config.modules, ignored);
  git.dirtyFiles = git.dirtyFiles.filter(file => records.has(file) || !fs.existsSync(path.join(root, file)));

  const { graph, fileGraph } = await projectScanGraph(root, config, records, git, owner, plugins);
  graph.skippedOversizeFiles = skippedOversizeFiles;
  graph.commit = gitCommit(root);

  const specFile = path.join(archDir, 'fractal.json');
  const spec = fs.existsSync(specFile)
    ? readJson(specFile)
    : scaffoldFractalSpec({ graph, fileGraph, config });

  const pathType = file => {
    const absolute = path.join(root, file);
    if (!fs.existsSync(absolute) || fs.realpathSync(absolute) !== absolute) return null;
    const stat = fs.statSync(absolute);
    return stat.isDirectory() ? 'directory' : stat.isFile() ? 'file' : null;
  };

  const evidenceStatus = computeEvidenceStatus({
    spec,
    dirty: git.dirtyFiles,
    added: [...git.added].filter(file => records.has(file)),
    renames: git.renames,
    pathType,
    owner,
    isSource: file => SOURCE_EXT_RE.test(file),
  });

  const { unmappedTerritories, territoryHints } = findUnmappedTerritories(census, config, ignored);

  // Baseline comparison: optional baseline.json wins over previous facts.json.
  const baselineFile = path.join(archDir, 'baseline.json');
  const previousFactsFile = path.join(archDir, 'facts.json');
  let baseGraph = graph;
  if (fs.existsSync(baselineFile)) {
    const parsed = readJson(baselineFile);
    baseGraph = parsed?.graph ?? parsed;
  } else if (fs.existsSync(previousFactsFile)) {
    try {
      const prior = readJson(previousFactsFile);
      const priorGraph = prior?.graph ?? prior;
      if (Array.isArray(priorGraph?.nodes) && Array.isArray(priorGraph?.edges)) baseGraph = priorGraph;
    } catch (err) {
      if (!(err instanceof SyntaxError) && err.code !== 'ENOENT') throw err;
    }
  }

  const difference = (left, right) => {
    const ids = new Set((right ?? []).map(item => item.id));
    return (left ?? []).map(item => item.id).filter(id => !ids.has(id)).sort();
  };

  const diff = {
    dirtyModules: graph.nodes.filter(node => node.dirtyFiles.length).map(node => node.id),
    addedNodes: difference(graph.nodes, baseGraph.nodes),
    removedNodes: difference(baseGraph.nodes, graph.nodes),
    addedEdges: difference(graph.edges, baseGraph.edges),
    removedEdges: difference(baseGraph.edges, graph.edges),
    violations: graph.violations,
  };
  diff.status = graph.violations.length
    ? 'violations'
    : Object.values(diff).some(list => Array.isArray(list) && list.length)
      ? 'changed'
      : 'clean';

  const facts = {
    schemaVersion: SCHEMA_VERSION,
    scannedAt: new Date().toISOString(),
    commit: graph.commit,
    graph,
    fileGraph,
    diff,
    evidenceStatus,
    unmappedTerritories,
    ...(territoryHints.length && { territoryHints }),
    ...(pluginWarnings.length && { pluginWarnings }),
  };

  if (write) {
    fs.mkdirSync(archDir, { recursive: true });
    if (init) {
      writeArtifact(archDir, 'arch.config.json', config, { createOnly: true });
      writeArtifact(archDir, 'fractal.json', spec, { createOnly: true });
    }
    writeArtifact(archDir, 'facts.json', facts, { compact: true });
  }

  return {
    facts,
    graph,
    fileGraph,
    config,
    spec,
    diff,
    evidenceStatus,
    unmappedTerritories,
    pluginWarnings,
    census,
  };
}
