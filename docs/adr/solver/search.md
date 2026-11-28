# Search

After the greedy pass, a simulated-annealing local search improves the layout; there is no
exact search.

## Context
The brief suggests an exact strategy as a mixed-integer program solved with HiGHS. HiGHS
is C++: it needs CMake, does not build for `wasm32-unknown-unknown`, would add a
multi-megabyte WebAssembly dependency to the TypeScript package, and its runtime — with
time limits, its result too — depends on the machine. The local search, for its part, adds
little over a greedy pass with a ladder (+0.7 % priority-weighted placement on the
benchmark).

## Decision
- **Local search** (spec §10.2) relocates and swaps labels, inserts unplaced items by
  ejection chains, and switches variants. Priority never gets worse; costs follow the
  Metropolis rule over the iteration budget. A move's `Δ` counts only the moved labels'
  own costs; the best state is restored at the end only when its total, computed afresh,
  is lower than the walk's.
- **Weighted insertions keep priorities**: with weighted omission, which no priority repair
  follows, an insertion is undone when it leaves an omitted item placeable once less
  important labels were removed, where it was not before. An ejection chain can move a
  more important label aside and free the room such an item needed, but for the label it
  inserts.
- **Strategies**: `solver.strategy` `auto` and `local` both run the greedy pass and the
  local search, whatever the budget; `greedy` runs the greedy pass alone.

## Consequences
No optimum is proven: the result is the local search's. A MILP backend could still come as
a strategy supplied by the host. Where `labels` or `leaders` are soft, the running sum of
`Δ` can drift from the true total, since a label over another label, or a leader through
one or across its leader, changes that label's cost too; the restore rule tolerates the
drift instead of evaluating every neighbour twice more. The guard of weighted insertions removes the 4 priority inversions of the
benchmark's weighted map of 3,221 airports for one label (698 instead of 699);
relocations can still leave an inversion in weighted mode, which that mode allows (spec
§9.2).

## Alternatives
- **HiGHS**: see the context.
- **An exact branch and bound in plain code** (`strategy: "exact"`, and `auto` for at most
  3,000 candidates and a budget of at least 500 ms): over items in priority order on the
  conflict graph, the 24 cheapest feasible candidates per item, started from the local
  search's result. Removed after the ablation study (ADR project/ablation): it placed no
  label more than the local search and took 2.5 times as long.
- **(1,2)-swaps**, the workhorse of independent-set local search: with strict priorities
  no swap can improve, since removing a label for two of lower keys makes it worse and one
  of higher key is already an eviction. Where weights add up or keys tie, a prototype
  gained 1–5 labels per problem.
- **An exact `Δ`**, including the other labels' dynamic costs: two more cost evaluations
  per neighbour of every move that involves a leader.
- **Draws without idle iterations** (44 % of the draws make no move): better results at
  the same number of moves, but the same budget then takes 1.8 times as long.
