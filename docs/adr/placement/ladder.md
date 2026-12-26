# Degradation ladder

An item that finds no free position tries worse options step by step. The default ladder
has no margin labels, no step relaxes a hard rule, and candidates that placed labels block
are dropped as they are generated.

## Context
The ladder (`degrade`, spec §10.1) gives an item without a free position progressively
worse options. A `boundary` step put labels in the canvas margins, with leaders across the
whole picture. In crowded problems, over 95 % of the candidates made for items without
room overlapped labels already placed.

## Decision
- **The default ladders** (ADR placement/aggressiveness) have no `boundary` and no
  `shrink` step. Margin labels remain for layouts that intend them, such as the
  `illustration` preset.
- **No step relaxes a hard class**: a candidate that violates one is infeasible at every
  step.
- **Filtering while generating** (spec §6.7): a candidate that a placed label or leader of
  higher or equal priority blocks is not kept: the greedy pass could never use it. The
  local search, which can move the label in the way, makes such candidates again (ADR
  solver/search).

## Consequences
No leader crosses the picture by default; the labels that needed one are omitted and
reported. Filtering cut a stress problem of 2,000 labels from 3.0 to 0.5 s.

## Alternatives
- **A pretest before the ladder**: labels fail on exact rules that no cheaper test sees,
  so a sound one could skip almost no item.
