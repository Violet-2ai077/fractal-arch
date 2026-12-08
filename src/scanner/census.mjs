import fs from 'node:fs';
import path from 'node:path';
import { runGit } from './git-status.mjs';

export const UNIVERSAL_SKIP_DIRS = new Set(['.git', 'node_modules', '__pycache__']);
export const ENV_AND_CACHE_DIRS = new Set([
  '.git', '.arch', '.codex', '.codex-tasks', '.agents', '.bugfixops', '.claude', '.cursor',
  '.idea', '.vscode', '.venv', 'venv', 'env', '.env', 'node_modules', '__pycache__',
  '.pytest_cache', '.mypy_cache', '.ruff_cache', '.tox', '.nox', 'dist', 'build', 'target',
  'coverage', 'artifacts', 'tasks', 'site-packages', 'dist-packages', 'vendor',
  '.nuxt', '.next', '.turbo', '.cache', '.gradle', '.mvn', 'out', 'tmp', 'logs',
]);
export const TEST_DIRS = new Set(['test', 'tests', '__tests__', 'spec', 'specs', 'e2e', 'fixtures']);
export const DOC_AND_META_DIRS = new Set(['docs', 'doc', 'examples', 'example', 'assets', 'public', 'static', 'schemas', 'skills', 'scripts', '.github']);

export const SOURCE_EXT_RE = /\.(?:[cm]?[jt]sx?|vue|py|sql|go|rs|rb|php|svelte|java|kt|swift|cs|cpp|cc|c|h|hpp|sh|scala|exs?|lua|dart|zig)$/i;
const BINARY_EXT_RE = /\.(?:py[co]|whl|zip|png|jpe?g|docx?|pdf|map|jar|wasm|exe|dll|so|dylib|class|tar|gz|tgz|otf|ttf|woff2?|eot|gguf|bin|pt|pth|onnx|safetensors|db|sqlite3?|parquet|h5|pkl|npy|npz|bz2|xz|7z|rar|dmg|iso|mp4|mp3|wav|avi|mov|webp|ico|gif|bmp|tiff)$/i;

const MARKER_NAMES = new Set([
  'package.json', 'pyproject.toml', 'setup.py', 'setup.cfg', 'requirements.txt',
  'go.mod', 'Cargo.toml', 'pom.xml', 'build.gradle', 'build.gradle.kts',
  'Gemfile', 'composer.json', 'CMakeLists.txt', 'Makefile', 'Dockerfile',
  'docker-compose.yml', 'docker-compose.yaml', 'compose.yml', 'compose.yaml',
  'tsconfig.json', 'README.md', 'README', 'SKILL.md', '__init__.py',
]);

function isMarker(name) {
  return MARKER_NAMES.has(name) || /\.sln$|\.csproj$/i.test(name);
}

function fileExt(name) {
  if (/\.d\.[cm]?ts$/i.test(name)) return '.d.ts';
  const idx = name.lastIndexOf('.');
  if (idx <= 0) return '(no-ext)';
  return name.slice(idx).toLowerCase();
}

function topHistogram(counts, limit = 8) {
  return Object.fromEntries(
    [...counts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, limit),
  );
}

function checkGitIgnored(repoDir, relPaths) {
  const ignored = new Set();
  if (!relPaths.length) return ignored;
  const input = relPaths.join('\0') + '\0';
  const res = runGit(repoDir, ['check-ignore', '--stdin', '-z'], { input });
  // git check-ignore exits 0 if at least one path is ignored, 1 if none ignored.
  if (res.stdout) {
    for (const item of res.stdout.split('\0')) {
      if (item) ignored.add(item.replace(/\/$/, ''));
    }
  }
  return ignored;
}

function listGitFiles(repoDir) {
  const trackedRes = runGit(repoDir, ['ls-files', '--cached', '-z']);
  const untrackedRes = runGit(repoDir, ['ls-files', '--others', '--exclude-standard', '-z']);
  const tracked = trackedRes.ok ? trackedRes.stdout.split('\0').filter(Boolean) : [];
  const untracked = untrackedRes.ok ? untrackedRes.stdout.split('\0').filter(Boolean) : [];
  return { tracked, untracked };
}

function directoryStats(relDir, files, trackedSet) {
  const prefix = relDir === '.' ? '' : relDir + '/';
  let trackedFiles = 0;
  let untrackedFiles = 0;
  let binaryFiles = 0;
  const extCounts = new Map();
  const markers = new Set();
  const sampleFiles = [];

  for (const file of files) {
    if (prefix && !file.startsWith(prefix)) continue;
    const sub = prefix ? file.slice(prefix.length) : file;
    if (trackedSet.has(file)) trackedFiles++;
    else untrackedFiles++;
    if (BINARY_EXT_RE.test(file)) binaryFiles++;
    const base = path.posix.basename(file);
    const ext = fileExt(base);
    extCounts.set(ext, (extCounts.get(ext) ?? 0) + 1);
    if (!sub.includes('/') && isMarker(base)) markers.add(base);
    if (sampleFiles.length < 6) sampleFiles.push(file);
  }
  return {
    trackedFiles,
    untrackedFiles,
    binaryFiles,
    extHistogram: topHistogram(extCounts, 8),
    markers: [...markers].sort(),
    sampleFiles,
  };
}

function hasSourceExt(extHistogram) {
  return Object.keys(extHistogram).some(ext => ext !== '(no-ext)' && ext !== '.d.ts' && SOURCE_EXT_RE.test('x' + ext));
}

function computeHint(entry, childDirs) {
  const base = entry.path === '.' ? '.' : path.posix.basename(entry.path);
  const lower = base.toLowerCase();
  if (entry.gitIgnored) return 'git-ignored';
  if (entry.truncated) return 'truncated-large-dir';
  if (ENV_AND_CACHE_DIRS.has(base) || ENV_AND_CACHE_DIRS.has(lower)) return 'environment-or-cache';
  if (TEST_DIRS.has(lower)) return 'test-suite';
  if (entry.isGitRepo && entry.depth > 0) return 'git-subrepo';
  if (entry.trackedFiles + entry.untrackedFiles === 0) return 'empty';
  if (DOC_AND_META_DIRS.has(lower) && !hasSourceExt(entry.extHistogram)) return 'docs-or-assets';
  if (['apps', 'packages', 'services', 'src'].includes(lower) && childDirs.length >= 2) return 'source-container';
  if (entry.markers.some(m => ['package.json', 'pyproject.toml', 'go.mod', 'Cargo.toml', 'pom.xml', 'Dockerfile'].includes(m))) {
    return 'package-or-service';
  }
  if (hasSourceExt(entry.extHistogram)) return 'source-module';
  return 'other';
}

/**
 * Perform a fast, language-agnostic terrain census of a repository or workspace.
 * - Uses git check-ignore + git ls-files when inside a Git repo (never descends into ignored dirs).
 * - Uses bounded disk walk (maxEntriesPerDir / maxTotalWalk) when non-Git or outside Git index.
 */
export function censusProject(projectRoot = '.', {
  archDir,
  depth = 2,
  maxEntriesPerDir = 2000,
  maxTotalWalk = 20000,
} = {}) {
  const root = fs.realpathSync(projectRoot);
  const resolvedArch = path.resolve(root, archDir ?? '.arch');
  const archRel = path.relative(root, resolvedArch).split(path.sep).join('/');
  const maxDepth = Number.isInteger(depth) && depth >= 0 ? depth : 2;

  const isArchDir = rel => Boolean(archRel && archRel !== '.' && !archRel.startsWith('..') &&
    (rel === archRel || rel.startsWith(archRel + '/')));

  const rootHasGit = fs.existsSync(path.join(root, '.git'));
  const repoCache = new Map();
  function loadRepo(repoAbs) {
    if (repoCache.has(repoAbs)) return repoCache.get(repoAbs);
    const { tracked, untracked } = listGitFiles(repoAbs);
    const repoRel = path.relative(root, repoAbs).split(path.sep).join('/');
    const toRootRel = file => (repoRel ? repoRel + '/' + file : file);
    const trackedRoot = tracked.map(toRootRel);
    const untrackedRoot = untracked.map(toRootRel);
    const trackedSet = new Set(trackedRoot);
    const allFiles = [...trackedRoot, ...untrackedRoot].filter(f => !isArchDir(f)).sort();
    const info = { repoAbs, repoRel, allFiles, trackedSet };
    repoCache.set(repoAbs, info);
    return info;
  }

  let totalWalked = 0;
  let globalTruncated = false;

  function diskWalkFiles(absDir, relDir) {
    const files = [];
    const trackedSet = new Set();
    let truncated = false;
    const stack = [[absDir, relDir]];
    while (stack.length) {
      const [curAbs, curRel] = stack.pop();
      let entries;
      try {
        entries = fs.readdirSync(curAbs, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
      } catch {
        continue;
      }
      if (entries.length > maxEntriesPerDir) {
        truncated = true;
        globalTruncated = true;
        entries = entries.slice(0, maxEntriesPerDir);
      }
      for (const entry of entries) {
        totalWalked++;
        if (totalWalked > maxTotalWalk) {
          truncated = true;
          globalTruncated = true;
          return { files: files.sort(), trackedSet, truncated };
        }
        if (entry.isSymbolicLink()) continue;
        const childRel = curRel === '.' ? entry.name : curRel + '/' + entry.name;
        if (isArchDir(childRel)) continue;
        if (entry.isDirectory()) {
          if (UNIVERSAL_SKIP_DIRS.has(entry.name)) continue;
          const childAbs = path.join(curAbs, entry.name);
          // Delegate nested Git sub-repositories to git ls-files so their .gitignore is respected.
          if (fs.existsSync(path.join(childAbs, '.git'))) {
            const subRepo = loadRepo(childAbs);
            for (const f of subRepo.allFiles) {
              files.push(f);
              if (subRepo.trackedSet.has(f)) trackedSet.add(f);
            }
            continue;
          }
          stack.push([childAbs, childRel]);
        } else if (entry.isFile()) {
          files.push(childRel);
        }
      }
    }
    return { files: files.sort(), trackedSet, truncated };
  }

  const directories = [];
  const childDirsMap = new Map();

  function inspectDir(absDir, relDir, currentDepth, activeRepoAbs) {
    const isGitRepo = fs.existsSync(path.join(absDir, '.git'));
    const repoAbs = isGitRepo ? absDir : activeRepoAbs;
    const hasGit = Boolean(repoAbs);

    let entries = [];
    let dirTruncated = false;
    try {
      entries = fs.readdirSync(absDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return;
    }
    if (entries.length > maxEntriesPerDir) {
      dirTruncated = true;
      globalTruncated = true;
      entries = entries.slice(0, maxEntriesPerDir);
    }

    const childDirs = [];
    for (const entry of entries) {
      if (entry.isSymbolicLink() || !entry.isDirectory()) continue;
      if (entry.name === '.git') continue;
      const childRel = relDir === '.' ? entry.name : relDir + '/' + entry.name;
      if (isArchDir(childRel)) continue;
      childDirs.push({ name: entry.name, rel: childRel, abs: path.join(absDir, entry.name) });
    }
    childDirsMap.set(relDir, childDirs.map(c => c.rel));

    let ignoredSet = new Set();
    if (repoAbs && childDirs.length) {
      const repoRel = path.relative(root, repoAbs).split(path.sep).join('/');
      const relToRepo = childDirs.map(c => (repoRel ? c.rel.slice(repoRel.length + 1) : c.rel));
      const ignoredInRepo = checkGitIgnored(repoAbs, relToRepo);
      for (let i = 0; i < childDirs.length; i++) {
        if (ignoredInRepo.has(relToRepo[i])) ignoredSet.add(childDirs[i].rel);
      }
    }

    let stats;
    if (repoAbs) {
      const repoInfo = loadRepo(repoAbs);
      stats = directoryStats(relDir, repoInfo.allFiles, repoInfo.trackedSet);
      // Merge nested git subrepos' stats when at root (non-git workspace containing git subrepos) or parent
    } else {
      const walked = diskWalkFiles(absDir, relDir);
      dirTruncated ||= walked.truncated;
      stats = directoryStats(relDir, walked.files, walked.trackedSet);
    }

    const record = {
      path: relDir,
      depth: currentDepth,
      hasGit,
      isGitRepo,
      gitIgnored: false,
      truncated: dirTruncated,
      ...stats,
      hint: '',
    };
    directories.push(record);

    if (currentDepth >= maxDepth) return;

    for (const child of childDirs) {
      if (ignoredSet.has(child.rel)) {
        // Git-ignored directory: report explicitly and NEVER descend into it.
        directories.push({
          path: child.rel,
          depth: currentDepth + 1,
          hasGit: true,
          isGitRepo: false,
          gitIgnored: true,
          truncated: false,
          trackedFiles: 0,
          untrackedFiles: 0,
          binaryFiles: 0,
          extHistogram: {},
          markers: [],
          sampleFiles: [],
          hint: 'git-ignored',
        });
        continue;
      }
      if (UNIVERSAL_SKIP_DIRS.has(child.name)) {
        directories.push({
          path: child.rel,
          depth: currentDepth + 1,
          hasGit,
          isGitRepo: false,
          gitIgnored: false,
          truncated: false,
          trackedFiles: 0,
          untrackedFiles: 0,
          binaryFiles: 0,
          extHistogram: {},
          markers: [],
          sampleFiles: [],
          hint: 'environment-or-cache',
        });
        continue;
      }
      if (globalTruncated && !repoAbs && !fs.existsSync(path.join(child.abs, '.git'))) {
        directories.push({
          path: child.rel,
          depth: currentDepth + 1,
          hasGit: false,
          isGitRepo: false,
          gitIgnored: false,
          truncated: true,
          trackedFiles: 0,
          untrackedFiles: 0,
          binaryFiles: 0,
          extHistogram: {},
          markers: [],
          sampleFiles: [],
          hint: 'truncated-large-dir',
        });
        continue;
      }
      inspectDir(child.abs, child.rel, currentDepth + 1, repoAbs);
    }
  }

  inspectDir(root, '.', 0, rootHasGit ? root : null);

  for (const dir of directories) {
    if (!dir.hint) dir.hint = computeHint(dir, childDirsMap.get(dir.path) ?? []);
  }

  return {
    schemaVersion: 2,
    projectName: path.basename(root),
    hasGit: rootHasGit || directories.some(d => d.isGitRepo),
    truncated: globalTruncated,
    maxDepth,
    directories,
  };
}
