# @label-anything/extras

> **Experimental:** Label Anything is still experimental and under active development.
> The API, the problem format and the placements can change without deprecation, but not in
> a patch version (0.1.1).

Label placement helpers for JavaScript visualization libraries. Each helper turns what the
library already knows (marks, scales, map projections, graph layouts) into a
[Label Anything](https://fabian-beck.github.io/label-anything/) problem, solves it, and
draws or applies the result:

| Import | For | What it does |
|---|---|---|
| `@label-anything/extras/d3` | d3 | `labelSelection(selection, text, options)` labels the selected SVG elements; the rest of the `<svg>` is the obstacle background |
| `@label-anything/extras/plot` | Observable Plot | `labelAnything(data, options)`: a text mark whose labels avoid each other and the marks drawn before it |
| `@label-anything/extras/vega` | Vega | `registerVegaTransform(vega)` adds a `labelAnything` transform (a drop-in for Vega's `label`) |
| `@label-anything/extras/leaflet` | Leaflet 1.x | `labelLayer(L, data, options)`: a layer for points and lines, re-solved after every move |
| `@label-anything/extras/maplibre` | MapLibre GL / Mapbox GL | `labelMapLibre(map, data, options)`: an SVG overlay for points and lines that follows the map |
| `@label-anything/extras/cytoscape` | Cytoscape.js since 3.12 | `labelCytoscape(cy, options)` positions Cytoscape's own node and edge labels |
| `@label-anything/extras/sigma` | sigma.js 3, and 2 since 2.3 | `labelSigma(renderer, options)` replaces sigma's label renderers |
| `@label-anything/extras/worker` | any | `createWorkerEngine(startWorker)` / `serveEngine(engine)`: solve in a Web Worker |
| `@label-anything/extras` | a view of your own | `Overlay` over any element that pans and zooms, and its parts (`LabelMotion`, `renderLabels`, `canvasMeasure`, ...) |

None of the libraries is a dependency (Observable Plot and sigma.js are optional peer
dependencies, of `/plot` and `/sigma`). The helpers solve with `@label-anything/core`, or
with the `engine` you pass.

```js
// d3: label the dots of a scatterplot; axes, grid and title are obstacles
import { labelSelection } from "@label-anything/extras/d3";
labelSelection(dots, (d) => d.name, { priority: (d) => d.population, preset: "scatter", leaders: "straight" });
```

On the documentation site: how to install it
([Get started](https://fabian-beck.github.io/label-anything/getting-started/javascript/#install)),
the helpers with tested examples
([Visualization libraries](https://fabian-beck.github.io/label-anything/reference/javascript/#visualization-libraries))
and the tutorials
[Pan and zoom maps](https://fabian-beck.github.io/label-anything/tutorials/interactive-maps/),
[Node-link diagrams](https://fabian-beck.github.io/label-anything/tutorials/node-link/) and
[Moving points](https://fabian-beck.github.io/label-anything/tutorials/moving-points/).
Every option is documented in the type declarations.

MIT License.
