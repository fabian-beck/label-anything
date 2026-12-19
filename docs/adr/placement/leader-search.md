# Leader search

An item that finds no free place for a label on a leader searches further: on rings beyond
`placement.max_distance` (the ladder's `distant:f` step, `distant:2` in the default
ladders), and, optionally, in the directions between those it tried
(`placement.distant_refine`, off by default). Only the items that need it pay for it.

## Context
Distant labels are tried in 16 directions on 4 rings within `max_distance` (ADR
placement/leaders). Some pictures have room just beyond 4 em, around a dense core of a
scatter plot or a map; in a crowd, a leader may pass between two of the directions. Searching
farther or finer for every item finds these places and costs solve time on every chart,
and longer leaders for labels that would have found a place near their mark.

## Decision
- **Fallback only**: both searches run for an item that the ladder's `distant` step leaves
  without a free candidate, and only for its full label (no alternative, wrapped or
  shrunk text) and without free-space seeds (spec §6.4).
- **`distant:f`**, a ladder step: half as many rings as `distant_rings` (2), evenly spaced
  beyond `max_distance` up to f times it, in the directions of the first search and of the
  refined passes. `medium` and `high` have `distant:2` after `distant` and keep
  `max_distance` at 4 em, so `high` no longer searches up to 8 em for every item.
- **`placement.distant_refine`**: n passes, each halving the directions between those
  tried (`straight` and `curved` leaders). 0 by default at every level.
- **Fan columns** treat an item labeled by these searches as unlabeled (spec §6.8): a
  column for its crowd replaces the long leader where it places more labels.

## Consequences
On 66 problems (55 static benchmark problems and the 11 of the comparison), `distant:2`
places 1.5 % more readable labels, with 8 % more leaders and 1.3 % more clutter, for 9 %
more solve time in all (3.5 % per problem, geometric mean). With `high`, 4 em plus
`distant:2` places 0.8 % more readable labels than 8 em for every item, with less clutter,
in the same time. Plots of 10,000 points and more, which reach the time guard (ADR
solver/time-budget), lose up to 6.4 % of their labels at `medium` and gain up to 5 % at
`high`.

One pass of refined directions adds 1.5 % more readable labels to `distant:2` for 15 % more
solve time; dense charts gain most from it, sparse charts with room around them most
from `distant:2`.

## Alternatives
- **A larger radius by local density**: density does not tell which items fail; 8 em for
  points with 10 neighbours within 4 em places 1.1 % more readable labels; 8 em for every
  item 0.6 % more, with twice the added clutter of `distant:2`.
- **More rings beyond `max_distance`**: 4 rings place 0.1 % more labels than 2, one ring
  0.1 % fewer for a third less extra time.
- **32 directions on the outer rings**: 2.7 % more readable labels for 17 % more time.
- **Refined directions by default**: 1.8 % more readable labels alone, for 13 % more time;
  two passes 2.6 % for 36 % more.
- **Stopping a ray at the first ring cut off by a placed label**: a third fewer conflict
  tests, no time saved.
- **Directions through the widest gaps between neighbouring marks**: no label that the
  refined directions did not find.
