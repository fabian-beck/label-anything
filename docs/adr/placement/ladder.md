# Degradation ladder

An item that finds no free position tries worse options step by step. The default ladder
has no margin labels, no step relaxes a hard rule, and candidates that could never be
used are dropped as they are generated.

## Context
The ladder (`degrade`, spec §10.1) gives an item without a free position progressively
worse options. A `boundary` step put labels in the canvas margins, with leaders across
the whole picture. In crowded problems, items without room ran every step, and over 95 %
of the candidates they generated overlapped labels already placed.

## Decision
- **Default ladder**: `alternatives`, `wrap`, `distant`, `evict_lower`, `omit`.
  Aggressiveness `low` drops `distant`; no level adds `shrink`, which changes the type
  size (ADR placement/aggressiveness).
- **No `boundary` step by default**: margin labels remain a model and an explicit step for
  layouts that intend them, such as the `illustration` preset.
- **No step relaxes a hard class**: a candidate that violates one is infeasible at every
  step.
- **Filtering while generating** (spec §6.7): a candidate made during the solve is not
  kept when a placed label or leader of higher or equal priority blocks it, since it
  could never be used. Occupancy grids of the item marks and of the placed labels reject
  most such boxes before the exact test.
- **No pretest before the ladder**: a sound test may skip an item only when none of its
  boxes could fit, which held for 18 of 1,128 omitted items in the 2,000-label stress
  problem. Labels fail on exact rules that no cheaper test sees.

## Consequences
No leader crosses the picture by default; the labels that needed one are omitted and
reported. Filtering cut the 2,000-label stress problem from 3.0 to 0.5 s. An omitted
label still costs time in proportion to its candidates.
