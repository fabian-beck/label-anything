# Notes for coding agents

@CONTRIBUTING.md

The guide above says where things are and how to build and test. These notes add how to
work here.

## How a change travels

`spec/` says what the engine does. The Rust core (`rust/crates/la-core`) is the reference,
and the TypeScript core is its line-by-line port. A change of behavior goes through all of
them in one piece of work:

1. **Spec**: `spec/spec.md`, `defaults.md`, the presets and the schemas, then
   `node tools/codegen.mjs`.
2. **Rust**, with its tests.
3. **TypeScript**: the same change in the same file, by the rules of
   [`ts/packages/core/PORTING.md`](ts/packages/core/PORTING.md).
4. **Conformance**: a case for the new behavior, and the generated cases written again
   ([`conformance/README.md`](conformance/README.md) names the generators). A `place`
   case is an entry in `tools/conformance/make_place_cases.py`, which writes its file.
5. **What users read**: the Reference in `docs/`, `CHANGELOG.md` under *Unreleased*, and
   a decision record when a result, a format, an option or a public API changes
   ([`docs/adr/project/decision-records.md`](docs/adr/project/decision-records.md)).

What is easy to get wrong:

* **Both cores decide alike, bit for bit.** No decision follows the order of a hash map,
  sorts are stable with total comparators, and float code uses only `+ − × ÷ sqrt` and
  `det_math` (ADR solver/determinism). Port the order of the arithmetic too.
* **Generated files are not edited by hand**: `src/generated/`, the copies of `LICENSE`,
  `NOTICE` and the fonts in the packages, most of `conformance/`, the list in
  `docs/adr/README.md`. The CI job `generated` runs every generator with `--check`.
* **A new option** has a default in `spec/defaults.md`, a rule in both validators, a page
  in the Reference and a conformance case. Ask first whether it is needed: an option stays
  only while it earns its place (ADR project/ablation).
* **Less is more.** No one-off scripts, working notes, dated measurements or copies of
  what is said elsewhere. State the conclusion where it belongs, once. A change that
  removes more than it adds is welcome.
* **Dependencies** have permissive licenses (`node tools/check-licenses.mjs`).

## Checks

CI runs on `main`, on pull requests and when it is dispatched. It does not run when a
branch is pushed, so run what a change needs before you push. Each row is the local form
of jobs in `.github/workflows/ci.yml`, which has the exact commands.

| After a change of | Run |
|---|---|
| anything | `node tools/codegen.mjs --check`, `node tools/version.mjs --check` and the `ruff` line of the guide (seconds) |
| Rust | the Rust line of the guide; after a change of doc comments also `RUSTDOCFLAGS="-D warnings" cargo doc --workspace --no-deps --exclude label-anything-py` |
| TypeScript, JS helpers | the TypeScript line of the guide |
| what the engine places | both lines, with the parity fixtures written again in between: `cargo run --release --manifest-path rust/Cargo.toml -p label-anything --example place_oracle`; then the quick regression suite (`bench/README.md`) and the figures of the docs (`docs/README.md`) |
| text, raster, SVG | their generators in `tools/text/` and `tools/raster/` (`.venv/bin/python`; the text cases take 2 min) |
| Python binding, helpers | `.venv/bin/pytest -q rust/crates/la-py/tests`, then `.venv/bin/pytest -q bindings/python-extras/tests` (not in one run), `.venv/bin/python examples/tutorials/run.py python` |
| WebAssembly, playground | `LA_WASM_REQUIRED=1 npx vitest run ts/packages/wasm-adapter`, `npm run typecheck -w @label-anything/playground`, `npm run test:browser -w @label-anything/playground` (3 min) |
| C ABI, Java, Go | `python3 examples/tutorials/run.py cli c go --cli rust/target/release/label-anything`; Java: `bindings/java/README.md` |
| `docs/`, tutorials | `.venv-docs/bin/mkdocs build --strict`, `python3 examples/tutorials/run.py data`, `.venv/bin/python examples/tutorials/check_doc_json.py --cli rust/target/release/label-anything` |

**Tests that need a build skip without it**, and a stale build is worse than none. Several
hundred vitest tests compare with `rust/target/release/label-anything` or load the
WebAssembly module, and the Python tests import the installed package. After a change of
Rust code, build again what the check uses:

```sh
cargo build --release --manifest-path rust/Cargo.toml -p label-anything-cli         # the CLI
npm run build:wasm -w @label-anything/wasm                                          # the module
VIRTUAL_ENV=$PWD/.venv .venv/bin/maturin develop --release -m rust/crates/la-py/Cargo.toml   # Python
# the C library, with the JNI entry points for Java
cargo build --release --manifest-path rust/Cargo.toml -p label-anything-capi -p label-anything-cli --features label-anything-capi/jni
```

While you work on one module, run its tests alone, in both languages:
`cargo test -q -p label-anything-core NAME` and
`npx vitest run --reporter=dot ts/packages/core/test/FILE.test.ts`. With `-q` and
`--reporter=dot` a run prints its failures and a summary. The whole Rust suite takes about
two minutes with its build, vitest under one.

## Cloud sessions

A session in the cloud environment `label-anything` starts with all of this built: the
npm workspace, the release CLI and C library, the WebAssembly module, `.venv` (the Python
binding, the helpers, what the generators import), `.venv-docs`, `bench/.venv` with the
scenarios fetched and built, and JDK 25 and 17. In another environment, build what a check
needs as the READMEs say.

* Browser tests use the installed Chromium: `CHROMIUM_PATH=/opt/pw-browsers/chromium`,
  which that environment sets.
* Java: `JAVA_HOME=/usr/lib/jvm/java-25-openjdk-amd64 mvn -B -ntp -f bindings/java/pom.xml
  verify -Dlabelanything.jni.jvm=/usr/lib/jvm/java-17-openjdk-amd64/bin/java`.
* Windows and macOS run only in CI. Dispatch the CI workflow on the branch when a change
  could behave differently there (paths, line ends, threads, the stack).

## Writing

* **Text that users read** (the site, the READMEs, schema descriptions, API comments, the
  changelog) says in plain words what holds today. It promises nothing about later
  releases, makes no statements about security, and cites or summarizes no papers; names
  of algorithms and the credits that data sets ask for stay. Project policies are the
  owner's to decide: add none. [`docs/README.md`](docs/README.md) says how pages of the
  site are written.
* **Commit messages**: `area: what now holds`, as a sentence, such as `core: a turned
  label beside its line does not pay for the line`. The body says what was wrong, what
  holds now and, for changed placements, what was measured. One logical change per commit.
  Areas in use: `core`, `ts`, `spec`, `docs`, `bench`, `bindings`, `playground`, `extras`,
  `capi`, `tools`, `ci`.

## What publishes

A push to `main` runs CI, a tag `v*` is a release ([`RELEASING.md`](RELEASING.md)), and
the Pages workflow deploys the site. Merge into `main`, tag, publish packages or dispatch
Pages only when asked.
