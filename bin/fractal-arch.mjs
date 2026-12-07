#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { scanProject } from '../src/scanner/index.mjs';
import { hasStrictFailures, loadFractalModel } from '../src/core/model.mjs';
import { createFractalServer, publicFractalModel } from '../src/server/index.mjs';

const usage = `fractal-arch — explore the architecture of a repository or workspace

  fractal-arch scan [projectDir] [--arch-dir <dir>] [--init]
  fractal-arch validate [projectDir] [--arch-dir <dir>] [--json] [--strict]
  fractal-arch serve [projectDir] [--arch-dir <dir>] [--host <ip>] [--port <n>] [--preview] [--allowed-hosts <csv>]
  fractal-arch export [projectDir] [--arch-dir <dir>] [--out <file>]
  fractal-arch --help

projectDir defaults to the current directory. Relative --arch-dir paths resolve
inside the project (default .arch). Export writes JSON to stdout unless --out is set.`;

function main([command, ...args]) {
  if (!command || ['--help', '-h', 'help'].includes(command) || args.includes('--help')) return console.log(usage);
  const string = { type: 'string' }, boolean = { type: 'boolean' };
  const commands = { scan: { init: boolean }, validate: { json: boolean, strict: boolean }, export: { out: string },
    serve: { host: string, port: string, preview: boolean, 'allowed-hosts': string } };
  if (!Object.hasOwn(commands, command)) throw new Error('Unknown command ' + command);
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { 'arch-dir': string, ...commands[command] } });
  if (positionals.length > 1) throw new Error('Expected a single project directory');
  const projectRoot = fs.realpathSync(positionals[0] ?? '.');
  const archDir = path.resolve(projectRoot, values['arch-dir'] ?? '.arch');
  if (command === 'scan') {
    const { graph, diff } = scanProject(projectRoot, { archDir, init: values.init });
    return console.log(graph.nodes.length + ' modules, ' + graph.edges.length + ' edges (' + diff.status + ')');
  }
  if (command === 'serve') {
    const host = values.host ?? '127.0.0.1', port = Number(values.port ?? 4312);
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Expected a port between 0 and 65535');
    if (!fs.existsSync(path.join(archDir, 'graph.raw.json'))) scanProject(projectRoot, { archDir });
    const server = createFractalServer({ projectRoot, archDir, host, port, preview: values.preview, allowedHosts: values['allowed-hosts'] });
    server.on('error', err => { console.error(err.message); process.exitCode = 1; });
    return server.fractalListen().once('listening', () => console.log('http://' + (host.includes(':') ? '[' + host + ']' : host) + ':' + server.address().port));
  }
  const graph = fs.existsSync(path.join(archDir, 'graph.raw.json')) ? undefined : scanProject(projectRoot, { archDir, write: false }).graph;
  const model = loadFractalModel(archDir, { projectRoot, graph });
  if (command === 'validate') {
    if (values.json) console.log(JSON.stringify(model.validation, null, 2));
    else {
      const { errors, warnings } = model.validation;
      console.log(errors.length + ' errors, ' + warnings.length + ' warnings');
      for (const error of errors) console.log(error.code, error.nodeId ?? error.moduleId);
    }
    if (!model.validation.ok || (values.strict && hasStrictFailures(model.validation))) process.exitCode = 1;
    return;
  }
  const body = JSON.stringify(publicFractalModel(model), null, 2) + '\n';
  if (values.out) fs.writeFileSync(values.out, body);
  else process.stdout.write(body);
}

try { main(process.argv.slice(2)); }
catch (error) { console.error('fractal-arch:', error.message); process.exitCode = 1; }
