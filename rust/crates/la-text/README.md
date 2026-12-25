# label-anything-text

> **Experimental:** Label Anything is under active development. The problem format, the
> APIs and the placements can change without deprecation, but not in a patch version (0.1.1).

Text measurement, line breaking, wrapping and truncation for [Label
Anything](https://fabian-beck.github.io/label-anything/), a label placement engine for
charts, maps and diagrams. The crate has an OpenType reader with simple shaping
(advances and pair kerning), full shaping with rustybuzz, and a font book with a bundled
subset of Noto Sans. The npm package `@label-anything/text` measures the same widths.

To place labels, use the crate [`label-anything`](https://crates.io/crates/label-anything),
which builds on this one.

```rust
use label_anything_text::{greedy_wrap, FontBook};

let book = FontBook::with_bundled();
let font = book.font(book.resolve("default", 400, false));
assert_eq!(font.width("AV", 12.0), 1199.0 * 12.0 / 1000.0); // two advances and their kerning

let measure = |s: &str| font.width(s, 12.0);
assert_eq!(greedy_wrap("The quick brown fox", 90.0, &measure), ["The quick", "brown fox"]);
```

Features: `bundled-font` (on by default; the metrics of Noto Sans Regular and Bold),
`shaping` (on by default; rustybuzz) and `woff2` (WOFF2 fonts). The crate does no I/O and
builds for `wasm32-unknown-unknown`.

MIT License. The embedded font metrics are a subset of Noto Sans, Copyright 2022 The Noto
Project Authors, under the SIL Open Font License 1.1 (`assets/OFL.txt`).
