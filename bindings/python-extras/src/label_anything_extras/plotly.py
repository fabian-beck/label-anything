"""Plotly helpers: label data points of a Plotly figure.

``label_lines(fig, **opts)`` labels the line traces of a figure along their lines, each
label turned to its line's direction (an annotation with ``textangle``).

``label_points(fig, x, y, labels, **opts)`` maps the points to pixels of the plot area
(layout ``width``/``height``, ``margin`` and the axis ``domain`` and ``range``), places
the labels with :func:`label_anything.place` and returns layout **annotations** (one per
label, centred on its box) and leader **shapes** (``type="path"``), adding them to the
figure unless ``add=False``.

Positions are exact for a fixed figure size, so the helper sets ``layout.width`` /
``height`` (default 700 × 450) and the axis ranges (computed from the data when unset)
on the figure. Linear and log axes are supported. Markers of the other scatter traces
on the same axes are ``points`` obstacles and their lines ``lines`` obstacles. Text is
measured with the engine's bundled font (the browser's font may differ slightly; the
annotations are centred on their boxes to absorb this).
"""

from __future__ import annotations

import math
from collections.abc import Mapping, Sequence
from typing import Any, Dict, List, NamedTuple, Optional, Tuple

import label_anything as la
from label_anything.problem import avoid_dict, merge

from ._defaults import default_avoid, item_ids, take_per_item

__all__ = ["PlotlyLabels", "label_lines", "label_points"]

_DEFAULT_SIZE = (700.0, 450.0)
_DEFAULT_MARGIN = {"l": 80.0, "r": 80.0, "t": 100.0, "b": 80.0}


class PlotlyLabels(NamedTuple):
    """What :func:`label_points` returns."""

    result: la.Result
    #: ``layout.annotations`` entries (dicts), one per placed label.
    annotations: List[Dict[str, Any]]
    #: ``layout.shapes`` entries (dicts) for the leader lines.
    shapes: List[Dict[str, Any]]


def _get(obj: Any, *path: str) -> Any:
    for k in path:
        if obj is None:
            return None
        try:
            obj = obj[k]
        except (KeyError, IndexError, TypeError, ValueError):
            return None
    return obj


def _layout(fig: Any, *path: str) -> Any:
    """A layout value, falling back to the figure's template."""
    v = _get(fig.layout, *path)
    if v is None:
        v = _get(fig.layout, "template", "layout", *path)
    return v


def _axis_name(ref: str) -> str:
    return ("xaxis" if ref.startswith("x") else "yaxis") + ref[1:]


class _Axis:
    """Data → pixel mapping of one axis (range in axis units: log10 for log axes)."""

    def __init__(self, fig: Any, ref: str, values: List[float], pixel0: float, pixel1: float) -> None:
        name = _axis_name(ref)
        self.ref = ref
        self.name = name
        typ = _layout(fig, name, "type")
        if typ in ("date", "category", "multicategory"):
            raise ValueError(f"{name}: only linear and log axes are supported (type {typ!r})")
        self.log = typ == "log"
        rng = _layout(fig, name, "range")
        if rng is not None and len(rng) == 2 and None not in rng:
            r0, r1 = float(rng[0]), float(rng[1])
            self.explicit = True
        else:
            vals = [self.to_range(v) for v in values]
            vals = [v for v in vals if math.isfinite(v)]
            if not vals:
                r0, r1 = -1.0, 6.0
            else:
                lo, hi = min(vals), max(vals)
                span = hi - lo if hi > lo else (abs(lo) or 1.0)
                r0, r1 = lo - 0.06 * span, hi + 0.06 * span
            if _layout(fig, name, "autorange") == "reversed":
                r0, r1 = r1, r0
            self.explicit = False
        self.r0, self.r1 = r0, r1
        self.p0, self.p1 = pixel0, pixel1

    def to_range(self, v: float) -> float:
        if self.log:
            return math.log10(v) if v > 0 else math.nan
        return float(v)

    def to_pixel(self, v: float) -> float:
        return self.p0 + (self.to_range(v) - self.r0) / (self.r1 - self.r0) * (self.p1 - self.p0)

    def range_at(self, px: float) -> float:
        """Axis-range value (log10 on log axes) at a pixel — annotation positions."""
        return self.r0 + (px - self.p0) / (self.p1 - self.p0) * (self.r1 - self.r0)

    def data_at(self, px: float) -> float:
        """Data value at a pixel — shape positions (plotly converts log axes itself)."""
        r = self.range_at(px)
        return 10.0**r if self.log else r


def _numeric(seq: Any) -> List[float]:
    out: List[float] = []
    if seq is None:
        return out
    for v in seq:
        try:
            out.append(float(v))
        except (TypeError, ValueError):
            out.append(math.nan)
    return out


def _sizes(marker_size: Any, n: int) -> List[float]:
    """Marker diameters: one number for all points, or one per point (a sequence, NumPy
    array or pandas Series)."""
    if isinstance(marker_size, (str, bytes)):
        raise TypeError(f"marker_size must be a number or one number per point (got {marker_size!r})")
    try:
        sizes = [float(s) for s in marker_size]
    except TypeError:  # a number (also a NumPy scalar or 0-d array)
        return [float(marker_size)] * n
    if len(sizes) != n:
        raise ValueError(f"marker_size has {len(sizes)} values but there are {n} points")
    return sizes


def _fmt(v: float) -> str:
    return repr(round(v, 6))


def label_points(
    fig: Any,
    x: Sequence[Any],
    y: Sequence[Any],
    labels: Sequence[Any],
    *,
    xref: str = "x",
    yref: str = "y",
    row: Optional[int] = None,
    col: Optional[int] = None,
    font_size: Optional[float] = None,
    marker_size: Any = None,
    avoid_traces: bool = True,
    add: bool = True,
    annotation_kw: Optional[Mapping[str, Any]] = None,
    line_kw: Optional[Mapping[str, Any]] = None,
    preset: Optional[str] = "scatter",
    **opts: Any,
) -> PlotlyLabels:
    """Place labels for the points ``(x, y)`` of a ``plotly.graph_objects.Figure``.

    * ``xref`` / ``yref`` (or ``row`` / ``col`` of a subplot grid): the axes.
    * ``font_size``: px (default: the layout font size, else 12).
    * ``marker_size``: marker diameter in px, scalar or one per point (default 6).
    * ``avoid_traces``: other scatter traces on these axes are obstacles.
    * ``add``: add the annotations and shapes to ``fig``.
    * ``annotation_kw`` / ``line_kw``: extra annotation properties / shape line style; a
      ``font`` in ``annotation_kw`` is merged into the measured one (``color``,
      ``family``, ...); a different ``size`` raises ``TypeError`` (use ``font_size``).
    * ``**opts``: keyword options of :func:`label_anything.place`.
    """
    return _label(
        fig, x, y, labels, None, xref=xref, yref=yref, row=row, col=col, font_size=font_size,
        marker_size=marker_size, avoid_traces=avoid_traces, add=add, annotation_kw=annotation_kw,
        line_kw=line_kw, preset=preset, opts=opts,
    )


def _is_line_trace(t: Any) -> bool:
    if getattr(t, "type", None) not in ("scatter", "scattergl"):
        return False
    mode = getattr(t, "mode", None)
    return mode is None or "lines" in mode


def label_lines(
    fig: Any,
    traces: Optional[Sequence[Any]] = None,
    labels: Optional[Sequence[Any]] = None,
    *,
    xref: str = "x",
    yref: str = "y",
    row: Optional[int] = None,
    col: Optional[int] = None,
    font_size: Optional[float] = None,
    avoid_traces: bool = True,
    add: bool = True,
    annotation_kw: Optional[Mapping[str, Any]] = None,
    line_kw: Optional[Mapping[str, Any]] = None,
    preset: Optional[str] = "scatter",
    **opts: Any,
) -> PlotlyLabels:
    """Label the line traces of a ``plotly.graph_objects.Figure`` along their lines.

    Every label goes along its line (a line anchor, spec §6.5a): above or below it,
    turned to the direction of the stretch under it, as an annotation with ``textangle``
    in the colour of the line.

    * ``traces``: the traces to label, or their indices in ``fig.data`` (default: the
      scatter traces of these axes that draw lines and have a ``name``).
    * ``labels``: one label per trace (default: the traces' names).
    * ``xref`` / ``yref`` (or ``row`` / ``col``), ``font_size``, ``avoid_traces``, ``add``,
      ``annotation_kw``, ``line_kw``, ``**opts``: as for :func:`label_points`;
      ``line_rotation=0`` keeps the labels upright.
    """
    if row is not None or col is not None:
        sub = fig.get_subplot(row or 1, col or 1)
        xref = sub.xaxis.plotly_name.replace("axis", "")
        yref = sub.yaxis.plotly_name.replace("axis", "")
        row = col = None
    if traces is None:
        picked = [
            t
            for t in fig.data
            if _is_line_trace(t)
            and getattr(t, "name", None)
            and (getattr(t, "xaxis", None) or "x") == xref
            and (getattr(t, "yaxis", None) or "y") == yref
        ]
    else:
        picked = [fig.data[t] if isinstance(t, int) else t for t in traces]
    label_list = list(labels) if labels is not None else [getattr(t, "name", None) or "" for t in picked]
    if len(label_list) != len(picked):
        raise ValueError(f"labels must have one entry per trace ({len(label_list)}, {len(picked)})")
    lines = []
    for t in picked:
        lw = _get(t, "line", "width")
        lines.append((_numeric(t.x), _numeric(t.y), float(lw) if lw else 2.0, _get(t, "line", "color")))
    return _label(
        fig, [], [], label_list, lines, xref=xref, yref=yref, row=row, col=col, font_size=font_size,
        marker_size=None, avoid_traces=avoid_traces, add=add, annotation_kw=annotation_kw,
        line_kw=line_kw, preset=preset, opts=opts,
    )


def _label(
    fig: Any,
    x: Sequence[Any],
    y: Sequence[Any],
    labels: Sequence[Any],
    lines: Optional[List[Tuple[List[float], List[float], float, Any]]],
    *,
    xref: str,
    yref: str,
    row: Optional[int],
    col: Optional[int],
    font_size: Optional[float],
    marker_size: Any,
    avoid_traces: bool,
    add: bool,
    annotation_kw: Optional[Mapping[str, Any]],
    line_kw: Optional[Mapping[str, Any]],
    preset: Optional[str],
    opts: Dict[str, Any],
) -> PlotlyLabels:
    """The work of :func:`label_points` (``lines`` is ``None``) and :func:`label_lines`
    (``lines``: per label the x and y values of its line, its width in px and its colour)."""
    for k in ("canvas", "anchors", "labels", "background"):
        if k in opts:
            raise TypeError(f"label_points and label_lines compute {k!r} themselves")
    if row is not None or col is not None:
        sub = fig.get_subplot(row or 1, col or 1)
        xref = sub.xaxis.plotly_name.replace("axis", "")
        yref = sub.yaxis.plotly_name.replace("axis", "")
    xs, ys = _numeric(x), _numeric(y)
    label_list = list(labels)
    n = len(label_list)
    if lines is None and (len(xs) != n or len(ys) != n):
        raise ValueError(f"x, y and labels must have the same length ({len(xs)}, {len(ys)}, {n})")

    width = float(fig.layout.width or _layout(fig, "width") or _DEFAULT_SIZE[0])
    height = float(fig.layout.height or _layout(fig, "height") or _DEFAULT_SIZE[1])
    margin = {k: float(_layout(fig, "margin", k) if _layout(fig, "margin", k) is not None else d) for k, d in _DEFAULT_MARGIN.items()}
    plot_w = width - margin["l"] - margin["r"]
    plot_h = height - margin["t"] - margin["b"]
    if plot_w <= 0 or plot_h <= 0:
        raise ValueError("the figure margins leave no plot area")
    xdom = _layout(fig, _axis_name(xref), "domain") or (0.0, 1.0)
    ydom = _layout(fig, _axis_name(yref), "domain") or (0.0, 1.0)
    # canvas = the plot area of these axes; pixels from its top-left corner
    cw = (float(xdom[1]) - float(xdom[0])) * plot_w
    ch = (float(ydom[1]) - float(ydom[0])) * plot_h

    traces = [
        t
        for t in fig.data
        if getattr(t, "type", None) in ("scatter", "scattergl")
        and (getattr(t, "xaxis", None) or "x") == xref
        and (getattr(t, "yaxis", None) or "y") == yref
    ]
    all_x = list(xs) + [v for t in traces for v in _numeric(t.x)] + [v for ln in lines or [] for v in ln[0]]
    all_y = list(ys) + [v for t in traces for v in _numeric(t.y)] + [v for ln in lines or [] for v in ln[1]]
    ax_x = _Axis(fig, xref, all_x, 0.0, cw)
    ax_y = _Axis(fig, yref, all_y, ch, 0.0)  # y up: range start at the bottom

    def to_canvas(px: float, py: float) -> Tuple[float, float]:
        return ax_x.to_pixel(px), ax_y.to_pixel(py)

    ids = item_ids(opts, n)
    anchors: List[Any]
    marks: Optional[List[Any]]
    if lines is None:
        keep = [i for i in range(n) if all(math.isfinite(v) for v in to_canvas(xs[i], ys[i]))]
        anchors = [to_canvas(xs[i], ys[i]) for i in keep]
        sizes = _sizes(6.0 if marker_size is None else marker_size, n)
        marks = [la.Mark.circle(sizes[i] / 2.0) for i in keep]
    else:
        # a line anchor per trace: its finite points in canvas px (a line needs a length)
        keep, anchors, marks = [], [], None
        for i, (lx, ly, lw, _color) in enumerate(lines):
            pts = [to_canvas(a, b) for a, b in zip(lx, ly)]
            pts = [q for q in pts if all(math.isfinite(c) for c in q)]
            if len(pts) >= 2 and any(q != pts[0] for q in pts) and label_list[i] not in (None, ""):
                keep.append(i)
                anchors.append(la.Line(pts, width=lw))
    per_item = take_per_item(opts, keep, n, ("attrs", "required", "groups", "keep_with", "item_placement"))

    vector: List[Dict[str, Any]] = list(opts.pop("vector", None) or [])
    if avoid_traces:
        labeled = {(round(a[0], 3), round(a[1], 3)) for a in anchors} if lines is None else set()
        for t in traces:
            tx, ty = _numeric(t.x), _numeric(t.y)
            pts = [to_canvas(a, b) for a, b in zip(tx, ty)]
            pts = [p for p in pts if all(math.isfinite(c) for c in p)]
            mode = getattr(t, "mode", None) or ("lines+markers" if len(pts) < 20 else "lines")
            if "markers" in mode:
                size = _get(t, "marker", "size")
                r = (float(size) / 2.0) if isinstance(size, (int, float)) else 3.0
                free = [list(p) for p in pts if (round(p[0], 3), round(p[1], 3)) not in labeled]
                if free:
                    vector.append({"class": "points", "points": free, "r": r})
            if "lines" in mode and len(pts) >= 2:
                lw = _get(t, "line", "width")
                vector.append({"class": "lines", "polylines": [[list(p) for p in pts]], "width": float(lw) if lw else 2.0})

    avoid = default_avoid(opts)
    if avoid:
        user_avoid = opts.pop("avoid", None)
        if user_avoid is not None:
            merge(avoid, avoid_dict(user_avoid))
        opts["avoid"] = avoid
    if font_size is None:
        fs = _layout(fig, "font", "size")
        font_size = float(fs) if fs else 12.0
    res = la.place(
        anchors,
        [label_list[i] for i in keep],
        ids=[ids[i] for i in keep],
        marks=marks,
        canvas=(cw, ch),
        font_size=font_size,
        preset=preset,
        vector=vector or None,
        **per_item,
        **opts,
    )

    akw: Dict[str, Any] = {"showarrow": False, "xanchor": "center", "yanchor": "middle"}
    akw.update(annotation_kw or {})
    font_kw: Dict[str, Any] = dict(akw.pop("font", None) or {})
    if font_kw.get("size") not in (None, font_size):
        raise TypeError(
            f"annotation_kw font size {font_kw['size']!r} differs from the measured labels "
            f"({font_size!r} px); set it with font_size="
        )
    line: Dict[str, Any] = {"color": "#555555", "width": 1}
    line.update(line_kw or {})
    annotations: List[Dict[str, Any]] = []
    shapes: List[Dict[str, Any]] = []
    colors = {ids[i]: lines[i][3] for i in keep} if lines is not None else {}
    for p in res.placed:
        if p.box is None:
            continue
        cx, cy = p.box.center
        size = float((p.text or {}).get("font_size", font_size))
        ann: Dict[str, Any] = {
            "x": ax_x.range_at(cx),
            "y": ax_y.range_at(cy),
            "xref": xref,
            "yref": yref,
            "text": "<br>".join(p.lines),
            "font": {**font_kw, "size": size},
        }
        # a label along its line: turned about its center (clockwise, as Plotly turns text),
        # in the line's colour unless the caller chose one
        if p.rotation:
            ann["textangle"] = p.rotation
        if isinstance(colors.get(p.id), str) and "color" not in font_kw:
            ann["font"]["color"] = colors[p.id]
        ann.update(akw)
        annotations.append(ann)
        for ld in p.all_leaders:
            for poly in (ld.points, ld.underline or ()):
                if len(poly) < 2:
                    continue
                path = " ".join(
                    f"{'M' if i == 0 else 'L'} {_fmt(ax_x.data_at(px))},{_fmt(ax_y.data_at(py))}"
                    for i, (px, py) in enumerate(poly)
                )
                shapes.append(
                    {"type": "path", "path": path, "xref": xref, "yref": yref, "line": dict(line), "layer": "above"}
                )

    # fix size, margins and ranges so the computed pixel positions stay valid
    fig.update_layout(width=width, height=height, margin={k: margin[k] for k in ("l", "r", "t", "b")})
    fig.update_layout({ax_x.name: {"range": [ax_x.r0, ax_x.r1], "autorange": False}})
    fig.update_layout({ax_y.name: {"range": [ax_y.r0, ax_y.r1], "autorange": False}})
    if add:
        fig.update_layout(
            annotations=list(fig.layout.annotations or ()) + annotations,
            shapes=list(fig.layout.shapes or ()) + shapes,
        )
    return PlotlyLabels(res, annotations, shapes)
