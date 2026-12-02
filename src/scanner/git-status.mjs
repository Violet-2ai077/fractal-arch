import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';

function porcelain(dir) {
  const args = ['--no-optional-locks', '-C', dir, 'status', '--porcelain=v1', '-z', '--untracked-files=all'];
  const maxBuffer = 64 * 1024 * 1024;
  const result = spawnSync('git', args, { encoding: 'utf8', maxBuffer });
  if (result.error?.code !== 'EPERM') return !result.error && result.status === 0 ? result.stdout : '';
  // Some restricted runtimes permit Git but disable the socket pairs used for subprocess pipes.
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'fractal-status-'));
  try {
    const file = path.join(temp, 'porcelain');
    const fd = fs.openSync(file, 'wx', 0o600);
    try {
      const retry = spawnSync('git', args, { stdio: ['ignore', fd, 'ignore'] });
      if (retry.error || retry.status !== 0 || fs.fstatSync(fd).size > maxBuffer) return '';
    } finally { fs.closeSync(fd); }
    return fs.readFileSync(file, 'utf8');
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
}

export function gitStatus(root, modules, ignored = () => false) {
  const repositories = new Set();
  for (const dir of ['.', ...modules.flatMap(module => module.paths)]) {
    let current = path.resolve(root, dir);
    while (true) {
      if (fs.existsSync(path.join(current, '.git'))) { repositories.add(current); break; }
      if (current === root || current === path.dirname(current)) break;
      current = path.dirname(current);
    }
  }
  const dirty = new Set(), added = new Set(), renames = new Map();
  for (const dir of repositories) {
    const fields = porcelain(dir).split('\0');
    const prefix = name => path.relative(root, path.join(dir, name)).split(path.sep).join('/');
    for (let i = 0; fields[i]; i++) {
      const status = fields[i].slice(0, 2), file = prefix(fields[i].slice(3));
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
