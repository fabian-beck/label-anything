# Candidates and the solver

The engine does not slide labels around. It generates **candidate** positions for every
label and computes what each costs. Then it chooses one candidate per item: no hard
constraint broken, the priority respected, the total cost low. When an item has no usable
candidate, the **degradation ladder** makes more: shorter, wrapped, distant or smaller.
Only then is the label given up. How far the engine goes is its
[aggressiveness](#aggressiveness).

The values of the options below are in the [defaults](../reference/defaults.md), the
exact rules in the [specification](../reference/spec.md#6-candidates).

## Candidate models

`placement.models` lists the models to use. The default is `adjacent`, `slider` and
`distant`. The `auto` preset adds `distant` only where it is crowded
([presets](../reference/presets.md#auto)).

**`adjacent`**: 8 fixed positions around the mark. The label's corner or side midpoint
touches the mark, grown by `placement.offset`. `placement.position_order` ranks the
positions for the position cost:

* `perceptual` (default): top, right, bottom, left, top-right, bottom-right, top-left,
  bottom-left. It prefers top over the conventional top-right, after
  [Bobák et al. (2026)](https://arxiv.org/abs/2407.11996).
* `cartographic` (the `map` preset, after [Yoeli 1972](https://doi.org/10.1179/caj.1972.9.2.99)):
  top-right, top-left, bottom-right, bottom-left, right, left, top, bottom.
* A list of position names: only those positions, in that order. Distant labels then keep
  to the same sides, within 22.5° of a listed position. So `["right"]` keeps the end labels
  of a line chart off the lines.

**`slider`**: positions between each two neighbouring fixed positions
(`slider_per_quadrant`), sliding along the mark while touching it.

**Stubs.** With `placement.stubs: "auto"`, an adjacent or slider position may have another
item's mark within `stub_reach`. That position then stands `stub_length` farther out,
where that is feasible. A short **stub** at a right angle to its side joins it to its mark.
A label in a crowd of points then cannot be read as a neighbour's
([leaders](../tutorials/leaders.md)). Adjacent and slider labels are always nearer their
own mark than any other ([nearer its own mark](avoidance.md#nearer-its-own-mark)).

**`internal`**: inside the mark or area, at the pole of inaccessibility and at the
reference point. The label must fit with `inner_padding` to spare. `placement.internal`
(`auto`, `prefer`, `allow`, `never`) decides when ([shapes](../tutorials/shapes.md)).

**Areas.** The label of an area has its own candidates
([spec §6.5](../reference/spec.md#65-area-anchors)). They spread over the part of the
polygon the label fits in, the place with most room around the label first. For a slanted
polygon, the same places are also turned along its main axis, up to
`placement.area_rotation`. The label gets positions beside a point only when it fits
nowhere inside.

**Lines.** The label of a line goes along it, at up to nine places from end to end, the
middle first ([spec §6.5a](../reference/spec.md#65a-line-anchors)). It lies above or below
the line, or on it where `placement.internal` allows. It turns to the direction of the
stretch under it, up to `placement.line_rotation`. Stretches that bend more than the label
is high are left out, and so are places beside a corner the line comes back through. These
candidates count as `internal`. Without any, the label stands beside a dot halfway along the
line, or is omitted with `placement.line_fallback: none`.

**`distant`**: away from the mark, on a leader ([leaders](../tutorials/leaders.md)).
Candidates lie on `distant_rings` rings between `min_distance` and `max_distance`, in
`distant_directions` directions or at the leader style's angles. The `k_distant` cheapest
are kept. Only an item that finds no free place among them searches further. The ladder's
`distant:f` step tries half as many rings beyond `max_distance`, up to f times as far.
With `distant_refine`, the item first tries finer directions in between. On a
[region map](avoidance.md#regions), free-space seeds add the places farthest from every
region (`free_space_seeds`).

**`boundary`**: in the canvas margins along `placement.boundary.sides`, stacked or spread,
with leaders. A side's labels form one column, aligned toward the picture. After the
search, items without a label join the column while it stays feasible.

A candidate that breaks a hard constraint on its own is infeasible: a hard class, the
canvas edge, its own mark. A candidate far more expensive than the item's best is dropped
(`prune_factor`).

## Costs

A candidate's cost is a sum of terms, each weighted in `weights`:

| Term | Weight | Measures |
|---|---|---|
| obstacles | `avoid.label` | the covered area of each soft class in em² (font size²): what the label hides, whatever its size |
| leader | `leader`; `leader_length` per em; `bends` per bend; `avoid.leader` per em over a class | any leader; long and bent leaders, and those over soft classes, cost more |
| position | `position` | the rank of the position in `position_order`, divided by the number of positions |
| distance | `distance` | the gap between label and mark, in em |
| shape | `shape` | wrapped lines, alternatives, truncation, shrinking |
| edge | `edge` | nearness to the label area's edge: 1 at the edge, 0 at 1 em or more |
| ambiguity | `ambiguity` | the label is closer to another item's shape than to its own |
| contrast | `contrast` | over raster backgrounds: how much the backdrop's luma varies under the label (4 × its variance, per em²); 1 per em² for a label half on black and half on white |
| stability | `stability` | the distance from the `warm_start` box: 1 per em up to 1 em, then 1/4 per em up to 5 em |
| lookahead | `lookahead`, `starve` | how many candidates of unplaced items the choice would take away |

If you make `labels` or `leaders` soft, their overlaps cost the same way. With
`output.cost_breakdown`, the result reports each placed label's cost per term.

## The degradation ladder

`degrade` lists what to try, in order, for an item with no usable candidate:

| Step | |
|---|---|
| `alternatives` | the label's `alternatives` (shorter texts), in order |
| `wrap` | the text in 2 to `degrade_options.wrap_max_lines` balanced lines, broken between words, none narrower than 1.5 em |
| `truncate` | the text truncated as the label's `truncate` says |
| `distant` | distant candidates with leaders, even if `distant` is not in `models` |
| `distant:f` | for an item still without a place: distant candidates of its full label beyond `max_distance`, up to f × `max_distance` (f > 1) |
| `boundary` | boundary labels in the margins |
| `evict_lower` | remove placed labels of strictly lower priority that are in the way, and queue them again |
| `shrink:f` | the font scaled by f, f², … down to `degrade_options.min_scale` |
| `omit` | give up: the label is reported with its reason |

The default ladder is `["alternatives", "wrap", "distant", "distant:2", "evict_lower",
"omit"]`. Aggressiveness `low` drops `distant` and `distant:2`. No level adds `shrink`:
smaller type is yours to ask for. Each step adds to the label's shape cost, so a degraded
label wins only when nothing better is free. The result lists the steps tried per label
(`degrade_steps`) and counts degraded labels per kind (`stats.degraded`).

`boundary` is not in the default ladder. A label that fits nowhere near its point would get
a leader across half the picture. Add it where margin labels are intended, or use the
`boundary` model, as the `illustration` preset does.

Shorten the ladder to forbid what your output cannot show. Without `shrink`, all labels
keep their size. With `["omit"]` alone, each label is placed as specified or omitted.

## Aggressiveness

`placement.aggressiveness` sets how hard the engine tries to place every label. Each of its
three levels sets defaults for five options. A preset or the problem can override any of
them ([defaults](../reference/defaults.md#aggressiveness)). No level changes the type
size.

| | `low` | `medium` (default) | `high` |
|---|---|---|---|
| ladder (`degrade`) | alternatives, wrap, evict_lower, omit | alternatives, wrap, distant, distant:2, evict_lower, omit | as `medium` |
| distant labels within (`placement.max_distance`) | 2.5 em | 4 em (8 em by the ladder) | 4 em (8 em by the ladder) |
| fan labels (`placement.fan`) | off | auto | auto |
| finer leader directions (`placement.distant_refine`) | 0 | 0 | 1 pass |
| label margin (`defaults.margin`) | 0.3 em (0.6 em between labels) | 0.2 em (0.4 em) | 0.1 em (0.2 em) |

`high` places the most labels, in the busiest pictures. `low` keeps labels next to their
marks, with more room around them. The `illustration` preset's margin columns keep their
leaders at every level.

## Fan labels

Where anchors crowd, as at the ends of a bundle of lines, there is seldom room beside each
mark. After the search, the engine stacks such a crowd's labels in a **column** beside it,
each on a leader fanning out of the crowd (`model: "fan"`). The column keeps to the sides
that `position_order` allows, and its leaders keep every hard rule.

`placement.fan` decides when:

* `"auto"` (default): a crowd gets a column only if the search left some of its items
  unlabeled and the column places more labels;
* `"always"`: every crowd of two or more items gets a column;
* `"off"` (the default with aggressiveness `low`): no columns.

No column forms where its leaders would cross the marks around a crowd, with the `angles`
leader style, or for items that may not have leaders. A shrunk label stands in a column at
full size where that fits.

## The solver

```json
{
  "solver": { "strategy": "auto", "time_budget_ms": 100, "max_iterations": 200000, "seed": 0, "grid_cell": "auto" }
}
```

The solver picks one candidate per item, or none, in phases:

1. **Greedy pass.** Items are placed in priority order, band by band. A band holds the
   items of equal priority, the most constrained first. Each item takes its cheapest free
   candidate, counting what that takes away from the items still waiting. After a band, its
   unlabeled items run the [degradation ladder](#the-degradation-ladder).
2. **Local search** relocates, swaps and re-inserts labels. It accepts only changes that
   keep every hard constraint and never make the priority outcome worse.
3. **Columns and repairs.** Crowds with unlabeled items get [fan labels](#fan-labels). With
   `strict` omission, a priority repair gives each omitted item a place that only less
   important labels hold. So no label is missing in favour of a less important one.
4. **Verification** re-checks every hard constraint exactly.

The [explainer](https://fabian-beck.github.io/label-anything/playground/explain.html)
steps through these phases on a real solve, and the
[specification](../reference/spec.md#10-solver) defines them. `solver.strategy` sets how
far a solve goes:

* `greedy`: the greedy pass only;
* `local`: the greedy pass, then local search;
* `auto` (default): the same as `local`.

`stats.strategy_used` reports what ran.

### The time budget is an iteration budget

`time_budget_ms` does not stop the search by the clock. It becomes a fixed number of
local-search moves:

> moves = min(`max_iterations`, `time_budget_ms` × rate, 400 × number of items)

The rate is 100 moves per ms in Rust and 40 in TypeScript. The default budget is 100 ms in
the Rust core and its bindings, and 250 ms in the TypeScript engine. Both make 10,000
moves. The result therefore depends on the input and the seed, never on the machine's
speed or load.

A wall-clock **guard** protects against very slow machines and very large problems:

* Local search stops 3 × the budget after the solve started.
* The greedy pass stops running the ladder 10 × the budget after it started. Items not
  reached by then get only their best free normal position, in priority order. That goes
  on for up to another 10 × the budget, and the rest are `budget_exhausted`.

Either guard sets `stats.time_guard_hit`. Only then may results depend on timing. Lower the
budget for interactive use, and raise it for publication graphics.

### Determinism

The same problem and `solver.seed` give the same result on every machine and in every run
([spec §10.4](../reference/spec.md#104-determinism)):

* no decision depends on hash-map order;
* floating-point code uses only `+ − × ÷ √` and a shared math library built from them;
* random choices come from a PCG32 generator seeded with `solver.seed`.

The TypeScript engine is a line-by-line port of the Rust core. It makes the same decisions
for the same iteration counts, and the conformance suite compares their results. Text
widths of the bundled font are the same in every implementation (simple shaping).

### Cancellation and progress

A host can stop a solve early and follow its progress: `cancelled=` and `progress=` in
[Python](../reference/python.md), `signal` and `progress` in
[JavaScript](../reference/javascript.md). Once cancelled, the solver places no more items;
they are `budget_exhausted`. It keeps the best state it has, repairs and verifies the
result, and sets `stats.cancelled`. Progress comes as `(phase, fraction)` when a phase
starts (`greedy`, `local`), per greedy band and every 256 local-search moves.

### The grid

Soft costs are computed on coverage grids, one per obstacle class. `grid_cell: "auto"` is
a quarter of the smallest font size, between 1 and 4 px. Larger cells are faster and
coarser. Hard tests against vector geometry do not use the grid: they are exact.

### Performance

The [test suite](gh:bench/README.md#performance-targets) checks performance targets before
every release. One of them: 200 labels over 10,000 points in at most 15 ms in Rust, 30 ms
in WebAssembly and 60 ms in TypeScript.

Design records: ADR placement/leaders, ADR placement/areas, ADR placement/lines,
ADR placement/leader-search, ADR placement/aggressiveness, ADR placement/columns,
ADR priority/repair, ADR solver/search, ADR solver/time-budget,
ADR obstacles/coverage-grids, ADR obstacles/hard-constraints.
