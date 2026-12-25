# JavaScript and TypeScript

Two packages have the same API and give the same results:

* **`@label-anything/core`** is the engine in TypeScript. It runs in browsers, workers,
  Node, Deno and Bun and adds about 215 kB (gzip) to a page, or
  [130 kB](../reference/javascript.md#lean) without the bundled fonts, SVG and raster
  backgrounds.
* **`@label-anything/wasm`** is the Rust engine compiled to WebAssembly, about 1 MB
  (gzip). It also shapes complex scripts such as Arabic and Thai, and reads JPEG and
  WebP images ([below](#webassembly)).

Only the import differs, so start with `core` and switch if you need to.
`@label-anything/extras` adds helpers for D3, Observable Plot, Vega, Leaflet, MapLibre,
Cytoscape and sigma.

## Install

The packages are not on npm yet. Build them in a clone of the repository (Node ≥ 18) and
install the tarballs together, as they depend on each other:

```sh
npm ci && npm run build
mkdir -p ../la-packages ../my-project
npm pack --pack-destination ../la-packages -w @label-anything/text \
    -w @label-anything/svg -w @label-anything/raster \
    -w @label-anything/core -w @label-anything/extras
cd ../my-project && npm install ../la-packages/*.tgz
```

Once they are published, `npm install @label-anything/core` installs the engine and
`npm install @label-anything/extras` the helpers. Parcel and some TypeScript projects need
[a setting](../reference/javascript.md#bundlers) to find all parts of the packages.

## Place labels

A *problem* is the canvas and the items to label. Each item has an *anchor*, the point,
shape or line it belongs to, and a *label*. `place` returns where the labels go. In Node,
save this as `first.mjs` and run `node first.mjs`:

```js
--8<-- "examples/tutorials/js/basics.mjs:place"
```

In TypeScript, give the problem its type: `const problem: LabelProblem = {`, with
`import { place, type LabelProblem } from "@label-anything/core"`. Otherwise `type: "point"`
counts as any string, and `place` rejects the problem.

## What comes back

`result.placements` has one entry per item, in input order:

* `box`: where the label goes, `x, y, w, h` in canvas pixels (origin top left, y down).
* `leader`: the line from a distant label to its anchor.
* `anchor_side`: where the label sits, such as `right` or `top-left`.
* `placed`: `false` for an omitted label; `reason` then says why.

`result.stats` summarizes the solve ([the result format](../reference/result.md)).

## WebAssembly

Call `await init()` once before the first solve. In Node, this is optional. The example
solves the problem of the [outliers tutorial](../tutorials/outliers.md), whose files are in
[`examples/tutorials/data`](gh:examples/tutorials/data):

```js
--8<-- "examples/tutorials/js/wasm.mjs:wasm"
```

`@label-anything/wasm` depends on no other package. Building it needs a Rust toolchain
for WebAssembly ([requirements](gh:ts/packages/wasm-adapter/README.md#building-from-source)):

```sh
npm run build:wasm -w @label-anything/wasm
npm pack -w @label-anything/wasm --pack-destination ../la-packages
cd ../my-project && npm install ../la-packages/label-anything-wasm-*.tgz
```

## Next

* [Tutorials](../tutorials/index.md), starting with
  [the outliers of a chart](../tutorials/outliers.md).
* [The JavaScript API](../reference/javascript.md): validation, callbacks, raster pixels,
  types, WebAssembly, the helpers for visualization libraries, and Web Workers.
