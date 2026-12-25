# Priority repair

After the search, every item without a label takes a place that only less important labels
hold, so that no priority inversion is left.

## Context
With strict omission no item may be without a label that could have one if only more
important labels existed (spec §9.2). The greedy pass ensures it, but a move of the local
search can free a place that a less important label then takes, or that nothing takes. An
item does not know all its places: the greedy pass drops those that cost far more than the
best and those that an important label blocks at the time.

## Decision
With `strict` omission, the repair visits the omitted items in priority order after the
search (spec §10.3). An item takes a place that is free or that only less important labels
hold; those are removed and visited in their turn. A `keep_with` set takes places for all
its members or none, and when one of its labels has to leave, the others leave with it.
Making room by moving more important labels is the search's task (ADR solver/search).

The last repair, after the align pass, also gives an item that finds no place every feasible
candidate and tries once more; so does every repair with the sets, which the search passes
over. An item that cannot lack a free place is passed over: nothing of it was dropped for
its cost, and no label within its reach has moved.

## Consequences
Strict results have no inversion by construction, unless a pinned label stands
in the way (ADR motion/pinned-labels), and an omitted label fits nowhere, neither in the
picture nor in a pinned solve of the same view. Giving items more candidates costs up
to 2 % of the solve where labels are crowded. With `solver.effort` `low` no label moves aside, and a
few labels fewer find room than with the search.
