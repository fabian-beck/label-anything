"""The Gallery's networks: node-link diagrams in force layouts, their data those of scenario 07."""
from __future__ import annotations

import math
import sys
from collections import Counter
from pathlib import Path

import networkx as nx

sys.path.insert(0, str(Path(__file__).resolve().parents[3]))

from bench.common.forcesim import Simulation  # noqa: E402
from bench.common.scenario import Writer, merge_avoid, png_bytes  # noqa: E402
from bench.scenarios import load_module  # noqa: E402

S = load_module("13", "style")
N = load_module("07", "build")

PALETTE = (S.BLUE, S.RED, S.GREEN, S.YELLOW, S.VIOLET)


def layout(G, size: tuple[float, float], margin: float, half, ticks: int = 300, charge: float = -120.0,
           distance: float = 30.0, stretch: float = 1.6, gap: float = 6.0) -> dict:
    """A force layout, its longer axis horizontal, that fills the canvas: at most ``stretch`` times wider than it
    came to rest. ``half``: the half width and height of a node, which keep ``gap`` px apart."""
    nodes = sorted(G)
    idx = {n: k for k, n in enumerate(nodes)}
    sim = Simulation(len(nodes), [(idx[a], idx[b]) for a, b in sorted(G.edges())], distance=distance, charge=charge)
    for _ in range(ticks):
        sim.tick()
    pos = N.orient({n: (float(sim.x[idx[n]][0]), float(sim.x[idx[n]][1])) for n in nodes})
    (W, H), xs, ys = size, [p[0] for p in pos.values()], [p[1] for p in pos.values()]
    sy = (H - 2 * margin) / (max(ys) - min(ys))
    sx = (W - 2 * margin) / (max(xs) - min(xs))
    sx, sy = min(sx, stretch * sy), min(sy, stretch * sx)
    cx, cy = (max(xs) + min(xs)) / 2, (max(ys) + min(ys)) / 2
    pos = {n: (W / 2 + sx * (x - cx), H / 2 + sy * (y - cy)) for n, (x, y) in pos.items()}
    return N.separate(pos, {n: half(n) for n in nodes}, W, H, margin, gap=gap)


def upright(G, size: tuple[float, float], *args, **kw) -> dict:
    """``layout`` with its longer axis vertical."""
    return {n: (y, x) for n, (x, y) in layout(G, size[::-1], *args, **kw).items()}


def group_colors(groups: Counter) -> dict:
    """The largest groups in the data colours, the others in grey."""
    ranked = sorted(groups, key=lambda g: (-groups[g], str(g)))
    return {g: PALETTE[k] if k < len(PALETTE) else S.POINT for k, g in enumerate(ranked)}


def lesmis():
    G, _pos = N.lesmis()
    return G, group_colors(Counter(G.nodes[n]["group"] for n in G))


def characters(wr: Writer) -> None:
    """Every node labeled, also in the dense middle, where names go out on leaders."""
    G, color = lesmis()
    size = S.pick(S.WIDE, (400.0, 600.0))
    radius = {n: round(S.pick(3, 2) + S.pick(1.3, 0.9) * math.sqrt(G.degree(n)), 2) for n in G}
    pos = S.pick(layout, upright)(G, size, S.pick(44, 24), lambda n: (radius[n] + 5, radius[n] + 5))
    sc = S.scene(size)
    for a, b in sorted(G.edges()):
        sc.polyline([pos[a], pos[b]], "edge", "lines", stroke="#cfd4da",
                    width=round(0.6 + 0.3 * math.sqrt(G.edges[a, b]["weight"]), 1))
    items = [S.point(G.nodes[n]["name"], *pos[n], radius[n], N.display_name(G.nodes[n]["name"]),
                     color=color[G.nodes[n]["group"]], degree=G.degree(n)) for n in sorted(G)]
    p = S.problem(size, "graph", items, font=S.pick(11.5, 10),
                  priority={"terms": [{"attr": "degree"}],
                            "font_classes": [{"first": 6, "scale": 1.2, "weight": "bold"}, {"scale": 1.0}]},
                  obstacles={"vector": sc.vector_layers()}, leaders={"style": "straight"})
    wr.config("characters", p, svg=sc.svg(), png=png_bytes(sc.png()),
              description="Les Misérables: all 77 characters labeled; the five largest communities in color.")


def ties(wr: Writer) -> None:
    """Numbers along the edges, names beside the nodes."""
    G, color = lesmis()
    T = nx.Graph()
    T.add_nodes_from(G)
    T.add_edges_from((a, b, d) for a, b, d in G.edges(data=True) if d["weight"] >= 8)
    T = T.subgraph(max(nx.connected_components(T), key=len)).copy()
    radius = {n: round(4 + 1.6 * math.sqrt(T.degree(n)), 2) for n in T}
    pos = layout(T, S.HALF, S.pick(48, 34), lambda n: (radius[n] + 14, radius[n] + 10), charge=-400.0, distance=70.0)
    sc = S.scene(S.HALF)
    items = [S.point(G.nodes[n]["name"], *pos[n], radius[n], N.display_name(G.nodes[n]["name"]),
                     color=color[G.nodes[n]["group"]], importance=100 + T.degree(n)) for n in sorted(T)]
    for a, b in sorted(T.edges()):
        v = T.edges[a, b]["weight"]
        w = round(0.5 + 0.14 * v, 2)
        sc.polyline([pos[a], pos[b]], "edge", "lines", stroke="#cfd4da", width=w)
        line = N.edge_segment(pos[a], pos[b], radius[a], radius[b])
        if line:
            items.append({"id": f"{G.nodes[a]['name']}–{G.nodes[b]['name']}",
                          "anchor": {"type": "line", "points": line, "width": w},
                          "label": {"type": "text", "text": str(v), "font": {"size": 10.5}},
                          "attrs": {"importance": v, "ink": S.MUTED}})
    p = S.problem(S.HALF, "graph", items, font=S.pick(12.5, 11),
                  priority={"terms": [{"attr": "importance", "normalize": "none"}]},
                  obstacles={"vector": sc.vector_layers()}, leaders={"style": "straight"})
    wr.config("ties", p, svg=sc.svg(), png=png_bytes(sc.png()),
              description="The strongest ties in Les Misérables: names beside the nodes, the number of common "
                          "chapters along the edges.")


def imports(wr: Writer) -> None:
    """Only the most connected nodes labeled; the others stay visible."""
    F = N.flare()
    F = F.subgraph(max(nx.connected_components(F), key=len)).copy()
    classes = [n for n in F if F.nodes[n]["name"][0].isupper()]  # not the operators named "or", "add", …
    named = set(sorted(classes, key=lambda n: (-F.degree(n), F.nodes[n]["name"], n))[:S.pick(22, 12)])
    radius = {n: round(S.pick(1.6, 1.1) + S.pick(0.75, 0.5) * math.sqrt(F.degree(n)), 2) for n in F}
    pos = layout(F, S.HALF, S.pick(22, 12), lambda n: (radius[n], radius[n]), charge=-150.0, gap=2.0)
    sc = S.scene(S.HALF)
    for a, b in sorted(F.edges()):
        sc.polyline([pos[a], pos[b]], "edge", "lines", stroke="#dfe3e7", width=0.6)
    items = []
    for n in sorted(F):
        if n in named:
            items.append(S.point(f"{F.nodes[n]['name']}#{n}", *pos[n], radius[n], F.nodes[n]["name"], color=S.BLUE,
                                 degree=F.degree(n)))
        else:
            sc.circle(*pos[n], radius[n], "node", "nodes", fill=S.CONTEXT, stroke="#ffffff", stroke_width=0.6)
    p = S.problem(S.HALF, "graph", items, font=11.5, priority={"terms": [{"attr": "degree"}]},
                  obstacles={"vector": sc.vector_layers()}, leaders={"style": "straight"})
    merge_avoid(p, {"nodes": 3.0, "lines": 0.3}, {"nodes": 1.0, "lines": 0.1})
    wr.config("imports", p, svg=sc.svg(), png=png_bytes(sc.png()),
              description="Flare: 220 classes and their imports; the 22 most connected labeled.")


def build(wr: Writer) -> None:
    for make in (characters, ties, imports):
        make(wr)
