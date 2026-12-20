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

On the documentation site: how to install the packages
([Get started](https://fabian-beck.github.io/label-anything/getting-started/javascript/#install)),
the helpers with tested examples
([Visualization libraries](https://fabian-beck.github.io/label-anything/reference/javascript/#visualization-libraries)),
and the tutorials [Pan and zoom maps](https://fabian-beck.github.io/label-anything/tutorials/interactive-maps/),
[Node-link diagrams](https://fabian-beck.github.io/label-anything/tutorials/node-link/) and
[Moving points](https://fabian-beck.github.io/label-anything/tutorials/moving-points/).
This file lists the options.

## Engine

By default the helpers solve with `@label-anything/core` (pure TypeScript). To use the
WebAssembly build or a worker, pass `engine` or set it once:

```js
import * as wasm from "@label-anything/wasm";
import { setDefaultEngine } from "@label-anything/extras";
setDefaultEngine(wasm);
```

To solve in a worker with `createWorkerEngine(...)`, see
[Web Workers](https://fabian-beck.github.io/label-anything/reference/javascript/#web-workers).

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
| `measure` | text measurement (default: the browser canvas, in the CSS font the labels are drawn in; `false`: built-in metrics) |
| `placeOptions` | further solve options (`progress`, `signal`, `cost`) |

Drawn labels use the classes `la-labels`, `la-item`, `la-label` and `la-leader` (and
`data-id` attributes) for styling.

## Lines: edges, streets, rivers

The helpers that know lines make them [line anchors](https://fabian-beck.github.io/label-anything/tutorials/shapes/#line-anchors),
labeled along the line:

| Helper | Lines | Options |
|---|---|---|
| `labelSelection` (d3) | selected elements that draw one open stroked line (`<line>`, `<polyline>`, an unfilled `<path>` of one subpath) | `along: true` or `(d, i) => boolean` (default `false`: every element is a mark with its label beside it) |
| `labelLayer` (Leaflet), `labelMapLibre` | data with a `line` | `line: (d) => [[lat, lng], …]` (MapLibre: `[[lng, lat], …]`, the coordinates of a `LineString`), `strokeWidth` in px (a number or `(d) => number`, default 1); `latLng` / `lngLat` is then needed only for data that are points |
| `labelCytoscape` | every visible edge with a label | `edgeLabels` (default `true`), `edgeText: (edge) => string` (default: the edge's `label` style); the helper sets the edge's `text-margin-x/y` and `text-rotation` |
| `labelSigma` | the edges with a label | `edgeLabels` (default: sigma's `renderEdgeLabels` setting), `edgeText: (key, attrs) => string`; their ids in the result are `edge:<key>` |

The map helpers set `line_fallback: "none"` on their line items, so a name lies along its
line or is left out; the graph helpers keep the fallback, a label beside the middle of an
edge that bends too much. A labeled line is not an obstacle of other labels; list it under
`obstacles` (`avoidEdges`, `avoidLayers`) where they should keep off it. `renderLabels`
turns such a label about the center of its box (`placement.rotation`), and warm starts,
pins and transitions treat it like any label: it follows the middle of its line. For an
overlay of your own, an `OverlayItem` takes `line` (its points) and `width`, with
`lineMiddle(points)` as its `x`, `y`.

## Panning and zooming

The Leaflet, MapLibre and sigma.js helpers keep their labels stable while the view moves,
with the options `overscan` and `pin`
([Pan and zoom maps](https://fabian-beck.github.io/label-anything/tutorials/interactive-maps/),
[ADR motion/windows](https://github.com/fabian-beck/label-anything/blob/main/docs/adr/motion/windows.md),
[ADR motion/pinned-labels](https://github.com/fabian-beck/label-anything/blob/main/docs/adr/motion/pinned-labels.md)).
They compare the view with that of the labels shown: the zoom for Leaflet, also bearing
and pitch for MapLibre, the camera's ratio and angle and the graph for sigma. When only
the position changed, the solve is pinned with `pin: true`; otherwise with
`pin: "yield"`, and a label on a leader is free to take a better place. The helpers also
pass the points up to three times the overscan beyond the view, which get no label there
(reason `outside`), so that labels in the overscan keep off the marks that come in next.

For an overlay of your own, `resolveOverscan`, `marksMargin` and `inView` give the same
margins. `Overlay` takes `overscan`, and pins by what `viewKey()` returns: a number or
string for everything but the position (the zoom, a rotation), compared with `===` to
what it returned for the labels shown. `LabelMemory.warmStart(anchors, pin)` builds the
warm start of either kind (`true`, `"yield"`). To keep a label somewhere else than
beside its item's anchor, give `LabelMemory` and `LabelMotion` another point for it: a
name inside an area goes with its own middle, and stays there on a map that is zoomed.

## Smooth transitions

`LabelMotion` draws a sequence of results calmly
([Moving points](https://fabian-beck.github.io/label-anything/tutorials/moving-points/#smooth-transitions)
shows how to use it). The Leaflet, MapLibre and sigma.js helpers use it with the option
`transition` (default 300 ms; 0 draws each solve as it is). The options of `LabelMotion`
([ADR motion/label-motion](https://github.com/fabian-beck/label-anything/blob/main/docs/adr/motion/label-motion.md)):

| Option | Default | |
|---|---|---|
| `duration` | 300 | ms of a glide or fade; 0 draws every result as it is |
| `moveDelay` | 500 | ms a moved label stays until its new place has held (it moves at once when a label at the new place needs the room or it covers another item's point) |
| `holdTime` | 500 | ms a label stays after it left the results |
| `appearDelay` | 250 | ms a new label waits; it shows only if it is still placed then |
| `collisions` | `true` | of two labels that meet between solves, the less important makes way |
| `jump` | 2 | label heights: longer moves fade out and in instead of gliding (`Infinity`: always glide) |
| `fadeInFirst` | `false` | the first result fades in too |
