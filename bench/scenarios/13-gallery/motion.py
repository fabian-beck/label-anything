"""The Gallery's animations: a map zoomed in and out, a graph whose layout runs, and a node dragged through it.

Every frame is a problem of its own, ``STEP`` ms after the one before, as an app solves about ten times per second;
the runner solves it with the labels of the frame before as the warm start (as scenario 11, whose longer sequences
measure the stability). ``bench/motion.py`` draws a sequence as one animated SVG. What it needs besides the frames is
in ``sequence.json``:

* ``frames[].t``: when the frame is solved (ms), and ``duration``, after which the animation starts over. ``loop``:
  ``"seamless"`` when it ends where it began, else ``"fade"``.
* ``still``: the frame shown where nothing should move.
* ``backdrop``: an SVG that moves as a whole, and ``frames[].view`` (scale, x, y), from its coordinates to the frame's.
  ``overlay``: an SVG that stays in place above it.
* ``held``: a node dragged by a pointer (``id``, ``from``, ``to``: ms).
"""
from __future__ import annotations

import math
import sys
from pathlib import Path

import networkx as nx
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[3]))

from bench.common.forcesim import Simulation  # noqa: E402
from bench.common.geo import project_rings  # noqa: E402
from bench.common.geom import Box  # noqa: E402
from bench.common.scenario import Writer, merge_avoid, svg_source  # noqa: E402
from bench.common.scene import Scene  # noqa: E402
from bench.scenarios import load_module  # noqa: E402

S = load_module("13", "style")
MAPS = load_module("13", "maps")
NET = load_module("13", "networks")
MANIFEST = load_module("11", "build").write_manifest

STEP = 100  # ms from one solve to the next
TICK = 1000 / 60  # ms of a simulation's tick, as d3-force runs in a browser


def sequence(wr: Writer, name: str, frames: list[tuple[str, dict]], what: str, views: list | None = None,
             times: list[float] | None = None, **more) -> None:
    """The frames (step, problem) of a sequence, its manifest and its entry in the scenario's. ``times``: when each is
    solved, by default ``STEP`` ms after the one before."""
    listed = []
    for k, (step, p) in enumerate(frames):
        wr.config(f"f{k:03d}", p, sub=name, description=f"{name} frame {k}: {step}")["sequence_frame"] = True
        listed.append({"file": f"f{k:03d}.json", "step": "start" if k == 0 else step, "n_items": len(p["items"]),
                       "t": times[k] if times else k * STEP, **({"view": views[k]} if views else {})})
    MANIFEST(wr, name, listed, **more)
    wr.extra.setdefault("sequences", []).append(
        {"name": name, "manifest": f"{name}/sequence.json", "quick": False, "frames": len(frames), "what": what})


def ease(f: float) -> float:
    """0 to 1 with a soft start and a soft stop."""
    return f * f * (3 - 2 * f)


ZOOM_TIME, ZOOM_REST = 5500, 1800  # ms: zooming one way, and resting at either end
FAR, NEAR = (4.6, 9.0), (1.3, 2.8)  # km per pixel, on the page and on a phone
SHIFT = 70.0  # px that the place zoomed to is below the middle of the first view


def zoom(wr: Writer) -> None:
    """From Europe to the north of Italy and back: names join as there is room for them, and leave again."""
    W, H = S.WIDE
    far, near = S.pick(*zip(FAR, NEAR))
    shift = S.pick(SHIFT, 0.6 * SHIFT)
    # one map in the pixels of the nearest view, as far as the farthest one shows; every frame is a view of it
    out = far / near
    # the map is scaled around a place that moves from below the middle into it
    wide = MAPS.Lambert(10.0, 46.0, near, (W * out, H * out), shift=(0.0, shift * out))
    world = MAPS.base_map(wide, credit=False)
    towns = [(a, x, y) for a, x, y in MAPS.cities(wide)[0] if a.routes >= S.pick(40, 110)]
    ox, oy = wide(10.0, 46.0)
    credit = Scene(W, H, background=None)
    credit.text(S.pick(10, 6), H - S.pick(10, 6), MAPS.AIRPORTS, "credit", "text", size=S.pick(10, 8), fill=MAPS.CREDIT)

    def frame(f: float) -> tuple[dict, list[float]]:
        """The problem ``f`` of the way in (0 to 1), and its view: scale, x and y."""
        s = (near / far) ** (1 - f)
        view = [round(s, 6), round(W / 2 - s * ox, 3), round(H / 2 + shift * (1 - f) - s * oy, 3)]
        on = lambda x, y: (view[0] * x + view[1], view[0] * y + view[2])  # noqa: E731
        sc = Scene(W, H, background=MAPS.SEA)
        for prim in world.prims:
            rings = project_rings(prim.data["rings"], on, 0.35, clip=Box(-3, -3, W + 3, H + 3), min_area=0.6)
            if rings:
                sc.polygon(rings, "country", "areas", fill=prim.fill, stroke=prim.stroke,
                           stroke_width=prim.stroke_width)
        sc.prims += credit.prims
        items = [S.point(a.code, x, y, S.pick(3.4, 2.6), MAPS.NAMES.get(a.city, a.city), color=S.BLUE, routes=a.routes)
                 for a, (x, y) in ((a, on(x, y)) for a, x, y in towns) if 4 <= x <= W - 4 and 4 <= y <= H - 4]
        p = S.problem(S.WIDE, "map", items, font=S.pick(13, 10.5), priority={"terms": [{"attr": "routes"}]},
                      obstacles={"svg": svg_source(sc)}, leaders={"style": "straight"},
                      placement={"models": ["adjacent", "slider"]}, degrade=["omit"])
        return merge_avoid(p, {"text": "hard"}, {"text": "hard"}, ignore_background=True), view

    n = ZOOM_TIME // STEP
    way = [frame(ease(k / n)) for k in range(n + 1)]
    # the way back passes the same views; it starts at rest, with the last one
    frames = [("zoom_in", p) for p, _view in way] + [("zoom_out", p) for p, _view in way[-2::-1]]
    views = [view for _p, view in way + way[-2::-1]]
    times = [k * STEP for k in range(n + 1)] + [ZOOM_TIME + ZOOM_REST + k * STEP for k in range(1, n + 1)]
    (wr.dir / "zoom").mkdir(parents=True, exist_ok=True)
    for file, sc in (("backdrop.svg", world), ("overlay.svg", credit)):
        (wr.dir / "zoom" / file).write_text(sc.svg(), encoding="utf-8", newline="\n")
    sequence(wr, "zoom", frames, "A map of airports zoomed from Europe to northern Italy and back", views, times,
             duration=2 * (ZOOM_TIME + ZOOM_REST), loop="seamless", still=n, backdrop="backdrop.svg",
             overlay="overlay.svg")


def graph_size() -> tuple[float, float]:
    return S.pick(S.HALF, (400.0, 460.0))


class Camera:
    """From the simulation's coordinates to the frame's: the resting layout turned so that it is wide (on a phone:
    upright), and all the positions ``seen`` fitted."""

    def __init__(self, rest: np.ndarray, seen: list[np.ndarray], margin: tuple[float, float] | None = None):
        margin = margin or S.pick((84.0, 40.0), (56.0, 26.0))
        c = np.cov((rest - rest.mean(axis=0)).T)
        a = -0.5 * math.atan2(2 * c[0, 1], c[0, 0] - c[1, 1]) + S.pick(0.0, math.pi / 2)
        self.turn = np.array([[math.cos(a), math.sin(a)], [-math.sin(a), math.cos(a)]])
        xy = np.concatenate(seen) @ self.turn
        lo, hi = xy.min(axis=0), xy.max(axis=0)
        self.middle = (lo + hi) / 2
        s = (np.array(graph_size()) - 2 * np.array(margin)) / (hi - lo)
        self.scale = np.minimum(s, 1.5 * s.min())

    def __call__(self, xy: np.ndarray) -> np.ndarray:
        return np.array(graph_size()) / 2 + (xy @ self.turn - self.middle) * self.scale


def graph(T, G, color, x: np.ndarray, idx, camera: Camera) -> dict:
    xy = camera(x)
    pos = {n: (round(float(xy[k][0]), 2), round(float(xy[k][1]), 2)) for n, k in idx.items()}
    items = [S.point(G.nodes[n]["name"], *pos[n], round(S.pick(1.0, 0.7) * (4.5 + 1.5 * math.sqrt(T.degree(n))), 2),
                     NET.N.display_name(G.nodes[n]["name"]), color=color[G.nodes[n]["group"]], degree=T.degree(n))
             for n in idx]
    edges = [{"class": "lines", "polylines": [[list(pos[a]), list(pos[b])] for a, b in sorted(T.edges())],
              "width": 1.2}]
    return S.problem(graph_size(), "graph", items, font=S.pick(14, 11), priority={"terms": [{"attr": "degree"}]},
                     obstacles={"vector": edges}, leaders={"style": "straight"})


LAYOUT_TIME, LAYOUT_REST = 5000, 2500  # ms
DRAG_TIME, DRAG_REST = 4500, 2500


def moving(wr: Writer) -> None:
    """The strongest ties of Les Misérables: the layout running from its start, then a node dragged through it."""
    G, color = NET.lesmis()
    T = nx.Graph()
    T.add_edges_from((a, b) for a, b, d in G.edges(data=True) if d["weight"] >= 6)
    T = T.subgraph(max(nx.connected_components(T), key=len)).copy()
    idx = {n: k for k, n in enumerate(sorted(T))}
    links = [(idx[a], idx[b]) for a, b in sorted(T.edges())]
    sim = Simulation(len(idx), links, distance=42.0, charge=-260.0)
    ticks = [sim.x.copy()]
    for _ in range(300):
        sim.tick()
        ticks.append(sim.x.copy())
    # most happens in the first 50 of the 300 ticks: they pass more slowly
    seen = []
    for k in range(LAYOUT_TIME // STEP + 1):
        at = 2 + 298 * (k * STEP / LAYOUT_TIME) ** 2
        i = min(int(at), 299)
        seen.append(ticks[i] + (at - i) * (ticks[i + 1] - ticks[i]))
    camera = Camera(sim.x, seen)
    frames = [("tick", graph(T, G, color, x, idx, camera)) for x in seen]
    sequence(wr, "layout", frames, "The strongest ties of Les Misérables, the force layout running",
             duration=LAYOUT_TIME + LAYOUT_REST, loop="fade", still=len(frames) - 1)

    v = idx[next(n for n in idx if G.nodes[n]["name"] == "Valjean")]
    x0, y0 = (float(c) for c in sim.x[v])
    total = DRAG_TIME + DRAG_REST
    for _round in range(8):  # until the layout comes to rest where the round before left it
        start, seen, at = sim.x.copy(), [], 0.0
        for t in range(0, total + 1, STEP):
            while at < t:
                at += TICK
                held = at <= DRAG_TIME
                a = 2 * math.pi * ease(min(1.0, at / DRAG_TIME))
                sim.fixed = {v: (x0 + 45 * (1 - math.cos(a)), y0 + 60 * math.sin(a))} if held else {}
                sim.alpha_target = 0.3 if held else 0.0
                sim.tick()
            seen.append(sim.x.copy())
    assert np.abs(seen[-1] - start).max() < 0.05
    camera = Camera(start, seen)
    frames = [("drag", graph(T, G, color, x, idx, camera)) for x in seen[:-1]]
    sequence(wr, "drag", frames, "The same graph, Valjean dragged through the settled layout", duration=total,
             loop="seamless", still=DRAG_TIME // STEP // 2, held={"id": "Valjean", "from": 0, "to": DRAG_TIME})


def build(wr: Writer) -> None:
    zoom(wr)
    moving(wr)
