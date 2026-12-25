# Margin

A label touches its own mark, keeps a margin of 0.2 em from other items' marks and twice
that from other labels, and is clearly nearer to its own mark than to any other. One
option, the margin, sets all of it.

## Context
A label is read as belonging to what it is closest to. When only overlaps are forbidden,
labels touch each other and other items' marks, and some stand nearer to another mark than
to their own. Soft costs do not fix this: where space is short, a cost trades against other
costs.

## Decision
Hard rules (spec §4.4):
- **Margin**: `defaults.margin` from other items' marks, never more than the other mark
  keeps from the own mark, so that touching items can still be labeled.
- **Spacing**: twice the margin between labels, also in boundary and fan columns.
- **Own mark nearest** (`placement.own_nearest`): a label beside its mark is nearer to it
  than to any other item's mark by the margin, and by more from a mark beside one of its
  sides, where that mark's own label would go (2.5 times the margin). Internal labels and
  labels on distant leaders are exempt.
- **Leaders** keep 0.4 em from other marks and leaders whatever the margin
  (ADR placement/leaders).
- Warm-start candidates need half of each (ADR motion/warm-starts).

## Consequences
On six test scenes, at most 0.3 % of the labels are nearer to another mark than to their
own (2–12 % before), for about 3 % fewer labels where space is short.

## Alternatives
- **An option for each distance** (`defaults.spacing`, `defaults.side_margin`,
  `leaders.clearance`, `placement.boundary.gap`): nobody could tell which to change, while
  all of them scaled together are an even dial from dense to airy. On 67 pictures a margin
  of 0 places 4 % more labels than 0.2 em, one of 0.4 em 4 % fewer.
- **Leaders that keep twice the margin**: on the same pictures, 9 of 100 leaders crowd
  others or a mark with a margin of 0.1 em, for 1 % more labels, and a margin of 0.5 em
  costs 4 % of the labels.
- **Ties allowed**: a label as near to another point as to its own reads as either's.
