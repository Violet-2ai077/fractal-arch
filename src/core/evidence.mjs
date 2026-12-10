import fs from 'node:fs';
import path from 'node:path';
import { edgeId, toPosixPath, withDatabase } from './schema.mjs';

function evidencePath(file) {
  if (typeof file !== 'string' || !file) return null;
  const normalized = toPosixPath(file);
  if (path.isAbsolute(normalized) || /[:\0]/.test(normalized) || normalized.split('/').includes('..')) return null;
  return path.posix.normalize(normalized).replace(/\/$/, '');
}

const safeEvidence = relative => relative && relative.split('/').every(part =>
  !part.startsWith('.') && !/\.(?:key|pem|p12|pfx)$/i.test(part) &&
  !/^id_(?:rsa|dsa|ecdsa|ed25519)$/i.test(part));

/** Derive the evidence service's permitted file and directory paths from one snapshot. */
export function buildEvidenceAllowlist(model, graph = {}, repoRoot = model.projectRoot ?? path.dirname(model.archDir ?? path.resolve('.arch'))) {
  graph = withDatabase(graph);
  const root = fs.realpathSync(repoRoot);
  const files = new Set();
  const dirs = new Set();
  function add(raw, declared = false) {
    const relative = evidencePath(raw);
    if (!safeEvidence(relative)) return;
    if (declared && fs.statSync(path.join(root, relative), { throwIfNoEntry: false })?.isDirectory()) {
      dirs.add(relative);
    } else if (!raw.endsWith('/')) {
      files.add(relative);
    }
  }
  const observedEdges = new Map((graph.edges ?? []).map(edge => [edgeId(edge.from, edge.to), edge]));
  for (const node of Object.values(model.nodes)) {
    for (const link of node.links) {
      for (const evidence of link.epistemic?.evidenceEdges ?? []) {
        for (const sample of evidence.samples ?? []) {
          if (sample.from) add(sample.from);
          if (sample.to) add(sample.to);
          if (sample.file) add(sample.file);
        }
        if (evidence.kind === 'code') {
          for (const sample of observedEdges.get(evidence.id)?.samples ?? []) {
            add(sample.from);
            add(sample.to);
          }
        } else if (evidence.kind === 'file' && typeof evidence.id === 'string') {
          const arrow = evidence.id.indexOf('->');
          if (arrow !== -1) {
            add(evidence.id.slice(0, arrow));
            add(evidence.id.slice(arrow + 2));
          } else {
            add(evidence.id);
          }
        }
      }
    }
    for (const file of node.evidenceFiles) add(file, true);
    for (const flow of node.flows) for (const file of flow.evidenceFiles ?? []) add(file, true);
    for (const route of node.metrics?.routes ?? []) add(route.file);
  }
  for (const route of model.searchIndex?.routes ?? []) add(route.file);
  for (const group of ['tables', 'functions']) {
    for (const object of Object.values(graph.dbIndex?.[group] ?? {})) {
      add(object.definedIn);
      for (const link of object.viaFunctions ?? []) add(link.file);
    }
  }
  for (const edge of graph.dbEdges ?? []) {
    for (const samples of Object.values(edge.samplesByKind ?? {})) {
      for (const sample of samples) add(sample.file);
    }
  }
  for (const warning of model.validation?.warnings ?? []) {
    if (warning.code === 'undeclared_coupling') {
      for (const sample of warning.samples ?? []) {
        add(sample.from);
        add(sample.to);
      }
    }
  }
  return { files, dirs };
}

const evidenceDenied = () => Object.assign(new Error('该文件不在架构证据清单中'), { status: 403 });

/** Read a bounded excerpt or list approved immediate directory entries. */
export function readEvidenceSnippet(repoRoot, relativeFile, line = 1, radius = 12, allowlist, cache) {
  const requested = evidencePath(relativeFile);
  if (!requested) throw allowlist ? evidenceDenied() : new Error('证据路径必须位于仓库内');
  if (!Number.isSafeInteger(line) || line < 1 || !Number.isSafeInteger(radius) || radius < 0) {
    throw new RangeError('证据行号或范围无效');
  }
  const permittedFile = relative => safeEvidence(relative) &&
    (allowlist.files.has(relative) || allowlist.dirs.has(path.posix.dirname(relative)));
  const permittedDir = relative => safeEvidence(relative) && allowlist.dirs.has(relative);
  if (allowlist && !permittedFile(requested) && !permittedDir(requested)) throw evidenceDenied();
  const root = fs.realpathSync(repoRoot);
  const file = fs.realpathSync(path.resolve(root, requested));
  const relative = path.relative(root, file).split(path.sep).join('/');
  if (path.isAbsolute(relative) || relative === '..' || relative.startsWith('../')) {
    throw allowlist ? evidenceDenied() : new Error('证据路径必须位于仓库内');
  }
  const stat = fs.statSync(file);
  if (stat.isDirectory()) {
    if (allowlist && (!permittedDir(requested) || !permittedDir(relative))) throw evidenceDenied();
    const entries = fs.readdirSync(file, { withFileTypes: true }).filter(entry => {
      if (!allowlist) return true;
      const child = relative + '/' + entry.name;
      return entry.isDirectory() ? permittedDir(child) : entry.isFile() && permittedFile(child);
    }).map(entry => entry.name).sort().slice(0, 50);
    return { kind: 'directory', file: relativeFile, entries };
  }
  if (allowlist && (!permittedFile(requested) || !permittedFile(relative))) throw evidenceDenied();
  const readableFile = info => info.isFile() && info.size <= 8 * 1024 * 1024;
  if (!readableFile(stat)) throw new Error('证据文件类型或大小超出读取范围');
  let lines = cache?.get(file);
  if (!lines) {
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    let source;
    try {
      if (!readableFile(fs.fstatSync(fd))) throw new Error('证据文件类型或大小超出读取范围');
      source = fs.readFileSync(fd, 'utf8');
    } finally {
      fs.closeSync(fd);
    }
    if (source.includes('\0')) throw new Error('证据文件必须为文本');
    lines = source ? source.replace(/(?:\r\n|\r|\n)$/, '').split(/\r\n|\r|\n/) : [];
    cache?.set(file, lines);
  }
  const totalLines = lines.length;
  const anchor = Math.min(line, totalLines);
  const startLine = totalLines ? Math.max(1, anchor - Math.min(radius, 39)) : 0;
  const endLine = Math.min(totalLines, anchor + Math.min(radius, 40));
  const content = lines.slice(Math.max(0, startLine - 1), endLine).map(text => text.slice(0, 4096)).join('\n');
  return { kind: 'file', file: relativeFile, totalLines, startLine, endLine, highlightLine: line, content };
}
