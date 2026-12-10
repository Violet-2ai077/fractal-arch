import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import { scanProject } from '../src/scanner/index.mjs';
import { compileFractalModel } from '../src/core/model.mjs';
import { createTreeSitterPlugin } from '../examples/tree-sitter-plugin/index.mjs';

// Minimal deterministic AST stub matching web-tree-sitter's Tree/Node contract for zero-dep offline unit tests.
function mockParserFactory() {
  return function parse(lang, source) {
    const namedChildren = [];
    const lines = source.split('\n');
    if (lang === 'go') {
      lines.forEach((line, row) => {
        const imp = /import\s+"([^"]+)"/.exec(line) ?? /^\s+"([^"]+)"/.exec(line);
        if (imp) {
          const lit = { type: 'interpreted_string_literal', text: `"${imp[1]}"`, startPosition: { row }, namedChildren: [] };
          namedChildren.push({
            type: 'import_spec',
            text: lit.text,
            startPosition: { row },
            namedChildren: [lit],
            childForFieldName: name => (name === 'path' ? lit : null),
          });
        }
        const fn = /^func\s+([A-Z]\w*)\s*\(/.exec(line);
        if (fn) {
          const id = { type: 'identifier', text: fn[1], startPosition: { row }, namedChildren: [] };
          namedChildren.push({
            type: 'function_declaration',
            text: line,
            startPosition: { row },
            namedChildren: [id],
            childForFieldName: name => (name === 'name' ? id : null),
          });
        }
      });
    } else if (lang === 'rust') {
      lines.forEach((line, row) => {
        const useMatch = /^use\s+([\w:]+);/.exec(line.trim());
        if (useMatch) {
          const scoped = { type: 'scoped_identifier', text: useMatch[1], startPosition: { row }, namedChildren: [] };
          namedChildren.push({
            type: 'use_declaration',
            text: line,
            startPosition: { row },
            namedChildren: [scoped],
            childForFieldName: name => (name === 'argument' ? scoped : null),
          });
        }
        const pubFn = /^pub\s+fn\s+(\w+)/.exec(line.trim());
        if (pubFn) {
          const vis = { type: 'visibility_modifier', text: 'pub', startPosition: { row }, namedChildren: [] };
          const id = { type: 'identifier', text: pubFn[1], startPosition: { row }, namedChildren: [] };
          namedChildren.push({
            type: 'function_item',
            text: line,
            startPosition: { row },
            namedChildren: [vis, id],
            childForFieldName: name => (name === 'name' ? id : null),
          });
        }
      });
    }
    return { rootNode: { type: 'source_file', text: source, startPosition: { row: 0 }, namedChildren } };
  };
}

test('optional Tree-sitter plugin extracts Go and Rust cross-module FACT edges with injectable parserFactory', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fractal-ts-plugin-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const put = (rel, text) => {
    const dest = path.join(root, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, text);
  };

  // Go multi-module project
  put('go.mod', 'module example.com/platform\n\ngo 1.22\n');
  put('services/gateway/main.go', 'package main\nimport "example.com/platform/services/billing"\nfunc StartGateway() {}\n');
  put('services/billing/billing.go', 'package billing\nfunc Charge() {}\n');

  // Rust workspace crates
  put('crates/engine/Cargo.toml', '[package]\nname = "calc-engine"\nversion = "0.1.0"\n');
  put('crates/engine/src/lib.rs', 'pub fn compute() -> i32 { 42 }\n');
  put('crates/cli/Cargo.toml', '[package]\nname = "calc-cli"\nversion = "0.1.0"\n');
  put('crates/cli/src/main.rs', 'use calc_engine::compute;\npub fn run() { compute(); }\n');

  // Wrapper plugin invoking createTreeSitterPlugin with injected mockParserFactory
  // A Windows absolute path parses as the "e:" URL scheme inside an ESM specifier, so a real file URL is required.
  const pluginEntry = pathToFileURL(fileURLToPath(new URL('../examples/tree-sitter-plugin/index.mjs', import.meta.url))).href;
  put('local-plugin.mjs', `
import { createTreeSitterPlugin } from ${JSON.stringify(pluginEntry)};
const mockParserFactory = ${mockParserFactory.toString()};
export default function () {
  return createTreeSitterPlugin({ extensions: ['.go', '.rs'], mode: 'override', parserFactory: mockParserFactory });
}
`);

  put('.arch/arch.config.json', JSON.stringify({
    schemaVersion: 2,
    projectName: 'polyglot-go-rust',
    rootId: 'system',
    modules: [
      { id: 'gateway', paths: ['services/gateway'] },
      { id: 'billing', paths: ['services/billing'] },
      { id: 'cli', paths: ['crates/cli'] },
      { id: 'engine', paths: ['crates/engine'] },
    ],
    exclude: [{ path: 'local-plugin.mjs', reason: 'Plugin bootstrap' }],
    plugins: ['./local-plugin.mjs'],
  }));

  // Without allowPlugins -> external plugin is blocked safely (warning emitted; built-in Tier-0 Go/Rust still runs)
  const blocked = await scanProject(root, { write: false });
  assert.equal(blocked.pluginWarnings.length, 1);
  assert.equal(blocked.pluginWarnings[0].code, 'plugin_blocked');

  // With allowPlugins -> Tree-sitter override plugin runs cleanly and produces Go and Rust cross-module FACT edges!
  const result = await scanProject(root, { init: true, allowPlugins: true });
  assert.equal(result.pluginWarnings.length, 0);
  assert.ok(result.graph.edges.some(e => e.id === 'gateway->billing' && e.runtimeCount === 1), 'expected Go edge gateway->billing');
  assert.ok(result.graph.edges.some(e => e.id === 'cli->engine' && e.runtimeCount === 1), 'expected Rust edge cli->engine');

  const model = compileFractalModel(result);
  assert.equal(model.validation.ok, true);
  const goLink = model.nodes.system.links.find(l => l.coveredEdges?.includes('gateway->billing'));
  const rsLink = model.nodes.system.links.find(l => l.coveredEdges?.includes('cli->engine'));
  assert.equal(goLink.epistemic.kind, 'FACT');
  assert.equal(rsLink.epistemic.kind, 'FACT');
});

test('non-builtin language plugin (.kt) produces zero edges when blocked without --allow-plugins', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fractal-kt-block-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const put = (rel, text) => {
    const dest = path.join(root, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, text);
  };
  put('svc-a/App.kt', 'import com.demo.b.Helper\nfun main() {}\n');
  put('svc-b/Helper.kt', 'package com.demo.b\nclass Helper\n');
  put('kt-plugin.mjs', `
    export default {
      name: 'kt-plugin',
      extensions: ['.kt'],
      extractFile(file, source) {
        const imports = [...source.matchAll(/import\\s+([\\w.]+)/g)].map(m => ({ specifier: m[1], line: 1 }));
        return { imports };
      },
      resolveImport(file, imp) {
        return imp.specifier.startsWith('com.demo.b') ? { moduleId: 'b', file: 'svc-b/Helper.kt' } : null;
      },
    };
  `);
  put('.arch/arch.config.json', JSON.stringify({
    schemaVersion: 2,
    projectName: 'kt-demo',
    modules: [
      { id: 'a', paths: ['svc-a'] },
      { id: 'b', paths: ['svc-b'] },
    ],
    exclude: [{ path: 'kt-plugin.mjs', reason: 'plugin' }],
    plugins: ['./kt-plugin.mjs'],
  }));
  const blocked = await scanProject(root, { write: false });
  assert.equal(blocked.pluginWarnings.length, 1);
  assert.equal(blocked.graph.edges.length, 0);
  const allowed = await scanProject(root, { write: false, allowPlugins: true });
  assert.equal(allowed.pluginWarnings.length, 0);
  assert.ok(allowed.graph.edges.some(e => e.id === 'a->b'));
});

test('createTreeSitterPlugin exports valid ExtractorPlugin metadata', () => {
  const plugin = createTreeSitterPlugin({ extensions: ['.go', '.rs'], parserFactory: mockParserFactory });
  assert.equal(plugin.name, 'tree-sitter-polyglot');
  assert.equal(plugin.mode, 'override');
  assert.deepEqual(plugin.extensions, ['.go', '.rs']);
});
