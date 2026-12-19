"""The map labeling engines among the baselines: QGIS (PAL, through PyQGIS) and MapLibre GL JS (headless
Chromium).

The end-to-end tests place an isolated label, whose position each engine fixes exactly (its first
position), and then block that position with an obstacle, so a flipped axis, a wrong offset or an
obstacle that does not reach the tool shows up as a wrong box. They are skipped where the toolchain is
missing (bench/baselines/install-qgis.sh; npm ci and playwright-core's Chromium).
"""
from __future__ import annotations

import math

import pytest

from bench.baselines import BASELINES
from bench.baselines.scene import build_scene
from bench.common.geom import Box
from bench.eval.tests.helpers import problem

W, H, PAD = 240.0, 120.0, 4.0
X, Y, R = 120.0, 60.0, 3.0


def have(name: str) -> bool:
    return BASELINES[name].check() is None


def text_item(iid: str, x: float, y: float, text: str, r: float = R, **kw) -> dict:
    it = {"id": iid, "anchor": {"type": "point", "x": x, "y": y, "mark": {"shape": "circle", "r": r}},
          "label": {"type": "text", "text": text}}
    it.update(kw)
    return it


def one(text: str = "Ag", order=None, x: float = X, y: float = Y, **kw) -> dict:
    pl = {"position_order": order} if order else {}
    return problem([text_item("A", x, y, text)], width=W, height=H, padding=PAD, placement=pl, **kw)


def blocked_above(**kw) -> dict:
    """An obstacle circle right above the mark: it covers the "top" position."""
    return one(obstacles={"vector": [{"class": "points", "points": [[X, Y - R - 8.0]], "r": 3.0}]}, **kw)


def placed_box(res: dict) -> tuple[dict, Box]:
    (p,) = res["placements"]
    assert p["placed"], p
    return p, Box.from_dict(p["box"])


# ---------------------------------------------------------------------------
# QGIS
# ---------------------------------------------------------------------------
@pytest.mark.skipif(not have("qgis"), reason="no Python with the qgis module")
def test_qgis_isolated_label_takes_the_first_position():
    from bench.baselines import qgis_baseline as qg

    prob = one()                      # perceptual order: "top" first
    res = qg.solve(prob)
    p, b = placed_box(res)
    lab = build_scene(prob).labels[0]
    assert (b.w, b.h) == pytest.approx((lab.w, lab.h))
    assert b.cx == pytest.approx(X, abs=0.01)
    # above the mark at the problem's offset (QGIS's distance makes up for its visual margins)
    assert b.y1 == pytest.approx(Y - R - lab.offset, abs=0.01)
    assert p["anchor_side"] == "top" and p["leader"] is None
    assert res["stats"]["implementation"] == "qgis/" + qg.version()


@pytest.mark.skipif(not have("qgis"), reason="no Python with the qgis module")
def test_qgis_avoids_an_obstacle_point_and_keeps_the_order():
    from bench.baselines import qgis_baseline as qg

    prob = blocked_above()
    _p, b = placed_box(qg.solve(prob))
    # "right" is next: QGIS keeps more distance beside the mark than above it, never less than the offset
    assert b.x0 >= X + R + build_scene(prob).labels[0].offset - 0.01
    assert b.y0 < Y < b.y1


@pytest.mark.skipif(not have("qgis"), reason="no Python with the qgis module")
def test_qgis_keeps_labels_in_the_label_area():
    from bench.baselines import qgis_baseline as qg

    prob = one("Wide label text", order=["right"], x=W - PAD - 10.0)
    (p,) = qg.solve(prob)["placements"]
    assert not p["placed"]


# ---------------------------------------------------------------------------
# MapLibre GL JS
# ---------------------------------------------------------------------------
@pytest.mark.skipif(not have("maplibre"), reason="node / maplibre-gl / playwright-core / Chromium not installed")
def test_maplibre_isolated_label_takes_the_first_position():
    from bench.baselines import maplibre_baseline as ml

    prob = one()
    res = ml.solve(prob)
    p, b = placed_box(res)
    lab = build_scene(prob).labels[0]
    assert (b.w, b.h) == pytest.approx((lab.w, lab.h))
    # MapLibre's anchors lie on a grid of 1/16 px (the tile extent), its boxes within 1/4 px of the label box
    assert b.cx == pytest.approx(X, abs=0.1)
    assert b.y1 == pytest.approx(Y - R - lab.offset, abs=0.1)
    assert p["anchor_side"] == "top" and p["leader"] is None
    assert res["stats"]["implementation"] == "maplibre/" + ml.version()


@pytest.mark.skipif(not have("maplibre"), reason="node / maplibre-gl / playwright-core / Chromium not installed")
def test_maplibre_diagonal_at_the_corner_of_the_marks_box_and_obstacles():
    from bench.baselines import maplibre_baseline as ml

    prob = one(order=["top-right"])
    _p, b = placed_box(ml.solve(prob))
    o = build_scene(prob).labels[0].offset
    assert (b.x0, b.y1) == pytest.approx((X + R + o / math.sqrt(2), Y - R - o / math.sqrt(2)), abs=0.1)
    _p, b = placed_box(ml.solve(blocked_above()))
    assert b.x0 == pytest.approx(X + R + o, abs=0.1) and b.y0 < Y < b.y1   # "right", the next position


@pytest.mark.skipif(not have("maplibre"), reason="node / maplibre-gl / playwright-core / Chromium not installed")
def test_maplibre_keeps_labels_in_the_label_area():
    from bench.baselines import maplibre_baseline as ml

    (p,) = ml.solve(one("Wide label text", order=["right"], x=W - PAD - 10.0))["placements"]
    assert not p["placed"]


def test_maplibre_samples_lines_as_touching_squares():
    from bench.baselines import maplibre_baseline as ml

    prob = one(obstacles={"vector": [{"class": "lines", "polylines": [[[10, 100], [110, 100]]], "width": 0.8}]})
    sc = build_scene(prob)
    squares, step = ml._squares(sc)
    assert step == 2.0
    assert len(squares) == 51 and all(s == 2.0 for _x, _y, s in squares)   # every 2 px, both ends
    assert squares[0][:2] == [10.0, 100.0] and squares[-1][:2] == [110.0, 100.0]
