# Python

`label-anything` is the Python binding of the Rust engine: one typed wheel for CPython
≥ 3.9, without dependencies. `label-anything-extras` adds helpers for matplotlib, Plotly
and seaborn.

## Install

The packages are not on PyPI yet. Build the wheel from a clone of the repository; this
needs Rust ≥ 1.88 and [maturin](https://www.maturin.rs/):

```sh
pip install maturin
maturin build --release -m rust/crates/la-py/Cargo.toml
pip install rust/target/wheels/label_anything-*.whl bindings/python-extras
pip install matplotlib plotly seaborn      # the plotting libraries you use
```

Once they are published, `pip install label-anything` installs the engine, and
`pip install "label-anything-extras[matplotlib]"` the helpers (also `plotly`, `seaborn`,
`all`).

## Place labels

`la.place` takes the anchors, the labels and every option as a keyword:

```python
--8<-- "examples/tutorials/python/basics.py:one-call"
```

Anchors are in canvas pixels, with the origin at the top left and y pointing down. With
`transform` or `y_axis`, they can be data coordinates ([the problem format](../reference/problem.md)).
Every option you leave out has a [default](../reference/defaults.md).

## What comes back

`res.placements` holds one `Placement` per item, in input order:

* `box` is where the label goes: `x, y, w, h` in canvas pixels.
* `leader` is the line from a distant label to its anchor, or `None`.
* `anchor_side` says where the label sits: `right`, `top-left`, …
* `placed` is `False` for an omitted label, and `reason` says why.

`res.to_svg()` draws the [debug overlay](../tutorials/debugging.md): what the solve saw
and chose.

## Label a matplotlib chart {#matplotlib}

`label_points` from `label_anything_extras.matplotlib` labels points of a finished figure.
Its labels avoid what is already drawn. The example reads `points.csv` from
[`examples/tutorials/data`](gh:examples/tutorials/data):

```python
--8<-- "examples/tutorials/python/helpers_matplotlib.py:matplotlib"
```

![Output of the matplotlib helper](../assets/figures/matplotlib.png){ width="560" }

The `priority` decides which points get the 15 labels. A label may then cover points of lower
priority; `avoid={"lower_items": "hard"}` keeps every point in view.

Call the helper once the figure is final: its size, layout, axis limits and legends. A label
that does not fit is omitted; it keeps its size unless you add a `shrink` step to the
[degradation ladder](../reference/placement.md).

## Next

* [Label your outliers in 5 lines](../tutorials/outliers.md), then the other
  [tutorials](../tutorials/index.md).
* [The Python API](../reference/python.md): every keyword, the builder, results, errors,
  backgrounds, callbacks, and the helpers for Plotly and seaborn.
* [How it works](https://fabian-beck.github.io/label-anything/playground/explain.html):
  step through a real solve, decision by decision.
