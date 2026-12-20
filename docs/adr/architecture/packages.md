# Packages

The engine is a set of small Rust crates mirrored by dependency-free TypeScript packages;
the core does no I/O, and everything heavy is an optional feature.

## Context
One core serves Rust programs, the command line, WebAssembly, Python and a C ABI (and
through it Java), and a TypeScript port mirrors it line by line. Not every host needs image
decoding or full text shaping, and the core must build for `wasm32-unknown-unknown`.

## Decision
- **Rust**: `la-core` (the solver) builds on the project's own `la-text`, `la-svg`,
  `la-raster` and `la-expr`. The facade `label-anything` wires them into the typed API;
  `la-cli`, `la-wasm`, `la-py` and `la-capi` build on it.
- **Optional features**: threads, image decoding, full shaping and WOFF2 fonts.
- **Own readers**: the font reader, the SVG parser (ADR obstacles/svg) and the raster code
  are the project's own, because the TypeScript packages mirror them and must give the
  same results.
- **TypeScript**: `@label-anything/text`, `/svg` and `/raster` have no dependencies, and
  `@label-anything/core` builds on them. `@label-anything/wasm` carries a copy of the
  core's type declarations, so it installs alone.
- **Python**: the plotting helpers (`label-anything-extras`) use only the public API of
  `label-anything`, which does not know them.

## Consequences
Bindings stay thin, heavy decoders are opt-in, and the core is tested in isolation. Owning
the readers means writing them twice; it is also what keeps the two implementations
identical.
