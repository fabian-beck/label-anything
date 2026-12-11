# Hard constraints

Hard constraints are tested on exact geometry, never on a grid alone, and a final pass
verifies the whole placement.

## Context
A hard constraint must never be violated, and the benchmark's evaluator re-checks every
result with exact geometry. A grid, however fine, misses thin geometry.

## Decision
- **Vector geometry is tested exactly** (spec §4.3): item marks, vector and SVG
  primitives of hard classes, placed labels and leaders, with exact geometric predicates
  on spatial indexes. Touching is not an overlap.
- **Raster classes use their grid conservatively**: a label touches the class if it
  overlaps a cell with any coverage.
- **Soft costs always come from the coverage grids** (ADR obstacles/coverage-grids), so
  vector classes are rasterized for them too.
- **A verification pass** re-tests the whole placement exactly after solving and reports
  `stats.hard_violations`, which must be 0, and `stats.leader_crossings`.

## Consequences
Hard rules are pixel-exact for vector classes, and exact up to a grid cell, never
optimistic, for raster classes. A violation found by the verification is a bug; the
offending lower-priority label is removed and reported as omitted.
