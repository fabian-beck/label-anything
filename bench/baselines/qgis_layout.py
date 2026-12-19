"""QGIS's labeling engine (PAL) on one benchmark scene, headless (PyQGIS).

    python3 bench/baselines/qgis_layout.py scene.json out.json

Runs under the Python that has the ``qgis`` module (Ubuntu: ``/usr/bin/python3.12`` with the package
``python3-qgis``), not under the benchmark's venv; ``bench/baselines/qgis_baseline.py`` writes scene.json and
reads out.json. Method (bench/baselines/README.md, section QGIS):

* map units are canvas px with y up (``map y = -canvas y``); the map extent is the label area, rendered at
  its size in px at 96 dpi, so one map unit is one output pixel; labels stay inside the map (no partial
  candidates);
* layer ``labels``: the labeled points with a circle marker of the mark's diameter, labeled in the
  cartographic mode (``OrderedPositionsAroundPoint``, placement engine version 2) with the problem's
  position order, distances from the symbol's bounds (``FromSymbolBounds``), data-defined priority 9.9
  (first) … 0 (last), linear in the rank; the marks are obstacles of factor 2;
* layers ``obstacle_points``, ``obstacle_lines``, ``obstacle_polygons``: label nothing and are obstacles
  (QGIS's "blocking" labeling) of factor 2. QGIS makes an obstacle hard for a label when the label's
  priority / 5 is below the obstacle's factor, so with priorities below 10 every obstacle is hard;
* text: QGIS measures with Qt at whole px (ascent + descent, no padding). Each label is drawn at the
  problem's font size rounded to whole px, raised until QGIS's line height holds the box, with the letter
  spacing that makes the text's advance the box width; so QGIS's rectangle has the box's width and
  contains its height. The box lies in the rectangle where QGIS draws the text: its baseline on QGIS's,
  kept inside the rectangle;
* distance: the cartographic mode moves labels above and below a point toward it by its visual margins
  (above: descent + 1 px; below: a quarter of the ascent), assuming the descent and the leading are
  empty. Each label's distance (data-defined) is the smallest at which its box keeps ``placement.offset``
  from the mark above and below; labels at the sides then keep more.

Output: the QGIS version, the solve times and per placed label its rectangle and box in canvas px.
"""
from __future__ import annotations

import json
import math
import os
import sys
import time

os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")
os.environ.setdefault("XDG_RUNTIME_DIR", "/tmp")

from qgis.core import (  # noqa: E402
    Qgis,
    QgsApplication,
    QgsFeature,
    QgsField,
    QgsFields,
    QgsFillSymbol,
    QgsGeometry,
    QgsLabelObstacleSettings,
    QgsLineSymbol,
    QgsMapRendererSequentialJob,
    QgsMapSettings,
    QgsMarkerSymbol,
    QgsPalLayerSettings,
    QgsPointXY,
    QgsProperty,
    QgsRectangle,
    QgsSingleSymbolRenderer,
    QgsTextFormat,
    QgsVectorLayer,
    QgsVectorLayerSimpleLabeling,
)
from qgis.PyQt.QtCore import QSize, QVariant  # noqa: E402
from qgis.PyQt.QtGui import QColor, QFont, QFontDatabase, QFontMetrics, QFontMetricsF  # noqa: E402

CODES = {"right": "R", "top-right": "TR", "top": "T", "top-left": "TL", "left": "L", "bottom-left": "BL",
         "bottom": "B", "bottom-right": "BR"}
PX = Qgis.RenderUnit.Pixels
FACTOR = 2.0        # obstacle factor: QGIS's highest weight (10 in the dialog)
TOP_PRIORITY = 9.9  # below 10, so that obstacles of factor 2 are hard for every label


def _layer(geom: str, name: str, fields: list[tuple[str, QVariant.Type]]) -> QgsVectorLayer:
    lyr = QgsVectorLayer(f"{geom}?crs=EPSG:3857", name, "memory")
    fs = QgsFields()
    for n, t in fields:
        fs.append(QgsField(n, t))
    lyr.dataProvider().addAttributes(fs)
    lyr.updateFields()
    return lyr


def _circle_renderer(size_field: str) -> QgsSingleSymbolRenderer:
    sym = QgsMarkerSymbol.createSimple({"name": "circle", "color": "0,0,0,255", "outline_style": "no"})
    sym.setSizeUnit(PX)
    sym.setDataDefinedSize(QgsProperty.fromField(size_field))
    return QgsSingleSymbolRenderer(sym)


def _blocking(lyr: QgsVectorLayer, polygon: bool = False) -> None:
    """Label nothing, be an obstacle of factor ``FACTOR`` (polygons: the whole polygon)."""
    b = QgsPalLayerSettings()
    b.drawLabels = False
    o = b.obstacleSettings()
    o.setIsObstacle(True)
    o.setFactor(FACTOR)
    if polygon:
        o.setType(QgsLabelObstacleSettings.PolygonWhole)
    b.setObstacleSettings(o)
    lyr.setLabeling(QgsVectorLayerSimpleLabeling(b))
    lyr.setLabelsEnabled(True)


class Metrics:
    """Qt's measure of the text at whole px, as QGIS takes it."""

    def __init__(self, family: str):
        self.family = family

    def font(self, px: int, bold: bool) -> QFont:
        f = QFont(self.family)
        f.setBold(bold)
        f.setPixelSize(px)
        return f

    def line(self, px: int, bold: bool) -> tuple[int, int]:
        fm = QFontMetrics(self.font(px, bold))
        return fm.ascent(), fm.descent()

    def advance(self, px: int, bold: bool, text: str) -> float:
        return QFontMetricsF(self.font(px, bold)).horizontalAdvance(text)


def bounds_half(c: float, r: float) -> float:
    """Half the size of QGIS's bounds of a circle marker of radius ``r`` at output pixel coordinate ``c``
    (along one axis): Qt's whole-pixel rectangle around the circle, the pixel grid shifted by half a pixel
    (measured: bench/baselines/README.md)."""
    return 0.5 * (math.ceil(c + 0.5 + r) - math.floor(c + 0.5 - r))


def fit(lab: dict, m: Metrics, py: float) -> dict:
    """QGIS's text for one label at output pixel row ``py``: whole-px size, letter spacing, the box's place
    in QGIS's rectangle and the distance."""
    bold, w, h, text = lab["bold"], lab["w"], lab["h"], lab["text"]
    px = max(1, int(math.floor(lab["size"] + 0.5)))
    asc, desc = m.line(px, bold)
    while asc + desc < h:
        px += 1
        asc, desc = m.line(px, bold)
    # letter spacing in Qt's steps of 1/64 px, rounded up: the rectangle is at least the box's width
    n = max(1, len(text.encode("utf-16-le")) // 2)  # Qt spaces UTF-16 units
    spacing = math.ceil((w - m.advance(px, bold, text)) * 64.0 / n - 1e-9) / 64.0
    H = asc + desc
    # the box's top below the rectangle's top: on QGIS's baseline, else centred; inside the rectangle
    top = asc - lab["baseline"] if lab.get("baseline") is not None else 0.5 * (H - h)
    top = min(max(top, 0.0), H - h)
    bottom = H - h - top
    # visual margins of the cartographic mode (QgsPalLayerSettings::registerFeatureWithDetails): labels
    # above the point sink by descent + 1 px, labels below rise by a quarter of the ascent
    above, below = 1.0 + desc, 0.25 * asc
    reach = bounds_half(py, lab["r"]) - lab["r"]  # how far QGIS's symbol bounds reach past the mark
    dist = lab["offset"] - reach + max(0.0, above - bottom, below - top)
    return {"px": px, "spacing": spacing, "H": H, "top": top, "dist": dist}


def build(sc: dict, m: Metrics):
    ax0, ay0, ax1, ay1 = sc["area"]
    n = len(sc["labels"])

    labels = _layer("Point", "labels", [("lid", QVariant.Int), ("txt", QVariant.String), ("d", QVariant.Double),
                                        ("prio", QVariant.Double), ("px", QVariant.Double),
                                        ("spacing", QVariant.Double), ("bold", QVariant.Bool),
                                        ("dist", QVariant.Double)])
    fits = []
    feats = []
    for k, lab in enumerate(sc["labels"]):
        ft = fit(lab, m, lab["y"] - ay0)
        fits.append(ft)
        f = QgsFeature(labels.fields())
        f.setGeometry(QgsGeometry.fromPointXY(QgsPointXY(lab["x"], -lab["y"])))
        prio = TOP_PRIORITY * (1.0 - k / (n - 1)) if n > 1 else TOP_PRIORITY
        f.setAttributes([k, lab["text"], 2.0 * lab["r"], prio, float(ft["px"]), ft["spacing"], bool(lab["bold"]),
                         ft["dist"]])
        feats.append(f)
    labels.dataProvider().addFeatures(feats)
    labels.setRenderer(_circle_renderer("d"))

    s = QgsPalLayerSettings()
    s.fieldName = "txt"
    s.placement = Qgis.LabelPlacement.OrderedPositionsAroundPoint
    s.offsetType = Qgis.LabelOffsetType.FromSymbolBounds
    s.distUnits = PX
    fmt = QgsTextFormat()
    fmt.setFont(QFont(m.family))
    fmt.setSizeUnit(PX)
    fmt.setSize(10.0)
    s.setFormat(fmt)
    order = ",".join(CODES[p] for p in sc["positions"] if p in CODES) or "R"
    props = s.dataDefinedProperties()
    # the position order is a data-defined property in QGIS 3.34's Python API
    props.setProperty(QgsPalLayerSettings.PredefinedPositionOrder, QgsProperty.fromValue(order))
    props.setProperty(QgsPalLayerSettings.Priority, QgsProperty.fromField("prio"))
    props.setProperty(QgsPalLayerSettings.Size, QgsProperty.fromField("px"))
    props.setProperty(QgsPalLayerSettings.FontLetterSpacing, QgsProperty.fromField("spacing"))
    props.setProperty(QgsPalLayerSettings.Bold, QgsProperty.fromField("bold"))
    props.setProperty(QgsPalLayerSettings.LabelDistance, QgsProperty.fromField("dist"))
    s.setDataDefinedProperties(props)
    obs = s.obstacleSettings()
    obs.setIsObstacle(True)
    obs.setFactor(FACTOR)
    s.setObstacleSettings(obs)
    labels.setLabeling(QgsVectorLayerSimpleLabeling(s))
    labels.setLabelsEnabled(True)
    layers = [labels]

    o = sc["obstacles"]
    if o.get("circles"):
        pts = _layer("Point", "obstacle_points", [("d", QVariant.Double)])
        fs = []
        for x, y, r in o["circles"]:
            f = QgsFeature(pts.fields())
            f.setGeometry(QgsGeometry.fromPointXY(QgsPointXY(x, -y)))
            f.setAttributes([2.0 * r])
            fs.append(f)
        pts.dataProvider().addFeatures(fs)
        pts.setRenderer(_circle_renderer("d"))
        _blocking(pts)
        layers.append(pts)
    if o.get("polylines"):
        ln = _layer("LineString", "obstacle_lines", [])
        fs = []
        for points, _width in o["polylines"]:
            f = QgsFeature(ln.fields())
            f.setGeometry(QgsGeometry.fromPolylineXY([QgsPointXY(x, -y) for x, y in points]))
            fs.append(f)
        ln.dataProvider().addFeatures(fs)
        sym = QgsLineSymbol.createSimple({"color": "0,0,0,255"})
        sym.setWidthUnit(PX)
        sym.setWidth(o["polylines"][0][1])
        ln.setRenderer(QgsSingleSymbolRenderer(sym))
        _blocking(ln)
        layers.append(ln)
    if o.get("polygons"):
        pg = _layer("Polygon", "obstacle_polygons", [])
        fs = []
        for rings in o["polygons"]:
            f = QgsFeature(pg.fields())
            f.setGeometry(QgsGeometry.fromPolygonXY([[QgsPointXY(x, -y) for x, y in ring] for ring in rings]))
            fs.append(f)
        pg.dataProvider().addFeatures(fs)
        pg.setRenderer(QgsSingleSymbolRenderer(QgsFillSymbol.createSimple({"color": "0,0,0,64",
                                                                           "outline_style": "no"})))
        _blocking(pg, polygon=True)
        layers.append(pg)

    ms = QgsMapSettings()
    ms.setLayers(layers)
    ms.setDestinationCrs(labels.crs())
    # whole output pixels, one per map unit: the extent is the label area's top-left part of whole px
    wpx, hpx = max(1, int(math.floor(ax1 - ax0 + 1e-6))), max(1, int(math.floor(ay1 - ay0 + 1e-6)))
    ms.setOutputSize(QSize(wpx, hpx))
    ms.setOutputDpi(96.0)
    ms.setExtent(QgsRectangle(ax0, -(ay0 + hpx), ax0 + wpx, -ay0))
    ms.setBackgroundColor(QColor(255, 255, 255))
    eng = ms.labelingEngineSettings()
    eng.setPlacementVersion(Qgis.LabelPlacementEngineVersion.Version2)  # the default of new projects
    eng.setFlag(Qgis.LabelingFlag.UsePartialCandidates, False)          # keep labels inside the map
    ms.setLabelingEngineSettings(eng)
    return ms, layers, fits  # the caller keeps the layers: the map settings hold weak references


def solve(ms: QgsMapSettings):
    t0 = time.perf_counter()
    job = QgsMapRendererSequentialJob(ms)
    job.start()
    job.waitForFinished()
    elapsed = (time.perf_counter() - t0) * 1000.0
    return job.takeLabelingResults(), elapsed


def main() -> int:
    scene_path, out_path = sys.argv[1:3]
    with open(scene_path, encoding="utf-8") as fh:
        sc = json.load(fh)
    app = QgsApplication([], False)
    app.initQgis()
    family = None
    for path in sc.get("fonts", []):
        fid = QFontDatabase.addApplicationFont(path)
        fams = QFontDatabase.applicationFontFamilies(fid) if fid >= 0 else []
        family = family or (fams[0] if fams else None)
    if family is None:
        raise SystemExit("qgis_layout.py: cannot load the font")
    ms, layers, fits = build(sc, Metrics(family))
    layer = layers[0]
    results, t = solve(ms)  # warm-up (and the result when not repeated)
    runs = []
    for _ in range(int(sc.get("repeat") or 0)):
        results, t = solve(ms)
        runs.append(t)
    lid = {f.id(): f["lid"] for f in layer.getFeatures()}
    out = []
    for lp in results.allLabels():
        if lp.layerID != layer.id() or lp.isUnplaced:
            continue
        k = lid[lp.featureId]
        lab, ft = sc["labels"][k], fits[k]
        r = lp.labelRect
        x0, y0, x1, y1 = r.xMinimum(), -r.yMaximum(), r.xMaximum(), -r.yMinimum()
        cx = 0.5 * (x0 + x1)
        out.append({"id": lab["id"], "rect": [x0, y0, x1, y1],
                    "box": [cx - 0.5 * lab["w"], y0 + ft["top"], cx + 0.5 * lab["w"], y0 + ft["top"] + lab["h"]]})
    with open(out_path, "w", encoding="utf-8") as fh:
        json.dump({"versions": {"qgis": Qgis.version(), "python": sys.version.split()[0]}, "runtime_ms": t,
                   "runtime_runs": runs or [t], "labels": out}, fh)
    app.exitQgis()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
