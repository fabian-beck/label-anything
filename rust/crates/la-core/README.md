# label-anything-core

> **Experimental:** Label Anything is under active development. The problem format, the
> APIs and the placements can change without deprecation, but not in a patch version (0.1.1).

The solver of [Label Anything](https://fabian-beck.github.io/label-anything/), a label
placement engine for charts, maps and diagrams. It reads one problem and returns one
result, both as JSON values: the placed labels with their leaders, and the reasons for
the omitted ones. It does no I/O. Files, the clock, SVG backgrounds and callbacks come
through the trait `env::Env`.

To place labels, use the crate [`label-anything`](https://crates.io/crates/label-anything),
which builds on this one.

```rust
use label_anything_core::{env::BasicEnv, place};

let problem = serde_json::json!({
    "canvas": {"width": 400, "height": 300},
    "items": [{"id": "a", "anchor": {"type": "point", "x": 100, "y": 100},
               "label": {"type": "text", "text": "Alpha"}}]
});
let result = place(&problem, &BasicEnv).unwrap();
assert_eq!(result["stats"]["placed"], 1);
```

Features: `parallel` (several threads, with the same result) and `decode` (PNG, JPEG and
WebP backgrounds; raw RGBA always works). Without features, the crate builds for
`wasm32-unknown-unknown`.

The formats: [reference](https://fabian-beck.github.io/label-anything/reference/) and
[specification](https://github.com/fabian-beck/label-anything/blob/main/spec/spec.md).

MIT License.
