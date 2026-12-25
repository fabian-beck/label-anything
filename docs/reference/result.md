# Result format

A result (`result.v1`, schema [`result.v1.json`](schemas.md)) has one placement per item,
in input order, and statistics of the solve. All coordinates are canvas pixels, origin
top-left, y down.

## An example

This problem has two close points and a label that must move away from a hard obstacle,
the `legend` rectangle on the right. The fourth label cannot be placed at all: its item
allows only adjacent positions, and the ladder only tries alternatives.

```json
{
  "canvas": { "width": 300, "height": 120 },
  "obstacles": { "vector": [ { "class": "legend", "rects": [[200, 0, 100, 120]] } ] },
  "avoid": { "label": { "legend": "hard" } },
  "placement": { "models": ["adjacent", "distant"] },
  "degrade": ["alternatives", "omit"],
  "output": { "include": ["explanations"] },
  "items": [
    { "id": "a", "anchor": { "type": "point", "x": 60, "y": 60 }, "label": { "type": "text", "text": "Alpha" }, "priority": 3 },
    { "id": "b", "anchor": { "type": "point", "x": 64, "y": 63 }, "label": { "type": "text", "text": "Beta" }, "priority": 2 },
    { "id": "c", "anchor": { "type": "point", "x": 250, "y": 60 }, "label": { "type": "text", "text": "Leader" }, "priority": 1 },
    { "id": "d", "anchor": { "type": "point", "x": 270, "y": 30 }, "label": { "type": "text", "text": "Behind the legend" },
      "placement": { "models": ["adjacent"] } }
  ]
}
```

The result, with numbers rounded and `b` shortened:

```json
{
  "version": "1",
  "placements": [
    {
      "id": "a", "placed": true,
      "box": { "x": 21.108, "y": 52.2, "w": 35.892, "h": 15.6 }, "anchor": [60, 60],
      "anchor_side": "left", "model": "adjacent", "leader": null,
      "text": {
        "lines": ["Alpha"], "used": "original", "truncated": false,
        "baseline_offsets": [10.92], "line_widths": [32.292], "x_offset": 1.8,
        "x_offsets": [1.8], "align": "center",
        "font_size": 12, "font_family": "default", "font_weight": 400, "scale": 1
      },
      "cost": 0.417, "degrade_steps": [],
      "priority": { "tier": 0, "score": 3, "rank": 0 }
    },
    { "id": "b", "placed": true, "box": { "x": 67, "y": 56.856, "w": 29.232, "h": 12.288 }, "anchor_side": "right", "model": "adjacent" },
    {
      "id": "c", "placed": true,
      "box": { "x": 156.008, "y": 53.58, "w": 42.492, "h": 12.84 }, "anchor": [250, 60],
      "anchor_side": "distant", "model": "distant",
      "leader": { "points": [[246.5, 60], [198.5, 60]], "style": "straight", "port": [198.5, 60] },
      "priority": { "tier": 0, "score": 1, "rank": 2 }
    },
    {
      "id": "d", "placed": false,
      "reason": "no_feasible_candidate", "blocking": ["canvas_edge", "legend"], "blocked_by": [],
      "degrade_steps": ["alternatives", "omit"],
      "priority": { "tier": 0, "score": 0, "rank": 3 }
    }
  ],
  "stats": {
    "placed": 3, "total": 4, "placed_weighted": 0.83,
    "hard_violations": 0, "leader_crossings": 0, "priority_inversions": 0,
    "omission_order": ["d"],
    "runtime_ms": 1.5, "strategy_used": "local", "iterations": 3007,
    "candidates": 113, "grid": { "cell": 3, "cols": 100, "rows": 40, "classes": ["legend"] },
    "implementation": "rust/0.1.0"
  }
}
```

## Placements

| Field | |
|---|---|
| `id`, `placed` | the item, and whether its label is placed |
| `box` | the label box `{x, y, w, h}`: the collision box, including the label's padding. Text measured with the bundled fonts spans its lines' advance widths. Vertically it spans their ink, from the top of the first line's letters to the bottom of the last line's ([spec §5.2](gh:spec/spec.md#52-text-measurement)). |
| `rotation` | only for a label turned along an [area or a line](../tutorials/shapes.md): degrees clockwise on screen, from −90 to 90 (down to −100 along a steep line, read upwards). The rotation is about the center of `box`, which is the label before it is turned: draw the label in `box`, then rotate it. |
| `anchor` | `[x, y]`: the item's anchor in canvas px. For an area it is the pole of the polygon, for a line the point halfway along it. A result passed back as `warm_start` moves each box with its anchor. |
| `anchor_side` | `top`, `right`, `bottom`, `left`, `top-right`, `bottom-right`, `top-left`, `bottom-left`; `internal`, `distant`, `boundary` or `fan` |
| `model` | the candidate model: `adjacent`, `slider`, `internal`, `distant`, `boundary`, or `fan` for a label in a crowd's column ([fan labels](placement.md#fan-labels)) |
| `text` | the text as placed; [below](#text) |
| `parts` | for composite labels: each part's `type` and `box`, and the [`text`](#text) of a text part: in its own font, with offsets from the part's `box` |
| `leader` | `null`, or the leader; [below](#leader) |
| `leaders`, `members` | for group labels: one leader per member of a distant one (`leader` is the first of them), and the member ids |
| `cost`, `cost_breakdown` | the label's final cost; its cost per term with `cost_breakdown` in `output.include` |
| `degrade_steps` | the ladder steps tried for it ([the degradation ladder](placement.md#the-degradation-ladder)) |
| `priority` | `tier`, `score`, `rank` (0 = first in the priority order), `required`, `reserved` (lifted by coverage), `terms`, `font_class` (the item's font class, [priority](../tutorials/priority.md)) |
| `reason` | for an omitted item: why ([below](#reasons)) |
| `blocking` | for an omitted item, with `explanations` in `output.include`: the hard classes that rejected its candidates. `regions` means too much of the label lay in [other regions](avoidance.md#what-regions-change). Empty with `no_feasible_candidate`: the label fits nowhere inside its area or along its line. |
| `blocked_by` | for an omitted item, with `explanations` in `output.include`: the placed labels in its way ([priority](../tutorials/priority.md#reading-the-explanations)) |
| `displacement` | with `warm_start`: the distance moved from the previous box |
| `item_shape` | with `item_shape` in `output.include`: the resolved mark geometry |

### Reasons

The `reason` of an omitted item:

| `reason` | meaning |
|---|---|
| `omitted_by_priority` | placed labels or leaders block its candidates (of higher or equal priority in `strict` mode), or `prefix` or `max_labels` cut it |
| `no_feasible_candidate` | every candidate violates a hard constraint by itself: the canvas edge, a hard obstacle class, its own mark, another item's mark or the margin around it |
| `budget_exhausted` | the solve was cancelled before the item was reached, or hit its time guard while the item had no free normal position |
| `keep_with` | another member of its all-or-none set could not be placed |
| `grouped` | it shares a group label with other items (`item.group`) |
| `outside` | in a window (`canvas.overscan`), the point lies beyond the overscan: its mark counts, but it gets no label ([pan and zoom maps](../tutorials/interactive-maps.md#the-view-is-a-window)) |
| `no_label` | its text is blank: it is an unlabeled point, and the statistics leave it out ([text](problem.md#text)) |

A place that a placed label blocks may break a hard constraint as well. A solve looks no
further there, so `omitted_by_priority` can also stand for a label that had no place anyway;
with `explanations` in `output.include` the two are told apart.

### Text

| Field | |
|---|---|
| `lines` | the lines as placed: wrapped, truncated or an alternative |
| `used` | `original`, `alternative:i`, `truncated` or `group` |
| `baseline_offsets` | the y of each baseline, relative to `box.y` |
| `x_offsets` | the x where each line starts, relative to `box.x`: the lines aligned per `align` |
| `align` | `center`, `start` or `end` |
| `x_offset` | the left edge of the text block: the padding |
| `line_widths` | the width of each line |
| `font_size`, `font_family`, `font_weight` | the font as placed, the family as the problem names it |
| `font_style` | `italic`, only of an italic text |
| `scale` | below 1 when the label was shrunk |

### Leader

| Field | |
|---|---|
| `points` | the polyline from the item to the label |
| `style` | the leader style |
| `port` | where the leader meets the label |
| `underline` | for `port: baseline`: the line under the text |
| `curve` | Bézier control points, for the `curved` style |
| `stub` | `true` for the short leader of an adjacent or slider label in a crowd, at a right angle to its side ([leaders](../tutorials/leaders.md)) |

## Drawing a label

For a text label:

1. Draw each line `text.lines[i]` at `(box.x + text.x_offsets[i], box.y + text.baseline_offsets[i])`,
   left-aligned on the baseline, in the label's font at `text.font_size`. The offsets
   already align the lines. Only the lines of a text whose `width` and `height` you gave all
   start at the padding.
2. Turn a label with a `rotation` about the center of its `box`, in SVG with
   `transform="rotate(r cx cy)"`.
3. Draw the leader as a polyline through `leader.points`. It is not turned.

A composite label has `parts` instead of `text`: draw each text part the same way, from its
own `box` and `text`, and the icons and boxes into theirs.

Take the baselines from the result: the box fits the letters, so a baseline at the font's
ascent below its top would be too low. Drawing the `box` is optional; a halo behind the
text usually looks better.

## Statistics

| Field | |
|---|---|
| `placed`, `total` | labels placed; items with a label |
| `placed_weighted` | the placed fraction weighted by rank: 1 is everything, and the top of the order counts more |
| `required_placed` | whether every `required` item is placed |
| `hard_violations`, `leader_crossings` | counted by an independent check. Both are 0; leaders cross only if you make crossings soft. |
| `priority_inversions` | omitted items that would fit next to the more important labels; 0 in `strict` and `prefix` mode |
| `omission_order` | the omitted ids, lowest priority first |
| `runtime_ms`, `phases_ms` | wall-clock time, in all and per phase (`prepare`, `candidates`, `greedy`, `local`, `verify`) |
| `strategy_used`, `iterations` | what the [solver](placement.md#the-solver) did; `iterations` counts the steps of the local search |
| `time_guard_hit` | the wall-clock guard stopped a phase |
| `cancelled` | the host cancelled the solve |
| `candidates` | the number of candidates generated |
| `total_cost` | the sum of the placed labels' costs |
| `degraded` | placed labels per degradation kind: `wrapped`, `alternative`, `truncated`, `shrunk`, `distant`, `boundary` |
| `flicker` | with `warm_start`: labels `moved`, `added`, `removed`, and the `mean_displacement` |
| `pinned` | with `warm_start.pin`: the labels held at their box |
| `grid` | the coverage grid: `cell` size, `cols`, `rows`, and the obstacle `classes` that occur |
| `implementation` | engine and version: `rust/0.1.0` (native), `wasm/0.1.0` (the Rust core as WebAssembly) or `ts/0.1.0` |

## Other fields

| Field | |
|---|---|
| `warnings` | validation warnings, such as `unknown_class` ([codes](errors.md#warning-codes)) |
| `debug_svg` | with `output.debug_svg`: the [debug overlay](../tutorials/debugging.md#the-debug-overlay) |
| `candidates` | with `candidates` in `output.include`: every generated candidate |
