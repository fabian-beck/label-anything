"""Matplotlib helpers: place labels for data points and lines of an ``Axes`` and draw them.

``label_lines(ax, **opts)`` labels the plotted lines of an axes along them (below).

``label_points(ax, x, y, labels, **opts)``

1. draws the figure (so the layout and the data → pixel transform are final) and fixes
   the axes limits;
2. renders the figure **without its text artists** as the background: with Agg as an
   RGBA array of the axes region (``background="raster"``, the default), or as SVG
   (``background="svg"``) with explicit class rules;
3. adds the existing visible texts (titles, tick labels, annotations, earlier labels)
   as hard ``text`` obstacles, legends as hard ``legend`` obstacles and the other axes
   (insets, colorbars, neighbouring panels) as hard ``axes`` obstacles;
4. measures label text with the figure's own renderer, so the boxes match the drawn text;
5. solves with :func:`label_anything.place` (``**opts`` are its keyword options) and
   draws a text artist per label line plus ``Line2D`` leaders.

Coordinates: matplotlib display pixels (origin bottom-left, ``fig.dpi``) map to canvas
pixels (origin top-left) of either the axes region (``region="axes"``) or the whole
figure (``region="figure"``, labels may use the margins).
"""

from __future__ import annotations

import contextlib
import inspect
import io
import math
from collections.abc import Iterable, Iterator, Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any, Callable, Dict, List, NamedTuple, Optional, Set, Tuple, Union

import numpy as np
from matplotlib import cbook, rcParams
from matplotlib.artist import Artist
from matplotlib.axes import Axes
from matplotlib.backends.backend_agg import FigureCanvasAgg, RendererAgg
from matplotlib.colors import to_hex, to_rgba
from matplotlib.container import Container
from matplotlib.figure import Figure
from matplotlib.font_manager import FontProperties, weight_dict
from matplotlib.legend import Legend
from matplotlib.lines import Line2D
from matplotlib.text import Annotation, Text
from matplotlib.transforms import Bbox

import label_anything as la

from ._defaults import LINE_LABELS, default_avoid, item_ids, layered_avoid, take, take_per_item, warn

__all__ = [
    "FigureBackground",
    "Frame",
    "MatplotlibLabels",
    "figure_background",
    "label_lines",
    "label_points",
    "svg_classes",
    "text_measure",
]

#: gid given to the figure background patch while the SVG background is rendered.
FIGURE_PATCH_GID = "la-bg-figure"
#: gid prefix of the axes background patches (``la-bg-axes-0``, ...).
AXES_PATCH_GID = "la-bg-axes-"


def svg_classes(patch_gids: Sequence[str] = (FIGURE_PATCH_GID, AXES_PATCH_GID + "0")) -> List[Dict[str, str]]:
    """Class rules for matplotlib's SVG output.

    The figure and axes background patches (rendered with the given gids) are ignored —
    the axes patch covers less than 90 % of the figure, so the generic ``:background``
    rule of the presets would not catch it. Markers (``<use>``, and the paths of a scatter
    plot whose dots differ in size) are ``points``, stroked paths (lines, spines, ticks)
    are ``lines``, everything else (bars, fills, images) is ``ink``.
    """
    ignore = ", ".join(f"#{g} *" for g in patch_gids)
    return [
        {"selector": ignore, "class": "ignore"},
        {"selector": "use, circle, ellipse, [id^='PathCollection_'] path", "class": "points"},
        {"selector": "path:unfilled, line, polyline", "class": "lines"},
        {"selector": "*", "class": "ink"},
    ]


@dataclass(frozen=True)
class Frame:
    """Maps display pixels (origin bottom-left) to canvas pixels (origin top-left)."""

    #: Height of the rendered figure in display px.
    fig_height: float
    #: Display x of the canvas's left edge.
    left: float
    #: Distance of the canvas's top edge from the figure top (px).
    top: float
    width: float
    height: float

    def to_canvas(self, disp: Any) -> Any:
        d = np.asarray(disp, dtype=float).reshape(-1, 2)
        return np.column_stack([d[:, 0] - self.left, (self.fig_height - d[:, 1]) - self.top])

    def to_display(self, pts: Any) -> Any:
        p = np.asarray(pts, dtype=float).reshape(-1, 2)
        return np.column_stack([p[:, 0] + self.left, self.fig_height - (p[:, 1] + self.top)])

    def rect(self, x0: float, y0: float, x1: float, y1: float) -> List[float]:
        """Canvas ``[x, y, w, h]`` of a display-space box."""
        return [x0 - self.left, (self.fig_height - y1) - self.top, x1 - x0, y1 - y0]


@dataclass
class FigureBackground:
    """A rendered figure, ready to be passed to :func:`label_anything.place`."""

    #: RGBA ``uint8`` array (raster) or SVG markup.
    background: Any
    frame: Frame
    #: ``la.place`` keyword options: ``canvas`` and, for SVG, ``svg_classes``; for rasters,
    #: ``background_options`` with the ink background colour.
    options: Dict[str, Any] = field(default_factory=dict)
    #: Canvas ``[x, y, w, h]`` of the texts left out.
    text_rects: List[List[float]] = field(default_factory=list)
    #: Canvas ``[x, y, w, h]`` of the legends.
    legend_rects: List[List[float]] = field(default_factory=list)
    #: Canvas ``[x, y, w, h]`` of the axes beside or over the target axes, and of their ticks.
    axes_rects: List[List[float]] = field(default_factory=list)
    renderer: Optional[RendererAgg] = None


class MatplotlibLabels(NamedTuple):
    """What :func:`label_points` returns: the result and the created artists."""

    result: la.Result
    #: One text artist per label line, in placement order (one for all lines of a label
    #: with a ``bbox`` or a formula).
    texts: List[Text]
    #: Leader lines (and baseline underlines).
    leaders: List[Line2D]
    #: The artists of each placed label (its text lines and leaders), by item id.
    by_id: Dict[str, List[Artist]]

    @property
    def artists(self) -> List[Artist]:
        return [*self.texts, *self.leaders]

    def remove(self) -> None:
        """Remove the created artists from the axes (those that are still there)."""
        for a in self.artists:
            with contextlib.suppress(ValueError, NotImplementedError):  # removed, axes cleared
                a.remove()


def _root_figure(obj: Union[Axes, Figure]) -> Figure:
    """The root figure of an axes, figure or subfigure."""
    fig: Any = obj.figure if isinstance(obj, Axes) else obj
    while not isinstance(fig, Figure):  # SubFigure → parent
        fig = fig.figure
    return fig


def _refresh(fig: Figure) -> None:
    """Schedule a redraw of a canvas on screen: one of a GUI, or an Agg canvas of a web
    page. The others draw on save (and a PDF canvas asked to draw changes ``fig.dpi``)."""
    canvas: Any = fig.canvas
    web = isinstance(canvas, FigureCanvasAgg) and type(canvas) is not FigureCanvasAgg
    if canvas.required_interactive_framework or web:
        canvas.draw_idle()


@contextlib.contextmanager
def _agg_canvas(fig: Figure) -> Iterator[Any]:
    """The figure's Agg canvas, or a temporary one (the original canvas is restored).

    (Typed ``Any``: ``backend_agg`` has no type annotations.)"""
    canvas = fig.canvas
    if isinstance(canvas, FigureCanvasAgg):
        yield canvas
        return
    agg = FigureCanvasAgg(fig)
    try:
        yield agg
    finally:
        fig.set_canvas(canvas)


def _lay_out(fig: Figure, canvas: Any) -> None:
    """Bring the layout of the figure up to date, as drawing it does."""
    if canvas.get_default_filetype() == "png":
        fig.draw_without_rendering()
    else:  # (it would lay the figure out for the renderer of that file type)
        canvas.draw()


def _visible_texts(fig: Figure) -> List[Any]:
    return [t for t in fig.findobj(match=Text) if t.get_visible()]


def _settled_without_text(fig: Figure) -> bool:
    """Whether a drawing without texts puts everything where a full drawing does: no layout
    engine moves the axes with every drawing, and no text keeps a state from its drawing (as
    its frame does, and an annotation for its arrow)."""
    engine = getattr(fig, "get_layout_engine", None)  # matplotlib >= 3.6
    if engine is None or engine() is not None:
        return False
    return all(
        type(t) in (Text, Annotation) and t.get_bbox_patch() is None and getattr(t, "arrow_patch", None) is None
        for t in _visible_texts(fig)
    )


def _draw_without_text(fig: Figure, canvas: Any) -> Tuple[Set[Text], bool]:
    """Draw the figure without its texts. Returns the texts it came to, and whether it added
    none (tick labels), which it may have drawn."""
    known = {id(t) for t in fig.findobj(match=Text)}
    with _without_text(fig) as skipped:
        canvas.draw()
    return skipped, all(id(t) in known for t in _visible_texts(fig))


@contextlib.contextmanager
def _without_text(fig: Figure) -> Iterator[Set[Text]]:
    """Draw no text artist, only the arrow of an annotation. Yields the set that collects the
    texts a draw comes to: not the tick labels beyond the limits or the texts of hidden axes.

    The texts stay visible and only their drawing is skipped: a layout engine
    (constrained, tight, compressed) runs with every draw, and it would give the room of
    hidden tick labels and titles to the axes, so that the figure read here would not be
    the figure the labels are drawn into.
    """
    skipped: Set[Text] = set()

    def skip(text: Any) -> Callable[[Any], None]:
        annotation = isinstance(text, Annotation)

        def draw(renderer: Any) -> None:
            if not text.get_visible() or annotation and not text._check_xy(renderer):
                return  # hidden, or an annotation of a point outside the axes
            if annotation and text.arrow_patch is not None:
                text.update_positions(renderer)
                text.arrow_patch.draw(renderer)
            skipped.add(text)

        return draw

    texts = fig.findobj(match=Text)
    for t in texts:
        setattr(t, "draw", skip(t))  # on the instance: shadows Text.draw
    try:
        yield skipped
    finally:
        for t in texts:
            vars(t).pop("draw", None)


def _text_box(text: Any, renderer: RendererAgg) -> Any:
    """Display box of a drawn text: with its frame (``bbox``), without an annotation's arrow."""
    frame = text.get_bbox_patch()
    return frame.get_window_extent(renderer) if frame is not None else Text.get_window_extent(text, renderer)


def _shown(artist: Any, kind: Any) -> Iterator[Any]:
    """The artists of a class inside ``artist`` that are shown: visible, and so is every
    artist they belong to."""
    for child in artist.get_children():
        if child.get_visible():
            if isinstance(child, kind):
                yield child
            yield from _shown(child, kind)


def _other_axes(ax: Axes, fig: Figure, renderer: RendererAgg) -> List[Any]:
    """Display boxes of the axes that labels of ``ax`` keep out of (insets, colorbars, other
    panels), and of their ticks with the tick labels. Axes behind ``ax`` (a twin, the parent of
    an inset, a backdrop) and transparent ones over it do not count."""
    boxes: List[Any] = []
    own = ax.get_window_extent(renderer)
    center = (own.x0 + own.x1) / 2.0, (own.y0 + own.y1) / 2.0
    for other in _shown(fig, Axes):
        solid = hasattr(other, "zaxis")  # 3-D axes: drawn with their patch whatever the settings say
        if other is ax or not (solid or other.axison):
            continue
        box, patch = other.get_window_extent(renderer), other.patch
        filled = (solid or other.get_frame_on()) and patch.get_visible() and to_rgba(patch.get_facecolor())[3] > 0
        behind = box.contains(*center) and box.width * box.height > 0.99 * own.width * own.height
        if not behind and (filled or not own.fully_overlaps(box)):
            ticks = [getattr(other, name) for name in ("xaxis", "yaxis", "zaxis") if hasattr(other, name)]
            boxes += [box, *(axis.get_tightbbox(renderer) for axis in ticks)]
    return [bb for bb in boxes if bb is not None]


def _engine_weight(weight: Union[int, str, None]) -> Union[int, str, None]:
    """A matplotlib font weight as the engine takes it: ``normal``, ``bold`` or a number."""
    if isinstance(weight, str) and weight not in ("normal", "bold"):
        return int(weight_dict.get(weight, weight))  # 'semibold' -> 600; '600' -> 600
    return weight


def _facecolor(*colors: Any) -> str:
    """First opaque colour as ``#rrggbb`` (white if all are transparent)."""
    for c in colors:
        rgba = to_rgba(c)
        if rgba[3] >= 0.5:
            return str(to_hex(rgba, keep_alpha=False))
    return "#ffffff"


def _axes_box(ax: Axes, renderer: RendererAgg) -> Tuple[float, float, float, float]:
    bb = ax.get_window_extent(renderer)
    return float(bb.x0), float(bb.y0), float(bb.x1), float(bb.y1)


def figure_background(
    target: Union[Axes, Figure],
    *,
    kind: Optional[str] = "raster",
    region: str = "axes",
) -> FigureBackground:
    """Render a figure without its texts as a background.

    ``target``: the axes whose region is the canvas (``region="axes"``), or a figure
    (whole figure). ``kind``: ``"raster"`` (Agg RGBA array), ``"svg"`` (SVG markup with
    :func:`svg_classes` rules) or ``None`` (only the frame and the boxes of the texts,
    legends and other axes).
    """
    snap = _snapshot(target, kind, region)
    _refresh(_root_figure(target))
    return snap


def _snapshot(target: Union[Axes, Figure], kind: Optional[str], region: str) -> FigureBackground:
    """:func:`figure_background`, but a canvas on screen still shows the figure without texts."""
    if kind not in ("raster", "svg", None):
        raise ValueError(f"kind must be 'raster', 'svg' or None (got {kind!r})")
    if region not in ("axes", "figure"):
        raise ValueError(f"region must be 'axes' or 'figure' (got {region!r})")
    ax = target if isinstance(target, Axes) else None
    fig = _root_figure(target)
    if ax is None:
        region = "figure"
    with _agg_canvas(fig) as canvas:
        # one drawing for the positions and the pixels where possible, else two
        skipped: Set[Text] = set()
        drawn = False
        if kind != "svg" and _settled_without_text(fig):
            skipped, drawn = _draw_without_text(fig, canvas)
        if not drawn:
            _lay_out(fig, canvas)
        renderer: Any = canvas.get_renderer()
        # the Agg buffer has integer size; SVG keeps the exact figure size
        if kind == "svg":
            fig_w, fig_h = float(fig.bbox.width), float(fig.bbox.height)
        else:
            fig_w, fig_h = float(renderer.width), float(renderer.height)
        if region == "axes" and ax is not None:
            x0, y0, x1, y1 = _axes_box(ax, renderer)
            if kind == "svg":
                frame = Frame(fig_h, x0, fig_h - y1, x1 - x0, y1 - y0)
            else:
                c0, c1 = max(0, math.floor(x0)), min(int(fig_w), math.ceil(x1))
                r0, r1 = max(0, math.floor(fig_h - y1)), min(int(fig_h), math.ceil(fig_h - y0))
                frame = Frame(fig_h, float(c0), float(r0), float(c1 - c0), float(r1 - r0))
        else:
            frame = Frame(fig_h, 0.0, 0.0, fig_w, fig_h)
        # boxes of the texts, legends and other axes, measured before the figure is drawn as SVG
        # (with another dpi)
        text_boxes = [(t, _text_box(t, renderer)) for t in _visible_texts(fig) if t.get_text().strip()]
        legend_rects = [frame.rect(*lg.get_window_extent(renderer).extents) for lg in _shown(fig, Legend)]
        axes_rects = [frame.rect(*bb.extents) for bb in _other_axes(ax, fig, renderer)] if ax is not None else []
        options: Dict[str, Any] = {"canvas": (frame.width, frame.height)}
        background: Any = None
        if kind != "svg" and not drawn:
            skipped, _ = _draw_without_text(fig, canvas)
        if kind == "raster":
            rgba = np.asarray(canvas.buffer_rgba())
            c0, r0 = int(frame.left), int(frame.top)
            background = rgba[r0 : r0 + int(frame.height), c0 : c0 + int(frame.width)].copy()
            face = _facecolor(ax.get_facecolor(), fig.get_facecolor()) if region == "axes" and ax is not None else _facecolor(fig.get_facecolor())
            options["background_options"] = {"ink": {"background": face}}
        elif kind == "svg":
            gids = [FIGURE_PATCH_GID] + [f"{AXES_PATCH_GID}{i}" for i in range(len(fig.axes))]
            patches = [fig.patch] + [a.patch for a in fig.axes]
            old = [p.get_gid() for p in patches]
            for p, g in zip(patches, gids):
                p.set_gid(g)
            buf = io.StringIO()
            part = Bbox.from_bounds(frame.left, fig_h - frame.top - frame.height, frame.width, frame.height)
            try:
                with _without_text(fig) as skipped:
                    fig.savefig(buf, format="svg", bbox_inches=part.transformed(fig.dpi_scale_trans.inverted()))
            finally:
                for p, g0 in zip(patches, old):
                    p.set_gid(g0)
            background = buf.getvalue()
            options["svg_classes"] = svg_classes(gids)
    return FigureBackground(
        background=background,
        frame=frame,
        options=options,
        text_rects=[
            frame.rect(*bb.extents) for t, bb in text_boxes if t in skipped and bb.width > 0 and bb.height > 0
        ],
        legend_rects=legend_rects,
        axes_rects=axes_rects,
        renderer=renderer,
    )


def text_measure(
    fig: Figure, renderer: Optional[RendererAgg] = None, *, framed: bool = False
) -> Callable[[str, la.FontSpec], la.TextMetrics]:
    """A ``measure`` callback that uses the figure's text engine (font size px → pt at
    ``fig.dpi``). Ascent and descent are those of the letters l and p; ``framed``: those of
    the line that a ``bbox`` encloses, which can be taller."""
    if renderer is None:
        with _agg_canvas(fig) as canvas:
            renderer = canvas.get_renderer()
    r = renderer
    dpi = float(fig.dpi)
    vmetrics: Dict[Tuple[str, int, bool, float], Tuple[float, float]] = {}

    def prop(font: la.FontSpec) -> FontProperties:
        family = None if font.family.lower() in ("default", "") else font.family
        return FontProperties(
            family=family,
            weight=font.weight,
            style="italic" if font.italic else "normal",
            size=font.size * 72.0 / dpi,
        )

    def measure(text: str, font: la.FontSpec) -> la.TextMetrics:
        key = (font.family, font.weight, font.italic, font.size)
        p = prop(font)
        if key not in vmetrics and framed:
            line = Text(0, 0, "lp", fontproperties=p, figure=fig).get_window_extent(r)
            vmetrics[key] = (float(line.y1), -float(line.y0))
        elif key not in vmetrics:
            _, h, d = r.get_text_width_height_descent("lp", p, ismath=False)
            vmetrics[key] = (float(h - d), float(d))
        ascent, descent = vmetrics[key]
        width = 0.0
        if text:
            ismath: Any = bool(cbook.is_math_text(text))
            drawn = text if ismath else text.replace(r"\$", "$")
            width = float(r.get_text_width_height_descent(drawn, p, ismath=ismath)[0])
        return la.TextMetrics(width, ascent, descent)

    return measure


#: ``text_kw`` keys that are the label font: measured like the arguments of these names.
_FONT_KW = {
    "fontsize": "fontsize",
    "fontfamily": "fontfamily",
    "fontname": "fontfamily",
    "fontweight": "fontweight",
    "fontstyle": "fontstyle",
}
#: ``text_kw`` keys that change the size, shape or position of the drawn text in ways the
#: measurement does not see.
_UNMEASURED_KW = (
    "fontproperties",
    "font",
    "fontstretch",
    "fontvariant",
    "rotation",
    "usetex",
    "math_fontfamily",
    "linespacing",
    "wrap",
    "horizontalalignment",
    "verticalalignment",
    "transform",
)


def _check_options(helper: str, computed: Sequence[str], opts: Mapping[str, Any]) -> None:
    """Reject the options that the helper computes itself, and properties of the drawn texts."""
    known = inspect.signature(la.place).parameters
    for k in opts:
        if k in computed:
            raise TypeError(f"{helper} computes {k!r} itself")
        if k == "arrowprops" or k not in known and hasattr(Text, f"set_{k}"):
            raise TypeError(
                f"{helper}() got an unexpected keyword argument {k!r}: properties of the texts go into text_kw, "
                "those of the leaders into leader_kw"
            )


def _split_text_kw(text_kw: Optional[Mapping[str, Any]], font: Dict[str, Any]) -> Dict[str, Any]:
    """Move the font keys of ``text_kw`` into ``font`` (the measured font), which rcParams
    complete, and reject keys that would make the drawn labels differ from the measured
    ones; returns the rest under matplotlib's full names."""
    rest: Dict[str, Any] = cbook.normalize_kwargs(dict(text_kw or {}), Text)
    for key, name in _FONT_KW.items():
        if key not in rest:
            continue
        value = rest.pop(key)
        if font[name] is not None and font[name] != value:
            raise TypeError(
                f"the label {name} is given twice: {name}={font[name]!r} and text_kw[{key!r}]={value!r}"
            )
        font[name] = value
    for name, default in (("fontweight", rcParams["font.weight"]), ("fontstyle", rcParams["font.style"])):
        if font[name] is None and default != "normal":
            font[name] = default
    bad = [k for k in rest if k in _UNMEASURED_KW]
    if bad:
        raise TypeError(
            f"text_kw[{bad[0]!r}] would change the drawn labels after they were measured and placed; "
            "set the font with fontsize=, fontfamily=, fontweight= and fontstyle=, the lines with line_height="
        )
    return rest


def _background_kind(background: Any) -> Tuple[Optional[str], Any]:
    """``background=`` as the kind to render (``raster``, ``svg`` or none) and an explicit
    background to pass on instead."""
    if background is None or background is False:
        return None, None
    if isinstance(background, str) and background in ("raster", "svg"):
        return background, None
    return None, background


def _place_options(
    fig: Figure,
    snap: FigureBackground,
    opts: Dict[str, Any],
    explicit_bg: Any,
    fontsize: Union[float, str, None],
    fontfamily: Optional[str],
    fontweight: Union[int, str, None],
    fontstyle: Optional[str],
    measure: Union[bool, Callable[[str, la.FontSpec], Any]],
    avoid_texts: bool,
    preset: Optional[str],
    text_kw: Mapping[str, Any],
) -> Dict[str, Any]:
    """The keyword options of :func:`label_anything.place` for a rendered figure: canvas,
    background, the figure's texts, legends and other axes as obstacles, the label font and
    its measurement, room for a ``bbox`` around the text, then the caller's ``opts``."""
    dpi = float(fig.dpi)
    font_px = _font_px(fontsize, dpi)
    artist: Any = Text(0, 0, "", fontsize=fontsize, **text_kw)
    measure_fn: Any = None
    if measure is True:
        measured = text_measure(fig, snap.renderer, framed=artist.get_bbox_patch() is not None)
        measure_fn = measured
        if not artist.get_parse_math():  # a dollar sign is a dollar sign
            measure_fn = lambda text, font: measured(text.replace("$", r"\$"), font)
    elif callable(measure):
        measure_fn = measure

    vector = list(opts.pop("vector", None) or [])
    if avoid_texts and snap.text_rects:
        vector.append({"class": "text", "rects": snap.text_rects})
    hard: Dict[str, Any] = {}
    for name, rects in (("legend", snap.legend_rects), ("axes", snap.axes_rects)):
        if rects:
            vector.append({"class": name, "rects": rects})
            hard[name] = "hard"
    avoid = layered_avoid(
        default_avoid(opts),
        {"label": hard, "leader": hard} if hard else None,
        opts.pop("avoid", None),
    )

    place_opts: Dict[str, Any] = dict(snap.options)
    if explicit_bg is not None:
        place_opts["background"] = explicit_bg
    elif snap.background is not None:
        place_opts["background"] = snap.background
    for k in ("background_options", "svg_classes", "region"):
        if k in opts:
            place_opts[k] = opts.pop(k)
    place_opts.update(
        font_size=font_px,
        font_family=fontfamily,
        font_weight=_engine_weight(fontweight),
        font_style="italic" if fontstyle in ("italic", "oblique") else None,
        preset=preset,
        vector=vector or None,
        avoid=avoid or None,
        measure=measure_fn,
    )
    box = artist.get_bbox_patch()
    if box is not None and hasattr(box.get_boxstyle(), "pad") and "padding" not in (opts.get("defaults") or {}):
        # the box around the text, with half its stroke
        place_opts["padding"] = f"{box.get_boxstyle().pad + box.get_linewidth() / 2.0 / artist.get_fontsize()}em"
    place_opts.update(opts)
    return place_opts


def _font_kw(size: float, family: Optional[str], weight: Any, style: Optional[str], dpi: float) -> Dict[str, Any]:
    """The keywords of a text artist for a label font (size in px)."""
    kw: Dict[str, Any] = {"fontsize": size * 72.0 / dpi, "fontweight": weight or "normal"}
    if family not in (None, "", "default"):
        kw["fontfamily"] = family
    if style:
        kw["fontstyle"] = style
    return kw


def _style(label: Mapping[str, Any], default: Optional[str]) -> Optional[str]:
    """The font style of a label or of a part of one (a result names size, family and weight)."""
    style: Optional[str] = (label.get("font") or {}).get("style")
    return style or default


def _measure_formulas(
    labels: List[Any],
    place_opts: Mapping[str, Any],
    fig: Figure,
    renderer: Any,
    fontstyle: Optional[str],
    text_kw: Mapping[str, Any],
) -> Tuple[List[Any], Set[int]]:
    """The labels, those that matplotlib draws as mathtext (or with TeX) with the size of
    their drawing, and the indices of these: the engine would give every line the height of
    plain text and break a formula in two."""
    fonts = {k: v for k, v in place_opts.items() if k == "defaults" or k.startswith("font")}
    out, formulas = list(labels), set()
    for i, given in enumerate(labels):
        if isinstance(given, str) and "$" not in given and not rcParams["text.usetex"]:
            continue
        problem = la.Problem(**fonts).item((0, 0), given)
        label = problem.build()["items"][0]["label"]  # as a dict
        if label["type"] != "text" or "width" in label:
            continue
        font = problem.set(font=label.get("font")).build()["defaults"]["font"]
        style = _style(label, fontstyle)
        kw = _font_kw(font["size"], font.get("family"), font.get("weight"), style, float(fig.dpi))
        artist = Text(0, 0, label["text"], figure=fig, **text_kw, **kw)
        lines = artist.get_text().split("\n")
        if artist.get_usetex() or artist.get_parse_math() and any(cbook.is_math_text(ln) for ln in lines):
            box = artist.get_window_extent(renderer)
            out[i] = {**label, "width": float(box.width), "height": float(box.height), "lines": lines}
            formulas.add(i)
    return out, formulas


def _fix_limits(ax: Axes, name: str) -> None:
    """Switch autoscaling off, as the layout is only valid for the current limits."""
    shared: Set[Axes] = set()
    if ax.get_autoscalex_on():
        shared.update(ax.get_shared_x_axes().get_siblings(ax))
    if ax.get_autoscaley_on():
        shared.update(ax.get_shared_y_axes().get_siblings(ax))
    if any(other is not ax and other.get_visible() and not other.has_data() for other in shared):
        warn(
            f"{name} fixes the limits of the axes, and axes that share them have no data yet: what is "
            "plotted there later may be cut off (plot into all axes first, then label them)"
        )
    ax.set_xlim(ax.get_xlim())
    ax.set_ylim(ax.get_ylim())


def _font_px(fontsize: Union[float, str, None], dpi: float) -> float:
    pt = FontProperties(size=fontsize).get_size_in_points()
    return float(pt) * dpi / 72.0


def label_points(
    ax: Axes,
    x: Any,
    y: Any,
    labels: Iterable[Any],
    *,
    region: str = "axes",
    background: Any = "raster",
    fontsize: Union[float, str, None] = None,
    fontfamily: Optional[str] = None,
    fontweight: Union[int, str, None] = None,
    fontstyle: Optional[str] = None,
    marker_size: Any = None,
    measure: Union[bool, Callable[[str, la.FontSpec], Any]] = True,
    avoid_texts: bool = True,
    draw: bool = True,
    text_kw: Optional[Mapping[str, Any]] = None,
    leader_kw: Optional[Mapping[str, Any]] = None,
    preset: Optional[str] = "scatter",
    **opts: Any,
) -> MatplotlibLabels:
    """Place and draw labels for the points ``(x, y)`` (data coordinates) of ``ax``.

    * ``labels``: one per point: texts, numbers or any label of :func:`label_anything.place`;
      a missing or blank one (``None``, NaN, ``""``) means no label.
    * ``region``: ``"axes"`` (labels stay inside the axes) or ``"figure"`` (labels may
      use the figure margins). Legends and other axes (insets, colorbars, other panels)
      are hard obstacles of the classes ``legend`` and ``axes``.
    * ``background``: ``"raster"`` (the figure rendered with Agg without its texts, the
      default), ``"svg"`` (the figure as SVG without its texts, classified with
      :func:`svg_classes`), ``None``/``False`` (no background), or any ``background=``
      input of :func:`label_anything.place` matching the canvas.
    * ``fontsize`` (points or a size name; default ``rcParams["font.size"]``),
      ``fontfamily``, ``fontweight``, ``fontstyle``: label font.
    * ``marker_size``: marker area in points² like ``scatter(s=...)`` (scalar or one per
      point; default ``rcParams["lines.markersize"] ** 2``).
    * ``measure``: ``True`` measures with the figure's renderer, ``False`` uses the
      engine's bundled font, or a callable.
    * ``avoid_texts``: the figure's visible texts are hard ``text`` obstacles.
    * ``draw``: add the text and leader artists (otherwise only solve).
    * ``text_kw`` / ``leader_kw``: extra properties of the text and ``Line2D`` artists
      (``color``, ``zorder``, ``bbox``, ...). The pad of a ``bbox`` is part of the label:
      it sets ``padding``. Font keys (``fontsize``/``size``,
      ``fontfamily``/``family``, ``fontweight``/``weight``, ``fontstyle``/``style``) act
      like the arguments above; keys that change the text without being measured
      (``rotation``, ``fontproperties``, ``fontstretch``, ``usetex``, alignment, ...)
      raise ``TypeError``.
    * ``preset``: the problem preset (default ``"scatter"``).
    * ``**opts``: keyword options of :func:`label_anything.place` (``priority``,
      ``max_labels``, ``leaders``, ``avoid``, ``ids``, ``attrs``, ...).

    ``x`` and ``y`` are in the units of the axes' data: dates, categories and other
    matplotlib units are converted like the plotted data. The axes limits are fixed
    (autoscaling off), because the layout is computed for the current view; call
    ``label_points`` when the figure is final (size, layout, scales, colorbars and
    legends), as later changes move the data under the labels. Of axes that share their
    limits, plot into all before you label the first. Points with non-finite coordinates
    are skipped.

    A label with a formula (``"$R_0 = 2.5$"``) is drawn as matplotlib sets it, never
    wrapped or replaced by its ``alternatives``. The warnings of the result
    (``result.warnings``) are also given as Python warnings, as is one when no point lies
    inside the canvas.
    """
    _check_options("label_points", ("canvas", "anchors", "labels"), opts)
    fig = _root_figure(ax)
    font: Dict[str, Any] = dict(fontsize=fontsize, fontfamily=fontfamily, fontweight=fontweight, fontstyle=fontstyle)
    text_kw = _split_text_kw(text_kw, font)
    fontsize, fontfamily = font["fontsize"], font["fontfamily"]
    fontweight, fontstyle = font["fontweight"], font["fontstyle"]
    # dates, categories, ...: the axes' unit converters give the plotted values
    xs = np.asarray(_axis_units(ax.xaxis, x), dtype=float).ravel()
    ys = np.asarray(_axis_units(ax.yaxis, y), dtype=float).ravel()
    label_list = list(labels)
    n = len(label_list)
    if len(xs) != n or len(ys) != n:
        raise ValueError(f"x, y and labels must have the same length ({len(xs)}, {len(ys)}, {n})")
    _fix_limits(ax, "label_points")

    kind, explicit_bg = _background_kind(background)
    snap = _snapshot(ax, kind, region)
    frame = snap.frame
    dpi = float(fig.dpi)

    disp = ax.transData.transform(np.column_stack([xs, ys]))
    canvas_xy = frame.to_canvas(disp)
    keep = np.isfinite(canvas_xy).all(axis=1)
    idx = np.flatnonzero(keep)
    inside = (canvas_xy[idx] >= 0.0).all(axis=1) & (canvas_xy[idx] <= (frame.width, frame.height)).all(axis=1)
    if len(idx) and not inside.any():
        where = "axes" if region == "axes" else "figure"
        warn(
            f"label_points: none of the {len(idx)} points lies inside the {where} "
            "(are x and y in the units of the plotted data?)"
        )

    ids = item_ids(opts, n)
    per_item = take_per_item(
        opts, idx, n, ("attrs", "required", "groups", "keep_with", "svg_ids", "regions", "item_placement")
    )

    user_marks = opts.pop("marks", None)
    if user_marks is not None:
        marks = take([user_marks] * n if isinstance(user_marks, Mapping) else user_marks, idx)
    else:
        if marker_size is None:
            marker_size = float(rcParams["lines.markersize"]) ** 2
        sizes = np.broadcast_to(np.asarray(marker_size, dtype=float), (n,))
        marks = [la.Mark.circle(math.sqrt(max(float(sizes[i]), 0.0)) / 2.0 * dpi / 72.0) for i in idx]
    per_item.update(ids=[ids[i] for i in idx], marks=marks)

    place_opts = _place_options(
        fig, snap, opts, explicit_bg, fontsize, fontfamily, fontweight, fontstyle, measure, avoid_texts, preset, text_kw
    )
    anchors = [tuple(canvas_xy[i]) for i in idx]
    kept = [label_list[i] for i in idx]
    return _solve(ax, snap, anchors, kept, per_item, place_opts, fontstyle, text_kw, leader_kw, draw)


def label_lines(
    ax: Axes,
    lines: Optional[Iterable[Any]] = None,
    labels: Optional[Iterable[Any]] = None,
    *,
    region: str = "axes",
    background: Any = "raster",
    fontsize: Union[float, str, None] = None,
    fontfamily: Optional[str] = None,
    fontweight: Union[int, str, None] = None,
    fontstyle: Optional[str] = None,
    linewidth: Any = None,
    measure: Union[bool, Callable[[str, la.FontSpec], Any]] = True,
    avoid_texts: bool = True,
    draw: bool = True,
    text_kw: Optional[Mapping[str, Any]] = None,
    leader_kw: Optional[Mapping[str, Any]] = None,
    preset: Optional[str] = "scatter",
    **opts: Any,
) -> MatplotlibLabels:
    """Place and draw labels along the lines of ``ax``, instead of a legend.

    Every label goes along its line (a line anchor, spec §6.5a): above or below it,
    turned to the direction of the stretch under it, where the line is straight enough
    and nothing else is in the way; the labels avoid each other, the other lines and
    everything else drawn, as the labels of :func:`label_points` do.

    * ``lines``: the lines to label: ``Line2D`` artists, ``errorbar`` containers
      (default: those a legend of ``ax`` would list), or ``(N, 2)`` arrays of data
      coordinates.
    * ``labels``: one label per line (default: the artists' labels).
    * ``linewidth``: the stroke width in points, a scalar or one per line (default: the
      artists' own, else ``rcParams["lines.linewidth"]``). Labels beside a line keep
      clear of its stroke.
    * the other arguments are those of :func:`label_points`. A text is drawn in the
      colour of its line unless ``text_kw`` sets a ``color``. With
      ``internal="prefer"`` the labels lie on their lines (give them
      a background with ``text_kw={"bbox": ...}``); ``rotation=0`` keeps them
      upright.

    Call it when the figure is final, as :func:`label_points`. Lines with fewer than two
    finite points in the units of the axes are skipped; of a line with gaps (NaN), the
    longest run is labeled.
    """
    _check_options("label_lines", ("canvas", "anchors", "labels", "marks"), opts)
    fig = _root_figure(ax)
    font: Dict[str, Any] = dict(fontsize=fontsize, fontfamily=fontfamily, fontweight=fontweight, fontstyle=fontstyle)
    text_kw = _split_text_kw(text_kw, font)
    fontsize, fontfamily = font["fontsize"], font["fontfamily"]
    fontweight, fontstyle = font["fontweight"], font["fontstyle"]
    if lines is None:
        listed = ax.get_legend_handles_labels()[0]
        lines = [h for h in listed if isinstance(_data_line(h), Line2D) and _data_line(h).get_visible()]
        if not lines:
            warn("label_lines: no line of the axes has a label (plot with label=, or give lines= and labels=)")
    handles = list(lines)
    line_list = [_data_line(h) for h in handles]
    n = len(line_list)
    if labels is None:
        if not all(isinstance(h, (Line2D, Container)) for h in handles):
            raise ValueError("labels is required for lines given as arrays")
        label_list: List[Any] = [h.get_label() for h in handles]
    else:
        label_list = list(labels)
    if len(label_list) != n:
        raise ValueError(f"lines and labels must have the same length ({n}, {len(label_list)})")
    _fix_limits(ax, "label_lines")

    kind, explicit_bg = _background_kind(background)
    snap = _snapshot(ax, kind, region)
    frame = snap.frame
    dpi = float(fig.dpi)

    widths = None if linewidth is None else np.broadcast_to(np.asarray(linewidth, dtype=float), (n,))
    anchors: List[Any] = []
    colors: Dict[str, Any] = {}
    idx: List[int] = []
    ids = item_ids(opts, n)
    for i, ln in enumerate(line_list):
        if isinstance(ln, Line2D):
            disp = ln.get_transform().transform(ln.get_path().vertices)  # of a step curve: its steps
            lw = float(ln.get_linewidth())
            colors[ids[i]] = ln.get_color()
        else:
            xy = np.asarray(ln, dtype=float).reshape(-1, 2)
            disp = ax.transData.transform(xy)
            lw = float(rcParams["lines.linewidth"])
        if widths is not None:
            lw = float(widths[i])
        pts = _longest_run(frame.to_canvas(disp))
        if len(pts) < 2 or bool((pts == pts[0]).all()):
            continue
        idx.append(i)
        anchors.append(la.Line([(float(a), float(b)) for a, b in pts], width=lw * dpi / 72.0))
    per_item = take_per_item(opts, idx, n, ("attrs", "required", "groups", "keep_with", "regions", "item_placement"))
    per_item["ids"] = [ids[i] for i in idx]
    if kind != "svg":  # which has the lines
        opts["vector"] = [*(opts.get("vector") or []), *_line_layers(ax, frame, dpi)]
    opts["avoid"] = layered_avoid(LINE_LABELS, opts.get("avoid"))
    place_opts = _place_options(
        fig, snap, opts, explicit_bg, fontsize, fontfamily, fontweight, fontstyle, measure, avoid_texts, preset, text_kw
    )
    kept = [label_list[i] for i in idx]
    return _solve(ax, snap, anchors, kept, per_item, place_opts, fontstyle, text_kw, leader_kw, draw, colors)


def _data_line(handle: Any) -> Any:
    """The line of a legend handle: of an ``errorbar``, a container, the one through its data."""
    return handle[0] if isinstance(handle, Container) and len(handle) else handle


def _longest_run(pts: Any) -> Any:
    """The longest run of consecutive finite points (the first on ties)."""
    ok = np.isfinite(pts).all(axis=1)
    best = (0, 0)
    start = None
    for k, good in enumerate([*ok, False]):
        if good and start is None:
            start = k
        elif not good and start is not None:
            if k - start > best[1] - best[0]:
                best = (start, k)
            start = None
    return pts[best[0] : best[1]]


def _line_layers(ax: Axes, frame: Frame, dpi: float) -> List[Dict[str, Any]]:
    """The lines drawn in ``ax`` as obstacles of class ``lines``: in a raster they are ink
    like the bands around them."""
    layers: List[Dict[str, Any]] = []
    fig_width = _root_figure(ax).bbox.width
    for ln in ax.get_lines():
        if ln.get_visible() and ln.get_linestyle() != "None":
            to_display = ln.get_transform()
            path = to_display.transform_path_non_affine(ln.get_path())
            # cut at gaps and at the edges of the figure, without points that change nothing
            runs: Any = path.to_polygons(to_display.get_affine(), fig_width, frame.fig_height, closed_only=False)
            polylines = [frame.to_canvas(run).tolist() for run in runs if len(run) > 1]
            layers.append({"class": "lines", "polylines": polylines, "width": float(ln.get_linewidth()) * dpi / 72.0})
    return layers


def _axis_units(axis: Any, v: Any) -> Any:
    """Values in the units of an axis (dates, categories, ... through its unit converter);
    one-shot iterators become a list first, as the converters look at the values twice."""
    return axis.convert_units(list(v) if isinstance(v, Iterator) else v)


def _solve(
    ax: Axes,
    snap: FigureBackground,
    anchors: List[Any],
    labels: List[Any],
    per_item: Mapping[str, Any],
    place_opts: Mapping[str, Any],
    fontstyle: Optional[str],
    text_kw: Mapping[str, Any],
    leader_kw: Optional[Mapping[str, Any]],
    draw: bool,
    colors: Optional[Mapping[str, Any]] = None,
) -> MatplotlibLabels:
    """Place the labels, pass the engine's warnings on and draw the result."""
    fig = _root_figure(ax)
    labels, formulas = _measure_formulas(labels, place_opts, fig, snap.renderer, fontstyle, text_kw)
    res = la.place(anchors, labels, **per_item, **place_opts)
    for w in res.warnings:
        warn(w["message"])
    out = MatplotlibLabels(res, [], [], {})
    if draw:
        whole = {per_item["ids"][i] for i in formulas}
        _draw(ax, out, snap, float(fig.dpi), fontstyle, text_kw, leader_kw, colors or {}, whole)
    _refresh(fig)
    return out


def _linespacing(n: int, between: float, fig: Figure, renderer: Any, font: Mapping[str, Any]) -> float:
    """The ``linespacing`` with which ``n`` lines are as tall as one, and ``between`` px: what
    it multiplies differs between versions of matplotlib."""

    def height(n: int, spacing: float) -> float:
        text = Text(0, 0, "\n".join(["lp"] * n), figure=fig, linespacing=spacing, **font)
        return float(text.get_window_extent(renderer).height)

    one, two = height(n, 1.0), height(n, 2.0)
    default = float(Text(0, 0, "lp", figure=fig, **font).get_window_extent(renderer).height)
    return 1.0 + (default + between - one) / (two - one)


def _draw(
    ax: Axes,
    out: MatplotlibLabels,
    snap: FigureBackground,
    dpi: float,
    fontstyle: Optional[str],
    text_kw: Mapping[str, Any],
    leader_kw: Optional[Mapping[str, Any]],
    colors: Mapping[str, Any],
    whole: Set[str],
) -> None:
    """Draw the placed labels and leaders and add them to ``out``. ``colors``: a text colour
    per item id, for labels whose ``text_kw`` sets none; ``whole``: the ids of the labels
    that are one text artist whatever their lines."""
    fig = _root_figure(ax)
    inv = ax.transData.inverted()
    texts, leaders = out.texts, out.leaders
    # a layout engine would make the axes smaller for the labels, at every draw
    engine = fig.get_constrained_layout() or fig.get_tight_layout()
    both: Dict[str, Any] = {"clip_on": False, "in_layout": not engine}
    tkw = {**both, "zorder": 3, **text_kw}
    lkw = {**both, "color": "0.35", "linewidth": 0.6, "zorder": 2.5, **(leader_kw or {})}
    framed = Text(0, 0, "", **text_kw).get_bbox_patch() is not None

    def to_data(pts: Any) -> Any:
        return inv.transform(snap.frame.to_display(pts))

    def add_text(
        box: la.BBox, info: Mapping[str, Any], style: Any, label: la.BBox, rotation: float, color: Any, one: bool
    ) -> None:
        lines = list(info.get("lines", []))
        offsets = [float(off) for off in info.get("baseline_offsets", [])]
        align: Any = {"center": "center", "end": "right"}.get(info.get("align", ""), "left")
        font = _font_kw(info["font_size"], info.get("font_family"), info.get("font_weight"), style, dpi)
        kw = {**tkw, **font}
        if one or (framed and len(lines) > 1):  # one frame around all lines
            spots = [(box.x + box.w / 2.0, box.y + box.h / 2.0, "\n".join(lines))]
            ha, va = "center", "center"
            if not one:
                kw["linespacing"] = _linespacing(len(lines), offsets[-1] - offsets[0], fig, snap.renderer, font)
        else:
            x_off = float(info.get("x_offset", 0.0))
            x = {"left": box.x + x_off, "center": box.x + box.w / 2.0, "right": box.x + box.w - x_off}[align]
            spots = [(x, box.y + off, line) for line, off in zip(lines, offsets)]
            ha, va = align, "baseline"
        if color is not None:
            kw.setdefault("color", color)
        for x, y, text in spots:
            if rotation:
                # a turned label (along an area or a line): every text's anchor turns about
                # the center of the label's box, clockwise on screen, and the text with it
                ox, oy = label.x + label.w / 2.0, label.y + label.h / 2.0
                c, s = math.cos(math.radians(rotation)), math.sin(math.radians(rotation))
                x, y = ox + (x - ox) * c - (y - oy) * s, oy + (x - ox) * s + (y - oy) * c
                kw.update(rotation=-rotation, rotation_mode="anchor")
            (dx, dy), = to_data([[x, y]])
            t = ax.text(dx, dy, text, ha=ha, va=va, **kw)
            t.set_multialignment(align)
            texts.append(t)

    def add_line(pts: Sequence[Tuple[float, float]]) -> None:
        if len(pts) < 2:
            return
        d = to_data(pts)
        ln = Line2D(d[:, 0], d[:, 1], **lkw)
        ax.add_artist(ln)
        leaders.append(ln)

    problem = out.result.problem or {}
    given = {it["id"]: it["label"] for it in problem.get("items", ())}
    for p in out.result.placed:
        if p.box is None:
            continue
        label = given[p.id]
        first_text, first_leader = len(texts), len(leaders)
        rotation = float(getattr(p, "rotation", 0.0) or 0.0)
        color = colors.get(p.id)
        if p.text:
            add_text(p.box, p.text, _style(label, fontstyle), p.box, rotation, color, p.id in whole)
        for part, given_part in zip(p.parts, label.get("parts", ())):
            b, info = part.get("box"), part.get("text")
            if b and info:
                style = _style(given_part, fontstyle)
                add_text(la.BBox(b["x"], b["y"], b["w"], b["h"]), info, style, p.box, rotation, color, False)
        for ld in p.all_leaders:
            add_line(ld.points)
            if ld.underline:
                add_line(ld.underline)
        out.by_id[p.id] = [*texts[first_text:], *leaders[first_leader:]]
