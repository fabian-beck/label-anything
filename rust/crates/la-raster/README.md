# label-anything-raster

> **Experimental:** Label Anything is under active development. The problem format, the
> APIs and the placements can change without deprecation, but not in a patch version (0.1.1).

Raster backgrounds for [Label Anything](https://fabian-beck.github.io/label-anything/),
a label placement engine for charts, maps and diagrams. The crate decodes a PNG, JPEG or
WebP image (or takes raw RGBA), turns every pixel into a value between 0 and 1 in one of
five modes (`ink`, `alpha`, `cost`, `classmap`, `saliency`), and averages the values
into one coverage grid per class. The npm package `@label-anything/raster` returns the
same grids.

To place labels, use the crate [`label-anything`](https://crates.io/crates/label-anything),
which builds on this one.

```rust
use label_anything_raster::{process, GridSpec, Mode, RasterPlacement, Rgba};

// A 4×2 white image with one black pixel, on a canvas grid of 2 px cells.
let mut data = vec![255u8; 4 * 2 * 4];
data[4..7].copy_from_slice(&[0, 0, 0]);
let img = Rgba::new(4, 2, data).unwrap();
let grid = GridSpec { origin_x: 0.0, origin_y: 0.0, cell: 2.0, cols: 2, rows: 1 };
let mode = Mode::Ink { background: None, threshold: 0.12, dilate: 0 };
let out = process(&img, &mode, "ink", &RasterPlacement::default(), &grid);
assert_eq!(out[0].coverage, vec![64, 0]); // 1 of 4 pixels
```

Features: `decode` (on by default; PNG, JPEG and WebP) and `parallel` (several threads for
large base64 inputs). The crate builds for `wasm32-unknown-unknown` with and without
`decode`.

MIT License.
