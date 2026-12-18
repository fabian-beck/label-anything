# Leader search

An item that finds no free place for a label on a leader can search the directions between
those it tried, in passes of ever finer directions. The search is off by default
(`placement.distant_refine`).

## Context
Distant labels are tried in 16 directions on 4 rings (ADR placement/leaders). In a crowd
all 64 places can be taken or cut off by marks that leaders may not cross, although a
leader would pass between two of the directions. Trying more directions for every item
finds some of these places and costs solve time for all.

## Decision
- **On failure only**: when the ladder's `distant` step leaves an item without a free
  candidate, the item gets candidates in the directions halfway between those tried, on
  the same rings (spec §6.4). A second pass halves the directions again.
- **`placement.distant_refine`** is the number of passes, 0 by default at every
  aggressiveness level.
- **`straight` and `curved` leaders only**: the other styles have their directions given.

## Consequences
On the regression suite, one pass places 141 more labels of 12,694 (1.1 %) for 5 % more
solve time, two passes 204 more (1.6 %) for 8 % more; where over a thousand items fail,
the solve takes up to a fifth longer with one pass and half as long again with two. Fewer
than 2 in 100 searches find a place.

With aggressiveness `high`, which already looks twice as far, one pass places 0.2 % more
labels for 10 % more time, and plots of 10,000 points and more lose labels to the time
guard (ADR solver/time-budget). So the level does not turn the search on.

## Alternatives
- **Finer directions for every item**: 32 directions place 1 to 4 more labels in a crowded
  chart for 5 to 20 % more solve time on every chart, 72 directions for up to 60 % more.
- **Directions through the widest gaps between neighbouring marks**: no label that the
  directions in between did not find.
- **Only items whose first search left some candidates**: a third of the gain for 2 to
  6 % more time; half of the labels gained belong to items whose first search left none.
- **Many directions and rings as a last pass** (64 directions, 8 rings): fewer labels
  placed than with two passes, for 28 % more time.
