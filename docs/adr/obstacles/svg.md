# SVG backgrounds

SVG backgrounds are read by the project's own parser, mirrored line by line in Rust and
TypeScript, rather than by usvg or roxmltree.

## Context
An SVG background becomes classified obstacle geometry (spec §4.5). The Rust crate and the
dependency-free TypeScript package must behave identically, never panic on hostile input
and build for `wasm32-unknown-unknown`.

## Decision
- **One parser, written twice**: the same modules, the same order of floating-point
  operations and no runtime dependencies in either language, except the project's own math
  (ADR solver/determinism).
- **An iterative XML parser** that follows roxmltree's acceptance rules, checked against
  roxmltree by a differential test on random documents.
- **Limits are errors, never panics** (spec §4.5).
- **Selectors for chart exports**: besides a CSS subset, pseudo-classes such as `:small`
  and `:background` let the presets classify typical exports of matplotlib, Vega, Plotly
  and svglite without configuration.

## Consequences
About 3,000 lines per language must change together; the mirrored file layout, the
conformance cases and a parity script (`ts/packages/svg/scripts/parity.mjs`) keep them
aligned. Clipping, masks, filters, markers, dashes and external resources are not
modelled.

## Alternatives
- **usvg**: drops `<text>` without a font database and does not map geometry back to its
  source elements, which classifying by selector needs.
- **roxmltree**: recurses once per nesting level, so deep nesting overflows the stack, an
  abort rather than an error.
