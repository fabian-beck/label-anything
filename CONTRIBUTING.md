# Contributing to Label Anything

Label Anything has two implementations, in Rust and in TypeScript, that follow one
language-neutral spec. This page says where things are and how to build and test them.

## Repository layout

```text
spec/          JSON Schemas, prose spec, defaults table, presets, expression grammar
conformance/   language-neutral test cases used by every implementation
fonts/         bundled Noto Sans subset (SIL OFL 1.1)
rust/          the core and its bindings: la-core, la-text, la-expr, la-svg, la-raster,
               la-render, la-cli, la-wasm, la-py, la-capi, and the label-anything facade
ts/            pure TypeScript implementation (@label-anything/core, text, svg, raster, cli)
               and the WebAssembly package (@label-anything/wasm)
bindings/      Java (FFM/JNI), Python extras (matplotlib, Plotly, seaborn), JS extras
bench/         regression suite (scenarios, evaluator, runner) and the benchmark against other tools
docs/          the documentation site (docs/README.md) and the architecture decision records
examples/      runnable examples per language, the tutorials of the documentation site
tools/         code generation and maintenance scripts
```

Notes for working on the engine sit next to what they cover:

* [`bench/README.md`](bench/README.md): the regression suite;
  [`bench/compare/README.md`](bench/compare/README.md): the benchmark against other
  labeling tools;
* [`RELEASING.md`](RELEASING.md), [`CHANGELOG.md`](CHANGELOG.md);
* [`ts/packages/core/PORTING.md`](ts/packages/core/PORTING.md): how the TypeScript
  engine mirrors the Rust core;
* [`docs/README.md`](docs/README.md): building and writing the documentation site;
* [`docs/adr/`](docs/adr/README.md): the architecture decision records.

## Build and test

```sh
# Rust (the Python extension, label-anything-py, is built and tested with maturin)
(cd rust && cargo fmt --all --check && cargo clippy --workspace --all-targets -- -D warnings && cargo test --workspace --exclude label-anything-py)
# TypeScript and the JavaScript helpers (npm workspace at the repository root)
npm ci && npm run build && npm run typecheck:tests && npm test
# Conformance (both)
(cd rust && cargo test -p label-anything --test conformance)
npm run conformance
# Schema cross-check
python3 conformance/check_schema.py
# Python: unused imports and names, syntax errors (pip install ruff)
ruff check --select F,E9 bench bindings/python-extras rust/crates/la-py tools examples docs conformance
# Licenses of the dependencies
node tools/check-licenses.mjs
```

How to build the other packages is in their READMEs: [Python](rust/crates/la-py/README.md),
[Java](bindings/java/README.md#building-from-source) and
[WebAssembly](ts/packages/wasm-adapter/README.md#building-from-source).

Some files are generated. After a change of `spec/defaults.md`, `spec/presets/`,
`spec/schema/`, `LICENSE` or `NOTICE`, run `node tools/codegen.mjs`; CI runs it with
`--check`.
