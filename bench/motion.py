"""The animations of the documentation's Gallery: a sequence of problems and their results as one animated SVG.

A sequence of scenario 13 (its ``motion.py`` describes ``sequence.json``) is solved about ten times per second of the
animation. Between the solves the marks, the lines and the map move on a smooth path through their places in the
frames, and the labels are drawn as an app draws them, by ``LabelMotion`` of ``@label-anything/extras``
(``bench/motion.mjs``, run with the clock of the sequence): they follow their points, glide and fade.

The drawing has the style of the pictures (``bench/picture.py``). It is one self-contained SVG whose animations are
declared in it (SMIL), so it plays as an ``<img>``, starts over by itself, and stays sharp at every size. Every
element has one track per attribute that changes, with as few keys as keep it within ``TOL`` of its path. A page can
also put the SVG into its document and pause it (``bench/page_assets/page.js``): its fonts and rules are its own.
"""
from __future__ import annotations

import json
import subprocess
from pathlib import Path
from xml.sax.saxutils import escape

import numpy as np
from scipy.interpolate import PchipInterpolator

from . import render
from .common.geom import Circle
from .common.model import load_problem
from .picture import FADED, LEADER, MARK, OBSTACLE, TEXT
from .render import _fmt, _glyph_text

FPS = 30  # frames for which the labels are computed; a browser draws as many as it likes in between
TOL = 0.12  # px
OUT = 24.0  # px beyond the canvas, where a mark or a label is out of sight wherever it is
FADE = 300.0  # ms of an animation that does not end where it began: the drawing fades out and in
POINTER = "M0 0 V15.6 L3.9 12.1 L6.6 18.2 L9.3 17 L6.7 11.1 H11.9 Z"

MOTION = Path(__file__).with_name("motion.mjs")
Runs = list[tuple[int, np.ndarray]]
"""Values by drawn frame: stretches in which something is shown, each with its first frame and a row per frame."""


def label_motion(job: dict) -> list[list[dict]]:
    """``bench/motion.mjs``: the visible labels of every drawn frame."""
    r = subprocess.run(["node", str(MOTION)], input=json.dumps(job), capture_output=True, text=True)
    if r.returncode != 0:
        hint = " (npm ci && npm run build)" if "ERR_MODULE_NOT_FOUND" in r.stderr else ""
        raise RuntimeError(f"bench/motion.mjs failed{hint}: {r.stderr.strip()[-500:]}")
    return json.loads(r.stdout)


# --- tracks -----------------------------------------------------------------------------------------------------------
def keys(v: np.ndarray, tol: float) -> list[int]:
    """The rows of ``v`` that straight lines between them need to stay within ``tol`` of all of them."""
    out, todo = {0, len(v) - 1}, [(0, len(v) - 1)]
    while todo:
        a, b = todo.pop()
        if b - a < 2:
            continue
        f = np.arange(1, b - a)[:, None] / (b - a)
        off = np.abs(v[a + 1:b] - (v[a] + f * (v[b] - v[a]))).max(axis=1)
        k = int(off.argmax())
        if off[k] > tol:
            out.add(a + 1 + k)
            todo += [(a, a + 1 + k), (a + 1 + k, b)]
    return sorted(out)


class Clock:
    """The drawn frames 0 to ``n`` of an animation of ``duration`` ms, and the tracks along them."""

    def __init__(self, duration: float):
        self.duration = duration
        self.n = round(duration / 1000 * FPS)
        self.t = np.linspace(0, duration, self.n + 1)

    def track(self, runs: Runs, tol: float = TOL) -> list[tuple[float, np.ndarray]]:
        """The keys (time from 0 to 1, values) through ``runs``; between two of them, unseen, the value jumps."""
        out: list[tuple[float, np.ndarray]] = []
        for start, v in runs:
            if out:
                gap = (out[-1][0] + start / self.n) / 2
                out += [(gap, out[-1][1]), (gap, v[0])]
            out += [((start + k) / self.n, v[k]) for k in keys(v, tol)]
        first, last = out[0], out[-1]
        out = [(0.0, first[1])] * (first[0] > 0) + out + [(1.0, last[1])] * (last[0] < 1)
        return out[:1] if all(np.abs(v - out[0][1]).max() <= tol / 2 for _t, v in out) else out

    def animate(self, what: str, track: list[tuple[float, np.ndarray]], fmt, kind: str = "") -> str:
        """The element that animates the attribute ``what`` along ``track``; none when it does not change."""
        if len(track) < 2:
            return ""
        tag, kind = ("animateTransform", f' type="{kind}"') if kind else ("animate", "")
        times = ";".join(f"{t:.4f}".rstrip("0").rstrip(".") for t, _v in track)
        return (f'<{tag} attributeName="{what}"{kind} dur="{self.duration / 1000:g}s" repeatCount="indefinite" '
                f'keyTimes="{times}" values="{";".join(fmt(v) for _t, v in track)}"/>')


def _pair(v) -> str:
    return f"{_fmt(v[0])} {_fmt(v[1])}"


def _points(v) -> str:
    return " ".join(f"{_fmt(x)},{_fmt(y)}" for x, y in v.reshape(-1, 2))


def _alpha(v) -> str:
    return _fmt(float(v[0]))


def _mix(a: str, b: str, f: float) -> str:
    c = [round(int(a[k:k + 2], 16) * (1 - f) + int(b[k:k + 2], 16) * f) for k in (1, 3, 5)]
    return "#{:02x}{:02x}{:02x}".format(*c)


def _runs(rows: dict[int, np.ndarray]) -> Runs:
    out: list[tuple[int, list]] = []
    for i in sorted(rows):
        if out and out[-1][0] + len(out[-1][1]) == i:
            out[-1][1].append(rows[i])
        else:
            out.append((i, [rows[i]]))
    return [(i, np.array(v, dtype=float)) for i, v in out]


# --- the scene --------------------------------------------------------------------------------------------------------
def _smooth(times: list[float], values: np.ndarray, clock: Clock) -> np.ndarray:
    """``values`` at ``times`` on a smooth path without overshoot, at the clock's frames; at rest after the last."""
    return PchipInterpolator(times, values, axis=0)(np.minimum(clock.t, times[-1]))


def _closed(man: dict, probs: list) -> tuple[list[float], list]:
    """The frames and their times; a sequence that ends where it began comes back to its first frame."""
    times = [f["t"] for f in man["frames"]]
    return ([*times, man["duration"]], [*probs, probs[0]]) if man["loop"] == "seamless" else (times, probs)


def _paths(man: dict, probs: list, clock: Clock) -> tuple[dict[str, np.ndarray], np.ndarray | None]:
    """Where every item is at every drawn frame, and the views (scale, x, y) of the backdrop."""
    if "view" in man["frames"][0]:
        given = np.array([f["view"] for f in man["frames"]], dtype=float)
        view = _smooth([f["t"] for f in man["frames"]], given, clock)
        # an item outside a frame is not in its problem: its place on the map, from the nearest view that shows it
        best: dict[str, tuple[float, np.ndarray]] = {}
        for (s, x, y), p in zip(given, probs):
            for it in p.items:
                if s > best.get(it.id, (0.0,))[0]:
                    best[it.id] = (s, (np.array(it.ref) - (x, y)) / s)
        return {i: view[:, :1] * at + view[:, 1:] for i, (_s, at) in best.items()}, view
    times, probs = _closed(man, probs)
    refs = [{it.id: it.ref for it in p.items} for p in probs]
    return {i: _smooth(times, np.array([r[i] for r in refs]), clock) for i in refs[0]}, None


def _lines(man: dict, probs: list, clock: Clock) -> list[tuple[float, np.ndarray]]:
    """The lines among the obstacles (width, points at every drawn frame): the edges of a graph."""
    times, probs = _closed(man, probs)
    prims = [[pr for _c, prs in sorted(p.vectors.items()) for pr in prs if pr.kind == "polyline"] for p in probs]
    return [(pr.width, _smooth(times, np.array([np.ravel(f[k].points) for f in prims]), clock))
            for k, pr in enumerate(prims[0])]


def motion_svg(man: dict, root: Path, problems: list[dict], results: list[dict], title: str = "", look: str = "",
               move=label_motion) -> str:
    """One self-contained, animated SVG of the sequence ``man`` (its ``sequence.json``, in ``root``) with the
    ``results`` of its ``problems``. ``look``: ``"ranking"`` fades the marks without a label."""
    probs = [load_problem(p) for p in problems]
    W, H = probs[0].width, probs[0].height
    clock = Clock(man["duration"])
    where, view = _paths(man, probs, clock)
    drawn = move({"duration": man["duration"], "fps": FPS, "cycles": 2 if man["loop"] == "seamless" else 1,
                  "solves": [{"t": f["t"], "result": r} for f, r in zip(man["frames"], results)],
                  "anchors": {i: v.round(3).tolist() for i, v in where.items()}})

    name = f"la-{man['name']}"
    layers = {k: (root / man[k]).read_text(encoding="utf-8") if k in man else "" for k in ("backdrop", "overlay")}
    faces = render._faces({"placements": [p for r in results for p in r["placements"]]}, list(layers.values()))
    family = f"{render.FONT_FAMILY} {man['name']}"
    o = [f'<svg xmlns="http://www.w3.org/2000/svg" class="{name}" width="{_fmt(W)}" height="{_fmt(H)}" '
         f'viewBox="0 0 {_fmt(W)} {_fmt(H)}">', f"<title>{escape(title)}</title>" if title else "",
         f"<style>{faces.replace(render.FONT_FAMILY, family)}"
         f".{name} text{{font-family:'{family}',sans-serif;white-space:pre}}</style>",
         f'<rect width="{_fmt(W)}" height="{_fmt(H)}" fill="#ffffff"/>', "<g>"]
    if man["loop"] == "fade":
        f = FADE / man["duration"]
        o.append(clock.animate("opacity", [(t, np.array([a])) for t, a in ((0, 0), (f, 1), (1 - f, 1), (1, 0))], _alpha))
    if view is not None and layers["backdrop"]:
        o += _backdrop(layers["backdrop"], view, W, H, clock)
    lines = _lines(man, probs, clock) if view is None else []
    if lines:
        o.append(f'<g class="obstacles" fill="none" stroke="{OBSTACLE}" stroke-opacity="0.6">')
        for width, v in lines:
            t = clock.track([(0, v)])
            o.append(f'<polyline points="{_points(t[0][1])}" stroke-width="{_fmt(max(width, 0.5))}">'
                     f'{clock.animate("points", t, _points)}</polyline>')
        o.append("</g>")
    if layers["overlay"]:
        o.append(render._inline_svg(layers["overlay"], W, H))
    o += _marks(probs, where, drawn, look, W, H, clock)
    o += _labels(drawn, W, H, clock)
    if "held" in man:
        o.append(_pointer(man["held"], where, clock))
    return "\n".join(filter(None, [*o, "</g></svg>"])) + "\n"


def _backdrop(src: str, view: np.ndarray, W: float, H: float, clock: Clock) -> list[str]:
    """The SVG that moves as a whole, its lines as wide at every scale."""
    # the keys that keep the corners of the canvas in place, wherever they are on the backdrop
    s, at = view[:, :1], view[:, 1:]
    corners = np.concatenate([(np.array([0.0, 0.0]) - at) / s, (np.array([W, H]) - at) / s])
    lo, hi = corners.min(axis=0), corners.max(axis=0)
    path = np.concatenate([lo * s + at, hi * s + at], axis=1)
    ks = keys(path, TOL)
    pick = lambda v: [(k / clock.n, v[k]) for k in ks]  # noqa: E731
    size = lambda v: f"{v[0]:.6g}"  # noqa: E731
    body = src[src.index(">", src.index("<svg")) + 1:src.rindex("</svg>")]
    body = body.replace("<path ", '<path vector-effect="non-scaling-stroke" ')
    return [f'<g class="backdrop" transform="translate({_pair(at[0])})">'
            f'{clock.animate("transform", pick(at), _pair, "translate")}<g transform="scale({size(s[0])})">'
            f'{clock.animate("transform", pick(s), size, "scale")}{body}</g></g>']


def _in_sight(v: np.ndarray, W: float, H: float) -> np.ndarray:
    """``v`` with what is far out of the canvas moved nearer, still out of sight."""
    return np.clip(v, (-OUT, -OUT), (W + OUT, H + OUT))


def _marks(probs: list, where: dict, drawn: list, look: str, W: float, H: float, clock: Clock) -> list[str]:
    items = {it.id: it for p in probs for it in p.items}
    shown = {i: np.zeros(clock.n + 1) for i in items}
    rank: dict[str, float] = {}
    for k, labels in enumerate(drawn):
        for p in labels:
            shown[p["id"]][k] = max(shown[p["id"]][k], p["opacity"])
            rank[p["id"]] = rank.get(p["id"], 0.0) + p["opacity"]
    o = ['<g class="marks" fill-opacity="0.85" stroke="#ffffff" stroke-width="0.8">']
    for i in sorted(items, key=lambda i: rank.get(i, 0.0) if look == "ranking" else 0.0):
        it = items[i]
        if not isinstance(it.shape, Circle):
            raise ValueError(f"item {i!r}: an animation draws round marks only")
        t = clock.track([(0, _in_sight(where[i], W, H))])
        color, paint, first = render.mark_color(it) or MARK, "", 0.0
        if look == "ranking":
            c = clock.track([(0, shown[i][:, None])], 0.02)
            paint, first = clock.animate("fill", c, lambda v: _mix(FADED, color, v[0])), c[0][1][0]
        fill = _mix(FADED, color, first) if look == "ranking" else color
        o.append(f'<circle r="{_fmt(it.shape.r)}" fill="{fill}" transform="translate({_pair(t[0][1])})">'
                 f'{clock.animate("transform", t, _pair, "translate")}{paint}</circle>')
    return [*o, "</g>"]


def _labels(drawn: list, W: float, H: float, clock: Clock) -> list[str]:
    """The leaders, and above them the labels; a label that breaks its lines in another way is another element."""
    leaders: dict[tuple, dict[int, np.ndarray]] = {}
    labels: dict[tuple, dict[int, np.ndarray]] = {}
    texts, alpha = {}, {}
    for k, frame in enumerate(drawn):
        for p in frame:
            text = p["text"]
            key = ("label", p["id"], tuple(text["lines"]), round(float(text["font_size"]), 1))
            texts.setdefault(key, text)
            labels.setdefault(key, {})[k] = np.array(p["box"])
            alpha.setdefault(key, np.zeros((clock.n + 1, 1)))[k] = p["opacity"]
            if p["leader"]:
                key = ("leader", p["id"], len(p["leader"]))
                leaders.setdefault(key, {})[k] = np.ravel(p["leader"])
                alpha.setdefault(key, np.zeros((clock.n + 1, 1)))[k] = p["line"]
    o = [f'<g class="leaders" fill="none" stroke="{LEADER}" stroke-width="0.8" stroke-linejoin="round">']
    for key, rows in leaders.items():
        t, a = clock.track(_runs(rows)), clock.track([(0, alpha[key])], 0.02)
        o.append(f'<polyline points="{_points(t[0][1])}" opacity="{_alpha(a[0][1])}">'
                 f'{clock.animate("points", t, _points)}{clock.animate("opacity", a, _alpha)}</polyline>')
    o += ["</g>", '<g class="labels">']
    for key, rows in labels.items():
        t, a = clock.track(_runs(rows)), clock.track([(0, alpha[key])], 0.02)
        o.append(f'<g transform="translate({_pair(t[0][1])})" opacity="{_alpha(a[0][1])}">'
                 f'{clock.animate("transform", t, _pair, "translate")}{clock.animate("opacity", a, _alpha)}'
                 f'{"".join(_glyph_text(0.0, 0.0, texts[key], TEXT, halo="#ffffff"))}</g>')
    return [*o, "</g>"]


def _pointer(held: dict, where: dict, clock: Clock) -> str:
    """The pointer that drags a node; it stays where it lets go."""
    at = where[held["id"]].copy()
    on = (clock.t >= held["from"]) & (clock.t <= held["to"])
    at[clock.t > held["to"]] = at[on][-1]
    t = clock.track([(0, at)])
    return (f'<g class="pointer" transform="translate({_pair(t[0][1])})">{clock.animate("transform", t, _pair, "translate")}'
            f'<path d="{POINTER}" fill="{TEXT}" stroke="#ffffff" stroke-width="1.4" stroke-linejoin="round"/></g>')
