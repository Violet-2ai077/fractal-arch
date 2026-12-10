# fractal-arch

**English** | [中文文档 (README.zh-CN.md)](https://github.com/Violet-2ai077/fractal-arch/blob/main/README.zh-CN.md)

[![npm](https://img.shields.io/npm/v/fractal-arch?logo=npm&color=cb3837)](https://www.npmjs.com/package/fractal-arch)
[![CI](https://github.com/Violet-2ai077/fractal-arch/actions/workflows/ci.yml/badge.svg)](https://github.com/Violet-2ai077/fractal-arch/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/Violet-2ai077/fractal-arch/blob/main/LICENSE)
[![Node](https://img.shields.io/badge/node-%E2%89%A5%2020-brightgreen)](package.json)
[![Runtime dependencies](https://img.shields.io/badge/runtime%20dependencies-0-success)](package.json)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20Linux-lightgrey)](./.github/workflows/ci.yml)

**v0.3.0 — Zero-Dependency Agent-Native Architecture Compiler, Evidence Verifier & Interactive Explorer**

`fractal-arch` turns any single repository, monorepo, or multi-repo workspace into a **verifiable, interactive fractal architecture map** with **zero runtime dependencies** (Node.js ≥ 20, zero-build native browser ESM).

![fractal-arch workbench — L0 overview](https://raw.githubusercontent.com/Violet-2ai077/fractal-arch/main/docs/assets/workbench-overview.png)

### Why it exists

AI agents can draw a beautiful architecture diagram, but none of them can prove it still matches the code. Pure static analysis has the opposite problem: it sees every import and has no idea what a module *is*. `fractal-arch` splits the work so neither side can lie — and grades every rendered link on one scale:

| Grading | Meaning |
| :--- | :--- |
| **FACT** | Backed by a real static edge (import, HTTP route, SQL object) found by `scan` |
| **RELAY** | Structural boundary pass-through (`$self` delegation) inheriting grounding from parent cross-module facts |
| **INFERENCE** | Authored intent that no static edge proves yet |
| **DEBT** | Known, deliberately accepted technical debt |
| **CONFLICT** | Redline violation, or evidence that broke after a refactor |

```mermaid
flowchart LR
  C["census<br/>language-agnostic terrain"] --> S["scan<br/>deterministic file facts"]
  S --> A["agent<br/>context + patch"]
  A --> G["validate --strict<br/>port conservation + evidence"]
  G -->|drift, stale evidence| A
  G --> V["serve<br/>interactive workbench"]
```

### What you get

- **Deterministic Facts + Agent Semantics**: Separates objective directory terrain (`census`) and static code facts (`scan` → `.arch/facts.json`) from semantic intent (`.arch/fractal.json`), eliminating AI hallucination while avoiding brittle directory-guessing rules.
- **Built-in Multi-Language Tier-0 Scanner**: Zero-dependency static extraction for **TypeScript / JavaScript / Vue**, **Python** (same-module-first), **Rust** (`Cargo.toml` crates), **Go** (`go.mod` modules), **SQL / Python ORM** (with per-file L3 slicing), and **native `node:http` / custom `scan.httpPrefixes`**.
- **Fractal Hierarchy (3 or 4 Levels) + L0 Compound Overview**: Supports default 3-level trees (`L0 system → L1 modules → L2 internal components`) and 4-level domain grouping (`L1 domain`). Multi-domain 4-level repos open directly into **L0 Compound Domain Overview** (horizontal stacked Domain swimlanes exposing every module at L0) with a 3-state view switcher (`Compound Overview | Folded Domains | Matrix`).
- **Backbone View, Flow-Aware Ordering & Epistemic `RELAY`**: Separates structural `$self` port delegations (`RELAY`) from real inter-module/internal links so `factRatio` stays honest; collapses secondary/foundation wiring into card dependency chips (`Backbone` vs `Full Wiring`), folds mutual pairs (`A ↔ B`), orders L2 pipelines by primary business Flow, and reveals all edges instantly on focus.
- **IOAYN Tracing & Concept Inheritance**: Peel inputs forward or trace outputs backward across nested modules (`tracePortPath`), and project cross-cutting Concept Defenses cleanly down into L2 components (`Inherited` badge).
- **Zero-Dep Deliverables & Git Blast Radius**: Generate Markdown + Mermaid handbooks (`report`), single-file offline interactive HTML (`export --html`), and Git diff architecture impact analysis (`impact --base <ref>` / `serve --diff <base>`).
- **Interactive Workbench & Embeddable Viewer**: Resizable inspector drawer with click-to-source evidence preview, DSM Interaction Matrix, Business Flows, live debugging even on invalid models, and zero-global-ID multi-instance host embedding.

Drill from L0 into any module and switch to the DSM matrix — every cell is a counted, evidence-backed edge:

![DSM interaction matrix](https://raw.githubusercontent.com/Violet-2ai077/fractal-arch/main/docs/assets/matrix-view.png)

---

## 🤖 For Coding Agents (Zero-Touch Installation & Execution)

> **Human users:** You don't have to run anything manually. Just hand this repository URL to your Coding Agent (Antigravity, Claude Code, Codex, Cursor, etc.) with a prompt like:
>
> *"Read this `fractal-arch` repository, install the CLI and its built-in skill, then generate and strictly validate `.arch/` for my current workspace."*

### Step A: Install `fractal-arch` (Choose Any Method — Zero Runtime Dependencies)

Because `fractal-arch` has **zero runtime dependencies**, Node.js ≥ 20 is the only requirement:

```sh
# Option 1 (recommended): global install from npm
npm install -g fractal-arch

# Option 2: zero-install, always the latest published release
npx fractal-arch@latest --help

# Option 3: directly from the Git repository
npm install -g git+https://github.com/Violet-2ai077/fractal-arch.git

# Option 4: clone and link locally (no npm install needed)
git clone https://github.com/Violet-2ai077/fractal-arch.git ~/.local/share/fractal-arch
cd ~/.local/share/fractal-arch && npm link
```

### Step B: Install or Read the Built-In Agent Skill

`fractal-arch` ships with a standard `SKILL.md` (`skills/fractal-arch/SKILL.md`) that defines the exact anti-hallucination workflow, and this repository doubles as a Claude Code plugin marketplace.

**Claude Code — one step:**

```sh
/plugin install fractal-arch --marketplace Violet-2ai077/fractal-arch
```

**Any agent that scans a skills directory** (DeepSeek Harness `~/.agents/skills`, Codex, Cursor, Antigravity, …):

```sh
# Install into your Agent's skills directory (creates <dir>/fractal-arch/SKILL.md)
fractal-arch skill --install ~/.agents/skills             # shared agent skills directory
fractal-arch skill --install ~/.claude/skills             # Claude Code skills directory
fractal-arch skill --install ~/.gemini/config/skills      # Antigravity / Gemini
fractal-arch skill --install .agents/skills               # project-local

# Or print the skill directly to stdout to follow immediately
fractal-arch skill --print
```

### Step C: Autonomous Agent Execution Loop

Run these commands in the target workspace (add `--arch-dir <dir>` if using a custom directory instead of `.arch`):

```sh
# 0. Terrain X-ray (language-agnostic: gitIgnored, tracked/untracked counts, manifests, ext histograms)
fractal-arch census . --json

#    -> Decide module boundaries (managed modules, merged helper paths, virtual stores with paths:[],
#       explicit exclude rules with reasons) and write .arch/arch.config.json (schemaVersion: 2).

# 1. Deterministic scan + real L2 scaffold
fractal-arch scan . --init --json

# 2. Layered semantic synthesis (Token-budgeted evidence pack -> atomic transactional patch)
fractal-arch context . --json --budget 6000
fractal-arch context . --focus mod:<moduleId> --json --budget 6000
fractal-arch patch . --node mod:<moduleId> --in patch.json
fractal-arch patch . --batch batch.json         # Atomic multi-node/concept update + set scaffolded: false

# 3. Anti-hallucination conservation gate (loop until ok: true, 0 errors, 0 strict warnings)
fractal-arch validate . --strict --json

# 4. Launch interactive workbench for human review (auto port or live Git diff overlay)
fractal-arch serve . --port auto
fractal-arch serve . --diff main --port auto

# 5. Generate engineering deliverables (Markdown report, offline HTML, PR blast radius)
fractal-arch report . --out .arch/README.md
fractal-arch export . --html --out architecture.html
fractal-arch impact . --base main --markdown
```

> **Language Compatibility (EN / ZH):** Author node names, summaries, `why`, `owns`, `invariants`, flows, and concepts in **English or Chinese** matching the user's prompt or target repository's primary language. All schemas, CLI diagnostics, and the Viewer UI handle both English and Chinese seamlessly.

---

## Unified Data Model (Schema v2)

All architecture state lives in **2 declarative files (commit to Git)** + **1 derived facts file (safe to `.gitignore`)**:

- `.arch/arch.config.json` ([schema](https://github.com/Violet-2ai077/fractal-arch/blob/main/schemas/arch.config.schema.json)): Physical boundary & governance contract (`modules` with multi-path merging and virtual `store` `paths: []`, safe prefix/glob `exclude`, `forbidden` architecture redlines, optional `plugins`, `truth.ignoreRuntimeFrom`).
- `.arch/fractal.json` ([schema](https://github.com/Violet-2ai077/fractal-arch/blob/main/schemas/fractal.schema.json)): Unified fractal tree (`nodes` across L0–L3, boundary ports, links, `flows`, `concepts`, `evidenceFiles`, and L2 leaf `portMappings`).
- `.arch/facts.json`: Compact derived scan facts (aggregated `fileGraph.edges`, module `graph`, routes, SQL `dbIndex`/`dbEdges`, `diff`, `evidenceStatus`, `unmappedTerritories`). Never forwarded raw to the browser (`publicFractalModel` strips `fileGraph` and machine-local paths).

> **Editor autocomplete & validation (optional).** Both schemas are published at a stable URL, so editors can validate and autocomplete the two committed files. Add one line to the top of `.arch/arch.config.json` (or `.arch/fractal.json`) and VS Code / JetBrains picks it up immediately:
>
> ```json
> "$schema": "https://raw.githubusercontent.com/Violet-2ai077/fractal-arch/main/schemas/arch.config.schema.json"
> ```
>
> The schemas are documentation and tooling artifacts — the CLI enforces the real gate through `validate --strict`, never through a JSON Schema engine.

---

## CLI Reference

Every command except `skill` supports `--arch-dir <dir>` (resolved relative to `projectDir`, default `.arch`):

| Command | Purpose | Key Options |
| :--- | :--- | :--- |
| `fractal-arch census [dir]` | Language-agnostic directory terrain X-ray (`git check-ignore` + walk cutoff) | `--arch-dir`, `--depth <n>`, `--json` |
| `fractal-arch scan [dir]` | Deterministic static scan, L2 clustering scaffold & drift detection | `--arch-dir`, `--init`, `--allow-plugins`, `--json` |
| `fractal-arch context [dir]` | Token-budgeted structured synthesis context for Coding Agents (auto-scans if `facts.json` is absent) | `--arch-dir`, `--focus <nodeId>`, `--budget <n>`, `--json` |
| `fractal-arch patch [dir]` | Atomic partial merge, full replace, or transactional batch edit on `fractal.json` | `--arch-dir`, `--node`, `--replace`, `--remove-node`, `--concept`, `--scaffolded`, `--batch`, `--in`, `--json` |
| `fractal-arch validate [dir]` | Port conservation, epistemic summary & anti-hallucination gate | `--arch-dir`, `--json`, `--strict` |
| `fractal-arch report [dir]` | Generate Markdown architecture handbook (Mermaid + scorecard + flows + concepts) | `--arch-dir`, `--lang zh\|en`, `--out <file>` |
| `fractal-arch impact [dir]` | Git diff architecture blast-radius analysis (node-level bidirectional BFS) | `--arch-dir`, `--base <ref>`, `--head <ref>`, `--committed-only`, `--hops <n>`, `--json`, `--markdown` |
| `fractal-arch serve [dir]` | Interactive explorer (L0 Compound Overview, Backbone/Full wiring, live diff overlay) | `--arch-dir`, `--host`, `--port <n\|auto>`, `--diff <base>`, `--preview`, `--allowed-hosts`, `--allow-plugins` |
| `fractal-arch export [dir]` | Export portable JSON or zero-dependency single-file offline interactive HTML | `--arch-dir`, `--html`, `--out <file>` |
| `fractal-arch skill` | Print or install the built-in Coding Agent `SKILL.md` | `--print`, `--install <path>` |

### Strict Gate (`validate --strict`)

Standard `validate` exits `1` only on structural `errors`. With `--strict`, it also exits `1` on high-risk warnings: `architecture_violation`, `broken_evidence`, `stale_evidence`, `cross_module_evidence`, `undeclared_coupling`, `unmapped_territory`, and `overbroad_covered_edge` (such as `"*->*"`). Advisory heuristics such as `port_fan_in_bloat` warn when a container fans out >10 boundary ports on one side instead of exposing capability-oriented ports.

---

## Pluggable Extractors & Security Boundary

Built-in Tier-0 extractors cover **TypeScript / JavaScript / Vue** (including native `node:http` & `scan.httpPrefixes`), **Python** (with same-module-first resolution), **Rust** (`Cargo.toml` workspace/crate resolution), **Go** (`go.mod` module resolution), and **SQL / Python ORM** (with per-file L3 slicing).

For higher-precision AST parsing or additional languages (see the isolated Tree-sitter example in [examples/tree-sitter-plugin/](./examples/tree-sitter-plugin/README.md)), configure `arch.config.json#plugins` (`mode: 'override' | 'augment'` + cross-file `linkProject` hook; external `mode: 'override'` plugins take precedence over built-ins in both extraction and import resolution).

> **RCE Defense:** Because `arch.config.json` is committed in target repositories, **all non-built-in external plugins (local paths and npm packages) are blocked by default**. They only load when you explicitly pass `--allow-plugins` (`allowPlugins: true`), and `serve --preview` forcibly disables all external plugins.

---

## Embedding the Viewer in Host Web Apps

The Viewer is zero-build native browser ESM with `data-role` scoping (**zero global HTML `id`s**), supporting multiple independent instances on the same page:

```js
import { mountFractalViewer } from 'fractal-arch/viewer';
// Load stylesheet from 'fractal-arch/viewer/styles.css'

const viewer = mountFractalViewer(document.querySelector('#architecture'), {
  model, // Exported FractalModel JSON (embedded mode needs no HTTP/SSE)
  theme: 'auto', // 'light' | 'dark' | 'auto'
  overlay: {
    title: 'PR Impact Overlay',
    summary: 'Modules touched by current branch',
    highlightedNodeIds: ['mod:api'],
    nodeBadges: { 'mod:api': '4 commits' },
    dimUnmatched: true
  },
  onSelectNode(node) { /* ... */ },
  onNavigate(nodeId) { /* ... */ },
  async onReadEvidence(request) {
    // request: { kind: 'file', file, line } | { kind: 'sql', target }
    return await readAllowedEvidence(request);
  }
});

viewer.setOverlay(null);
viewer.setModel(nextModel);
viewer.navigate('mod:api');
viewer.selectNode('mod:api');
viewer.fit();
viewer.toggleFullscreen();
viewer.destroy();
```

---

## Keyboard & Canvas Controls

| Input | Action |
| :--- | :--- |
| Right-drag or Middle-drag | Pan canvas |
| Right-click, blank click, or `Esc` | Clear selection / projection back to overview |
| Double-click container / blank canvas | Drill into interior / Fit to viewport |
| Left-drag card, port, edge, or label | Custom layout (click `↺ 重置布局` to reset) |
| Mouse wheel / `+` / `−` | Zoom |
| `/` or `Ctrl/Cmd+K` | Search nodes, HTTP routes, and SQL objects |
| `R` / `F` | Fit view / Toggle fullscreen |
| `←` / `→` | Step Flow or IOAYN peel depth |
| `Backspace` | Clear focus or navigate up one level |

## Development & CI

Runtime stays **zero-dependency** (Node.js ≥ 20); everything below is dev-only tooling:

```sh
npm install        # devDependencies only: eslint, @eslint/js, globals, happy-dom
npm run lint       # ESLint flat config over CLI, core, scanner, agent, server, viewer and tests
npm test           # node:test suite (test/helpers/* are fixtures, not test files)
npm run dogfood    # re-scan this repository and enforce the strict architecture gate
```

`.github/workflows/ci.yml` runs lint, the full suite on **Ubuntu + Windows × Node 20/22/24**, and the self-model architecture gate on every push and pull request.

### Cross-platform guarantees

- Every authored path (`arch.config.json#modules[].paths`, `#exclude`, `fractal.json#evidenceFiles`) is POSIX-relative; Windows-style backslash paths are folded automatically, so one config scans identically on Windows and Linux.
- `.gitattributes` pins LF line endings, so checkouts, scans and diffs agree across platforms.
- Filesystem-alias security tests only skip the assertions an OS cannot prove (Windows symlink privilege); NTFS directory junctions and every other escape check still run.

## License

[MIT](LICENSE)
