# Pinned labels

With `warm_start.pin` every label keeps its box exactly, whatever its priority, and the
solve only adds labels around them: while a view is only panned, no label moves. After a
zoom, with `pin: "yield"`, the labels that sit at their items stay there, and give way
only to more important ones.

## Context
A pan changes nothing about a map but the part in view, so every label could stay where
it is. Warm starts prefer that and do not promise it (ADR motion/warm-starts): a more
important item that comes into view takes its place first, and the local search moves
labels.

## Decision
- **`warm_start.pin`**: before anything else is placed, every item takes its warm-start
  box where the hard rules still allow it, whatever its priority (spec §10.1). A label is
  its box with its rotation and its leader.
- **The greedy pass is nearly the whole solve**: no local search, no fans, no boundary
  columns. Only the first rule of the priority repair follows, and it removes no pinned
  label: a label a newcomer evicted comes back beside it.
- **Priority gives way.** An item more important than a pinned label in its way waits
  until a solve without `pin: true`; `stats.priority_inversions` counts such items.
- **The region map does not unpin a label** (ADR obstacles/regions): its cells lie
  elsewhere once the view has moved, so a box at the limit of `placement.max_foreign`
  would lose its place to a pan of one pixel.
- **`pin: "yield"` after a zoom or a turn.** The labels move with their items, so most
  can stay, but the room around them has changed. The items that had a label take their
  boxes first, band by band, so a label whose box no longer holds is placed anew before
  a less important one is confirmed; newcomers take what is left. A pinned label may be
  evicted like any label of lower priority, and the `regions` class applies. A line's
  label is re-seated at the same place along the line: at the new scale the line runs and
  bends otherwise under it, and its gap from the line is in px.
- **`pin: false` on a warm-start placement**: that label is warm-started, not pinned.
  Hosts set it after a zoom for labels on leaders, put aside for lack of room.
- **Hosts pin after a pan and after a zoom.** The Leaflet, MapLibre and sigma.js helpers
  do so by default (`pin: false`: warm starts alone). A name inside its area goes with
  its own middle, a place of the map, not with the pole: otherwise a zoom shifts it by
  its distance from the pole times the change of scale (`LabelMotion.target` takes the
  host's points).

## Consequences
On a pan over 600 points in a window (ADR motion/windows), warm starts alone changed the
place of 1,265 of about 8,700 labels in view between two steps; pinned, no label moves
and none is lost. On the map of Europe, 28 of the 53 names shown before and after the
first zoom step moved when placed anew; with `pin: "yield"`, 1 or 2 of the 39 that sit
at their item move (a new city's dot where a capital's name was). Its rivers' names
jumped along the river by up to 222 px before they were re-seated; now 2 of 16 move more
than 8 px. The layout now depends
on the way the view came, and with `pin: true` a more important newcomer can be without
a label next to a pinned one until the next zoom.

## Alternatives
- **A high `weights.stability`**: a more important newcomer still takes its place first.
- **`pin: true` after a zoom as well**: a less important label keeps a place that a more
  important one, whose own box no longer holds, needs.
- **Giving way to newcomers too** (one round of bands): zooming out, the items that come
  into view push the labels shown aside.
- **Pinned labels that a more important newcomer may remove, after a pan**: the removed
  label comes back elsewhere at the next solve, a move in two steps.
