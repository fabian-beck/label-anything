# Coverage grids

Soft costs read obstacle coverage from one grid per class with a summed-area table
([Crow 1984](https://doi.org/10.1145/800031.808600)):
constant time per rectangle, exact for the rasterized coverage, and continuous as a label
moves.

## Context
The cost of every candidate needs the area of each obstacle class under its box. Computed
from the geometry, that would cost more the more geometry a class has, for every one of
the many candidates of a solve.

## Decision
- **One grid per class** (spec §4.1): each cell stores how much of it the class covers,
  0–255. A cell touched by geometry stores at least 1, so "any coverage" is conservative.
- **A summed-area table** per grid gives the covered area of a rectangle from 16 lookups.
  A box that is not aligned to the grid is split into interior, edges and corners
  weighted by their fractional overlap, so the area is exact for the rasterized coverage.
- **Memory**: a class costs 4 bytes per cell, and a grid has at most 16 million cells.
- **Cell size** (`solver.grid_cell`): a quarter of the smallest font size, between 1 and
  4 px, unless set.

## Consequences
Costs change continuously as a label moves, which the local search needs, and cost the
same whatever the geometry. Coverage is resolved to 1/255 of a cell. Hard constraints do
not rely on the grids (ADR obstacles/hard-constraints).
