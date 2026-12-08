import fs from 'node:fs';
import path from 'node:path';
import { loadFractalModel } from '../core/model.mjs';
import { isInternalNode, isModuleContainer } from '../core/schema.mjs';

const CHARS_PER_TOKEN = 4;

function estimateTokens(value) {
  return Math.ceil(JSON.stringify(value).length / CHARS_PER_TOKEN);
}

function readJsonOptional(file, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return fallback;
    throw err;
  }
}

function summarizeMissingSemantics(nodes) {
  const gaps = [];
  for (const node of nodes) {
    const missing = [];
    if (!node.summary?.trim()) missing.push('summary');
    if (!node.why?.trim()) missing.push('why');
    if (!node.owns?.length) missing.push('owns');
    if (!isInternalNode(node) && !node.invariants?.length) missing.push('invariants');
    if (missing.length) gaps.push({ nodeId: node.id, role: node.role, missing });
  }
  return gaps;
}

function trimArray(arr, maxLen, counter) {
  if (!Array.isArray(arr) || arr.length <= maxLen) return arr;
  counter.truncated += arr.length - maxLen;
  return arr.slice(0, maxLen);
}

/**
 * Build a deterministic, token-budgeted context package for Coding Agents.
 */
export function buildAgentContext(projectRoot = '.', {
  archDir,
  focus = null,
  budget = 6000,
  facts: providedFacts = null,
} = {}) {
  const root = fs.realpathSync(projectRoot);
  const resolvedArch = path.resolve(root, archDir ?? '.arch');
  const maxTokens = Number.isInteger(budget) && budget >= 256 ? budget : 6000;

  const facts = providedFacts ?? readJsonOptional(path.join(resolvedArch, 'facts.json'), null);
  const config = readJsonOptional(path.join(resolvedArch, 'arch.config.json'), {});
  const rawSpec = readJsonOptional(path.join(resolvedArch, 'fractal.json'), null);
  const model = loadFractalModel(resolvedArch, { projectRoot: root, facts: facts ?? undefined });

  const focusId = focus ?? model.rootId;
  const focusNode = model.nodes[focusId];
  if (!focusNode) {
    throw new Error(`Unknown focus node: ${focusId}`);
  }

  const graph = facts?.graph ?? {};
  const fileEdges = facts?.fileGraph?.edges ?? [];
  const counter = { truncated: 0 };

  let payload;
  if (!focus || focusId === model.rootId) {
    const moduleScans = new Map((graph.nodes ?? []).map(n => [n.id, n]));
    const modules = (config.modules ?? []).map(m => {
      const scan = moduleScans.get(m.id);
      return {
        id: m.id,
        label: m.label ?? m.id,
        role: m.role ?? model.nodes['mod:' + m.id]?.role ?? 'process',
        paths: m.paths ?? [],
        fileCount: scan?.fileCount ?? scan?.files?.length ?? 0,
        routeCount: scan?.surfaces?.routeCount ?? scan?.surfaces?.routes?.length ?? 0,
        routes: (scan?.surfaces?.routes ?? []).slice(0, 12).map(r => `${r.method} ${r.path} (${r.file}:${r.line ?? 1})`),
        exports: (scan?.surfaces?.exports ?? []).slice(0, 12).map(e => `${e.name} (${e.file})`),
      };
    });

    const edges = (graph.edges ?? []).map(e => ({
      id: e.id,
      from: e.from,
      to: e.to,
      runtimeCount: e.runtimeCount,
      typeOnlyCount: e.typeOnlyCount,
      kinds: e.kinds,
      samples: (e.samples ?? []).slice(0, 4),
    }));

    const childNodes = focusNode.children
      .map(id => model.nodes[id])
      .filter(Boolean)
      .map(n => ({
        id: n.id,
        name: n.name,
        role: n.role,
        moduleId: n.moduleId,
        summary: n.summary,
        childCount: n.children.length,
        inputs: n.inputs.map(p => ({ id: p.id, label: p.label, medium: p.medium })),
        outputs: n.outputs.map(p => ({ id: p.id, label: p.label, medium: p.medium })),
      }));

    payload = {
      schemaVersion: 2,
      mode: 'overview',
      focus: focusId,
      scaffolded: model.scaffolded,
      config: {
        projectName: config.projectName,
        rootId: config.rootId ?? model.rootId,
        moduleCount: (config.modules ?? []).length,
        exclude: config.exclude ?? [],
        forbidden: config.forbidden ?? [],
      },
      currentNode: rawSpec?.nodes?.[focusId] ?? {
        name: focusNode.name,
        role: focusNode.role,
        summary: focusNode.summary,
        why: focusNode.why,
        owns: focusNode.owns,
        invariants: focusNode.invariants,
        inputs: focusNode.inputs,
        outputs: focusNode.outputs,
        children: focusNode.children,
        links: focusNode.links,
      },
      children: childNodes,
      modules,
      edges,
      concepts: model.concepts,
      validation: {
        ok: model.validation.ok,
        epistemicSummary: model.validation.epistemicSummary,
        errors: model.validation.errors,
        warnings: model.validation.warnings,
      },
      unmappedTerritories: model.unmappedTerritories ?? [],
      missingSemantics: summarizeMissingSemantics([focusNode, ...focusNode.children.map(id => model.nodes[id]).filter(Boolean)]),
    };
  } else {
    const parentNode = focusNode.parentId ? model.nodes[focusNode.parentId] : null;
    const parentLinks = (parentNode?.links ?? []).filter(l => l.from.node === focusId || l.to.node === focusId);
    const children = focusNode.children
      .map(id => model.nodes[id])
      .filter(Boolean)
      .map(child => ({
        id: child.id,
        name: child.name,
        role: child.role,
        summary: child.summary,
        why: child.why,
        owns: child.owns,
        invariants: child.invariants,
        inputs: child.inputs,
        outputs: child.outputs,
        portMappings: child.portMappings,
        evidenceFiles: child.evidenceFiles,
      }));

    let moduleFacts = null;
    if (isModuleContainer(focusNode)) {
      const modId = focusNode.moduleId;
      const scan = (graph.nodes ?? []).find(n => n.id === modId);
      const internalFileEdges = fileEdges.filter(e => e.moduleId === modId);
      const crossEdges = (graph.edges ?? []).filter(e => e.from === modId || e.to === modId);
      moduleFacts = {
        moduleId: modId,
        paths: (config.modules ?? []).find(m => m.id === modId)?.paths ?? [],
        files: scan?.files ?? [],
        dirtyFiles: scan?.dirtyFiles ?? [],
        routes: scan?.surfaces?.routes ?? [],
        exports: scan?.surfaces?.exports ?? [],
        internalFileEdges,
        crossModuleEdges: crossEdges.map(e => ({
          id: e.id, from: e.from, to: e.to, runtimeCount: e.runtimeCount, kinds: e.kinds,
          samples: (e.samples ?? []).slice(0, 4),
        })),
      };
    }

    const relevantErrors = model.validation.errors.filter(e =>
      e.nodeId === focusId || focusNode.children.includes(e.nodeId) || e.moduleId === focusNode.moduleId);
    const relevantWarnings = model.validation.warnings.filter(w =>
      w.nodeId === focusId || focusNode.children.includes(w.nodeId) || w.moduleId === focusNode.moduleId ||
      (focusNode.moduleId && (w.from === focusNode.moduleId || w.to === focusNode.moduleId)));

    payload = {
      schemaVersion: 2,
      mode: 'focus',
      focus: focusId,
      scaffolded: model.scaffolded,
      parent: parentNode ? { id: parentNode.id, name: parentNode.name, role: parentNode.role, connectedLinks: parentLinks } : null,
      currentNode: rawSpec?.nodes?.[focusId] ?? {
        name: focusNode.name,
        role: focusNode.role,
        moduleId: focusNode.moduleId,
        summary: focusNode.summary,
        why: focusNode.why,
        owns: focusNode.owns,
        invariants: focusNode.invariants,
        inputs: focusNode.inputs,
        outputs: focusNode.outputs,
        children: focusNode.children,
        links: focusNode.links,
        flows: focusNode.flows,
        evidenceFiles: focusNode.evidenceFiles,
      },
      children,
      moduleFacts,
      validation: {
        ok: relevantErrors.length === 0,
        errors: relevantErrors,
        warnings: relevantWarnings,
      },
      missingSemantics: summarizeMissingSemantics([focusNode, ...focusNode.children.map(id => model.nodes[id]).filter(Boolean)]),
    };
  }

  // Deterministic progressive truncation to fit token budget.
  const steps = [
    () => {
      if (payload.moduleFacts) {
        payload.moduleFacts.internalFileEdges = trimArray(payload.moduleFacts.internalFileEdges, 40, counter);
        payload.moduleFacts.exports = trimArray(payload.moduleFacts.exports, 20, counter);
        payload.moduleFacts.files = trimArray(payload.moduleFacts.files, 40, counter);
      }
      if (payload.edges) {
        for (const e of payload.edges) e.samples = trimArray(e.samples, 2, counter);
      }
    },
    () => {
      if (payload.moduleFacts) {
        payload.moduleFacts.internalFileEdges = trimArray(payload.moduleFacts.internalFileEdges, 15, counter);
        payload.moduleFacts.exports = trimArray(payload.moduleFacts.exports, 8, counter);
        payload.moduleFacts.files = trimArray(payload.moduleFacts.files, 15, counter);
        payload.moduleFacts.routes = trimArray(payload.moduleFacts.routes, 10, counter);
      }
      if (payload.modules) {
        for (const m of payload.modules) {
          m.routes = trimArray(m.routes, 4, counter);
          m.exports = trimArray(m.exports, 4, counter);
        }
      }
      if (payload.edges) payload.edges = trimArray(payload.edges, 20, counter);
    },
    () => {
      if (payload.moduleFacts) {
        payload.moduleFacts.internalFileEdges = trimArray(payload.moduleFacts.internalFileEdges, 6, counter);
        payload.moduleFacts.files = trimArray(payload.moduleFacts.files, 6, counter);
        payload.moduleFacts.crossModuleEdges = trimArray(payload.moduleFacts.crossModuleEdges, 6, counter);
      }
      if (payload.validation) {
        payload.validation.warnings = trimArray(payload.validation.warnings, 12, counter);
        payload.validation.errors = trimArray(payload.validation.errors, 12, counter);
      }
      if (payload.edges) payload.edges = trimArray(payload.edges, 10, counter);
      if (payload.modules) {
        for (const m of payload.modules) {
          m.routes = trimArray(m.routes, 1, counter);
          m.exports = trimArray(m.exports, 1, counter);
        }
      }
    },
  ];

  for (const shrink of steps) {
    if (estimateTokens(payload) <= maxTokens) break;
    shrink();
  }

  payload.budget = {
    maxTokens,
    estimatedTokens: estimateTokens(payload),
    truncatedCount: counter.truncated,
  };
  return payload;
}
