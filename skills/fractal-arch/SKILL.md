---
name: fractal-arch
description: Build, synthesize, verify, and incrementally maintain a verifiable fractal architecture map (.arch/arch.config.json + .arch/fractal.json) for any repository or monorepo using the fractal-arch CLI.
---

# fractal-arch Agent Workflow (Schema v2)

Use this workflow whenever a user asks to establish, enrich, audit, or update a repository's fractal architecture map.

## Prerequisites & Bootstrap (If `fractal-arch` Is Not Yet Installed)

`fractal-arch` has **zero runtime dependencies** (requires only Node.js ≥ 20). If `fractal-arch` is not on `PATH`:
- Global install: `npm install -g fractal-arch`
- Zero-install: prefix each command with `npx fractal-arch@latest` (e.g. `npx fractal-arch@latest census . --json`)
- From Git: `npm install -g git+https://github.com/Violet-2ai077/fractal-arch.git`

Installing this skill does **not** install the CLI: the skill is instructions, the CLI is an npm package. If `fractal-arch --version` fails, install it before continuing.

## Core Principles

1. **Physical directories ≠ logical architecture boundaries**: Always inspect the repository terrain first (`census`) before deciding which directories are modules, merged helpers, virtual stores, or excluded noise.
2. **Deterministic facts first, semantics second**: Never guess imports, routes, or SQL dependencies. Ground every architecture link in scanned facts (`FACT`), mark unverified cross-boundary protocols honestly (`INFERENCE`), and declare known tech debt (`DEBT`).
3. **Never cheat the conservation gate — and design capability ports (avoid patch panels)**:
   - **Never** write static `portMappings` on L1 module containers (let `tracePortPath` dynamically traverse internal L2 links). Only L2/L3 leaf nodes (`component`/`station`) may declare `portMappings`.
   - **Never** use overbroad wildcards like `coveredEdges: ["*->*"]` or `["*"]` to hide `undeclared_coupling`.
   - **Never** assign another module's files into `evidenceFiles` (`cross_module_evidence`).
   - **Prefer capability-oriented Fan-In ports**: Expose boundary ports by *provided capability* (e.g. "Policy Gate API", "Domain Engine Commands") and fan multiple upstream callers into the same input port, rather than enumerating one input port per `(caller → module)` pair (`port_fan_in_bloat`). Container `$self <-> child` links are classified as `RELAY` (structural port delegation) rather than `INFERENCE`.
4. **Bilingual compatibility (EN / ZH)**: Write `name`, `summary`, `why`, `owns`, `invariants`, `flows`, and `concepts` in **English or Chinese**, matching the user's request or the repository's primary documentation language.

---

## Step 0: Terrain Census & Boundary Decision

Run the language-agnostic terrain X-ray first:

```sh
fractal-arch census . --json
```

Inspect `directories` (`trackedFiles`, `untrackedFiles`, `gitIgnored`, `extHistogram`, `markers`, `sampleFiles`, `hint`). For ambiguous directories, read their `README.md` or manifest (`package.json`, `pyproject.toml`, `go.mod`, `Cargo.toml`) to classify every source-bearing directory into one of four dispositions:

1. **Managed module** (`modules[]`): Independent service, package, engine, CLI, or UI layer (`role`: `process` | `foundation` | `store`).
2. **Merged helper path** (`modules[].paths`): Private helper directories (e.g., `services/api-py-helper`) belong inside their parent module's `paths` array instead of becoming standalone nodes.
3. **Virtual store** (`role: "store"`, `paths: []`): Databases, queues, or external stores with no dedicated source folder (default `dbBay = moduleId`).
4. **Explicitly excluded** (`exclude[]`): Tests, vendored packages, fixtures, or generated code as `{ "path": "...", "reason": "..." }` (deterministic prefix or safe `*`/`**` glob only — never raw regex).

If a directory's role is genuinely ambiguous, ask the user briefly; otherwise write `.arch/arch.config.json` directly (with `"schemaVersion": 2`).

---

## Step 1: Deterministic Scan & L2 Scaffold

Run:

```sh
fractal-arch scan . --init --json
```

This generates:
- `.arch/facts.json` (derived file graph, module edges, routes, SQL, diff, `evidenceStatus`, `unmappedTerritories`)
- `.arch/fractal.json` (initial Schema v2 tree with real L2 component clusters and derived leaf `portMappings`)

> Security note: External extractor plugins in `arch.config.json#plugins` are blocked by default. Only pass `--allow-plugins` when you explicitly trust the target repository's plugins.

---

## Step 2: Layered Semantic Synthesis (`context` → `patch`)

Do **not** rewrite large `fractal.json` files from scratch. Use `context` + `patch`:

1. **Synthesize L0 (`system`)**:
   ```sh
   fractal-arch context . --json --budget 6000
   ```
   Review modules, observed edges, and `missingSemantics`. Author meaningful `name`, `summary`, `why`, `owns`, `invariants`, semantic port labels, links, and cross-cutting `concepts`.

2. **Synthesize each L1 module (and optional `domain` layer for huge repos)**:
   ```sh
   fractal-arch context . --focus mod:<id> --json --budget 6000
   ```
   Inspect `moduleFacts` (`files`, `routes`, `exports`, `internalFileEdges`, `crossModuleEdges`). Refine L2 `component`/`station` names, summaries, `evidenceFiles`, internal `links`, `flows`, and leaf `portMappings`.

3. **Apply changes atomically with `patch`**:
   - Single node shallow merge (default):
     ```sh
     fractal-arch patch . --node mod:api --in patch.json
     ```
   - Transactional multi-node batch (use whenever modifying parent `links` and child `inputs`/`outputs` together, and to mark `scaffolded: false`):
     ```sh
     fractal-arch patch . --batch batch.json
     ```
     Where `batch.json` contains:
     ```json
     {
       "scaffolded": false,
       "operations": [
         { "op": "mergeNode", "nodeId": "system", "value": { "summary": "..." } },
         { "op": "replaceNode", "nodeId": "mod:api", "value": { ... } },
         { "op": "upsertConcept", "id": "port-conservation", "value": { "name": "...", "summary": "...", "pattern": "..." } }
       ]
     }
     ```

---

## Step 3: Anti-Hallucination Conservation Gate

Loop until the strict gate passes cleanly:

```sh
fractal-arch validate . --strict --json
```

Fix every error and strict warning:
- `port_conservation_input` / `port_conservation_output` / `unconnected_child_port`: Ensure every container boundary port connects internally and every non-internal child's ports connect in its parent.
- `undeclared_coupling`: Add an explicit semantic link (or scoped `coveredEdges` such as `modA->modB`, never `*->*`).
- `cross_module_evidence`: Remove evidence paths that belong to another module.
- `unmapped_territory`: Either map the directory in `arch.config.json#modules` or explicitly exclude it with a reason, then re-run `scan`.
- `broken_evidence` / `stale_evidence`: Update renamed or deleted `evidenceFiles`.
- Check `epistemicSummary.factRatio` to ensure internal and cross-module links are backed by real static evidence.

---

## Step 4: Incremental Maintenance & Interactive Review

When code evolves later:
1. Run `fractal-arch scan . --json` and `fractal-arch validate . --strict --json`.
2. Inspect only the nodes flagged by `stale_evidence`, `broken_evidence`, `undeclared_coupling`, or `unmapped_territory`.
3. Call `fractal-arch context . --focus <nodeId> --json` and patch only affected nodes.
4. Launch the interactive workbench or export deliverables for human review:
   ```sh
   fractal-arch serve . --port auto                  # Interactive workbench (L0 Compound Overview & Backbone view)
   fractal-arch serve . --diff main --port auto      # Live Git diff blast-radius overlay
   fractal-arch report . --out .arch/README.md       # Markdown handbook (Mermaid + scorecard + flows + concepts)
   fractal-arch export . --html --out arch.html      # Zero-dependency single-file offline interactive HTML
   fractal-arch impact . --base main --markdown      # PR/branch blast-radius report
   ```
   > Authoring tips for readable maps: mark database/persistence L2 components with `"stage": "store"` (also auto-inferred when `dbTableCount > 0`), and include every core step in each container's primary `flows[0]` so the layout engine orders pipelines cleanly left-to-right.
