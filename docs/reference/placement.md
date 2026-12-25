# Candidates and the solver

The engine does not slide labels around. It generates **candidate** positions for every
label and gives each a cost. A candidate that breaks a hard constraint, such as covering
a hard [obstacle class](avoidance.md), is discarded. Then the engine chooses one
candidate per item: no hard constraint broken, the [priority](../tutorials/priority.md)
respected, the total cost low.
When an item has no usable candidate, the **degradation ladder** makes more: shorter,
wrapped or farther away. Only then is the label omitted.

The [debug overlay](../tutorials/debugging.md#the-debug-overlay) draws the candidates of
a solve. The values of every option below are in the [defaults](defaults.md), the exact
rules in the [specification](gh:spec/spec.md#6-candidates).

## Candidate models

`placement.models` lists the kinds of place a label may take:

| Model | Where the label goes |
|---|---|
| `adjacent` | at one of 8 fixed positions around its mark, touching it |
| `slider` | between those positions, sliding along the mark |
| `internal` | inside its mark, area or line ([shapes, areas and lines](../tutorials/shapes.md)) |
| `distant` | away from its mark, on a [leader](../tutorials/leaders.md), at most `placement.max_distance` away |
| `boundary` | in a column in the canvas margins, on a leader ([boundary labels](../tutorials/leaders.md#boundary-labels)) |

The default is `adjacent`, `slider` and `distant`. The `auto` preset, which applies unless
you choose another, adds `distant` only where the picture is crowded
([presets](presets.md#auto)). In a crowd, a `max_distance` of 8 to 12 em finds the most labels
a place. A larger one tries as many places, only farther apart, and finds fewer.

`placement.position_order` ranks the 8 fixed positions. A position earlier in the order
costs less:

* `perceptual` (default): top, right, bottom, left, then the corners. It prefers top over
  the conventional top-right, after [Bobák et al. (2026)](https://arxiv.org/abs/2407.11996).
* `cartographic` (the `map` preset): top-right, top-left, bottom-right, bottom-left, right,
  left, top, bottom, after [Yoeli (1972)](https://doi.org/10.1179/caj.1972.9.2.99).
* A list of positions allows only those, for distant labels too. `["right"]` keeps the end
  labels of a line chart off the lines. Where many lines end close together, add
  `"fan": "always"`: their labels stand in a column beside the ends ([fan
  labels](#fan-labels)).

In a crowd of points, `placement.stubs: "auto"` lets a label stand a little off its mark,
joined to it by a short stub, so that it cannot be read as a neighbour's
([stubs](../tutorials/leaders.md#stubs-for-labels-in-a-crowd)).

## Costs

A candidate's cost adds up what makes a label worse: the soft obstacle classes it covers
([avoidance](avoidance.md)), its leader with the leader's length and bends, a lower-ranked
position, its distance from the mark, a changed shape (wrapped, shortened, shrunk), and
nearness to the canvas edge. `weights` sets the weight of each term; the
[defaults](defaults.md) list them all.

With `"output": {"include": ["cost_breakdown"]}`, the result reports each placed label's cost per term. That
is where to look when a label takes a place you did not expect.

## The degradation ladder

`degrade` lists what to try, in order, for an item with no usable candidate:

| Step | Tries |
|---|---|
| `alternatives` | the label's shorter `alternatives`, in order |
| `wrap` | the text in 2 or 3 balanced lines, or in up to `wrap.max_lines` where the label sets it |
| `truncate` | the text shortened to one line with an ellipsis, at its end or in its middle: to `wrap.max_width`, or to 60 % of its length |
| `distant` | places on leaders, even if `distant` is not in `placement.models` |
| `distant:f` | places on leaders up to f × `placement.max_distance` away |
| `boundary` | places in the canvas margins |
| `shrink:f` | the font scaled by f, f², … down to `degrade_options.min_font_size`: a size in px, or in em of the size the text has (default `"0.7em"`). An icon or a box without a text keeps its size |
| `omit` | nothing more: the label is omitted, with its reason |

The default ladder is `["alternatives", "wrap", "distant", "distant:2", "omit"]`. Each step
builds on the ones before it: `["wrap", "shrink:0.9"]` also tries the wrapped text smaller,
`["shrink:0.9", "wrap"]` never does. Each step adds to the label's cost, so a degraded label wins only when nothing better is free. The
result lists the steps tried for each label (`degrade_steps`).

Shorten the ladder to forbid what your output cannot show. With `["omit"]` alone, each
label is placed as specified or omitted. The default has no `shrink`: smaller type is
yours to ask for. Set `min_font_size` in px with it where names have different sizes, so
that the small ones do not shrink with the large ones. Nor does it have `boundary`, since a label that fits nowhere near its
point would get a leader across half the picture; add it where margin labels are intended.

## Aggressiveness

`placement.aggressiveness` sets how hard the engine tries to place every label:

* `low` keeps labels next to their marks, with more room around them. Its ladder has no
  `distant` steps.
* `medium` (default) brings a label that finds no place beside its mark out on a leader.
* `high` places the most labels, in the busiest pictures: it leaves less room around each
  label and searches more directions for leaders.

A level only sets the defaults of a few options: the ladder, `placement.max_distance`,
fan labels and the label margin ([the table](defaults.md#aggressiveness)). A
preset or your problem can override each of them. No level changes the type size.

## Fan labels

Where anchors crowd, as at the ends of a bundle of lines, there is seldom room beside
each mark. Before and after the search, the engine stacks such a crowd's labels in a
column beside it, each on a leader fanning out of the crowd. Their placements have the
model `fan`. `placement.fan` decides when: `"auto"` (default) where the column places
more labels than there were, `"always"` for every crowd of two or more items, `"off"`
never. The leaders keep to `leaders.max_length`: its default of 10 em is enough for about 13
one-line labels beside a single point, so raise it where more lines end together.

## The solver

The solver picks one candidate per item, or none: a greedy pass in priority order, then
the [fan labels](#fan-labels), then a local search that moves labels to better places
and aside for items without one. Labels with straight or angled leaders then move once
more, so that neighbouring leaders have similar directions and lengths and their labels
line up where there is room. A final check covers every hard constraint. [How it
works](https://fabian-beck.github.io/label-anything/playground/explain.html) steps
through these phases on a real solve. `stats.strategy_used` reports what ran.

`solver.effort` sets how long the engine searches:

| `effort` | What it does | For |
|---|---|---|
| `"low"` | the greedy pass alone: no label moves aside for another | many labels at once, or previews |
| `"medium"` (default) | with the local search | most pictures |
| `"high"` | also twice as many leader directions | crowded pictures that are made once |

On most pictures the levels differ little: `low` saves some time and leaves out a few more
labels, `high` takes a little longer and places a few more.

### The time budget is a budget of steps

`solver.time_budget_ms` does not stop the search by the clock. It becomes a fixed number
of local-search steps, places looked at ([how many](defaults.md#notes)). So the same
problem gives the same result on every machine and in every run. The
default budgets, 100 ms in Rust and 250 ms in TypeScript, allow the same number of
steps, so every implementation gives the same result too. Lower the budget for
interactive use (fractions of a millisecond count too), and raise it for publication
graphics. For a budget of your own to give the same result in the TypeScript engine as in
the packages that run the Rust engine (Python, Java, WebAssembly, the command line), make
it 2.5 times as large there.

Only on a very slow or overloaded machine or with tens of thousands of labels do wall-clock
guards stop the solve early: the greedy pass after up to twenty times the budget, the local
search after ten times, where a budget below 100 ms counts as 100 ms. `stats.time_guard_hit`
then says that the result may depend on timing, and the items that were not reached have the
reason `budget_exhausted`. For a very large problem, raise the budget; the command line can
also solve without a clock ([`--no-clock`](cli.md)). On a server, run no more solves at the
same time than it has cores.
