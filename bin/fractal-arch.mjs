#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { censusProject, scanProject } from '../src/scanner/index.mjs';
import { hasStrictFailures, loadFractalModel } from '../src/core/model.mjs';
import { createFractalServer, publicFractalModel } from '../src/server/index.mjs';

const usage = `fractal-arch — Agent-Native fractal architecture compiler, verifier, and explorer

  fractal-arch census [projectDir] [--arch-dir <dir>] [--depth <n>] [--json]
  fractal-arch scan [projectDir] [--arch-dir <dir>] [--init] [--allow-plugins] [--json]
  fractal-arch validate [projectDir] [--arch-dir <dir>] [--json] [--strict]
  fractal-arch serve [projectDir] [--arch-dir <dir>] [--host <ip>] [--port <n>] [--preview] [--allowed-hosts <csv>] [--allow-plugins]
  fractal-arch export [projectDir] [--arch-dir <dir>] [--out <file>]
  fractal-arch --help

projectDir defaults to the current directory. Relative --arch-dir paths resolve
inside the project (default .arch). Export writes JSON to stdout unless --out is set.`;

async function main([command, ...args]) {
  if (!command || ['--help', '-h', 'help'].includes(command) || args.includes('--help')) return console.log(usage);
  const string = { type: 'string' };
  const boolean = { type: 'boolean' };
  const commands = {
    census: { depth: string, json: boolean },
    scan: { init: boolean, 'allow-plugins': boolean, json: boolean },
    validate: { json: boolean, strict: boolean },
    export: { out: string },
    serve: { host: string, port: string, preview: boolean, 'allowed-hosts': string, 'allow-plugins': boolean },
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
    if (values.init && !fs.existsSync(path.join(archDir, 'fractal.json'))) return;
    if (values.init) {
      console.log('hint: review .arch/arch.config.json boundaries or run the fractal-arch Agent Skill for semantic synthesis.');
    }
    return;
  }

  if (command === 'serve') {
    const host = values.host ?? '127.0.0.1';
    const port = Number(values.port ?? 4312);
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Expected a port between 0 and 65535');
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
    });
    server.on('error', err => { console.error(err.message); process.exitCode = 1; });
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
      console.log(`${errors.length} errors, ${warnings.length} warnings (FACT ${epistemicSummary.FACT}, ratio ${epistemicSummary.factRatio})`);
      for (const error of errors) console.log(error.code, error.nodeId ?? error.moduleId);
    }
    if (!model.validation.ok || (values.strict && hasStrictFailures(model.validation))) process.exitCode = 1;
    return;
  }

  const body = JSON.stringify(publicFractalModel(model), null, 2) + '\n';
  if (values.out) fs.writeFileSync(values.out, body);
  else process.stdout.write(body);
}

main(process.argv.slice(2)).catch(error => {
  console.error('fractal-arch:', error.message);
  process.exitCode = 1;
});
