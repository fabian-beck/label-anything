# Shapes, areas and lines

Every item has a **mark**, the true shape of the feature it labels. The label goes beside
the outline of the mark, not beside a box around it, or inside the mark if it fits there.

![Every mark shape, with internal and external labels](../assets/gallery/shapes.svg)

??? note "The problem as JSON"

    ```json
    --8<-- "examples/tutorials/problems/shapes.json"
    ```

## Mark shapes

`anchor.mark` (default: a circle of radius 2) is one of:

| Shape | Geometry | The anchor `(x, y)` is |
|---|---|---|
| `circle` | `r` | the center |
| `ellipse` | `rx`, `ry`, `rotation` (degrees, clockwise on screen) | the center |
| `rect` | `w`, `h`, `corner_radius`, `rotation` | the center |
| `polygon` | `points` and `holes`, absolute or, with `relative: true`, as offsets from the anchor | the anchor as given |
| `path` | SVG path data `d`, absolute or `relative` | the anchor as given |
| `icon` | a `w` × `h` box with a `tip` and an optional `silhouette` | the tip, by default the middle of the bottom edge |
| `from_svg` | the outline of an SVG element (`svg_id` or `selector`) | the anchor as given |

Sizes and offsets are in pixels; `transform` never changes them.

An anchor may lie outside its polygon, such as the middle of a ring. A leader then starts at the
outline. In a thin slice of a pie, put the anchor on the rim: from the middle, a leader finds no
way out between the neighbors, unless it may cross marks at a cost
(`"avoid": {"leader": {"items": 0.5}}`).

## Internal labels

`placement.internal` decides whether a label may go inside its mark:

* `auto` (default): *prefers* inside for rectangles, ellipses, polygons, paths and areas,
  *allows* it for circles with a radius of at least 1.5 label heights, and never does it
  for icons.
* `prefer`: inside first, outside only when it does not fit.
* `allow`: inside counts as much as the best position beside the mark.
* `never`: always outside.

Inside, a label keeps `placement.inner_padding` from the outline. Letters such as `p` and `É`
do not matter: names in one font size need the same height, and those in a row of bars share a
baseline. With the built-in font and the default paddings, a bar has to be 1.5 times as high as
the font size.

In the picture, the large circle sets `"placement": {"internal": "prefer"}`. The triangle
is too narrow for its label.

## Area anchors

An item with an `area` anchor labels a region. Its label goes inside the polygon, where it
has the most room. A label that does not fit goes over the edge of the area, beside its
outline ("Tiny region") or on a leader that ends in it, where it does not seem to name another
area. With `"placement": {"fallback": "none"}` it is omitted instead. Areas are not obstacles
for other labels.

An area so small that a dot of 2 px would cover it is labeled like a point. If its placement
has `"dot": true`, **draw a dot** at its `anchor`. Where the outline of an area does not show
on your drawing, set a `dot` in the anchor, such as `{"shape": "circle", "r": 3}`: a label
that does not fit inside then stands beside this dot, whatever the size of the area.

A region around a smaller one, as a lake around its island or the white of an eye around
the iris, is pointed at in its own part: its dot and its leader keep off the smaller
region, and so does its label where it has room there.

A label may be **turned** along a slanted area, as lake names are on a map ("Slanted
lake"). Its placement then has a `rotation`: draw the label in its `box`, then rotate it
about the box's center ([the result format](../reference/result.md#placements)).
`"placement": {"rotation": 0}` keeps labels horizontal.

If the canvas or `canvas.region` cuts the area, as in a zoomed view, its label goes in the part
inside. Pass the area whole.

### Maps of countries

On a map of countries, states or districts:

* Give each area's outline a [region](../reference/avoidance.md#regions) of its own as well. A
  name that does not fit at home then goes into open space, such as the sea, not into a
  neighbor.
* If no name may cross a border, add the borders as `polylines` of a class that is `"hard"` in
  `avoid.label`, and give long names a short form in `alternatives`. A name that is too long
  then stands inside in its short form or on two lines, before it goes out on a leader.
* Simplify detailed outlines to about 0.3 px, which nobody can see: the time of a solve grows
  with the number of points.

## Line anchors

An item with a `line` anchor labels a line: an edge of a diagram, a street, a river. The
anchor has the line's `points`, as drawn, and its stroke `width`:

```json
{
  "canvas": { "width": 800, "height": 600, "overscan": "8em" },
  "preset": "map",
  "items": [
    { "label": { "type": "text", "text": "Main Street" },
      "anchor": { "type": "line", "width": 18, "points": [
        [-340, 420], [180, 395], [520, 310], [1150, 240]] } },
    { "label": { "type": "text", "text": "Mill Lane" },
      "anchor": { "type": "line", "width": 4, "points": [
        [300, 40], [330, 180], [410, 290]] } }
  ]
}
```

* **Along the line.** The label stands above the middle of the line, or of its longest piece
  inside the canvas, turned to its direction, with a `rotation` like a turned area label. When
  something is in the way, it moves along the line or to the other side.
  `"placement": {"rotation": 0}` keeps labels horizontal.
* **On the line.** A line at least as wide as the font size carries the label on it ("Main
  Street"). A narrower one has it above or below ("Mill Lane"). The bars of a timeline can be
  lines as well, as wide as the bars are high: a name then moves along its bar, out of the way
  of a `"hard"` class.
* **Straight stretches.** Labels are never bent along a curve. A label needs a stretch where the
  line stays within its height, as a river does that winds a little. A line without one gets its
  label beside a dot halfway along it, or on a leader. With
  `"placement": {"fallback": "none"}` it is omitted instead, as on a printed map.
* **Not an obstacle.** Other labels may cover the line. To keep them off, list it under
  `obstacles` as well, with a weight in `avoid.label`: a `"hard"` class would keep the line's
  own name off, too.

In Python the anchor is `la.Line(points, width=...)`.
[Edge labels](node-link.md#edge-labels) shows line labels in a graph, and
[street names](interactive-maps.md#street-names) on a map that pans and zooms.

## Covering one's own mark

By default, a label never covers its own mark (`avoid.label.own_mark: "hard"`).
`"partial:0.3"` lets a boundary or distant label cover up to 30% of it, and `"ignore"` any
part, which helps where the mark lies at the edge or among many others. A label beside its
mark keeps its distance either way.

## In Python

```python
--8<-- "examples/tutorials/python/shapes.py:shapes"
```

Shapes that need no label are obstacles: layers of `obstacles.vector` take points, circles,
rects, polygons, polylines and any mark shape
([the problem format](../reference/problem.md#obstacles)).
