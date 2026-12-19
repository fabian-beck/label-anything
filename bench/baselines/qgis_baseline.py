"""QGIS baseline: the labeling engine of QGIS (PAL), run headless through PyQGIS.

QGIS is a desktop GIS; its labeling engine places the labels of map layers. The adapter builds the map
the problem describes and reads the placed labels back from the rendering job (method:
bench/baselines/qgis_layout.py, bench/baselines/README.md). Translation:

* map units are canvas px; the map extent is the label area (canvas minus padding, or the region), so
  QGIS keeps labels inside it as it keeps labels inside the map,
* the labeled points: a point layer with a circle marker of each mark's diameter (other marks: a circle of
  half the larger side of their bounding box; emulation), labeled in QGIS's cartographic mode
  (``OrderedPositionsAroundPoint``) with the problem's position order; QGIS priority 9.9 for the first
  label of the priority order down to 0 for the last (linear in the rank: QGIS weighs priorities, it does
  not follow an order); the marks are obstacles of QGIS's highest factor (2),
* the obstacle classes: unlabeled points and obstacle circles as circle markers, polylines as lines
  (QGIS avoids the line, not its stroke), rects, polygons and raster classes (pixel runs) as polygons
  avoided whole; all label nothing and are obstacles of factor 2, which QGIS keeps hard for every label of
  priority below 10,
* the label box: QGIS measures text with Qt at whole px, ascent + descent, no padding. Each label gets
  the whole-px font size whose QGIS line height holds the box (from the problem's size up) and the letter
  spacing that makes its width the box's; the box lies on QGIS's baseline inside QGIS's rectangle,
* distance: per label the smallest at which its box keeps ``placement.offset`` from the mark above and
  below the point, given the visual margins of QGIS's cartographic mode,
* reported box: the problem's box where QGIS placed the label. QGIS draws no leaders here.

The script runs under the Python that has the ``qgis`` module: ``LA_QGIS_PYTHON``, else the first of
``python3.12`` and ``python3`` that imports it (Ubuntu 24.04: ``bench/baselines/install-qgis.sh``).

    python -m bench.baselines qgis problem.json -o result.json
"""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import tempfile
from pathlib import Path

from ..common import paths
from ..common.geom import Box, Circle
from .results import build_result, timing
from .scene import LabelItem, Note, Scene, build_scene

HERE = Path(__file__).resolve().parent
SCRIPT = HERE / "qgis_layout.py"
PINS = {"qgis": "3.34.4"}  # bench/baselines/install-qgis.sh (Ubuntu 24.04 package 3.34.4+dfsg-4build2)
TIMEOUT = 1800.0
_PYTHON: list | None = None
_VERSION: str | None = None


def _python() -> str | None:
    """The Python interpreter that imports ``qgis.core``."""
    global _PYTHON, _VERSION
    if _PYTHON is None:
        _PYTHON = [None]
        # the system Python last: actions/setup-python puts another python3 first on PATH
        cands = ([os.environ.get("LA_QGIS_PYTHON")] + [shutil.which(c) for c in ("python3.12", "python3")]
                 + ["/usr/bin/python3"])
        for c in cands:
            if not c:
                continue
            try:
                r = subprocess.run([c, "-c", "from qgis.core import Qgis; print(Qgis.version())"],
                                   capture_output=True, text=True, timeout=120,
                                   env={**os.environ, "QT_QPA_PLATFORM": "offscreen"})
            except (OSError, subprocess.SubprocessError):
                continue
            if r.returncode == 0 and r.stdout.strip():
                _PYTHON, _VERSION = [c], r.stdout.strip().splitlines()[-1].split("-")[0]
                break
    return _PYTHON[0]


def version() -> str | None:
    _python()
    return _VERSION


def available() -> str | None:
    if _python() is None:
        return ("no Python with the qgis module (Ubuntu 24.04: sudo bench/baselines/install-qgis.sh; "
                "elsewhere set LA_QGIS_PYTHON)")
    return None


def _baseline(lab: LabelItem) -> float | None:
    """The text's baseline below the box's top for a one-line text label (padding + the line's ink top,
    spec §5.2); None for other labels, which lie centred in QGIS's rectangle."""
    spec = lab.item.label
    lay = getattr(spec, "layout", None)
    if spec.kind != "text" or lay is None or len(lay.lines) != 1 or not lay.baselines:
        return None
    if "width" in spec.raw and "height" in spec.raw:  # measured by the host: no ink, no baseline known
        return None
    return spec.padding + lay.baselines[0]


def scene_json(scene: Scene) -> tuple[dict, list[Note]]:
    """The scene handed to qgis_layout.py (canvas px) and the tool-specific notes."""
    labels = []
    other_marks = False
    for lab in scene.labels:
        if not isinstance(lab.shape, Circle):
            other_marks = True
        labels.append({"id": lab.id, "x": lab.x, "y": lab.y, "r": lab.mark_radius, "w": lab.w, "h": lab.h,
                       "text": lab.text, "size": lab.font_size, "bold": lab.font_weight >= 550,
                       "baseline": _baseline(lab), "offset": lab.offset})
    obs = scene.obstacles
    labeled = {lab.id for lab in scene.labels}
    circles = [[x, y, r] for x, y, r, _c in obs.circles]
    for iid, shape in scene.marks:
        if iid in labeled:
            continue
        b = shape.bbox()
        circles.append([shape.cx, shape.cy, shape.r] if isinstance(shape, Circle)
                       else [b.cx, b.cy, 0.5 * max(b.w, b.h)])
    polygons = [[[[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]]] for x, y, w, h, _c in obs.rects]
    polygons += [[[list(p) for p in ring] for ring in rings] for rings, _c in obs.polygons]
    runs = 0
    for m in obs.masks:
        for x, y, w, h in m.runs():
            polygons.append([[[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]]])
            runs += 1
    notes = [Note("emulation", "qgis-priority", "QGIS priority 9.9 for the first label of the priority order "
                                                "down to 0 for the last, linear in the rank: QGIS weighs "
                                                "priorities against each other"),
             Note("emulation", "qgis-label-box", "QGIS's text rectangle (whole-px font metrics) has the box's "
                                                 "width and contains its height; the box lies on QGIS's "
                                                 "baseline"),
             Note("emulation", "qgis-distance", "per label the distance at which QGIS's cartographic mode keeps "
                                                "the box placement.offset from the mark above and below it; "
                                                "beside the mark the box keeps more")]
    if obs.polylines:
        notes.append(Note("emulation", "qgis-lines", "polylines are line obstacles: QGIS avoids the line, not "
                                                     "its stroke"))
    if obs.masks:
        notes.append(Note("emulation", "qgis-raster", f"raster classes as {runs} pixel-run polygons"))
    if other_marks:
        notes.append(Note("emulation", "qgis-marks", "marks other than circles are circle markers of half their "
                                                     "bounding box's larger side"))
    a = scene.area
    return ({"width": scene.width, "height": scene.height, "area": [a.x0, a.y0, a.x1, a.y1],
             "positions": scene.positions, "labels": labels,
             "obstacles": {"circles": circles,
                           "polylines": [[[list(p) for p in pts], w] for pts, w, _c in obs.polylines],
                           "polygons": polygons},
             "fonts": [str(paths.FONTS / "NotoSans-Regular.ttf"), str(paths.FONTS / "NotoSans-Bold.ttf")]},
            notes)


def solve(problem: dict, problem_path=None, options: dict | None = None) -> dict:
    """``options``: ``soft`` (``hard``: the soft classes are QGIS obstacles; ``ignore``: left out),
    ``repeat`` (timed solves after a warm-up, in the script's process)."""
    py = _python()
    if py is None:
        raise RuntimeError(available())
    scene = build_scene(problem, problem_path, soft=(options or {}).get("soft", "hard"))
    js, notes = scene_json(scene)
    with tempfile.TemporaryDirectory(prefix="la-qgis-") as d:
        sp, op = Path(d) / "scene.json", Path(d) / "out.json"
        sp.write_text(json.dumps({**js, **timing(options)}), encoding="utf-8")
        env = {**os.environ, "QT_QPA_PLATFORM": "offscreen", "XDG_RUNTIME_DIR": d}
        r = subprocess.run([py, str(SCRIPT), str(sp), str(op)], capture_output=True, text=True, timeout=TIMEOUT,
                           env=env)
        if r.returncode != 0:
            raise RuntimeError(f"qgis_layout.py failed ({r.returncode}): {r.stderr.strip()[-800:]}")
        out = json.loads(op.read_text(encoding="utf-8"))
    known = {lab.id for lab in scene.labels}
    boxes = {e["id"]: Box(*e["box"]) for e in out["labels"] if e["id"] in known}
    v = str(out.get("versions", {}).get("qgis", "")).split("-")[0]  # "3.34.4-Prizren"
    return build_result(scene, boxes, {}, float(out.get("runtime_ms", 0.0)), f"qgis/{v}", notes,
                        out.get("runtime_runs"))
