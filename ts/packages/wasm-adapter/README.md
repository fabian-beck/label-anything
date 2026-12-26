# @label-anything/wasm

> **Experimental:** Label Anything is under active development. The problem format, the
> APIs and the placements can change without deprecation.

The Rust engine of [Label Anything](https://fabian-beck.github.io/label-anything/), a
label placement engine for charts, maps and diagrams, compiled to WebAssembly. It has
the API of the TypeScript engine `@label-anything/core` and no dependencies. How to use
it, and when it is worth it: [JavaScript and
TypeScript](https://fabian-beck.github.io/label-anything/getting-started/javascript/#webassembly).

## Building from source

This needs Rust, and `wasm-bindgen-cli` in the version of the `wasm-bindgen` crate in
`rust/Cargo.lock`. From the repository root:

```sh
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.129
npm install                                  # npm workspace
npm run build:wasm -w @label-anything/wasm   # cargo build + wasm-bindgen into wasm/
npm run build                                # TypeScript (all packages)
npx vitest run                               # all packages
npm run test:browser -w @label-anything/wasm # Playwright + Chromium smoke test
```

`npm run build:wasm -- --no-default-features` leaves out the PNG, JPEG and WebP decoders.
The other options are described in `scripts/build-wasm.mjs`. Without `wasm/`, the
WebAssembly tests are skipped with a warning. With `LA_WASM_REQUIRED` set, as in CI, they
fail instead.

MIT License. The WebAssembly module embeds the metrics of a subset of Noto Sans, Copyright
2022 The Noto Project Authors, under the SIL Open Font License 1.1 (`OFL.txt`), and holds
Rust crates whose licenses are in `wasm/THIRD-PARTY-LICENSES.txt`.
