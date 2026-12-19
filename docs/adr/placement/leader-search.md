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
Per aggressiveness level, against the level's ladder and reach without these searches, on
the 53 static benchmark and comparison problems that never reach the time guard (ADR
solver/time-budget); in parentheses on all 66, with the 13 crowded ones (3,221 airports,
the software metrics, 2,000 points) whose solve the guard cuts at `medium` or `high`:

| Level | Search | Readable labels | Clutter | Solve time |
|---|---|---:|---:|---:|
| `low` | either | ±0 | ±0 | ±0 |
| `medium` | `distant:2` (default) | +1.1 % (+1.5 %) | +1.9 % (+1.3 %) | +3 % (+10 %) |
| `medium` | refined directions, 1 pass | +0.5 % (+1.8 %) | +0.5 % (+1.2 %) | +2 % (+11 %) |
| `medium` | both | +1.7 % (+3.9 %) | +2.3 % (+3.9 %) | +8 % (+28 %) |
| `high` | 4 em and `distant:2` instead of 8 em (default) | ±0 (+0.6 %) | −1.9 % (−1.5 %) | +1 % (−2 %) |
| `high` | refined directions, 1 pass | +0.2 % (+0.8 %) | +0.1 % (+0.8 %) | +3 % (+7 %) |
| `high` | both | +0.3 % (+1.6 %) | −1.9 % (+0.2 %) | +2 % (+6 %) |

`low` has no `distant` step, so neither search runs. The step from `medium` to `high` is
+4.0 % labels for +6.0 % clutter (+7.2 % and +10.0 % on all 66).

At `medium`, `distant:2` buys labels at about the clutter of that step (leaders of 3.8
instead of 3.5 em on average); the refined directions at half of it, but they find few of
the places beyond 4 em that this search is for (Gapminder 2005: 7 labels more against at
most 1). At `high`, which searched 8 em for every item, `distant:2` keeps the labels with
shorter leaders (3.6 instead of 3.9 em); refined directions add little there. Where the
guard cuts the solve, a search costs time that items later in the order miss: at `medium`
the stress plots of 10,000 and 20,000 points lose 1 to 6 % of their labels with
`distant:2` and up to 8 % with both searches; at `high`, where `distant:2` saves time,
they gain 1 to 5 %.

## Alternatives
- **A larger radius by local density**: density does not tell which items fail; 8 em for
  points with 10 neighbours within 4 em places 1.1 % more readable labels; 8 em for every
  item 0.6 % more, with twice the added clutter of `distant:2`.
- **More rings beyond `max_distance`**: 4 rings place 0.1 % more labels than 2, one ring
  0.1 % fewer for a third less extra time.
- **32 directions on the outer rings**: 2.7 % more readable labels for 17 % more time.
- **Refined directions instead of `distant:2` at `medium`**, keeping its leaders within
  4 em: half the clutter per label gained, few labels where there is room beyond 4 em.
- **Refined directions by default**: two passes at `medium` place 0.8 % (2.5 %) more
  readable labels for 8 % (30 %) more time.
- **Stopping a ray at the first ring cut off by a placed label**: a third fewer conflict
  tests, no time saved.
- **Directions through the widest gaps between neighbouring marks**: no label that the
  refined directions did not find.
