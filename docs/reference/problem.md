# Problem format

A problem is one JSON object. Python keywords, the Java builder and plain JavaScript objects
build the same one. Only `items` is required: every option has a [default](defaults.md), and
a [preset](presets.md) sets several for one kind of graphic.

| Key | Contents |
|---|---|
| [`items`](#items) | what to label |
| [`canvas`](#canvas) | size, padding and label region |
| [`y_axis`, `transform`](#coordinates) | how input coordinates map to pixels |
| [`preset`](presets.md) | `auto` (default), `scatter`, `map`, `graph`, `illustration` or `none` |
| [`defaults`, `text`](#label-defaults-and-fonts) | font, padding, margin, mark and line breaks of every label |
| [`obstacles`](#obstacles) | what to avoid besides the items: shapes, SVG, images |
| [`avoid`](avoidance.md) | how strongly labels and leaders avoid each class of obstacles |
| [`placement`](placement.md#candidate-models) | where a label may go |
| [`leaders`](../tutorials/leaders.md) | shape and length of the leaders |
| [`priority`](../tutorials/priority.md) | which labels matter most: `terms` (each an `attr`, a `builtin` or an `expr`, with a `weight`), `tiers`, `coverage`, `omission` and `budget` |
| [`degrade`, `degrade_options`](placement.md#the-degradation-ladder) | what to try for a label without a place |
| [`weights`](placement.md#costs) | the weights of the cost terms |
| [`solver`](placement.md#the-solver) | effort and time budget |
| [`warm_start`](#warm-start) | a previous result to stay close to |
| [`output`](#output) | more details in the result |
| `version` | `"1"`, optional |

## Lengths

A length is a number of pixels or a string with a unit:

| Unit | Example | Meaning |
|---|---|---|
| none, `px` | `3`, `"3px"` | pixels |
| `pt` | `"9pt"` | points, 4/3 px each |
| `em` | `"0.5em"` | the font size of the label; where no label is meant (as in `canvas.padding`), the default font size |

## Coordinates

Results are always in **canvas pixels, origin top left, y down**. Input coordinates are
mapped in two steps:

1. `transform` `[a, b, c, d, e, f]`, in the order of an SVG matrix: `x' = a·x + c·y + e`,
   `y' = b·x + d·y + f`;
2. with `y_axis: "up"`, `y'' = canvas.height − y'`.

```json
{
  "canvas": { "width": 400, "height": 300 },
  "transform": [40, 0, 0, 30, 0, 0],
  "y_axis": "up",
  "items": [
    { "anchor": { "type": "point", "x": 1, "y": 1.5 },
      "label": { "type": "text", "text": "(1, 1.5)" } }
  ]
}
```

The data point (1, 1.5) lands at (40, 300 − 45) = (40, 255).

Positions are mapped: anchors, polygons and paths with absolute coordinates, areas, lines,
vector obstacles and the `focus` of a priority term. Sizes are not: radii, widths, offsets
and font sizes stay in pixels. The `rects` of a vector layer are mapped as a whole, with
their width and height. SVG and images are in canvas pixels already.

Marks turn **clockwise**, as in SVG. The angles of leaders are **counter-clockwise from the
right**: 0 is right, 90 is up.

## Canvas

```json
{
  "canvas": { "width": 800, "height": 600, "region": [50, 20, 700, 540] }
}
```

| Key | Meaning |
|---|---|
| `width`, `height` | the size in pixels |
| `padding` | labels stay this far inside the canvas, or inside `region` |
| `region` | `[x, y, w, h]`, a rectangle that labels must stay in, such as the plot area of a chart. Leaders may leave it. |
| `allow_outside` | `true` lets labels leave the canvas |
| `overscan` | a length: makes the canvas a window on a larger drawing ([pan and zoom maps](../tutorials/interactive-maps.md#overscan)). `region` then gives the bounds of the drawing. |
| `background` | the color where no image lies, white by default. Only for [contrast borders](../tutorials/raster-backgrounds.md#contrast-borders). |

Without `canvas`, the size is that of the first image, divided by its `scale`, or else that
of the first SVG. Without either, labels can go anywhere.

## Items

```json
{
  "items": [
    { "id": "nbg",
      "anchor": { "type": "point", "x": 320, "y": 210,
                  "mark": { "shape": "circle", "r": 4 } },
      "label": { "type": "text", "text": "Nuremberg" },
      "attrs": { "region": "Franconia" },
      "priority": 518000 }
  ]
}
```

| Key | Meaning |
|---|---|
| `id` | unique; by default the index as a string (`"0"`, `"1"`, …) |
| `anchor` | what the label belongs to: a `point` (`x`, `y`, `mark`), an `area` (`polygon`, `holes`, `dot`) or a `line` (`points`, `width`, `dot`) ([shapes, areas and lines](../tutorials/shapes.md)) |
| `label` | a [text, icon, box or composite](#labels) |
| `attrs` | free data for priority terms and expressions |
| `priority`, `tier`, `required` | the item's importance ([priority](../tutorials/priority.md)): a number, where higher is more important; a tier, which outranks every number; `required` items outrank all others |
| `group` | items with the same group share one label, which joins their different texts with commas. On a leader, it has one to each of them; beside or between them, it has none. For points that lie apart, set `models` to `["distant"]`. |
| `keep_with` | a name shared by several items, or a list of ids: these labels are placed all together or not at all |
| `svg_id` | the SVG element that draws the item, for `obstacles.svg.auto_mark_items` |
| `region` | the name of the item's [region](avoidance.md#regions), if it is not the one under its anchor |
| `placement` | `models`, `offset`, `internal`, `position_order`, `rotation` and `fallback` for this item alone |

## Labels

### Text

The label box is the text plus `padding` on every side. Text is measured with the bundled
Noto Sans or a font of your own.

```json
{
  "items": [
    { "anchor": { "type": "point", "x": 320, "y": 200 },
      "label": {
        "type": "text",
        "text": "org.example.very.long.ClassName",
        "alternatives": ["ClassName", "CN"],
        "wrap": { "max_width": "12em", "max_lines": 2, "truncate": "middle" },
        "font": { "size": 11, "weight": "bold" }
      } }
  ]
}
```

| Key | Meaning |
|---|---|
| `text` | the text. A label with line feeds (`"Paris\n2.1M"`) keeps its lines and is never shortened. At most 10,000 characters. A blank text means no label: the mark then counts as an unlabeled point (class `points`). |
| `alternatives` | shorter texts, tried in order by the ladder step `alternatives`. One that fits also replaces a text that `truncate` would cut. |
| `wrap` | line breaks, below. Replaces `defaults.wrap` as a whole. |
| `align` | the alignment of the lines: `center` (default), `start` or `end` |
| `font`, `padding` | for this label alone, as in the [defaults](#label-defaults-and-fonts) |
| `width`, `height`, `lines` | your own measurement, for example from a browser, instead of the engine's |

The keys of `wrap`:

| Key | Meaning |
|---|---|
| `max_width` | the width at which lines break |
| `max_lines` | the most lines. Default: as many as the width needs, or 1 with `truncate`. |
| `balance` | `true` (default): lines of similar length, also with up to two lines more than the width needs. `false`: extra lines only from the ladder step `wrap`. |
| `truncate` | shortens a text that needs more lines, at its `end` (`org.exa…`) or in the `middle` (`org…Name`). `none` (default): keeps the whole text. |

Lines break at spaces, after punctuation (`/ \ . _ - , ; : |`), within camelCase and
acronyms (`XMLHttp`), and between CJK characters. A soft hyphen (U+00AD) marks where a word may
break; it shows only there.

### Icons and boxes

An `icon` or `box` has a fixed `width` and `height`. Its `shape` for the collision test is
`rect`, `circle`, `rounded:4` (the corner radius) or `polygon`, with the outline in `polygon`.

### Composites

A `composite` puts texts, icons and boxes in a `row` (default) or `column`:

```json
{
  "items": [
    { "anchor": { "type": "point", "x": 300, "y": 150 },
      "label": {
        "type": "composite", "direction": "row", "gap": 3,
        "parts": [ { "type": "icon", "width": 12, "height": 12 },
                   { "type": "text", "text": "Server A" } ]
      } }
  ]
}
```

`gap` is the space between the parts, `align` their alignment across the row or column, and
`padding` surrounds the whole. A text part may have its own `font` and line feeds, but no
`wrap`, `alternatives` or `padding`. The result has the box of each part (`parts`), and the
font and the lines of a text.

## Label defaults and fonts

`defaults` applies to every label that does not set its own values:

```json
{
  "defaults": {
    "font": { "size": 11, "weight": 700 },
    "margin": "0.3em",
    "wrap": { "max_width": "10em" }
  }
}
```

| Key | Meaning |
|---|---|
| `font.size`, `font.weight`, `font.style`, `font.line_height` | as in CSS; the size is in px |
| `font.family` | `"default"` is the bundled Noto Sans, regular and bold. It has Latin, Greek and Cyrillic letters. |
| `font.file` | another font, as for other scripts: the path of a TTF or OTF file, or a `data:` URL. A label with another `family` needs a `file` of its own. Prefer TTF: its label boxes fit the letters closely, those of many OTF files are taller. |
| `padding` | the space around the text, inside the label box |
| `margin` | the space around the label box: this much to other items' marks, twice as much to other labels |
| `mark` | the mark of items that set none |
| `wrap`, `align` | as for a [text](#text) |

The engine does not look for installed fonts. For a family such as `"Segoe UI"`, set its
`font.file`, pass a `measure` callback ([JavaScript](javascript.md#options),
[Python](python.md#callbacks)), or give the measured size of each [text](#text). Otherwise the
bundled font measures it, and the result [warns](errors.md#warning-codes) (`unknown_font`). Of
a list such as `"Inter, sans-serif"`, the first family that the engine has counts.

`text.shaping` says how text is measured: `simple` (letters and kerning, the same in every
engine), `full` (as HarfBuzz, for scripts such as Arabic or Devanagari; not in the
TypeScript engine) or `auto` (default: `full` where a script needs it).

## Obstacles

Obstacles are sorted into **classes**, which [`avoid`](avoidance.md) weighs:

```json
{
  "obstacles": {
    "vector": [
      { "class": "points", "points": [[120, 80], [130, 95]], "r": 2 },
      { "class": "lines", "width": 1.5,
        "polylines": [[[0, 300], [400, 120], [800, 90]]] },
      { "class": "legend", "rects": [[620, 40, 150, 46]] }
    ],
    "svg": { "path": "chart.svg",
             "classes": [ { "selector": "text", "class": "text" } ] },
    "raster": { "source": "map.png", "mode": "ink" }
  }
}
```

| Key | Contents |
|---|---|
| `vector` | layers of shapes, one class each |
| `svg` | markup (`source`) or a file (`path`), with rules for its classes ([SVG charts](../tutorials/svg-background.md)) and [regions](#regions) |
| `raster` | an image, as a file path, `data:` URL or base64 (`source`) or as pixels (`rgba`), read in one of five modes ([images](../tutorials/raster-backgrounds.md)) |

`svg` and `raster` also take a list. File paths are relative to the problem file on the
command line and to the working directory elsewhere. JavaScript reads files only through its
option `readFile`.

A vector layer has a `class` and any of these:

| Key | Shapes |
|---|---|
| `points` | dots `[x, y]` of radius `r` (default 2) |
| `circles` | `[x, y, r]` |
| `rects` | `[x, y, w, h]` |
| `polygons` | lists of points, each filled on its own by `fill_rule` (`nonzero` or `evenodd`). One with holes goes into `shapes`: `{"shape": "polygon", "x": 0, "y": 0, "points": …, "holes": …}` |
| `polylines` | lists of points, drawn with `width` (default 1) |
| `shapes` | [marks](../tutorials/shapes.md#mark-shapes) with `x` and `y` |
| `region` | puts the shapes on the [region map](#regions); without a `class`, they are no obstacles |

### SVG selectors

Selectors in rules and in `from_svg` marks are a subset of CSS:

* types, `*`, `.class`, `#id`, `[attr]`, `[attr=value]`, and `^=`, `$=`, `*=` for the start,
  the end or a part of the value;
* combinations such as `circle.outlier[data-k=1]`, descendants (`g text`), children
  (`g > text`) and lists with commas;
* `:small` (at most 16 px wide and high), `:background` (at least 90% of the canvas in both
  directions), `:filled` and `:unfilled`.

Styles come from attributes and from CSS in the file, also with `var()` and `transform`.
Clipping, masks, filters, markers and dashes in an SVG are ignored; vertical text and text on a
path are, too, with a warning ([spec §4.5](gh:spec/spec.md#45-svg-backgrounds)).

### Regions

[Regions](avoidance.md#regions), such as the countries of a map, come from SVG sources and
vector layers:

```json
{
  "obstacles": {
    "svg": { "path": "map.svg", "regions": [
      { "selector": ".lake", "region": "open" },
      { "selector": ".land path" }
    ] },
    "vector": [ { "region": "island", "rects": [[600, 40, 100, 80]] } ]
  }
}
```

For SVG, `regions` is a list of rules, of which the first that matches decides, or just a
selector. A rule that matches a group makes one region of all shapes in it. Only fills
count, not strokes or text.

| `region` | Meaning |
|---|---|
| `"each"` (default of SVG rules) | every matching element, or every shape of the layer, is a region of its own; an SVG element's `id` is its name |
| `"open"` | open space, such as a lake inside a country |
| `"none"` | no region: keeps later rules from matching |
| any other string | the region of that name, one for all shapes that name it |

Later sources lie on top of earlier ones, and vector layers on top of SVG.

## Warm start

`warm_start` is a previous result: labels then stay near their old places
([pan and zoom maps](../tutorials/interactive-maps.md#warm-starts)).

| Key | Meaning |
|---|---|
| `placements` | the previous placements. Needed are `id` and `box`, and `anchor` if items may have moved. |
| `pin` | `true`: labels keep their boxes, moved with their anchors, wherever the hard rules allow it. `"yield"`: unless a more important label needs the place. `false` (default): labels may move. |

A placement with `"pin": false` is not pinned.

## Output

| Key | Adds to the result |
|---|---|
| `debug_svg` | `true`: the [debug overlay](../tutorials/debugging.md#the-debug-overlay), in `debug_svg` |
| `include` | a list of details, below |

| `include` | Adds |
|---|---|
| `explanations` | what is in the way of each omitted label (`blocking`, `blocked_by`); `debug_svg` implies it |
| `cost_breakdown` | the cost of each placed label per term |
| `candidates` | every place considered, with its cost (large) |
| `item_shape` | the shape of each item in canvas pixels |
