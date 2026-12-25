# label-anything-extras

> **Experimental:** Label Anything is under active development. The problem format, the
> APIs and the placements can change without deprecation, but not in a patch version (0.1.1).

Helpers that label matplotlib, Plotly and seaborn charts with [Label
Anything](https://fabian-beck.github.io/label-anything/):

* `label_anything_extras.matplotlib`: `label_points(ax, x, y, labels, **opts)` labels data
  points of an `Axes` and avoids everything already drawn. `label_lines(ax, **opts)`
  writes the name of each plotted line along it, in its color, instead of a legend.
* `label_anything_extras.plotly`: `label_points(fig, x, y, labels, **opts)` and
  `label_lines(fig)` add annotations and leader shapes to a Plotly figure. The labels
  avoid the markers and lines of its scatter traces.
* `label_anything_extras.seaborn`: `label_points(ax, data=df, x=..., y=..., label=...)` and
  `label_lines(ax)` do the same as those of matplotlib for axes-level seaborn plots.

Install the helpers with the plotting library you use. The engine, `label-anything`, comes
with them:

```sh
pip install "label-anything-extras[matplotlib]"   # or [plotly], [seaborn], [all]
```

How to use them: [Plotting
helpers](https://fabian-beck.github.io/label-anything/reference/python/#plotting-helpers).

MIT License.
