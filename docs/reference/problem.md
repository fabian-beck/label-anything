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
| [`defaults`, `text`](#label-defaults-and-fonts) | label defaults: font, padding, margin, mark, wrap, align; text shaping |
| [`items`](#items) | what to label: anchor, label, attributes, priority |
| [`obstacles`](#obstacles) | what to avoid besides the items: vector layers, SVG, raster images |
| [`avoid`](avoidance.md) | how hard to avoid each obstacle class, for labels and for leaders |
| [`placement`](placement.md#candidate-models) | candidate models and their options |
| [`leaders`](../tutorials/leaders.md) | leader style and geometry |
| [`priority`](../tutorials/priority.md) | `terms` (each with an `attr`, `builtin` or `expr` and a `weight`), `tiers`, `coverage`, `omission`, `budget` |
| [`solver`](placement.md#the-solver) | effort, time budget, grid cell |
| [`degrade`, `degrade_options`](placement.md#the-degradation-ladder) | the degradation ladder |
| [`weights`](placement.md#costs) | weights of the cost terms |
| [`warm_start`](../tutorials/interactive-maps.md) | a previous result to stay close to; `pin: true` keeps each of its boxes that still fits, `pin: "yield"` unless a more important label needs the place |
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
lines, vector obstacles and the `focus` of a priority term. Radii, widths, sizes and offsets are pixel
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
| `region` | `[x, y, w, h]`: a sub-rectangle labels must stay in, such as a chart's plot area; in a window, the bounds of the whole drawing |
| `allow_outside` | `true` drops the `canvas_edge` class |
| `overscan` | a length: makes the canvas a **window** on a larger drawing, for a view that pans and zooms. Labels are placed up to that far beyond the canvas and cross its edges; points beyond the overscan are marks only, with reason `outside` ([the view is a window](../tutorials/interactive-maps.md#the-view-is-a-window)). |
| `background` | `"#rrggbb"`, default white: the colour of the canvas where no raster lies, which labels then read against ([contrast borders](../tutorials/raster-backgrounds.md#contrast-borders)) |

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
| `priority`, `tier`, `required` | an explicit score; a tier, which outranks every score (of both, higher is more important); `required`: ranks above every tier, and is omitted only when it has no place at all or another required label needs its place ([`stats.required_placed`](result.md#statistics)) |
| `group` | items with the same group share one label, for example coincident points. It joins their different texts with commas. A distant label has a leader to each of them, a boundary label one for all, and a label beside or between them none: for points that lie apart, set `models: ["distant"]` |
| `keep_with` | all or none: a set name shared by the members, or a list of item ids |
| `svg_id` | the SVG element that draws the item (with `obstacles.svg.auto_mark_items`) |
| `region` | the item's home on the [region map](avoidance.md#regions), when it is not the region under its anchor |
| `placement` | per-item `models`, `offset`, `internal`, `position_order`, `rotation`, `fallback`. Everything else in `placement` applies to all items. |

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
        "wrap": { "max_width": "12em", "max_lines": 2, "truncate": "middle" },
        "font": { "size": 11, "weight": "bold" }
      }
    }
  ]
}
```

| Key | |
|---|---|
| `text` | the text. A line feed (`"Paris\n2.1M"`) breaks the line, and such a label keeps its lines: it is never rewrapped or truncated. At most 10,000 characters. A blank text means no label: the mark counts as an unlabeled point (class `points`), so you can pass all your points and give a text to those that matter. |
| `alternatives` | shorter fallbacks, tried in order by the `alternatives` ladder step. The first that needs no truncation takes the place of a text that `wrap.truncate` would cut. |
| `wrap` | `max_width` (a length) and `max_lines` (default: as many as the width needs, or 1 with `truncate`); `balance` (default true) evens out the line lengths and offers up to two lines more than the width needs; with `false`, more lines come only with the `wrap` step of the [ladder](placement.md#the-degradation-ladder); `truncate` shortens text that needs more lines than that: `end` (`org.exa…`), `middle` (`org…Name`) or `none` (default: keep it all). Replaces `defaults.wrap` as a whole |
| `width`, `height`, `lines` | the host's own measurement, for example in a browser; the engine then uses it instead of its own |
| `align` | how the lines of a label align: `center` (default, from `defaults.align`), `start` (flush left) or `end` (flush right) |
| `font`, `padding` | the label's own, as in [`defaults`](#label-defaults-and-fonts) |

Wrapping breaks lines at spaces and after punctuation (`/ \ . _ - , ; : |`). It also breaks
at camelCase and acronym boundaries and between CJK characters. A long word breaks where it
has a soft hyphen (U+00AD, in HTML `&shy;`): the line then ends in a `-`, and a soft hyphen
that is not needed does not show. The result reports where each line starts
(`text.x_offsets`), so that you can draw the lines aligned.

### Icons and boxes

Icons and boxes have a fixed `width` × `height` and a `shape` for the collision test:
`rect`, `rounded:4`, `circle`, or `polygon` with a `polygon` silhouette.

### Composites

A composite lays out text, icon and box parts in a `row` (default) or a `column`. `gap`
sets the space between parts and `align` their alignment across the main axis. The
composite's `padding` surrounds the whole.

A text part has its own `font` and takes line feeds and the host's `width`, `height` and
`lines` as a text label does. It is not wrapped, shortened or padded: `wrap`,
`alternatives` and `padding` of a part have no effect, and the result
[warns](errors.md#warning-codes).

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

The result reports the box of each part (`parts`) and the font and lines of a text, so you
can draw the icon and the text.

## Label defaults and fonts

`defaults` applies to every label that does not set its own values:

```json
{
  "defaults": { "font": { "size": 11, "weight": 700 }, "padding": "0.2em", "wrap": { "max_width": "10em" } },
  "text": { "shaping": "full" }
}
```

| Key | |
|---|---|
| `font.family` | `"default"` is the bundled Noto Sans, weights 400 and 700; italic falls back to upright |
| `font.file` | another font: a TTF or OTF path, or a `data:` URL; the nearest available weight is used. A label with another `family` needs a `file` of its own. The bundled font has Latin, Greek and Cyrillic letters: for other scripts set a font that has them (else the result [warns](errors.md#warning-codes)). Prefer a TTF: the label boxes then fit the letters, while those of an OTF with CFF outlines reach from the font's ascent to its descent |
| `padding` | added to the text block on every side; part of the label box |
| `margin` | the space around a label: this from other items' marks, twice this from other labels. Leaders keep 0.4 em whatever the margin. In px or em; `0` packs labels as tightly as it goes |
| `mark` | the mark of an item that sets none |
| `wrap`, `align` | as for [text labels](#text) |
| `text.shaping` | `simple`: kerning only, identical in every implementation; `full`: HarfBuzz-compatible shaping in the Rust core, for complex scripts; `auto`: full for scripts that need it, where available |

The values are in the [defaults](defaults.md). The
[aggressiveness](placement.md#aggressiveness) changes the margin.

The engine does not look for installed fonts. For a family such as `"Segoe UI"`, give its
`font.file`, a `measure` callback ([JavaScript](javascript.md#options),
[Python](python.md#callbacks)), or the measured `width` and `height` of each [text](#text).
Without one of them, the texts are measured with the bundled font, and the result
[warns](errors.md#warning-codes) (`unknown_font`). Of a list such as `Inter, sans-serif` the
first family the engine has is used; `sans-serif` accepts the bundled font without a
warning.

## Obstacles

Everything to avoid besides the items is in `obstacles`. It is sorted into **classes**,
which [`avoid`](avoidance.md) weighs.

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
| `svg` | SVG markup (`source`) or a file (`path`), with class rules and the picture's [regions](avoidance.md#regions) (`regions`) ([SVG charts](../tutorials/svg-background.md)) |
| `raster` | an image in one of five modes ([images](../tutorials/raster-backgrounds.md)): `source` is a path, a `data:` URL or base64; or `rgba` pixels |

A vector layer holds any of these:

| Key | Geometry |
|---|---|
| `points` | `[x, y]` discs of radius `r` (default 2) |
| `circles` | `[x, y, r]` |
| `rects` | `[x, y, w, h]` |
| `polygons` | point lists, each filled on its own by `fill_rule`. A polygon with holes goes into `shapes`: `{"shape": "polygon", "x": 0, "y": 0, "points": …, "holes": …}` |
| `polylines` | point lists, stroked with `width` (default 1) |
| `shapes` | any [mark](../tutorials/shapes.md), with `x` and `y` |
| `region` | puts the layer's polygons, rects, circles and shapes on the [region map](#regions); a layer with a `region` and no `class` adds no obstacles |

`svg` and `raster` also take a list of sources. The host reads the files. Relative paths
resolve against the problem file in the CLI, and against the working directory in C and
Java. JavaScript reads files through `readFile`.

### SVG selectors

The `selector` of an SVG class rule, a region rule and `from_svg` is a subset of CSS:

* `type`, `*`, `.class` and `#id`;
* `[attr]` and `[attr=value]`, and `^=`, `$=` and `*=` for a prefix, suffix or substring;
* compound selectors such as `circle.outlier[data-k=1]`, descendants (a space), children
  (`>`) and comma lists;
* `:small` (at most 16 px wide and high), `:background` (at least 90% of the canvas in both
  directions), `:filled` and `:unfilled`.

Any other selector is a `pattern` error.

Styles come from attributes, `style` and `<style>` sheets, with custom properties (`var()`)
and CSS transforms. Clipping, masks, filters, markers and dashes are not modelled, nor are
vertical text, text on a path and `transform-box`, for which there is an `ignored` warning
([spec §4.5](gh:spec/spec.md#45-svg-backgrounds)).

### Regions

The [regions](avoidance.md#regions) of a picture come from SVG sources and
vector layers:

```json
{
  "obstacles": {
    "svg": { "path": "map.svg", "regions": [{ "selector": ".lake", "region": "open" }, { "selector": ".land path" }] },
    "vector": [{ "region": "island", "polygons": [[[600, 40], [700, 40], [700, 120], [600, 120]]] }]
  }
}
```

An SVG source's `regions` is a selector or a list of rules `{selector, region}`. With a
selector, every matching element is a region of its own, named by its `id`. With rules,
the first matching rule decides. Only drawn fills count, not strokes or text. A fill
belongs to the nearest element that a rule matches, itself or an ancestor, so
`"g.country"` makes one region of all the paths in its group.

| `region` | |
|---|---|
| `"each"` (default of SVG rules) | every element (in a vector layer: every polygon, rect, circle, shape) is a region of its own |
| `"open"` | open space: clears the regions below it, such as a lake inside a country |
| `"none"` | not a region: a rule that keeps later rules from matching |
| any other name | that region: all geometry with the same name, in every source, is one region |

Later sources lie on top of earlier ones: SVG sources first, then vector layers, in order.

## Output

```json
{
  "output": { "debug_svg": true, "include": ["cost_breakdown", "item_shape"] }
}
```

| Key | Adds to the result |
|---|---|
| `debug_svg` | the [debug overlay](../tutorials/debugging.md#the-debug-overlay), with cost heatmaps, in `result.debug_svg` |
| `include` | a list of extras: `explanations`, what is in the way of each omitted label ([`blocking`, `blocked_by`](result.md#placements); `debug_svg` implies it); `cost_breakdown`, each placed label's cost per term (`cost_breakdown`); `candidates`, every generated candidate (box, model, cost, feasibility) in `result.candidates`, which is large; `item_shape`, each item's resolved geometry in canvas pixels (`item_shape`) |
