# @label-anything/svg

> **Experimental:** Label Anything is under active development. The problem format, the
> APIs and the placements can change without deprecation, but not in a patch version (0.1.1).

SVG backgrounds for [Label Anything](https://fabian-beck.github.io/label-anything/), a
label placement engine for charts, maps and diagrams, in TypeScript without
dependencies. The package parses an SVG document, resolves styles and transforms, and
returns what the document draws as polygons, polylines and text boxes in canvas pixels,
classified by CSS-like selectors. It has its own XML parser, so it also runs where there
is no `DOMParser`. The Rust crate `label-anything-svg` does the same.

To place labels, use [`@label-anything/core`](https://www.npmjs.com/package/@label-anything/core),
which builds on this package.

```ts
import { classify, parseSvg } from "@label-anything/svg";

const scene = parseSvg(`<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100">
  <rect width="200" height="100" fill="white"/>
  <circle id="p1" cx="50" cy="50" r="4" fill="steelblue"/>
  <text x="100" y="50" font-size="10">Label</text>
</svg>`);
if (!scene.ok) throw new Error(scene.error.message); // functions return results, never throw

const classified = classify(scene.value, [
  { selector: ":background", class: "ignore" }, // the white rectangle behind everything
  { selector: "text", class: "text" },
  { selector: "circle", class: "points" },
]); // everything else is "ink"
if (classified.ok) classified.value.map((c) => c.class); // ["points", "text"]
```

What the parser supports, and what it does not (clipping, masks, filters, markers, …):
[specification, section 4.5](https://github.com/fabian-beck/label-anything/blob/main/spec/spec.md#45-svg-backgrounds).

MIT License.
