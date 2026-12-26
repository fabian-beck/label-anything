"""What the pictures of the Gallery share: sizes, colours, the frame of a chart, a legend.

The page shows two pictures side by side or a wide one over the full width, about 590 and 1190 px wide. The
canvases are close to that (``HALF``, ``WIDE``), so that a label is readable on the page, not only enlarged.

On a phone the page is about 360 px wide. Every picture is made a second time for it (``phone``): on a narrow
canvas, upright where it is wide on the page, with type of the same size and fewer things named. ``pick`` chooses
between what the two take.
"""
from __future__ import annotations

import sys
from contextlib import contextmanager
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[3]))

from bench.common.scenario import Axes, base_problem  # noqa: E402
from bench.common.scene import Scene  # noqa: E402

HALF = (720.0, 500.0)
WIDE = (1200.0, 640.0)
THIRD = (480.0, 360.0)  # a frame of a sequence, three side by side
PHONE = False  # whether the pictures for a phone are being made


@contextmanager
def phone():
    """While it runs, ``HALF`` and ``WIDE`` are the canvases for a phone, and ``pick`` its choice."""
    global HALF, WIDE, PHONE
    page = HALF, WIDE
    HALF, WIDE, PHONE = (400.0, 380.0), (400.0, 460.0), True
    try:
        yield
    finally:
        (HALF, WIDE), PHONE = page, False


def pick(page, phone):
    """What a picture takes on the page, or on a phone."""
    return phone if PHONE else page


TEXT, MUTED, AXIS, GRID = "#1f2328", "#5f6670", "#9aa1a9", "#e9ebee"
CONTEXT = "#b4bac1"  # what gives context: unlabeled points, lines that are not the subject
POINT = "#8b939c"  # the mark of a label that is not an accent
BLUE, RED, GREEN, YELLOW, VIOLET = "#2a78d6", "#e34948", "#008300", "#eda100", "#4a3aa7"
"""The data colours, in this order: at most five, told apart by any colour vision with the labels' help."""

FONT = 12.0


def scene(size: tuple[float, float]) -> Scene:
    return Scene(*size, background="#ffffff")


def frame(sc: Scene, ax: Axes, xlabel: str, ylabel: str, xticks, yticks, fmt=lambda v: f"{v:g}", xfmt=None,
          vertical: bool = True) -> None:
    """Grid, axis and texts of a chart. The name of the y axis stands above it, upright. ``vertical``: with lines
    at the x ticks."""
    for v in yticks:
        y = ax.px(ax.xdom[0], v)[1]
        sc.polyline([(ax.x0, y), (ax.x1, y)], "gridline", "grid", stroke=GRID, width=1.0)
        sc.text(ax.x0 - 8, y + 4, fmt(v), "tick", "text", size=11, anchor="end", fill=MUTED)
    for v in xticks:
        x = ax.px(v, ax.ydom[0])[0]
        if vertical:
            sc.polyline([(x, ax.y0), (x, ax.y1)], "gridline", "grid", stroke=GRID, width=1.0)
        sc.text(x, ax.y1 + 17, (xfmt or fmt)(v), "tick", "text", size=11, anchor="middle", fill=MUTED)
    sc.polyline([(ax.x0, ax.y1), (ax.x1, ax.y1)], "axis", "axes", stroke=AXIS, width=1.0)
    if xlabel:
        sc.text((ax.x0 + ax.x1) / 2, ax.y1 + 38, xlabel, "axistitle", "text", size=12, anchor="middle", fill=TEXT)
    if ylabel:
        sc.text(12, ax.y0 - 14, ylabel, "axistitle", "text", size=12, fill=TEXT)


def legend(sc: Scene, x: float, y: float, entries: list[tuple[str, str]], note: str = "", step: float = 17.0) -> None:
    """Coloured dots with their names, one below the other from (x, y); ``note``: a line of small type below."""
    for k, (name, color) in enumerate(entries):
        sc.circle(x + 5, y + step * k, 5, "swatch", "legend", fill=color)
        sc.text(x + 16, y + step * k + 4, name, "legendtext", "legend", size=11, fill=TEXT)
    if note:
        sc.text(x, y + step * len(entries) + 4, note, "legendnote", "legend", size=10, fill=MUTED)


def problem(size: tuple[float, float], preset: str, items: list[dict], font: float = FONT, padding: float = 6.0,
            **options) -> dict:
    p = base_problem(*size, preset, font_size=font, padding=padding)
    p["items"] = items
    p.update(options)
    return p


def point(iid: str, x: float, y: float, r: float, text: str, wrap: float | None = None, **attrs) -> dict:
    """An item at a round mark; ``wrap``: its label may break into two lines of at most this width (em)."""
    label = {"type": "text", "text": text}
    if wrap:
        label["wrap"] = {"max_width": f"{wrap:g}em", "max_lines": 2}
    return {"id": iid, "anchor": {"type": "point", "x": round(x, 2), "y": round(y, 2),
                                  "mark": {"shape": "circle", "r": round(r, 2)}},
            "label": label, "attrs": attrs}
