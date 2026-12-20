# Problem format

A problem is one JSON object (`problem.v1`, schema
[`problem.v1.json`](schemas.md)). Only `items` is required. Every option has a
[default](defaults.md), and a [preset](presets.md) sets several at once. The bindings build
the same object from Python keywords, the Java builder or plain JavaScript objects.

| Key | What it holds |
|---|---|
| `version` | `"1"` (optional) |
| [`canvas`](#canvas) | size, padding, label region; optional |
| [`y_axis`, `transform`](#coordinates) | how input coordinates map to canvas pixels |
| [`preset`](presets.md) | `auto` (default), `scatter`, `map`, `graph`, `illustration`, `none` |
| [`defaults`, `text`](#label-defaults-and-fonts) | label defaults: font, padding, margin, spacing, mark, wrap, truncate, align; text shaping |
| [`items`](#items) | what to label: anchor, label, attributes, priority |
| [`obstacles`](#obstacles) | what to avoid besides the items: vector layers, SVG, raster images |
| [`avoid`](../how-it-works/avoidance.md) | how hard to avoid each obstacle class, for labels and for leaders |
| [`placement`](../how-it-works/placement.md#candidate-models) | candidate models and their options |
| [`leaders`](../tutorials/leaders.md) | leader style and geometry |
| [`priority`](../tutorials/priority.md) | priority terms, tiers, coverage, omission mode, budget |
| [`solver`](../how-it-works/placement.md#the-solver) | strategy, time budget, seed, grid cell |
| [`degrade`, `degrade_options`](../how-it-works/placement.md#the-degradation-ladder) | the degradation ladder |
| [`weights`](../how-it-works/placement.md#costs) | weights of the cost terms |
| [`warm_start`](../tutorials/interactive-maps.md) | a previous result to stay close to; `pin: true` keeps its boxes exactly, `pin: "yield"` unless a more important label needs the place |
| [`output`](#output) | extras in the result: debug SVG, cost breakdown, candidates, item shapes |

## Lengths

A length is a number of pixels or a string with a unit:

| Unit | Example | Means |
|---|---|---|
| none, `px` | `3`, `"3px"` | pixels |
| `pt` | `"9pt"` | points: 1 pt = 4/3 px |
| `em` | `"0.5em"` | the font size of the label the length belongs to; outside a label (such as `canvas.padding`), the default font size |

An invalid unit is a validation error (`unit`).

## Coordinates

Output is always in **canvas pixels, origin top-left, y down**. Input coordinates are
mapped in two steps:

1. `transform` `[a, b, c, d, e, f]` (SVG matrix order): `x' = a·x + c·y + e`,
   `y' = b·x + d·y + f`;
2. with `y_axis: "up"`, `y'' = canvas.height − y'`.

The mapping applies to anchors, absolute polygons and paths, area polygons, the points of
lines, vector obstacles and `priority.focus`. Radii, widths, sizes and offsets are pixel
lengths and are never transformed. SVG and raster backgrounds are in canvas pixels
already.

```json
{
  "canvas": { "width": 400, "height": 300 },
  "transform": [40, 0, 0, 30, 0, 0],
  "y_axis": "up",
  "items": [
    { "id": "v1", "anchor": { "type": "point", "x": 1, "y": 1.5 }, "label": { "type": "text", "text": "(1, 1.5)" } }
  ]
}
```

Data point (1, 1.5) lands at canvas (40, 300 − 45) = (40, 255).

!!! note "Rect obstacles scale, rect marks do not"
    The `rects` of a vector layer (`[x, y, w, h]`) are geometry. Both corners are mapped,
    so their width and height scale with `transform`. Other sizes stay in pixels: a mark's
    `w`, `h` and radii, the radius of a layer's `points` and `circles`, and the `width` of
    its `polylines`. A host that zooms through `transform` multiplies those by the zoom
    factor itself.

Angles:

* mark rotations are degrees **clockwise** on screen, as in SVG;
* leader angles are degrees **counter-clockwise from +x** as seen on screen: 0 is right,
  90 is up.

## Canvas

```json
{
  "canvas": { "width": 800, "height": 600, "padding": 4, "region": [50, 20, 700, 540], "allow_outside": false }
}
```

| Key | |
|---|---|
| `width`, `height` | the canvas size in pixels |
| `padding` | keeps labels this far inside the canvas or `region`. The outside is the obstacle class `canvas_edge`, hard by default. Leaders may leave the region, not the canvas. |
| `region` | `[x, y, w, h]`: a sub-rectangle labels must stay in, such as a chart's plot area |
| `allow_outside` | `true` drops the `canvas_edge` class |
| `overscan` | a length: makes the canvas a **window** on a larger drawing, for a view that pans and zooms ([pan and zoom maps](../tutorials/interactive-maps.md)) |
| `background` | `"#rrggbb"`, default white: the colour of the canvas where no raster lies |

With `overscan`, labels are placed up to that far beyond the canvas, as on it. They cross
its edges, where you cut what you draw. So a label at the border keeps its place while the
view moves. Pass the points farther out than the overscan: those beyond it are marks only,
with reason `outside`. Pass areas and lines whole. `region` then gives the bounds of the
whole drawing, which may reach beyond the canvas, and labels stay inside them.

Labels avoid straddling the edge between the canvas `background` and a raster of another
lightness ([contrast borders](../tutorials/raster-backgrounds.md)).

Without `canvas`, the canvas is:

1. the first raster background's size, divided by its `scale`;
2. else the first SVG's viewport;
3. else nothing: the problem is **unbounded**. There is no canvas edge, and the working
   area is the bounding box of everything plus a margin.

## Items

```json
{
  "items": [
    {
      "id": "nbg",
      "anchor": { "type": "point", "x": 320, "y": 210, "mark": { "shape": "circle", "r": 4 } },
      "label": { "type": "text", "text": "Nuremberg" },
      "attrs": { "pop": 518000, "region": "Franconia" },
      "priority": 518000
    }
  ]
}
```

| Key | |
|---|---|
| `id` | unique; default the index as a string (`"0"`, `"1"`, …) |
| `anchor` | `{"type": "point", "x", "y", "mark"}`, `{"type": "area", "polygon", "holes", "dot"}` or `{"type": "line", "points", "width", "dot"}` ([shapes, areas and lines](../tutorials/shapes.md)) |
| `label` | text, icon, box or composite ([labels](#labels)) |
| `attrs` | free data for priority terms and expressions |
| `priority`, `tier`, `required` | an explicit score; a tier; `required`: never omitted while a non-required label is placed |
| `group` | items with the same group share one label with fan leaders, for example coincident points |
| `keep_with` | all or none: a set name shared by the members, or a list of item ids |
| `svg_id` | the SVG element that draws the item (with `obstacles.svg.auto_mark_items`) |
| `region` | the item's home on the [region map](../how-it-works/avoidance.md#regions), when it is not the region under its anchor |
| `placement` | per-item `models`, `offset`, `internal`, `position_order` |

Placements in the result come in input order.

## Labels

### Text

Text is measured with the bundled Noto Sans (Latin, Greek, Cyrillic) or a font you supply.
The label box is the text block plus `padding` on every side.

```json
{
  "items": [
    {
      "anchor": { "type": "point", "x": 320, "y": 200 },
      "label": {
        "type": "text",
        "text": "org.example.very.long.ClassName",
        "alternatives": ["ClassName", "CN"],
        "wrap": { "max_width": "12em", "max_lines": 2 },
        "truncate": "middle",
        "font": { "size": 11, "weight": "bold" }
      }
    }
  ]
}
```

| Key | |
|---|---|
| `text` | the text. A line feed (`"Paris\n2.1M"`) breaks the line, and such a label keeps its lines: it is never rewrapped or truncated. |
| `alternatives` | shorter fallbacks, tried in order by the `alternatives` ladder step |
| `wrap` | `max_width` (a length) and `max_lines`; `balance` (default true) evens out the line lengths |
| `truncate` | for text that needs more than `max_lines`: `end` (`org.exa…`), `middle` (`org…Name`) or `none` (keep it all) |
| `width`, `height`, `lines` | the host's own measurement, for example in a browser; the engine then uses it instead of its own |
| `align` | how the lines of a label align: `center` (default, from `defaults.align`), `start` (flush left) or `end` (flush right) |
| `font` | the label's font, as in [`defaults.font`](#label-defaults-and-fonts) |

Wrapping breaks lines at spaces and after punctuation (`/ \ . _ - , ; : |`). It also breaks
at camelCase and acronym boundaries and between CJK characters. The result reports where
each line starts (`text.x_offsets`), so that you can draw the lines aligned.

### Icons and boxes

Icons and boxes have a fixed `width` × `height` and a `shape` for the collision test:
`rect`, `rounded:4`, `circle`, or `polygon` with a `polygon` silhouette.

### Composites

A composite lays out text, icon and box parts in a `row` (default) or a `column`. `gap`
sets the space between parts and `align` their alignment across the main axis. The
composite's `padding` surrounds the whole.

```json
{
  "items": [
    {
      "anchor": { "type": "point", "x": 300, "y": 150 },
      "label": {
        "type": "composite",
        "direction": "row",
        "gap": 3,
        "parts": [ { "type": "icon", "width": 12, "height": 12 }, { "type": "text", "text": "Server A" } ]
      }
    }
  ]
}
```

The result reports the box of each part (`parts`), so you can draw the icon and the text.

## Label defaults and fonts

`defaults` applies to every label that does not set its own values:

```json
{
  "defaults": {
    "font": { "family": "default", "size": 12, "weight": 400, "style": "normal", "line_height": 1.2 },
    "padding": "0.15em",
    "mark": { "shape": "circle", "r": 2 },
    "wrap": null,
    "truncate": "none",
    "align": "center"
  },
  "text": { "shaping": "auto" }
}
```

| Key | |
|---|---|
| `font.family` | `"default"` is the bundled Noto Sans, weights 400 and 700; italic falls back to upright |
| `font.file` | another font: a TTF or OTF path, or a `data:` URL; the nearest available weight is used |
| `padding` | added to the text block on every side; part of the label box |
| `margin` | the space a label keeps from other items' marks while `avoid.label.items` is hard |
| `spacing` | the space a label keeps from other labels while `avoid.label.labels` is hard; unset, twice the margin |
| `side_margin` | how much farther a label keeps from a mark squarely beside one of its sides ([nearer its own mark](../how-it-works/avoidance.md#nearer-its-own-mark)) |
| `mark` | the mark of an item that sets none |
| `wrap`, `truncate`, `align` | as for [text labels](#text) |
| `text.shaping` | `simple`: kerning only, identical in every implementation; `full`: HarfBuzz-compatible shaping in the Rust core, for complex scripts; `auto`: full for scripts that need it, where available |

A label touches its own mark at `placement.offset`. With the margin, each label therefore
sits clearly closer to its own mark than to anything else. From a mark closer than the
margin to its own, a label keeps only as much as that mark keeps from its own. So points
on top of each other can still be labeled.

Two labels keep the larger of their two spacings, at least the margin. With the padding,
the letters of two labels then stand farther apart than the lines of one label. So
neighbouring labels do not read as one. A label that keeps its place from a warm start
needs only half of margin and spacing.

The values are in the [defaults](defaults.md); the [aggressiveness](../how-it-works/placement.md#aggressiveness)
changes the margin.

## Obstacles

Everything to avoid besides the items is in `obstacles`. It is sorted into **classes**,
which [`avoid`](../how-it-works/avoidance.md) weighs.

```json
{
  "obstacles": {
    "vector": [
      { "class": "points", "points": [[120, 80], [130, 95]], "r": 2 },
      { "class": "lines", "polylines": [[[0, 300], [400, 120], [800, 90]]], "width": 1.5 },
      { "class": "legend", "rects": [[620, 40, 150, 46]] },
      { "class": "areas", "polygons": [[[10, 10], [60, 10], [60, 50]]], "fill_rule": "nonzero" },
      { "class": "nodes", "circles": [[400, 300, 12]], "shapes": [ { "shape": "ellipse", "x": 500, "y": 200, "rx": 20, "ry": 8 } ] }
    ],
    "svg": { "path": "chart.svg", "classes": [ { "selector": "text", "class": "text" } ] },
    "raster": { "source": "map.png", "mode": "ink" }
  }
}
```

| Key | |
|---|---|
| `vector` | layers of one class each |
| `svg` | SVG markup (`source`) or a file (`path`), with class rules and the picture's [regions](../how-it-works/avoidance.md#regions) (`regions`) ([SVG charts](../tutorials/svg-background.md)) |
| `raster` | an image in one of five modes ([images](../tutorials/raster-backgrounds.md)): `source` is a path, a `data:` URL or base64; or `rgba` pixels |

A vector layer holds any of these:

| Key | Geometry |
|---|---|
| `points` | `[x, y]` discs of radius `r` (default 2) |
| `circles` | `[x, y, r]` |
| `rects` | `[x, y, w, h]` |
| `polygons` | point lists, filled by `fill_rule` |
| `polylines` | point lists, stroked with `width` (default 1) |
| `shapes` | any [mark](../tutorials/shapes.md), with `x` and `y` |
| `region` | puts the layer's geometry on the [region map](../how-it-works/avoidance.md#regions) |

`svg` and `raster` also take a list of sources. The host reads the files. Relative paths
resolve against the problem file in the CLI, and against the working directory in C and
Java. JavaScript reads files through `readFile`.

## Output

```json
{
  "output": { "debug_svg": true, "cost_breakdown": true, "candidates": false, "item_shape": false }
}
```

| Key | Adds to the result |
|---|---|
| `debug_svg` | the [debug overlay](../how-it-works/debugging.md#the-debug-overlay), with cost heatmaps, in `result.debug_svg` |
| `cost_breakdown` | each placed label's cost per term (`cost_breakdown`) |
| `candidates` | every generated candidate (box, model, cost, feasibility) in `result.candidates`; large |
| `item_shape` | each item's resolved geometry in canvas pixels (`item_shape`) |
