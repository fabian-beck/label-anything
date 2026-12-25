# @label-anything/extras

> **Experimental:** Label Anything is under active development. The problem format, the
> APIs and the placements can change without deprecation, but not in a patch version (0.1.1).

Helpers that label the charts, maps and graphs of JavaScript visualization libraries with
[Label Anything](https://fabian-beck.github.io/label-anything/). Each one takes the marks
and scales from the library, places the labels, and draws them:

| `@label-anything/extras` | For | What it does |
|---|---|---|
| `/d3` | D3 | `labelSelection(selection, text, options)` labels the selected SVG elements; the rest of the `<svg>` is an obstacle |
| `/plot` | Observable Plot | `labelAnything(data, options)` is a text mark whose labels avoid each other and the marks drawn before it |
| `/vega` | Vega | `registerVegaTransform(vega)` adds a `labelAnything` transform, used like Vega's `label` |
| `/leaflet` | Leaflet 1.x | `labelLayer(L, data, options)` is a layer for points and lines, labeled again after every move |
| `/maplibre` | MapLibre GL, Mapbox GL | `labelMapLibre(map, data, options)` is an SVG overlay for points and lines that follows the map |
| `/cytoscape` | Cytoscape.js ≥ 3.12 | `labelCytoscape(cy, options)` positions Cytoscape's own node and edge labels |
| `/sigma` | sigma.js 3, and 2 from 2.3 on | `labelSigma(renderer, options)` replaces sigma's label renderers |
| `/worker` | any | `createWorkerEngine(startWorker)` and `serveEngine(engine)` solve in a Web Worker |
| (the package itself) | a view of your own | `Overlay` labels any element that pans and zooms; its parts are exported, too (`LabelMotion`, `renderLabels`, `canvasMeasure`, …) |

```js
import { labelSelection } from "@label-anything/extras/d3";

// the dots of a scatterplot; axes, grid and title are obstacles
labelSelection(dots, (d) => d.name, {
  priority: (d) => d.population,
  preset: "scatter",
  leaders: "straight",
});
```

None of the libraries is a dependency (Observable Plot and sigma.js are optional peer
dependencies).
The helpers solve with `@label-anything/core`, or with the `engine` you pass.

How to install them: [Get started with
JavaScript](https://fabian-beck.github.io/label-anything/getting-started/javascript/#install).
Examples for every library: [Visualization
libraries](https://fabian-beck.github.io/label-anything/reference/javascript/#visualization-libraries).
The type declarations document every option.

MIT License.
