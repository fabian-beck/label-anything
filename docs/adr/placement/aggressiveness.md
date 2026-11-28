# Aggressiveness

How hard the engine tries to place every label is one option in three levels, `low`,
`medium` (the default) and `high`, each a column of defaults for the ladder, the reach of
distant labels, fan columns and the label margin.

## Context
The objective is lexicographic, priority first and cost second (ADR solver/search), so any
means that places one more label wins. The defaults used every means that keeps a label
clear of what it may not cover and nearer its own mark than any other: distant labels up to
8 em from their mark, a `distant` step in the ladder, fan columns, type shrunk to 70 % and
hard classes relaxed. Where space runs out, the benchmark's renderings show the price: 12 of
the 30 Gapminder labels hang on leaders out of the crowded cluster, up to 8 em long; in the
chart of 1,206 classes, 37 of 62 labels hang on leaders across the chart and 17 are shrunk;
among 3,000 airports, 290 labels have leaders and 39 smaller type. A host that wanted a
calmer picture had to know which of `degrade`, `placement.fan` and `placement.max_distance`
to change. A soft cost cannot hold a label back (ADR placement/leaders): fewer labels
need fewer means, not other weights.

To weigh labels against clutter, the benchmark measures clutter as the edge density of the
labels and leaders (ADR project/benchmark-measures). Restricting the means one step after
the other, on the 59 static benchmark problems of up to 3,221 items, solved without a clock
(12,348 labels with every means):

| Step | Labels | Clutter |
|---|---:|---:|
| no shrinking, no relaxed overlaps | −4.8 % | −7.7 % |
| distant labels within 4 em instead of 8 em | −0.7 % | −2.9 % |
| no `distant` step in the ladder, no fan columns, distant labels within 2.5 em | −6.5 % | −6.1 % |
| a margin of 0.3 em instead of 0.2 em, so 0.6 em between labels | −9.0 % | −7.7 % |

Long leaders are the cheapest clutter to remove: 3 % of it for 0.7 % of the labels. Fan
columns alone add 0.3 % of the labels and 0.4 % of the clutter.

## Decision
- **`placement.aggressiveness`**: `low`, `medium` (default) or `high`. Each level is a column
  of defaults for `degrade`, `placement.max_distance`, `placement.fan` and
  `defaults.margin` (the aggressiveness table of `spec/defaults.md`), merged between the
  defaults table and the preset (spec §2.4); a preset or the problem that sets one of these
  options overrides the level for it.
- **`high`** keeps every means: the previous defaults, but for the step that relaxed hard
  classes, which was removed from the engine after the ablation study (ADR
  project/ablation): hard classes stay hard at every level.
- **`medium`** drops `shrink:0.85` from the ladder and keeps distant labels within 4 em:
  type stays at its size, so font classes keep their hierarchy.
- **`low`** also drops the ladder's `distant` step and fan columns, keeps the distant labels
  of the models within 2.5 em and raises the margin to 0.3 em, 0.6 em between labels:
  labels stand next to their marks with room around them. Models with leaders only keep
  them: an illustration's margin column is the same at every level.
- No new mechanism: a level is option values, so the explanations, the removal test, the
  evaluator and both implementations need no rule of their own, and the solve gets faster
  with every means left out.

## Consequences
On the same 59 problems:

| Level | Labels | Leaders | Leader length | Clutter (mean) | Unclear labels |
|---|---:|---:|---:|---:|---:|
| `high` | 12,348 | 2,847 | 96,744 px | 4.67 % | 3,370 |
| `medium` | 11,675 (−5.5 %) | 2,391 | 59,656 px | 4.18 % (−10.4 %) | 3,283 |
| `low` | 9,939 (−19.5 %) | 316 | 15,015 px | 3.62 % (−22.4 %) | 3,658 |

`medium` keeps 5 distant leaders longer than 4.5 em where `high` drew 753. The labels it
gives up needed smaller type or a long leader: long class names (48 instead of 62 in the
1,206-class chart) and crowded maps. With `prefix` omission the first such label ends the
prefix: 136 instead of 193 of 250 European airports. `low` places 14–26 % fewer labels
than `high` on the world maps of 300 airports or more, the city map and the stress problems
of 500 points or more. Its share of unclear labels rises from 28 to 37 %: its labels are no
less clear, but the leadered labels, which the measure never counts as unclear, are gone
(ADR project/benchmark-measures). The embeddings, the illustrations and Les Misérables keep
every label at every level. On the 46 problems with `strict` omission, the removal test
finds no omitted label with a free place at any level. The fewer candidates of a lower
level brought out that the pruning could drop the only free places of an item, which the
repair now tries (ADR priority/repair), and that the benchmark's mirror of the rule of the
unlabeled points must grant the circles of an SVG background the engine's flattening
tolerance (ADR placement/unlabeled-points): an airport's dot on the 100-hub map, 0.08 px out
of a label box as a circle, lies under it as the engine's pentagon.

Against the other labelers on the quick suite (2026-10-25), `medium` keeps the most usable
labels on every problem but the chart of 1,206 classes, where the greedy baseline keeps 51
to its 48, 45 % of them unclear (`high`: 62). On the full suite it places 3.5 % fewer
labels than `high` with 9.2 % less clutter and a third less solve time; on 10,000 and
more stress anchors, where the time guard ends the solve, it places more.

The release gate's allow-list (`bench/gates-allow.json`) names the 325 measures and
configurations of the full suite that the new default moves by more than 2 % against
`high`, the old defaults.

Hosts that relied on the old defaults set `aggressiveness: "high"`. Conformance cases that
test shrinking, or that the property test found under the old defaults, set it too; three
cases pin what each level does, and the parity tests solve every sample problem at `low`
and `high` in both implementations.

## Alternatives
- **A largest cost per label**: costs include soft coverage, so a label over cheap
  points would be omitted where it fits, an inversion of `strict` omission (spec §9.2)
  unless the removal test knew every cost; and the threshold would move with every weight.
- **A density budget** (`priority.budget.max_ink_fraction`, Töpfer's radical law): a global
  cap omits by priority anywhere, in sparse regions as readily as in crowded ones; a local
  cap would be a new hard rule with its own removal test.
- **No leaders at all at `low`**: illustrations whose models have only leaders would lose
  every label, and the `scatter` and `graph` presets ask for distant labels; within
  2.5 em, a leader reads like a stub.
- **One shrink step at `medium`** (`shrink:0.85` down to 0.85): 2.1 % more labels and 4 %
  more clutter than `medium`, with type sizes still mixed.
- **A shorter `leaders.max_length` per level**: no effect beyond `placement.max_distance`
  (11,676 against 11,675 labels), but it would cut the long leaders of problems that set
  `placement.max_distance` themselves, such as the leaders tutorial.
- **No fans at `medium`**: 0.4 % fewer labels for 0.5 % less clutter; the columns at line
  ends are among the clearest labels.
