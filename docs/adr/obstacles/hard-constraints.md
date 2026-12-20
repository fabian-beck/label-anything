# Hard constraints

Hard constraints are tested on exact geometry, never on a grid alone, and a final pass
verifies the whole placement.

## Context
A hard constraint must never be violated, and the benchmark's evaluator re-checks every
result with exact geometry. A grid, however fine, misses thin geometry.

## Decision
- **Vector geometry is tested exactly** (spec §4.3): marks, vector and SVG obstacles of
  hard classes, placed labels and leaders. Touching is not an overlap.
- **Raster classes use their grid conservatively**: any coverage in a cell the label
  overlaps counts.
- **Soft costs still come from the coverage grids** (ADR obstacles/coverage-grids).
- **A verification pass** re-tests the whole placement exactly after solving and reports
  `stats.hard_violations`, which must be 0.

## Consequences
Hard rules are exact for vector classes, and conservative to a grid cell for raster
classes. A violation found by the verification is a bug; the offending lower-priority label
is removed and reported as omitted.
