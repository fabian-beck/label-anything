# Get started

Every package reads the same problem and returns the same result, both JSON. Pick the one
for your environment:

| Environment | Package | Page |
|---|---|---|
| Python ≥ 3.9 | `label-anything`; plotting helpers `label-anything-extras` | [Python](python.md) |
| Browsers, Node, Deno, Bun | `@label-anything/core` (TypeScript) or `@label-anything/wasm` (the Rust core) | [JavaScript and TypeScript](javascript.md) |
| d3, Observable Plot, Vega, Leaflet, MapLibre, Cytoscape, sigma | `@label-anything/extras` | [JavaScript and TypeScript](../reference/javascript.md#visualization-libraries) |
| Java 17+ | `io.github.fabian-beck:label-anything` (Maven) | [Java](java.md) |
| C, C++, Go, anything with a C FFI | `liblabelanything` and `label_anything.h` | [C and Go](c-go.md) |
| Shell, or any language that runs processes or speaks HTTP | `label-anything` or `label-anything-ts` | [Command line and HTTP](cli.md) |
| Rust | the crate `label-anything` | [Rust](rust.md) |

One version covers every package. While it is 0.x, a minor version (0.2.0) may change the
formats, the APIs and the placements without deprecation. A patch version (0.1.1) changes
nothing that these pages describe, except to fix an error.

!!! note "Not in the package registries yet"

    The packages are not on PyPI, npm, Maven Central or crates.io yet. Each page shows how
    to build its package from a clone of the repository:

    ```sh
    git clone https://github.com/fabian-beck/label-anything
    ```

## The smallest problem

A problem needs only `items`. Each item has an `anchor`, where the labeled feature is, and
a `label`, what to place. Everything else has a [default](../reference/defaults.md).

```json
{
  "canvas": { "width": 400, "height": 300 },
  "items": [
    { "id": "a", "anchor": { "type": "point", "x": 100, "y": 100 }, "label": { "type": "text", "text": "Alpha" } },
    { "id": "b", "anchor": { "type": "point", "x": 104, "y": 102 }, "label": { "type": "text", "text": "Beta" } }
  ]
}
```

The result has one placement per item, in input order:

* `box`: where the label goes, in canvas pixels (origin top left, y down);
* `leader`: the line to its anchor, if it has one;
* `reason`: for an omitted label, why.

`stats` summarizes the solve ([the result format](../reference/result.md)).

Next: the [tutorials](../tutorials/index.md) solve typical tasks step by step;
[How it works](https://fabian-beck.github.io/label-anything/playground/explain.html)
steps through a real solve.
