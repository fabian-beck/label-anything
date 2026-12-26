# Result format

A result is one JSON object with one placement per item, in input order. All coordinates are
canvas pixels, origin top left, y down. Here one label is beside its point, one on a leader
and one omitted (shortened):

```json
{
  "version": "1",
  "placements": [
    { "id": "a", "placed": true,
      "model": "adjacent", "anchor_side": "top", "anchor": [60, 60],
      "box": { "x": 42.05, "y": 41.4, "w": 35.89, "h": 15.6 },
      "text": { "lines": ["Alpha"], "used": "original", "truncated": false,
                "font_family": "default", "font_size": 12, "font_weight": 400,
                "scale": 1, "align": "center", "line_widths": [32.29],
                "x_offset": 1.8, "x_offsets": [1.8], "baseline_offsets": [10.92] },
      "leader": null },
    { "id": "b", "placed": true,
      "model": "distant", "anchor_side": "distant", "anchor": [250, 60],
      "box": { "x": 169.27, "y": 53.86, "w": 29.23, "h": 12.29 },
      "leader": { "style": "straight", "port": [198.5, 60],
                  "points": [[246.5, 60], [198.5, 60]] } },
    { "id": "c", "placed": false, "reason": "no_feasible_candidate" }
  ],
  "stats": {
    "placed": 2, "total": 3, "omission_order": ["c"], "runtime_ms": 1.2,
    "hard_violations": 0, "leader_crossings": 0, "priority_inversions": 0
  }
}
```

| Key | Contents |
|---|---|
| [`placements`](#placements) | one placement per item |
| [`stats`](#statistics) | statistics of the solve |
| `warnings` | [validation warnings](errors.md#warning-codes), if there are any |
| `debug_svg`, `candidates` | only on request ([output](problem.md#output)) |
| `version` | `"1"` |

## Drawing a label

1. Draw each line `text.lines[i]` with its left end at `box.x + text.x_offsets[i]` and its
   baseline at `box.y + text.baseline_offsets[i]`, in the label's font at `text.font_size`.
2. Draw a line through `leader.points`, if there is a leader.
3. If there is a `rotation`, turn the text by it, clockwise about the center of `box`.
4. If there is a `dot`, draw a dot at `anchor`.

Take the baselines from the result: the box fits the letters, not the full line height. Over
a busy background, a halo around the text looks better than the box.

A composite label has `parts` instead of `text`. Draw each text in them the same way, from its
own `box` and `text`.

## Placements

| Field | Meaning |
|---|---|
| `id`, `placed` | the item, and whether its label is placed |
| `box` | the label box `{x, y, w, h}`, including the padding |
| `rotation` | only for a label turned along its [area or line](../tutorials/shapes.md): degrees, clockwise about the center of `box`, which is the box before turning |
| `anchor` | the item's anchor `[x, y]`; for an area the point farthest from its outline, for a line the point halfway along it. A label on a leader or beside the dot of an [area around smaller ones](../tutorials/shapes.md#area-anchors) has the point farthest from them too |
| `dot` | `true` where the label belongs to a dot at `anchor` that you should draw: for an [area](../tutorials/shapes.md#area-anchors) too small to see, or a line without a label along it |
| `model` | the [kind of place](placement.md#candidate-models): `adjacent`, `slider`, `internal`, `distant` or `boundary`; `fan` for a [fan label](placement.md#fan-labels) |
| `anchor_side` | the side of the mark: `top`, `right`, `bottom`, `left`, `top-right`, `bottom-right`, `top-left` or `bottom-left`; else as `model` |
| `text` | the [text as placed](#text) |
| `parts` | for composites: the `type` and `box` of each part, and the [`text`](#text) of a text part |
| `leader` | the [leader](#leader) or `null` |
| `leaders`, `members` | for a `group`: one leader per member of a distant label, and the ids of the members |
| `cost` | the label's [cost](placement.md#costs) |
| `degrade_steps` | the [ladder](placement.md#the-degradation-ladder) steps tried for the item |
| `priority` | `rank` (0 is the most important), `tier`, `score` and the score's `terms`; `required`; `reserved` if [coverage](../tutorials/priority.md#more-ways-to-rank) lifted the item; `font_class` |
| `displacement` | with `warm_start`: how far the label moved, in px |
| `reason` | why an omitted item has no label, below |

An omitted label has only `id`, `placed`, `reason`, `priority` and `degrade_steps`.

With `output.include`, there are also `cost_breakdown` and `item_shape`, and for omitted
items `blocking` (the obstacle classes in the way, most frequent first) and `blocked_by` (the
ids of the placed labels in the way). If `blocking` is empty, the label does not fit into its
area or along its line.

### Reasons

| `reason` | Meaning |
|---|---|
| `omitted_by_priority` | labels of higher or equal priority take its places, or `prefix` or `max_labels` leave it out |
| `no_feasible_candidate` | it has no place, whatever the other labels: the canvas edge, hard obstacles or marks are in the way |
| `keep_with` | another label of its `keep_with` set has no place |
| `grouped` | it shares the label of its `group` |
| `no_label` | its [text](problem.md#text) is blank: it counts as an unlabeled point, not as an item without a label |
| `outside` | its point lies beyond the [overscan](../tutorials/interactive-maps.md#overscan) of a window |
| `budget_exhausted` | the solve was cancelled, or ran out of time, before the item had its turn |

Without `explanations` in `output.include`, `omitted_by_priority` can also stand for an item
that would have no place anyway.

### Text

| Field | Meaning |
|---|---|
| `lines` | the lines as placed |
| `used` | `original`, `alternative:0` (the index of the alternative), `truncated` or `group` |
| `truncated` | whether the text was shortened with an ellipsis |
| `x_offsets` | the left end of each line, from `box.x`; if you gave the size of the text, always the padding |
| `baseline_offsets` | the baseline of each line, from `box.y` |
| `line_widths` | the width of each line |
| `x_offset` | the left edge of the text, from `box.x`: the padding |
| `align` | `center`, `start` or `end` |
| `font_size`, `font_family`, `font_weight` | the font as placed |
| `font_style` | `italic`, only for an italic text |
| `scale` | less than 1 if the label was shrunk |

### Leader

| Field | Meaning |
|---|---|
| `points` | the line from the item to the label |
| `port` | the point where it meets the label |
| `style` | its style |
| `underline` | with `leaders.port: "baseline"`: the line under the text |
| `curve` | with the style `curved`: the start, control and end point of a quadratic Bézier curve |
| `stub` | `true` for a [stub](../tutorials/leaders.md#stubs-for-labels-in-a-crowd), which you may draw more lightly |

## Statistics

| Field | Meaning |
|---|---|
| `placed`, `total` | the number of labels, and of items that have a text to place |
| `placed_weighted` | the share of labels placed, where important ones count more |
| `required_placed` | whether every `required` item has its label |
| `omission_order` | the ids of the omitted items, least important first |
| `hard_violations`, `leader_crossings` | counted by a separate check after the solve. Both are 0, unless you allow leaders to cross. |
| `priority_inversions` | omitted items that would fit without less important labels. 0, unless labels are pinned (`warm_start.pin`). |
| `runtime_ms`, `phases_ms` | wall-clock time, in all and per phase |
| `strategy_used` | `local` if the [local search](placement.md#the-solver) ran, else `greedy` |
| `iterations` | the number of its steps |
| `time_guard_hit` | `true` if the solve ran out of time ([time budget](placement.md#the-time-budget)) |
| `cancelled` | `true` if the solve was cancelled |
| `candidates` | the number of places considered |
| `total_cost` | the sum of the costs of the labels |
| `degraded` | the number of labels that are `wrapped`, `alternative`, `truncated`, `shrunk`, `distant` or `boundary` |
| `flicker` | with `warm_start`: the number of labels `moved`, `added` and `removed`, and their `mean_displacement` |
| `pinned` | with `warm_start.pin`: the number of labels that kept their box |
| `grid` | the grid that measures coverage: `cell` size, `cols`, `rows` and the obstacle `classes` found |
| `implementation` | engine and version: `rust/0.1.0`, `wasm/0.1.0` or `ts/0.1.0` |
