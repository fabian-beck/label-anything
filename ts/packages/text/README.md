# @label-anything/text

> **Experimental:** Label Anything is under active development. The problem format, the
> APIs and the placements can change without deprecation, but not in a patch version (0.1.1).

Text measurement, line breaking, wrapping and truncation for [Label
Anything](https://fabian-beck.github.io/label-anything/), a label placement engine for
charts, maps and diagrams, in TypeScript without dependencies. The package has an
OpenType reader with simple shaping (advances and pair kerning) and a font book with a
bundled subset of Noto Sans (Latin, Greek, Cyrillic). The Rust crate
`label-anything-text` measures the same widths.

To place labels, use [`@label-anything/core`](https://www.npmjs.com/package/@label-anything/core),
which builds on this package.

```ts
import { bundledFontBook, greedyWrap, wrapVariants } from "@label-anything/text";

const book = bundledFontBook();
const font = book.font(book.resolve("default", 400, false));
font.width("AV", 12); // 14.388: two advances and their kerning

const measure = (s: string) => font.width(s, 12); // or any function, e.g. on a canvas context
greedyWrap("The quick brown fox", 90, measure); // ["The quick", "brown fox"]

// the layouts a label may take: balanced lines first
wrapVariants("The quick brown fox", { maxWidth: 100, maxLines: 2 }, { font, size: 12 })[0];
// { lines: ["The quick", "brown fox"], widths: [54.036, 56.58], truncated: false }
```

`Font.fromBytes(bytes)` reads your own TrueType or OpenType font. Scripts that need full
shaping (Arabic, Hebrew, Indic, Thai, …) get approximate widths; `needsComplexShaping(text)`
tells which texts these are, so that you can measure them yourself.

MIT License. The bundled font metrics are a subset of Noto Sans, Copyright 2022 The Noto
Project Authors, under the SIL Open Font License 1.1 (`OFL.txt`).
