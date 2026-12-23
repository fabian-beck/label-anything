# Time budget

A solve is bounded by a budget of steps, not the clock, so its result never depends on
machine speed; wall-clock guards and cancellation only cut a solve short, and still return
a valid result.

## Context
Solves must be deterministic (ADR solver/determinism) and bounded by
`solver.time_budget_ms`. A search driven by the clock would make results depend on the
machine and its load. Yet a slow machine, a slow host callback or a huge problem must not
hang a solve.

## Decision
- **Steps, not time**: `time_budget_ms` becomes a number of local-search steps, places
  looked at, at a fixed rate per language (spec §10.2). Each item has a share of its own, so
  no hopeless one uses up the rest.
- **Wall-clock guards** are the only place where timing enters (spec §10.1): past a
  multiple of the budget, the greedy pass gives the items still undecided their best free
  position without the ladder, and the local search stops. `stats.time_guard_hit` says so.
  For the guards a budget counts as at least 100 ms: a short budget, as for a view that
  moves, asks for less search, and must not make the result depend on the machine.
- **Cancellation** stops the greedy pass and the local search; the solve still repairs and
  verifies, so its result is valid.

## Consequences
Without a clock (`--no-clock`, the parity fixtures) results are fully deterministic, and
with one they are as long as no guard fires. Where the greedy guard fires, the most
important items still get the full ladder and the rest fill the remaining room: a stress
problem of 20,000 anchors places 914 labels instead of 279.
