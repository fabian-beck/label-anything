# Layers

The modules of the core form layers: a module uses only modules below it, in both
implementations.

## Context
Modules in an import cycle cannot be read, tested or ported one at a time, and in
TypeScript a runtime import cycle works only while no module uses another at its top
level. The core had several such cycles.

## Decision
- **Order**, bottom up: `math`, `geom`, `grid` and the other helpers · `fonts` · `model` ·
  `labels` · `candidates`, `obstacles`, `priority` · `cost` · `leaders` · `generate` and
  `boundary` · `solver` · `result`.
- **In the solver**: `state`, `column` and `unit` are at the bottom; `verify` uses `unit`,
  `fan` uses `verify`, and `repair` and `align` use `fan`.
- **What two layers share** lives in the lowest module it fits; a cache of the solve is
  kept by the solve, not by the model.
- **One exception**, in TypeScript types only: the solve holds the tracer that reads it
  (ADR project/solve-traces).

## Consequences
A module is understood from the modules below it, and a change reaches upwards only.
`test/layers.test.ts` of `@label-anything/core` fails on a runtime import cycle; the Rust
modules have the same names and order.
