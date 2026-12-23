"""The Gallery's sequences: a map zoomed in, a graph whose layout runs, and a node dragged through it.

Every frame is a problem of its own; the runner solves it with the labels of the frame before as the warm start
(as scenario 11, whose longer sequences measure the stability). The page shows the first, the middle and the last
frame side by side, so the frames are small.
"""
from __future__ import annotations

import math
import sys
from pathlib import Path

import networkx as nx
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[3]))

from bench.common.forcesim import Simulation  # noqa: E402
from bench.common.scenario import Writer, merge_avoid, svg_source  # noqa: E402
from bench.scenarios import load_module  # noqa: E402

S = load_module("13", "style")
MAPS = load_module("13", "maps")
NET = load_module("13", "networks")
MANIFEST = load_module("11", "build").write_manifest

ZOOM = 17  # frames
TICKS = range(3, 46)  # of the simulation, a frame each: the nodes find their places in the first 45 of 300


def sequence(wr: Writer, name: str, frames: list[tuple[str, dict]], what: str) -> None:
    """The frames (step, problem) of a sequence, its manifest and its entry in the scenario's."""
    listed = []
    for k, (step, p) in enumerate(frames):
        wr.config(f"f{k:03d}", p, sub=name, description=f"{name} frame {k}: {step}")["sequence_frame"] = True
        listed.append({"file": f"f{k:03d}.json", "step": "start" if k == 0 else step, "n_items": len(p["items"])})
    MANIFEST(wr, name, listed)
    wr.extra.setdefault("sequences", []).append(
        {"name": name, "manifest": f"{name}/sequence.json", "quick": False, "frames": len(frames), "what": what})


def zoom(wr: Writer) -> None:
    """From Europe to the north of Italy: names join as there is room for them."""
    frames = []
    for k in range(ZOOM):
        f = k / (ZOOM - 1)
        km = 10.5 * (2.8 / 10.5) ** f
        # the map is scaled around a place that moves from beside the middle into it
        proj = MAPS.Lambert(10.0, 46.0, km, S.THIRD, shift=(0.0, 36.0 * (1 - f)))
        first, _rest = MAPS.cities(proj, margin=4.0)
        sc = MAPS.base_map(proj, credit=False)
        items = [S.point(a.code, x, y, 3.2, MAPS.NAMES.get(a.city, a.city), color=S.BLUE, routes=a.routes)
                 for a, x, y in first if a.routes >= 90]
        p = S.problem(S.THIRD, "map", items, font=12,
                      priority={"terms": [{"attr": "routes", "transform": "log1p"}]},
                      obstacles={"svg": svg_source(sc)}, leaders={"style": "straight"},
                      placement={"models": ["adjacent", "slider"]}, degrade=["omit"])
        merge_avoid(p, ignore_background=True)
        frames.append(("zoom_in", p))
    sequence(wr, "zoom", frames, "A map of airports zoomed in from Europe to northern Italy")


class Camera:
    """From the simulation's coordinates to the frame's: the resting layout turned so that it is wide, and
    all the positions ``seen`` fitted."""

    def __init__(self, rest: np.ndarray, seen: list[np.ndarray], margin: tuple[float, float] = (48.0, 34.0)):
        c = np.cov((rest - rest.mean(axis=0)).T)
        a = -0.5 * math.atan2(2 * c[0, 1], c[0, 0] - c[1, 1])
        self.turn = np.array([[math.cos(a), math.sin(a)], [-math.sin(a), math.cos(a)]])
        xy = np.concatenate(seen) @ self.turn
        lo, hi = xy.min(axis=0), xy.max(axis=0)
        self.middle = (lo + hi) / 2
        s = (np.array(S.THIRD) - 2 * np.array(margin)) / (hi - lo)
        self.scale = np.minimum(s, 1.5 * s.min())

    def __call__(self, xy: np.ndarray) -> np.ndarray:
        return np.array(S.THIRD) / 2 + (xy @ self.turn - self.middle) * self.scale


def graph(T, G, color, x: np.ndarray, idx, camera: Camera) -> dict:
    xy = camera(x)
    pos = {n: (round(float(xy[k][0]), 2), round(float(xy[k][1]), 2)) for n, k in idx.items()}
    items = [S.point(G.nodes[n]["name"], *pos[n], round(3.5 + 1.2 * math.sqrt(T.degree(n)), 2),
                     NET.N.display_name(G.nodes[n]["name"]), color=color[G.nodes[n]["group"]], degree=T.degree(n))
             for n in idx]
    edges = [{"class": "lines", "polylines": [[list(pos[a]), list(pos[b])] for a, b in sorted(T.edges())],
              "width": 1.0}]
    return S.problem(S.THIRD, "graph", items, font=12, priority={"terms": [{"attr": "degree"}]},
                     obstacles={"vector": edges}, leaders={"style": "straight"})


def moving(wr: Writer) -> None:
    """The strongest ties of Les Misérables: the layout running from its start, then a node dragged through it."""
    G, color = NET.lesmis()
    T = nx.Graph()
    T.add_edges_from((a, b) for a, b, d in G.edges(data=True) if d["weight"] >= 6)
    T = T.subgraph(max(nx.connected_components(T), key=len)).copy()
    idx = {n: k for k, n in enumerate(sorted(T))}
    links = [(idx[a], idx[b]) for a, b in sorted(T.edges())]
    make = lambda: Simulation(len(idx), links, distance=42.0, charge=-260.0)  # noqa: E731
    rest = make()
    for _ in range(300):
        rest.tick()
    sim, seen = make(), []
    for t in range(1, TICKS.stop):
        sim.tick()
        if t in TICKS:
            seen.append(sim.x.copy())
    camera = Camera(rest.x, seen)
    frames = [("tick", graph(T, G, color, x, idx, camera)) for x in seen]
    sequence(wr, "layout", frames, "The strongest ties of Les Misérables, the force layout running")
    v = idx[next(n for n in idx if G.nodes[n]["name"] == "Valjean")]
    x0, y0 = (float(c) for c in rest.x[v])
    rest.alpha_target = 0.3
    seen = [rest.x.copy()]
    for t in range(1, 31):
        a = math.pi * t / 30
        rest.fixed = {v: (x0 + 45 * (1 - math.cos(a)), y0 + 60 * math.sin(a))}
        rest.tick()
        seen.append(rest.x.copy())
    camera = Camera(seen[0], seen)
    frames = [("drag", graph(T, G, color, x, idx, camera)) for x in seen]
    sequence(wr, "drag", frames, "The same graph, Valjean dragged through the settled layout")


def build(wr: Writer) -> None:
    zoom(wr)
    moving(wr)
