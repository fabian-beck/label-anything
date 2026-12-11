# Regions

A problem may name the regions of its picture — the countries of a map, the bars of a
chart — and each label then keeps to its item's region or to open space: three cost terms
and one hard rule.

## Context
On a map a label reads as naming the region it lies in. Without regions the engine cannot
see that: the countries of a background are `ignore`, as they must be for a name to lie
on land, so a label in its own country, across a border and inside a neighbour all cost
the same.

## Decision
- **Sources**: SVG sources name regions by selector (`regions`), vector layers by
  `region`; the rest of the canvas is open space, where any label may lie (spec §4.8).
- **The region map** holds one region number per cell of the obstacle grid. An item's
  home is `item.region`, else the region under its reference point.
- **Three costs**: `weights.straddle` for a box across borders, `weights.foreign` for its
  area in other items' regions, `weights.leader_borders` per border a leader crosses.
- **One hard rule**, `placement.max_foreign` (0.25): an area item's label (internal ones
  aside) and any label on a leader lie at most a quarter in other regions. Labels of
  points without leaders keep only the cost, so a capital's name stays next to its dot.
- **Free-space seeds are made only on a region map** (`placement.free_space_seeds:
  "auto"`): there these extra positions for labels on leaders lie in open space, so a
  name on a leader goes to the sea, not onto the next country. Elsewhere the ablation
  found them neutral, at 7 % of the solve time (ADR project/ablation).

## Consequences
On the Europe example, the labels lying more than a quarter in other countries fall from
31 to 8, all capitals' names next to their dots, and 87 labels are placed instead of 89.
Problems without regions are unchanged.

## Alternatives
- **Costs alone**: strict priority places every item that has a feasible candidate,
  however expensive, so names that fit nowhere else stay in their neighbours.
