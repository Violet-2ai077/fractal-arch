import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Create a symlink and report whether the platform allowed it. Windows only grants
 * SeCreateSymbolicLinkPrivilege to elevated processes or machines with Developer Mode
 * enabled, and some CI containers forbid it outright, so filesystem-alias security tests
 * must degrade to the assertions they can still prove instead of failing the suite.
 * Directory junctions are attempted too because NTFS junctions need no privilege.
 */
export function trySymlink(target, linkPath, type) {
  try {
    fs.symlinkSync(target, linkPath, type);
    return true;
  } catch {
    return false;
  }
}

/** Create a temporary directory under the platform temp root, never a hardcoded POSIX path. */
export function tempDir(t, prefix) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}
