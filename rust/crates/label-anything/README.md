# label-anything

> **Experimental:** Label Anything is still experimental and under active development,
> mostly by an AI coding assistant (Claude Code) with limited human oversight. The API,
> the problem format and the placements can change without deprecation.

Rust facade of **Label Anything**, a label placement engine for charts, maps and
diagrams. One JSON problem in (`spec/schema/problem.v1.json`), one JSON result out.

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
label-anything = "0.1"
serde_json = "1"
```

How to use it — `place`, `place_json`, `validate`, `render_svg`, `place_with` and your own
`Env`, the default features and the crates it is made of:
[Get started: Rust](https://fabian-beck.github.io/label-anything/getting-started/rust/).
Besides the default features, `woff2` reads WOFF2 fonts in `font.file` (TrueType and
OpenType always work). The problem and result formats, the options and their defaults,
tutorials and a playground: <https://fabian-beck.github.io/label-anything/>.

MIT License. The crate embeds the metrics of a Noto Sans subset (SIL Open Font License
1.1) through `label-anything-text`.
