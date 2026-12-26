"""What the pages of the documentation that show pictures of the benchmark share: the Comparison page
(``bench/compare/page.py``) and the Gallery (``bench/gallery.py``).

Each writes a ``page.json``: HTML fragments for the slots its page names (``<!-- la:bench SLOT -->``,
``<!-- la:gallery SLOT -->``), the style sheet and script they need, and the list of the files they show. The
documentation's hook (``docs/_hooks/la_docs.py``) fills the slots and publishes those files when the site is built
with a run directory (``bench-report/``, or ``LA_BENCH_REPORT``); without one the page says so. A fragment names a
file as ``la-bench:<path relative to page.json>``, which the hook turns into its address.

Nothing is loaded from other servers; without JavaScript the pages show everything but the image viewer, and the
animations play without a way to pause them.
"""
from __future__ import annotations

import html
import math
import re
import time
from pathlib import Path

from pygments import highlight
from pygments.formatters import HtmlFormatter
from pygments.lexers import get_lexer_by_name

from . import render
from .common.jsonio import write_json
from .common.model import load_problem
from .excerpt import LANGUAGES

ASSETS = Path(__file__).resolve().parent / "page_assets"
FORMAT = 1
"""The version of ``page.json``; the documentation's hook shows a run only in the version it knows."""
FILE = "la-bench:"
"""How a fragment names a file (``la-bench:img/x.svg``)."""


def esc(s) -> str:
    return html.escape(str(s))


def write_page(out: Path, slots: dict[str, str], generated_at: str | None = None) -> Path:
    """``out/page.json``: the fragments ``slots``, their style sheet and script, and the files they show (those that
    exist), relative to ``out``."""
    files = sorted({m for part in slots.values() for m in re.findall(re.escape(FILE) + r"([^\"'#?\s]+)", part)})
    p = out / "page.json"
    write_json(p, {"format": FORMAT, "generated_at": generated_at or time.strftime("%Y-%m-%d %H:%M:%S"),
                   "slots": slots, "files": [f for f in files if (out / f).is_file()],
                   "css": (ASSETS / "page.css").read_text(encoding="utf-8"),
                   "js": (ASSETS / "page.js").read_text(encoding="utf-8")}, nd=6, indent=None)
    return p


def count(n: int, noun: str) -> str:
    """``n`` and the noun, plural unless ``n`` is 1: "1 problem", "12 problems"."""
    return f"{n:,} {noun}{'' if n == 1 else 's'}"


ZOOM = 6.0  # the viewer zooms into a drawing up to this many times its canvas size (it is a vector image)


def save_svg(svg: str, problem: dict, out: Path, rel: str) -> dict:
    """Write the drawing ``svg`` of ``problem`` to ``out / rel``. What ``shot`` shows of it: the page shows it at the
    canvas size, the viewer zooms into the same file (``full_size``: the largest size it zooms to)."""
    path = out / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(svg, encoding="utf-8")
    c = problem.get("canvas") or {}
    w, h = round(float(c.get("width", 800))), round(float(c.get("height", 600)))
    return {"img": rel, "size": [w, h], "full": rel, "full_size": [round(w * ZOOM), round(h * ZOOM)]}


def chips(items) -> str:
    """``[text, kind]`` pairs as chips; kind "", "ok", "warn" or "bad"."""
    return '<ul class="chips">' + "".join(f'<li class="{esc(k)}">{esc(t)}</li>' if k else f"<li>{esc(t)}</li>"
                                          for t, k in items) + "</ul>"


def _icon(d: str) -> str:
    return (f'<svg viewBox="0 0 20 20" aria-hidden="true"><path d="{d}" fill="none" stroke="currentColor" '
            'stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>')


PHONE = "(max-width: 37.5em)"
"""Where the page shows the pictures made for a phone (``bench/page_assets/page.js`` has the same)."""


def phone_source(m: dict | None, more: str = "") -> str:
    """The picture ``m`` for a phone, as a source of a ``<picture>``."""
    if not m:
        return ""
    return (f'<source media="{PHONE}{more}" srcset="{esc(FILE + m["img"])}" width="{m["size"][0]}" '
            f'height="{m["size"][1]}">')


def _phone_data(m: dict, still: dict | None = None) -> str:
    """What the page's script needs to know of the picture for a phone: its file, its size and its still image."""
    return (f' data-phone="{esc(FILE + m["img"])}" data-phone-size="{m["size"][0]} {m["size"][1]}"'
            + (f' data-phone-still="{esc(FILE + still["img"])}"' if still else ""))


def shot(m: dict, alt: str, caption: str, prefix: str = "", lazy: bool = True, crop: list | None = None,
         canvas: list | None = None, cls: str = "shot", phone: dict | None = None) -> str:
    """The image, linked to the image the viewer zooms into. ``m``: ``img``, ``size`` (shown at), ``full`` and
    ``full_size`` (the largest size the viewer zooms to; an SVG is drawn again at every zoom), paths relative to
    ``prefix`` in the run directory. With ``crop`` ([x, y, w, h] of the ``canvas`` [width, height]) only that detail
    is shown, at the image's width, and the viewer opens on it. ``phone``: the picture a phone shows in its place, on the
    page and in the viewer."""
    prefix = FILE + prefix
    full, fs, size = m.get("full", m["img"]), m.get("full_size") or m.get("size"), m.get("size")
    vec = ' data-vector="1"' if str(full).endswith(".svg") else ""
    dims = f' width="{size[0]}" height="{size[1]}"' if size else ""
    data = f' data-w="{fs[0]}" data-h="{fs[1]}" data-bw="{size[0]}"' if fs and size else ""
    load = ' loading="lazy" decoding="async"' if lazy else ""
    style, istyle, badge = "", "", ""
    if crop and canvas and canvas[0] and canvas[1]:
        (x, y, w, h), (cw, ch) = crop, canvas
        cls += " crop"
        data += f' data-crop="{x / cw:.4f},{y / ch:.4f},{w / cw:.4f},{h / ch:.4f}"'
        style = f' style="aspect-ratio:{w:g}/{h:g}"'
        istyle = f' style="width:{cw / w * 100:.2f}%;left:{-x / w * 100:.2f}%;top:{-y / h * 100:.2f}%"'
        badge = "<span class='badge'>densest region · select for the full image</span>"
    if phone:
        data += _phone_data(phone)
    before, after = (f"<picture>{phone_source(phone)}", "</picture>") if phone else ("", "")
    return (f'<a class="{cls}" href="{esc(prefix + full)}" target="_blank" rel="noopener"{data}{vec}{style} '
            f'data-caption="{esc(caption)}">{before}<img src="{esc(prefix + m["img"])}" alt="{esc(alt)}"{dims}{load}'
            f'{istyle}>{after}{badge}</a>')


def animation(m: dict, still: dict, still_at: float, alt: str, caption: str, phone: dict | None = None,
              phone_still: dict | None = None) -> str:
    """The animated SVG ``m`` as a ``shot`` of the viewer; ``still``, the same drawing at ``still_at`` ms without
    motion, for those who prefer that; ``phone`` and ``phone_still``: the two for a phone. The page's script puts the
    SVG into the page, with a button that pauses it."""
    a = shot(m, alt, caption, cls="shot hero")
    calm = "(prefers-reduced-motion: reduce)"
    a = a.replace("<img ", f'<picture>{phone_source(phone_still, " and " + calm)}{phone_source(phone)}'
                           f'<source media="{calm}" srcset="{esc(FILE + still["img"])}"><img ', 1).replace("</a>", "</picture></a>")
    if phone:
        a = a.replace(" data-caption=", _phone_data(phone, phone_still) + " data-caption=", 1)
    return (f'<div class="motion" data-still="{esc(FILE + still["img"])}" data-still-at="{still_at / 1000:g}">{a}'
            f'<button type="button" class="play" hidden>{_icon("M7 4V16M13 4V16")}{_icon("M7 4L16 10L7 16Z")}'
            "</button></div>")


def code(name: str, texts: dict[str, str]) -> str:
    """Code under a picture, folded: ``texts`` by language (``excerpt.LANGUAGES``), a tab each. The page's script shows
    the same language in every card; the theme colors the code and adds its copy button."""
    def pane(lang: str, text: str) -> str:
        body = highlight(text, get_lexer_by_name(lang), HtmlFormatter(nowrap=True))
        return (f'<div class="highlight" id="code-{esc(name)}-{lang}"><pre tabindex="0"><code>{body}</code></pre></div>')

    tabs = "".join(f'<button type="button" class="tab" role="tab" aria-controls="code-{esc(name)}-{lang}" '
                   f'data-choice="{lang}">{LANGUAGES[lang]}</button>' for lang in texts)
    bar = f'<div class="tabs" role="tablist" aria-label="Language" data-remember="la-code">{tabs}</div>'
    return (f'<details class="code"><summary><b>Code</b><span>{" and ".join(LANGUAGES[x] for x in texts)}</span></summary>'
            f'<div class="in">{bar if len(texts) > 1 else ""}{"".join(pane(*t) for t in texts.items())}</div></details>')


def marks_key(violations=None) -> str:
    """How to read the images: labels, marks, leaders, omitted items and the violations drawn over them
    (``violations``: ``(key, text)`` of those a page draws, by default all of ``render.VIOLATIONS``)."""
    if violations is None:
        violations = [(k, text) for k, _c, text in render.VIOLATIONS]
    mark, lead, omit = render.MARK_STROKE, render.LEADER, render.UNPLACED
    base = [
        f'<svg width="44" height="18" viewBox="0 0 44 18" aria-hidden="true"><rect width="44" height="18" '
        f'fill="{render.OBST}"/><circle cx="33" cy="6" r="3" fill="{render.MARK_FILL}" stroke="{mark}" '
        f'stroke-width="0.8"/>{render.icon_text(9, 14, "Label")}</svg>label',
        f'<svg width="56" height="18" viewBox="0 0 56 18" aria-hidden="true"><circle cx="6" cy="12" r="4" '
        f'fill="{render.MARK_FILL}" stroke="{mark}"/><circle cx="17" cy="12" r="4" fill="#e15759" '
        f'fill-opacity="0.75" stroke="{render._darker("#e15759")}"/><polyline points="21,10 40,4 54,4" '
        f'fill="none" stroke="{lead}" stroke-width="1.5"/></svg>mark (in the color of its data, if any) and leader',
        f'<svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true"><path d="M4 4 L14 14 M14 4 L4 14" '
        f'stroke="{omit}" stroke-width="2.2"/></svg>omitted label',
    ]
    return ("<div class='key marks'>" + "".join(f"<span>{b}</span>" for b in base)
            + "".join(f"<span>{render.violation_icon(k)}{esc(text)}</span>" for k, text in violations)
            + "</div>")


CROP = (600.0, 400.0)
"""Canvas px of the detail a card shows of a large problem, at about its own size."""


def crop_window(problem: dict, size: tuple[float, float] = CROP) -> list[float] | None:
    """The window of ``size`` holding the most items' reference points (the densest part, where labelers differ
    most), as [x, y, w, h] in canvas px; None when the whole canvas stays legible at the window's size (an area
    less than 3.2 times the window's)."""
    c = problem.get("canvas") or {}
    W, H = float(c.get("width", 0) or 0), float(c.get("height", 0) or 0)
    w, h = size
    if not W or not H or W * H <= 3.2 * w * h:
        return None
    w, h = min(w, W), min(h, H)
    pts = [it.ref for it in load_problem(problem).items]
    if not pts:
        return None
    mx, my = sum(x for x, _ in pts) / len(pts), sum(y for _, y in pts) / len(pts)

    def starts(total: float, span: float) -> list[float]:
        n = max(1, math.ceil((total - span) / (span / 12)))
        return [(total - span) * k / n for k in range(n + 1)]
    best = None
    for x0 in starts(W, w):
        for y0 in starts(H, h):
            n = sum(1 for x, y in pts if x0 <= x < x0 + w and y0 <= y < y0 + h)
            d = (x0 + w / 2 - mx) ** 2 + (y0 + h / 2 - my) ** 2
            if best is None or (n, -d) > (best[0], -best[1]):
                best = (n, d, x0, y0)
    return [round(best[2], 1), round(best[3], 1), w, h]


def viewer_html(extra: str = "") -> str:
    """The image viewer of a page; ``extra``: controls under its caption (the comparison's switches of the marks
    of issues)."""
    return f"""<dialog class="viewer" id="viewer" aria-label="Image viewer">
  <div class="stage" id="v-stage"><img id="v-img" alt="" draggable="false"></div>
  <div class="vbar top">
    <div class="vtitle"><p class="vcap" id="v-cap"></p>
      <p class="vhint"><span class="touch">Pinch or double-tap to zoom; swipe to switch images</span><span
        class="fine">Scroll or double-click to zoom; drag to pan; arrow keys switch images and keep the
        view</span></p>{extra}</div>
    <button type="button" class="vbtn" id="v-close" aria-label="Close"
      autofocus>{_icon("M5 5L15 15M15 5L5 15")}</button>
  </div>
  <div class="vbar bottom">
    <button type="button" class="vbtn" id="v-prev" aria-label="Previous image">{_icon("M12 4L6 10L12 16")}</button>
    <button type="button" class="vbtn" id="v-out" aria-label="Zoom out">{_icon("M4 10H16")}</button>
    <span class="vpct" id="v-pct">100 %</span>
    <button type="button" class="vbtn" id="v-in" aria-label="Zoom in">{_icon("M4 10H16M10 4V16")}</button>
    <button type="button" class="vbtn" id="v-fit">Fit</button>
    <button type="button" class="vbtn" id="v-next" aria-label="Next image">{_icon("M8 4L14 10L8 16")}</button>
  </div>
</dialog>"""
