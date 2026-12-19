"""MapLibre baseline: the symbol placement of MapLibre GL JS (variable anchors, collision detection), run in
headless Chromium through playwright-core.

MapLibre GL JS renders vector maps in the browser; its symbol layers place labels and icons greedily,
each at the first of its anchors whose box hits nothing placed before it. Translation (see
bench/baselines/README.md and maplibre_layout.mjs):

* a map of the canvas (plus a margin) in which every canvas point lies at its own screen pixel,
* one symbol per label, in priority order (``symbol-sort-key`` = rank): its text an inline image of
  exactly the label box (MapLibre shapes no font here), ``text-variable-anchor-offset`` = the problem's
  positions in its order, each placing the box at ``placement.offset`` from the mark (spec §6.1),
  padding 0,
* marks and obstacles as icons that are always drawn and block labels: every item's mark (circles: a
  disc of the mark's diameter; other marks: of half their bounding box's larger side), obstacle circles,
  and squares sampled from lines, rect and polygon areas and raster cells (emulation: MapLibre collides
  symbols only, not lines or fills),
* the label area: squares that cover the outside of the area up to the end of MapLibre's collision grid
  (emulation: MapLibre keeps labels within 100 px of the viewport, not inside it),
* reported box: MapLibre's collision box of each placed label. No leaders.

    python -m bench.baselines maplibre problem.json -o result.json
"""
from __future__ import annotations

from ..common.geom import Box, Circle
from . import node
from .results import build_result, timing
from .scene import Note, Scene, build_scene, choose_cell, polygon_points, sample_polyline

POINT_BUDGET = 60_000  # sampled obstacle squares; the step doubles until they fit


def version() -> str | None:
    return node.pkg_version("maplibre-gl")


def available() -> str | None:
    why = node.available(("maplibre-gl", "playwright-core"))
    if why:
        return why
    from shutil import which
    import os
    from pathlib import Path
    browsers = Path(os.environ.get("PLAYWRIGHT_BROWSERS_PATH") or Path.home() / ".cache" / "ms-playwright")
    if not os.environ.get("LA_CHROMIUM") and not any(browsers.glob("chromium*")) and which("node"):
        return ("no Chromium for playwright-core (npx --prefix bench/baselines playwright-core install "
                "chromium, or set LA_CHROMIUM)")
    return None


def _squares(scene: Scene) -> tuple[list[list[float]], float]:
    """Obstacle squares [x, y, side] sampled from lines, rects, polygons and raster cells, and the step."""
    obs = scene.obstacles
    width = max((w for _p, w, _c in obs.polylines), default=0.0)
    step = max(2.0, width)
    sq: list[list[float]] = []
    while True:
        sq = []
        for pts, w, _c in obs.polylines:
            s = max(step, w)
            sq += [[x, y, s] for x, y in sample_polyline(pts, step)]
        for x, y, w, h, _c in obs.rects:
            sq += [[px, py, step] for px, py in polygon_points([[(x, y), (x + w, y), (x + w, y + h), (x, y + h)]],
                                                               step)]
        for rings, _c in obs.polygons:
            sq += [[px, py, step] for px, py in polygon_points(rings, step)]
        if obs.masks:
            cell = max(step, choose_cell(obs.masks))
            sq += [[x0 + s / 2, y0 + s / 2, s] for m in obs.masks for x0, y0, s in m.cells(cell)]
        if len(sq) <= POINT_BUDGET or step >= 64.0:
            return sq, step
        step *= 2.0


def scene_json(scene: Scene) -> tuple[dict, list[Note]]:
    """The scene handed to maplibre_layout.mjs (canvas px) and the tool-specific notes."""
    labels = []
    other_marks = False
    for lab in scene.labels:
        if not isinstance(lab.shape, Circle):
            other_marks = True
        labels.append({"id": lab.id, "x": lab.x, "y": lab.y, "r": lab.mark_radius, "w": lab.w, "h": lab.h,
                       "offset": lab.offset})
    labeled = {lab.id for lab in scene.labels}
    circles = [[x, y, r] for x, y, r, _c in scene.obstacles.circles]
    for iid, shape in scene.marks:
        if iid in labeled:
            continue
        b = shape.bbox()
        circles.append([shape.cx, shape.cy, shape.r] if isinstance(shape, Circle)
                       else [b.cx, b.cy, 0.5 * max(b.w, b.h)])
    squares, step = _squares(scene)
    notes = [Note("emulation", "maplibre-label-box", "each label's text is an inline image of the label box "
                                                     "(MapLibre shapes no font here)"),
             Note("emulation", "maplibre-area", "the label area's outside is covered by blocking icons up to "
                                                "the end of MapLibre's collision grid"),
             Note("emulation", "maplibre-marks", "marks and obstacle circles are blocking icons, which MapLibre "
                                                 "collides by their bounding boxes")]
    if squares:
        notes.append(Note("emulation", "maplibre-points", f"{len(squares)} blocking squares sampled every {step:g} "
                                                          "px from lines, rect / polygon areas and raster cells "
                                                          "(MapLibre collides symbols only)"))
    if other_marks:
        notes.append(Note("emulation", "maplibre-marks-shape", "marks other than circles are discs of half their "
                                                               "bounding box's larger side"))
    a = scene.area
    return ({"width": scene.width, "height": scene.height, "area": [a.x0, a.y0, a.x1, a.y1],
             "positions": scene.positions, "labels": labels, "circles": circles, "squares": squares}, notes)


def solve(problem: dict, problem_path=None, options: dict | None = None) -> dict:
    """``options``: ``soft`` (``hard``: soft classes are blocking icons; ``ignore``: left out), ``repeat``
    (timed solves after a warm-up, in the page)."""
    scene = build_scene(problem, problem_path, soft=(options or {}).get("soft", "hard"))
    js, notes = scene_json(scene)
    out = node.run("maplibre_layout.mjs", {**js, **timing(options)}, "la-maplibre-")
    by_id = {lab.id: lab for lab in scene.labels}
    boxes = {}
    for e in out["labels"]:
        lab = by_id.get(e["id"])
        if lab is None:
            continue
        x0, y0, x1, y1 = (float(v) for v in e["box"])
        cx, cy = 0.5 * (x0 + x1), 0.5 * (y0 + y1)  # MapLibre's box is at most 1/4 px larger: centre the box
        boxes[lab.id] = Box(cx - lab.w / 2, cy - lab.h / 2, cx + lab.w / 2, cy + lab.h / 2)
    v = out.get("versions", {})
    return build_result(scene, boxes, {}, float(out.get("runtime_ms", 0.0)), f"maplibre/{v.get('maplibre-gl')}",
                        notes, out.get("runtime_runs"))
