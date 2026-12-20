# Search

After the greedy pass, a simulated-annealing local search improves the layout; there is no
exact search.

## Context
The greedy pass decides one label at a time; a search over whole layouts can improve on
it. An exact search, such as a mixed-integer program, would prove an optimum.

## Decision
- **Local search** (spec §10.2) moves, swaps and inserts labels, accepting cost changes by
  the Metropolis rule over a fixed iteration budget (ADR solver/time-budget). Hard
  constraints always hold, and the priority outcome never gets worse.
- **`solver.strategy`**: `auto` (the default) and `local` run the greedy pass and the local
  search; `greedy` the greedy pass alone.

## Consequences
No optimum is proven, and the search adds little over the greedy pass with its ladder
(+0.7 % priority-weighted placement on the benchmark). A move's cost change counts only the
moved labels' own costs, so where `labels` or `leaders` are soft the running total can
drift from the true one.

## Alternatives
- **A MILP solver such as HiGHS**: C++ that does not build for `wasm32-unknown-unknown`,
  adds megabytes to the TypeScript package, and whose runtime, and result under a time
  limit, depend on the machine. A host could still supply one as a strategy.
- **A branch and bound in plain code**: no label more than the local search, in 2.5 times
  the time (ADR project/ablation).
- **(1,2)-swaps**, one label removed for two placed: with strict priorities none can
  improve.
- **An exact cost change**, with the other labels' costs: two more cost evaluations per
  neighbour of every move that involves a leader.
