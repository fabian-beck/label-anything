# Leader search

An item that finds no free place for a label on a leader searches farther (the ladder's
`distant:f` step) and, at `high`, finer (the refined search). Only the items that
need it pay for it.

## Context
Distant labels are tried in 16 directions on 4 rings within `max_distance` (ADR
placement/leaders). Some pictures have room just beyond, and in a crowd a leader may pass
between two directions. Searching farther or finer for every item costs time on every
chart, and lengthens leaders that a nearer place would have served.

## Decision
- **Fallback only** (spec §6.4): both searches run only for an item that the ladder's
  `distant` step leaves without a free candidate, and only for its full label.
- **`distant:f`**, a ladder step, tries rings beyond `max_distance`, up to f times it;
  `medium` and `high` have `distant:2`.
- **The refined search** tries the directions halfway between those tried, at
  `aggressiveness` `high` (ADR placement/aggressiveness).
- **Fan columns** may replace such a long leader where they place more labels (spec §6.8).

## Consequences
At `medium`, `distant:2` places 1.1 % more readable labels for 1.9 % more clutter and 3 %
more time. Where the time guard cuts a solve (ADR solver/time-budget), the searches take
time that items later in the order miss.

## Alternatives
- **A larger radius for every item, or where marks are dense**: density does not tell which
  items fail, and 8 em for every item adds twice the clutter.
- **Refined directions instead of `distant:2` at `medium`**: they find few of the places
  beyond 4 em.
- **More directions by default**: a few labels more for 8 to 17 % more time; `solver.effort`
  `high` has them (ADR solver/search).
- **More passes of the refined search**: a second one finds hardly any place.
