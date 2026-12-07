import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SKILL_SOURCE = fileURLToPath(new URL('../../skills/fractal-arch/SKILL.md', import.meta.url));

export function readBuiltinSkill() {
  return fs.readFileSync(SKILL_SOURCE, 'utf8');
}

export function installBuiltinSkill(targetPath) {
  if (!targetPath || typeof targetPath !== 'string') {
    throw new Error('Expected a target directory or file path for --install');
  }
  const resolved = path.resolve(targetPath);
  const dest = resolved.endsWith('SKILL.md')
    ? resolved
    : path.basename(resolved) === 'fractal-arch'
      ? path.join(resolved, 'SKILL.md')
      : path.join(resolved, 'fractal-arch', 'SKILL.md');
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, readBuiltinSkill(), 'utf8');
  return dest;
}
