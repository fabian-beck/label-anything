# Shapes, areas and lines

A label belongs next to its feature's *outline*, not next to a bounding box around it.
Every item has a **mark**, the true geometry of the labeled feature. Adjacent labels touch
it, other labels keep a margin from it, and a mark large enough holds its label inside.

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
| `path` | SVG path data `d`, absolute or `relative` | the anchor as given |
| `icon` | a `w` × `h` box whose `tip` (default bottom center `[w/2, h]`, like a map pin's point) sits on the anchor; optional `silhouette` | the tip |
| `from_svg` | the outline of an SVG element (`svg_id` or `selector`) | the anchor as given |

Sizes and offsets are in pixels; `transform` never changes them.

An anchor may lie outside its polygon, such as the middle of a ring. A leader then starts
where it crosses the outline for the last time.

Leaders keep clear of other marks, so from the middle of a thin slice of a pie they find no
way out between its neighbours. Put the anchors of slices on the rim, or let leaders cross
marks at a price: `"avoid": {"leader": {"items": 0.5}}`.

## Internal labels

`placement.internal` decides whether labels may go inside their mark:

* `auto` (default): *prefer* inside for rectangles, ellipses, polygons, paths and areas.
  *Allow* it for circles with a radius of at least 1.5 label heights. Never for icons.
* `prefer`: inside first, outside only when inside does not fit.
* `allow`: inside after every outside position.
* `never`.

In the example, the large circle sets `"placement": {"internal": "prefer"}`. The triangle
is too narrow and gets an outside label.

## Area anchors

An item with an `area` anchor labels a region. Its label goes inside the polygon where it
has the most room. A label that does not fit ("Tiny region") goes outside, beside a small
dot or on a leader; `"placement": {"fallback": "none"}` gives it no label instead.
Areas are not obstacles for other labels.

A label may be **turned** along a slanted area, as lake names are on a map ("Slanted
lake"). Its placement then has a `rotation`: draw the label in its `box`, then rotate it
about the box's center ([the result format](../reference/result.md#placements)).
`"placement": {"rotation": 0}` keeps labels upright.

An area that the canvas or `canvas.region` cuts, as in a zoomed view, has its label in the
part inside. Pass it whole, as you pass a line.

### Maps of countries

On a map of countries, states or districts:

* Give each area's outline a `region` of its own as well. A name that does not fit at home
  then goes into open space, such as the sea, not into a neighbour
  ([regions](../reference/avoidance.md#regions)).
* When no name may cross a border, add the borders as `polylines` of a class that is
  `"hard"` in `avoid.label`, and give long names a short form in `alternatives`. A name that
  is too long then stands inside in its short form or on two lines, before it goes out on a
  leader.
* `"placement": {"rotation": 0}` keeps all names upright.
* Simplify detailed outlines to about 0.3 px, which nobody can see: the time of a solve
  grows with the number of points.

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

* **Along the line.** The label stands above the middle of the line, or of its longest piece
  inside the canvas, turned to its direction, with a `rotation` as a turned area label has.
  When something is in the way, it moves along the line or to the other side.
  `"placement": {"rotation": 0}` keeps labels upright.
* **On the line.** A line at least as wide as the font size carries the label on it ("Main
  Street"). A narrower one has it above or below ("Mill Lane"). The bars of a timeline can be
  lines, too, with the bar's height as `width`: a name then slides along its bar, out of the
  way of a `"hard"` class, while a bar that is a mark has one place for it, the middle.
* **Straight stretches.** A label is never bent along a curve. It needs a stretch where the
  line stays within the label's height, as a river does that winds a little. A line without
  one gets its label beside a dot halfway along it, or on a leader.
  `"placement": {"fallback": "none"}` gives it no label instead, as on a printed map.
* **Not an obstacle.** A line anchor keeps no other label off its line. To keep other
  labels off it, list it under `obstacles` as well, with a weight in `avoid.label`. A
  `"hard"` class would keep the line's own name off, too.

In Python the anchor is `la.Line(points, width=...)`.
[Edge labels](node-link.md#edge-labels) shows line labels in a graph, and
[street names](interactive-maps.md#street-names) on a map that pans and zooms.

## Covering one's own mark

By default, a label never covers its own mark (`avoid.label.own_mark: "hard"`).
`"partial:0.3"` lets a boundary or distant label cover up to 30 % of it, and `"ignore"` any
part, which helps where the mark lies at the edge or among many others. A label beside its
mark keeps its distance either way.

## In Python

```python
--8<-- "examples/tutorials/python/shapes.py:shapes"
```

Shapes that need no label are obstacles: `obstacles.vector` layers take points, circles,
rects, polygons, polylines and any mark shape ([the problem format](../reference/problem.md#obstacles)).
