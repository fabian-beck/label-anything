# @label-anything/raster

> **Experimental:** Label Anything is still experimental and under active development.
> The API, the problem format and the placements can change without deprecation, but not in
> a patch version (0.1.1).

Raster backgrounds for the [Label Anything](https://fabian-beck.github.io/label-anything/)
label placement engine, in pure TypeScript with zero dependencies: decode an image, turn
every pixel into an obstacle value with one of five modes and area-average the values
into per-class coverage grids (spec §4.6). The results are **bit-identical** to the Rust
crate `label-anything-raster` (checked by `conformance/raster`).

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

`process` returns one entry for `ink`, `alpha`, `cost` and `saliency` and, for
`classmap`, one entry per class with coverage. It never throws; decoding errors are
`RasterError`s whose `code` is shared with Rust. The modes and their rules:
[spec §4.6](https://github.com/fabian-beck/label-anything/blob/main/spec/spec.md#46-raster-backgrounds).

## Decoding

* **PNG** is decoded by the built-in decoder, synchronously and identically to the Rust
  crate.
* **JPEG and WebP** are decoded only by `decodeAsync()`, with the platform decoder
  (`createImageBitmap` and `OffscreenCanvas`: browsers, web workers, Deno), which turns a
  photo upright by its EXIF orientation. In Node.js, decode them with a library of your
  choice, let it apply the orientation too, and pass the pixels to `rgbaFromBytes`.
  Platform decoders differ slightly, so coverage from JPEG and WebP is not guaranteed to
  be bit-identical across implementations.
* Raw RGBA (`rgbaFromBase64`, `rgbaFromBytes`) is always exact.

MIT License.
