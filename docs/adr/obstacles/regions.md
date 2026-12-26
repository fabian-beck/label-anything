# Regions

A problem may name the regions of its picture — the countries of a map, the bars of a
chart — and each label then keeps to its item's region or to open space: three cost terms
and one hard rule.

## Context
On a map a label reads as naming the region it lies in. Without regions the engine cannot
see that: a label in its own country, across a border and inside a neighbour all cost the
same.

## Decision
- **Regions** are named by selector in SVG sources and by `region` in vector layers; the
  rest of the canvas is open space (spec §4.8). An item's home is `item.region`, else the
  region under its reference point, however small: on the grid alone, the name of a state
  smaller than a cell would belong into the country around it.
- **Three costs**: for a box across borders, for its area in other items' regions, and per
  border a leader crosses.
- **One hard rule**: an area's label (internal ones aside) and any
  label on a leader lie at most a quarter in other regions. Labels of points without
  leaders pay only the cost, so a capital's name stays next to its dot. The name of an area
  beside it must also be nearest to its own region (ADR placement/areas).
- **`placement.regions`** is the one option: `strict` (the default) is all of this, `soft`
  the costs alone, `off` none of it.
- **Free-space seeds** are made only on a region map, where they put labels on leaders in
  open space, the sea rather than the next country (ADR project/ablation).

## Consequences
On the Europe example, the labels lying more than a quarter in other countries fall from 31
to 8, for 2 of 89 labels lost. Problems without regions are unchanged.

## Alternatives
- **An option for each cost and for the limit**: each value says how much a border counts in
  units a host has no reason to know, and all three costs at 0 silently turned off the limit.
- **Costs alone**: strict priority places every item with a feasible candidate, however
  expensive, so names that fit nowhere else stay in their neighbours.
