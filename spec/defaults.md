# Defaults

This table is **data**. `tools/codegen.mjs` parses the rows between the
`defaults:begin` and `defaults:end` markers, and those of the
[aggressiveness](#aggressiveness) table between `aggressiveness:begin` and
`aggressiveness:end`, and generates the constants used by the
Rust (`rust/crates/la-core/src/generated/spec_data.rs`) and TypeScript
(`ts/packages/core/src/generated/spec-data.ts`) implementations. Never copy a value by
hand: edit these tables and run `node tools/codegen.mjs`. CI fails if the generated files
are stale. (The documentation's Defaults page shows this file from here on.)

<!-- --8<-- [start:page] -->

* **Key** is a dotted path into the problem. `obstacles.raster.*`, `obstacles.svg.*` and
  `obstacles.vector.*` are defaults for every source/layer object.
* **Default** is a JSON literal. Lengths may carry units (`em` = the label's font size).
  An object default for a map (`avoid.label`, ...) is merged key by key with the user's
  map; the key `"*"` is the weight of classes the map does not list.
* Merge order: this table ← the column of `placement.aggressiveness`
  ([below](#aggressiveness)) ← the preset ← the problem. Objects
  merge recursively, arrays and scalars replace.

<!-- defaults:begin -->
| Key | Default | Rule | Description |
|---|---|---|---|
| `canvas.padding` | `4` | length ≥ 0 | Keep labels this far inside the canvas (or `canvas.region`). |
| `canvas.allow_outside` | `false` | bool | Allow labels outside the canvas; disables the `canvas_edge` class. |
| `canvas.overscan` | `null` | length ≥ 0 or null | A length makes the canvas a window on a larger drawing, for views that pan and zoom (spec §2.3): labels are placed this far beyond every edge as on the canvas, may cross the edges, where the host cuts them, and stay inside `canvas.region` when one is given. |
| `canvas.region` | `null` | rect or null | Rectangle labels must stay inside; leaders may leave it. In a window (`canvas.overscan`) the bounds of the whole drawing, which may reach beyond the canvas. |
| `canvas.background` | `"#ffffff"` | #rrggbb | Colour of the canvas where no raster lies: the backdrop of labels there (`contrast` cost term). |
| `y_axis` | `"down"` | down \| up | `up` flips input y: y_px = canvas.height − y (after `transform`). |
| `transform` | `null` | 6 numbers or null | Affine data→pixel map `[a,b,c,d,e,f]`. |
| `preset` | `"auto"` | enum | Bundle of defaults: `auto`, `scatter`, `map`, `graph`, `illustration` or `none`. |
| `defaults.font.family` | `"default"` | string | `default` = bundled Noto Sans (Latin/Greek/Cyrillic). |
| `defaults.font.size` | `12` | > 0 | Font size in px. |
| `defaults.font.weight` | `400` | 1–1000 | Nearest available weight is used (bundled: 400, 700). |
| `defaults.font.style` | `"normal"` | normal \| italic | Bundled font has no italic; italic falls back to upright. |
| `defaults.font.line_height` | `1.2` | > 0 | Line pitch in em for wrapped text. |
| `defaults.padding` | `"0.15em"` | length ≥ 0 | Label box inflation (part of the reported box). |
| `defaults.margin` | `"0.2em"` | length ≥ 0 | Space a label keeps from other items' marks while `avoid.label.items` is hard (spec §4.4): not from its own mark (`placement.offset`), never more than another mark keeps from the own mark's box, half for warm-start candidates; also the least space from other labels. 0.3 em with `placement.aggressiveness` `low`, 0.1 em with `high`. |
| `defaults.spacing` | `null` | length ≥ 0 or null | Space a label keeps from other labels and their stubs while `avoid.label.labels` is hard (the larger of the two labels' spacings, each at least its margin; spec §4.4); `null`: twice the margin (0.4 em), so that with the padding their letters stand farther apart than the lines of one label. Half for warm-start candidates. |
| `defaults.side_margin` | `"0.5em"` | length ≥ 0 | With `placement.own_nearest`: how much nearer its own mark a label without a stub is than another point's mark that lies more squarely beside one of its sides than its own, where that point's own label would go (spec §4.4): the full side margin for a mark straight across a side when the own mark is on a corner's diagonal, the margin when the own mark is as squarely beside the label, and never less than the margin. Half for warm-start candidates. |
| `defaults.mark` | `{"shape":"circle","r":2}` | mark | Mark of point anchors without `anchor.mark`. |
| `defaults.wrap` | `null` | wrap or null | No wrap settings: single line; the `wrap` ladder step may still try 2–3 lines. |
| `defaults.truncate` | `"none"` | none \| end \| middle | Truncation when wrapped text exceeds `max_lines`. |
| `defaults.align` | `"center"` | start \| center \| end | How the lines of a text label align in its box (spec §5.1): centered, flush left (`start`) or flush right (`end`); `label.align` sets it per label. |
| `text.shaping` | `"auto"` | auto \| simple \| full | `simple` is identical in every implementation. |
| `placement.aggressiveness` | `"medium"` | low \| medium \| high | How hard the engine tries to place every label (spec §2.4): sets the defaults of `degrade`, `placement.max_distance`, `placement.fan`, `placement.distant_refine` and `defaults.margin` ([below](#aggressiveness)); never the type size. `high`: less room around every label and a finer search for leaders; `medium`: distant labels stay within 4 em unless none is free there; `low`: no leaders but short ones of the models, more room around every label. |
| `placement.models` | `["adjacent","slider","distant"]` | list | Candidate models. Preset `auto` adds `distant` only when crowded. |
| `placement.position_order` | `"perceptual"` | enum or list | perceptual = top, right, bottom, left, top-right, bottom-right, top-left, bottom-left. A list also keeps distant labels on its sides (spec §6.4). |
| `placement.offset` | `1` | length ≥ 0 | Gap between the (inflated) mark and an adjacent label. |
| `placement.max_distance` | `"4em"` | length ≥ 0 | Largest anchor–label distance of distant labels, except those of the ladder's `distant:f` steps, which go up to f times as far. 2.5 em with `placement.aggressiveness` `low`. |
| `placement.min_distance` | `"1.5em"` | length ≥ 0 | Innermost ring of distant candidates (at most `max_distance`). |
| `placement.slider_per_quadrant` | `4` | int 0…1000 | Slider samples between two fixed positions. |
| `placement.distant_rings` | `4` | int 1…100 | Rings between `min_distance` and `max_distance`. |
| `placement.distant_directions` | `16` | int 4…3600 | Directions per ring for `straight` leaders. |
| `placement.distant_refine` | `0` | int 0…4 | Passes of a finer search for an item that the ladder's `distant` step leaves without a place: each tries the directions between those tried so far, for the item's full label (`straight` and `curved` leaders; spec §6.4). The ladder's `distant:f` steps take these directions too. 1 with `placement.aggressiveness` `high`. |
| `placement.free_space_seeds` | `"auto"` | auto \| true \| false | Free-space seeds (spec §4.7): distant candidates at the local maxima of the distance transform, the places farthest from what labels may not cover. `auto`: only on a region map (spec §4.8), where they lie in open space; `true`: always; `false`: never. |
| `placement.internal` | `"auto"` | auto \| prefer \| allow \| never | auto = prefer for rect/ellipse/polygon/path marks and areas, allow for circles; on a line: a text label goes on a line at least as wide as its font size. |
| `placement.inner_padding` | `"0.2em"` | length ≥ 0 | Clearance of internal labels from the shape boundary. |
| `placement.internal_circle_ratio` | `1.5` | ≥ 0 | Circles get internal candidates when r ≥ ratio × label height. |
| `placement.area_rotation` | `45` | 0–90 degrees | The label of an area anchor may be turned along the polygon's main axis, by this angle at most (spec §6.5), where it has more room than a horizontal one; `0`: always horizontal. Hosts draw a turned label rotated by the placement's `rotation` about the center of its `box`. |
| `placement.area_fallback` | `"point"` | point \| none | An area anchor whose label fits nowhere inside the polygon (spec §6.5): `point` makes it a point at the pole of inaccessibility, with labels beside it and on leaders; `none` leaves it without a label. Per item: `items[].placement.area_fallback`. |
| `placement.line_rotation` | `90` | 0–90 degrees | The label of a line anchor is turned along the line where the line is at most this far from the horizontal, and upright on steeper stretches (spec §6.5a); `0`: always upright. Hosts draw a turned label rotated by the placement's `rotation` about the center of its `box`. |
| `placement.line_fallback` | `"point"` | point \| none | A line anchor whose label has no place along the line (spec §6.5a): `point` makes it a point halfway along the line, with labels beside it and on leaders; `none` leaves it without a label. Per item: `items[].placement.line_fallback`. |
| `placement.prune_factor` | `4` | ≥ 1 | Drop candidates whose static cost exceeds factor × the item's best (+ 1). |
| `placement.boundary.sides` | `["right","left"]` | list | Canvas sides used by the boundary model. |
| `placement.boundary.align` | `"stack"` | stack \| spread | stack: as close to the anchors as possible; spread: evenly distributed. |
| `placement.boundary.gap` | `2` | length ≥ 0 | Gap between stacked boundary labels. |
| `placement.boundary.margin` | `4` | length ≥ 0 | Distance of boundary labels from the canvas (region) edge. |
| `placement.fan` | `"auto"` | auto \| always \| off | Fan labels (spec §6.8): a crowd's labels stacked in a column beside it with fanning leaders. `auto`: crowds of items left without a label, when that places more labels; `always`: every crowd of two or more items. `off` with `placement.aggressiveness` `low`. |
| `placement.own_nearest` | `true` | true \| items \| false | A label without a distant leader comes no closer to another item's mark, or to an unlabeled point it does not hide, than to its own, and without a stub it is nearer to its own by its margin (at most by the distance between the two marks; marks it may not cover; marks of less important items it may cover (`lower_items`) but does not hide, each where some fixed position beside the mark keeps clear of them; and unlabeled points, by the margin where some fixed or slider position beside the mark keeps clear of them, else without it — on a leader where no place beside the mark is nearer to it — and not in a dense field of them; spec §4.4). `"items"`: other items' marks only. |
| `placement.stubs` | `"off"` | off \| auto | Stubs (spec §6.9): with `auto`, a label next to its mark that another item's mark comes within `stub_reach` of stands `stub_length` farther out, joined to its mark by a short leader at a right angle to its side (`leader.stub`; in the middle of a left or right side), where that is feasible; such a crowded label without a stub costs as much as a leader (`w_leader`). |
| `placement.stub_length` | `"0.5em"` | length ≥ 0 | How much farther out a label with a stub stands than an adjacent one. |
| `placement.stub_reach` | `"0.75em"` | length ≥ 0 | A label is ambiguous where another item's mark comes closer than this to its adjacent box. |
| `placement.max_foreign` | `0.25` | 0–1 | On a region map (spec §4.8), the largest share of a label that names a region by where it lies — an area item's (internal ones aside), or one on a leader — that may lie in other items' regions: a name stays mostly in its own country or in open space, smaller, on a leader into the sea, or left out rather than misplaced. 1: no limit (`weights.foreign` decides). |
| `leaders.style` | `"straight"` | enum | straight \| angles \| orthogonal \| elbow \| curved. |
| `leaders.angles` | `[0,45,90,135,180,225,270,315]` | list of degrees | 0 = right, 90 = up. Used by `angles` and the first segment of `elbow`. |
| `leaders.port` | `"nearest"` | nearest \| side-center \| baseline | Where the leader meets the label. |
| `leaders.attach` | `"auto"` | auto \| boundary \| center \| tip | auto = boundary, tip for icon marks. `center` and `tip`: the mark's reference point (the tip of an icon); the leader then crosses its own mark. |
| `leaders.min_length` | `6` | length ≥ 0 | Shortest leader of a distant label: a place that would need a shorter one is not used. |
| `leaders.max_length` | `"10em"` | length ≥ 0 | Longest leader. |
| `leaders.anchor_gap` | `1.5` | length ≥ 0 | Leaders stop this far from the mark boundary. |
| `leaders.clearance` | `"0.4em"` | length ≥ 0 | Distance leaders keep from other items' marks and from other leaders (spec §7). |
| `leaders.min_angle_between` | `10` | 0–90 degrees | Distant leaders starting within 1 em of each other must diverge at least this much. |
| `leaders.width` | `1` | ≥ 0 | Leader stroke width for collision tests. |
| `avoid.label` | `{"labels":"hard","items":"hard","text":"hard","canvas_edge":"hard","own_mark":"hard","ink":0.1,"*":1.0}` | map | Label box vs. classes. Key `own_mark`: the own-mark policy; key `lower_items`: the policy for the marks of items of lower priority key (default: that of `items`; when given and not hard, a label covering such a mark excludes that item's label, and with `placement.own_nearest` a label beside its mark hides such a mark entirely or keeps clear of it, where some fixed position beside the mark can; spec §4.4). |
| `avoid.leader` | `{"leaders":"hard","labels":"hard","items":"hard","ink":0.05,"*":0.2}` | map | Leader vs. classes (`leaders` = crossings and approaches closer than `leaders.clearance`, `items` = other marks within `leaders.clearance`; key `lower_items`: the policy for the marks of items of lower priority key, default that of `items`). |
| `priority.terms` | `[]` | list | No terms: score = explicit `item.priority`, else 0 (ties by `priority.ties`). |
| `priority.tiers` | `[]` | list | Tier rules `{where, tier}`, first match wins. |
| `priority.omission` | `"strict"` | strict \| prefix \| weighted | Omission semantics (spec §4.4). |
| `priority.coverage` | `null` | object or null | Keep ≥ `min_per_group` labels per group of `by`. |
| `priority.coverage.min_per_group` | `1` | int ≥ 1 | Used when `priority.coverage` is given. |
| `priority.ties` | `"input_order"` | enum | Deterministic tie-breaker. |
| `priority.band` | `0` | ≥ 0 | Scores within `band` form one equal-key band (0 = exact ties only). |
| `priority.budget.max_labels` | `null` | int or null | Cap on placed labels, by priority order. |
| `priority.budget.max_ink_fraction` | `null` | 0–1 or null | Cap on the canvas fraction covered by labels (in a window, `canvas.overscan`: the fraction of the working extent, spec §2.3). |
| `priority.focus` | `null` | point or null | Focus point of the `centrality` term (default: canvas center). |
| `priority.font_classes` | `[]` | list | Font sizes by priority: classes `{first, scale, weight}` over the total order (spec §9.4). |
| `priority.term.k` | `5` | int ≥ 1 | Neighbour count of `outlierness`. |
| `priority.term.weight` | `1` | number | Term weight. |
| `priority.term.normalize` | `"rank"` | rank \| minmax \| none | Normalization of a term across items. |
| `priority.term.transform` | `"none"` | enum | Applied to raw values before normalization. |
| `solver.strategy` | `"auto"` | auto \| greedy \| local | auto and local = greedy + local search; greedy skips the local search. |
| `solver.time_budget_ms` | `{"rust":100,"ts":250}` | > 0 | Per implementation. Converted to a deterministic iteration budget. |
| `solver.max_iterations` | `1000000000` | int ≥ 0 | Cap on local-search steps (places looked at), the same in every implementation; the default leaves the limit to `time_budget_ms`. |
| `solver.seed` | `0` | 0 – 2³²−1 | Seed of the PCG32 generator (`random` ties). |
| `solver.grid_cell` | `"auto"` | auto or > 0 | auto = clamp(min font size / 4, 1, 4) px. |
| `degrade` | `["alternatives","wrap","distant","distant:2","omit"]` | list | Degradation ladder (spec §10.1). With `placement.aggressiveness` `low` without `distant` and `distant:2`. No `shrink` step at any level: smaller type is the host's choice. No `boundary` step: margin labels need leaders across the picture; use the `boundary` model or step where they are intended. |
| `degrade_options.min_scale` | `0.7` | (0,1] | Smallest font scale of `shrink:f` steps (f, f², … ≥ min_scale), relative to the size before a smaller font class (spec §9.4). |
| `degrade_options.min_font_size` | `0` | ≥ 0 | Smallest font size of `shrink:f` steps, in px: a label with a text of this size or less keeps its size (spec §9.4). |
| `degrade_options.wrap_max_lines` | `3` | int 1…1000 | Line limit of the `wrap` step for labels without `max_lines`. |
| `weights.position` | `0.6` | ≥ 0 | × position rank / 8. |
| `weights.distance` | `0.3` | ≥ 0 | × gap between label and own shape, in em; for a label inside its area (spec §6.5): × the room it lacks to 1 em from the polygon's boundary, in em, plus its distance from the pole relative to the polygon's size. |
| `weights.leader` | `1.0` | ≥ 0 | Fixed cost of having a leader. |
| `weights.leader_length` | `0.25` | ≥ 0 | × leader length in em. |
| `weights.bends` | `0.3` | ≥ 0 | × number of leader bends. |
| `weights.shape` | `0.5` | ≥ 0 | × shape penalty (wrap, alternative, truncate, shrink, a turned area label). |
| `weights.edge` | `0.2` | ≥ 0 | × proximity to the edge of the label area (1 at the edge, 0 at ≥ 1 em); none where labels are not bounded (`canvas.allow_outside`, a window without a region). |
| `weights.ambiguity` | `1.0` | ≥ 0 | Label closer to another item's shape than to its own. |
| `weights.lookahead` | `0.3` | ≥ 0 | × Σ fraction of other unplaced items' candidates invalidated. |
| `weights.starve` | `2.0` | ≥ 0 | × number of unplaced items whose last candidates would be invalidated. |
| `weights.contrast` | `0.5` | ≥ 0 | × 4 · lightness variance of the raster backdrop under the label box, per em² (spec §8): a label half on black, half on white costs the weight per em² of its box. |
| `weights.straddle` | `0.5` | ≥ 0 | × 4 · Σ a_r · a_s / A over the pairs of regions under the label box, per em² (spec §4.8, §8): a label half in one region, half in another (or in open space) costs the weight per em² of its box, as one half on black and half on white does (`contrast`). |
| `weights.foreign` | `0.5` | ≥ 0 | × the area of the label box in regions other than its item's home, per em² (open space is free): a label in a neighbouring country costs the weight per em² of its box. |
| `weights.leader_borders` | `1.0` | ≥ 0 | × the region borders a leader crosses (spec §7): each costs as much as having a leader. |
| `weights.stability` | `1.0` | ≥ 0 | × displacement from `warm_start`: 1 per em up to 1 em, then 1/4 per em up to 5 em (at most 2 per label). |
| `obstacles.vector.r` | `2` | ≥ 0 | Radius of vector points. |
| `obstacles.vector.width` | `1` | ≥ 0 | Stroke width of vector polylines. |
| `obstacles.vector.region` | `null` | region or null | The layer's polygons, rects, circles and shapes on the region map (spec §4.8): `each`, `open`, `none` or a region name. |
| `obstacles.vector.fill_rule` | `"nonzero"` | nonzero \| evenodd | Fill rule of vector polygons. |
| `obstacles.svg.default_class` | `"ink"` | class or ignore | Class of drawn SVG elements no rule of `classes` matches. No effect without `classes`: the rules of every preset end with one that matches everything. |
| `obstacles.svg.auto_mark_items` | `false` | bool | Take item marks from SVG elements with the item's `svg_id`. |
| `obstacles.svg.regions` | `null` | selector, rules or null | Regions of the picture (spec §4.8): every element a selector matches is a region; labels keep inside one region, leaders cross few borders. |
| `obstacles.svg.tolerance` | `0.25` | > 0 | Curve flattening tolerance (px). |
| `obstacles.raster.mode` | `"ink"` | enum | ink \| alpha \| cost \| classmap \| saliency. |
| `obstacles.raster.class` | `"ink"` | class | Class produced by ink, alpha, cost and saliency modes. |
| `obstacles.raster.scale` | `1` | > 0 | Raster pixels per canvas pixel. |
| `obstacles.raster.offset` | `[0,0]` | point | Canvas position of the raster's top-left corner. |
| `obstacles.raster.ink.background` | `"auto"` | auto or #rrggbb | auto = most frequent border colour. |
| `obstacles.raster.ink.threshold` | `0.12` | ≥ 0 | OKLab distance above which a pixel is ink. |
| `obstacles.raster.ink.dilate` | `1` | int ≥ 0 | Dilation of the ink coverage, in grid cells. |
| `obstacles.raster.alpha.threshold` | `0.1` | 0–1 | Alpha above which a pixel is ink. |
| `obstacles.raster.cost.invert` | `false` | bool | false: dark = high cost. |
| `obstacles.raster.classmap_tolerance` | `0.08` | ≥ 0 | Max OKLab distance of a classmap match. |
| `obstacles.raster.unmatched` | `"ink"` | ink \| ignore | Class of non-background pixels no classmap colour matches. |
| `output.debug_svg` | `false` | bool | Emit the debug SVG overlay in `result.debug_svg`. |
| `output.cost_breakdown` | `false` | bool | Report per-term costs of placed labels. |
| `output.candidates` | `false` | bool | Report all candidates. |
| `output.item_shape` | `false` | bool | Echo resolved item geometry. |
<!-- defaults:end -->

## Aggressiveness

`placement.aggressiveness` sets how hard the engine tries to place every label. Each level
is a column of defaults for the options below, merged between this table and the preset
(spec §2.4): a preset or the problem that sets one of these options overrides the level.
`medium` (default) is the Default column above. `medium` and `high` use leaders from the
ladder and fan columns to keep a label clear of what it may not cover and nearer to its
own mark than to any other. Both keep distant labels within 4 em, and go up to 8 em for a
label that finds no place nearer (the ladder's `distant:2`).
`high` also leaves less room around every label (a margin of 0.1 em, so 0.2 em between
labels) and searches finer directions for leaders (`placement.distant_refine`). `low`
places a label next to its mark, or on a short leader where the models ask for distant
labels, with more room around it. No level changes the type size: `shrink` steps are the
host's to add.

<!-- aggressiveness:begin -->
| Key | `low` | `medium` | `high` |
|---|---|---|---|
| `degrade` | `["alternatives","wrap","omit"]` | `["alternatives","wrap","distant","distant:2","omit"]` | `["alternatives","wrap","distant","distant:2","omit"]` |
| `placement.max_distance` | `"2.5em"` | `"4em"` | `"4em"` |
| `placement.fan` | `"off"` | `"auto"` | `"auto"` |
| `placement.distant_refine` | `0` | `0` | `1` |
| `defaults.margin` | `"0.3em"` | `"0.2em"` | `"0.1em"` |
<!-- aggressiveness:end -->

## Notes

* **Time budget vs. determinism.** `solver.time_budget_ms` is converted into a fixed
  budget of local-search steps (`budget_ms × 10000` in Rust, `budget_ms × 4000` in
  TypeScript, both capped by `solver.max_iterations`), so a solve is deterministic for a
  given input and seed on every machine. Most problems need only a small part of it.
  Wall-clock guards (spec §10.1, §10.2) stop a solve on pathologically slow machines and set
  `stats.time_guard_hit`.
* **Hard vs. soft.** `"hard"` classes are filters: a candidate touching them is discarded.
  Numbers are soft weights per em² of covered area for labels (covered px² / em²) and per
  em of covered length for leaders (spec §8): a label hiding one em² of a class of weight
  1 costs as much as having a leader (`weights.leader`).
  `"ignore"` means no interaction.
* **Reserved classes:** `items` (all anchored marks), `labels` (placed labels), `leaders`
  (placed leaders), `canvas_edge`, `ink`, `text`. Everything else is a free string.
<!-- --8<-- [end:page] -->
