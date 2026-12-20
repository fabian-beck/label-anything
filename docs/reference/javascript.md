# JavaScript and TypeScript

The API of `@label-anything/core`, `@label-anything/wasm` and `@label-anything/extras`. To
install them and make a first call, see
[Get started: JavaScript and TypeScript](../getting-started/javascript.md).

`place(problem, options?)` takes the problem as an object or as JSON text, and returns the
[result](result.md). The problem must be JSON-serializable: what JSON cannot hold, such as
functions and pixels, goes into the second argument ([options](#options)). `place` is
synchronous and never modifies the problem.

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
| `cost(candidate)` | returns an extra cost (a finite number) per candidate `{itemId, box, leader}` |
| `progress(phase, fraction)` | called as each phase starts (`"greedy"`, `"local"`), per priority band and every 256 local-search moves |
| `signal` | an `AbortSignal` or any object with `aborted`: the solve stops improving and returns a valid result with `stats.cancelled` ([the solver](../how-it-works/placement.md)) |
| `raster` | background pixels ([below](#raster-pixels-and-files)) |
| `readFile(path)` | the engine's only file access ([below](#raster-pixels-and-files)) |

An exception in a callback stops the solve and is rethrown from `place`.

## Raster pixels and files

`raster` passes background pixels directly, e.g. an `ImageData` from a canvas. They
replace the image of the first `obstacles.raster` entry. That entry's options (mode,
class, scale) still apply.

```js
--8<-- "examples/tutorials/js/basics.mjs:pixels"
```

Files named in the problem (`obstacles.svg.path`, a raster `source`, a font `file`) are
read through `readFile`. It returns a `Uint8Array` or a string of UTF-8 text. In Node,
use `readFile: (path) => readFileSync(path)`. Without it, naming a file is an error.

## Debug overlay

`renderDebugSvg` draws [the debug overlay](../how-it-works/debugging.md) of a result:

```js
--8<-- "examples/tutorials/js/basics.mjs:debug"
```

## Types

The types are generated from the JSON Schemas:

* `LabelProblem` and `LabelResult`;
* their parts: `LabelItem` (an entry of `items`), `Anchor`, `Label`, `LabelPlacement` (an
  entry of `placements`), `Box`, `Leader` and `Stats`.

A problem built in code is type-checked:

```ts
import { place, type LabelItem, type LabelPlacement } from "@label-anything/core";

const items: LabelItem[] = cities.map((c) => ({
  id: c.id,
  anchor: { type: "point", x: c.x, y: c.y },
  label: { type: "text", text: c.name },
}));
const placed: LabelPlacement[] = place({ canvas: { width: 800, height: 600 }, items }).placements.filter((p) => p.placed);
```

## WebAssembly

`@label-anything/wasm` has the API of `@label-anything/core`. The
[quick start](../getting-started/javascript.md#webassembly) shows how to build and load
it.

* **Loading.** `init()` fetches `label_anything_bg.wasm` from next to the glue code; serve
  it as `application/wasm`. Bundlers that understand `new URL("…", import.meta.url)` copy
  the file: Vite, webpack 5, Parcel, esbuild with a loader. `init(input)` loads it from a
  URL, a `Response`, the bytes or a compiled `WebAssembly.Module`. `initSync(bytesOrModule)`
  loads it synchronously, e.g. in a worker that received the module. Without a bundler,
  map the package with an import map ([`examples/web/`](gh:examples/web/index.html)).
* **Size.** About 980 KB gzip with full text shaping, the SVG backend and the PNG, JPEG
  and WebP decoders. Without the decoders, about 800 KB. `features()` lists what is
  compiled in. Raster pixels work in every build. In browsers, it is faster to decode
  images with the platform (`createImageBitmap`, a canvas) and pass the pixels.
* **Speed.** The solver is about 10 % slower than the native core. The first call after
  `init()` is several times slower than later ones, while V8 compiles the module. A short
  warm-up solve helps.
* **Errors.** A crash inside the module is a bug. It surfaces as an `Error` starting with
  `label-anything: internal error`, and the next call gets a fresh instance. `PlaceError`
  has the same shape as in `@label-anything/core` but is a different class. To catch both,
  test `error.name === "PlaceError"`.

**Limitations.**

* `place` blocks its thread: solve large problems in a [worker](#web-workers).
* A plain `AbortSignal` cannot change during a synchronous call, even in a worker. To
  cancel from outside, pass an object whose `aborted` getter reads shared memory:
  `Atomics.load` on a `SharedArrayBuffer`. Browsers allow that only with cross-origin
  isolation.
* Memory grows to the needs of the largest solve and is freed only with the instance.
* Text is measured with the bundled Noto Sans, a font file read through `readFile`, or
  your `measure` callback.

## Visualization libraries

The helpers of `@label-anything/extras` work in three steps:

1. They turn what a library knows (marks, scales, projections, layouts) into a problem.
2. They solve it with `@label-anything/core`, or with the `engine` you pass: the
   WebAssembly module, a worker.
3. They draw or apply the result.

They measure labels with the browser's canvas, in the CSS font the labels are drawn in.
None of the libraries is a dependency.

### d3

`labelSelection(selection, text, options)` labels the selected elements. Everything else
drawn in the same `<svg>` is an obstacle.

```js
--8<-- "examples/tutorials/js/browser/d3.mjs:d3"
```

With `along: true`, selected elements that draw a line are labeled along it, turned to
its direction. Examples are the `<line>`s of a graph's links and the `<path>`s of roads
([node-link diagrams](../tutorials/node-link.md)).

### Observable Plot

`labelAnything(data, options)` is a text mark. Its labels avoid each other and the marks
drawn before it, so add it last.

```js
--8<-- "examples/tutorials/js/browser/plot.mjs:plot"
```

### Vega

`registerVegaTransform(vega)` adds a `labelAnything` transform, a drop-in alternative to
Vega's `label` transform. Avoided marks become obstacle classes named after the marks.

```js
--8<-- "examples/tutorials/js/browser/vega.mjs:register"
```

```js
--8<-- "examples/tutorials/js/browser/vega.mjs:mark"
```

### Maps and graphs

Leaflet and MapLibre layers solve again after every move, starting from the previous
result ([pan and zoom maps](../tutorials/interactive-maps.md)). Data with a `line` are
streets and rivers, named along them. Cytoscape and sigma:
[node-link diagrams](../tutorials/node-link.md), with the labels of edges along their
lines.

### Web Workers

`createWorkerEngine(worker)` returns an asynchronous engine. The worker runs the engine of
your choice. Every helper accepts it except the Vega transform, which must return its
result at once.

```js
--8<-- "examples/tutorials/js/browser/worker.mjs:worker"
```

```js
--8<-- "examples/tutorials/js/browser/worker.mjs:page"
```

Text is then measured in the worker, with `OffscreenCanvas` where available. `priority`
and `cost` callbacks cannot cross into the worker.

## All exports {#api}

Besides the functions above:

* `@label-anything/wasm` exports `isInitialized`.
* `@label-anything/core` exports `placeWith(env, problem)` and
  `placeValidated(env, problem, report)` for custom environments: clock, files, callbacks
  (see its [README](gh:ts/packages/core/README.md)).
* `@label-anything/core` exports `placeTraced(env, problem)`. It also returns the trace of
  the solver's decisions, which the
  [explainer](https://fabian-beck.github.io/label-anything/playground/explain.html)
  replays.

??? abstract "The definition: `ts/packages/core/src/api.ts`"

    ```ts
    --8<-- "ts/packages/core/src/api.ts"
    ```

The programs on this page are in [`examples/tutorials/js`](gh:examples/tutorials/js).
