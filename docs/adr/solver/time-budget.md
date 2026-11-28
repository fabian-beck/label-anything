# Time budget

A solve is bounded by an iteration budget rather than the clock, so its result never
depends on machine speed; wall-clock guards and cancellation only cut runaway or unwanted
solves short, and still return a valid result.

## Context
Solves must be deterministic (ADR solver/determinism) and bounded by
`solver.time_budget_ms`. A search driven by the clock would make results depend on the
machine and its load. Yet a slow machine, a slow host callback or a huge problem must not
hang a solve.

## Decision
- **Iterations, not time**: `time_budget_ms` becomes a number of local-search moves,
  `min(max_iterations, time_budget_ms × rate, 400 × n_items)`. The rate is 100 moves per
  ms in Rust and 40 in TypeScript, whose default budgets (100 and 250 ms) both give
  10,000 moves.
- **Wall-clock guards** are the only place where timing enters, and they set
  `stats.time_guard_hit` (spec §10.1):
    - the greedy pass stops running bands and ladders 10 × the budget after the pass
      began, so a slow preparation does not count against it;
    - the items still undecided then take their best free level-0 position, in priority
      order and without the ladder, for up to another 10 × the budget; the rest are
      `budget_exhausted`;
    - the local search stops 3 × the budget after the solve began.
- **Cancellation** (`Env::cancelled`, an `AbortSignal` in JavaScript) is polled during the
  greedy pass and the local search. A cancelled solve stops improving but still repairs
  and verifies, so its result is valid (`stats.cancelled`).

## Consequences
Without a clock (`--no-clock`, the parity fixtures) results are fully deterministic, and
with one they are as long as no guard fires. Where the greedy guard fires, the most
important items still get the full ladder and the rest fill the remaining room: a stress
problem of 20,000 anchors places 914 labels instead of 279.
