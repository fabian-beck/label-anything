# Priority repair

When strict omission leaves an item without a label, the repair tries the positions that
pruning dropped, and may move one more important label aside to make room, removing at
most one less important label.

## Context
With strict omission no item may be without a label that could have one if only more
important labels existed. After the search this can still happen: pruning (spec §6.7) can
drop an item's only free place, or a more important label stands where another of its
places would leave room for both. On airport maps, large hubs lost their labels this way.

## Decision
With `priority.omission: "strict"`, the repair visits the omitted items in priority order
after the search (spec §10.3). An item:
- takes a position that only less important labels hold; those are removed and visited in
  their turn;
- else tries its positions that pruning dropped;
- else may move one label that is at least as important to another of its positions,
  removing at most one less important label, so that a move never lowers the number of
  labels.

## Consequences
Trying the pruned positions removed every priority inversion the benchmark found, and the
moves aside placed 0.5 % more labels. A hub stays unlabeled where making room would remove
two labels: there the label count wins over the strict order.

## Alternatives
- **Removing any number of less important labels**: two more hubs labeled on the
  1,000-airport map, for 45 labels lost.
