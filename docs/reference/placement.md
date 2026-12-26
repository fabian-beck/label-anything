# Candidates and the solver

For every item, the engine makes a list of **candidates**: places where the label could go.
Those that break a hard rule, such as covering another label, are out. The others get a
**cost**, and the solver picks one per item, important labels first, so that the total cost
is low. An item without a usable candidate goes down the **degradation ladder**: shorter
texts, more lines, places farther away. If nothing works, its label is omitted.

The [defaults](defaults.md) list the options below with their values. The
[debug overlay](../tutorials/debugging.md#the-debug-overlay) draws the candidates of a
solve.

## Candidate models

`placement.models` lists the kinds of place a label may take:

| Model | The label goes |
|---|---|
| `adjacent` | next to the mark, at one of 8 positions |
| `slider` | next to the mark, between these positions |
| `internal` | inside the mark, area or line ([shapes, areas and lines](../tutorials/shapes.md)) |
| `distant` | away from the mark, on a [leader](../tutorials/leaders.md), at most `placement.max_distance` away |
| `boundary` | into a column at the edge of the canvas, on a leader ([boundary labels](../tutorials/leaders.md#boundary-labels)) |

The preset `auto` allows `adjacent` and `slider`, and `distant` only where the picture is
crowded ([presets](presets.md#auto)). Without a preset, all three are allowed. In a crowd, a
`max_distance` of 8 to 12 em places the most labels; a larger one tries the same number of
places, only farther apart.

`placement.position_order` ranks the 8 positions; a later one costs more:

* `perceptual` (default): top, right, bottom, left, then the corners;
* `cartographic` (preset `map`): top right, top left, bottom right, bottom left, then the
  sides;
* a list allows only its positions, also for labels on leaders. `["right"]` suits the end
  labels of a line chart, together with `"fan": "always"` where many lines end close
  together ([fan labels](#fan-labels)).

## Costs

The cost of a label adds up what is not ideal about it: the soft obstacles it covers
([avoidance](avoidance.md)), its leader, a less preferred position, its distance from the
mark, a changed text, and closeness to the canvas edge. [`weights`](defaults.md#weights)
sets how much each of these counts.

To see why a label took its place, ask for its cost per term:
`"output": {"include": ["cost_breakdown"]}`.

## The degradation ladder

`degrade` lists what to try, in order, for an item without a usable candidate:

| Step | Tries |
|---|---|
| `alternatives` | the label's `alternatives`, in order |
| `wrap` | the text in 2 or 3 lines, or in up to `wrap.max_lines` |
| `truncate` | the text on one line, shortened at its end or in its middle to `wrap.max_width` or 60% of its length |
| `distant` | places on leaders, even if `placement.models` has no `distant` |
| `distant:f` | places on leaders up to f × `placement.max_distance` away |
| `boundary` | places at the edge of the canvas |
| `shrink:f` | the font size × f, f², …, and last `degrade_options.min_font_size` itself; icons keep their size |
| `omit` | nothing: the label is omitted |

The default is `["alternatives", "wrap", "distant", "distant:2", "omit"]`. Each step builds on
those before it: `["wrap", "shrink:0.9"]` also shrinks the wrapped text. A changed label
costs more, so it is chosen only when nothing better is free.

Leave out the steps that your drawing cannot show. `["omit"]` places every label as given or
not at all. Add `shrink` if smaller type is acceptable, with a minimum in px if your labels
differ in size, and `boundary` if long leaders to the edge are acceptable.

## Aggressiveness

`placement.aggressiveness` sets how hard the engine tries to place every label:

* `low` keeps labels next to their marks, with more room around them. Leaders are only for
  models that ask for them.
* `medium` (default) puts a label without a place beside its mark on a leader.
* `high` places the most labels: it leaves less room around each and tries more directions
  for leaders.

A level only changes the defaults of [four options](defaults.md#aggressiveness). A preset or
your problem can still set each of them. No level changes the font size.

## Fan labels

Where marks crowd, as at the ends of a bundle of lines, there is hardly room beside each of
them. The engine can stack the labels of such a crowd in a column beside it, with leaders
that fan out. `placement.fan` says when: `"auto"` (default) if this places more labels,
`"always"` for every crowd of two or more items, `"off"` never. Columns that stand close
together beside the same marks, as along the axis of a slope chart, share one line, and a
label that found a place with a leader beside a column joins it. The leaders keep to
`leaders.max_length`. Its default of 10 em is enough for about 13 labels of one line; raise
it where more lines end together.

## The solver

The solver works in passes:

1. Items get their cheapest free candidate, in the order of priority.
2. Crowds get [fan labels](#fan-labels).
3. A local search moves labels to better places, and out of the way of items without one.
4. Neighboring leaders are brought into line.
5. A final check tests every hard rule again.

[How it works](https://fabian-beck.github.io/label-anything/playground/explain.html) shows
these passes on a real solve.

`solver.effort` sets how long the engine searches:

| `effort` | Search | For |
|---|---|---|
| `"low"` | no local search: no label makes way for another | many labels at once, previews |
| `"medium"` (default) | with the local search | most pictures |
| `"high"` | also twice as many directions for leaders | crowded pictures that are made once |

### The time budget

`solver.time_budget_ms` limits the local search. It is not measured by the clock but
converted to a number of steps, so the result does not depend on how fast or busy the machine
is. A millisecond is 10,000 steps in the Rust engine (Python, Java, C, WebAssembly, the
command line) and 4,000 in the TypeScript engine (`@label-anything/core`). The defaults,
100 ms and 250 ms, are the same number of steps, so both engines give the same result, too.
With a budget of your own, use 2.5 times as much in TypeScript.

For interactive use, set a lower budget such as 10; for a figure in print, a higher one.

Only on a very slow or busy machine or with tens of thousands of labels does the clock stop a
solve: the first pass after up to 20 times the budget, the local search after 10 times, where a
budget below 100 ms counts as 100 ms. `stats.time_guard_hit` is then `true`, the result may
depend on timing, and the items that were not reached have the reason `budget_exhausted`. A
higher budget helps, or a solve without a clock on the command line
([`--no-clock`](cli.md#place)). On a server, run no more solves at the same time than it has
cores.
