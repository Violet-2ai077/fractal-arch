import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { extractJs } from './extractors/ts-js.mjs';
import { extractPython } from './extractors/python.mjs';
import { extractSql } from './extractors/sql.mjs';
import { extractRust, resolveRustImport } from './extractors/rust.mjs';
import { extractGo, resolveGoImport } from './extractors/go.mjs';

const BUILTIN_PLUGINS = [
  {
    name: 'builtin:ts-js',
    builtin: true,
    mode: 'augment',
    extensions: ['.js', '.mjs', '.cjs', '.jsx', '.ts', '.mts', '.cts', '.tsx', '.vue'],
    extractFile(file, source, ctx) {
      return extractJs(file, source, ctx);
    },
  },
  {
    name: 'builtin:python',
    builtin: true,
    mode: 'augment',
    extensions: ['.py'],
    extractFile(file, source) {
      return extractPython(file, source);
    },
  },
  {
    name: 'builtin:sql',
    builtin: true,
    mode: 'augment',
    extensions: ['.sql'],
    extractFile(file, source) {
      return { db: extractSql(source) };
    },
  },
  {
    name: 'builtin:rust',
    builtin: true,
    mode: 'augment',
    extensions: ['.rs'],
    extractFile(file, source) {
      return extractRust(file, source);
    },
    resolveImport(fromFile, entry, ctx) {
      return resolveRustImport(fromFile, entry, ctx);
    },
  },
  {
    name: 'builtin:go',
    builtin: true,
    mode: 'augment',
    extensions: ['.go'],
    extractFile(file, source) {
      return extractGo(file, source);
    },
    resolveImport(fromFile, entry, ctx) {
      return resolveGoImport(fromFile, entry, ctx);
    },
  },
];

function normalizeExt(ext) {
  const lower = String(ext ?? '').trim().toLowerCase();
  return lower.startsWith('.') ? lower : '.' + lower;
}

function validatePlugin(raw, fallbackName, modeOverride) {
  if (!raw || typeof raw !== 'object') throw new Error(`Invalid extractor plugin ${fallbackName}: expected object`);
  if (typeof raw.extractFile !== 'function') {
    throw new Error(`Invalid extractor plugin ${raw.name ?? fallbackName}: missing extractFile()`);
  }
  const extensions = Array.isArray(raw.extensions) ? raw.extensions.map(normalizeExt).filter(e => e.length > 1) : [];
  if (!extensions.length) {
    throw new Error(`Invalid extractor plugin ${raw.name ?? fallbackName}: extensions must be a non-empty array`);
  }
  const mode = modeOverride ?? raw.mode ?? 'augment';
  if (mode !== 'override' && mode !== 'augment') {
    throw new Error(`Invalid extractor plugin ${raw.name ?? fallbackName}: mode must be "override" or "augment"`);
  }
  return {
    name: String(raw.name || fallbackName),
    builtin: false,
    mode,
    extensions,
    detectManifests: typeof raw.detectManifests === 'function' ? raw.detectManifests.bind(raw) : null,
    extractFile: raw.extractFile.bind(raw),
    resolveImport: typeof raw.resolveImport === 'function' ? raw.resolveImport.bind(raw) : null,
    linkProject: typeof raw.linkProject === 'function' ? raw.linkProject.bind(raw) : null,
  };
}

function resolveExternalModulePath(specifier, projectRoot) {
  if (specifier.startsWith('file://')) return specifier;
  if (specifier.startsWith('.') || path.isAbsolute(specifier)) {
    const resolved = path.isAbsolute(specifier) ? specifier : path.resolve(projectRoot, specifier);
    return pathToFileURL(resolved).href;
  }
  // Package specifier: resolve from projectRoot first so globally installed CLI finds project plugins.
  try {
    const projectRequire = createRequire(path.join(projectRoot, 'package.json'));
    return pathToFileURL(projectRequire.resolve(specifier)).href;
  } catch {
    const selfRequire = createRequire(import.meta.url);
    return pathToFileURL(selfRequire.resolve(specifier)).href;
  }
}

/**
 * Load built-in and configured extractor plugins with strict RCE defense:
 * - All non-built-in external plugins (local paths and npm packages) are REFUSED by default.
 * - Loading requires explicit allowPlugins: true AND preview !== true.
 */
export async function loadExtractorPlugins(projectRoot, pluginSpecs = [], { allowPlugins = false, preview = false } = {}) {
  const plugins = [...BUILTIN_PLUGINS];
  const warnings = [];
  const effectiveAllow = Boolean(allowPlugins) && !preview;

  for (const entry of pluginSpecs ?? []) {
    const spec = typeof entry === 'string'
      ? { use: entry, mode: undefined, options: {} }
      : entry && typeof entry === 'object'
        ? { use: entry.use ?? entry.path ?? entry.package, mode: entry.mode, options: entry.options ?? {} }
        : null;
    if (!spec?.use || typeof spec.use !== 'string') continue;

    if (!effectiveAllow) {
      warnings.push({
        code: 'plugin_blocked',
        plugin: spec.use,
        reason: preview
          ? 'External plugins are forcibly disabled in preview mode'
          : 'External plugins are disabled by default for security; pass --allow-plugins to enable',
      });
      continue;
    }

    const moduleUrl = resolveExternalModulePath(spec.use, projectRoot);
    const mod = await import(moduleUrl);
    const exported = mod.default ?? mod.createPlugin ?? mod.plugin ?? mod;
    const instance = typeof exported === 'function' ? await exported(spec.options) : exported;
    plugins.push(validatePlugin(instance, spec.use, spec.mode));
  }

  return { plugins, warnings };
}

function mergeFileFacts(target, addition) {
  if (!addition || typeof addition !== 'object') return target;
  for (const field of ['imports', 'routes', 'calls', 'listeners', 'queues', 'db', 'exports', 'routerMounts', 'orm']) {
    if (Array.isArray(addition[field]) && addition[field].length) {
      target[field] ??= [];
      target[field].push(...addition[field]);
    }
  }
  if (addition.models instanceof Map) {
    target.models ??= new Map();
    for (const [k, v] of addition.models) target.models.set(k, v);
  } else if (addition.models && typeof addition.models === 'object') {
    target.models ??= new Map();
    for (const [k, v] of Object.entries(addition.models)) target.models.set(k, v);
  }
  return target;
}

/**
 * Run all applicable extractors for a single file, respecting override vs augment mode.
 */
export async function runExtractors(plugins, file, source, ctx) {
  const ext = path.posix.extname(file).toLowerCase();
  if (!ext) return {};
  const matching = plugins.filter(plugin => plugin.extensions.includes(ext));
  if (!matching.length) return {};

  const externalOverrides = matching.filter(plugin => !plugin.builtin && plugin.mode === 'override');
  const active = externalOverrides.length
    ? [...externalOverrides, ...matching.filter(plugin => !plugin.builtin && plugin.mode === 'augment')]
    : matching;

  const combined = {};
  for (const plugin of active) {
    const facts = await plugin.extractFile(file, source, ctx);
    mergeFileFacts(combined, facts);
  }
  return combined;
}

/**
 * Run cross-file linkProject hooks for all plugins that declare one.
 */
export async function runPluginProjectLinks(plugins, fileFactsMap, ctx) {
  const deltas = [];
  for (const plugin of plugins) {
    if (typeof plugin.linkProject !== 'function') continue;
    const delta = await plugin.linkProject(fileFactsMap, ctx);
    if (delta && typeof delta === 'object') deltas.push(delta);
  }
  return deltas;
}
