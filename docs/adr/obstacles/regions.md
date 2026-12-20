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
  region under its reference point.
- **Three costs**: for a box across borders (`weights.straddle`), for its area in other
  items' regions (`weights.foreign`), and per border a leader crosses
  (`weights.leader_borders`).
- **One hard rule**, `placement.max_foreign`: an area's label (internal ones aside) and any
  label on a leader lie at most a quarter in other regions. Labels of points without
  leaders pay only the cost, so a capital's name stays next to its dot.
- **Free-space seeds** are made only on a region map, where they put labels on leaders in
  open space, the sea rather than the next country (ADR project/ablation).

## Consequences
On the Europe example, the labels lying more than a quarter in other countries fall from 31
to 8, for 2 of 89 labels lost. Problems without regions are unchanged.

## Alternatives
- **Costs alone**: strict priority places every item with a feasible candidate, however
  expensive, so names that fit nowhere else stay in their neighbours.
