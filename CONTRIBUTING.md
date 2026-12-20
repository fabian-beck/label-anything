# Contributing to Label Anything

Thanks for helping! Label Anything is a label placement engine with two first-class
implementations (Rust and TypeScript) that follow one language-neutral spec.

## Ground rules

1. **Spec first.** Behaviour is defined in `spec/` (JSON Schemas, `defaults.md`,
   presets, `expr.peg`, `spec.md`). Change the spec in the same pull request as the code.
2. **Both implementations, one behaviour.** Implement in Rust first, port to TypeScript in
   the same pull request (`ts/packages/core/PORTING.md`), and add a conformance case
   (`conformance/`). The two must never drift for more than one milestone.
3. **Every public option** needs documentation, a default (`spec/defaults.md`), a
   validation rule (both validators) and at least one conformance case.
4. **Generated files are never edited by hand.** Run `node tools/codegen.mjs` after
   touching `spec/defaults.md`, `spec/presets/`, `spec/schema/`, `LICENSE` or `NOTICE`
   (every package carries a copy of the license texts); CI runs it with `--check`.
5. **Determinism.** No hash-map iteration in decisions, stable sorts with total
   comparators, only `+ − × ÷ sqrt` and `det_math` in float code (ADR solver/determinism).
6. **Licenses.** Runtime dependencies must be MIT/Apache-2.0/BSD/ISC/Zlib-compatible.
   `node tools/check-licenses.mjs` enforces this.
7. **Benchmark first, optimize second.** A performance change needs a profile note in its
   pull request, and an ADR when it changes a design.
8. **Less is more.** A feature, an option, a test, a script or a page stays only while it
   earns its place, and what does not is removed, not kept in case (ADR project/ablation).
   No one-off scripts, working notes, dated measurement logs or copies of what lives
   elsewhere: say a thing once, where it belongs, and state conclusions, not the work
   that led to them. A change that removes more than it adds is welcome.
9. **Major decisions are recorded** in `docs/adr/<area>/<name>.md`: one short record per
   topic, as short as it can be understood, kept current, deleted when it no longer matters. Small
   features, options and tunings need none. ADR project/decision-records has the format;
   the documentation build checks that every citation names a record.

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
bench/         regression suite (scenarios, evaluator, gates) and the benchmark against other tools
docs/          the documentation site (docs/README.md) and the architecture decision records
examples/      runnable examples per language, the tutorials of the documentation site
tools/         code generation and maintenance scripts
```

Notes for working on the engine sit next to what they cover:

* [`bench/README.md`](bench/README.md) — running the regression suite, the release gates,
  the state of the performance targets; [`bench/compare/README.md`](bench/compare/README.md) —
  the benchmark against other labeling tools;
* [`RELEASING.md`](RELEASING.md) and [`CHANGELOG.md`](CHANGELOG.md) — the release
  procedure, and what changed for users; [`SECURITY.md`](SECURITY.md) — reporting a
  vulnerability, and what a host of untrusted problems has to do;
* [`ts/packages/core/PORTING.md`](ts/packages/core/PORTING.md) — how the TypeScript
  engine mirrors the Rust core;
* [`docs/project/literature/`](docs/project/literature/README.md) — what the research
  literature suggests, and where the engine's building blocks come from;
* [`docs/adr/`](docs/adr/README.md) — the architecture decision records;
  [`docs/project/ablation.md`](docs/project/ablation.md) — what each feature of the engine is worth.

## Development

```sh
# Rust (the Python extension, label-anything-py, is built and tested with maturin)
(cd rust && cargo test --workspace --exclude label-anything-py && cargo clippy --workspace --all-targets -- -D warnings)
# TypeScript and the JavaScript helpers (npm workspace at the repository root)
npm ci && npm run build && npm run typecheck:tests && npm test
# Conformance (both)
(cd rust && cargo test -p label-anything --test conformance)
npm run conformance
# Schema cross-check
python3 conformance/check_schema.py
# Python: unused imports and names, syntax errors (pip install ruff)
ruff check --select F,E9 bench bindings/python-extras rust/crates/la-py tools examples docs conformance
```

## Documentation

The documentation site is built from `docs/` with MkDocs. [`docs/README.md`](docs/README.md)
says how to build it and how its pages are written.

## Changelog and releases

Say what users will notice in `CHANGELOG.md`, under *Unreleased*: changed placements,
formats, options and APIs. One version covers every package; `node tools/version.mjs`
prints, checks and sets it. The release procedure is in `RELEASING.md`. Security reports:
`SECURITY.md`.

## Commit messages

Imperative mood, one logical change per commit, prefixed with the area when useful
(`core:`, `ts:`, `spec:`, `bench:`, `bindings:`, `docs:`, `ci:`).

## Branches

Work happens on branches merged into `main`. Every week, the workflow *Prune branches*
(`.github/workflows/prune-branches.yml`) deletes the branches whose work is in `main` and
whose last commit is a week old; a push to a deleted branch creates it again.

## Code of conduct

See `CODE_OF_CONDUCT.md`.
