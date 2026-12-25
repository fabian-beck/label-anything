# label-anything

> **Experimental:** Label Anything is under active development. The problem format, the
> APIs and the placements can change without deprecation, but not in a patch version (0.1.1).

[Label Anything](https://fabian-beck.github.io/label-anything/) places labels on charts,
maps and diagrams so that they stay readable and cover nothing important. A call takes one
problem and returns one result, both as JSON values:

```rust
let problem = serde_json::json!({
    "canvas": {"width": 800, "height": 600},
    "items": [{"id": "a", "anchor": {"type": "point", "x": 100, "y": 100},
               "label": {"type": "text", "text": "Alpha"}}]
});
let result = label_anything::place(&problem).unwrap();
assert_eq!(result["stats"]["hard_violations"], 0);
```

```toml
[dependencies]
label-anything = "0.1.0"
serde_json = "1"
```

How to use it: [Get started with Rust](https://fabian-beck.github.io/label-anything/getting-started/rust/).
The problem format with all its options is in the
[reference](https://fabian-beck.github.io/label-anything/reference/). The feature `woff2`
reads WOFF2 fonts in `font.file`; TrueType and OpenType always work.

MIT License. The crate embeds the metrics of a subset of Noto Sans (SIL Open Font License
1.1) through `label-anything-text`.
