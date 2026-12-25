# Search

After the greedy pass, a deterministic local search moves labels to cheaper places and makes
room for items without one; there is no exact search.

## Context
The greedy pass decides one label at a time and never revisits a decision. Candidates that a
placed label blocks are dropped as they are made (ADR placement/ladder), so an item that
finds no room keeps no trace of the places it would have once that label moved. Random moves
(simulated annealing) could choose only among the candidates left, and rarely hit the two or
three moves that make room.

## Decision
- **Systematic, not random** (spec §10.2): the items are visited in total order. A label
  moves to its cheapest place; an item without one takes the cheapest place whose labels in
  the way, at most two, can move aside in turn, up to three levels deep. It ends when nothing
  changes any more.
- **All places again**: from the third round on, the items visited and those in their way get
  every feasible candidate back, whatever dropped it.
- **Moves before removals**: one less important label is removed only when moving is not
  enough; with a label budget, that may be the least important label anywhere. For an item of
  a higher tier, any number of labels of lower tiers are: no number of them is worth it. A
  label beside its mark takes a leader for no less important item.
- **Twice**: columns and the priority repair follow the search (ADR
  placement/columns, priority/repair). When they change a label, the search runs once more. It
  moves no label out of a built column.
- **More steps where all depends on one item**: with `prefix` omission the item that ends the
  order may take ten times the usual steps, since no later label is placed without its own. In
  800 problems this gave 1.4 % more labels, and never fewer.
- **`solver.effort`** is the one option for quality against time: `low` leaves out the local
  search, `medium` is the default, `high` tries twice as many leader directions. The counts
  of slider positions, rings and directions are constants.

## Consequences
On 510 problems made for this decision — generated ones, and altered variants of real
data; half of them were kept for a final check — the search places 4 % more labels than
the annealing did, at a lower cost where the number is the same. More of the labels have
leaders. Up to 100 items it takes about the same time, at 300 to 1,000 items up to twice
as long. With a warm start, labels move a little further from frame to frame, as more of
them share the room. No optimum is proven.

## Alternatives
- **An option for each count** (slider positions, rings, directions, refining passes): each
  changes labels and time by a percent or two, and none has a value a host could know.
- **Coarser candidates at `low`**: with half as many the greedy pass is no faster, and
  labels 3 % fewer items.
- **Searching once**: it loses a label or two on one picture in eighty (one in twenty at
  `low`), one of eleven on a line chart with room beside the line's end.
- **Simulated annealing**: needs a cooling schedule, a seed and a restore of the best state,
  and finds less.
- **Three labels in the way**: fewer labels within the budget.
- **A MILP solver such as HiGHS**: C++ that does not build for `wasm32-unknown-unknown`,
  adds megabytes to the TypeScript package, and whose runtime, and result under a time
  limit, depend on the machine. A host could still place labels with one and pass them as a `warm_start`.
- **(1,2)-swaps**, one label removed for two placed: with strict priorities none can
  improve.
