# Aggressiveness

How hard the engine tries to place every label is one option with three levels, `low`,
`medium` (the default) and `high`. A level only sets the defaults of a few options, never
the type size.

## Context
Priority comes before cost (ADR solver/search), so every means that places one more label
wins: long leaders, fan columns, labels packed closely. Where space is short the picture
gets cluttered. A host that wants a calmer picture should not have to know which options
to change.

## Decision
- **`placement.aggressiveness`** sets only the defaults of `degrade`,
  `placement.max_distance`, `placement.fan`, `placement.distant_refine` and
  `defaults.margin` (the aggressiveness table of `spec/defaults.md`). A preset or a problem
  that sets one of them overrides the level for it.
- **`medium`** uses distant labels from the ladder and fan columns; **`high`** also packs
  labels closer and searches leader directions more finely; **`low`** keeps only short
  leaders, has no fan columns and leaves more room around labels.
- **No level changes the type size**: smaller type makes a label look less important and
  changes the label the host asked for. A `shrink` step is the host's to add.

## Consequences
On the static benchmark problems, `high` places 7.5 % more readable labels than `medium`
for 10 % more clutter, and `low` 24 % fewer for 24 % less.

## Alternatives
- **Smaller type at `high`**: a reader takes a smaller label for a less important one.
- **Longer leaders at `high`**: no labels more, or a few more ambiguous ones.
- **A largest cost per label**: costs include soft coverage, so a label would be omitted
  where it fits, against `strict` omission (spec §9.2).
- **A cap on label density**: it omits labels in sparse regions as readily as in crowded
  ones.
