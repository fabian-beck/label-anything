"""Build scenario 14: topic names in a point cloud, after a screenshot of a topic view.

A 2-D embedding of statements from hotel reviews, digitized into ``view.json`` (``digitize.py``):
the statements of the selected outlier topics as coloured dots, one hue per topic, the names of
the other topics in grey at the centroids of their statements, all over a cloud of grey points.
The view prints every name centred on its centroid, fades some and hides others where names
collide.

* An **outlier topic** is one item: its dots are its mark (a path of discs, anchored at the dot
  nearest their centre), its name goes beside them, never on them (``internal: never``).
* A **grey topic** is an area: the zone of its printed name, the name's box grown by ``SLACK``
  (the topic's own points are grey like all others, so its extent cannot be read off). Its name
  stays in the zone or is left out (model ``internal`` only, no leader step in the ladder), and
  yields to the outlier topics (a lower tier).
* The dots of clusters without a readable name and the interface's overlays are hard obstacles;
  the cloud is drawn and ignored.

Every config also gets the view's own layout as a result next to the problem
(``<config>.published.json``): each printed name's box centred on the printed text (a name the
panel cuts: from its first letter), the names the view hides unplaced, for ``python -m bench.eval``.
"""
from __future__ import annotations

import math
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[3]))

from bench.baselines.results import build_result  # noqa: E402
from bench.baselines.scene import build_scene  # noqa: E402
from bench.common.geom import Box  # noqa: E402
from bench.common.jsonio import read_json, write_json  # noqa: E402
from bench.common.scenario import Writer, base_problem, png_bytes  # noqa: E402
from bench.common.scene import Scene  # noqa: E402

SCENARIO = "14-topic-clusters"
HERE = Path(__file__).resolve().parent
FONT = {"size": 12.25, "weight": 700}
"""Noto Sans Bold at this size is as wide as the view's names (the median over the printed names)."""
SLACK = 1.5
"""How far a grey name may move from where the view prints it, in em: its zone."""
GREY = "#9a9a9a"
CONFIGS = {  # config: (with the grey topics, description)
    "hotel-outliers": (False, "25 outlier topics of hotel reviews, each a cluster of 2 to 9 coloured dots named "
                              "beside it; five clusters without a name and the interface's panels as hard obstacles."),
    "hotel-topics": (True, "The same clusters and the 21 grey topics around them: each grey name in the zone of "
                           "its printed place or left out, below the outlier topics in priority."),
}


def colour(hue: int, steps: int) -> str:
    """The dot colour of a hue step of the view's rainbow scale."""
    k = steps // 6
    s, f = divmod(hue, k)
    v = round(f * 255 / k)
    return "#%02x%02x%02x" % [(255, v, 0), (255 - v, 255, 0), (0, 255, v), (0, 255 - v, 255), (v, 0, 255),
                              (255, 0, 255 - v)][s]


def discs(pts, r: float) -> str:
    """SVG path data of one disc per point."""
    return " ".join(f"M{x - r:.1f} {y:.1f}A{r} {r} 0 1 0 {x + r:.1f} {y:.1f}A{r} {r} 0 1 0 {x - r:.1f} {y:.1f}Z"
                    for x, y in pts)


def scene(view: dict) -> Scene:
    """What the view draws besides the items: the cloud, the dots of the clusters without a name, the overlays."""
    x0, y0, x1, y1 = view["plot"]
    sc = Scene(x1 - x0, y1 - y0)
    cloud = view["cloud"]
    for i in range(0, len(cloud), 2):
        sc.circle(cloud[i] - x0, cloud[i + 1] - y0, 0.8, "cloud", None, fill="#d0d0d0")
    for c in view["clusters"]:
        if c["name"] is None:
            for x, y in c["dots"]:
                sc.circle(x - x0, y - y0, view["dot_radius"], "dot", "points", fill=colour(c["hue"], view["hue_steps"]))
    for o in view["overlays"]:
        ox0, oy0, ox1, oy1 = o["rect"]
        sc.rect(ox0 - x0, oy0 - y0, ox1 - ox0, oy1 - oy0, "overlay", "panel", fill="#ececec")
    return sc


def problem(view: dict, sc: Scene, grey: bool) -> dict:
    x0, y0, x1, y1 = view["plot"]
    r = view["dot_radius"]
    p = base_problem(x1 - x0, y1 - y0, "scatter", font_size=FONT["size"], padding=2.0)
    p["defaults"]["font"]["weight"] = FONT["weight"]
    p["obstacles"] = {"vector": sc.vector_layers()}
    p["avoid"] = {"label": {"points": "hard", "panel": "hard"}, "leader": {"points": "hard", "panel": "hard"}}
    items = []
    if grey:
        p["degrade"] = ["alternatives", "wrap", "evict_lower", "omit"]
        s = SLACK * FONT["size"]
        for c in view["context"]:
            bx0, by0, bx1, by1 = c["label"]
            zone = [[bx0 - x0 - s, by0 - y0 - s], [bx1 - x0 + s, by0 - y0 - s], [bx1 - x0 + s, by1 - y0 + s],
                    [bx0 - x0 - s, by1 - y0 + s]]
            items.append({"id": c["name"], "anchor": {"type": "area", "polygon": zone},
                          "label": {"type": "text", "text": c["name"]}, "tier": 0,
                          "placement": {"models": ["internal"]}, "attrs": {"color": GREY, "printed": c["printed"]}})
    for c in view["clusters"]:
        if c["name"] is None or not c["dots"]:
            continue
        pts = [(x - x0, y - y0) for x, y in c["dots"]]
        cx, cy = sum(x for x, _ in pts) / len(pts), sum(y for _, y in pts) / len(pts)
        ax, ay = min(pts, key=lambda q: (math.dist(q, (cx, cy)), q))
        items.append({"id": c["name"],
                      "anchor": {"type": "point", "x": ax, "y": ay, "mark": {"shape": "path", "d": discs(pts, r)}},
                      "label": {"type": "text", "text": c["name"]}, "tier": 1, "placement": {"internal": "never"},
                      "attrs": {"color": colour(c["hue"], view["hue_steps"]), "dots": len(pts),
                                "printed": c["printed"]}})
    p["items"] = items
    return p


def published(problem_dict: dict, view: dict) -> dict:
    """The view's layout as a result: the problem's label box centred on the printed text (from the first
    letter on where the panel cuts the name); the names the view does not print are unplaced."""
    x0, y0 = view["plot"][:2]
    scene_ = build_scene(problem_dict)
    printed = {c["name"]: c for c in view["clusters"] + view["context"] if c["name"] and c["label"]}
    boxes = {}
    for lab in scene_.labels:
        c = printed.get(lab.id)
        if c is None:
            continue
        bx0, by0, bx1, by1 = c["label"]
        cy = (by0 + by1) / 2 - y0
        cx = (bx0 + bx1) / 2 - x0 if c["printed"] != "cut" else bx0 - x0 + lab.w / 2 - lab.item.label.padding
        boxes[lab.id] = Box(cx - lab.w / 2, cy - lab.h / 2, cx + lab.w / 2, cy + lab.h / 2)
    res = build_result(scene_, boxes, {}, 0.0, "topic-view-published")
    for pl in res["placements"]:
        if not pl["placed"]:
            pl["reason"] = "omitted_by_priority"
    res["warnings"] = [{"code": "digitized", "pointer": "",
                        "message": "the layout of the screenshot (view.json): every name where the view prints it"}]
    return res


def main() -> None:
    view = read_json(HERE / "view.json")
    sc = scene(view)
    png = png_bytes(sc.png())
    wr = Writer(SCENARIO, "Topic names in a point cloud", [],
                notes="A topic view of hotel reviews, digitized from a screenshot (view.json); see README.md.")
    for k, (name, (grey, desc)) in enumerate(CONFIGS.items()):
        entry = wr.config(name, problem(view, sc, grey), svg=sc.svg(), png=png, quick=k == 0, description=desc)
        out = wr.dir / f"{name}.published.json"
        write_json(out, published(read_json(wr.dir / entry["files"]["problem"]), view), nd=3)
        entry["files"]["published"] = out.name
    wr.finish()


if __name__ == "__main__":
    main()
