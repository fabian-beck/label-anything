# label-anything-extras

> **Experimental:** Label Anything is still experimental and under active development,
> mostly by an AI coding assistant (Claude Code) with limited human oversight. The API,
> the problem format and the placements can change without deprecation.

Plotting helpers for [Label Anything](https://github.com/fabian-beck/label-anything), the
label placement engine:

* `label_anything_extras.matplotlib.label_points(ax, x, y, labels, **opts)` places labels
  for data points of a matplotlib `Axes`, avoiding everything already drawn (the figure
  is rendered without its texts as the background), and draws the labels and leaders;
* `label_anything_extras.matplotlib.label_lines(ax, **opts)` labels the plotted lines of
  an `Axes` along them, each label turned to its line's direction and drawn in its
  colour, instead of a legend;
* `label_anything_extras.plotly.label_points(fig, x, y, labels, **opts)` returns (and
  adds) layout annotations and leader shapes for a Plotly figure, and `label_lines(fig)`
  labels its line traces along their lines;
* `label_anything_extras.seaborn.label_points(ax, data=df, x=..., y=..., label=...)` for
  axes-level seaborn plots, and `label_lines(ax)` for the lines of a `lineplot`.

The same functions are available as `label_anything.matplotlib`, `.plotly` and
`.seaborn` once this package is installed:

```sh
pip install "label-anything[matplotlib]"   # or [plotly], [seaborn], [all]
```

The guide: [Python](https://fabian-beck.github.io/label-anything/getting-started/python/#plotting-helpers)
on the documentation site. MIT License.
