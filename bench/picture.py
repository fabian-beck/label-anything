"""The pictures of the documentation's Gallery: a problem and its result drawn as a host would draw them.

The benchmark's renderer (``bench/render.py``) draws every solver the same plain way, so that results can be
compared and checked: outlines of the areas, lines over the streets, a × for what was omitted. A picture shows
what the labeling is for, so ``picture_svg`` draws only what a reader of the finished graphic sees, in the style
of the home page's figures:

* the background as it is (the problem's SVG or raster sources, else ``background_svg``); areas and lines with a
  label are part of it and get no outline of their own,
* the marks of points in their data color (``attrs.color``) with a white rim, with ``attrs.icon`` as a badge with
  that glyph (``GLYPHS``),
* leaders as thin grey lines,
* labels in dark text (``attrs.ink``: another color) over a white halo (``attrs.halo``: another color); inside a
  colored mark in white where that reads well.

``look`` adapts it: ``"photo"`` draws leaders with a white casing and the points as small white dots, which show on
any image; ``"ranking"`` fades the marks of the items without a label, so that a picture shows which ones they are;
``"night"`` is for a dark canvas (``canvas.background``): light text over a halo of that color, marks without a rim.
"""
from __future__ import annotations

from pathlib import Path
from xml.sax.saxutils import escape

from . import render
from .common.model import load_problem
from .render import _fmt, _glyph_text, _pts, _shape_svg, _turn

TEXT = "#1f2328"
LEADER = "#5f6670"
MARK = "#4e79a7"
FADED = "#a9b0b8"
OBSTACLE = "#c3c9d0"
LOOKS = ("", "photo", "ranking", "night")
NIGHT_TEXT, NIGHT_LEADER = "#f1f3f7", "#a9b4cc"

GLYPHS = {
    # drawn in a box of 10 × 10 around the origin, white on the badge; "fill" or "line" (stroke width 1.1)
    "star": ("fill", "M0 -4 L1.1 -1.4 L3.9 -1.2 L1.8 0.6 L2.5 3.4 L0 1.9 L-2.5 3.4 L-1.8 0.6 L-3.9 -1.2 L-1.1 -1.4 Z"),
    "museum": ("fill", "M0 -3.9 L3.7 -1.7 L3.7 -1 L-3.7 -1 L-3.7 -1.7 Z M-3 -0.4 H-1.9 V2 H-3 Z M-0.55 -0.4 H0.55 V2 "
                       "H-0.55 Z M1.9 -0.4 H3 V2 H1.9 Z M-3.7 2.5 H3.7 V3.5 H-3.7 Z"),
    "church": ("fill", "M-0.65 -4 H0.65 V-2.1 H2.6 V-0.8 H0.65 V3.8 H-0.65 V-0.8 H-2.6 V-2.1 H-0.65 Z"),
    "stage": ("fill", "M-1.4 -3.6 L3.1 -4.2 V1.9 A1.5 1.2 0 1 1 2.1 0.8 V-2.3 L-0.4 -1.9 V2.7 A1.5 1.2 0 1 1 "
                      "-1.4 1.6 Z"),
    "tree": ("fill", "M0 -4.1 A2.9 2.9 0 0 1 0.6 1.6 V3.9 H-0.6 V1.6 A2.9 2.9 0 0 1 0 -4.1 Z"),
    "bed": ("fill", "M-4 -2.6 H-3 V0.3 H4 V2.9 H3 V1.6 H-3 V2.9 H-4 Z M-2.4 -1.9 H-0.6 V-0.3 H-2.4 Z M0 -1.9 H2.6 "
                    "A1.4 1.4 0 0 1 4 -0.5 V-0.3 H0 Z"),
}


def badge(x: float, y: float, r: float, color: str, glyph: str) -> str:
    """A round map symbol: ``glyph`` in white on a disc of ``color`` with a white rim."""
    k = r / 7
    return (f'<circle cx="{_fmt(x)}" cy="{_fmt(y)}" r="{_fmt(r)}" fill="{color}" stroke="#ffffff" stroke-width="1.2"/>'
            f'<path transform="translate({_fmt(x)} {_fmt(y)}) scale({k:.3g})" d="{GLYPHS[glyph][1]}" fill="#ffffff" '
            f'fill-rule="evenodd"/>')


def _luminance(c: str) -> float:
    def lin(v: float) -> float:
        return v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4

    r, g, b = (lin(int(c[k:k + 2], 16) / 255) for k in (1, 3, 5))
    return 0.2126 * r + 0.7152 * g + 0.0722 * b


def reads_white(color: str) -> bool:
    """Whether white text of a label's size reads on ``color`` (contrast of 4 : 1 or more)."""
    return 1.05 / (_luminance(color) + 0.05) >= 4


def _mark(it, placed: bool, look: str) -> str:
    x, y = it.ref
    if look == "photo":
        return f'<circle cx="{_fmt(x)}" cy="{_fmt(y)}" r="3" fill="#ffffff" stroke="{TEXT}" stroke-width="1.2"/>'
    color = render.mark_color(it) or MARK
    if look == "ranking" and not placed:
        color = FADED
    glyph = (it.attrs or {}).get("icon")
    if glyph in GLYPHS:
        b = it.shape.bbox()
        return badge(x, y, (b.x1 - b.x0) / 2, color, glyph)
    return _shape_svg(it.shape, color, "none" if look == "night" else "#ffffff", 1.0 if look == "night" else 0.85)


def picture_svg(problem: dict, result: dict, background_svg: str | Path | None = None,
                background_png: str | Path | None = None, title: str | None = None, look: str = "") -> str:
    """One self-contained SVG: the finished graphic of ``problem`` with the labels of ``result`` (see above)."""
    if look not in LOOKS:
        raise ValueError(f"look {look!r}: one of {LOOKS}")
    prob = load_problem(problem)
    W, H = prob.width or 800, prob.height or 600
    night = look == "night"
    text, halo = (NIGHT_TEXT, problem["canvas"]["background"]) if night else (TEXT, "#ffffff")
    by_id = {p["id"]: p for p in result.get("placements", [])}
    placed = {i: p for i, p in by_id.items() if p.get("placed")}
    bg, svg_texts = render._backdrop(problem, W, H, background_svg, background_png)
    o = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{_fmt(W)}" height="{_fmt(H)}" '
         f'viewBox="0 0 {_fmt(W)} {_fmt(H)}">']
    if title:
        o.append(f"<title>{escape(title)}</title>")
    o.append(f"<style>{render._faces(result, svg_texts)}"
             f"text{{font-family:'{render.FONT_FAMILY}',sans-serif;white-space:pre}}</style>")
    o.append(f'<rect width="{_fmt(W)}" height="{_fmt(H)}" fill="#ffffff"/>')
    o += bg
    points = [it for it in prob.items if it.anchor_type not in ("area", "line")]
    if not bg:  # nothing else shows the lines, areas and obstacles
        o.append(f'<g class="obstacles" fill="{OBSTACLE}" fill-opacity="0.6" stroke="none">')
        for _cls, prims in sorted(prob.vectors.items()):
            for pr in prims:
                o.append(f'<polyline points="{_pts(pr.points)}" fill="none" stroke="{OBSTACLE}" '
                         f'stroke-width="{_fmt(max(pr.width, 0.5))}"/>' if pr.kind == "polyline"
                         else _shape_svg(pr.shape, OBSTACLE, "none", 0.6))
        for it in prob.items:
            if it.anchor_type == "line":
                o.append(f'<polyline points="{_pts(it.line)}" fill="none" stroke="{render.mark_color(it) or MARK}" '
                         f'stroke-width="{_fmt(max(it.line_width, 0.75))}" stroke-linejoin="round"/>')
            elif it.anchor_type == "area":
                o.append(_shape_svg(it.area, render.mark_color(it) or MARK, "none", 0.25))
        o.append("</g>")
    marks = ['<g class="marks">'] + [_mark(it, it.id in placed, look) for it in
                                     sorted(points, key=lambda it: look == "ranking" and it.id in placed)]
    # the dots of areas too small to see and of lines without a label along them
    marks += [_shape_svg(it.dot, render.mark_color(it) or MARK, "none", 1.0) for it in prob.items
              if placed.get(it.id, {}).get("dot")] + ["</g>"]
    leaders = [L for it in prob.items if it.id in placed
               for L in ([placed[it.id]["leader"]] if placed[it.id].get("leader") else [])
               + list(placed[it.id].get("leaders") or [])]
    lines = [f'<polyline points="{_pts(L["points"])}"/>' for L in leaders]
    if look != "photo":
        o += marks
    if look == "photo":
        o += ['<g class="leaders-under" fill="none" stroke="#ffffff" stroke-width="3" stroke-opacity="0.8">', *lines,
              "</g>"]
    o += [f'<g class="leaders" fill="none" stroke="{TEXT if look == "photo" else NIGHT_LEADER if night else LEADER}" '
          f'stroke-width="{1 if look == "photo" else 0.8}" stroke-linejoin="round">', *lines, "</g>"]
    if look == "photo":
        o += marks  # the dots at the ends of the leaders
    o.append('<g class="labels">')
    for it in prob.items:
        p = placed.get(it.id)
        if p is None or "box" not in p:
            continue
        color = render.mark_color(it) or MARK
        inside = p.get("model") == "internal" and it in points
        ink = "#ffffff" if inside and reads_white(color) else (it.attrs or {}).get("ink") or text
        glow = (it.attrs or {}).get("halo") or halo
        turn = _turn(p)
        o.append(f"<g{turn}>" if turn else "<g>")
        if p.get("text"):
            o += _glyph_text(p["box"]["x"], p["box"]["y"], p["text"], ink, halo=not inside and glow)
        for k, part in enumerate(p.get("parts") or []):
            b = part["box"]
            if part.get("text"):
                o += _glyph_text(b["x"], b["y"], part["text"], ink, halo=glow)
            elif part.get("type") in ("icon", "box"):
                o.append(_shape_svg(render.icon_shape(it, k, b), color, "#ffffff", 1.0))
        o.append("</g>")
    o.append("</g></svg>")
    return "\n".join(o) + "\n"
