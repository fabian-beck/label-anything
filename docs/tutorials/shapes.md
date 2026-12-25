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

## Internal labels

`placement.internal` decides whether a label may go inside its mark:

* `auto` (default): *prefers* inside for rectangles, ellipses, polygons, paths and areas,
  *allows* it for circles with a radius of at least 1.5 label heights, and never does it
  for icons.
* `prefer`: inside first, outside only when it does not fit.
* `allow`: inside as the last choice, after every position beside the mark.
* `never`: always outside.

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

A label may be **turned** along a slanted area, as lake names are on a map ("Slanted
lake"). Its placement then has a `rotation`: draw the label in its `box`, then rotate it
about the box's center ([the result format](../reference/result.md#placements)).
`"placement": {"rotation": 0}` keeps labels horizontal.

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

* **Along the line.** The label stands above the middle of the line, turned to its
  direction, with a `rotation` like a turned area label. When something is in the way, it
  moves along the line or to the other side. `"placement": {"rotation": 0}` keeps labels
  horizontal.
* **On the line.** A line at least as wide as the font size carries the label on it ("Main
  Street"). A narrower one has it above or below ("Mill Lane").
* **Straight stretches.** Labels are never bent along a curve. A line with no stretch
  straight enough gets its label beside a dot halfway along it, or on a leader. With
  `"placement": {"fallback": "none"}` it is omitted instead, as on a printed map.
* **Not an obstacle.** Other labels may cover the line. To keep them off, list it under
  `obstacles` as well.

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
