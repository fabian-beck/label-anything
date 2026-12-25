"""Seaborn helpers for axes-level plots (``scatterplot``, ``regplot``, ``stripplot`` ...).

``label_points(ax, data=df, x="gdp", y="life", label="country", **opts)`` resolves the
columns the way seaborn does (names in ``data`` or vectors) and calls
:func:`label_anything_extras.matplotlib.label_points` on the axes. Seaborn's default
marker size (``s=`` of ``scatterplot``, about 36 pt²) is used for the marks unless
``marker_size`` is given.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any, List, Optional, Set, Tuple

import numpy as np
import pandas as pd
from matplotlib.axes import Axes
from matplotlib.category import UnitData
from matplotlib.cbook import normalize_kwargs
from matplotlib.collections import PathCollection
from matplotlib.colors import to_rgba
from matplotlib.lines import Line2D
from matplotlib.text import Text

from ._defaults import warn
from .matplotlib import MatplotlibLabels, _agg_canvas, _data_line, _root_figure
from .matplotlib import label_lines as _mpl_label_lines
from .matplotlib import label_points as _mpl_label_points

__all__ = ["label_lines", "label_points"]


def label_lines(ax: Optional[Axes] = None, **opts: Any) -> MatplotlibLabels:
    """Label the lines of an axes-level seaborn plot (``lineplot``) along them, instead of
    its legend.

    The lines are those seaborn drew for the levels of ``hue``, ``style`` or ``size``, and
    their labels the level names: the entries of the axes' legend, which is removed when all
    of its names are on lines. With ``lines=`` and ``labels=`` you choose them yourself, and
    the legend stays. ``ax`` defaults to the current axes; other keywords go to
    :func:`label_anything_extras.matplotlib.label_lines`.
    """
    if ax is None:
        import matplotlib.pyplot as plt

        ax = plt.gca()
    if "lines" not in opts:
        named, others = _named_lines(ax)
        if not named:
            warn(
                "label_lines: the legend names no line of the axes "
                "(plot with a legend, or choose the lines with lines= and labels=)"
            )
        opts["lines"] = [ln for ln, _ in named]
        opts.setdefault("labels", [name for _, name in named])
        legend = ax.get_legend()
        if legend is not None and named and not others:
            legend.remove()
    return _mpl_label_lines(ax, **opts)


def _look(ln: Line2D) -> Tuple[Any, ...]:
    """What tells the lines of a plot apart: colour, dash pattern, width and marker."""
    # matplotlib has no getter for the pattern (its name differs before 3.6)
    dashes = getattr(ln, "_unscaled_dash_pattern", getattr(ln, "_us_dashSeq", ln.get_linestyle()))
    marker = str(ln.get_marker()).strip()
    return to_rgba(ln.get_color()), str(dashes), ln.get_linewidth(), "" if marker.lower() == "none" else marker


def _has_stroke(ln: Any) -> bool:
    return isinstance(ln, Line2D) and ln.get_visible() and ln.get_linestyle() != "None" and ln.get_linewidth() > 0


def _named_lines(ax: Axes) -> Tuple[List[Tuple[Line2D, str]], Set[str]]:
    """The lines drawn that the entries of the legend stand for, with their names, and the
    names of the other entries. Seaborn's lines carry no labels: an entry has the look of its
    line, but not in what the plot has in common (its width, or in old versions its colour)."""
    entries, others = [], set()
    for h, name in zip(*ax.get_legend_handles_labels()):
        h = _data_line(h)
        if _has_stroke(h):
            entries.append((h, str(name)))
        elif not isinstance(h, Line2D) or h.get_visible() and _look(h)[3]:  # not the title of a group
            others.add(str(name))
    drawn = [ln for ln in ax.get_lines() if _has_stroke(ln) and np.size(ln.get_xdata()) > 1]
    looks, seen = [_look(h) for h, _ in entries], [_look(ln) for ln in drawn]
    shared = [k for k in range(4) if {lk[k] for lk in looks} & {lk[k] for lk in seen}]
    named: List[Tuple[Line2D, str]] = []
    for i, (h, name) in enumerate(entries):
        alike = [j for j, lk in enumerate(looks) if all(lk[k] == looks[i][k] for k in shared)]
        lines = [j for j, lk in enumerate(seen) if all(lk[k] == looks[i][k] for k in shared)]
        found: Optional[Line2D] = None
        if any(h is ln for ln in drawn):
            found = h
        elif lines and len(lines) == len(alike):  # a palette that repeats: in the order drawn
            found = drawn[lines[alike.index(i)]]
        elif len(alike) == 1 and len({seen[j] for j in lines}) == 1:  # the units of a level
            found = drawn[lines[0]]
        elif sum(lk[0] == looks[i][0] for lk in looks) == 1:  # a level of hue, whatever its size
            found = next((ln for ln, lk in zip(drawn, seen) if lk[0] == looks[i][0]), None)
        if found is not None and all(found is not ln for ln, _ in named):
            named.append((found, name))
        else:
            others.add(name)
    return named, others - {name for _, name in named}


def _column(data: Any, v: Any, name: str) -> Any:
    if isinstance(v, str):
        if data is None:
            raise ValueError(f"{name}={v!r} is a column name but no data was given")
        try:
            col = data[v]
        except (KeyError, IndexError, TypeError):
            raise KeyError(f"{name}: no column {v!r} in data") from None
        return col
    if v is None:
        raise ValueError(f"{name} is required")
    return v


def _has_column(data: Any, name: str) -> bool:
    try:
        return name in data
    except TypeError:
        return False


def _is_categorical(axis: Any) -> bool:
    return isinstance(axis.get_units(), UnitData)


def _on_axis(axis: Any, values: Any) -> Any:
    """The values of a column as numbers on an axis, the missing ones as NaN."""
    col = pd.Series(values if isinstance(values, (pd.Series, pd.Index, np.ndarray)) else list(values))
    known = col.notna().to_numpy()
    given = col[known]
    if _is_categorical(axis):
        given = given.astype(str)  # as seaborn names the categories
    out = np.full(len(col), np.nan)
    out[known] = np.asarray(axis.convert_units(given), dtype=float)
    return out


def _drawn_dots(ax: Axes, xs: Any, ys: Any) -> Tuple[Any, Any]:
    """The points at the dots drawn for them, when an axis is categorical: ``stripplot`` and
    ``swarmplot`` spread the dots of a category. A dot is found by its category and value."""
    if not (_is_categorical(ax.xaxis) or _is_categorical(ax.yaxis)) or len(xs) != len(ys):
        return xs, ys
    cat = 0 if _is_categorical(ax.xaxis) else 1
    with _agg_canvas(_root_figure(ax)) as canvas:
        canvas.draw()  # which puts the dots of a swarm in their places
    dots = [np.ma.filled(c.get_offsets(), np.nan) for c in ax.collections if isinstance(c, PathCollection)]
    free = np.vstack([*reversed(dots), np.empty((0, 2))])  # the dots drawn last first: they are on top
    points = np.column_stack([xs, ys])
    for p in points:
        same = (abs(free[:, cat] - p[cat]) < 0.5) & np.isclose(free[:, 1 - cat], p[1 - cat], rtol=1e-9)
        if same.any():
            k = int(same.argmax())
            p[:] = free[k]
            free[k] = np.nan  # every dot is one point
    return points[:, 0], points[:, 1]


def label_points(
    ax: Optional[Axes] = None,
    data: Any = None,
    *,
    x: Any,
    y: Any,
    label: Any,
    color: Any = None,
    marker_size: Any = None,
    **opts: Any,
) -> MatplotlibLabels:
    """Label the points of an axes-level seaborn plot.

    ``x``, ``y``, ``label``: column names of ``data`` (a DataFrame or a dict of columns) or
    sequences. On a categorical axis the labels go to the dots drawn: ``stripplot`` and
    ``swarmplot`` spread those of a category. A missing value gives no label. ``ax``
    defaults to the current axes, so ``FacetGrid.map_dataframe`` can call it for every
    facet; ``color`` (which that passes) is the colour of the labels. ``attrs`` may name
    columns too: ``attrs=["population"]`` puts those columns into each item's ``attrs`` (for
    ``priority=la.Priority.attr("population")``); ``priority="population"`` (a column name)
    adds its column to ``attrs`` by itself. Other keywords go to
    :func:`label_anything_extras.matplotlib.label_points`.
    """
    if ax is None:
        import matplotlib.pyplot as plt

        ax = plt.gca()
    xs = _on_axis(ax.xaxis, _column(data, x, "x"))
    ys = _on_axis(ax.yaxis, _column(data, y, "y"))
    labels = ["" if pd.isna(v) else str(v) for v in _column(data, label, "label")]
    attrs = opts.get("attrs")
    if isinstance(attrs, Sequence) and not isinstance(attrs, (str, Mapping)) and attrs and all(isinstance(a, str) for a in attrs):
        attrs = opts["attrs"] = {a: list(_column(data, a, "attrs")) for a in attrs}
    # priority="pop" names an attribute: take it from the column of that name
    prio = opts.get("priority")
    if isinstance(prio, str) and data is not None and _has_column(data, prio):
        if attrs is None:
            opts["attrs"] = {prio: list(_column(data, prio, "priority"))}
        elif isinstance(attrs, Mapping) and prio not in attrs:
            opts["attrs"] = {**attrs, prio: list(_column(data, prio, "priority"))}
    if color is not None:
        opts["text_kw"] = {"color": color, **normalize_kwargs(dict(opts.get("text_kw") or {}), Text)}
    # marker_size None: rcParams lines.markersize² (36 pt²), the markers seaborn.scatterplot
    # draws, which is also the default of the matplotlib helper
    return _mpl_label_points(ax, *_drawn_dots(ax, xs, ys), labels, marker_size=marker_size, **opts)
