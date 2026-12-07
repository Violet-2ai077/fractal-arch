import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { NODE_ROLE_SET, SCHEMA_VERSION } from '../core/schema.mjs';
import { loadFractalModel } from '../core/model.mjs';

function assertPlainObject(val, label) {
  if (!val || typeof val !== 'object' || Array.isArray(val)) {
    throw new Error(`Expected ${label} to be a JSON object`);
  }
}

function validateNodeShape(nodeId, node) {
  assertPlainObject(node, `node "${nodeId}"`);
  if (typeof node.name !== 'string' || !node.name.trim()) {
    throw new Error(`Node "${nodeId}" requires a non-empty string "name"`);
  }
  if (node.role !== undefined && !NODE_ROLE_SET.has(node.role)) {
    throw new Error(`Node "${nodeId}" has invalid role "${node.role}"`);
  }
  for (const listKey of ['inputs', 'outputs', 'children', 'links', 'flows', 'owns', 'invariants', 'evidenceFiles', 'portMappings']) {
    if (node[listKey] !== undefined && !Array.isArray(node[listKey])) {
      throw new Error(`Node "${nodeId}" field "${listKey}" must be an array`);
    }
  }
}

function atomicWriteJson(dest, value) {
  const dir = path.dirname(dest);
  fs.mkdirSync(dir, { recursive: true });
  const temp = path.join(dir, randomUUID() + '.tmp');
  try {
    fs.writeFileSync(temp, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
    fs.renameSync(temp, dest);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

function applyOperation(spec, op) {
  assertPlainObject(op, 'patch operation');
  const kind = op.op ?? op.type;
  if (kind === 'mergeNode' || kind === 'node') {
    const id = op.nodeId ?? op.id;
    if (typeof id !== 'string' || !id) throw new Error('mergeNode requires nodeId');
    assertPlainObject(op.value, `mergeNode(${id}).value`);
    const merged = { ...(spec.nodes[id] ?? {}), ...op.value };
    validateNodeShape(id, merged);
    spec.nodes[id] = merged;
    return `mergeNode:${id}`;
  }
  if (kind === 'replaceNode' || kind === 'replace') {
    const id = op.nodeId ?? op.id;
    if (typeof id !== 'string' || !id) throw new Error('replaceNode requires nodeId');
    validateNodeShape(id, op.value);
    spec.nodes[id] = { ...op.value };
    return `replaceNode:${id}`;
  }
  if (kind === 'removeNode' || kind === 'remove-node') {
    const id = op.nodeId ?? op.id;
    if (typeof id !== 'string' || !id) throw new Error('removeNode requires nodeId');
    if (id === spec.rootId) throw new Error('Cannot remove rootId node');
    delete spec.nodes[id];
    for (const node of Object.values(spec.nodes)) {
      if (Array.isArray(node.children)) {
        node.children = node.children.filter(childId => childId !== id);
      }
    }
    return `removeNode:${id}`;
  }
  if (kind === 'upsertConcept' || kind === 'concept') {
    const id = op.id ?? op.value?.id;
    if (typeof id !== 'string' || !id) throw new Error('upsertConcept requires id');
    assertPlainObject(op.value, `upsertConcept(${id}).value`);
    spec.concepts ??= [];
    const idx = spec.concepts.findIndex(c => c.id === id);
    const next = op.replace ? { ...op.value, id } : { ...(idx >= 0 ? spec.concepts[idx] : {}), ...op.value, id };
    if (typeof next.name !== 'string' || !next.name.trim()) {
      throw new Error(`Concept "${id}" requires a non-empty string "name"`);
    }
    if (idx >= 0) spec.concepts[idx] = next;
    else spec.concepts.push(next);
    return `upsertConcept:${id}`;
  }
  if (kind === 'removeConcept') {
    const id = op.id;
    if (typeof id !== 'string' || !id) throw new Error('removeConcept requires id');
    spec.concepts = (spec.concepts ?? []).filter(c => c.id !== id);
    return `removeConcept:${id}`;
  }
  if (kind === 'setScaffolded' || kind === 'scaffolded') {
    if (typeof op.value !== 'boolean') throw new Error('setScaffolded requires boolean value');
    spec.scaffolded = op.value;
    return `setScaffolded:${op.value}`;
  }
  throw new Error(`Unknown patch operation: ${kind}`);
}

/**
 * Atomically patch .arch/fractal.json (single node merge/replace, remove node,
 * concept upsert, scaffolded flag, or transactional --batch).
 */
export function patchFractalSpec(projectRoot = '.', {
  archDir,
  operations = [],
  scaffolded,
  write = true,
} = {}) {
  const root = fs.realpathSync(projectRoot);
  const resolvedArch = path.resolve(root, archDir ?? '.arch');
  const specFile = path.join(resolvedArch, 'fractal.json');
  if (!fs.existsSync(specFile)) {
    throw new Error(`fractal.json not found in ${resolvedArch}; run "fractal-arch scan --init" first`);
  }

  const original = JSON.parse(fs.readFileSync(specFile, 'utf8'));
  assertPlainObject(original, 'fractal.json');
  assertPlainObject(original.nodes, 'fractal.json#nodes');

  const next = structuredClone(original);
  next.schemaVersion = SCHEMA_VERSION;

  const applied = [];
  for (const op of operations) {
    applied.push(applyOperation(next, op));
  }
  if (typeof scaffolded === 'boolean') {
    next.scaffolded = scaffolded;
    applied.push(`setScaffolded:${scaffolded}`);
  }

  if (typeof next.rootId !== 'string' || !next.rootId) {
    throw new Error('Patched fractal.json must have a non-empty rootId');
  }

  if (write) {
    atomicWriteJson(specFile, next);
  }

  let validation = null;
  if (fs.existsSync(path.join(resolvedArch, 'facts.json'))) {
    const model = loadFractalModel(resolvedArch, { projectRoot: root });
    validation = {
      ok: model.validation.ok,
      errors: model.validation.errors,
      warnings: model.validation.warnings,
      epistemicSummary: model.validation.epistemicSummary,
    };
  }

  return {
    ok: validation ? validation.ok : true,
    applied,
    scaffolded: next.scaffolded === true,
    validation,
  };
}
