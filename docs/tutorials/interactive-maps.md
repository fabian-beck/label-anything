# Pan and zoom maps

A map is labeled again after every pan and zoom. Good labels then:

* don't move while you pan;
* stay beside their points while you zoom;
* get cut at the edge of the view instead of jumping inside;
* stay shown as you zoom in, with more appearing as room allows.

The Leaflet and MapLibre helpers do all of this. With your own map, three options do it:
`warm_start`, its `pin`, and `canvas.overscan`.

## Leaflet

`labelLayer` from `@label-anything/extras/leaflet` is a Leaflet layer. After each move, it
collects the points in view and a little beyond, solves, and draws the labels in an SVG
pane.

```js
--8<-- "examples/tutorials/js/browser/leaflet.mjs:leaflet"
```

The icon mark is Leaflet's default pin (25 × 41 px, tip at the bottom center), so labels
avoid the whole pin. Pass the geometry of other layers as `obstacles`. Two options control
stability:

* `overscan`: how far beyond the map's edge points are labeled too, in px (default 8 times
  the font size). `false` keeps every label inside the map
  ([the view is a window](#the-view-is-a-window)).
* `pin`: after a pan, labels are pinned; after a zoom, those beside their points too, but
  they give way to more important ones. `pin: false` uses warm starts alone
  ([a pan moves no label](#a-pan-moves-no-label)).

## MapLibre GL and Mapbox GL

`labelMapLibre` draws labels in an SVG overlay that follows the map and solves again on
`moveend`. It has the same `overscan` and `pin` options; a move that changes zoom, bearing
or pitch counts as a zoom. `avoidLayers` turns the rendered features of style layers into
obstacle classes named after the layers.

```js
--8<-- "examples/tutorials/js/browser/maplibre.mjs:maplibre"
```

## Warm starts

Pass the previous result as `warm_start`. Each label then keeps its place, moving with its
point, while the place is free. A label whose place is taken first slides a little along
its mark. Only if that fails does it move on, to a nearby place rather than to the other
side of its point. The `weights.stability` cost grows with the distance.

## The view is a window

A canvas keeps its labels inside, which suits a chart but not a moving view: labels would
change sides near the edge. `canvas.overscan` makes the canvas a **window** on a larger
drawing:

* Labels are placed up to `overscan` beyond the view, about a label's width. They cross
  the view's edges and are cut there by whatever draws them.
* Pass the points farther out too, say three times the overscan. Those beyond the
  overscan are **marks only** (reason `outside`): labels keep off them before they come
  in.
* Pass areas and lines whole. An area is labeled where it shows, and a
  [street](#street-names) on its longest piece in the view.
* `canvas.region` gives the map's own bounds in view coordinates, so labels stay on the
  map.

## A pan moves no label

A warm start prefers the previous places. `warm_start.pin` keeps them:

* `pin: true`, after a pan: every label still allowed where it is stays there exactly,
  whatever its priority. The solve only adds labels where the view has moved on.
* `pin: "yield"`, after a zoom: every label whose place is still good stays. It gives way
  only to a more important label that needs the place.
* A label on a leader was put aside for lack of room, which a zoom changes. Mark it
  `pin: false` in the warm start, and it is free to take a better place.

A camera over the 40 cities of the [priority tutorial](priority.md) pans, zooms in twice,
pans and zooms in again:

```python
--8<-- "examples/tutorials/python/stability.py:frames"
```

```text
zoom 1.0: <Result placed=34/40 hard_violations=0 omitted=6> None
zoom 1.0: <Result placed=35/40 hard_violations=0 omitted=5> {'moved': 0, 'added': 1, 'removed': 0, 'mean_displacement': 0.0}
zoom 1.3: <Result placed=38/40 hard_violations=0 omitted=2> {'moved': 0, 'added': 4, 'removed': 1, 'mean_displacement': 0.0}
zoom 1.7: <Result placed=40/40 hard_violations=0 omitted=0> {'moved': 4, 'added': 2, 'removed': 0, 'mean_displacement': 6.5}
zoom 1.7: <Result placed=40/40 hard_violations=0 omitted=0> {'moved': 0, 'added': 0, 'removed': 0, 'mean_displacement': 0.0}
zoom 2.2: <Result placed=38/40 hard_violations=0 omitted=2> {'moved': 0, 'added': 0, 'removed': 2, 'mean_displacement': 0.0}
```

`stats.flicker` counts the labels moved, added and removed since the previous frame,
including the overscan; each placement reports its `displacement`. After each pan, nothing
moved. After each zoom, labels came as space opened. Only one label beside its point moved,
for a more important one; the others that moved came back from leaders. Placed from
scratch instead, labels would move 8.2 px per frame rather than 1.3 px.

A pan in steps of 6 px compares pinned labels, a window, and labels kept inside the view:

```python
--8<-- "examples/tutorials/python/stability.py:border"
```

```text
pinned: of 307 labels in view, 0 moved and 0 went
window: of 307 labels in view, 0 moved and 0 went
contained: of 310 labels in view, 8 moved and 3 went
```

Kept inside the view, labels jump as their points reach the border. In the window, none
does on this small map. On a dense map, a warm start alone still moves some labels; a pin
moves none.

A pin has a price. With `pin: true`, an important item blocked by a pinned label waits
without a label until the next unpinned solve (`stats.priority_inversions` counts these). New labels are placed by the greedy pass alone,
and the layout depends on the path the view took. A pin also holds only what the problem
holds still: set label sizes yourself rather than with `priority.font_classes`, and pass
the same unrounded outlines in every view.

## Nesting

Labels nest when the priority is the same in every frame: stable `ids`, the same priority
values, and `strict` omission. Every label shown is then more important than every label
omitted, and zooming in only adds space. Only a label far out on a leader may have to give
way. In three of the four steps above, the labels nest.

```python
--8<-- "examples/tutorials/python/stability.py:nesting"
```

Use a priority that does not depend on the view, such as population or rank;
`outlierness` and `centrality` change as you pan. In a dense region, let important labels
cover the dots of minor places
([important labels over minor marks](priority.md#important-labels-over-minor-marks)), as the
map helpers do when you give them a priority.

## Street names

Streets and rivers are items with a `line` anchor, named along the line
([line anchors](shapes.md#line-anchors)). Pass each street whole: in a window, its name goes
on the longest piece in view, and a pinned pan keeps it in place. The rivers of the
[map of Europe](../gallery.md) are such items ([its script](gh:examples/showcase/europe.py)).

The Leaflet and MapLibre helpers take a street's coordinates as `line` and its drawn width
in px as `strokeWidth`, instead of `latLng` / `lngLat`. One layer may hold points and
lines. The helpers leave a winding street unnamed (`line_fallback: "none"`).

```js
--8<-- "examples/tutorials/js/browser/leaflet.mjs:streets"
```

## Keeping it fast

* **Solve about ten times per second**, not on every frame, with
  [smooth transitions](moving-points.md#smooth-transitions) in between.
* **Keep the overscan to a label's width.** It is solved like the view: 100 px around an
  800 × 600 view add two thirds more area.
* **Use a short time budget.** With `solver.time_budget_ms: 10`, a frame of a 77-node graph
  takes about 12 ms natively and 20 ms in JavaScript, and labels move about as little.
  Results stay deterministic ([the solver](../how-it-works/placement.md)).
* **Solve in a worker** for large maps (`createWorkerEngine`,
  [JavaScript](../reference/javascript.md)). The helpers abort an outdated solve when a
  new one starts.
