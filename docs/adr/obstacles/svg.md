# SVG backgrounds

SVG backgrounds are read by the project's own parser, mirrored line by line in Rust and
TypeScript, rather than by usvg or roxmltree.

## Context
An SVG background becomes classified obstacle geometry (spec §4.5). The Rust crate and the
dependency-free TypeScript package must behave identically, never panic on hostile input
and build for `wasm32-unknown-unknown`. The established libraries did not fit:

- usvg drops `<text>` without a font database and does not map geometry back to its
  source elements, which classifying by selector needs;
- roxmltree recurses once per nesting level, so deep nesting overflows the stack, which
  is an abort, not an error.

## Decision
- **One parser, written twice**: both packages have the same modules, the same order of
  floating-point operations and no runtime dependencies.
- **The XML parser is iterative** and follows roxmltree's acceptance rules; a
  differential test checks it against roxmltree on random documents.
- **Limits are errors, never panics**: nesting depth, element count and point count are
  bounded (spec §4.5).
- **Curves are flattened in canvas space**, within `tolerance` of the true curve.
- **Text boxes** span the measuring font's ascender and descender, as a browser's
  `getBBox` does.
- **Selectors for chart exports**: besides a CSS subset, the pseudo-classes `:small`,
  `:background`, `:filled` and `:unfilled` let the presets classify typical exports of
  matplotlib, Vega, Plotly and svglite without configuration.

## Consequences
About 3,000 lines per language must change together; the mirrored file layout, the
conformance cases and a parity script (`ts/packages/svg/scripts/parity.mjs`) keep them
aligned. Not modelled: clipping, masks, filters, markers, dashes and external resources.
