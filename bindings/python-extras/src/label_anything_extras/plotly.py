"""Plotly helpers: label data points of a Plotly figure.

``label_lines(fig, **opts)`` labels the line traces of a figure along their lines, each
label turned to its line's direction (an annotation with ``textangle``).

``label_points(fig, x, y, labels, **opts)`` maps the points to pixels of the plot area
(layout ``width``/``height``, ``margin`` and the axis ``domain`` and ``range``), places
the labels with :func:`label_anything.place` and returns layout **annotations** (one per
label, centred on its box) and leader **shapes** (``type="path"``), adding them to the
figure unless ``add=False``.

Positions are exact for a fixed figure size, so the helper sets ``layout.width`` /
``height`` (default 700 × 450) and the type and range of the axes (computed from the data
when unset) on the figure. Linear, log and date axes are supported. The markers of the
other scatter traces on the same axes are ``points`` obstacles, their lines and those of
shapes ``lines`` obstacles, and the figure's annotations ``text`` obstacles. Text is
measured with the engine's bundled font (the browser's font may differ slightly; the
annotations are centred on their boxes to absorb this).
"""

from __future__ import annotations

import html
import math
import re
from collections.abc import Iterable, Mapping
from datetime import datetime, timedelta
from typing import Any, Dict, List, NamedTuple, Optional, Tuple

import label_anything as la
from label_anything.labels import is_missing, label_dict

from ._defaults import default_avoid, item_ids, layered_avoid, take_per_item, warn

__all__ = ["PlotlyLabels", "label_lines", "label_points"]

_DEFAULT_SIZE = (700.0, 450.0)
_DEFAULT_MARGIN = {"l": 80.0, "r": 80.0, "t": 100.0, "b": 80.0}
_DEFAULT_COLORWAY = (
    "#1f77b4", "#ff7f0e", "#2ca02c", "#d62728", "#9467bd", "#8c564b", "#e377c2", "#7f7f7f", "#bcbd22", "#17becf",
)
#: The traces whose points and lines the helper knows.
_SCATTER = ("scatter", "scattergl")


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


def _axis(fig: Any, ref: str, key: str) -> Any:
    """A property of an axis, falling back to the template's for all axes of its letter."""
    name = _axis_name(ref)
    v = _layout(fig, name, key)
    return _get(fig.layout, "template", "layout", name[:5], key) if v is None else v


def _refs(trace: Any) -> Tuple[str, ...]:
    """The x and the y axis of a trace (none: a pie, a map)."""
    return (trace.xaxis or "x", trace.yaxis or "y") if "xaxis" in trace else ()


def _is_shown(trace: Any) -> bool:
    return trace.visible in (None, True)


#: What plotly.js reads as a date; it leaves out the time zone.
_DATE = re.compile(
    r"\s*(\d{4})(?:-(\d\d?)(?:-(\d\d?)(?:[ Tt]([01]?\d|2[0-3])(?::([0-5]\d)(?::([0-5]\d(?:\.\d+)?))?"
    r"(?:[Zz]|[+-]\d\d(?::?\d\d)?)?)?)?)?)?\s*"
)
_EPOCH = datetime(1970, 1, 1)


def _ms(v: Any) -> float:
    """A date as plotly.js reads it, in ms since 1970 (NaN: no date)."""
    m = _DATE.fullmatch(v.isoformat() if hasattr(v, "isoformat") else str(v))
    if m is None:
        return math.nan
    year, month, day, hour, minute, second = (float(g or d) for g, d in zip(m.groups(), (0, 1, 1, 0, 0, 0)))
    try:
        date = datetime(int(year), int(month), int(day), int(hour), int(minute))
    except ValueError:  # 30 February
        return math.nan
    return (date - _EPOCH) / timedelta(milliseconds=1) + second * 1000.0


def _read(v: Any, date: bool = False) -> float:
    """A data value: a number, on a date axis ms since 1970 (NaN: neither)."""
    ms = _ms(v) if date else math.nan
    if math.isfinite(ms) or getattr(getattr(v, "dtype", None), "kind", "") == "M":
        return ms
    try:
        return float(v)
    except (TypeError, ValueError):
        return math.nan


def _data(trace: Any, letter: str, date: bool) -> List[float]:
    """The x or y values of a trace; without any, plotly.js counts from ``x0`` by ``dx``."""
    values = trace[letter]
    if values is not None:
        return [_read(v, date) for v in values]
    others = trace["y" if letter == "x" else "x"]
    start, step = trace[f"{letter}0"], trace[f"d{letter}"]
    first = 0.0 if start is None else _read(start, date)
    return [first + i * (1.0 if step is None else float(step)) for i in range(0 if others is None else len(others))]


def _first(trace: Any, letter: str) -> Any:
    """The values of a trace that decide on the type of an axis without one."""
    if trace.visible is False:
        return []
    values, start = _get(trace, letter), _get(trace, f"{letter}0")
    if values is not None:
        return values
    if start is None and trace.type in ("box", "violin"):  # they stand at their names
        return [trace.name or "trace"]
    return [] if start is None else [start]


def _type_of(values: Any, strict: bool) -> str:
    """The type plotly.js gives an axis with these values: more than twice as many dates or
    texts as numbers make a date or a category axis (``strict``: "5" is a text)."""
    dates = numbers = numerals = texts = 0
    for v in {str(v): v for v in values[:: max(1, len(values) // 1000)]}.values():
        number = math.isfinite(_read(v))
        numeral = number and strict and isinstance(v, str)
        dates += math.isfinite(_ms(v))
        numbers += number
        numerals += numeral
        texts += numeral or not number and not is_missing(v)
    if dates > 2 * numbers:
        return "date"
    return "category" if texts > 2 * (numbers - numerals) else "linear"


class _Axis:
    """An axis as plotly.js shows it: its type, its range (log10 on log axes, ms since 1970 on
    date axes) and its domain, with the mapping to pixels from the domain's top left corner."""

    def __init__(self, fig: Any, ref: str, type_: str, limits: Tuple[float, float], plot: float) -> None:
        self.fig, self.ref, self.name, self.type, self.plot = fig, ref, _axis_name(ref), type_, plot
        self.r0, self.r1 = limits
        base = _axis(fig, ref, "overlaying")
        shared = any(base in _refs(t) for t in fig.data)  # else plotly.js drops the axis below
        self.d0, self.d1 = map(float, _axis(fig, base if shared else ref, "domain") or (0.0, 1.0))

    @property
    def length(self) -> float:
        return (self.d1 - self.d0) * self.plot

    def widen(self, factor: float) -> None:
        """Bring the axis to fewer pixels per unit, as ``scaleanchor`` does."""
        toward = _axis(self.fig, self.ref, "constraintoward")
        end = {"left": 0.0, "bottom": 0.0, "right": 1.0, "top": 1.0}.get(toward, 0.5)
        if _axis(self.fig, self.ref, "constrain") == "domain":
            c = self.d0 + (self.d1 - self.d0) * end
            self.d0, self.d1 = c + (self.d0 - c) / factor, c + (self.d1 - c) / factor
        else:
            c = self.r0 + (self.r1 - self.r0) * end
            self.r0, self.r1 = c + (self.r0 - c) * factor, c + (self.r1 - c) * factor

    def to_range(self, v: float) -> float:
        if self.type == "log":
            return math.log10(v) if v > 0 else math.nan
        return v

    def to_pixel(self, r: float) -> float:
        f = (r - self.r0) / (self.r1 - self.r0)
        return (f if self.ref[0] == "x" else 1.0 - f) * self.length

    def locate(self, ref: Optional[str], v: Any, data: bool = False) -> float:
        """The pixel of a position on this axis (a range value, or ``data``), on its domain or
        on the paper (NaN: on none of them)."""
        x = self.ref[0] == "x"
        if (ref or self.ref[0]) == self.ref:
            r = _read(v, self.type == "date")
            return self.to_pixel(self.to_range(r) if data else r)
        if ref == "paper":
            return (_read(v) - self.d0 if x else self.d1 - _read(v)) * self.plot
        return (_read(v) if x else 1.0 - _read(v)) * self.length if ref == f"{self.ref} domain" else math.nan

    def at(self, px: float) -> Any:
        """The range value at a pixel, as annotations take it."""
        f = px / self.length
        return self.value(self.r0 + (f if self.ref[0] == "x" else 1.0 - f) * (self.r1 - self.r0))

    def value(self, r: float) -> Any:
        return (_EPOCH + timedelta(milliseconds=r)).isoformat(" ") if self.type == "date" else r

    def path(self, px: float) -> str:
        """The data value at a pixel, as the path of a shape takes it."""
        v = self.at(px)
        return v.replace(" ", "_") if isinstance(v, str) else f"{10.0**v if self.type == 'log' else v:.12g}"


def _limits(fig: Any, refs: List[str], type_: str, points: Mapping[str, List[Any]]) -> Tuple[float, float]:
    """The range of the axes ``refs``, which match: as set, else that of the points, of the
    scatter traces and of the shapes and annotations at data values."""
    date = type_ == "date"
    ranges = [r for r in (_axis(fig, ref, "range") for ref in refs) if r]
    low, high = next((r for r in ranges if None not in r), ranges[0] if ranges else (None, None))
    if low is not None and high is not None:
        return _read(low, date), _read(high, date)
    values: List[float] = []
    zero = _axis(fig, refs[0], "rangemode") == "tozero"
    for ref in refs:
        d = ref[0]
        values += [_read(v, date) for v in points.get(ref, ())]
        for t in fig.data:
            if not _is_shown(t) or ref not in _refs(t):
                continue
            wide = _wide(t, d)
            if wide:
                example = ", ".join(f"{_axis_name(r)}_range=[low, high]" for r in _refs(t))
                raise ValueError(
                    f"{_axis_name(ref)}: the helper cannot work out how far {wide} reach: set the range first, "
                    f"fig.update_layout({example})"
                )
            values += _data(t, d, date)
            zero = zero or t.fill == f"tozero{d}"
        for s in fig.layout.shapes or ():
            if (s[f"{d}ref"] or d) == ref and s.type != "path" and s[f"{d}sizemode"] != "pixel":
                values += [_read(s[f"{d}0"], date), _read(s[f"{d}1"], date)]
    if type_ == "log":
        values = [math.log10(v) for v in values if v > 0]
    for ref in refs:  # annotations are in log10 units on log axes
        values += [_read(a[ref[0]], date) for a in fig.layout.annotations or () if (a[f"{ref[0]}ref"] or ref[0]) == ref]
    values = [v for v in values if math.isfinite(v)]
    if not values:  # the range of an empty axis
        lo, hi = (_ms("2000"), _ms("2001")) if date else (-1.0, 6.0)
    else:
        lo, hi = min(values), max(values)
        zero = zero and type_ == "linear"
        if zero:
            lo, hi = min(lo, 0.0), max(hi, 0.0)
        pad = 0.06 * (hi - lo or (86_400_000.0 if date else abs(lo) or 1.0))
        lo, hi = lo - pad * (not zero or lo < 0), hi + pad * (not zero or hi > 0 or lo == 0)
        if type_ == "linear" and _axis(fig, refs[0], "rangemode") == "nonnegative":
            lo, hi = max(lo, 0.0), hi if hi > 0 else 1.0
    if "reversed" in str(_axis(fig, refs[0], "autorange")):
        lo, hi = hi, lo
    return lo if low is None else _read(low, date), hi if high is None else _read(high, date)


def _wide(trace: Any, letter: str) -> Optional[str]:
    """What makes a trace reach beyond its x or y values, if anything does."""
    if trace.type not in _SCATTER:
        return f"{trace.type} traces"
    if _get(trace, "stackgroup"):
        return "stacked traces"
    bars = trace[f"error_{letter}"]
    has_bars = bars.array is not None or bars.value is not None or bars.type == "sqrt"
    return "error bars" if has_bars and bars.visible is not False else None


def _linked(start: str, links: List[Tuple[str, str, float]]) -> Dict[str, float]:
    """The axes that ``links`` (axis, the one it refers to, ratio) tie to ``start``, each with
    its ratio to it."""
    found, size = {start: 1.0}, 0
    while len(found) > size:
        size = len(found)
        for a, b, ratio in links:
            if b in found:
                found.setdefault(a, found[b] * ratio)
            elif a in found:
                found[b] = found[a] / ratio
    return found


def _axes(fig: Any, points: Dict[str, List[Any]], plot: Mapping[str, float]) -> Dict[str, _Axis]:
    """The axes of the labels (``points``: their x and y values by axis) and all that plotly.js
    ties to them: one range for axes that match, one scale for those with a ``scaleanchor``."""
    refs = sorted({k[0] + k[5:] for k in fig.layout if k[1:5] == "axis"} | set(points))
    matches = [(r, _axis(fig, r, "matches"), 1.0) for r in refs if _axis(fig, r, "matches") in refs]

    def group(ref: str) -> List[str]:  # the axis that the others refer to comes first
        return sorted(_linked(ref, matches), key=lambda r: (_axis(fig, r, "matches") is not None, r))

    def type_of(ref: str) -> str:
        same = group(ref)
        for r in same:
            given = _axis(fig, r, "type")
            if given not in (None, "-"):
                return str(given)
        numbers = _axis(fig, ref, "autotypenumbers") or _layout(fig, "autotypenumbers")
        data = [_first(t, r[0]) for r in same for t in fig.data if r in _refs(t)]
        for values in [*data, *(points.get(r, []) for r in same)]:
            if len(values):
                return _type_of(values, numbers == "strict")
        return "linear"

    scales = [
        (r, to, float(_axis(fig, r, "scaleratio") or 1.0))
        for r in refs
        for to in [_axis(fig, r, "scaleanchor")]
        if to in refs and type_of(r) == type_of(to)
    ]
    axes: Dict[str, _Axis] = {}
    for start in points:
        tied = _linked(start, matches + scales)
        for ref in sorted(set(tied) - set(axes)):
            type_ = type_of(ref)
            if type_ not in ("linear", "log", "date"):
                raise ValueError(f"{_axis_name(ref)}: only linear, log and date axes are supported (type {type_!r})")
            if _axis(fig, ref, "rangebreaks"):
                raise ValueError(f"{_axis_name(ref)}: axes with rangebreaks are not supported")
            axes[ref] = _Axis(fig, ref, type_, _limits(fig, group(ref), type_, points), plot[ref[0]])
        if any(r in tied for r, _, _ in scales):
            density = {r: axes[r].length / abs(axes[r].r1 - axes[r].r0) / tied[r] for r in tied}
            for r in tied:
                axes[r].widen(density[r] / min(density.values()))
    return axes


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


def _radii(trace: Any, n: int) -> List[float]:
    """The radii plotly.js draws the ``n`` markers of a trace with (default size: 6 px)."""
    size = _get(trace, "marker", "size")
    if size is None or isinstance(size, (int, float)):
        return [(6.0 if size is None else float(size)) / 2.0] * n
    marker = trace.marker
    scaled = [_read(v) / 2.0 / (marker.sizeref or 1.0) for v in size]
    if marker.sizemode == "area":
        scaled = [math.sqrt(max(v, 0.0)) for v in scaled]
    return [max(v, marker.sizemin or 0.0) if v > 0 else 0.0 for v in scaled]


#: The point between two others where a step line of a ``line.shape`` turns.
_STEPS: Dict[str, Any] = {
    "hv": lambda a, b: [(b[0], a[1])],
    "vh": lambda a, b: [(a[0], b[1])],
    "hvh": lambda a, b: [((a[0] + b[0]) / 2.0, a[1]), ((a[0] + b[0]) / 2.0, b[1])],
    "vhv": lambda a, b: [(a[0], (a[1] + b[1]) / 2.0), (b[0], (a[1] + b[1]) / 2.0)],
}


def _runs(trace: Any, points: List[Tuple[float, float]]) -> List[List[Tuple[float, float]]]:
    """The stretches of a trace's line between its gaps, as drawn (canvas px)."""
    runs: List[List[Tuple[float, float]]] = [[]]
    turn = _STEPS.get(_get(trace, "line", "shape"))
    for p in points:
        if all(map(math.isfinite, p)):
            runs[-1] += (turn(runs[-1][-1], p) if turn and runs[-1] else []) + [p]
        elif not trace.connectgaps:
            runs.append([])
    return [r for r in runs if len(r) > 1]


def _color(fig: Any, trace: Any) -> str:
    """The colour plotly.js gives the line of a trace: its own, that of its markers, or the
    colour of the colorway at its place among all traces but the hidden ones."""
    for part in ("line", "marker"):
        own = _get(trace, part, "color")
        if isinstance(own, str):
            return own
    place = 0
    for t in fig.data:
        if t is trace or t == trace:
            break
        place += t.visible is not False
    colorway = _layout(fig, "colorway") or _DEFAULT_COLORWAY
    return str(colorway[place % len(colorway)])


_TAG = re.compile(r"(<[^<>]*>)")


def _shown(text: str) -> List[List[Tuple[str, float, Optional[int]]]]:
    """What plotly.js shows of a text with markup: its lines, each in pieces of one style
    (text, size in em, weight). It draws the tags that it does not know."""
    lines: List[List[Tuple[str, float, Optional[int]]]] = [[]]
    styles: List[str] = []
    for i, part in enumerate(_TAG.split(text)):
        tag = re.match(r"<(/?)([^ >]*)", part) if i % 2 else None
        name = tag[2].lower() if tag else ""
        if name == "br":
            lines.append([])
        elif tag and name in ("b", "i", "em", "s", "u", "a", "span", "sub", "sup"):
            if not tag[1]:
                styles.append(name)
            elif name in styles:
                styles.remove(name)
        elif part:
            size = 0.7 if "sub" in styles or "sup" in styles else 1.0
            lines[-1].append((html.unescape(part), size, 700 if "b" in styles or "em" in styles else None))
    return lines


def _text_sizes(texts: List[Tuple[str, float]], fonts: Mapping[str, Any]) -> List[Tuple[float, float]]:
    """Width and height (px) of texts with their font sizes, as plotly.js shows them."""
    shown = [_shown(text) for text, _ in texts]
    lines = [(i, line) for i, text in enumerate(shown) for line in text if line]
    items: List[Any] = []  # per line its pieces for the width and its characters for the height
    for i, line in lines:
        size = texts[i][1]
        items.append(la.Composite([la.Text(t, font=la.Font(size=em * size, weight=w)) for t, em, w in line], gap=0))
        items.append(la.Text("".join(t for t, _, _ in line), font=la.Font(size=size)))
    places = [(0.0, 1000.0 * k) for k in range(len(items))]
    res = la.place(places, items, canvas=(1e5, 1000.0 * len(items) + 1.0), padding=0, **fonts)
    boxes = [(p.box.w, p.box.h) if p.box else (0.0, 0.0) for p in res.placements]
    sizes = [(0.0, 0.0)] * len(texts)
    for k, (i, line) in enumerate(lines):
        # the lines are 1.3 em apart; sub- and superscripts reach beyond theirs
        extra = 1.3 * (len(shown[i]) - 1) + 0.6 * any(em < 1.0 for _, em, _ in line)
        sizes[i] = max(sizes[i][0], boxes[2 * k][0]), max(sizes[i][1], boxes[2 * k + 1][1] + extra * texts[i][1])
    return sizes


def _measure_markup(labels: List[Any], font_size: float, fonts: Mapping[str, Any]) -> List[Any]:
    """The labels, those with markup with the size of what plotly.js shows of them."""
    out, found = list(labels), {}
    for i, given in enumerate(labels):
        if isinstance(given, str) and "<" not in given and "&" not in given:
            continue
        label = label_dict(given)
        if label["type"] != "text" or "width" in label:
            continue
        shown = _shown(label["text"])
        if not any(t.strip() for line in shown for t, _, _ in line):
            out[i] = ""  # nothing to see: no label
        elif shown != [[(label["text"], 1.0, None)]]:
            found[i] = {**label, "text": label["text"].replace("\n", "<br>")}
    texts = [(d["text"], float((d.get("font") or {}).get("size") or font_size)) for d in found.values()]
    for (i, label), (w, h) in zip(found.items(), _text_sizes(texts, fonts)):
        out[i] = {**label, "width": w, "height": h}
    return out


def _annotation_boxes(fig: Any, axes: Tuple[_Axis, _Axis], font_size: float, fonts: Mapping[str, Any]) -> List[Any]:
    """The outlines (canvas px) of the figure's annotations on these axes or on the paper."""
    found = []
    for a in fig.layout.annotations or ():
        at, auto = [], []
        for axis in axes:
            d = axis.ref[0]
            px = axis.locate(a[f"{d}ref"], a[d])
            share = _read(a[d]) if a[f"{d}ref"] not in (None, axis.ref) else 0.5
            if a.showarrow is not False:  # the text stands at the tail of the arrow
                share, tail = 0.5, a[f"a{d}"]
                if a[f"a{d}ref"] not in (None, "pixel"):
                    px = axis.locate(a[f"a{d}ref"], tail)
                else:
                    px += (-10.0 if d == "x" else -30.0) if tail is None else float(tail)
            at.append(px + (a[f"{d}shift"] or 0.0) * (1.0 if d == "x" else -1.0))
            auto.append(0.5 if share < 1 / 3 else -0.5 if share > 2 / 3 else 0.0)
        if a.visible is not False and all(map(math.isfinite, at)):
            found.append((a, at, auto))
    boxes = []
    texts = [(a.text or "", float(a.font.size or font_size)) for a, _, _ in found]
    for (a, (x, y), auto), (text, size), (w, _) in zip(found, texts, _text_sizes(texts, fonts)):
        h = (1.3 * len(_shown(text)) - 0.1) * size
        rim = 2.0 * ((1.0 if a.borderpad is None else a.borderpad) + (1.0 if a.borderwidth is None else a.borderwidth))
        w, h = (a.width or w) + rim, (a.height or h) + rim
        side = {"left": 0.5, "center": 0.0, "right": -0.5}.get(a.xanchor, auto[0])
        up = {"top": 0.5, "middle": 0.0, "bottom": -0.5}.get(a.yanchor, -auto[1])
        turn = math.radians(float(a.textangle or 0.0))
        c, s = math.cos(turn), math.sin(turn)
        if a.showarrow is not False:  # turned about its anchor
            x, y = x + side * w * c - up * h * s, y + side * w * s + up * h * c
        else:  # turned, then anchored
            x, y = x + side * (abs(w * c) + abs(h * s)), y + up * (abs(w * s) + abs(h * c))
        corners = ((-w / 2, -h / 2), (w / 2, -h / 2), (w / 2, h / 2), (-w / 2, h / 2))
        boxes.append([[x + u * c - v * s, y + u * s + v * c] for u, v in corners])
    return boxes


def _check_legend(
    fig: Any, width: float, margin: Mapping[str, float], font_size: float, fonts: Mapping[str, Any]
) -> None:
    """Warn when plotly.js will narrow the plot area for the legend on its right."""
    x, anchor, orientation, symbols = (_layout(fig, "legend", k) for k in ("x", "xanchor", "orientation", "itemwidth"))
    x = 1.02 if x is None else float(x)
    if x < 1.0 or anchor not in (None, "left") or orientation == "h":
        return
    # traces with a colour scale have a colour bar instead, unless they ask for an entry
    listed = [
        t for t in fig.data
        if t.visible is not False and "showlegend" in t and (t.showlegend or "colorscale" not in t)
    ]
    names = [str(t.name or "trace 0") for t in listed if t.showlegend is not False]
    wanted = _layout(fig, "showlegend")
    if wanted is None:
        wanted = len(listed) > 1 or any(t.showlegend for t in listed)
    if not wanted or not names or _layout(fig, "margin", "autoexpand") is False:
        return
    size = float(_layout(fig, "legend", "font", "size") or font_size)
    title = _layout(fig, "legend", "title", "text") or ""
    (heading, _), *entries = _text_sizes([(title, 1.2 * size), *((name, size) for name in names)], fonts)
    # 10 px around the symbols, 12 px to the edge; the legend starts at x, in widths of the plot area
    need = max(heading, max(w for w, _ in entries) + float(symbols or 30.0) + 10.0) + 12.0
    need = (need + (x - 1.0) * (width - margin["l"])) / x
    if need > margin["r"] + 1.0:
        warn(
            "the browser will narrow the plot area for the legend, and labels may overlap: before labeling, hide "
            "it, fig.update_layout(showlegend=False), or give it room, "
            f"fig.update_layout(margin_r={math.ceil(need * 1.1 / 10.0) * 10})"
        )


def label_points(
    fig: Any,
    x: Iterable[Any],
    y: Iterable[Any],
    labels: Iterable[Any],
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

    ``x`` and ``y`` are data values: numbers, or on a date axis dates and date strings.

    * ``labels``: one per point: texts, numbers or any label of :func:`label_anything.place`;
      a missing or blank one (``None``, NaN, ``""``) means no label. Markup (``<i>``,
      ``<sub>``, ``<br>``) is measured as Plotly shows it; such a label is never wrapped or
      replaced by its ``alternatives``.
    * ``xref`` / ``yref`` (or ``row`` / ``col`` of a subplot grid): the axes. An axis without
      a range gets one that shows its scatter traces and the points, shared with the axes
      that match it. How far other traces (bars, heatmaps), stacked traces and error bars
      reach is not known here: set the range first.
    * ``font_size``: px (default: the layout font size, else 12).
    * ``marker_size``: marker diameter in px, scalar or one per point (default: that of the
      marker drawn at the point, else 6).
    * ``avoid_traces``: the scatter traces and the lines of shapes (``add_hline``) on these
      axes are obstacles. The figure's annotations always are (``avoid={"text": "ignore"}``
      turns that off).
    * ``add``: add the annotations and shapes to ``fig``.
    * ``annotation_kw`` / ``line_kw``: extra annotation properties / shape line style; a
      ``font`` in ``annotation_kw`` is merged into the measured one (``color``,
      ``family``, ...); a different ``size`` raises ``TypeError`` (use ``font_size``).
    * ``**opts``: keyword options of :func:`label_anything.place`. The warnings of the result
      are also given as Python warnings, as is one when the legend will not fit into the
      right margin: the browser then narrows the plot area, and labels may overlap.
    """
    return _label(
        fig, x, y, labels, None, xref=xref, yref=yref, row=row, col=col, font_size=font_size,
        marker_size=marker_size, avoid_traces=avoid_traces, add=add, annotation_kw=annotation_kw,
        line_kw=line_kw, preset=preset, opts=opts,
    )


def _is_line_trace(t: Any) -> bool:
    if getattr(t, "type", None) not in _SCATTER:
        return False
    mode = getattr(t, "mode", None)
    return _is_shown(t) and (mode is None or "lines" in mode)


def label_lines(
    fig: Any,
    traces: Optional[Iterable[Any]] = None,
    labels: Optional[Iterable[Any]] = None,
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
    in the colour of the line. Of a line with gaps, the longest run is labeled.

    * ``traces``: the traces to label, or their indices in ``fig.data`` (default: the
      visible scatter traces of these axes that draw lines and have a ``name``).
    * ``labels``: one label per trace (default: the traces' names).
    * ``xref`` / ``yref`` (or ``row`` / ``col``), ``font_size``, ``avoid_traces``, ``add``,
      ``annotation_kw``, ``line_kw``, ``**opts``: as for :func:`label_points`;
      ``rotation=0`` keeps the labels upright.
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
            and _refs(t) == (xref, yref)
        ]
    else:
        picked = [fig.data[t] if isinstance(t, int) else t for t in traces]
    label_list = list(labels) if labels is not None else [getattr(t, "name", None) or "" for t in picked]
    if len(label_list) != len(picked):
        raise ValueError(f"labels must have one entry per trace ({len(label_list)}, {len(picked)})")
    if any(_get(t, "stackgroup") for t in picked):
        raise ValueError("stacked traces are not supported: they are drawn at their sums")
    return _label(
        fig, [], [], label_list, picked, xref=xref, yref=yref, row=row, col=col, font_size=font_size,
        marker_size=None, avoid_traces=avoid_traces, add=add, annotation_kw=annotation_kw,
        line_kw=line_kw, preset=preset, opts=opts,
    )


def _label(
    fig: Any,
    x: Iterable[Any],
    y: Iterable[Any],
    labels: Iterable[Any],
    lines: Optional[List[Any]],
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
    (``lines``: the trace of each label)."""
    for k in ("canvas", "anchors", "labels", "background"):
        if k in opts:
            raise TypeError(f"label_points and label_lines compute {k!r} themselves")
    if row is not None or col is not None:
        sub = fig.get_subplot(row or 1, col or 1)
        xref = sub.xaxis.plotly_name.replace("axis", "")
        yref = sub.yaxis.plotly_name.replace("axis", "")
    x, y, label_list = list(x), list(y), list(labels)
    n = len(label_list)
    if lines is None and (len(x) != n or len(y) != n):
        raise ValueError(f"x, y and labels must have the same length ({len(x)}, {len(y)}, {n})")

    width = float(fig.layout.width or _layout(fig, "width") or _DEFAULT_SIZE[0])
    height = float(fig.layout.height or _layout(fig, "height") or _DEFAULT_SIZE[1])
    margins = {k: _layout(fig, "margin", k) for k in _DEFAULT_MARGIN}
    margin = {k: float(_DEFAULT_MARGIN[k] if v is None else v) for k, v in margins.items()}
    plot_w = width - margin["l"] - margin["r"]
    plot_h = height - margin["t"] - margin["b"]
    if plot_w <= 0 or plot_h <= 0:
        raise ValueError("the figure margins leave no plot area")
    if font_size is None:
        fs = _layout(fig, "font", "size")
        font_size = float(fs) if fs else 12.0
    fonts = {k: v for k, v in opts.items() if k == "measure" or k.startswith("font")}
    _check_legend(fig, width, margin, font_size, fonts)

    axes = _axes(fig, {xref: x, yref: y}, {"x": plot_w, "y": plot_h})
    ax_x, ax_y = axes[xref], axes[yref]
    # canvas = the plot area of these axes; pixels from its top-left corner
    cw, ch = ax_x.length, ax_y.length

    def to_canvas(px: float, py: float) -> Tuple[float, float]:
        return ax_x.to_pixel(ax_x.to_range(px)), ax_y.to_pixel(ax_y.to_range(py))

    def drawn(trace: Any) -> List[Tuple[float, float]]:
        both = zip(_data(trace, "x", ax_x.type == "date"), _data(trace, "y", ax_y.type == "date"))
        return [to_canvas(px, py) for px, py in both]

    def spot(p: Any) -> Tuple[float, float]:
        return round(p[0], 3), round(p[1], 3)

    # the other scatter traces: the lines, and the markers with their radii
    vector: List[Dict[str, Any]] = list(opts.pop("vector", None) or [])
    markers: List[List[Tuple[Tuple[float, float], float]]] = []
    for t in fig.data:
        if t.type not in _SCATTER or _refs(t) != (xref, yref) or not _is_shown(t) or _get(t, "stackgroup"):
            continue
        pts = drawn(t)
        mode = getattr(t, "mode", None) or ("lines+markers" if len(pts) < 20 else "lines")
        if "markers" in mode:
            markers.append([(p, r) for p, r in zip(pts, _radii(t, len(pts))) if all(map(math.isfinite, p))])
        runs = _runs(t, pts) if "lines" in mode and avoid_traces else []
        if runs:
            vector.append({"class": "lines", "polylines": runs, "width": float(_get(t, "line", "width") or 2.0)})
    for shape in fig.layout.shapes or () if avoid_traces else ():
        if shape.type != "line" or shape.visible is False:
            continue
        xs = [ax_x.locate(shape.xref, v, data=True) for v in (shape.x0, shape.x1)]
        ys = [ax_y.locate(shape.yref, v, data=True) for v in (shape.y0, shape.y1)]
        if all(map(math.isfinite, xs + ys)):
            vector.append({"class": "lines", "polylines": [list(zip(xs, ys))], "width": float(shape.line.width or 2.0)})

    ids = item_ids(opts, n)
    anchors: List[Any]
    marks: Optional[List[Any]]
    if lines is None:
        points = []
        for name, values, axis in (("x", x, ax_x), ("y", y, ax_y)):
            points.append([_read(v, axis.type == "date") for v in values])
            unread = [v for v, f in zip(values, points[-1]) if math.isnan(f) and not is_missing(v)]
            if unread:
                kind = "date" if axis.type == "date" else "number"
                raise ValueError(f"{name}: {unread[0]!r} is not a {kind} ({axis.name} is a {axis.type} axis)")
        anchors = [to_canvas(px, py) for px, py in zip(*points)]
        keep = [i for i in range(n) if all(map(math.isfinite, anchors[i]))]
        anchors = [anchors[i] for i in keep]
        if marker_size is None:
            radius = {spot(p): r for trace in markers for p, r in trace}
            marks = [la.Mark.circle(radius.get(spot(p), 3.0)) for p in anchors]
        else:
            sizes = _sizes(marker_size, n)
            marks = [la.Mark.circle(sizes[i] / 2.0) for i in keep]
    else:
        # a line anchor per trace: its longest run (a line needs a length)
        keep, anchors, marks = [], [], None
        for i, t in enumerate(lines):
            run = max(_runs(t, drawn(t)), key=len, default=[])
            if any(q != run[0] for q in run) and not is_missing(label_list[i]) and label_list[i] != "":
                keep.append(i)
                anchors.append(la.Line(run, width=float(_get(t, "line", "width") or 2.0)))
    per_item = take_per_item(opts, keep, n, ("attrs", "required", "groups", "keep_with", "regions", "item_placement"))

    if avoid_traces:
        labeled = {spot(p) for p in anchors} if lines is None else set()
        for trace in markers:
            free = [(p, r) for p, r in trace if spot(p) not in labeled]
            if free and len({r for _, r in free}) == 1:
                vector.append({"class": "points", "points": [p for p, _ in free], "r": free[0][1]})
            elif free:
                vector.append({"class": "points", "circles": [(*p, r) for p, r in free]})
    texts = _annotation_boxes(fig, (ax_x, ax_y), font_size, fonts)
    if texts:
        vector.append({"class": "text", "polygons": texts})

    avoid = default_avoid(opts)
    if avoid:
        opts["avoid"] = layered_avoid(avoid, opts.pop("avoid", None))
    res = la.place(
        anchors,
        _measure_markup([label_list[i] for i in keep], font_size, fonts),
        ids=[ids[i] for i in keep],
        marks=marks,
        canvas=(cw, ch),
        font_size=font_size,
        preset=preset,
        vector=vector or None,
        **per_item,
        **opts,
    )
    for w in res.warnings:
        warn(w["message"])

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
    colors = {ids[i]: _color(fig, lines[i]) for i in keep} if lines is not None else {}
    for p in res.placed:
        if p.box is None:
            continue
        cx, cy = p.box.center
        size = float((p.text or {}).get("font_size", font_size))
        ann: Dict[str, Any] = {
            "x": ax_x.at(cx),
            "y": ax_y.at(cy),
            "xref": xref,
            "yref": yref,
            "text": "<br>".join(p.lines),
            "font": {**font_kw, "size": size},
        }
        # a label along its line: turned about its center (clockwise, as Plotly turns text),
        # in the line's colour unless the caller chose one
        if p.rotation:
            ann["textangle"] = p.rotation
        if p.id in colors and "color" not in font_kw:
            ann["font"]["color"] = colors[p.id]
        ann.update(akw)
        annotations.append(ann)
        for ld in p.all_leaders:
            for poly in (ld.points, ld.underline or ()):
                if len(poly) < 2:
                    continue
                path = " ".join(
                    f"{'M' if i == 0 else 'L'} {ax_x.path(px)},{ax_y.path(py)}"
                    for i, (px, py) in enumerate(poly)
                )
                shapes.append(
                    {"type": "path", "path": path, "xref": xref, "yref": yref, "line": dict(line), "layer": "above"}
                )

    # fix size, margins, axis types and ranges so the computed pixel positions stay valid
    fig.update_layout(width=width, height=height, margin={k: margin[k] for k in ("l", "r", "t", "b")})
    for axis in axes.values():
        limits = [axis.value(axis.r0), axis.value(axis.r1)]
        fig.update_layout({axis.name: {"type": axis.type, "range": limits, "autorange": False}})
    if add:
        fig.update_layout(
            annotations=list(fig.layout.annotations or ()) + annotations,
            shapes=list(fig.layout.shapes or ()) + shapes,
        )
    return PlotlyLabels(res, annotations, shapes)
