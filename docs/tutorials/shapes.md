# Shapes, areas and lines

A label belongs next to its feature's *outline*, not next to a bounding box around it.
Every item has a **mark**, the true geometry of the labeled feature. Adjacent labels touch
it (at `placement.offset`, 1 px), other labels keep a margin from it, and a mark large
enough holds its label inside.

```json
--8<-- "examples/tutorials/problems/shapes.json"
```

![Every mark shape, with internal and external labels](../assets/gallery/shapes.svg)

## Mark shapes

`anchor.mark` (default: a circle of radius 2) is one of:

| shape | geometry | the anchor `(x, y)` is |
|---|---|---|
| `circle` | `r` | the center |
| `ellipse` | `rx`, `ry`, `rotation` (degrees, clockwise on screen) | the center |
| `rect` | `w`, `h`, `corner_radius`, `rotation` | the center |
| `polygon` | `points` (+ `holes`), absolute coordinates or px offsets with `relative: true` | the anchor as given |
| `path` | SVG path data `d`, flattened to polygons (0.25 px), absolute or `relative` | the anchor as given |
| `icon` | a `w` × `h` box whose `tip` (default bottom center `[w/2, h]`, like a map pin's point) sits on the anchor; optional `silhouette` | the tip |
| `from_svg` | the outline of an SVG element (`svg_id` or `selector`) | the anchor as given |

Sizes and offsets are in pixels, and `transform` never changes them. It does transform
absolute polygon and path coordinates, and both corners of the `rects` of a vector layer.

**Touching the true shape.** Adjacent labels touch the mark's outline: a top-right label
touches a circle at 45°, not at the corner of its bounding box. Concave shapes use their
convex hull for this, and their true outline for every overlap test.

## Internal labels

`placement.internal` decides whether labels may go inside their mark:

* `auto` (default): *prefer* inside for rectangles, ellipses, polygons, paths and areas.
  *Allow* it for circles with `r ≥ internal_circle_ratio` (1.5) × the label height. Never
  for icons.
* `prefer`: inside first, outside only when inside does not fit.
* `allow`: inside after every outside position.
* `never`.

An internal label must fit with `inner_padding` (0.2 em) to spare, at the point farthest
from the outline or at the mark's reference point. In the example, the large circle sets
`"placement": {"internal": "prefer"}`. The triangle is too narrow and gets an outside
label.

Per item, `placement` overrides `models`, `offset`, `internal` and `position_order`.

## Area anchors

An item with an `area` anchor labels a region. Its label goes inside the polygon where it
has the most room, and gives way to the marks and labels inside the area without leaving
it. A label that does not fit ("Tiny region") goes outside, beside a small dot at the
area's pole (`anchor.dot`) or on a leader. Areas are not obstacles for other labels.

A label may be **turned** along a slanted area, as lake names are on a map ("Slanted
lake"). The engine tries this for a clearly elongated, slanted polygon, by at most
`placement.area_rotation` (45°; `0` keeps labels upright). Turning costs a little, so a
label with room upright stays upright. A turned label's placement has a `rotation` in
degrees, clockwise about the center of its `box`:

```js
for (const p of result.placements) {
  if (!p.placed) continue;
  const turn = p.rotation ? `rotate(${p.rotation} ${p.box.x + p.box.w / 2} ${p.box.y + p.box.h / 2})` : "";
  // draw the text in p.box as for any label, inside <g transform={turn}>
}
```

The renderers of the packages (`renderSvg`, the debug overlay) do this already.

## Line anchors

An item with a `line` anchor labels a line: an edge of a diagram, a street, a river. The
anchor has the line's `points`, as drawn, and its stroke `width`:

```json
{
  "canvas": { "width": 800, "height": 600, "overscan": "8em" },
  "preset": "map",
  "items": [
    { "id": "main-street",
      "anchor": { "type": "line", "points": [[-340, 420], [180, 395], [520, 310], [1150, 240]], "width": 18 },
      "label": { "type": "text", "text": "Main Street" } },
    { "id": "mill-lane",
      "anchor": { "type": "line", "points": [[300, 40], [330, 180], [410, 290]], "width": 4 },
      "label": { "type": "text", "text": "Mill Lane" } }
  ]
}
```

* **Along the line.** The label stands above the middle of the line, turned to its
  direction and reading left to right (upwards on lines steeper than 80°). It has a
  `rotation`, as a turned area label has. `"placement": {"line_rotation": 0}` keeps labels
  upright beside their lines.
* **Out of the way.** When something is in the way, the label moves along the line, up to
  nine places from end to end, or to the other side. `position_order` chooses the sides:
  `["bottom", "top"]` prefers below, `["top"]` allows only above.
* **On the line.** A line at least as wide as the font size carries the label on it ("Main
  Street"). A narrower one has it above or below, 1 px clear ("Mill Lane").
  `"placement": {"internal": "prefer"}` centers a label on any line.
* **Straight stretches.** A label is a straight box, never bent along a curve or across a
  corner. A line with no stretch straight enough gets its label beside a dot halfway along
  it, or on a leader. `"placement": {"line_fallback": "none"}`, for all lines or per item, gives
  it no label instead, as on a printed map.
* **Shorter names.** Alternatives (`label.alternatives`: "Main St.") fit more lines.
* **Not an obstacle.** A line anchor keeps no other label off its line. To keep other
  labels off it, list it under `obstacles` as well.

In Python the anchor is `la.Line(points, width=...)`.
[Edge labels](node-link.md#edge-labels) shows line labels in a graph, and
[street names](interactive-maps.md#street-names) on a map that pans and zooms.

## Covering one's own mark

By default, a label never covers its own mark (`avoid.label.own_mark: "hard"`). For tiny
marks under long labels, `"partial:0.3"` lets external labels cover up to 30 % of it, and
`"ignore"` any part.

## In Python

```python
--8<-- "examples/tutorials/python/shapes.py:shapes"
```

`output.item_shape` (`item_shape=True`) reports each item's resolved geometry in canvas
pixels, to draw the marks exactly where the engine saw them:

```python
--8<-- "examples/tutorials/python/shapes.py:item-shape"
```

## Shapes without labels

Unlabeled shapes go into `obstacles.vector` layers, one class per layer:

* `points` with a radius `r`;
* `circles` (`[x, y, r]`) and `rects` (`[x, y, w, h]`);
* `polygons`, and `polylines` with a stroke `width`;
* `shapes`, any mark with a position: `{"shape": "ellipse", "x": …, "y": …, "rx": …, "ry": …}`.

See [the problem format](../reference/problem.md).

Labels have shapes too. Besides text, a label can be an `icon` or `box` of fixed size,
with a `shape` of `rect`, `rounded:r`, `circle` or a `polygon` silhouette. A `composite`
label puts text, icon and box parts in a row or column
([the problem format](../reference/problem.md)).
