# JavaScript and TypeScript

The API of `@label-anything/core`, `@label-anything/wasm` and `@label-anything/extras`. To
install them and make a first call, see [Get started](../getting-started/javascript.md).

`place(problem, options)` solves a [problem](problem.md), given as an object or as JSON text,
and returns the [result](result.md). The call is synchronous: solve large problems in a
[worker](#web-workers).

## Errors {#validate-errors}

`validate` returns the errors and warnings of a problem. `place` throws a `PlaceError` with
the errors ([codes](errors.md)).

```js
--8<-- "examples/tutorials/js/basics.mjs:validate"
```

## Options

The second argument of `place` takes what JSON cannot hold:

```js
--8<-- "examples/tutorials/js/basics.mjs:options"
```

| Option | Meaning |
|---|---|
| `measure(text, font)` | measures text with the fonts of the page. `font` has `family`, `weight`, `italic` and `size` in px. Return `{width, ascent, descent}` in px, or `null` for the bundled font. An empty `text` asks for the ascent and descent of the font, which make the height of the label boxes. |
| `priority(item, index)` | returns a score or `[tier, score]`, before the solve. It replaces `priority.terms` ([priority](../tutorials/priority.md)). |
| `cost(candidate)` | returns a number to add to the cost of a candidate `{itemId, box, leader}` |
| `progress(phase, fraction)` | is called during the phases `"greedy"` and `"local"` |
| `signal` | an `AbortSignal`, or any object with `aborted`, that ends the solve early. The result is valid but less optimized, and has `stats.cancelled`. |
| `raster` | the pixels of a background ([below](#raster-pixels-and-files)) |
| `readFile(path)` | reads the files that a problem names ([below](#raster-pixels-and-files)) |

An exception in a callback stops the solve, and `place` throws it.

## Raster pixels and files

`raster` passes pixels as `{width, height, data}` in RGBA, such as the `ImageData` of a
canvas. They replace the image of the first entry in `obstacles.raster`. Its other options
still apply; its `source` is required but not read.

```js
--8<-- "examples/tutorials/js/basics.mjs:pixels"
```

Files that a problem names (`obstacles.svg.path`, the `source` of an image, `font.file`) are
read with `readFile`, which returns a `Uint8Array` or a string. In Node, pass
`readFile: (path) => readFileSync(path)`. Without `readFile`, they are an error.

## Types

`LabelProblem` and `LabelResult` are the types of the JSON formats. Their parts are
`LabelItem`, `Anchor`, `Label`, `LabelPlacement`, `Box`, `Leader` and `Stats`, and for
geometry `Point`, `Polyline`, `Ring`, `Rect4` and `VectorLayer`. The
[declarations](gh:ts/packages/core/src/api.ts) are on GitHub.

## Size {#lean}

`@label-anything/core` adds about 205 kB (gzip) to a page, a quarter of it fonts.
`@label-anything/core/lean` leaves out the bundled fonts and the SVG and image backgrounds,
which makes 125 kB. It suits a page that measures text itself and gives its obstacles as
shapes:

```js
--8<-- "examples/tutorials/js/browser/lean.mjs:lean"
```

A problem that needs one of the missing parts throws a `PlaceError` that names it. If the
engine runs in a worker, the page itself needs no engine ([below](#without-the-engine)).

## WebAssembly

`@label-anything/wasm` has the API of `@label-anything/core`
([build and load it](../getting-started/javascript.md#webassembly)).

* **Loading.** `init()` fetches `label_anything_bg.wasm` from the folder of the script. Vite,
  webpack 5 and Parcel copy the file there; esbuild needs a loader for it. `init(input)`
  takes a URL, a `Response`, the bytes or a `WebAssembly.Module` instead, and
  `initSync(module)` loads without waiting, for example in a worker.
  [An example](gh:examples/web/index.html) shows a page without a bundler.
* **Size.** About 1 MB (gzip). `features()` lists what a build contains.
* **Speed.** The first solve is several times slower than the next ones, because the browser
  still compiles the module. Images are faster to decode with the browser
  (`createImageBitmap`) and to pass as [pixels](#raster-pixels-and-files).
* **Memory.** It grows to the needs of the largest solve and stays allocated.
* **Errors.** Its `PlaceError` is another class than that of `@label-anything/core`. To catch
  both, test `error.name === "PlaceError"`.

## Visualization libraries

The helpers of `@label-anything/extras` make a problem from what a library knows, solve it,
and draw the labels. None of the libraries is a dependency. All helpers take these options:

| Option | Meaning |
|---|---|
| `text`, `id`, `priority`, `attrs` | functions of the datum and its index |
| `font` | `{family, size, weight, style}`, for measuring and drawing |
| `leaders` | a [style](../tutorials/leaders.md), `false` for none, or the whole section `leaders` |
| `preset`, `avoid`, `placement`, `solver`, and `priority` as an object | as in the [problem](problem.md) |
| `padding` | px to keep free at the edge |
| `problem` | any other field of the problem |
| `engine` | `@label-anything/core` (default), `@label-anything/wasm` or a [worker](#web-workers) |
| `measure`, `placeOptions` | the [options](#options) of `place`; text is measured with a canvas by default |

Where a helper draws the labels itself, `fill`, `halo`, `leaderStroke`, `leaderWidth` and
`className` set their look.

### D3

`labelSelection(selection, text, options)` labels the selected elements. Everything else in
the same `<svg>` is an obstacle.

```js
--8<-- "examples/tutorials/js/browser/d3.mjs:d3"
```

`along: true` labels lines along them, such as the links of a graph
([node-link diagrams](../tutorials/node-link.md#edge-labels)).

### Observable Plot

`labelAnything(data, options)` is a text mark. Its labels avoid each other and the marks drawn
before it, so add it last. They may cover the grid.

```js
--8<-- "examples/tutorials/js/browser/plot.mjs:plot"
```

### Vega

`registerVegaTransform(vega)` adds a transform `labelAnything`, used like Vega's `label`:

```js
--8<-- "examples/tutorials/js/browser/vega.mjs:register"
```

```js
--8<-- "examples/tutorials/js/browser/vega.mjs:mark"
```

`avoidMarks` names the marks to avoid besides the labeled ones.

### Maps and graphs

Labels for Leaflet and MapLibre are solved again after every move, starting from the last
result ([pan and zoom maps](../tutorials/interactive-maps.md)). For Cytoscape and sigma, see
[node-link diagrams](../tutorials/node-link.md).

### A view of your own

`Overlay` draws labels in an `<svg>` over any element, such as your canvas with zoom and pan.
You say where the items are now. It solves, keeps the labels in place while the view only
pans, and moves them smoothly.

```js
--8<-- "examples/tutorials/js/browser/own-view.mjs:view"
```

With an engine in a worker, call `update()` as often as you like: while a solve runs, only the
newest view waits. Without a worker, call it
[about ten times per second](../tutorials/interactive-maps.md#keeping-it-fast) at most.

Its parts also work alone, for example to draw on a canvas:

| Part | Use |
|---|---|
| `LatestRunner` | runs one solve at a time, always for the newest view |
| `LabelMemory` | makes the next `warm_start` from the last result, moved along with the items |
| `LabelMotion` | [smooth transitions](../tutorials/moving-points.md#smooth-transitions) between results |
| `renderLabels`, `leaderPath` | draw a result into an SVG group |
| `canvasMeasure`, `cssFont` | measure text for `measure`, and the CSS font it uses |
| `buildProblem`, `resolveFont` | make a problem from the options of the helpers |
| `snapshotSvg` | makes markup for `obstacles.svg` from an `<svg>` on the page |

### Web Workers

In a worker, a solve does not block the page. The worker serves the engine of your choice:

```js
--8<-- "examples/tutorials/js/browser/label-worker.mjs:worker"
```

The page gets an engine whose `place` returns a promise:

```js
--8<-- "examples/tutorials/js/browser/worker.mjs:page"
```

Every helper takes it as `{ engine }`, except the Vega transform, which cannot wait.
`priority` and `cost` callbacks do not work in a worker; aborting a solve does.

The worker may prepare before it serves. WebAssembly needs `init()`. Text is measured in the
worker, which does not know the web fonts of the page: load them there too, or the labels get
the wrong size.

```js
import * as wasm from "@label-anything/wasm";
import { serveEngine } from "@label-anything/extras/worker";

const inter = new FontFace("Inter", "url(/fonts/inter.woff2)");
self.fonts.add(inter);
await Promise.all([wasm.init(), inter.load()]);
serveEngine(wasm);
```

On the page, too, wait for a web font before the first solve:
`await document.fonts.load("12px Inter")`.

#### Without the engine on the page {#without-the-engine}

The helpers import `@label-anything/core` in case they get no `engine`. If every solve runs in
a worker, leave it out with the condition `label-anything-external` in your bundler: Vite
`resolve.conditions` (add it to `defaultClientConditions`), esbuild `conditions`, webpack
`resolve.conditionNames`. The overlay and the worker engine are then 10 kB (gzip), not 215 kB.

## More exports {#api}

| Export | Package | Use |
|---|---|---|
| `renderDebugSvg(problem, result)` | both | draws the [debug overlay](../tutorials/debugging.md#the-debug-overlay) as SVG text |
| `VERSION` | both | the version |
| `isInitialized()` | `wasm` | whether the module is loaded |
| `placeWith(env, problem)`, `placeValidated(env, problem, report)` | `core` | solve with your own [environment](gh:ts/packages/core/README.md#custom-environments): clock, files, callbacks |
| `placeTraced(env, problem)` | `core` | also returns the steps of the solver, which [How it works](https://fabian-beck.github.io/label-anything/playground/explain.html) replays |
