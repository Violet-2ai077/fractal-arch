export type NodeRole = 'system' | 'domain' | 'process' | 'store' | 'foundation' | 'station' | 'component';
export type EpistemicKind = 'FACT' | 'INFERENCE' | 'RELAY' | 'DEBT' | 'CONFLICT';
export type LinkKind = 'primary' | 'secondary' | 'debt';

export interface FractalPort {
  id: string;
  label: string;
  medium: string;
  direction?: 'in' | 'out';
  protocol?: string;
  detail?: string;
  counterpart?: string;
}

export interface FractalEndpoint {
  node: string;
  port?: string;
}

export interface EpistemicInfo {
  kind: EpistemicKind;
  grounded?: boolean;
  confidence: 'high' | 'medium' | 'low';
  reason: string;
  evidenceEdges: Array<{
    id: string;
    kind: 'code' | 'db' | 'file';
    count: number;
    samples?: Array<{ from?: string; to?: string; file?: string; line?: number; operation?: string }>;
  }>;
}

export interface FractalLink {
  id: string;
  from: FractalEndpoint;
  to: FractalEndpoint;
  label?: string;
  detail?: string;
  protocol?: string;
  medium: string;
  kind?: LinkKind;
  coveredEdges?: string[];
  epistemic?: EpistemicInfo;
}

export interface FractalFlowStep {
  order: number;
  nodeId: string;
  linkId?: string;
  packet?: string;
  action?: string;
}

export interface FractalFlow {
  id: string;
  name: string;
  summary?: string;
  steps: FractalFlowStep[];
  outputLinkId?: string;
  touchesDb?: { reads?: string[]; writes?: string[]; functions?: string[] };
  evidenceFiles?: string[];
}

export interface PortMapping {
  input: string;
  output: string;
}

export interface FractalNode {
  id: string;
  level: number;
  parentId: string | null;
  role: NodeRole;
  name: string;
  subtitle?: string;
  summary?: string;
  why?: string;
  owns: string[];
  invariants: string[];
  moduleId: string | null;
  dbBay: string | null;
  stage: string | null;
  tier: number | null;
  layout: 'layered' | 'pipeline' | null;
  inputs: FractalPort[];
  outputs: FractalPort[];
  children: string[];
  links: FractalLink[];
  flows: FractalFlow[];
  evidenceFiles: string[];
  portMappings: PortMapping[];
  metrics?: Record<string, unknown>;
  status?: Record<string, unknown>;
  cognition?: {
    evidenceState: 'verified' | 'partial' | 'conflict';
    gapCount: number;
    undeclaredCouplingCount: number;
    factLinkCount: number;
    inferenceLinkCount: number;
    conflictLinkCount: number;
    debtLinkCount: number;
    relayLinkCount: number;
  };
}

export interface FractalConcept {
  id: string;
  name: string;
  summary?: string;
  nodeIds: string[];
  enforcedNodeIds: string[];
  mentionedNodeIds: string[];
  invariants: Array<{ nodeId: string; nodeName: string; text: string }>;
}

export interface EpistemicSummary {
  FACT: number;
  INFERENCE: number;
  RELAY: number;
  groundedRelay: number;
  DEBT: number;
  CONFLICT: number;
  factRatio: number;
}

export interface ValidationResult {
  ok: boolean;
  errors: Array<{ code: string; nodeId?: string; moduleId?: string; [key: string]: unknown }>;
  warnings: Array<{ code: string; nodeId?: string; moduleId?: string; [key: string]: unknown }>;
  epistemicSummary: EpistemicSummary;
  summary: {
    nodeCount: number;
    byLevel: Record<string, number>;
    moduleCount: number;
    errors: number;
    warnings: number;
    undeclaredCouplings: number;
    unmappedTerritories: number;
  };
}

export interface FractalModel {
  schemaVersion: 2;
  rootId: string;
  nodes: Record<string, FractalNode>;
  scaffolded: boolean;
  diff: Record<string, unknown>;
  unmappedTerritories: Array<{ path: string; trackedSourceFiles: number; sampleFiles?: string[] }>;
  commit: string | null;
  truth: { ignoreRuntimeFrom?: string[] };
  validation: ValidationResult;
  concepts: FractalConcept[];
  searchIndex: {
    dbObjects: Array<{ name: string; kind: string; bay: string | null; nodeId: string | null; file?: string; line: number | null }>;
    routes: Array<{ method: string; path: string; file: string; line: number | null; moduleId: string; nodeId: string | null }>;
  };
  preview?: boolean;
}

export interface ExtractorPlugin {
  name: string;
  extensions: string[];
  mode?: 'override' | 'augment';
  detectManifests?(ctx: Record<string, unknown>): Promise<unknown[]> | unknown[];
  extractFile(file: string, source: string, ctx: Record<string, unknown>): Promise<Record<string, unknown>> | Record<string, unknown>;
  resolveImport?(fromFile: string, imp: Record<string, unknown>, ctx: Record<string, unknown>): { moduleId: string; file: string } | null;
  linkProject?(files: Map<string, Record<string, unknown>>, ctx: Record<string, unknown>): Promise<Record<string, unknown>> | Record<string, unknown>;
}

export interface FractalViewerOverlay {
  title?: string;
  summary?: string;
  highlightedNodeIds?: string[];
  nodeBadges?: Record<string, string | number>;
  dimUnmatched?: boolean;
}

export interface EvidenceRequest {
  kind: 'file' | 'sql';
  file?: string;
  line?: number;
  target?: string;
}

export interface FractalViewerOptions {
  model?: FractalModel;
  apiBase?: string;
  enableSse?: boolean;
  theme?: 'light' | 'dark' | 'auto';
  compact?: boolean;
  defaultDrawerOpen?: boolean;
  overlay?: FractalViewerOverlay | null;
  onSelectNode?(node: FractalNode): void;
  onNavigate?(nodeId: string): void;
  onModelChange?(model: FractalModel): void;
  onReadEvidence?(request: EvidenceRequest): Promise<unknown> | unknown;
  onFullscreenChange?(active: boolean): void;
}

export interface FractalViewerController {
  setModel(model: FractalModel): void;
  setOverlay(overlay: FractalViewerOverlay | null): void;
  navigate(nodeId: string): void;
  selectNode(nodeId: string): void;
  fit(): void;
  toggleFullscreen(): void;
  setFullscreen(active: boolean): void;
  isFullscreen(): boolean;
  destroy(): void;
}

export const SCHEMA_VERSION: 2;
export const NODE_ROLES: readonly NodeRole[];
export const STRICT_WARNING_CODES: Set<string>;
export function isInternalRole(role: string | undefined): boolean;
export function isInternalNode(node: Partial<FractalNode> | null | undefined): boolean;
export function isModuleContainer(node: Partial<FractalNode> | null | undefined): boolean;
export function isOverbroadEdgePattern(pattern: string): boolean;
export function hasStrictFailures(validation: ValidationResult): boolean;
export function compileFractalModel(input: Record<string, unknown>): FractalModel;
export function loadFractalModel(archDir?: string, options?: { projectRoot?: string; facts?: unknown; graph?: unknown }): FractalModel;
export function validateFractalModel(model: FractalModel, options?: Record<string, unknown>): ValidationResult;
export function buildEvidenceAllowlist(model: FractalModel, graph?: Record<string, unknown>, repoRoot?: string): { files: Set<string>; dirs: Set<string> };
export function readEvidenceSnippet(repoRoot: string, relativeFile: string, line?: number, radius?: number, allowlist?: { files: Set<string>; dirs: Set<string> }, cache?: Map<string, string[]>): Record<string, unknown>;
export function tracePortPath(modelOrNode: FractalModel | FractalNode, containerOrPort: string, portOrDirection?: string, directionOrHops?: string | number, maxHops?: number): Record<string, unknown>;
export function renderMarkdownReport(model: FractalModel, options?: { lang?: 'zh' | 'en' }): string;
export function renderStandaloneHtml(portableModel: FractalModel, options?: { title?: string; theme?: 'light' | 'dark' | 'auto'; overlay?: FractalViewerOverlay | null }): string;
export function safeInlineJson(value: unknown): string;
export function validateGitRef(ref: string, label?: string): string;
export function collectChangedFiles(projectRoot: string, config: Record<string, unknown>, options: { base: string; head?: string | null; committedOnly?: boolean }): string[];
export function computeArchitectureImpact(model: FractalModel, config: Record<string, unknown>, options?: { changedFiles?: string[]; base?: string | null; head?: string | null; maxHops?: number }): Record<string, unknown>;
export function buildImpactOverlay(impact: Record<string, unknown> | null, model?: FractalModel): FractalViewerOverlay | null;
export function renderImpactMarkdown(impact: Record<string, unknown>, model?: FractalModel): string;
export function layoutLevel(model: FractalModel, nodeId: string, options?: Record<string, unknown>): Record<string, unknown>;
export function censusProject(projectRoot?: string, options?: { archDir?: string; depth?: number; maxEntriesPerDir?: number; maxTotalWalk?: number }): Record<string, unknown>;
export function scanProject(projectRoot?: string, options?: { archDir?: string; init?: boolean; write?: boolean; allowPlugins?: boolean; preview?: boolean }): Promise<Record<string, unknown>>;
export function buildAgentContext(projectRoot?: string, options?: { archDir?: string; focus?: string | null; budget?: number }): Record<string, unknown>;
export function patchFractalSpec(projectRoot?: string, options?: { archDir?: string; operations?: unknown[]; scaffolded?: boolean; write?: boolean }): Record<string, unknown>;
export function createFractalServer(options?: Record<string, unknown>): Record<string, unknown>;
export function publicFractalModel(model: FractalModel, preview?: boolean): FractalModel;
export function mountFractalViewer(container: HTMLElement, options?: FractalViewerOptions): FractalViewerController;
