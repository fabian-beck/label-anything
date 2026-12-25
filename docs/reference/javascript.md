# JavaScript and TypeScript

The API of `@label-anything/core`, `@label-anything/wasm` and `@label-anything/extras`. To
install them and make a first call, see
[Get started: JavaScript and TypeScript](../getting-started/javascript.md). The first examples
of this page continue its program.

`place(problem, options?)` takes the problem as an object or as JSON text, and returns the
[result](result.md). The problem must be JSON-serializable: functions and pixels go into
the second argument ([options](#options)). `place` is synchronous and never modifies the
problem.

## Validate, errors

`validate` reports errors without throwing. `place` throws a `PlaceError`
([codes](errors.md)):

```js
--8<-- "examples/tutorials/js/basics.mjs:validate"
```

## Options

The second argument of `place` takes functions and data that JSON cannot hold:

```js
--8<-- "examples/tutorials/js/basics.mjs:options"
```

| Option | |
|---|---|
| `measure(text, font)` | measures text with the page's fonts (`font = {family, weight, italic, size}`), e.g. with `CanvasRenderingContext2D.measureText`. Returns `{width, ascent, descent}` in px, or `null` for the built-in measurement. Called with `""` for a font's vertical metrics, which label boxes then span; with the bundled fonts, boxes fit the ink of the text. |
| `priority(item, index)` | returns a score or `[tier, score]` per item, called once before the solve. It replaces `priority.terms`; tier rules, `required` and ties still apply ([priority](../tutorials/priority.md)). |
| `cost(candidate)` | returns an extra cost ≥ 0 per candidate `{itemId, box, leader}` |
| `progress(phase, fraction)` | called as each phase starts (`"greedy"`, `"local"`), per priority band and every 256 local-search moves |
| `signal` | an `AbortSignal` or any object with `aborted`: the solve stops improving and returns a valid result with `stats.cancelled` |
| `raster` | background pixels ([below](#raster-pixels-and-files)) |
| `readFile(path)` | the engine's only file access ([below](#raster-pixels-and-files)) |

An exception in a callback stops the solve and is rethrown from `place`. Any other option is a
`TypeError`.

## Raster pixels and files

`raster` passes background pixels directly, e.g. an `ImageData` from a canvas. They
replace the image of the first `obstacles.raster` entry, whose options (mode, class, scale)
still apply.

```js
--8<-- "examples/tutorials/js/basics.mjs:pixels"
```

Files named in the problem (`obstacles.svg.path`, a raster `source`, a font `file`) are
read through `readFile`. It returns a `Uint8Array` or a string of UTF-8 text. In Node,
use `readFile: (path) => readFileSync(path)`. Without it, naming a file is an error.

## Types

The types are generated from the JSON Schemas: `LabelProblem` and `LabelResult`, and their
parts `LabelItem` (an entry of `items`), `Anchor`, `Label`, `LabelPlacement` (an entry of
`placements`), `Box`, `Leader` and `Stats`. For the geometry of a problem there are `Point`
(`[x, y]`), `Polyline`, `Ring`, `Rect4` and `VectorLayer`.

## Size, and a lean entry {#lean}

`@label-anything/core` adds about 610 kB of minified JavaScript to a page (215 kB gzip), a
quarter of it the bundled fonts. `@label-anything/core/lean` has the same `place`, `validate` and
`placeWith` without the fonts, SVG and raster backgrounds: about 365 kB (130 kB gzip). It
suits a page that measures text itself and describes its obstacles as geometry:

```js
--8<-- "examples/tutorials/js/browser/lean.mjs:lean"
```

A problem that needs one of the missing parts throws a `PlaceError` that names it. With an
engine in a [worker](#web-workers), the page itself needs none
([below](#without-the-engine)).

## WebAssembly

`@label-anything/wasm` has the API of `@label-anything/core`. The
[quick start](../getting-started/javascript.md#webassembly) shows how to build and load
it.

* **Loading.** `init()` fetches `label_anything_bg.wasm` from next to the glue code; serve
  it as `application/wasm`. Vite, webpack 5 and Parcel copy the file, esbuild needs
  [a hint](#bundlers). `init(input)` loads it from a URL, a `Response`, the bytes or a compiled
  `WebAssembly.Module`. `initSync(bytesOrModule)` loads it synchronously, e.g. in a worker that
  received the module. Without a bundler, map the package with an import map
  ([`examples/web/`](gh:examples/web/index.html)).
* **Size.** About 1 MB gzip, or 0.9 MB without the image decoders. `features()`
  lists what is compiled in. Raster pixels work in every build; in browsers, it is faster
  to decode images with the platform (`createImageBitmap`, a canvas) and pass the pixels.
* **Speed.** The first call after `init()` is several times slower than later ones, while
  V8 compiles the module; a short warm-up solve helps.
* **Errors.** `PlaceError` has the same shape as in `@label-anything/core` but is a
  different class. To catch both, test `error.name === "PlaceError"`. A crash inside the
  module is a bug: an `Error` starting with `label-anything: internal error`, after which
  the next call gets a fresh instance.

**Limitations.**

* `place` blocks its thread: solve large problems in a [worker](#web-workers).
* A plain `AbortSignal` cannot change during a synchronous call, even in a worker. To
  cancel from outside, pass an object whose `aborted` getter reads shared memory
  (`Atomics.load` on a `SharedArrayBuffer`), which browsers allow only with cross-origin
  isolation.
* Memory grows to the needs of the largest solve and is freed only with the instance.
* Text is measured with the bundled Noto Sans, a font file read through `readFile`, or
  your `measure` callback.

## Bundlers and TypeScript {#bundlers}

Vite, webpack 5 and most other tools need no settings. These do:

* **TypeScript** finds `@label-anything/core/lean` and the helpers (`@label-anything/extras/d3`,
  …) when `moduleResolution` is `bundler`, `node16` or `nodenext`, but not when it is `node`.
  Before version 5.7, it needs `skipLibCheck`, too.
* **Parcel** finds them with `"@parcel/resolver-default": { "packageExports": true }` in
  `package.json`.
* **esbuild** copies the WebAssembly module with the option `--loader:.wasm=file` when you
  import its address:

    ```js
    import { init } from "@label-anything/wasm";
    import url from "@label-anything/wasm/label_anything_bg.wasm";
    await init(url);
    ```

* **Vite 5 to 7** need `optimizeDeps: { exclude: ["@label-anything/wasm"] }` to load the
  WebAssembly module from their development server.
* **Next.js** needs `serverExternalPackages: ["@label-anything/wasm"]` in `next.config.mjs` to
  use the WebAssembly package on the server. **SvelteKit** and other tools that bundle the
  server leave a package out if it is in the `dependencies` of `package.json`, not in the
  `devDependencies`.
* A **content security policy** has to allow the WebAssembly module with `'wasm-unsafe-eval'` in
  its `script-src`.

## Visualization libraries

The helpers of `@label-anything/extras` turn what a library knows (marks, scales,
projections, layouts) into a problem, solve it, and draw or apply the result. They solve
with `@label-anything/core`, or with the `engine` you pass: the WebAssembly module, a
[worker](#web-workers). None of the libraries is a dependency.

The options `text`, `id` and `priority` take a function of the datum or the name of a field.
What the helpers have no option for goes into `problem`: `problem: { degrade: ["omit"] }`. An
option that there is not, or of the wrong kind, is an error that names the likely one.

With a `priority`, an important label may
[cover the marks](../tutorials/priority.md#important-labels-over-minor-marks) of less
important items, which then have no label. `avoid: { label: { lower_items: "hard" } }` keeps
every mark in view.

`decorate(text, placement)` is called for each `<text>` element that a helper draws, to add a
title or an event handler. A map draws its labels again in every frame: there, a label keeps
its element while its text, font and size stay the same and it sits on the same side of its
item, and `decorate` is called for new elements only. To style a label later, find its element
by `data-id`. Except in Plot, the labels let the mouse through to the marks or the map below: a
label with a title or a click handler needs `text.style.pointerEvents = "auto"`.

### Fonts, colours and scripts {#helper-fonts}

The helpers measure labels with the browser's canvas, in the CSS font the labels are drawn in.
Where a helper draws them itself, style sheets can change their colours (classes `la-label` and
`la-leader`), but not the font and spacing they were measured in.

* `font.family` is a name or a list of names, as in CSS, without `var()`. Wait for a web font
  before the first solve, or solve again when it has loaded:
  `await document.fonts.load("12px Inter", "Łódź")`. The second argument is a text of the
  labels: a web font comes in parts, each for some scripts.
* On a map, labels are dark on a white `halo`, whatever the colours of the page. With another
  halo, set `fill` and `leaderStroke` too: they are the page's text colour by default.
* Arabic and Hebrew labels read from right to left on every page. The parts of a composite `row`
  always run from left to right.
* In an `<svg>` that is shown smaller than its `viewBox`, labels shrink like the other texts of
  the chart: draw it in the size it is shown in, or give it a larger `font.size`.
* Without a browser, as in Node with jsdom, there is no canvas. Give the engine the font's file:

    ```js
    labelSelection(dots, (d) => d.name, {
      font: { family: "Inter", size: 12 },
      problem: { defaults: { font: { size: 12, file: "fonts/Inter.ttf" } } },
      placeOptions: { readFile: (path) => readFileSync(path) },
    });
    ```

### d3

`labelSelection(selection, text, options)` labels the selected elements. Everything else
drawn in the same `<svg>` is an obstacle. The chart must be in the page and visible: its size,
fonts and styles are read from there. Of an `<svg>` that is not in the page yet, only the
attributes and inline styles count.

```js
--8<-- "examples/tutorials/js/browser/d3.mjs:d3"
```

Call it again after each redraw, also when no element is left. The new labels replace the old
ones, above everything else in the `<svg>`; to draw them elsewhere, pass a group of your own
as `container`. Small multiples, each in an `<svg>` of its own, need a call for each.

With `along: true`, selected elements that draw a line, such as the `<line>`s of a graph's
links, are labeled along it ([node-link diagrams](../tutorials/node-link.md)).

The slices of a pie with thin ones among them need `avoid: { leader: { items: 0.5 } }`, so that
the leaders of these find a way out across their neighbours.

### Observable Plot

`labelAnything(data, options)` is a text mark. Its labels avoid each other and the marks
drawn before it, so add it last. They may cover the lines of Plot's grid. In a faceted plot,
they stay in their facet. The mark takes the options of `Plot.text` (`fill`, `title`,
`lineWidth`, …), but for those that place or turn the text (`dx`, `textAnchor`, `rotate`, …).
After a transform such as `Plot.groupX`, `priority` and `attrs` get the rows of a group.

```js
--8<-- "examples/tutorials/js/browser/plot.mjs:plot"
```

### Vega

`registerVegaTransform(vega)` adds a `labelAnything` transform to Vega 5.15 or newer, a drop-in
alternative to Vega's `label` transform. Avoided marks become obstacle classes named after the
marks. Labels never touch what is drawn of them, unless `options`, further fields of the problem
as JSON text, gives them a cost: `"options": "{\"avoid\": {\"label\": {\"trend\": 0.5}}}"`.
Of the parameters of `label`, `anchor`, `offset`, `lineAnchor`, `markIndex` and `method` have no
effect, and Vega does not say so.

```js
--8<-- "examples/tutorials/js/browser/vega.mjs:register"
```

```js
--8<-- "examples/tutorials/js/browser/vega.mjs:mark"
```

Vega's types do not know the transform. In TypeScript, write it as
`{ type: "labelAnything", … } as unknown as vega.Transforms`.

### Maps and graphs

Leaflet and MapLibre layers solve again after every move, starting from the previous
result ([pan and zoom maps](../tutorials/interactive-maps.md)). Data with a `line` are
streets and rivers, named along them. For Cytoscape and sigma, see
[node-link diagrams](../tutorials/node-link.md).

### A view of your own

`Overlay` is what the map helpers are made of. It draws labels in an `<svg>` over any
element, such as your canvas with zoom and pan: you say where the items are now, it solves,
pins the labels while the view only pans, and moves them smoothly. (For
[points that move](../tutorials/moving-points.md) themselves, `pin: false` is calmer.) For an
item with a `line`, `positions` gives the points of the line: the label stays at its place on
it and turns with it.

```js
--8<-- "examples/tutorials/js/browser/own-view.mjs:view"
```

With an engine in a worker, call `update()` as often as you like: while a solve runs, only
the newest view waits. An engine on the page solves at once, so call it
[about ten times per second](../tutorials/interactive-maps.md#keeping-it-fast) at most.

Its parts can be used alone, for a canvas or WebGL renderer for instance:

| | |
|---|---|
| `LatestRunner` | runs one solve at a time, always for the newest view |
| `LabelMemory` | turns the last result into the next `warm_start`, moved along with the items |
| `moveLabel` | the entry of `warm_start` for one label whose item has moved |
| `LabelMotion` | [smooth transitions](../tutorials/moving-points.md#smooth-transitions) between results; with an anchor `[x, y, direction]`, a label turns with its line |
| `renderLabels`, `leaderPath` | draw a result into an SVG group; a label that only moves keeps its element, unless you pass another `decorate` |
| `canvasMeasure`, `cssFont` | text measurement for `measure`, and the CSS font it measures |
| `buildProblem`, `resolveFont` | the options shared by the helpers, as a problem |
| `snapshotSvg` | a drawn `<svg>` as markup for `obstacles.svg` |

### Web Workers

`createWorkerEngine(startWorker)` returns an asynchronous engine. The worker runs the engine
of your choice. Every helper accepts it except the Vega transform, which must return its
result at once.

The worker is a file of its own, which serves the engine:

```js
--8<-- "examples/tutorials/js/browser/label-worker.js:worker"
```

The page starts it with the first solve. One worker engine serves all charts and maps of a
page; more of them take longer.

```js
--8<-- "examples/tutorials/js/browser/worker.mjs:page"
```

`priority` and `cost` callbacks cannot cross into the worker. When the worker does not load, or
throws, the solves reject; when it never calls `serveEngine`, they stay pending.

An engine that has to be prepared, such as the WebAssembly module, is served as a promise.
Solves asked for meanwhile wait, and reject when the preparation fails:

```js
import * as wasm from "@label-anything/wasm";
import { serveEngine } from "@label-anything/extras/worker";

serveEngine(wasm.init().then(() => wasm));
```

**Web fonts** have to be loaded in the worker too. Text is measured there, with
`OffscreenCanvas` where available. A worker does not see the page's `@font-face` rules and would
measure a fallback font: labels get the wrong size, without a warning. In `label-worker.js`,
instead of `serveEngine(core)`:

```js
const inter = new FontFace("Inter", "url(/fonts/inter.woff2)");
self.fonts.add(inter);
serveEngine(inter.load().then(() => core));
```

On the page, too, [wait for the font](#helper-fonts).

#### Without the engine on the page {#without-the-engine}

The helpers import `@label-anything/core` for when they are given no `engine`. When every
solve runs in a worker, leave it out of the page (30 kB instead of 650 kB for an overlay and
the worker engine) with the condition `label-anything-external` in your bundler: Vite
`resolve.conditions` (add it to `defaultClientConditions`), esbuild `conditions`, webpack
`resolve.conditionNames`.

## All exports {#api}

Besides the functions above:

* Both packages export `renderDebugSvg(problem, result)`, which draws
  [the debug overlay](../tutorials/debugging.md) of a result as SVG text. It reads no files:
  for an SVG background given by its `path`, set `output.debug_svg` in the solve instead.
* `@label-anything/wasm` exports `isInitialized`.
* `@label-anything/core` exports `placeWith(env, problem)` and
  `placeValidated(env, problem, report)` for custom environments: clock, files, callbacks
  (see its [README](gh:ts/packages/core/README.md)).
* `@label-anything/core` exports `placeTraced(env, problem)`. It also returns the trace of
  the solver's decisions, which the
  [explainer](https://fabian-beck.github.io/label-anything/playground/explain.html)
  replays.

??? abstract "The type definitions"

    ```ts
    --8<-- "ts/packages/core/src/api.ts"
    ```
