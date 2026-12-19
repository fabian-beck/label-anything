# Priority repair

When strict omission leaves an item without a label, the repair tries the positions that
pruning dropped, and may move one more important label aside to make room, removing at
most one less important label.

## Context
With strict omission no item may be without a label that could have one if only more
important labels existed. After the search this can still happen. Pruning (spec §6.7)
drops an item's expensive positions, and one of them can be its only free place. Or a
more important label stands where another of its places would leave room for both. On
the benchmark's airport maps, large hubs lost their labels this way.

## Decision
With `priority.omission: "strict"`, the repair visits the omitted items in priority order
after the search (spec §10.3):

- An item takes a position that only less important labels hold; those labels are
  removed and visited in their turn.
- An item without one tries its **positions that pruning dropped**, generated again for
  that item.
- An item still without one may **move one label aside**: one label that is at least as
  important moves to another of its positions, and at most one less important label is
  removed. A move therefore never lowers the number of labels.
- Fan and boundary labels do not move.

## Consequences
Trying the pruned positions removed every inversion the benchmark's removal test found on
its 59 static problems. The moves aside placed 71 more labels on the full benchmark
(+0.5 %), and no problem lost labels. A hub stays unlabeled where making room would
remove two labels, as Amsterdam on the 1,000-airport map: there the rule keeps the label
count over the strict order.

## Alternatives
- **Removing any number of less important labels**: Amsterdam and Munich labeled, 45
  labels lost in all.
- **Keeping the cheapest candidate of every side through pruning**: fewer labels (519
  instead of 526 on the 1,000-airport map).
