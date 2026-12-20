# Aggressiveness

How hard the engine tries to place every label is one option with three levels, `low`,
`medium` (the default) and `high`. A level sets the defaults of the ladder, the reach of
distant labels, fan columns and the label margin.

## Context
Priority comes before cost (ADR solver/search), so every means that places one more label
wins: long leaders, fan columns, smaller type. Where space is short the picture gets
cluttered, and no soft cost holds a label back. A host that wants a calmer picture
should not have to know which options to change.

## Decision
- **`placement.aggressiveness`** only sets the defaults of `degrade`,
  `placement.max_distance`, `placement.fan` and `defaults.margin` (the aggressiveness
  table of `spec/defaults.md`, spec §2.4): the engine has no rule of its own for a level.
  A preset or a problem that sets one of these options overrides the level for it.
- **`high`** uses every means: distant labels from the ladder, up to 8 em from their mark
  where none is free within 4 em (ADR placement/leader-search), fan columns and type
  shrunk by the ladder.
- **`medium`** keeps the type size.
- **`low`** also drops the ladder's `distant` and `distant:2` steps and fan columns, keeps
  distant labels within 2.5 em and raises the margin to 0.3 em.

## Consequences
On 55 static benchmark problems, `medium` places 5.8 % fewer labels than `high` with
7.1 % less clutter (the edge density of labels and leaders), and `low` 24 % fewer with
24 % less. The labels left out needed smaller type, a leader from the ladder or a
narrower gap.

## Alternatives
- **A largest cost per label**: costs include soft coverage, so a label would be omitted
  where it fits, against `strict` omission (spec §9.2).
- **A cap on label density**: a global cap omits labels in sparse regions as readily as
  in crowded ones.
