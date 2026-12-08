#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// npm runs scripts through cmd.exe on Windows, which never expands globs, and only Node 22+
// expands them itself. Enumerating the spec files here keeps "npm test" identical on every
// platform and Node version, and keeps test/helpers/* out of the discovered suite.
const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const files = readdirSync(path.join(root, 'test'))
  .filter(name => name.endsWith('.test.mjs'))
  .sort()
  .map(name => path.join('test', name));

if (!files.length) {
  console.error('run-tests: no test/*.test.mjs files found');
  process.exitCode = 1;
} else {
  const { status, error } = spawnSync(process.execPath, ['--test', ...files], { cwd: root, stdio: 'inherit' });
  if (error) throw error;
  process.exitCode = status ?? 1;
}
