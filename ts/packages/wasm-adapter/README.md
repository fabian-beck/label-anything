# @label-anything/wasm

> **Experimental:** Label Anything is still experimental and under active development,
> mostly by an AI coding assistant (Claude Code) with limited human oversight. The API,
> the problem format and the placements can change without deprecation.

The Rust core of [Label Anything](https://github.com/fabian-beck/label-anything) compiled
to WebAssembly, with exactly the JavaScript API of the pure TypeScript engine
`@label-anything/core`. How to use it: [JavaScript and
TypeScript](https://fabian-beck.github.io/label-anything/getting-started/javascript/#webassembly)
on the documentation site. This file is about building, measuring and testing it.

* Rust crate: `rust/crates/la-wasm` (wasm-bindgen, `wasm32-unknown-unknown`)
* This package: the compiled module (`wasm/label_anything_bg.wasm`), the wasm-bindgen glue
  (`wasm/label_anything.js`, generated with `--target web`) and the TypeScript wrapper
  (`dist/`). It has no dependencies: the type declarations it shares with
  `@label-anything/core` (the problem, the result, the options) are copied into
  `dist/core-types/` when the package is packed (`scripts/bundle-types.mjs`), so the
  tarball installs on its own.
* Example: `examples/web/index.html` (labels SVG circles in the browser)

## Building from source

Requirements: Rust with the `wasm32-unknown-unknown` target and `wasm-bindgen-cli` of
exactly the version of the `wasm-bindgen` crate in `rust/Cargo.lock` (the build script
checks it):

```sh
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.129
npm install                                  # at the repository root (npm workspace)
npm run build:wasm -w @label-anything/wasm   # cargo build + wasm-bindgen into wasm/
npm run build                                # TypeScript (all packages)
npx vitest run                               # all packages
npm run test:browser -w @label-anything/wasm # Playwright + Chromium smoke test
node examples/brief/js_6_2_wasm.mjs          # the brief's §6.2 example with @label-anything/wasm
```

The CI job `wasm` (`.github/workflows/ci.yml`) does exactly this with Rust 1.97.0 and
wasm-bindgen-cli 0.2.129, builds the native CLI for the equality tests, checks the size
budget (gzip < 1.1 MB) and runs the smoke test in Chromium.

The build uses its own Cargo profile (`wasm-release`, passed with `--config`: fat LTO, one
codegen unit), so it does not invalidate native release builds. Options of
`scripts/build-wasm.mjs`: `--no-default-features`, `--features …`, `--opt-level` (default
`z`; the hot crates named in the script get "s" then, else the same level),
`--core-opt-level` (default `3`), `--keep-names` (keep the name section for profiling).
Without `wasm/`, the WebAssembly tests are skipped with a warning; they fail instead when
`LA_WASM_REQUIRED` is set, as in CI.

## Size

`label_anything_bg.wasm` is 982 KB gzip (2,575 KB raw) with everything the native facade
has: full shaping, the SVG backend and the PNG/JPEG/WebP decoders. Without the decoders
(`npm run build:wasm -- --no-default-features`) it is 802 KB gzip. The solver and the
raster pipeline are compiled at opt-level 3, the rest for size (`--opt-level`,
`--core-opt-level` change that): 9–16 % faster than "s" everywhere for 74 KB.

## Performance

About 1.1 times the native solver's time; a `place()` call adds the JSON round trip of
the problem and the result (pass JSON text to skip `JSON.stringify`). The measured times
against the performance targets are in [`bench/README.md`](https://github.com/fabian-beck/label-anything/blob/main/bench/README.md#where-they-stand)
(`python -m bench.perf --wasm`); `npm run bench:raster -w @label-anything/wasm` times
raster backgrounds.

## Tests

`test/`:

* `place.test.ts`: every `conformance/problems/*.json` places with `hard_violations == 0`,
  deterministically (object and JSON text); every `conformance/validate` case through
  `validate`, and invalid ones through `place` (`PlaceError` with the Rust error list);
  debug SVG; `PlaceError` equals the core class.
* `callbacks.test.ts`: each option, including exceptions and invalid return values.
* `raster.test.ts`: pixels vs. the same image as `rgba` base64, views, checks.
* `native.test.ts`: the result equals the output of the native CLI
  (`label-anything place`) with `solver.strategy: "greedy"` for every conformance problem
  (all fields but the wall-clock times). Needs `cargo build -p label-anything-cli` (or
  `LA_CLI=…`); `LA_EXTRA_PROBLEMS=a.json,b.json` adds problems.
* `init-*.test.ts`, `panic.test.ts`: initialization paths, panics, traps, instance reset.

`browser/smoke.pw.mjs`: Chromium loads `dist/` and `wasm/` from a small static server
(`browser/server.mjs`), initializes with `instantiateStreaming`, places problems (with a
canvas `measure` callback and `ImageData` pixels) and checks the results.
