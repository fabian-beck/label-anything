# @label-anything/extras

> **Experimental:** Label Anything is still experimental and under active development,
> mostly by an AI coding assistant (Claude Code) with limited human oversight. The API,
> the problem format and the placements can change without deprecation.

Label placement helpers for JavaScript visualization libraries. Each helper turns what the
library already knows (marks, scales, map projections, graph layouts) into a Label Anything
problem, solves it, and draws or applies the result:

| Import | For | What it does |
|---|---|---|
| `@label-anything/extras/d3` | d3 | `labelSelection(selection, text, options)` labels the selected SVG elements, lines along their direction with `along`; the rest of the `<svg>` is the obstacle background |
| `@label-anything/extras/plot` | Observable Plot | `labelAnything(data, options)`: a text mark whose labels avoid each other and the marks drawn before it |
| `@label-anything/extras/vega` | Vega | `registerVegaTransform(vega)` adds a `labelAnything` transform (a drop-in for Vega's `label`) |
| `@label-anything/extras/leaflet` | Leaflet | `labelLayer(L, data, options)`: a layer for points and lines (streets, rivers), re-solved after every move, warm-started from the previous result, its labels cut at the map's edge |
| `@label-anything/extras/maplibre` | MapLibre GL / Mapbox GL | `labelMapLibre(map, data, options)`: an SVG overlay for points and lines that follows the map and avoids rendered features of chosen layers |
| `@label-anything/extras/cytoscape` | Cytoscape.js | `labelCytoscape(cy, options)` positions Cytoscape's own node labels, and its edge labels along the edges |
| `@label-anything/extras/sigma` | sigma.js v2/v3 | `labelSigma(renderer, options)` replaces sigma's label renderer, and its edge label renderer with `edgeLabels` |
| `@label-anything/extras/worker` | any | `createWorkerEngine(worker)` / `serveEngine(engine)`: solve in a Web Worker |

None of the libraries is a dependency: the helpers use only the methods listed in their
`…Like` interfaces (Observable Plot is an optional peer dependency of `/plot`).

The helpers that draw the labels themselves render what the engine returns, including
wrapped lines and shrunk fonts. Vega and Cytoscape draw their own text and the helpers
only move it, so there labels are never wrapped or shrunk: the degradation ladder leaves
out `wrap`, `truncate` and `shrink`, and a label that does not fit is left out instead.

## Engine

By default the helpers solve with `@label-anything/core` (pure TypeScript). To use the
WebAssembly build or a worker, pass `engine` or set it once:

```js
import * as wasm from "@label-anything/wasm";
import { setDefaultEngine } from "@label-anything/extras";
setDefaultEngine(wasm);
```

Interactive helpers (maps, graphs, the Plot mark) also accept asynchronous engines such as
`createWorkerEngine(...)`; only the newest solve is applied when updates overlap.

## Examples

```js
// d3: label the dots of a scatterplot; axes, grid and title are obstacles
import { labelSelection } from "@label-anything/extras/d3";
labelSelection(dots, (d) => d.name, { priority: (d) => d.population, preset: "scatter", leaders: "straight" });

// Observable Plot
import * as Plot from "@observablehq/plot";
import { labelAnything } from "@label-anything/extras/plot";
Plot.plot({ marks: [Plot.dot(cars, { x: "power", y: "economy" }), labelAnything(cars, { x: "power", y: "economy", text: "name" })] });

// Leaflet: labels next to the default marker pins, larger cities first
import L from "leaflet";
import { labelLayer } from "@label-anything/extras/leaflet";
labelLayer(L, cities, { latLng: (d) => [d.lat, d.lon], text: "name", id: (d) => d.id, priority: (d) => d.population, mark: { shape: "icon", w: 25, h: 41 } }).addTo(map);
```

```json
{ "type": "text", "from": {"data": "points"},
  "encode": {"enter": {"text": {"field": "datum.name"}}},
  "transform": [{ "type": "labelAnything", "size": {"signal": "[width, height]"},
                  "avoidMarks": ["trend"], "priority": "datum.datum.population" }] }
```

## Lines: edges, streets, rivers

A line is labeled along it (a `line` anchor of the problem): the label is turned to the
line's direction and stands above or below the line, or on a line at least as wide as the
label's font size. The helpers that know lines make them such anchors:

| Helper | Lines | Options |
|---|---|---|
| `labelSelection` (d3) | selected elements that draw one open stroked line (`<line>`, `<polyline>`, an unfilled `<path>` of one subpath) | `along: true` or `(d, i) => boolean` (default `false`: every element is a mark with its label beside it) |
| `labelLayer` (Leaflet), `labelMapLibre` | data with a `line` | `line: (d) => [[lat, lng], …]` (MapLibre: `[[lng, lat], …]`, the coordinates of a `LineString`), `strokeWidth` in px (a number or `(d) => number`, default 1); `latLng` / `lngLat` is then needed only for data that are points |
| `labelCytoscape` | every visible edge with a label | `edgeLabels` (default `true`), `edgeText: (edge) => string` (default: the edge's `label` style); the helper sets the edge's `text-margin-x/y` and `text-rotation` |
| `labelSigma` | the edges with a label | `edgeLabels` (default: sigma's `renderEdgeLabels` setting), `edgeText: (key, attrs) => string`; their ids in the result are `edge:<key>` |

```js
// d3: the links of a graph
labelSelection(links, (d) => d.relation, { along: true, preset: "graph" });

// Leaflet: street names; a street 16 px wide carries its name, a lane has it beside it
labelLayer(L, streets, { line: (d) => d.latLngs, text: "name", id: (d) => d.id, strokeWidth: (d) => d.width }).addTo(map);
```

Pass a line whole, however far it runs beyond the view: on a map it is named on the
longest piece in view. On the maps a name lies along its line or is left out: the
helpers set `line_fallback: "none"` on their line items, since a street's name beside a
point of the street reads as a stray label. The graph helpers keep the fallback, a label
beside the middle of an edge that bends too much. A labeled line is not an obstacle of other labels; list it under
`obstacles` (`avoidEdges`, `avoidLayers`) where they should keep off it. `renderLabels`
turns such a label about the center of its box (`placement.rotation`), and warm starts,
pins and transitions treat it like any label: it follows the middle of its line.
`placement: { line_rotation: 0 }` keeps every label upright. For an overlay of your own,
an `OverlayItem` takes `line` (its points) and `width`, with `lineMiddle(points)` as its
`x`, `y`.

## Options shared by all helpers

| Option | Meaning |
|---|---|
| `engine` | solver (default `@label-anything/core`) |
| `text` | accessor `(d, i) => string \| label object`, or a field name |
| `id` | stable ids, needed to keep labels in place across updates (default: index) |
| `priority` | `(d, i) => number` (higher is kept first) or the problem's `priority` section; with a priority, important labels may cover the dots of less important items, which then go unlabeled (`avoid` `lower_items` 10 / 2.5 unless you set it) |
| `attrs` | per-item data for priority terms and expressions |
| `preset`, `avoid`, `placement`, `solver` | the problem sections of the same name |
| `leaders` | `false`, a style (`"straight"`, `"elbow"`, ...) or the `leaders` section |
| `font` | `{family, size, weight, style}`; labels are drawn in exactly this font |
| `padding` | keep labels this far inside the view |
| `problem` | any other problem fields, merged last |
| `measure` | text measurement (default: the browser canvas; `false`: built-in metrics) |
| `placeOptions` | further solve options (`progress`, `signal`, `cost`) |

Labels are measured with the browser's canvas (`measureText`) in the same CSS font they
are drawn with, so boxes match the rendering. Drawn labels use the classes `la-labels`,
`la-item`, `la-label` and `la-leader` (and `data-id` attributes) for styling.

## Stability

Interactive helpers keep the previous result and pass it, moved with the anchors, as
`warm_start`: labels keep their side while you pan or zoom and only move when they must.
Use stable `id`s and the same `priority` across updates so that label sets nest when
zooming (labels are only added or removed in priority order).

The Leaflet, MapLibre and sigma.js helpers treat the view as a window on a larger drawing
(`canvas.overscan`): points up to `overscan` px beyond the view are labeled as well, and a
label at the border keeps its place while the view moves and is cut there, instead of
changing sides to stay inside
([ADR motion/windows](https://github.com/fabian-beck/label-anything/blob/main/docs/adr/motion/windows.md)).

| Option | Default | |
|---|---|---|
| `overscan` | 8 × the font size (96 px at 12 px) | px beyond the view that are labeled as well, about a label's width; `false`: only what is in view is labeled, every label inside the view |
| `pin` | `true` | the labels keep their places (`warm_start.pin`): while the view is only panned, every one exactly, and labels are only added where the view has moved on; after a zoom those beside their points, giving way to more important ones; `false`: warm starts alone, which keep most labels |

**No label moves while the view is panned.** The helpers compare the view with that of
the labels shown: the zoom for Leaflet, also bearing and pitch for MapLibre, the camera's
ratio and angle and the graph for sigma. When only the position changed, the solve is
pinned with `pin: true`. For labels in the overscan to keep off the marks that come in
next, the helpers also pass the points up to three times the overscan beyond the view,
which get no label there (reason `outside`). This pin gives way to nothing: a more
important point that comes in next to a pinned label waits for its label until the next
zoom.

**After a zoom, the labels stay beside their points.** They move with their points, so
most can keep their places; the solve is pinned with `pin: "yield"`. A label whose place
is no longer good (another point's mark lies there now, or a more important label needs
it) is placed anew, labels come as room opens and go as it closes, and a label on a
leader is free to take a better place
([ADR motion/pinned-labels](https://github.com/fabian-beck/label-anything/blob/main/docs/adr/motion/pinned-labels.md)).

For an overlay of your own, `resolveOverscan`, `marksMargin` and `inView` give the same
margins. `Overlay` takes `overscan`, and pins by what `viewKey()` returns: a number or
string for everything but the position (the zoom, a rotation), compared with `===` to
what it returned for the labels shown. `LabelMemory.warmStart(anchors, pin)` builds the
warm start of either kind (`true`, `"yield"`). To keep a label somewhere else than
beside its item's anchor, give `LabelMemory` and `LabelMotion` another point for it: a
name inside an area goes with its own middle, and stays there on a map that is zoomed.

## Smooth transitions

After a solve, the Leaflet, MapLibre and sigma.js helpers do not redraw the labels at
once: labels glide into their new places and fade in and out (option `transition`,
default 300 ms; 0 draws each solve as it is). The same is available for any renderer:

```js
import { LabelMotion, renderLabels } from "@label-anything/extras";

const motion = new LabelMotion();              // the defaults below
motion.target(result);                         // after every solve
const frame = motion.frame(anchors);           // every animation frame while motion.moving
renderLabels(group, frame.result, { font, opacity: frame.opacity, leaderOpacity: frame.leaderOpacity });
```

`anchors` maps item ids to their current positions, so labels follow moving points
between solves. The transitions are calm by design ([ADR motion/label-motion](https://github.com/fabian-beck/label-anything/blob/main/docs/adr/motion/label-motion.md)):

| Option | Default | |
|---|---|---|
| `duration` | 300 | ms of a glide or fade; 0 draws every result as it is |
| `moveDelay` | 500 | ms a moved label stays until its new place has held (it moves at once when a label at the new place needs the room or it covers another item's point) |
| `holdTime` | 500 | ms a label stays after it left the results |
| `appearDelay` | 250 | ms a new label waits; it shows only if it is still placed then |
| `collisions` | `true` | of two labels that meet between solves, the less important makes way |
| `jump` | 2 | label heights: longer moves fade out and in instead of gliding (`Infinity`: always glide) |
| `fadeInFirst` | `false` | the first result fades in too |
