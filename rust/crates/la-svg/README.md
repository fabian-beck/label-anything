# label-anything-svg

> **Experimental:** Label Anything is under active development. The problem format, the
> APIs and the placements can change without deprecation, but not in a patch version (0.1.1).

SVG backgrounds for [Label Anything](https://fabian-beck.github.io/label-anything/), a
label placement engine for charts, maps and diagrams. The crate parses an SVG document,
resolves styles and transforms, and returns what the document draws as polygons,
polylines and text boxes in canvas pixels, classified by CSS-like selectors. It has no
dependencies outside the project. The npm package `@label-anything/svg` does the same in TypeScript.

To place labels, use the crate [`label-anything`](https://crates.io/crates/label-anything),
which builds on this one.

```rust
use label_anything_svg::{classify, parse, ClassRule, ParseOptions};

let svg = r#"<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100">
  <rect width="200" height="100" fill="white"/>
  <circle id="p1" cx="50" cy="50" r="4" fill="steelblue"/>
  <text x="100" y="50" font-size="10">Label</text>
</svg>"#;
let scene = parse(svg, &ParseOptions::default()).unwrap();
let rules = vec![
    ClassRule::new(":background", "ignore"),
    ClassRule::new("text", "text"),
    ClassRule::new("circle", "points"),
];
let classified = classify(&scene, &rules).unwrap();
assert_eq!(classified.len(), 2);
assert_eq!(classified[0].class, "points");
```

What the parser supports, and what it does not (clipping, masks, filters, markers, …):
[specification, section 4.5](https://github.com/fabian-beck/label-anything/blob/main/spec/spec.md#45-svg-backgrounds).
The feature `serde` derives `Serialize` for the data types.

MIT License.
