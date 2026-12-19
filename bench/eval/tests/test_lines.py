"""Turned labels and the labels of line anchors (spec §6.5, §6.5a): hard tests in the label's own
frame, the ``lines`` measures, and the baselines that label a line as a point."""
from __future__ import annotations

import math

import pytest

from bench.baselines.results import build_result
from bench.baselines.scene import build_scene
from bench.common.geom import Box, Circle, stroke_polygon, turn_point
from bench.common.model import load_problem
from bench.eval import evaluate
from bench.eval.tests.helpers import item, placed, problem, result
from bench.solvers import greedy, naive


def line(iid, points, w=60, h=14, width=1, **kw):
    it = {"id": iid, "anchor": {"type": "line", "points": points, "width": width},
          "label": {"type": "text", "text": iid, "width": w, "height": h, "padding": 0}}
    it.update(kw)
    return it


def along(iid, cx, cy, rot=0.0, w=60, h=14, side="top"):
    """A label of a line item along its line: the box before it is turned about (cx, cy)."""
    p = placed(iid, cx - w / 2, cy - h / 2, w, h, side=side, model="internal")
    if rot:
        p["rotation"] = rot
    return p


def _eval(prob, placements, **kw):
    return evaluate(prob, result(placements), removal_test=False, **kw)


def test_turn_point_is_clockwise_on_screen():
    assert turn_point((10, 0), (0, 0), 90) == pytest.approx((0, 10))
    c = Circle(10, 0, 2).turned((0, 0), 90)
    assert (c.cx, c.cy, c.r) == pytest.approx((0, 10, 2))


def test_stroke_polygon_is_the_line_with_its_width():
    s = stroke_polygon([(0, 0), (100, 0), (100, 50)], 4)
    assert s.contains((50, 1.9)) and not s.contains((50, 2.1))
    assert s.contains((101.9, 25)) and s.contains((100, 0))
    assert s.sdist((50, 10)) == pytest.approx(8.0)
    assert s.sdist_box(Box(20, 5, 80, 19)) == pytest.approx(3.0)
    # a hairline still has an outline
    assert stroke_polygon([(0, 0), (10, 0)], 0).contains((5, 0.2))


def test_a_line_item_has_no_mark_but_its_dot():
    prob = load_problem(problem([line("e", [[20, 50], [180, 50], [180, 90]])], height=120))
    it = prob.items[0]
    assert it.anchor_type == "line" and it.shape is None
    assert it.ref == pytest.approx((120, 50))          # halfway along the 200 px
    assert it.mark is it.dot and it.dot.r == 2
    assert it.line_length() == pytest.approx(200)
    assert it.line_project((100, 30)) == pytest.approx(80)
    assert it.line_at(170) == pytest.approx((180, 60))
    assert it.own_shape.contains((100, 50.4))


def test_a_label_along_a_slanted_line_is_tested_as_the_turned_box():
    # a 30° edge through (100, 60); its label above it, turned by 30°: the bounding box of the
    # label covers the edge and the node at the edge's side, the label does not
    c, s = math.cos(math.radians(30)), math.sin(math.radians(30))
    edge = [[100 - 80 * c, 60 - 80 * s], [100 + 80 * c, 60 + 80 * s]]
    # the label's center 8.5 px above the line (1.5 px clear of it), along the normal (s, -c)
    cx, cy = 100 + 8.5 * s, 60 - 8.5 * c
    node = item("n", 100 + 20 * c - 24 * s, 60 + 20 * s + 24 * c, r=4)   # 24 px below the line
    prob = problem([line("e", edge), node], height=140,
                   obstacles={"vector": [{"class": "lines", "polylines": [edge], "width": 1}]},
                   avoid={"label": {"lines": "hard"}})
    m = _eval(prob, [along("e", cx, cy, 30.0), placed("n", 150, 100, side="right")])
    assert m["hard"]["total"] == 0, m["hard"]
    assert m["coverage"]["lines"]["max"] == 0
    assert m["lines"] == {**m["lines"], "items": 1, "along": 1, "on": 0, "turned": 1, "off_line": 0, "over_line": 0}
    assert m["lines"]["angle_error_max_deg"] == pytest.approx(0, abs=1e-9)
    assert m["lines"]["middle_offset_mean"] == pytest.approx(0, abs=1e-9)
    assert m["summary"]["line_along_rate"] == 1.0
    # the same box upright lies across the line: on the hard class, and over its own line
    m = _eval(prob, [along("e", cx, cy, 0.0), placed("n", 150, 100, side="right")])
    assert m["hard"]["class:lines"] == 1 and m["hard"]["own_mark"] == 1
    assert m["lines"]["over_line"] == 1


def test_turned_labels_conflict_by_their_boxes_not_their_bounding_boxes():
    # two parallel labels at 45°, 20 px apart across: their bounding boxes overlap, they do not
    a = along("a", 80, 60, 45.0)
    d = 20 / math.sqrt(2)
    b = along("b", 80 + d, 60 - d, 45.0)
    prob = problem([line("a", [[20, 0], [140, 120]]), line("b", [[20 + d, -d], [140 + d, 120 - d]])], height=140,
                   canvas={"width": 200, "height": 140, "padding": 0})
    m = _eval(prob, [a, b])
    assert m["hard"]["label_label"] == 0
    assert m["association"]["spacing"]["nearest_p50_em"] == pytest.approx(6 / 12)   # 20 − 14 px apart
    # 10 px apart across they overlap by 4 px
    d = 10 / math.sqrt(2)
    m = _eval(prob, [a, along("b", 80 + d, 60 - d, 45.0)])
    assert m["hard"]["label_label"] == 1
    # a mark under the corner of the bounding box only is not covered; one under the label is
    for (x, y), hit in (((105, 40), 0), ((90, 70), 1)):
        prob2 = problem([line("a", [[20, 0], [140, 120]]), item("p", x, y, r=3)], height=140)
        m = _eval(prob2, [a])
        assert m["hard"]["label_item"] == hit, (x, y)
        assert m["association"]["points"]["covered"] == hit


def test_a_leader_through_a_turned_label_is_found_in_its_frame():
    a = along("a", 100, 60, 45.0)
    prob = problem([line("a", [[40, 0], [160, 120]]), item("p", 30, 100), item("q", 100, 110)], height=140)
    through = placed("p", 150, 20, side="distant", model="distant",
                     leader={"points": [[32, 98], [150, 30]], "style": "straight", "port": [150, 30]})
    m = _eval(prob, [a, through])
    assert m["hard"]["leader_label"] == 1
    # a leader across the corner of the bounding box only passes the label
    past = placed("q", 150, 100, side="distant", model="distant",
                  leader={"points": [[102, 110], [150, 105]], "style": "straight", "port": [150, 105]})
    assert _eval(prob, [a, past])["hard"]["leader_label"] == 0


def test_a_label_far_from_its_line_is_not_along_it():
    prob = problem([line("e", [[20, 80], [180, 80]])], height=120)
    m = _eval(prob, [along("e", 100, 30)])       # 43 px above the line: more than offset + height
    assert m["hard"]["internal_outside"] == 1 and m["lines"]["off_line"] == 1
    # on the line (side internal) is no conflict with the own mark
    m = _eval(prob, [along("e", 100, 80, side="internal")])
    assert m["hard"]["total"] == 0 and m["lines"]["on"] == 1
    # beside the dot: counted as such, and measured like the label of a point
    m = _eval(prob, [placed("e", 103, 64, 60, 14, side="top-right", model="adjacent")])
    assert (m["lines"]["along"], m["lines"]["beside_dot"], m["lines"]["along_rate"]) == (0, 1, 0.0)
    assert m["hard"]["total"] == 0
    # away from the middle
    m = _eval(prob, [along("e", 140, 71.5)])
    assert m["lines"]["middle_offset_mean"] == pytest.approx(0.5)


def test_a_turned_area_label_is_inside_its_area_as_drawn():
    # a strip at 30°: the label along it is inside, the same box upright is not
    c, s = math.cos(math.radians(30)), math.sin(math.radians(30))
    strip = [[100 + x * c - y * s, 60 + x * s + y * c] for x, y in ((-90, -12), (90, -12), (90, 12), (-90, 12))]
    prob = problem([{"id": "a", "anchor": {"type": "area", "polygon": strip},
                     "label": {"type": "text", "text": "a", "width": 60, "height": 14, "padding": 0}}], height=140)
    turned = along("a", 100, 60, 30.0, side="internal")
    assert _eval(prob, [turned])["hard"]["internal_outside"] == 0
    assert _eval(prob, [along("a", 100, 60, 0.0, side="internal")])["hard"]["internal_outside"] == 1


def test_an_omitted_line_item_is_untestable():
    prob = problem([line("e", [[20, 50], [180, 50]]), item("p", 100, 20)])
    m = evaluate(prob, result([{"id": "e", "placed": False, "reason": "omitted_by_priority"},
                               placed("p", 103, 5)]))
    assert m["priority"]["inversions"] == 0 and m["priority"]["removal_untestable"] == 1
    assert m["lines"]["placed"] == 0


def test_problems_without_lines_have_no_line_measures():
    m = _eval(problem([item("p", 100, 50)]), [placed("p", 103, 35)])
    assert m["lines"] is None and m["summary"]["line_along_rate"] is None


def test_baselines_label_a_line_as_the_point_halfway_along_it():
    prob = problem([line("e", [[20, 60], [180, 60]], w=30, h=10), item("p", 60, 30)], height=120)
    for solver in (naive, greedy):
        res = solver.solve(prob)
        p = next(q for q in res["placements"] if q["id"] == "e")
        assert p["placed"] and p["model"] == "adjacent"
        m = evaluate(prob, res)
        assert m["hard"]["total"] == 0 and m["lines"]["beside_dot"] == 1
    sc = build_scene(prob)
    lab = next(lb for lb in sc.labels if lb.item.id == "e")
    assert (lab.x, lab.y) == pytest.approx((100, 60)) and lab.shape.r == 2
    assert any(n.feature == "line-anchors" for n in sc.notes)
    res = build_result(sc, {"e": Box(103, 45, 133, 55), "p": Box(63, 15, 93, 25)}, {}, 1.0, "test")
    assert next(q for q in res["placements"] if q["id"] == "e")["model"] != "internal"
