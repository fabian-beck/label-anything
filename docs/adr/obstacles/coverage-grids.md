# Coverage grids

Soft costs read obstacle coverage from one grid per class with a summed-area table
([Crow 1984](https://doi.org/10.1145/800031.808600)):
constant time per rectangle, exact for the rasterized coverage, and continuous as a label
moves.

## Context
The cost of every candidate needs the area of each obstacle class under its box. Computed
from the geometry, that would cost more the more geometry a class has, for each of the many
candidates of a solve.

## Decision
- **One grid per class** (spec §4.1): each cell stores how much of it the class covers,
  0–255, and at least 1 where geometry touches it.
- **A summed-area table** per grid gives the covered area of any rectangle in constant
  time, weighting partly covered cells by their overlap.
- **Cell size**: a quarter of the smallest font size, 1 to 4 px, unless `solver.grid_cell`
  sets it. Larger where the canvas is so large, or the classes so many, that the grids would
  not fit into a few hundred megabytes.

## Consequences
Costs change continuously as a label moves, which the local search needs, and cost the same
whatever the geometry. Coverage is resolved to 1/255 of a cell, for 4 bytes per cell and
class. Hard constraints do not rely on the grids (ADR obstacles/hard-constraints).
