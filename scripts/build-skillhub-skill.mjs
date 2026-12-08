#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Builds the SkillHub-flavoured copy of the built-in skill.
//
// SkillHub (skillhub.cn) requires slug/displayName/version/summary/license in the
// SKILL.md frontmatter, while Claude Code and DeepSeek Harness read name/description.
// The repository keeps the canonical skill in the agent format; this script injects
// the SkillHub fields at publish time so the version can never drift from package.json.
const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const sourceFile = path.join(root, 'skills', 'fractal-arch', 'SKILL.md');
const source = fs.readFileSync(sourceFile, 'utf8');

const match = source.match(/^---\n([\s\S]*?)\n---\n/);
if (!match) throw new Error('SKILL.md has no frontmatter block');
const agentFrontmatter = match[1].trim();
const body = source.slice(match[0].length);

const summary = '用确定性静态扫描 + Agent 语义合成，把任意仓库编译成可验证、可交互的分形架构图；每条连线标注 FACT/INFERENCE/DEBT/CONFLICT 实证等级。';

const frontmatter = [
  '---',
  'slug: fractal-arch',
  'displayName: FractalArch · 可验证架构地图',
  'version: ' + pkg.version,
  'summary: ' + summary,
  'license: ' + (pkg.license ?? 'MIT'),
  agentFrontmatter,
  '---',
].join('\n');

const outDir = path.join(root, 'dist', 'skillhub', 'fractal-arch');
fs.mkdirSync(outDir, { recursive: true });
const outFile = path.join(outDir, 'SKILL.md');
fs.writeFileSync(outFile, frontmatter + '\n' + body);

console.log('wrote ' + path.relative(root, outFile) + ' (version ' + pkg.version + ')');
console.log('publish with: skillhub publish "' + path.relative(root, outDir) + '" --changelog "<message>"');
