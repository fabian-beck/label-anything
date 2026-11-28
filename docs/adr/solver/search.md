# Search

After the greedy pass, a simulated-annealing local search improves the layout; there is no
exact search.

## Context
The greedy pass decides one label at a time; a search over whole layouts can improve on
it. The brief suggests an exact one, a mixed-integer program solved with HiGHS. HiGHS is
C++: it does not build for `wasm32-unknown-unknown`, would add megabytes to the
TypeScript package, and its runtime depends on the machine, as does its result under a
time limit.

## Decision
- **Local search** (spec §10.2) relocates and swaps labels, inserts unplaced items by
  ejection chains and switches variants. Hard constraints always hold and the priority
  outcome never gets worse; cost changes are accepted by the Metropolis rule over a fixed
  iteration budget (ADR solver/time-budget).
- **`solver.strategy`**: `auto` (the default) and `local` run the greedy pass and the
  local search; `greedy` runs the greedy pass alone.
- **No exact search.** A branch and bound in plain code (`strategy: "exact"`) was removed
  after the ablation study (ADR project/ablation): it placed no label more than the local
  search and took 2.5 times as long.
- **Weighted insertions keep priorities**: with `weighted` omission, which no priority
  repair follows, an insertion that creates a priority inversion is undone.

## Consequences
No optimum is proven, and the search adds little over the greedy pass with its ladder:
+0.7 % priority-weighted placement on the benchmark. A move's cost change counts only the
moved labels' own costs, so where `labels` or `leaders` are soft the running total can
drift from the true one.

## Alternatives
- **HiGHS**: see the context. A MILP backend could still come as a strategy supplied by
  the host.
- **(1,2)-swaps**, one label removed for two placed: with strict priorities no such swap
  can improve; where weights add up or keys tie, a prototype gained 1–5 labels per
  problem.
- **An exact cost change**, with the other labels' costs: two more cost evaluations per
  neighbour of every move that involves a leader.
