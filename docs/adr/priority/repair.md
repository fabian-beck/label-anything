# Priority repair

After the search, every item without a label takes a place that only less important labels
hold, so that no priority inversion is left.

## Context
With strict omission no item may be without a label that could have one if only more
important labels existed (spec §9.2). The greedy pass ensures it, but a move of the local
search can free a place that a less important label then takes.

## Decision
With `strict` omission, the repair visits the omitted items in priority order after the search
(spec §10.3). An item takes a place that is free or that only less important labels hold; those
are removed and visited in their turn. A `keep_with` set loses its labels as a whole and is
visited as a whole: half a set says something else than the set. Making room by moving more
important labels is the search's task (ADR solver/search). A pinned solve has no search: there
an item that finds no place first gets the free places that the pruning dropped. Those that a
more important label blocks, nearly all in a crowded view, are left out: they could only explain
why it has no label (ADR priority/explanations).

## Consequences
Strict results have no inversion by construction, unless a pinned label stands
in the way (ADR motion/pinned-labels). With `solver.effort` `low` no label moves aside, and a
few labels fewer find room than with the search.
