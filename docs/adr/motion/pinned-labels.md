# Pinned labels

With `warm_start.pin` every label keeps its box exactly, whatever its priority, and the
solve only adds labels around them: while a view is only panned, no label moves.

## Context
A pan changes nothing about a map but the part in view, so every label could stay where
it is. Warm starts prefer that and do not promise it (ADR motion/warm-starts): a more
important item that comes into view takes its place first, and the local search moves
labels.

## Decision
- **`warm_start.pin`**: before anything else is placed, every item takes its warm-start
  box where the hard rules still allow it, whatever its priority (spec §10.1). A label is
  its box with its rotation and its leader.
- **The greedy pass is the whole solve**: no local search, no fans, no boundary columns,
  no repairs. All of them move labels.
- **Priority gives way.** An item more important than a pinned label in its way waits
  until a solve without the pin; `stats.priority_inversions` counts such items.
- **The region map does not unpin a label** (ADR obstacles/regions): its cells lie
  elsewhere once the view has moved, so a box at the limit of `placement.max_foreign`
  would lose its place to a pan of one pixel.
- **Hosts pin after a pan, not after a zoom.** The Leaflet, MapLibre and sigma.js helpers
  do so by default (`pin: false`: warm starts alone).

## Consequences
On a pan over 600 points in a window (ADR motion/windows), warm starts alone changed the
place of 1,265 of about 8,700 labels in view between two steps; pinned, no label moves
and none is lost. The layout now depends on the way the view came: a more important
newcomer can be without a label next to a pinned one until the next zoom, which may then
move labels.

## Alternatives
- **A high `weights.stability`**: a more important newcomer still takes its place first.
- **Pinned labels that a more important item may remove**: the removed label comes back
  elsewhere at the next solve, a move in two steps.
