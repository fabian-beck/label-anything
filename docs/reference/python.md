# Python

The API of `label_anything` and `label_anything_extras`. To install them and make a first
call, see [Get started: Python](../getting-started/python.md). The examples of this page start
with `import label_anything as la`.

## `la.place`

`la.place` takes the anchors and labels, and every option as a keyword. It returns a
[`Result`](#results).

**Anchors** are `(x, y)` pairs, an `(N, 2)` array or a two-column DataFrame. They may be
mixed with `la.Area(polygon)`, labeled inside the area, and `la.Line(points, width=...)`,
labeled along the line ([shapes](../tutorials/shapes.md),
[node-link diagrams](../tutorials/node-link.md)). Both also take a geometry of shapely,
GeoPandas or GeoJSON, in canvas pixels or with a `transform`. Of a multi-part one or a
collection they take the largest polygon, with its holes, or the longest line.

**Labels** are strings or `la.Text`, `la.Icon`, `la.Box` and `la.Composite` objects. A
missing one (`None`, NaN, `NA`) counts as blank: its anchor is an unlabeled point.

**Per-item keywords** take one entry per anchor: `ids`, `attrs`, `marks`, `required`,
`groups`, `keep_with`, `svg_ids`, `item_placement`, `regions` as a list of
[home regions](avoidance.md#regions), and `priority` or `tiers` as lists of numbers. `attrs`
is a list of dicts, a dict of columns or a DataFrame.

Attribute values may be NumPy scalars, dates and durations:

* Dates (`datetime`, `Timestamp`, `datetime64`) are passed as ISO 8601 strings. They
  compare chronologically in [expressions](expressions.md).
* Durations are passed as seconds.
* NaN, `NA` and `NaT` are dropped.

**Every other keyword** sets a field of the [problem](problem.md). `None` means "not set",
so the [default](defaults.md) applies.

| Keywords | Problem field |
|---|---|
| `canvas=(w, h)` or a dict; `canvas_padding`, `allow_outside`, `overscan`, `region`, `canvas_background` | `canvas` |
| `y_axis`, `transform`, `preset`, `weights`, `degrade`, `warm_start` (a `Result` works; `pin=True` pins its labels, `pin="yield"` after a zoom) | the field of that name; `warm_start.pin` |
| `font` (`la.Font`), `font_family`, `font_size`, `font_weight`, `font_style`, `line_height`, `font_file` | `defaults.font` |
| `padding`, `margin`, `mark`, `wrap`, `align`; `shaping` | `defaults`; `text.shaping` |
| every field of `placement` (`aggressiveness`, `models`, `position_order`, `offset`, `max_distance`, `internal`, `boundary`, `fan`, …) | `placement` |
| `leaders`: a style name or `la.Leaders(style="angles", angles=range(0, 360, 45))` | `leaders` |
| `avoid` (labels, or a dict with `label`, `leader`), `avoid_leader` | `avoid` |
| `priority`, `tiers`, `omission`, `coverage`, `ties`, `font_classes`; `max_labels` | `priority`; `priority.budget` |
| `effort`, `time_budget_ms`, `grid_cell` | `solver` |
| `min_font_size` | `degrade_options` |
| `debug_svg`, `include` (such as `["cost_breakdown"]`) | `output` |
| `background` and its options ([below](#backgrounds)), `vector=[{"class": …, "points": …}]` (coordinates, no geometries), `obstacles` | `obstacles` |
| `defaults`, `text`, `placement`, `solver`, `degrade_options`, `output` | the whole section, merged; the keywords above win |

## The builder

`la.Problem` collects items, backgrounds, obstacles and options step by step. Its
constructor and `set()` take the keywords of `la.place`. `build()` returns the problem as
a dict, `solve()` the result.

```python
--8<-- "examples/tutorials/python/basics.py:builder"
```

`build(embed_background=True)` and `to_json()` embed a NumPy background as base64, so that
the JSON works on its own, e.g. with the CLI.

## Raw JSON

`la.place_problem` solves a problem in the [problem format](problem.md):

```python
--8<-- "examples/tutorials/python/basics.py:raw"
```

## Results

`Result.placements` holds one frozen `Placement` per item, in input order. `res["id"]`
looks one up. Ids are strings: `res[101]` looks up `"101"`. The result of the problem above:

```python
--8<-- "examples/tutorials/python/basics.py:result"
```

A `Placement` has the main fields of the [result format](result.md) as attributes, by the
same names; `lines` and `baselines` come from its `text`. Its `box` is a `BBox` with
`x, y, w, h` and `x1, y1, cx, cy`. `raw` is the whole JSON object.

`Result` also has `placed`, `unplaced`, `omission_order`, `stats`, `warnings` and
`to_dict()`. `to_svg(path=None)` draws the [debug overlay](../tutorials/debugging.md), with
heatmaps if solved with `debug_svg=True`.

## Errors

`la.validate(problem)` checks a problem without solving it. It returns a
`Report(valid, errors, warnings)` and does not raise for an invalid problem;
`Problem.validate()` does the same for a builder. Solving an invalid problem raises
`la.ValidationError`, a `ValueError` that lists every error ([codes](errors.md)):

```python
--8<-- "examples/tutorials/python/basics.py:errors"
```

## Backgrounds

`background=` takes one background or a list:

| Input | Becomes |
|---|---|
| a `str` or `Path` of a PNG, JPEG or WebP file | a raster source (by its absolute path) |
| a `str` or `Path` of an SVG file | an SVG source |
| `bytes` of an encoded image | a raster source (as a `data:` URL) |
| `str` or `bytes` of SVG markup | an SVG source |
| a NumPy `uint8` array (H × W × 4, × 3 or grey; floats in [0, 1] and bools are converted), a PIL image | pixels, passed to the engine in one copy |

Its options:

* `background_mode`: `ink`, `alpha`, `cost`, `classmap` or `saliency`;
* `background_class`, `background_scale`, `background_offset`;
* `background_options`, merged into the source, e.g. `{"ink": {"threshold": 0.2}}`;
* `svg_classes`: `(selector, class)` pairs, a `{selector: class}` dict or rule objects;
* `auto_mark_items`.

`la.capabilities()` lists the image formats this build decodes. The tutorials cover
[raster](../tutorials/raster-backgrounds.md) and [SVG](../tutorials/svg-background.md)
backgrounds.

## Callbacks

`la.place`, `Problem.solve` and `la.place_problem` also take functions:

```python
--8<-- "examples/tutorials/python/basics.py:callbacks"
```

* `measure(text, font)` measures text with your own fonts; `font.size` is in px. It
  returns a `la.TextMetrics`, `{width, ascent, descent}`, `(w, a, d)`, or `None` to use
  the bundled font. `measure("", font)` asks for the vertical metrics, which label boxes
  then span. With the bundled font, boxes fit the ink of the text.
* `cost(candidate)` adds a cost ≥ 0 per candidate (`candidate.id`, `.box`, `.leader`).
* `progress(phase, fraction)` reports `"greedy"` and `"local"` as they start, then
  `("done", 1.0)`.
* `cancelled` stops the solve early. It takes a `la.CancelToken` (`token.cancel()` from
  any thread), a callable returning `True`, a `threading.Event`, or an object with a
  `cancelled` attribute. A cancelled solve raises `la.Cancelled`.
* `priority=callable(item)` returns a score or `(tier, score)` per item, before the solve
  ([priority](../tutorials/priority.md)).

The solve releases the GIL; callbacks reacquire it. An exception in a callback stops the
solve and is re-raised with its traceback. So is Ctrl-C on the main thread.

## Plotting helpers

With a `priority`, an important label may
[cover the points](../tutorials/priority.md#important-labels-over-minor-marks) of less
important ones, which then have no label. `avoid={"lower_items": "hard"}` keeps every point
in view.

Of thousands of points, pass only the candidates for a label. The others are obstacles as
part of the chart, and the call takes a fraction of the time.

The helpers give the `warnings` of the result as Python warnings.

The examples read `points.csv` from [`examples/tutorials/data`](gh:examples/tutorials/data).

### matplotlib

`label_anything_extras.matplotlib.label_points(ax, x, y, labels, **opts)` labels points of
an axes; the [quick start](../getting-started/python.md#matplotlib) shows it. `x` and `y`
are in the units of the plotted data, dates and categories included.

Its own options (all others go to `la.place`):

* `region`: `"axes"` (default), or `"figure"` to let labels use the figure's margins;
* `background`: `"raster"` (default), `"svg"`, `None`, or any `background=` input of
  `la.place`;
* `fontsize` (points or a size name), `fontfamily`, `fontweight`, `fontstyle`: the label
  font, measured with the figure's renderer (`measure=False`: the bundled font);
* `marker_size` (points², as in `scatter(s=)`; one number or one per point): the markers
  the labels avoid;
* `avoid_texts` (default `True`): make the figure's visible texts hard obstacles;
* `draw` (default `True`): add the artists, or only solve;
* `text_kw`, `leader_kw`: extra properties of the `Text` and `Line2D` artists; the pad of a
  `bbox` counts as part of the label;
* `preset` (default `"scatter"`).

Legends and other axes in the region, such as insets and colorbars, are always hard
obstacles, of the classes `legend` and `axes`. A label with a formula (`"$R_0 = 2.5$"`) is
measured as matplotlib sets it, and never wrapped.

It returns the `result`, in pixels from the top left corner of the `region`, and the artists
it added: `texts`, `leaders`, and `by_id`, which lists those of each item, e.g. to colour a
label: `for a in out.by_id["Cuba"]: a.set_color("red")`. The artists are in data coordinates,
so any savefig dpi works, but changing the axes' size or scale afterwards moves the points
away from their labels. A second call adds a second set of labels; remove
the first with the `remove()` of what the call returned.

In a figure with a layout engine (`layout="constrained"`), the labels are not part of the
layout. To save such a figure with `bbox_inches="tight"` and labels in the margins, add
`bbox_extra_artists=out.artists`.

The call fixes the limits of the axes, and so those of all panels that share them. Plot into
every panel before you label the first:

```python
--8<-- "examples/tutorials/python/helpers_panels.py:panels"
```

`label_lines(ax, **opts)` labels the lines of an axes along them, instead of a legend. Each
label is in its line's colour, turned to the line's direction, where the line is straight
enough and nothing is in the way.

```python
--8<-- "examples/tutorials/python/helpers_lines.py:lines"
```

![Three lines labeled along them by the matplotlib helper](../assets/figures/matplotlib-lines.png){ width="560" }

By default it labels the lines and error bars that a legend would list, and keeps off the
other lines. Of a line with gaps (NaN), the longest run is labeled. Its options:

* `lines=` takes the lines to label as artists, or as `(N, 2)` arrays of data coordinates
  with `labels=`;
* `linewidth` (points) overrides the stroke the labels keep clear of;
* `avoid` starts with little weight on ink (0.1), so that a confidence band does not push
  the labels off their lines;
* the options of `label_points` and the keywords of `la.place` apply: `rotation=0`
  keeps the labels upright, and `internal="prefer"` puts them on their
  lines (give them a background with `text_kw={"bbox": ...}`).

To write the names at the common end of the lines instead, label their last points:
`label_points` with `region="figure"`, `position_order=["right"]`, `fan="always"` and
`leaders={"max_length": "20em"}`.

### Plotly

`label_anything_extras.plotly.label_points(fig, x, y, labels, **opts)` adds layout
annotations and leader shapes. It computes them from the figure's size, margins, axis
domains and ranges, and fixes those in the layout. The axes are linear, log or date axes,
and `x` and `y` are in their units.

```python
--8<-- "examples/tutorials/python/helpers_plotly.py:plotly"
```

* An axis without a range gets one that shows its scatter traces. For bars, heatmaps and
  other traces, stacked traces and error bars, set the ranges first: the helper does not know
  how far they reach, and raises an error.
* The scatter traces of these axes and the lines of shapes, such as `add_hline`, are
  obstacles unless `avoid_traces=False`. So are the figure's annotations, also those of
  earlier calls; `avoid={"text": "ignore"}` lets labels cover them.
* Markup such as `<i>` and `<sub>` is measured as Plotly shows it. A label with markup is
  never wrapped.

Its own options are `xref`/`yref` or `row`/`col`, `font_size` (px), `marker_size` (marker
diameter in px; by default that of the marker at the point), `avoid_traces`, `add`,
`annotation_kw`, `line_kw` and `preset` (default `"scatter"`).

`label_anything_extras.plotly.label_lines(fig, **opts)` labels the named line traces of
these axes along their lines: one annotation per trace, with `textangle`, in the trace's
line colour. `fig.update_layout(showlegend=False)` hides the legend that they replace.
`traces=` (traces or their indices) and `labels=` choose them. The other options are those of
`label_points`, without `marker_size`.

### seaborn

`label_anything_extras.seaborn.label_points(ax, data=df, x=..., y=..., label=...)` takes
column names, like seaborn's axes-level functions. `priority="pop"` ranks the points by
that column. Where `stripplot` and `swarmplot` spread the dots of a category, the labels go
to the dots as drawn. `grid.map_dataframe(label_points, x=..., y=..., label=...)` labels every
facet of a grid, such as that of `relplot`.

```python
--8<-- "examples/tutorials/python/helpers_seaborn.py:seaborn"
```

`label_anything_extras.seaborn.label_lines(ax)` labels the lines of a `lineplot` with the
names of their `hue`, `style` or `size` levels, and removes the legend they came from. With
`lines=` and `labels=`, it is the matplotlib helper.

### Limitations

* The Plotly helper measures text with the bundled font, not the browser's. It assumes the
  figure is shown at the size it sets.
* In the browser, Plotly narrows the plot area for a legend, a colour bar or long tick labels
  that do not fit into the margins, and labels may then overlap. Set wide enough margins
  before you label, such as `fig.update_layout(margin_r=200)`. The helper warns of a legend
  on the right only.
* The matplotlib helper draws text labels and the text parts of composites. You draw icons
  and boxes from the result.
