# Candidates and the degradation ladder

The engine does not slide labels around continuously. It generates **candidate**
positions for every label, computes what each costs, and chooses one candidate per item so
that no hard constraint is violated, the priority is respected and the total cost is low.
When an item has no usable candidate, the **degradation ladder** generates more — shorter,
wrapped, distant, smaller — before the label is given up. How far the engine goes is the
[aggressiveness](#aggressiveness).

## Candidate models

`placement.models` lists the models to use (default `adjacent`, `slider`, `distant`; the
`auto` preset adds `distant` only where it is crowded,
[presets](../reference/presets.md#auto)).

**`adjacent`** — 8 fixed positions around the mark: the label's corner or side midpoint
touches the mark, grown by `placement.offset` (1 px), in the position's direction.
`position_order` ranks them for the position cost:

* `perceptual` (default): top, right, bottom, left, top-right, bottom-right, top-left,
  bottom-left — the engine's own order, which follows [Bobák et al. (2026)](https://arxiv.org/abs/2407.11996) in preferring
  top over the conventional top-right (their measured order, PerceptPPO, is top, bottom,
  right, top-right, bottom-right, left, top-left, bottom-left);
* `cartographic` (the `map` preset, after [Yoeli 1972](https://doi.org/10.1179/caj.1972.9.2.99)): top-right, top-left, bottom-right,
  bottom-left, right, left, top, bottom;
* a list of position names: only those positions, in that order. Distant labels then keep
  to the same sides, within 22.5° of a listed position, so `["right"]` keeps the end labels
  of a line chart off the lines (ADR placement/leaders).

**`slider`** — `slider_per_quadrant` (4) positions between each two neighbouring fixed
positions, sliding along the mark while touching it.

With `placement.stubs: "auto"`, an adjacent or slider position that another item's mark
comes near (closer than `stub_reach`, 0.75 em) stands `stub_length` (0.5 em) farther out
instead, where that is feasible, joined to its mark by a short **stub** at a right angle to
its side, so that a label in a crowd of points cannot be read as a neighbour's
([leaders](../tutorials/leaders.md#stubs-for-labels-in-a-crowd)). Adjacent and slider labels
are never nearer to another item's mark, or to an unlabeled point they do not hide, than to
their own, and without a stub they are nearer to their own by the label margin
(`placement.own_nearest`, [avoidance](avoidance.md#the-two-maps)).

**`internal`** — inside the mark or area, at the pole of inaccessibility and the reference
point, if the label fits with `inner_padding` (0.2 em) to spare; `placement.internal`
(`auto`, `prefer`, `allow`, `never`) decides when ([shapes](../tutorials/shapes.md#internal-labels)).

The label of an **area** has its own candidates
([area anchors](../tutorials/shapes.md#area-anchors), spec §6.5): places spread over the
part of the polygon it fits in, the one with the most room around the label first, and, for
a slanted polygon, the same turned along its main axis (`placement.area_rotation`, at most
45° by default). It gets positions beside a point only when it fits nowhere inside
(ADR placement/areas).

The label of a **line** goes along it ([edge labels](../tutorials/node-link.md#edge-labels),
spec §6.5a): at up to nine places from end to end, the middle first, above or below the
line (`top` and `bottom` of `position_order`) or on it (`placement.internal`; `auto`: on a
line at least as wide as the label's font size), turned to the direction of the stretch
under it (`placement.line_rotation`, 90° by default; steep stretches read upwards). Stretches that bend by more than the
label's height are left out, and so are places beside a corner the line comes back
through. These candidates are `internal` ones; a label without any stands beside a dot
halfway along the line, or is omitted with `placement.line_fallback: none`
(ADR placement/lines).

**`distant`** — away from the mark, with a leader: `distant_rings` (4) rings between
`min_distance` (1.5 em) and `max_distance` (4 em; per [aggressiveness](#aggressiveness)),
in `distant_directions` (16) directions
(or the leader style's angles); the `k_distant` (24) cheapest are
kept ([leaders](../tutorials/leaders.md)). An item that finds no free place among them
searches further, for its full label only: the ladder's `distant:f` step tries half as
many rings (2) beyond `max_distance`, up to f times as far, and with `distant_refine` (0 by default) the
item first tries the directions in between, in that many passes of ever finer directions.
Only these items pay for the wider search
([ADR placement/leader-search](../adr/placement/leader-search.md)). On a
[region map](regions.md), free-space seeds
add the places farthest from every region, in open space (`free_space_seeds`: `"auto"`
by default, `true` for every problem, `false` never).

**`boundary`** — in the canvas margins along `placement.boundary.sides`, stacked or
spread, with leaders. A side's labels form one column, aligned toward the picture; after
the search, items without a label join it while it stays feasible.

A candidate that violates a hard constraint on its own (a hard class, the canvas edge, its
own mark) is infeasible; one far more expensive than the item's best (`prune_factor`, 4) is
dropped.

## Costs

A candidate's cost is a sum of terms, each weighted in `weights`:

| Term | Weight (default) | |
|---|---|---|
| obstacles | `avoid.label` weights | covered area of each soft class in em² (font size²): what the label hides, whatever its size |
| leader | `leader` (1.0), `leader_length` (0.25 per em), `bends` (0.3 per bend), `avoid.leader` (per em of leader over a class) | any leader; long, bent leaders and those over soft classes more |
| position | `position` (0.6) | rank of the position in `position_order` / number of positions |
| distance | `distance` (0.3) | gap between label and mark, in em |
| shape | `shape` (0.5) | wrapped lines, alternatives, truncation, shrinking |
| edge | `edge` (0.2) | proximity to the label area's edge (1 at the edge, 0 at ≥ 1 em) |
| ambiguity | `ambiguity` (1.0) | the label is closer to another item's shape than to its own |
| contrast | `contrast` (0.5) | with raster backgrounds: how much the backdrop's luma varies under the label (4 × its variance, per em²): 1 per em² for a label half on black and half on white |
| stability | `stability` (1.0) | displacement from the `warm_start` box: 1 per em up to 1 em, then 1/4 per em up to 5 em |
| lookahead | `lookahead` (0.3), `starve` (2.0) | how many candidates of unplaced items the choice would take away |

If you make `labels` or `leaders` soft, their overlaps are costed the same way. With
`output.cost_breakdown`, the result reports each placed label's cost per term.

## The degradation ladder

`degrade` lists what to try, in order, for an item with no usable candidate:

| Step | |
|---|---|
| `alternatives` | the label's `alternatives` (shorter texts), in order |
| `wrap` | the text in 2 to `degrade_options.wrap_max_lines` (3) balanced lines, broken between words, none narrower than 1.5 em |
| `truncate` | the text truncated as the label's `truncate` says |
| `distant` | distant candidates with leaders, even if `distant` is not in `models` |
| `distant:f` | for an item still without a place: distant candidates of its full label on rings beyond `max_distance`, up to f × `max_distance` (f > 1) |
| `boundary` | boundary labels in the margins |
| `evict_lower` | remove conflicting placed labels of strictly lower priority, and queue them again |
| `shrink:f` | the font scaled by f, f², … down to `degrade_options.min_scale` (0.7) |
| `omit` | give up: the label is reported with its reason |

The default ladder is `["alternatives", "wrap", "distant", "distant:2", "evict_lower",
"omit"]`; the [aggressiveness](#aggressiveness) `low` drops `distant` and `distant:2`. No
level adds `shrink`: smaller type is yours to ask for. Each step adds to the label's shape cost, so a degraded label wins only when
nothing better is free. The result lists the steps tried per label
(`degrade_steps`) and counts degraded labels per kind (`stats.degraded`).

`boundary` is not in the default ladder: a label that fits nowhere near its point would get
a leader across half the picture. Add it where margin labels are intended, or use the
`boundary` model, as the `illustration` preset does. Shorten the ladder to forbid what your
output cannot show: without `shrink` (as in every default ladder), all labels keep their size; with `["omit"]` alone,
each label is placed as specified or omitted.

## Aggressiveness

`placement.aggressiveness` sets how hard the engine tries to place every label, in three
levels. Each level is a set of defaults for five options; a preset or the problem that sets
one of them overrides it ([defaults](../reference/defaults.md#aggressiveness)). No level
changes the type size:

| | `low` | `medium` (default) | `high` |
|---|---|---|---|
| ladder (`degrade`) | alternatives, wrap, evict_lower, omit | alternatives, wrap, distant, distant:2, evict_lower, omit | as `medium` |
| distant labels within (`placement.max_distance`) | 2.5 em | 4 em (8 em by the ladder) | 4 em (8 em by the ladder) |
| fan labels (`placement.fan`) | off | auto | auto |
| finer leader directions (`placement.distant_refine`) | 0 | 0 | 1 pass |
| label margin (`defaults.margin`) | 0.3 em (0.6 em between labels) | 0.2 em (0.4 em) | 0.1 em (0.2 em) |

`medium` uses every means that keeps a label clear of what it may not cover and nearer to
its own mark than to any other at its size: leaders from the ladder, up to 8 em long where
no place within 4 em is free, and fan columns. `high` packs the labels closer and searches
finer directions for leaders: it places the most labels, and the busiest pictures. `low` places a
label next to its mark, or on a short leader where the models ask for distant labels, with
more room around it; the `illustration` preset's margin columns keep their leaders at every
level.

On 49 static problems of the [test suite](../project/test-suite.md) (those that finish
within the time guard), `high` places 7.5 % more readable labels than `medium` with 10 %
more clutter (the outline length of the labels and leaders per canvas pixel); on 55
problems `low` places 24 % fewer labels than `medium` with 24 % less clutter and 89 % fewer
leaders. The labels `medium` leaves out need a gap of less than 0.4 em or a leader in a
direction between the ones it tries; those `low` leaves out a leader from the ladder or a
gap of less than 0.6 em ([ADR placement/aggressiveness](../adr/placement/aggressiveness.md)).

## Fan labels

Where anchors crowd — the ends of a bundle of lines, a cluster of points — there is seldom
room for each label next to its mark. After the search, the engine therefore stacks a
crowd's labels in a **column** beside it, in the crowd's order, each on its own leader
fanning out of the crowd (`model: "fan"` in the result). The column stands on a side the
items' `position_order` allows; its leaders follow the leader style and keep every hard
rule.

With `placement.fan: "auto"` (default; `"off"` with aggressiveness `low`), a crowd gets a
column only if the search left some of its items unlabeled and the column places more
labels; `"always"` gives every crowd of two or more items a column, `"off"` none. In a
crowd surrounded by other marks, the leaders would cross those marks, and no column forms.
The `angles` leader style, whose leaders keep to their rays, gets no columns, nor do items
that may not have leaders. A label the search shrank to fit beside its mark stands in the
column at its full size, unless only the shrunk size fits there; boundary columns do the
same ([ADR placement/columns](../adr/placement/columns.md)).

How the solver picks one candidate per item: [the solver](solver.md).
