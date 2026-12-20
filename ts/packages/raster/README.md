# @label-anything/raster

> **Experimental:** Label Anything is still experimental and under active development,
> mostly by an AI coding assistant (Claude Code) with limited human oversight. The API,
> the problem format and the placements can change without deprecation.

Raster backgrounds for the [Label Anything](https://github.com/fabian-beck/label-anything)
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

## API

```ts
interface Rgba { readonly width: number; readonly height: number; readonly data: Uint8Array | Uint8ClampedArray }
function decode(bytes: Uint8Array | ArrayBuffer): Rgba;                 // PNG (sync)
function decodeAsync(bytes: Uint8Array | ArrayBuffer): Promise<Rgba>;   // PNG, JPEG, WebP
function decodeSource(src: string): Rgba;                                // data: URL or bare base64 (PNG)
function decodeSourceAsync(src: string): Promise<Rgba>;
function rgbaFromBase64(width: number, height: number, b64: string): Rgba;
function rgbaFromBytes(width: number, height: number, data: Uint8Array | Uint8ClampedArray | ArrayBuffer): Rgba; // no copy
function isValidRgba(img: Rgba): boolean;
function sniffFormat(bytes: Uint8Array | ArrayBuffer): "png" | "jpeg" | "webp" | null;
function decodeBase64(text: string): Uint8Array;  // without Buffer/atob
function sourceBytes(src: string): Uint8Array;    // bytes of a data: URL or base64

interface GridSpec { originX: number; originY: number; cell: number; cols: number; rows: number }
interface RasterPlacement { scale: number; offset: readonly [number, number] }
type Mode =
  | { kind: "ink"; background?: Rgb | null; threshold: number; dilate: number }
  | { kind: "alpha"; threshold: number }
  | { kind: "cost"; invert: boolean }
  | { kind: "classmap"; palette: ReadonlyArray<readonly [Rgb, string]>; tolerance: number;
      unmatchedInk: boolean; background?: Rgb | null; inkThreshold: number }
  | { kind: "saliency" };
interface ClassCoverage { readonly class: string; readonly coverage: Uint8Array }
function process(img: Rgba, mode: Mode, className: string, place: RasterPlacement, grid: GridSpec): ClassCoverage[];

function estimateBackground(img: Rgba): Rgb;
function srgbToOklab(rgb: readonly [number, number, number]): Oklab;
function parseHexColor(s: string): Rgb | null;  // "#rgb" | "#rrggbb"
function oklabDistance(p: ArrayLike<number>, q: ArrayLike<number>): number;
function cbrt(x: number): number;               // the deterministic cube root of the spec
class RasterError extends Error { readonly code: RasterErrorCode }
const MAX_DECODED_BYTES: number;                // 512 MiB
```

`process` returns one entry for `ink`, `alpha`, `cost` and `saliency` (named
`className`) and, for `classmap`, one entry per class with coverage in palette order
(then `"ink"` for unmatched pixels). Invalid geometry or pixel data gives zero coverage;
it never throws. The modes, their exact rules and their defaults:
[spec §4.6](https://github.com/fabian-beck/label-anything/blob/main/spec/spec.md#46-raster-backgrounds),
[defaults](https://fabian-beck.github.io/label-anything/reference/defaults/).

Decoding errors are `RasterError`s whose `code` is shared with Rust
([the codes](https://fabian-beck.github.io/label-anything/reference/errors/#errors-while-preparing)).

## Decoding support and limitations

* **PNG** is decoded by the built-in decoder, synchronously and identically to the Rust
  crate, by the rules of spec §4.6.
* **JPEG and WebP are not decoded synchronously**: `decode()` throws `unsupported`.
  `decodeAsync()` decodes them with the platform decoder — `createImageBitmap` +
  `OffscreenCanvas` (browsers, web workers, Deno) with `premultiplyAlpha: "none"` and
  `colorSpaceConversion: "none"` — and throws `unsupported` where these APIs are missing,
  e.g. in **Node.js**. There, decode with a library of your choice and pass the pixels
  to `rgbaFromBytes`. Platform-decoded pixels can differ slightly from the Rust decoder
  (JPEG IDCT/upsampling differ between decoders; canvases store premultiplied alpha), so
  coverage from JPEG/WebP is not guaranteed to be bit-identical across implementations.
* Raw RGBA (`rgbaFromBase64`, `rgbaFromBytes`) is always exact.

## Performance

`process` is O(pixels + cells): per-colour results are memoized, the area averaging is
separable and streams raster rows through a small ring of grid rows, and dilation is
O(cells). On a 2048×2048 raster with 2 px cells (Node 22, 2.1 GHz Xeon, shared machine),
`ink` takes about 22–30 ms on line art and about 110–140 ms on photographic content with
~860 000 distinct colours (dominated by the exact OKLab evaluations); `alpha` and `cost`
take 30–40 ms, `saliency` about 230–250 ms. Run `node ts/packages/raster/bench/bench.mjs`
(after building) to measure; it prints the same coverage checksums as
`cargo run --release -p label-anything-raster --example bench`.
