# Ablation study

What each feature of the engine is worth. Every feature was switched off in turn (or on,
where it is off by default), the benchmark and the sample problems were solved again, and
the benchmark's evaluator scored the results. Four features added nothing and were removed,
a fifth now switches itself on only where it acts, and the others stay, each with the
number that justifies it (ADR project/ablation).

The study ran once, on 28 November 2026 at commit `a4e0e1b`; its numbers are as measured
then, and the scripts that produced them were not kept.

## Method

A variant is the engine with one feature off, written as a patch of the problem's options.
66 variants solved 115 problems: the 64 problems of the full benchmark suite with at most
5,000 items, its 4 sequences, and 47 sample problems of the conformance suite, the
tutorials and the showcase. Every result was evaluated against the *unpatched* problem, so
a variant without the label margin is still charged for labels that stand too close. The
engine as it was places 13,736 usable labels on these problems.

A feature stays when switching it off costs labels, clarity, validity or stability
clearly, on the whole or in the situations it was made for, or when it moves the measure
it exists for. It goes when nothing moves beyond the noise of reshuffled ties, about 0.2 %
of the usable labels, better on some problems and worse on as many.

## Verdicts

Percentages are usable labels; points are percentage points of the labels, averaged over
the problems.

| Feature | Without it | Verdict |
|---|---|---|
| Exact search (`solver.strategy: "exact"`, and `auto` with a budget ≥ 500 ms) | 10 of 115 results change, no label more, 2.5 times the solve time | **removed** |
| Ladder step `soft_overlap`, `avoid.relaxable`, `degrade_options.soft_overlap_weight` | at `high`, used on 1 of 111 problems: one conflict more, no label more | **removed** |
| Buffer ring (`defaults.buffer`, `avoid.buffer`) | −10 labels of 13,736, ambiguity +0.02 points, time unchanged | **removed** |
| `canvas.device_pixel_ratio` | read by no implementation | **removed** |
| Free-space seeds (`placement.free_space_seeds`) | +12 labels (11 problems better, 9 worse), 7 % less time; on a region map they put names into open water | **automatic**: with a region map only |
| Degradation ladder | −11.7 %, +509 priority inversions | kept |
| Distant labels | −13.0 % | kept |
| Slider positions | −5.1 %; with 2 samples per quadrant instead of 4: −0.4 % | kept |
| Local search | −0.9 %, on 32 problems fewer labels and on 1 more | kept |
| Lookahead and starvation terms of the greedy pass | −0.9 % together; each alone is within noise | kept |
| Priority repair | −0.7 %, 13 problems worse, none better | kept |
| Fan columns | −0.4 %, 17 problems worse, none better | kept |
| Distant labels only when crowded (preset `auto`) | from the start: 3.2 points more leaders, +139 inversions | kept |
| Label margin | +2.0 % labels, but 8.2 points more unclear labels | kept |
| Label spacing | +4.2 % labels, but 23 points more labels too close | kept |
| Own mark nearest (`placement.own_nearest`) | +4.9 % labels, but 11 points more unclear labels; the rule for unlabeled points alone: 5 points | kept |
| Side margin | +0.25 % labels, 0.5 points more weakly attributed labels | kept, small |
| Leader clearance | −1.6 % labels, 835 conflicts of leaders with marks | kept |
| Least angle between leaders | 20 pairs of nearly parallel leaders appear | kept |
| Soft classes (`avoid.*` weights) | 4.9 points more unclear labels, twice the covered background | kept |
| Position, leader length, ambiguity, contrast, stability, bends terms | each moves its own measure | kept |
| Wrap step | 395 labels wrap; without it 89 more take a leader, as many labels placed | kept |
| Pruning | +0.7 % labels, 0.2 points more unclear, 3 % more time | kept |
| Explanations of omitted labels | no placement depends on them; 7 to 26 % of the time on problems of 1,000 items and more | kept, open |
| Leader styles, raster modes, priority modes, budgets, font classes, regions, windows | asked for by name; each used by some problem | not judged |

The local search gains labels where the greedy pass omits some and replaces a leader now
and then where it does not; its yield keeps growing with the budget. `high` then added 5.0 % of
the labels over `medium`, all through smaller type; no level changes the type size since
(ADR placement/aggressiveness). Stubs, off by default, place 0.8 % more
labels and make a quarter of the weakly attributed ones clear, for 35 % more time and a
leader on 2.7 points more of the labels: a matter of style, left to the host.

## Second check

The benchmark judges by its measures and its problems. Each removed feature was therefore
held against what its record says it is for, on and off in the engine as it was, under
the settings where it should matter most and with measures the evaluator lacks: marks and
other labels' leaders within 0.3 em of a label, the region terms of the cost, the labels
placed as well as the usable ones, renderings, and the sequences solved without a clock.

* **Exact search**: at the budget where `auto` ran it, 4 of 67 small problems differ, the
  cost is 0.4 % lower and one label is lost. Nothing lost.
* **Buffer ring**: 5,427 marks in the ring of a label with it and 5,376 without; with the
  margin, the spacing, the own-mark rule and the leader clearance switched off, 8,177 and
  8,162. Nothing lost.
* **Free-space seeds**: on a region map the distance transform counts every region as
  occupied, so the seeds lie in open water. On the Europe map of the showcase the name of
  Morocco stood in the strait on a leader; without seeds it lay across the border to
  Algeria. Over 32 variants of that map the labels lay across borders 3.7 % less with
  seeds. The benchmark has no measure of that and two such problems. Elsewhere the seeds
  are neutral and cost 7 % of the time. So they are made with a region map and not
  without; `placement.free_space_seeds: true` or `false` overrides the rule.
* **`soft_overlap`**: with `points`, `ink` or `lines` set hard and the level `high`, it
  placed 8 % more labels (14,545 against 13,482), all of them over the class the problem
  calls hard, and moved about 570 labels with a clear position onto it as well. No default
  or preset sets one of the three hard. It stays removed. A label over a hard class as the
  last resort is no longer available; the class at a weight of 10 instead of `hard` places
  as many labels, a third more of them over the class.

The engine as it is now against the engine as it was: 37 of 115 results change, 13,741
usable labels instead of 13,736, no conflict more, 8 inversions more, about 15 % less
processor time on the benchmark problems. On the two zoom sequences labels move 2 % more
per frame.

## What switches itself on and off

Features that fit some pictures only decide that from the problem, and an option overrides
each. The study confirmed these rules and added the first.

| Feature | Active when | Override |
|---|---|---|
| Free-space seeds | the problem has a region map | `placement.free_space_seeds` |
| Distant labels, preset `auto` | more than 30 % of the items have no free position next to their mark | `placement.models`, `degrade` |
| Fan columns | a crowd is left without labels and the column places more of them | `placement.fan` |
| Wrapping | a label finds no free position on one line | `degrade`, `label.wrap` |
| Rule for unlabeled points | the problem draws points labels do not ignore | `placement.own_nearest` |
| Internal and turned area labels | the shape has room for the label | `placement.internal`, `placement.area_rotation` |
| Contrast, region and stability terms | the problem has a raster, regions, a warm start | `weights.*` |

Tried and not adopted: a local-search budget that follows the problem (it applies to 1 of
115 problems), and two slider samples instead of four on large problems (a fifth of the
time for 1 % of the labels). Left open: leaving out the explanations of omitted labels on
large problems, which needs a decision on what an unexplained label reports.

## Limits

The evaluator measures what it measures, and the first round removed the seeds on that
ground alone. The problem set is the benchmark's, with dense maps and scatterplots
weighing most. Each feature was switched off alone; lookahead and starvation, switched off
together as well, show that two features can stand in for each other.
