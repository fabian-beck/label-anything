# Layers

The modules of the core form layers: a module uses only modules below it, in both
implementations.

## Context
The model used `labels` and candidate generation, which use the model; candidates,
leaders, cost and obstacles formed a cycle, as did the fan, repair and verify stages of
the solver. The files of a cycle cannot be read, tested or ported one at a time, and in
TypeScript a runtime import cycle works only as long as no module uses another at its top
level.

## Decision
- **Order**, bottom up: `math`, `geom`, `grid` and the other helpers · `fonts` · `model` ·
  `labels` · `candidates` (what a candidate is), `obstacles`, `priority` · `cost` ·
  `leaders` (distant candidates, stubs) · `generate` (adjacent, slider and internal
  candidates) and `boundary` · `solver` · `result`.
- **In the solver**: `state` and `column` (what the column passes share) are at the
  bottom; `fan` and `local` use `verify`, `repair` uses `fan` and `greedy`.
- **What two layers share** lives in the lowest module it fits: directions and touching
  positions in `geom`, the bundled fonts in `fonts`. A cache of the solve is kept by the
  solve, not by the model.
- **One exception**, in TypeScript only and in types only: the solve holds the tracer
  that reads it (ADR project/solve-traces).

## Consequences
A module is understood from the modules below it, and a change reaches upwards only.
`test/layers.test.ts` of `@label-anything/core` fails on a runtime import cycle; the Rust
modules have the same names and the same order.
