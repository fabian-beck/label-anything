# @label-anything/wasm

> **Experimental:** Label Anything is still experimental and under active development,
> mostly by an AI coding assistant (Claude Code) with limited human oversight. The API,
> the problem format and the placements can change without deprecation.

The Rust core of [Label Anything](https://fabian-beck.github.io/label-anything/) compiled
to WebAssembly, with exactly the JavaScript API of the pure TypeScript engine
`@label-anything/core`. It has no dependencies. How to use it, and its size and speed:
[JavaScript and TypeScript](https://fabian-beck.github.io/label-anything/getting-started/javascript/#webassembly)
on the documentation site.

## Building from source

Requirements: Rust with the `wasm32-unknown-unknown` target and `wasm-bindgen-cli` of
exactly the version of the `wasm-bindgen` crate in `rust/Cargo.lock` (the build script
checks it). From the repository root:

```sh
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.129
npm install                                  # npm workspace
npm run build:wasm -w @label-anything/wasm   # cargo build + wasm-bindgen into wasm/
npm run build                                # TypeScript (all packages)
npx vitest run                               # all packages
npm run test:browser -w @label-anything/wasm # Playwright + Chromium smoke test
```

`npm run build:wasm -- --no-default-features` leaves out the PNG, JPEG and WebP decoders;
the other options are described in `scripts/build-wasm.mjs`. Without `wasm/`, the
WebAssembly tests are skipped with a warning; they fail instead when `LA_WASM_REQUIRED`
is set, as in CI.

MIT License.
