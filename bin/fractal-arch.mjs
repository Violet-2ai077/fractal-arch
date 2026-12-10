#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { censusProject, collectChangedFiles, scanProject } from '../src/scanner/index.mjs';
import {
  buildImpactOverlay,
  computeArchitectureImpact,
  hasStrictFailures,
  loadFractalModel,
  renderImpactMarkdown,
  renderMarkdownReport,
  renderStandaloneHtml,
} from '../src/core/model.mjs';
import { createFractalServer, publicFractalModel } from '../src/server/index.mjs';
import { buildAgentContext } from '../src/agent/context.mjs';
import { patchFractalSpec } from '../src/agent/patch.mjs';
import { installBuiltinSkill, readBuiltinSkill } from '../src/agent/skill.mjs';

const usage = `fractal-arch — Agent-Native fractal architecture compiler, verifier, and explorer

  fractal-arch census [projectDir] [--arch-dir <dir>] [--depth <n>] [--json]
  fractal-arch scan [projectDir] [--arch-dir <dir>] [--init] [--allow-plugins] [--json]
  fractal-arch context [projectDir] [--arch-dir <dir>] [--focus <nodeId>] [--budget <n>] [--json]
  fractal-arch patch [projectDir] [--arch-dir <dir>] [--node <id> [--replace] --in <file|->] [--remove-node <id>] [--concept <id> --in <file|->] [--scaffolded <true|false>] [--batch <file|->]
  fractal-arch validate [projectDir] [--arch-dir <dir>] [--json] [--strict]
  fractal-arch report [projectDir] [--arch-dir <dir>] [--lang zh|en] [--out <file>]
  fractal-arch impact [projectDir] [--arch-dir <dir>] --base <ref> [--head <ref>] [--committed-only] [--hops <n>] [--json] [--markdown]
  fractal-arch serve [projectDir] [--arch-dir <dir>] [--host <ip>] [--port <n|auto>] [--diff <base>] [--preview] [--allowed-hosts <csv>] [--allow-plugins]
  fractal-arch export [projectDir] [--arch-dir <dir>] [--html] [--out <file>]
  fractal-arch skill [--print] [--install <path>]
  fractal-arch --help

projectDir defaults to the current directory. Relative --arch-dir paths resolve
inside the project (default .arch). Export writes JSON to stdout unless --out is set.`;

function readInputJson(filePath) {
  const raw = !filePath || filePath === '-'
    ? fs.readFileSync(0, 'utf8')
    : fs.readFileSync(path.resolve(filePath), 'utf8');
  return JSON.parse(raw);
}

async function main([command, ...args]) {
  if (!command || ['--help', '-h', 'help'].includes(command) || args.includes('--help')) return console.log(usage);
  const string = { type: 'string' };
  const boolean = { type: 'boolean' };

  if (command === 'skill') {
    const { values } = parseArgs({
      args,
      allowPositionals: false,
      options: { print: boolean, install: string },
    });
    if (values.install) {
      const dest = installBuiltinSkill(values.install);
      console.log('Installed fractal-arch skill to ' + dest);
      return;
    }
    process.stdout.write(readBuiltinSkill());
    return;
  }

  const commands = {
    census: { depth: string, json: boolean },
    scan: { init: boolean, 'allow-plugins': boolean, json: boolean },
    context: { focus: string, budget: string, json: boolean },
    patch: {
      node: string,
      replace: boolean,
      'remove-node': string,
      concept: string,
      scaffolded: string,
      batch: string,
      in: string,
      json: boolean,
    },
    validate: { json: boolean, strict: boolean },
    report: { lang: string, out: string },
    impact: { base: string, head: string, 'committed-only': boolean, hops: string, json: boolean, markdown: boolean },
    export: { out: string, html: boolean },
    serve: { host: string, port: string, diff: string, preview: boolean, 'allowed-hosts': string, 'allow-plugins': boolean },
  };
  if (!Object.hasOwn(commands, command)) throw new Error('Unknown command ' + command);
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { 'arch-dir': string, ...commands[command] },
  });
  if (positionals.length > 1) throw new Error('Expected a single project directory');
  const projectRoot = fs.realpathSync(positionals[0] ?? '.');
  const archDir = path.resolve(projectRoot, values['arch-dir'] ?? '.arch');

  if (command === 'census') {
    const depth = values.depth !== undefined ? Number(values.depth) : 2;
    if (!Number.isInteger(depth) || depth < 0 || depth > 8) throw new Error('Expected --depth between 0 and 8');
    const result = censusProject(projectRoot, { archDir, depth });
    if (values.json) return console.log(JSON.stringify(result, null, 2));
    console.log(`${result.projectName}: ${result.directories.length} directories (hasGit=${result.hasGit}, truncated=${result.truncated})`);
    for (const dir of result.directories) {
      const flags = [dir.gitIgnored && 'ignored', dir.isGitRepo && 'git', dir.truncated && 'truncated'].filter(Boolean).join(',');
      console.log(`  ${dir.path.padEnd(28)} tracked=${dir.trackedFiles} untracked=${dir.untrackedFiles} [${dir.hint}${flags ? ' ' + flags : ''}]`);
    }
    return;
  }

  if (command === 'scan') {
    const result = await scanProject(projectRoot, {
      archDir,
      init: values.init,
      allowPlugins: Boolean(values['allow-plugins']),
    });
    const { graph, diff, pluginWarnings, unmappedTerritories } = result;
    if (values.json) {
      return console.log(JSON.stringify({
        modules: graph.nodes.length,
        edges: graph.edges.length,
        fileEdges: result.fileGraph.edges.length,
        status: diff.status,
        unmappedTerritories,
        pluginWarnings,
      }, null, 2));
    }
    for (const w of pluginWarnings ?? []) console.error(`warning [${w.code}]: ${w.plugin} — ${w.reason}`);
    console.log(`${graph.nodes.length} modules, ${graph.edges.length} edges (${diff.status})`);
    if (values.init) {
      console.log('hint: review .arch/arch.config.json boundaries or run the fractal-arch Agent Skill for semantic synthesis.');
    }
    return;
  }

  if (command === 'context') {
    const budget = values.budget !== undefined ? Number(values.budget) : 6000;
    if (!Number.isInteger(budget) || budget < 256) throw new Error('Expected --budget >= 256');
    const facts = fs.existsSync(path.join(archDir, 'facts.json'))
      ? undefined
      : (await scanProject(projectRoot, { archDir, write: false })).facts;
    const ctx = buildAgentContext(projectRoot, { archDir, focus: values.focus ?? null, budget, facts });
    if (values.json) return console.log(JSON.stringify(ctx, null, 2));
    console.log(`focus=${ctx.focus} mode=${ctx.mode} scaffolded=${ctx.scaffolded} tokens~${ctx.budget.estimatedTokens}/${ctx.budget.maxTokens} truncated=${ctx.budget.truncatedCount}`);
    console.log(`validation: ok=${ctx.validation.ok} errors=${ctx.validation.errors.length} warnings=${ctx.validation.warnings.length}`);
    console.log(`missingSemantics: ${ctx.missingSemantics.length} nodes`);
    return;
  }

  if (command === 'patch') {
    const operations = [];
    let scaffolded;
    if (values.scaffolded !== undefined) {
      if (values.scaffolded !== 'true' && values.scaffolded !== 'false') {
        throw new Error('Expected --scaffolded to be "true" or "false"');
      }
      scaffolded = values.scaffolded === 'true';
    }
    if (values.batch) {
      const batchInput = readInputJson(values.batch);
      if (Array.isArray(batchInput)) {
        operations.push(...batchInput);
      } else if (batchInput && typeof batchInput === 'object') {
        if (Array.isArray(batchInput.operations)) operations.push(...batchInput.operations);
        if (typeof batchInput.scaffolded === 'boolean' && scaffolded === undefined) {
          scaffolded = batchInput.scaffolded;
        }
      } else {
        throw new Error('Expected --batch JSON to be an array or { operations, scaffolded? }');
      }
    }
    if (values.node) {
      const nodeValue = readInputJson(values.in);
      operations.push({ op: values.replace ? 'replaceNode' : 'mergeNode', nodeId: values.node, value: nodeValue });
    }
    if (values['remove-node']) {
      operations.push({ op: 'removeNode', nodeId: values['remove-node'] });
    }
    if (values.concept) {
      const conceptValue = readInputJson(values.in);
      operations.push({ op: 'upsertConcept', id: values.concept, value: conceptValue, replace: Boolean(values.replace) });
    }
    if (!operations.length && scaffolded === undefined) {
      throw new Error('No patch operations provided (use --node, --remove-node, --concept, --scaffolded, or --batch)');
    }
    const result = patchFractalSpec(projectRoot, { archDir, operations, scaffolded });
    if (values.json) console.log(JSON.stringify(result, null, 2));
    else console.log(`applied ${result.applied.length} patch(es), validation ok=${result.ok}`);
    return;
  }

  if (command === 'serve') {
    const host = values.host ?? '127.0.0.1';
    const rawPort = values.port ?? '4312';
    const port = rawPort === 'auto' ? 0 : Number(rawPort);
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Expected a port between 0 and 65535, or "auto"');
    const preview = values.preview;
    const allowPlugins = preview ? false : Boolean(values['allow-plugins']);
    if (!fs.existsSync(path.join(archDir, 'facts.json'))) {
      await scanProject(projectRoot, { archDir, allowPlugins, preview });
    }
    const server = createFractalServer({
      projectRoot,
      archDir,
      host,
      port,
      preview,
      allowedHosts: values['allowed-hosts'],
      allowPlugins,
      diffBase: values.diff ?? null,
    });
    server.on('error', err => {
      if (err.code === 'EACCES') {
        console.error(`Port ${port} refused (EACCES — often inside a Windows Hyper-V/WinNAT excluded port range). Try --port auto or another port.`);
      } else if (err.code === 'EADDRINUSE') {
        console.error(`Port ${port} is already in use (EADDRINUSE). Try --port auto or choose a different port.`);
      } else {
        console.error(err.message);
      }
      process.exitCode = 1;
    });
    return server.fractalListen().once('listening', () => {
      console.log('http://' + (host.includes(':') ? '[' + host + ']' : host) + ':' + server.address().port);
    });
  }

  const facts = fs.existsSync(path.join(archDir, 'facts.json'))
    ? undefined
    : (await scanProject(projectRoot, { archDir, write: false })).facts;
  const model = loadFractalModel(archDir, { projectRoot, facts });

  if (command === 'validate') {
    if (values.json) console.log(JSON.stringify(model.validation, null, 2));
    else {
      const { errors, warnings, epistemicSummary } = model.validation;
      console.log(`${errors.length} errors, ${warnings.length} warnings (FACT ${epistemicSummary.FACT}, INFERENCE ${epistemicSummary.INFERENCE}, RELAY ${epistemicSummary.RELAY}, ratio ${epistemicSummary.factRatio})`);
      for (const error of errors) console.log(error.code, error.nodeId ?? error.moduleId);
    }
    if (!model.validation.ok || (values.strict && hasStrictFailures(model.validation))) process.exitCode = 1;
    return;
  }

  if (command === 'report') {
    const lang = values.lang === 'en' ? 'en' : 'zh';
    const md = renderMarkdownReport(model, { lang });
    if (values.out) fs.writeFileSync(values.out, md, 'utf8');
    else process.stdout.write(md);
    return;
  }

  if (command === 'impact') {
    if (!values.base) throw new Error('Expected --base <git-ref> for impact analysis');
    const maxHops = values.hops !== undefined ? Number(values.hops) : 2;
    if (!Number.isInteger(maxHops) || maxHops < 0 || maxHops > 8) throw new Error('Expected --hops between 0 and 8');
    let config = {};
    try { config = JSON.parse(fs.readFileSync(path.join(archDir, 'arch.config.json'), 'utf8')); } catch {}
    const changedFiles = collectChangedFiles(projectRoot, config, {
      base: values.base,
      head: values.head ?? null,
      committedOnly: Boolean(values['committed-only']),
    });
    const impact = computeArchitectureImpact(model, config, {
      changedFiles,
      base: values.base,
      head: values.head ?? null,
      maxHops,
    });
    if (values.json) {
      console.log(JSON.stringify({ ...impact, overlay: buildImpactOverlay(impact, model) }, null, 2));
    } else if (values.markdown) {
      process.stdout.write(renderImpactMarkdown(impact, model));
    } else {
      console.log(`impact (${values.base}..${values.head ?? 'WORKTREE'}): ${impact.changedFiles.length} file(s), ${impact.directNodeIds.length} direct, ${impact.impactedNodeIds.length} impacted, ${impact.affectedFlows.length} flow(s), ${impact.affectedConcepts.length} concept(s)`);
    }
    return;
  }

  const portable = publicFractalModel(model, Boolean(values.html));
  const body = values.html
    ? renderStandaloneHtml(portable)
    : JSON.stringify(portable, null, 2) + '\n';
  if (values.out) fs.writeFileSync(values.out, body, 'utf8');
  else process.stdout.write(body);
}

main(process.argv.slice(2)).catch(error => {
  console.error('fractal-arch:', error.message);
  process.exitCode = 1;
});
