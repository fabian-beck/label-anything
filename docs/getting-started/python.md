# Python

`label-anything` runs on Python 3.9 and later (CPython) and has no dependencies.
`label-anything-extras` adds helpers for matplotlib, Plotly and seaborn.

## Install

The packages are not on PyPI yet. Build them in a clone of the repository, with
Rust ≥ 1.88 and [maturin](https://www.maturin.rs/):

```sh
pip install maturin
maturin build --release -m rust/crates/la-py/Cargo.toml
pip install rust/target/wheels/label_anything-*.whl bindings/python-extras
pip install matplotlib plotly seaborn    # those you use
```

Once they are published, `pip install label-anything` installs the engine and
`pip install "label-anything-extras[matplotlib]"` the helpers, too (also `plotly`,
`seaborn`, `all`).

## Place labels

`la.place` takes the anchors, the labels, and every option as a keyword:

```python
--8<-- "examples/tutorials/python/basics.py:one-call"
```

Anchors are in canvas pixels, with the origin at the top left and y pointing down. For
data coordinates, set `transform` or `y_axis` ([the problem format](../reference/problem.md)).
Every option you leave out has a [default](../reference/defaults.md).

## What comes back

`res.placements` has one `Placement` per item, in input order:

* `box`: where the label goes, `x, y, w, h` in canvas pixels.
* `leader`: the line from a distant label to its anchor, or `None`.
* `anchor_side`: where the label sits, such as `right` or `top-left`.
* `placed`: `False` for an omitted label; `reason` then says why.

`res.to_svg("overlay.svg")` draws the [debug overlay](../tutorials/debugging.md), which
shows the anchors, obstacles and labels.

## Label a matplotlib chart {#matplotlib}

`label_points` labels points of a finished figure, and the labels avoid what is already
drawn. The example reads `points.csv` from
[`examples/tutorials/data`](gh:examples/tutorials/data):

```python
--8<-- "examples/tutorials/python/helpers_matplotlib.py:matplotlib"
```

![Scatter plot with its 15 most outlying points labeled](../assets/figures/matplotlib.png){ width="560" }

Call it once the size, layout, axis limits and legends of the figure are final. A label
that does not fit is omitted. A label that finds no other place may cover points that are less
important; `avoid={"lower_items": "hard"}` keeps every point in view.

## Next

* [Tutorials](../tutorials/index.md), starting with
  [the outliers of a chart](../tutorials/outliers.md).
* [The Python API](../reference/python.md): every keyword, the builder, results, errors,
  backgrounds, callbacks, and the helpers for Plotly and seaborn.
