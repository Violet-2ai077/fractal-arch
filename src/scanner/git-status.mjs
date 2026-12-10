import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';

/**
 * Execute a git command with sandbox-safe EPERM fallback using temporary files
 * when subprocess pipes/socketpairs are disallowed by the runtime.
 */
export function runGit(dir, args, { input, maxBuffer = 64 * 1024 * 1024 } = {}) {
  const fullArgs = ['--no-optional-locks', '-C', dir, ...args];
  const result = spawnSync('git', fullArgs, {
    encoding: 'utf8',
    maxBuffer,
    ...(input !== undefined && { input }),
  });
  if (result.error?.code !== 'EPERM') {
    return {
      ok: !result.error && result.status === 0,
      stdout: result.stdout ?? '',
      status: result.status ?? (result.error ? -1 : 0),
    };
  }
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'fractal-git-'));
  try {
    const outFile = path.join(temp, 'stdout');
    const outFd = fs.openSync(outFile, 'wx', 0o600);
    let inFd = null;
    try {
      if (input !== undefined) {
        const inFile = path.join(temp, 'stdin');
        fs.writeFileSync(inFile, input, { mode: 0o600 });
        inFd = fs.openSync(inFile, 'r');
      }
      const retry = spawnSync('git', fullArgs, { stdio: [inFd ?? 'ignore', outFd, 'ignore'] });
      if (retry.error || retry.status !== 0 || fs.fstatSync(outFd).size > maxBuffer) {
        return { ok: false, stdout: '', status: retry.status ?? -1 };
      }
      return { ok: true, stdout: fs.readFileSync(outFile, 'utf8'), status: 0 };
    } finally {
      fs.closeSync(outFd);
      if (inFd !== null) fs.closeSync(inFd);
    }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

export function gitCommit(dir) {
  const res = runGit(dir, ['rev-parse', 'HEAD']);
  return res.ok ? res.stdout.trim() || null : null;
}

export function gitStatus(root, modules, ignored = () => false) {
  const repositories = new Set();
  for (const dir of ['.', ...(modules ?? []).flatMap(module => module.paths ?? [])]) {
    let current = path.resolve(root, dir);
    while (true) {
      if (fs.existsSync(path.join(current, '.git'))) {
        repositories.add(current);
        break;
      }
      if (current === root || current === path.dirname(current)) break;
      current = path.dirname(current);
    }
  }
  const dirty = new Set();
  const added = new Set();
  const renames = new Map();
  for (const dir of repositories) {
    const res = runGit(dir, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
    const fields = (res.ok ? res.stdout : '').split('\0');
    const prefix = name => path.relative(root, path.join(dir, name)).split(path.sep).join('/');
    for (let i = 0; fields[i]; i++) {
      const status = fields[i].slice(0, 2);
      const file = prefix(fields[i].slice(3));
      // In -z mode the destination precedes the original, even for names with newlines.
      if (/[RC]/.test(status)) {
        const original = prefix(fields[++i]);
        if (status.includes('R') && !ignored(original)) {
          dirty.add(original);
          if (!ignored(file)) renames.set(original, file);
        }
      }
      if (ignored(file)) continue;
      dirty.add(file);
      if (status === '??' || /[ARC]/.test(status)) added.add(file);
    }
  }
  return { dirtyFiles: [...dirty].sort(), added, renames };
}

const UNSAFE_REF_RE = /(?:^-\S*|[\0\r\n\s~^:?*[\]\\])/;

export function validateGitRef(ref, label = 'ref') {
  if (typeof ref !== 'string' || !ref.trim()) throw new Error(`Invalid git ${label}: must be a non-empty string`);
  const trimmed = ref.trim();
  if (trimmed.startsWith('-') || UNSAFE_REF_RE.test(trimmed)) {
    throw new Error(`Unsafe git ${label}: ${JSON.stringify(ref)}`);
  }
  return trimmed;
}

function discoverRepositories(root, config) {
  const repos = new Set();
  for (const dir of ['.', ...(config?.modules ?? []).flatMap(m => m.paths ?? [])]) {
    let current = path.resolve(root, dir);
    while (true) {
      if (fs.existsSync(path.join(current, '.git'))) {
        repos.add(current);
        break;
      }
      if (current === root || current === path.dirname(current)) break;
      current = path.dirname(current);
    }
  }
  return [...repos];
}

export function collectChangedFiles(projectRoot, config, { base, head = null, committedOnly = false } = {}) {
  const root = fs.realpathSync(projectRoot);
  const safeBase = validateGitRef(base, 'base');
  const safeHead = head ? validateGitRef(head, 'head') : null;
  const repos = discoverRepositories(root, config);
  const changed = new Set();

  for (const repoDir of repos) {
    const range = safeHead ? `${safeBase}...${safeHead}` : `${safeBase}...HEAD`;
    const diffRes = runGit(repoDir, ['diff', '--name-only', '-z', '--end-of-options', range]);
    if (diffRes.ok) {
      for (const entry of diffRes.stdout.split('\0')) {
        if (!entry) continue;
        const rel = path.relative(root, path.join(repoDir, entry)).split(path.sep).join('/');
        if (rel && !rel.startsWith('..')) changed.add(rel);
      }
    }
  }

  if (!safeHead && !committedOnly) {
    const status = gitStatus(root, config?.modules ?? []);
    for (const f of status.dirtyFiles) changed.add(String(f).replace(/\\/g, '/'));
  }

  return [...changed].sort();
}
