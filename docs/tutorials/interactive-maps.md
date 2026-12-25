# Pan and zoom maps

A map is labeled again after every pan and zoom. Its labels should not move while you pan,
stay beside their points while you zoom, and be cut at the edge of the view rather than
jump inside. The Leaflet and MapLibre helpers do all of this, and `Overlay` does it for
[a view of your own](../reference/javascript.md#a-view-of-your-own) in JavaScript.
Elsewhere, three options do it: [`warm_start`](#warm-starts), its [`pin`](#pins), and
[`canvas.overscan`](#overscan).

## Leaflet

`labelLayer` from `@label-anything/extras/leaflet` is a Leaflet layer. After each move, it
collects the points in view and a little beyond, solves, and draws the labels in an SVG
pane.

```js
--8<-- "examples/tutorials/js/browser/leaflet.mjs:leaflet"
```

With the icon mark, labels avoid the whole pin, not just its tip. The type declarations
([`leaflet.ts`](gh:bindings/js-extras/src/leaflet.ts)) document every option.

## MapLibre GL and Mapbox GL

`labelMapLibre` draws labels in an SVG overlay that follows the map, with the same
options. `avoidLayers` turns the rendered features of style layers into obstacle classes
named after the layers.

```js
--8<-- "examples/tutorials/js/browser/maplibre.mjs:maplibre"
```

## Warm starts

Pass the previous result as `warm_start`. Each label then keeps its place beside its point
while the place is free. Otherwise it moves to a nearby place rather than to the other side
of the point.

## Overscan

A canvas keeps its labels inside. That suits a chart, but on a map that pans, labels would
jump as their points reach the edge. `canvas.overscan` makes the canvas a **window** on a
larger drawing:

* Labels are placed up to `overscan` beyond the view, about a label's width. They cross
  the view's edges and are cut there by whatever draws them.
* Pass the points farther out, too, say up to three times the overscan. Those beyond the
  overscan get no label (reason `outside`), but labels keep off their marks before they
  come into view.
* Pass areas and lines whole: each is labeled on its part in view.
* `canvas.region` gives the map's own bounds in view coordinates, so that labels stay on
  the map.

## Pins

`warm_start.pin` holds the labels of the previous result in place:

* `pin: true`, after a pan: no label moves as long as its place is allowed. The solve only
  adds labels where the view has moved on.
* `pin: "yield"`, after a zoom: labels stay, too, but give way to more important ones that
  need the place.
* A label on a leader had no room beside its point, and a zoom may change that. Mark it
  `pin: false` in the warm start, and it moves if there is a clearly better place.

A camera over the 40 cities of the [priority tutorial](priority.md) pans, zooms in twice,
pans and zooms in again. `world` holds the position of each city on the whole map, `pop` its
population:

```python
--8<-- "examples/tutorials/python/stability.py:frames"
```

```text
zoom 1.0: 39 labels, 0 moved, 0 added, 0 removed
zoom 1.0: 39 labels, 0 moved, 0 added, 0 removed
zoom 1.3: 39 labels, 1 moved, 1 added, 1 removed
zoom 1.7: 40 labels, 2 moved, 1 added, 0 removed
zoom 1.7: 40 labels, 0 moved, 0 added, 0 removed
zoom 2.2: 38 labels, 0 moved, 0 added, 2 removed
```

`stats.flicker` counts the labels moved, added and removed since the previous result. The
pans moved none. The two labels removed at the end lie outside the view.

With `pin: true`, an important item whose place is taken stays unlabeled until the next
solve without it. A pinned label can also lose its place because the problem changed: pass
the same unrounded outlines in every view, and set label sizes yourself rather than with
`priority.font_classes`, which depends on the items in view.

## Zooming in only adds labels

This holds when the priority is the same in every view: stable `ids`, the same priority
values, and `strict` omission. Use a priority that does not depend on the view, such as
population; `outlierness` and `centrality` change as you pan. In a dense region, let
important labels cover the dots of minor places
([important labels over minor marks](priority.md#important-labels-over-minor-marks)), as the
map helpers do when you give them a priority.

## Street names

Streets and rivers are items with a `line` anchor ([line anchors](shapes.md#line-anchors)).
Pass each street whole: its name goes on the longest piece in view. The Leaflet and
MapLibre helpers take a street's coordinates as `line` and its drawn width in px as
`strokeWidth`:

```js
--8<-- "examples/tutorials/js/browser/leaflet.mjs:streets"
```

## Keeping it fast

* **Solve about ten times per second**, not on every frame, with
  [smooth transitions](moving-points.md#smooth-transitions) in between.
* **Keep the overscan to a label's width.** It is solved like the view.
* **Use a short time budget**, such as `solver.time_budget_ms: 10`. It limits the local
  search. The passes before it always finish and take longer the more items there are.
* **Solve in a worker** for large maps
  ([Web Workers](../reference/javascript.md#web-workers)).
