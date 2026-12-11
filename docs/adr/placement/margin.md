# Margin

A label touches its own mark, keeps a margin of 0.2 em from other items' marks and twice
that from other labels, and is clearly nearer to its own mark than to any other.

## Context
A label is read as belonging to what it is closest to. When only overlaps are forbidden,
labels touch each other and other items' marks, and some stand nearer to another mark
than to their own. Soft costs do not fix this: where space is short, a cost trades
against other costs.

## Decision
- **Margin**: `defaults.margin` (0.2 em) is the hard distance of a label from other items'
  marks, never more than the other mark keeps from the own mark, so that touching items
  can still be labeled. The gap to the own mark is `placement.offset` (1 px).
- **Spacing**: `defaults.spacing` (twice the margin unless set: 0.4 em) is the hard
  distance between labels.
- **Own mark nearest** (`placement.own_nearest`, default on): a label beside its mark is
  nearer to it than to any other item's mark, by the margin (at most the distance between
  the two marks). Internal labels and labels on distant leaders are exempt.
- **Side margin** (`defaults.side_margin`, 0.5 em): a point beside the middle of a
  label's side stands where its own label would go. From a point more squarely beside the
  label than the label's own mark, the label is farther than from its own mark by up to
  the side margin.
- Warm-start candidates need half of each (ADR motion/warm-starts). Exact tests: spec
  §4.4.

## Consequences
On six test scenes, at most 0.3 % of the labels are nearer to another mark than to their
own (2–12 % before). The rules cost labels where space is short: 1,380 instead of 1,427
over 49 sample problems. `defaults.margin: 0` and `placement.own_nearest: false` turn the
rules off.

## Alternatives
- **Ties allowed**: a label as near to another point as to its own reads as either's.
