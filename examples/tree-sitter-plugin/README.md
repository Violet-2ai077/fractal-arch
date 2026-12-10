# Optional Tree-sitter Polyglot Extractor Plugin

This standalone example demonstrates how to build a high-precision AST extractor plugin for `fractal-arch` using `web-tree-sitter` and `tree-sitter-wasms` without adding any runtime dependencies to `fractal-arch` itself.

> **Note (`fractal-arch >= 0.3.0`):** Go (`go.mod`) and Rust (`Cargo.toml`) now ship with built-in zero-dependency Tier-0 extractors out of the box. Use this plugin with `"mode": "override"` when you want full Tree-sitter WASM AST precision (external `override` plugins take precedence over built-ins for both `extractFile` and `resolveImport`) or want to add additional languages.

## Supported Languages

- **Go** (`.go`): `import_spec` resolved via `go.mod`, exported functions, HTTP handlers & calls
- **Rust** (`.rs`): `use_declaration` (including nested `scoped_use_list`) resolved via `Cargo.toml`, `pub` items
- **Python** (`.py`): `import_statement`, `import_from_statement`, public functions & classes
- **TypeScript / JavaScript** (`.ts`, `.tsx`, `.js`, `.mjs`): AST `import_statement` / `export_statement`

## Usage

1. Install dependencies inside this isolated example directory (or in your target project):

```sh
cd examples/tree-sitter-plugin
npm install
```

2. Register the plugin in your target project's `.arch/arch.config.json`:

```json
{
  "schemaVersion": 2,
  "plugins": [
    {
      "use": "./examples/tree-sitter-plugin/index.mjs",
      "mode": "override",
      "options": {
        "extensions": [".go", ".rs"]
      }
    }
  ]
}
```

3. Run `scan` with explicit `--allow-plugins` (external plugins are blocked by default for RCE safety):

```sh
fractal-arch scan . --init --allow-plugins
fractal-arch validate . --strict --json
```
