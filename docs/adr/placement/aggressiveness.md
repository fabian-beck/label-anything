# Aggressiveness

How hard the engine tries to place every label is one option with three levels, `low`,
`medium` (the default) and `high`. A level sets the defaults of the ladder, the reach of
distant labels, fan columns, the search for leader directions and the label margin; never
the type size.

## Context
Priority comes before cost (ADR solver/search), so every means that places one more label
wins: long leaders, fan columns, labels packed closely. Where space is short the picture
gets cluttered, and no soft cost holds a label back. A host that wants a calmer picture
should not have to know which options to change.

## Decision
- **`placement.aggressiveness`** only sets the defaults of `degrade`,
  `placement.max_distance`, `placement.fan`, `placement.distant_refine` and
  `defaults.margin` (the aggressiveness table of `spec/defaults.md`, spec §2.4): the
  engine has no rule of its own for a level. A preset or a problem that sets one of these
  options overrides the level for it.
- **No level changes the type size.** Smaller type makes a label look less important
  (the type size often encodes importance) and changes the label the host asked for;
  a `shrink` step is the host's to add to the ladder.
- **`medium`** uses distant labels from the ladder, up to 8 em from their mark where none
  is free within 4 em (ADR placement/leader-search), and fan columns.
- **`high`** also packs labels closer, with a margin of 0.1 em (0.2 em between labels),
  and searches the directions between those of `medium` for leaders
  (`placement.distant_refine` 1).
- **`low`** also drops the ladder's `distant` and `distant:2` steps and fan columns, keeps
  distant labels within 2.5 em and raises the margin to 0.3 em.

## Consequences
On 49 static benchmark problems (those that finish within the time guard), `high` places
7.5 % more readable labels than `medium`, with 10 % more clutter (the edge density of
labels and leaders), no more ambiguous labels and the same time; the margin gives most of
it (4.9 %), the finer directions the rest. On 55 problems `low` places 24 % fewer labels
than `medium` with 24 % less clutter. The labels `low` leaves out needed a leader from the
ladder or a narrower gap.

## Alternatives
- **Smaller type at `high`** (`shrink:0.85`, as before): about as many labels more as the
  margin of 0.1 em, but a reader takes a smaller label for a less important one, and a
  comparison with tools that keep every label at its size would not be fair.
- **Longer leaders at `high`** (a ladder step `distant:3`, up to 12 em, or
  `placement.max_distance` 5 em): no label more on the benchmark, or a few for more
  ambiguous ones.
- **A largest cost per label**: costs include soft coverage, so a label would be omitted
  where it fits, against `strict` omission (spec §9.2).
- **A cap on label density**: a global cap omits labels in sparse regions as readily as
  in crowded ones.
