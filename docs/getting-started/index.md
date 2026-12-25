# Get started

Every package takes the same problem and returns the same result. Pick the one for your
environment:

| Environment | Package |
|---|---|
| [Python](python.md) ≥ 3.9 | `label-anything`; with helpers for matplotlib, Plotly and seaborn: `label-anything-extras` |
| [JavaScript and TypeScript](javascript.md) in browsers, Node, Deno and Bun | `@label-anything/core`; helpers for D3, Observable Plot, Vega, Leaflet, MapLibre, Cytoscape and sigma: `@label-anything/extras` |
| [Java](java.md) ≥ 17 | `io.github.fabian-beck:label-anything` |
| [Rust](rust.md) | `label-anything` |
| [C and Go](c-go.md), and any language that can call C | `liblabelanything` |
| [Command line and HTTP](cli.md), for any other language | `label-anything` |

One version covers every package. Label Anything is experimental: any release can change the
formats, the APIs and the placements without deprecation. So use an exact version, such as
`0.1.0`, and look at your labels again when you update.

!!! note "Not in the package registries yet"

    PyPI, npm, Maven Central and crates.io do not have the packages yet. Each page shows
    how to build its package in a clone of the repository:

    ```sh
    git clone https://github.com/fabian-beck/label-anything
    ```

## The smallest problem

A problem needs only `items`. Each item has an `anchor`, the place to label, and a
`label`. Everything else has a [default](../reference/defaults.md).

```json
{
  "canvas": { "width": 400, "height": 300 },
  "items": [
    { "id": "a", "anchor": { "type": "point", "x": 100, "y": 100 },
      "label": { "type": "text", "text": "Alpha" } },
    { "id": "b", "anchor": { "type": "point", "x": 104, "y": 102 },
      "label": { "type": "text", "text": "Beta" } }
  ]
}
```

The result has one placement per item, in the same order:

* `box`: where the label goes, in canvas pixels (origin top left, y down);
* `leader`: the line to its anchor, if it has one;
* `reason`: why the label was omitted, if it was.

The [result format](../reference/result.md) lists all fields.

## Next

* [Tutorials](../tutorials/index.md): typical tasks, step by step.
* [How it works](https://fabian-beck.github.io/label-anything/playground/explain.html):
  follow a real solve, one decision at a time.
