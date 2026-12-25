# @label-anything/raster

> **Experimental:** Label Anything is under active development. The problem format, the
> APIs and the placements can change without deprecation, but not in a patch version (0.1.1).

Raster backgrounds for [Label Anything](https://fabian-beck.github.io/label-anything/),
a label placement engine for charts, maps and diagrams, in TypeScript without
dependencies. The package decodes an image, turns every pixel into a value between 0 and
1 in one of five modes, and averages the values into one coverage grid per class. The
Rust crate `label-anything-raster` returns the same grids.

To place labels, use [`@label-anything/core`](https://www.npmjs.com/package/@label-anything/core),
which builds on this package.

```ts
import { decode, process } from "@label-anything/raster";

const img = decode(pngBytes); // Uint8Array of a PNG file -> { width, height, data: RGBA8 }
const [ink] = process(
  img,
  { kind: "ink", background: null, threshold: 0.12, dilate: 1 }, // null = estimate
  "ink",
  { scale: 2, offset: [0, 0] }, // HiDPI: a 1600×1200 PNG covers an 800×600 canvas
  { originX: 0, originY: 0, cell: 2, cols: 400, rows: 300 },
);
ink.coverage; // Uint8Array(400 * 300), 0..255 = covered fraction of each cell
```

`process` returns one grid for the modes `ink`, `alpha`, `cost` and `saliency`, and one
per class for `classmap`. It never throws. Decoding throws a `RasterError` with a
`code`. The modes: [specification, section
4.6](https://github.com/fabian-beck/label-anything/blob/main/spec/spec.md#46-raster-backgrounds).

## Decoding

* **PNG**: `decode`, with a decoder of its own.
* **JPEG and WebP**: only `decodeAsync`, with the decoder of the platform (browsers, web
  workers, Deno), which also turns a photo upright by its EXIF orientation. These decoders
  differ slightly, and so can the grids. In Node.js, decode the image with a library of
  your choice, let it apply the orientation, and pass the pixels to `rgbaFromBytes`.
* **Raw RGBA**: `rgbaFromBytes` and `rgbaFromBase64`.

MIT License.
