# Python

The API of `label_anything` and `label_anything_extras`. To install them and make a first
call, see [Get started: Python](../getting-started/python.md).

## `la.place`

`la.place` takes the anchors and labels, and every option as a keyword. It returns a
[`Result`](#results). The [quick start](../getting-started/python.md#place-labels) shows a
call.

**Anchors** are `(x, y)` pairs, an `(N, 2)` array or a two-column DataFrame. They may be
mixed with `la.Area(polygon)`, labeled inside the area, and `la.Line(points, width=...)`,
labeled along the line ([shapes](../tutorials/shapes.md),
[node-link diagrams](../tutorials/node-link.md)).

**Labels** are strings or `la.Text`, `la.Icon`, `la.Box` and `la.Composite` objects.

**Per-item keywords** take one entry per anchor: `ids`, `attrs`, `marks`, `required`,
`groups`, `keep_with`, `svg_ids`, `item_placement`, and `priority` or `tiers` as lists of
numbers. `attrs` is a list of dicts, a dict of columns or a DataFrame.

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
| `padding`, `margin`, `spacing`, `side_margin`, `mark`, `wrap`, `truncate`, `align`; `shaping` | `defaults`; `text.shaping` |
| every field of `placement` (`aggressiveness`, `models`, `position_order`, `offset`, `max_distance`, `internal`, `boundary`, `fan`, …) | `placement` |
| `leaders`: a style name or `la.Leaders(style="angles", angles=range(0, 360, 45))` | `leaders` |
| `avoid` (labels, or a dict with `label`, `leader`), `avoid_leader` | `avoid` |
| `priority`, `tiers`, `omission`, `coverage`, `ties`, `band`, `focus`, `font_classes`; `max_labels`, `max_ink_fraction` | `priority`; `priority.budget` |
| `strategy`, `time_budget_ms`, `max_iterations`, `seed`, `grid_cell` | `solver` |
| `min_scale`, `wrap_max_lines` | `degrade_options` |
| `debug_svg`, `cost_breakdown`, `candidates`, `item_shape` | `output` |
| `background` and its options ([below](#backgrounds)), `vector=[{"class": …, "points": …}]`, `obstacles` | `obstacles` |
| `defaults`, `text`, `placement`, `solver`, `degrade_options`, `output` | the whole section, merged; the keywords above win |

## The builder

`la.Problem` collects items, backgrounds, obstacles and options step by step. Its
constructor and `set()` take the keywords of `la.place`. `build()` returns the problem as
a dict, `solve()` the result.

```python
--8<-- "examples/tutorials/python/basics.py:builder"
```

`build(embed_background=True)` and `to_json()` embed a NumPy background as base64. This
makes the JSON self-contained, e.g. for the CLI.

## Raw JSON

`la.place_problem` solves a problem in the [problem format](problem.md), written by
another tool or by hand:

```python
--8<-- "examples/tutorials/python/basics.py:raw"
```

## Results

`Result.placements` holds one frozen `Placement` per item, in input order. `res["id"]`
looks one up. Ids are strings: `res[101]` looks up `"101"`.

```python
--8<-- "examples/tutorials/python/basics.py:result"
```

A `Placement` has the fields of the [result format](result.md):

* `id`, `placed`, `anchor`, `anchor_side`, `model`, `lines`, `baselines`, `priority`,
  `degrade_steps`;
* `box`: a `BBox` with `x, y, w, h` (canvas px, y down) and `x1, y1, cx, cy`;
* `leader`: `points`, `style`, `port`, `underline`, `curve`, `stub`;
* `rotation`: degrees clockwise about the center of `box`. It is 0 unless the label is
  turned along an area or a line.
* for omitted items: `reason`, `blocking`, `blocked_by`;
* for group labels: `members`, `leaders`; for composite labels: `parts`;
* the JSON object: `raw`.

`Result` also has `placed`, `unplaced`, `omission_order`, `stats`, `warnings` and
`to_dict()`. `to_svg(path=None)` draws the debug overlay, with heatmaps if solved with
`debug_svg=True`.

## Errors

`la.validate(problem)` checks a problem without solving it. It returns a
`Report(valid, errors, warnings)` and does not raise for an invalid problem;
`Problem.validate()` does the same for a builder. Solving an invalid problem raises
`la.ValidationError`, a `ValueError` that lists every error ([codes](errors.md)):

```python
--8<-- "examples/tutorials/python/basics.py:errors"
```

```text
/canvas/width range must be > 0
/defaults/padding unit invalid length "3qq": use a number (px) or <number>px|pt|em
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
* `svg_default_class` and `auto_mark_items`.

`la.capabilities()` lists the image formats this build decodes. The tutorials cover
[raster](../tutorials/raster-backgrounds.md) and [SVG](../tutorials/svg-background.md)
backgrounds.

## Callbacks

`la.place`, `Problem.solve` and `la.place_problem` also take functions, which JSON cannot
hold:

```python
--8<-- "examples/tutorials/python/basics.py:callbacks"
```

* `measure(text, font)` measures text with your own fonts; `font.size` is in px. It
  returns a `la.TextMetrics`, `{width, ascent, descent}`, `(w, a, d)`, or `None` to use
  the bundled font. `measure("", font)` asks for the vertical metrics, which label boxes
  then span. With the bundled font, boxes fit the ink of the text. Results are cached per
  text and font during a solve.
* `cost(candidate)` adds a cost ≥ 0 per candidate (`candidate.id`, `.box`, `.leader`).
* `progress(phase, fraction)` reports `"greedy"` and `"local"` as they start, then
  `("done", 1.0)`.
* `cancelled` stops the solve early. It takes a `la.CancelToken` (`token.cancel()` from
  any thread), a callable returning `True`, a `threading.Event`, or an object with a
  `cancelled` attribute. A cancelled solve raises `la.Cancelled`.
* `priority=callable(item)` returns a score or `(tier, score)` per item. It is called
  once per item, before the solve ([priority](../tutorials/priority.md)).

The solve releases the GIL; callbacks reacquire it. An exception in a callback stops the
solve and is re-raised with its traceback. So is Ctrl-C on the main thread.

## Plotting helpers

### matplotlib

`label_anything_extras.matplotlib.label_points(ax, x, y, labels, **opts)` labels points of
an axes. It works in four steps:

1. It renders the figure without its texts, as the background.
2. It adds the figure's visible texts and legends as hard obstacles.
3. It measures the labels with the figure's renderer and solves.
4. It adds the labels and leaders to the axes.

`x` and `y` are in the units of the plotted data, dates and categories included. The
[quick start](../getting-started/python.md#matplotlib) has an example.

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
* `text_kw`, `leader_kw`: extra properties of the `Text` and `Line2D` artists;
* `preset` (default `"scatter"`).

It returns the `result` and the artists it added (`texts`, `leaders`).

Every label keeps its size, at every `aggressiveness` level. Labels that do not fit are
omitted. To shrink such a label first, add a `shrink` step to the
[degradation ladder](../how-it-works/placement.md).

Call `label_points` when the figure is final:

* its size and layout (`tight_layout` or a layout engine such as `layout="constrained"`);
* its axis scales and limits, colorbars and legends.

The labels are in data coordinates, so any savefig dpi works. Changing the axes' size or
scale afterwards moves the points away from their labels. A second call adds a second set
of labels; remove the first with the `remove()` of what the call returned.

With a `priority`, an important label may cover the markers of less important points.
Those points then stay unlabeled ([priority](../tutorials/priority.md)).
`avoid={"lower_items": "hard"}` keeps every marker clear.

`label_lines(ax, **opts)` labels the lines of an axes along them, instead of a legend.
Each label follows its line, in the line's colour, turned to the direction of the stretch
under it. It goes where the line is straight enough and nothing is in the way.

```python
--8<-- "examples/tutorials/python/helpers_lines.py:lines"
```

![Three lines labeled along them by the matplotlib helper](../assets/figures/matplotlib-lines.png){ width="560" }

By default it labels the `Line2D` artists of the axes that have a label, as a legend would
list them. Its options:

* `lines=` takes the artists to label, or `(N, 2)` arrays of data coordinates with
  `labels=`;
* `linewidth` (points) overrides the stroke the labels keep clear of;
* the options of `label_points` and the keywords of `la.place` apply.

For example, `position_order=["bottom", "top"]` prefers the side below the line.
`item_placement={"internal": "prefer"}` puts the labels on their lines; give them a
background with `text_kw={"bbox": ...}`. `line_rotation=0` keeps them upright. Of a line
with gaps (NaN), the longest run is labeled.

### Plotly

`label_anything_extras.plotly.label_points(fig, x, y, labels, **opts)` adds layout
annotations and leader shapes. It computes them from the figure size, margins, axis
domains and ranges, and then fixes those. It supports linear and log axes. Other scatter
traces on the same axes are obstacles.

```python
--8<-- "examples/tutorials/python/helpers_plotly.py:plotly"
```

Its own options are `xref`/`yref` or `row`/`col`, `font_size` (px), `marker_size` (marker
diameter in px), `avoid_traces`, `add`, `annotation_kw`, `line_kw` and `preset` (default
`"scatter"`).

`label_anything_extras.plotly.label_lines(fig, **opts)` labels the named line traces of
these axes along their lines. It adds one annotation per trace, with `textangle`, in the
trace's line colour. `traces=` (traces or their indices) and `labels=` choose them. The
other options are those of `label_points`, without `marker_size`.

```python
fig.update_layout(showlegend=False)
label_lines(fig, font_size=11)
```

### seaborn

`label_anything_extras.seaborn.label_points(ax, data=df, x=..., y=..., label=...)` takes
column names, like seaborn's axes-level functions. `priority="pop"` ranks the points by
that column.

```python
--8<-- "examples/tutorials/python/helpers_seaborn.py:seaborn"
```

`label_anything_extras.seaborn.label_lines(ax)` labels the lines of a `lineplot` with the
names of their `hue` levels. It removes the legend they came from. With `lines=` and
`labels=`, it is the matplotlib helper.

## Limitations

* The Plotly helper measures text with the bundled font, not the browser's. It assumes the
  figure is shown at the size it sets. Legends that widen the margins shift the plot area.
* The matplotlib helper draws text labels and the text parts of composites. You draw icons
  and boxes from the result.
* A label along a line is a straight box. On a line that curves under it everywhere, the
  label stands beside a point halfway along the line, like the label of a point.

The programs on this page are in [`examples/tutorials/python`](gh:examples/tutorials/python).
They read their data (`points.csv`, …) from the working directory. Run them in
[`examples/tutorials/data`](gh:examples/tutorials/data), or all at once with
`python3 examples/tutorials/run.py python`.
