import fs from 'node:fs';
import path from 'node:path';

export function readBlueprints(directory, moduleIds) {
  if (!fs.existsSync(directory)) return [];
  const blueprints = [], seen = new Set();
  for (const entry of fs.readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
    const blueprint = JSON.parse(fs.readFileSync(path.join(directory, entry.name), 'utf8'));
    if (!blueprint.moduleId) continue;
    if (!moduleIds.has(blueprint.moduleId) || seen.has(blueprint.moduleId)) {
      throw new Error('Unknown or duplicate blueprint module in ' + entry.name);
    }
    seen.add(blueprint.moduleId);
    blueprints.push(blueprint);
  }
  return blueprints;
}

const validPath = file => typeof file === 'string' && !/[\\:\0]/.test(file) &&
  file.split('/').every(part => part && part !== '.' && part !== '..');

function renamedPath(file, dirty, renames) {
  if (renames.has(file)) return renames.get(file);
  const children = dirty.filter(item => item.startsWith(file + '/'));
  const destinations = new Set(children.map(child => {
    const suffix = child.slice(file.length), next = renames.get(child);
    return next?.endsWith(suffix) ? next.slice(0, -suffix.length) : undefined;
  }));
  if (destinations.size === 1) return destinations.values().next().value;
}

const emptyStatus = () => ({ dirtyStations: [], affectedFlows: [], brokenEvidence: [],
  invalidFlowSteps: [], uncoveredAddedFiles: [], stale: false });

export function blueprintStatus({ blueprints, spec = {}, dirty, added, renames, pathType, owner, isSource }) {
  const modules = Object.create(null), nodes = Object.create(null);
  const files = [...dirty], dirtySet = new Set(files);
  const coverage = new Map();
  function check(evidence, coverageKey, broken, context = {}) {
    if (!coverage.has(coverageKey)) coverage.set(coverageKey, { exact: new Set(), dirs: new Set() });
    const { exact, dirs } = coverage.get(coverageKey);
    let changed = false;
    for (const raw of new Set(evidence)) {
      const file = typeof raw === 'string' ? raw.replace(/\/$/, '') : '';
      const type = validPath(file) && pathType(file);
      if (!type || (raw.endsWith('/') && type !== 'directory')) {
        const renamedTo = renamedPath(file, files, renames);
        broken.push({ ...context, file: raw, reason: renamedTo ? 'renamed' : 'missing', ...(renamedTo && { renamedTo }) });
        changed = true;
      } else if (type === 'directory') {
        dirs.add(file + '/');
        changed ||= dirtySet.has(file) || files.some(changed => changed.startsWith(file + '/'));
      } else {
        exact.add(file);
        changed ||= dirtySet.has(file);
      }
    }
    return changed;
  }

  for (const [id, node] of Object.entries(spec.nodes ?? {})) {
    const evidence = [...(node.evidenceFiles ?? []), ...(node.flows ?? []).flatMap(flow => flow.evidenceFiles ?? [])];
    if (!spec.scaffolded && node.moduleId) modules[node.moduleId] ??= emptyStatus();
    if (!evidence.length) continue;
    const brokenEvidence = [];
    const changed = check(evidence, null, brokenEvidence);
    nodes[id] = { dirty: changed, stale: brokenEvidence.length > 0, brokenEvidence };
  }
  for (const blueprint of blueprints) {
    const { moduleId } = blueprint;
    const supplement = spec.moduleSupplements?.[moduleId] ?? {};
    const stations = [...(blueprint.stations ?? []), ...(supplement.extraStations ?? [])];
    const stationIds = new Set(stations.map(station => station.id));
    if (stationIds.size !== stations.length) throw new Error('Duplicate station in ' + moduleId);
    const status = modules[moduleId] ??= emptyStatus();
    for (const { id, evidenceFiles } of stations) {
      if (!evidenceFiles?.length) {
        status.brokenEvidence.push({ stationId: id, file: null, reason: 'empty' });
        status.dirtyStations.push(id);
      } else if (check(evidenceFiles, moduleId, status.brokenEvidence, { stationId: id })) {
        status.dirtyStations.push(id);
      }
    }
    for (const { id, steps, evidenceFiles } of [...(blueprint.flows ?? []), ...(supplement.extraFlows ?? [])]) {
      for (const { stationId } of steps) {
        if (!stationIds.has(stationId)) status.invalidFlowSteps.push({ flowId: id, stationId });
      }
      if (check(evidenceFiles ?? [], moduleId, status.brokenEvidence, { flowId: id }) ||
          steps.some(step => status.dirtyStations.includes(step.stationId))) status.affectedFlows.push(id);
    }
  }
  for (const file of added) {
    const moduleId = owner(file);
    if (!modules[moduleId]) continue;
    const covered = [coverage.get(null), coverage.get(moduleId)].some(entry =>
      entry && (entry.exact.has(file) || [...entry.dirs].some(prefix => file.startsWith(prefix))));
    if (!covered) modules[moduleId].uncoveredAddedFiles.push(file);
  }
  for (const status of Object.values(modules)) {
    status.uncoveredAddedFiles.sort();
    status.stale = Boolean(status.brokenEvidence.length || status.invalidFlowSteps.length ||
      status.uncoveredAddedFiles.filter(isSource).length >= 3);
  }
  return { modules, nodes };
}
