# Python

The API of `label_anything` and of the plotting helpers in `label_anything_extras`. To
install them and make a first call, see [Get started](../getting-started/python.md). The
examples start with `import label_anything as la`.

## `la.place`

`la.place(anchors, labels, **options)` places the labels and returns a [`Result`](#results).

* **Anchors** are `(x, y)` pairs, an `(N, 2)` array or a DataFrame with two columns.
  `la.Area(polygon)` puts the label inside an area, `la.Line(points, width=...)` along a line
  ([shapes](../tutorials/shapes.md)). Both also take a geometry of shapely, GeoPandas or
  GeoJSON; of one with several parts, the largest polygon or the longest line counts.
* **Labels** are strings, or `la.Text`, `la.Icon`, `la.Box` and `la.Composite` objects. A
  missing one (`None`, `NaN`, `NA`) makes its anchor an unlabeled point.

Some options have one entry per anchor:

| Option | Entries |
|---|---|
| `ids` | the ids; default: the index |
| `attrs` | dicts of attributes. A dict of columns or a DataFrame works, too. |
| `marks` | the marks: radii, or `la.Mark.circle(4)`, `la.Mark.rect(8, 6)` and so on. One mark stands for all. |
| `priority`, `tiers` | numbers |
| `required` | booleans. A set of ids works, too. |
| `groups`, `keep_with`, `svg_ids`, `regions`, `item_placement` | `group`, `keep_with`, `svg_id`, `region` and `placement` of the [items](problem.md#items) |

In `attrs`, dates become ISO 8601 strings, which [expressions](expressions.md) sort by time,
and durations become seconds. Missing values (`NaN`, `NA`, `NaT`) are left out.

The others are fields of the [problem](problem.md). `None` stands for the
[default](defaults.md).

| Options | Field |
|---|---|
| `canvas=(800, 600)` or a dict, `canvas_padding`, `allow_outside`, `overscan`, `region`, `canvas_background` | `canvas` |
| `y_axis`, `transform`, `preset`, `weights`, `degrade` | the same name |
| `font` (`la.Font`), `font_family`, `font_size`, `font_weight`, `font_style`, `line_height`, `font_file` | `defaults.font` |
| `padding`, `margin`, `mark`, `wrap`, `align` | `defaults` |
| `shaping` | `text.shaping` |
| `background` ([below](#backgrounds)), `vector=[{"class": …, "points": …}]` with coordinates, not geometries | `obstacles` |
| `avoid` (for labels, or a dict with `label` and `leader`), `avoid_leader` | `avoid` |
| `aggressiveness`, `models`, `position_order` and every other field of `placement` | `placement` |
| `leaders`: a style, or `la.Leaders(style="angles", angles=range(0, 360, 45))` | `leaders` |
| `priority` (a `la.Priority`, the name of an attribute, or [a function](#callbacks)), `tiers`, `omission`, `coverage`, `ties`, `font_classes` | `priority` |
| `max_labels` | `priority.budget` |
| `effort`, `time_budget_ms`, `grid_cell` | `solver` |
| `min_font_size` | `degrade_options` |
| `warm_start` (a `Result`), `pin` | `warm_start` |
| `include=["explanations"]`, `debug_svg` | `output` |

`defaults`, `text`, `obstacles`, `placement`, `solver`, `degrade_options` and `output` take a
whole section as a dict. The options above win over them.

## The builder

`la.Problem` builds a problem step by step. Its constructor and `set()` take the options of
`la.place`, `solve()` returns the result.

```python
--8<-- "examples/tutorials/python/basics.py:builder"
```

`to_json()` gives JSON that works on its own, for example on the command line: a background
from NumPy is embedded in it.

## Problems as JSON

`la.place_problem` solves a problem in the [problem format](problem.md): a dict, JSON text or
the path of a JSON file.

```python
--8<-- "examples/tutorials/python/basics.py:raw"
```

## Results

`Result.placements` has one `Placement` per item, in input order, and `res["id"]` looks one
up. Ids are strings: `res[101]` looks up `"101"`.

```python
--8<-- "examples/tutorials/python/basics.py:result"
```

A `Placement` has the main fields of the [result format](result.md#placements) as attributes;
`lines` and `baselines` come from its `text`, and `raw` is the whole JSON object. Its `box`
has `x`, `y`, `w`, `h`, and `x1`, `y1`, `cx`, `cy` for the far corner and the center.

`Result` also has `placed`, `unplaced`, `omission_order`, `stats`, `warnings`, `to_dict()`
and `to_svg(path)`, which draws the
[debug overlay](../tutorials/debugging.md#the-debug-overlay).

## Errors

`la.validate(problem)` checks a problem without solving it and returns a
`Report(valid, errors, warnings)`; `Problem.validate()` does so for a builder. Solving an
invalid problem raises `la.ValidationError`, a `ValueError` that lists every error
([codes](errors.md)):

```python
--8<-- "examples/tutorials/python/basics.py:errors"
```

## Backgrounds

`background` takes one of these, or a list of them:

* the path of a PNG, JPEG, WebP or SVG file, or its content as `bytes`;
* SVG markup;
* a PIL image;
* a NumPy array of height × width, with 3 or 4 channels or in gray: `uint8`, or floats from
  0 to 1.

| Option | Meaning |
|---|---|
| `background_mode` | how to read an image: `ink`, `alpha`, `cost`, `classmap` or `saliency` ([images](../tutorials/raster-backgrounds.md)) |
| `background_class` | the class of its ink |
| `background_scale`, `background_offset` | image pixels per canvas pixel, and where the top left corner of the image lies on the canvas |
| `background_options` | other fields of the source, such as `{"ink": {"threshold": 0.2}}` |
| `svg_classes` | the [class rules](../tutorials/svg-background.md#class-rules) of an SVG: a dict `{selector: class}`, or a list of pairs or rules |
| `auto_mark_items` | `True` takes the marks from the elements of the SVG that `svg_ids` name |

## Callbacks

`la.place`, `Problem.solve` and `la.place_problem` also take functions:

```python
--8<-- "examples/tutorials/python/basics.py:callbacks"
```

* `measure(text, font)` measures text with your own fonts. `font.size` is in px. Return a
  `la.TextMetrics`, or `None` for the bundled font. An empty `text` asks for the ascent and
  descent of the font, which make the height of the label boxes.
* `cost(candidate)` adds a cost ≥ 0 to a candidate, given its `id`, its `box`, and `leader`,
  which is `True` for a label on a leader.
* `progress(phase, fraction)` reports the phases `"greedy"` and `"local"` as they start, and
  `"done"` at the end.
* `cancelled` stops the solve, which then raises `la.Cancelled`: a `la.CancelToken`, a
  `threading.Event` or a function that returns `True`.
* `priority(item)` returns a score or `(tier, score)`, before the solve
  ([priority](../tutorials/priority.md)). For a `la.Problem`, it is an option like the others.

Other threads run on during a solve, because it releases the GIL. An exception in a callback,
or Ctrl-C on the main thread, stops the solve.

## Plotting helpers

The helpers place labels on a finished figure and draw them. They take the options of
`la.place` besides their own. With a `priority`, a label that finds no other place may cover the
dots of less important points, which then stay unlabeled; `avoid={"lower_items": "hard"}` keeps
every dot visible.

Of thousands of points, pass only those that may get a label. The others are obstacles as part
of the chart, and the call takes a fraction of the time. The helpers give the
[warnings](errors.md#warning-codes) of a result as Python warnings. The examples read
`points.csv` from [`examples/tutorials/data`](gh:examples/tutorials/data).

### matplotlib

`label_points(ax, x, y, labels, **options)` labels points of an axes
([example](../getting-started/python.md#matplotlib)). `x` and `y` are in the units of the
data, dates and categories included.

| Option | Meaning |
|---|---|
| `region` | where labels may go: `"axes"` (default), or `"figure"` to use its margins, too |
| `background` | what the labels avoid: the figure as an image (`"raster"`, default), as `"svg"`, `None`, or a [background](#backgrounds) |
| `avoid_texts` | whether the texts of the figure are hard obstacles (default `True`) |
| `fontsize`, `fontfamily`, `fontweight`, `fontstyle` | the label font, as in matplotlib |
| `measure` | `False` measures with the bundled font, not with matplotlib |
| `marker_size` | the size of the markers in points², as in `scatter(s=…)`: one number, or one per point |
| `text_kw`, `leader_kw` | properties of the `Text` and `Line2D` artists, such as `color`. The pad of a `bbox` counts as part of the label. |
| `draw` | `False` only solves |
| `preset` | the [preset](presets.md) (default `"scatter"`) |

Legends, insets, colorbars and other axes in the region are always hard obstacles. A label with
a formula, such as `"$R_0 = 2.5$"`, is measured as matplotlib draws it and never wrapped.

The call returns the `result`, in pixels from the top left corner of the `region`, the artists
as `texts` and `leaders`, and `by_id`, the artists of each item:

```python
for artist in out.by_id["Cuba"]:
    artist.set_color("red")
```

The labels stay right at any `dpi` of `savefig`. After a change of size, limits or scale,
call `out.remove()` and place them again. The helper draws text only; draw icons and boxes
from the result. A figure with `layout="constrained"` does not count the labels in its layout:
to save it with `bbox_inches="tight"`, add `bbox_extra_artists=out.artists`.

The call fixes the limits of the axes, and so those of all panels that share them. Plot into
every panel before you label the first:

```python
--8<-- "examples/tutorials/python/helpers_panels.py:panels"
```

`label_lines(ax, **options)` labels lines along them, in their colors, instead of a legend:

```python
--8<-- "examples/tutorials/python/helpers_lines.py:lines"
```

![Three lines labeled along them by the matplotlib helper](../assets/figures/matplotlib-lines.png){ width="560" }

It takes the options above, but `linewidth` in points in place of `marker_size`. By default,
it labels the lines and error bars that a legend would list, and the labels keep off the other
lines; `lines` and `labels` choose others, as artists or as arrays of data coordinates.
`rotation=0` keeps the labels upright. `internal="prefer"` puts them on their lines; give them
a background with `text_kw={"bbox": …}`.

To write the names at the right end of the lines instead, label the last points: call
`label_points` with `region="figure"`, `position_order=["right"]`, `fan="always"` and
`leaders={"max_length": "20em"}`.

### Plotly

`label_points(fig, x, y, labels, **options)` adds annotations and leader shapes:

```python
--8<-- "examples/tutorials/python/helpers_plotly.py:plotly"
```

| Option | Meaning |
|---|---|
| `xref` and `yref`, or `row` and `col` | the axes |
| `font_size` | in px |
| `marker_size` | the diameter of the markers in px; by default that of the marker at the point |
| `avoid_traces` | whether the other scatter traces on these axes, and lines such as those of `add_hline`, are obstacles (default `True`) |
| `annotation_kw`, `line_kw` | properties of the annotations, and the line style of the leaders |
| `add` | `False` returns `annotations` and `shapes` without adding them |
| `preset` | the [preset](presets.md) (default `"scatter"`) |

`label_lines(fig, **options)` labels the line traces that have a name along their lines;
`traces` and `labels` choose others. `fig.update_layout(showlegend=False)` hides the legend
that they replace.

The places are right for one size only, so the helper fixes the size, margins and axis ranges
of the figure:

* The axes may be linear, logarithmic or for dates. One without a range gets one that shows its
  scatter traces. Set the range yourself if the axis has bars, heatmaps, stacked traces or error
  bars: the helper does not know how far these reach, and raises an error.
* In the browser, Plotly narrows the plot for a legend, a color bar or long tick labels that do
  not fit into the margins, and labels may then overlap. Set wide enough margins first, such as
  `fig.update_layout(margin_r=200)`.

Labels keep off the annotations of the figure; `avoid={"text": "ignore"}` lets them cover these.
Text is measured with the bundled font, which can differ a little from that of the browser. A
label with markup such as `<i>` is measured as Plotly shows it and never wrapped.

### seaborn

`label_points(ax, data=df, x=…, y=…, label=…)` takes column names, as the functions of
seaborn do. `priority="pop"` ranks the points by the column `pop`. The labels of a `stripplot`
or `swarmplot` go to the dots as drawn. For a grid, such as that of `relplot`,
`grid.map_dataframe(label_points, x=…, y=…, label=…)` labels every facet.

```python
--8<-- "examples/tutorials/python/helpers_seaborn.py:seaborn"
```

`label_lines(ax)` labels the lines of a `lineplot` with the names of their `hue`, `style` or
`size` levels and removes the legend. All other options are those of the matplotlib helper.
