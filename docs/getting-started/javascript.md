# JavaScript and TypeScript

Two packages implement the same API and give the same results:

* **`@label-anything/core`** is the engine in pure TypeScript, without native code or
  dependencies. It runs in browsers, workers, Node, Deno and Bun, and adds about 250 kB
  (gzip) to a page, or [half of that](../reference/javascript.md#lean) without the bundled
  fonts, SVG and raster backgrounds.
* **`@label-anything/wasm`** is the Rust core compiled to WebAssembly, about 1 MB. It adds
  full text shaping and decoders for PNG, JPEG and WebP images ([below](#webassembly)).

Switching between them changes only the import, so start with `core` unless you need what
`wasm` adds. `@label-anything/extras` adds helpers for
d3, Observable Plot, Vega, Leaflet, MapLibre, Cytoscape and sigma.

## Install

The packages are not on npm yet. Build them from a clone of the repository (Node ≥ 18).
Install the tarballs together: `@label-anything/core` depends on its siblings `text`, `svg`
and `raster`.

```sh
npm ci && npm run build
mkdir -p ../la-packages ../my-project         # the packages, and your project
npm pack -w @label-anything/text -w @label-anything/svg -w @label-anything/raster \
         -w @label-anything/core -w @label-anything/extras --pack-destination ../la-packages
cd ../my-project && npm install ../la-packages/*.tgz
```

Once they are published, `npm install @label-anything/core` installs the engine, and
`npm install @label-anything/extras` the helpers. Parcel and some TypeScript projects need
[a setting](../reference/javascript.md#bundlers) to find all parts of the packages.

## Place labels

You describe what to label as a *problem*: the canvas, and the items, each with an
*anchor* (the point, shape or line it belongs to) and a *label* (the text or box to place).
`place` returns where the labels go. In Node, save this as `first.mjs` and run `node first.mjs`:

```js
--8<-- "examples/tutorials/js/basics.mjs:place"
```

In TypeScript, give the problem its type: `const problem: LabelProblem = {`, with
`import { place, type LabelProblem } from "@label-anything/core"`. Otherwise `type: "point"`
counts as any string, and `place` rejects the problem.

## What comes back

`result.placements` has one entry per item, in input order:

* `box` is where the label goes: `x, y, w, h` in canvas pixels, origin top left, y down.
* `anchor_side` says where the label sits: `right`, `top-left`, …
* `leader` is the line from a distant label to its anchor.
* `placed` is `false` for an omitted label, and `reason` says why.

`result.stats` summarizes the solve ([the result format](../reference/result.md)).

## WebAssembly

In browsers and bundlers, call `await init()` once before the first solve of
`@label-anything/wasm`. In Node, the module loads on first use. This Node program solves the
problem of the [outliers tutorial](../tutorials/outliers.md), whose files are in
[`examples/tutorials/data`](gh:examples/tutorials/data):

```js
--8<-- "examples/tutorials/js/wasm.mjs:wasm"
```

It has no dependencies, so its tarball installs on its own. Building it needs a Rust
toolchain for WebAssembly ([its README](gh:ts/packages/wasm-adapter/README.md#building-from-source)):

```sh
npm run build:wasm -w @label-anything/wasm
npm pack -w @label-anything/wasm --pack-destination ../la-packages
cd ../my-project && npm install ../la-packages/label-anything-wasm-*.tgz
```

## Next

* [Label your outliers in 5 lines](../tutorials/outliers.md), then the other
  [tutorials](../tutorials/index.md).
* [The JavaScript API](../reference/javascript.md): validation, callbacks, raster pixels,
  types, loading WebAssembly, the helpers for visualization libraries and Web Workers.
* [How it works](https://fabian-beck.github.io/label-anything/playground/explain.html):
  step through a real solve, decision by decision.
