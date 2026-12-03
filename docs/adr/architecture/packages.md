# Packages

The engine is a set of small Rust crates mirrored by dependency-free TypeScript packages;
the core does no I/O, and everything heavy is an optional feature.

## Context
One core serves Rust programs, the command line, WebAssembly, Python, a C ABI and, through
it, Java, and a TypeScript port mirrors it line by line. Not every host needs image
decoding or full text shaping, and the core has to build for `wasm32-unknown-unknown` and
be testable without I/O.

## Decision
- **Rust**: `la-core` holds the solver and builds on the project's own `la-text` (fonts,
  shaping, line breaking), `la-svg` (ADR obstacles/svg), `la-raster` (pixel modes,
  coverage grids) and `la-expr` (the expression language). The facade `label-anything`
  wires them into `place` and the typed API; `la-cli`, `la-wasm`, `la-py` and `la-capi`
  build on it.
- **Optional features**: threads (`parallel`), image decoding (`decode`), full shaping
  (`shaping`) and WOFF2 fonts (`woff2`).
- **Own readers**: the font reader, the SVG parser and the raster code are the project's
  own, because the TypeScript packages mirror them table by table and must accept the
  same input and give the same results.
- **TypeScript**: `@label-anything/text`, `/svg` and `/raster` have no dependencies;
  `@label-anything/core` builds on them.
- **Python**: `label-anything-extras` (the plotting helpers) depends on `label-anything`
  and uses only its public API; `label-anything` does not know the helpers.
- **`@label-anything/wasm` installs alone**: it carries a copy of the core's type
  declarations instead of depending on the TypeScript engine.

## Consequences
Bindings stay thin, heavy decoders are opt-in, and the core is tested in isolation. The
price of owning the font reader, the SVG parser and the raster code is writing them twice;
it is also what keeps the two implementations identical.
