# Pan and zoom maps

A map is labeled again after every pan and zoom. Good labels then don't move while you
pan, stay beside their points while you zoom, and get cut at the edge of the view instead
of jumping inside. The Leaflet and MapLibre helpers do all of this, and `Overlay` does it for
[a view of your own](../reference/javascript.md#a-view-of-your-own) in JavaScript. Elsewhere,
three options do it: `warm_start`, its `pin`, and `canvas.overscan`.

## Leaflet

`labelLayer` from `@label-anything/extras/leaflet` is a layer for Leaflet 1.x. After each move, it
collects the points in view and a little beyond, solves, and draws the labels in an SVG
pane.

```js
--8<-- "examples/tutorials/js/browser/leaflet.mjs:leaflet"
```

The icon mark is Leaflet's default pin, so labels avoid the whole pin. Pass all the points that
are drawn: one without a text gets no label, and the labels of the others avoid it. The options
`overscan` and `pin` work as described [below](#the-view-is-a-window); the type declarations
([`leaflet.ts`](gh:bindings/js-extras/src/leaflet.ts)) document every option.

`setData` replaces the data. Give every datum an `id`, so that its label stays with it when rows
come, go or change their order. Without one, the number of the row counts, and many labels then
change their places beside their points.

The labels stay beside their points through a `flyTo` and a pinch. They are hidden for a quarter
of a second while Leaflet animates a step to another zoom level by itself: after the mouse wheel,
a zoom button or a double click, and at the end of a pinch.

## MapLibre GL and Mapbox GL

`labelMapLibre` draws labels in an SVG overlay that follows the map, with the same
options. `avoidLayers` turns the rendered features of style layers into obstacle classes
named after the layers: lines as wide and circles as large as they are drawn. (Of a symbol
layer, the map tells the points, not the size of the texts and icons.) When features come
after the map has stopped, because their tiles were still loading, it is labeled again, and
only the labels on such features move.

```js
--8<-- "examples/tutorials/js/browser/maplibre.mjs:maplibre"
```

## Warm starts

Pass the previous result as `warm_start`. Each label then keeps its place, moving with its
point, while the place is free. Otherwise it moves to a nearby place rather than to the
other side of its point.

## The view is a window

A canvas keeps its labels inside, which suits a chart but not a moving view: labels would
jump as their points reach the edge. `canvas.overscan` makes the canvas a **window** on a
larger drawing:

* Labels are placed up to `overscan` beyond the view, about a label's width. They cross
  the view's edges and are cut there by whatever draws them.
* Pass the points farther out too, say three times the overscan. Those beyond the
  overscan are **marks only** (reason `outside`): labels keep off them before they come
  in.
* Pass areas and lines whole. A street has its name on its longest piece in view. The name
  of a country comes in with its middle; once the middle lies beyond the overscan, it goes in
  the part in view.
* `canvas.region` gives the map's own bounds in view coordinates, so labels stay on the
  map.

## A pan moves no label

`warm_start.pin` holds the labels of a warm start in place:

* `pin: true`, after a pan: every label still allowed where it is stays there exactly.
  The solve only adds labels where the view has moved on, and gives the name of a street or a
  country that went out of view a new place in view. Labels in a margin (`boundary`) stay in
  it and follow their points along it.
* `pin: "yield"`, after a zoom or when texts or priorities have changed: every label whose
  place is still good stays. It gives way only to a more important label that needs the
  place.
* A label on a leader was put aside for lack of room, which a zoom changes. Mark it
  `pin: false` in the warm start: it takes the best place there is now, and stays where a
  move would gain too little.

On a globe or a tilted map, points come closer to each other as you pan, so a pinned label can
lose its place.

A camera over the 40 cities of the [priority tutorial](priority.md) pans, zooms in twice,
pans and zooms in again. The program runs in
[`examples/tutorials/data`](gh:examples/tutorials/data).

```python
--8<-- "examples/tutorials/python/stability.py:frames"
```

```text
zoom 1.0: <Result placed=39/40 hard_violations=0 omitted=1> None
zoom 1.0: <Result placed=39/40 hard_violations=0 omitted=1> {'moved': 0, 'added': 0, 'removed': 0, 'mean_displacement': 0.0}
zoom 1.3: <Result placed=39/40 hard_violations=0 omitted=1> {'moved': 1, 'added': 1, 'removed': 1, 'mean_displacement': 1.5}
zoom 1.7: <Result placed=40/40 hard_violations=0 omitted=0> {'moved': 2, 'added': 1, 'removed': 0, 'mean_displacement': 4.8}
zoom 1.7: <Result placed=40/40 hard_violations=0 omitted=0> {'moved': 0, 'added': 0, 'removed': 0, 'mean_displacement': 0.0}
zoom 2.2: <Result placed=38/40 hard_violations=0 omitted=2> {'moved': 0, 'added': 0, 'removed': 2, 'mean_displacement': 0.0}
```

`stats.flicker` counts the labels moved, added and removed since the previous frame.
After each pan, nothing moved. After each zoom, two or three labels changed; the two removed
at the end lie beyond the overscan by then.

A pin has a price: an important item blocked by a pinned label stays unlabeled until the
next unpinned solve. And it holds only what the problem holds still: pass the same
unrounded outlines in every view, and set label sizes yourself rather than with
`priority.font_classes`.

## Nesting

Zooming in should only add labels. It nearly always does when the priority is the same in
every frame: stable `ids`, the same priority values, and `strict` omission. Use a priority that does not
depend on the view, such as population; `outlierness` and `centrality` change as you pan.
In a dense region, let important labels cover the dots of minor places
([important labels over minor marks](priority.md#important-labels-over-minor-marks)), as the
map helpers do when you give them a priority.

## Street names

Streets and rivers are items with a `line` anchor ([line anchors](shapes.md#line-anchors)).
Pass each street whole: in a window, its name goes on the longest piece in view. The
Leaflet and MapLibre helpers take a street's coordinates as `line` and its drawn width in
px as `strokeWidth`. A datum without a line is a point. Put streets and places in one layer:
two layers on a map do not know each other, and their labels can overlap.

```js
--8<-- "examples/tutorials/js/browser/leaflet.mjs:streets"
```

While the map is zoomed or turned, a name stays at its place on the street and turns with it.

## Keeping it fast

* **Solve about ten times per second**, not on every frame, with
  [smooth transitions](moving-points.md#smooth-transitions) in between.
* **Keep the overscan to a label's width.** It is solved like the view.
* **Use a short time budget**, such as `solver.time_budget_ms: 10`. It shortens the local
  search, not the passes before it, which take longer the more items there are. Results
  stay deterministic (`stats.time_guard_hit` is `false`).
* **Solve in a worker** for large maps
  ([Web Workers](../reference/javascript.md#web-workers)).
