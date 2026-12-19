"""Seaborn helpers for axes-level plots (``scatterplot``, ``regplot``, ``stripplot`` ...).

``label_points(ax, data=df, x="gdp", y="life", label="country", **opts)`` resolves the
columns the way seaborn does (names in ``data`` or vectors) and calls
:func:`label_anything_extras.matplotlib.label_points` on the axes. Seaborn's default
marker size (``s=`` of ``scatterplot``, about 36 pt²) is used for the marks unless
``marker_size`` is given.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any, List, Optional

from matplotlib.axes import Axes

from .matplotlib import MatplotlibLabels
from .matplotlib import label_lines as _mpl_label_lines
from .matplotlib import label_points as _mpl_label_points

__all__ = ["label_lines", "label_points"]


def label_lines(ax: Optional[Axes] = None, **opts: Any) -> MatplotlibLabels:
    """Label the lines of an axes-level seaborn plot (``lineplot``) along them, instead of
    its legend.

    The lines are those seaborn drew for the levels of ``hue`` (``style``, ``size``), and
    their labels the level names: the entries of the axes' legend, which is removed. With
    ``lines=`` and ``labels=`` you choose them yourself, and the legend stays. ``ax``
    defaults to the current axes; other keywords go to
    :func:`label_anything_extras.matplotlib.label_lines`.
    """
    if ax is None:
        import matplotlib.pyplot as plt

        ax = plt.gca()
    if "lines" not in opts:
        # seaborn's plotted lines carry no labels: the legend's handles name the levels,
        # in the order and colours of the lines drawn (those with data, without the bands)
        handles, names = ax.get_legend_handles_labels()
        drawn = [ln for ln in ax.get_lines() if len(ln.get_xdata()) > 1]
        by_color = {str(ln.get_color()): ln for ln in reversed(drawn)}
        lines, labels = [], []
        for h, name in zip(handles, names):
            ln = by_color.get(str(getattr(h, "get_color", lambda: None)()))
            if ln is not None and all(ln is not other for other in lines):
                lines.append(ln)
                labels.append(str(name))
        opts["lines"] = lines
        opts.setdefault("labels", labels)
        legend = ax.get_legend()
        if legend is not None and lines:
            legend.remove()
    return _mpl_label_lines(ax, **opts)


def _column(data: Any, v: Any, name: str) -> List[Any]:
    if isinstance(v, str):
        if data is None:
            raise ValueError(f"{name}={v!r} is a column name but no data was given")
        try:
            col = data[v]
        except (KeyError, IndexError, TypeError):
            raise KeyError(f"{name}: no column {v!r} in data") from None
        return list(col)
    if v is None:
        raise ValueError(f"{name} is required")
    return list(v)


def _has_column(data: Any, name: str) -> bool:
    try:
        return name in data
    except TypeError:
        return False


def label_points(
    ax: Optional[Axes] = None,
    data: Any = None,
    *,
    x: Any,
    y: Any,
    label: Any,
    marker_size: Any = None,
    **opts: Any,
) -> MatplotlibLabels:
    """Label the points of an axes-level seaborn plot.

    ``x``, ``y``, ``label``: column names of ``data`` (a DataFrame or a dict of columns)
    or sequences. ``ax`` defaults to the current axes. ``attrs`` may name columns too:
    ``attrs=["population"]`` puts those columns into each item's ``attrs`` (for
    ``priority=la.Priority.attr("population")``); ``priority="population"`` (a column
    name) adds its column to ``attrs`` by itself. Other keywords go to
    :func:`label_anything_extras.matplotlib.label_points`.
    """
    if ax is None:
        import matplotlib.pyplot as plt

        ax = plt.gca()
    xs = _column(data, x, "x")
    ys = _column(data, y, "y")
    labels = [str(v) for v in _column(data, label, "label")]
    attrs = opts.get("attrs")
    if isinstance(attrs, Sequence) and not isinstance(attrs, (str, Mapping)) and attrs and all(isinstance(a, str) for a in attrs):
        attrs = opts["attrs"] = {a: _column(data, a, "attrs") for a in attrs}
    # priority="pop" names an attribute: take it from the column of that name
    prio = opts.get("priority")
    if isinstance(prio, str) and data is not None and _has_column(data, prio):
        if attrs is None:
            opts["attrs"] = {prio: _column(data, prio, "priority")}
        elif isinstance(attrs, Mapping) and prio not in attrs:
            opts["attrs"] = {**attrs, prio: _column(data, prio, "priority")}
    # marker_size None: rcParams lines.markersize² (36 pt²), the markers seaborn.scatterplot
    # draws, which is also the default of the matplotlib helper
    return _mpl_label_points(ax, xs, ys, labels, marker_size=marker_size, **opts)
