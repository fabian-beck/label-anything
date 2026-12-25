"""More hand-computed cases: own-mark policies, leaders, areas, canvas options, CLI, baselines."""
from __future__ import annotations

import json
import math
import subprocess
import sys

import jsonschema
import pytest

from bench.common import paths, spec
from bench.eval import evaluate
from bench.eval.tests.helpers import item, omitted, placed, problem, result
from bench.solvers import greedy, naive


def test_own_mark_partial_policy():
    # circle r=10 at (50,50); a 30x10 label covering the circle's right half-strip
    prob = problem([item("A", 50, 50, r=10)], avoid={"label": {"own_mark": "partial:0.5"}})
    m = evaluate(prob, result([placed("A", 50, 45, side="right")]))     # covers x in [50,60], |y-50|<=5
    covered = (5 * math.sqrt(100 - 25) + 100 * math.asin(0.5)) / (math.pi * 100)  # area fraction of strip
    assert covered < 0.5
    assert m["hard"]["own_mark"] == 0
    m = evaluate(prob, result([placed("A", 35, 38, w=30, h=24, side="right")]))  # most of the disc
    assert m["hard"]["own_mark"] == 1
    prob["avoid"]["label"]["own_mark"] = "ignore"
    assert evaluate(prob, result([placed("A", 35, 38, w=30, h=24)]))["hard"]["own_mark"] == 0


def test_leader_entering_its_own_label():
    prob = problem([item("A", 20, 50)])
    ok = {"points": [[22, 50], [60, 50]], "style": "straight", "port": [60, 50]}
    bad = {"points": [[22, 50], [80, 50]], "style": "straight", "port": [80, 50]}   # crosses into the box
    m = evaluate(prob, result([placed("A", 60, 45, side="distant", model="distant", leader=ok)]))
    assert m["hard"]["leader_own_label"] == 0
    m = evaluate(prob, result([placed("A", 60, 45, side="distant", model="distant", leader=bad)]))
    assert m["hard"]["leader_own_label"] == 1
    # the ambiguity of leadered labels is measured from the leader's first point
    assert m["ambiguity"]["rate"] == 0.0


def test_leader_through_other_item_when_hard():
    prob = problem([item("A", 20, 50), item("B", 50, 50, r=4)])
    L = {"points": [[22, 50], [90, 50]], "style": "straight", "port": [90, 50]}
    m = evaluate(prob, result([placed("A", 90, 45, side="distant", model="distant", leader=L), omitted("B")]))
    assert m["hard"]["leader_item"] == 1          # items are hard for leaders by default
    prob["avoid"] = {"leader": {"items": 2.0}}
    m = evaluate(prob, result([placed("A", 90, 45, side="distant", model="distant", leader=L), omitted("B")]))
    assert m["hard"]["leader_item"] == 0


def test_leader_clearance_from_marks():
    # B's edge is 4 px below the leader: within the default clearance (0.4 em = 4.8 px at 12 px)
    prob = problem([item("A", 20, 50), item("B", 50, 58, r=4)])
    L = {"points": [[22, 50], [90, 50]], "style": "straight", "port": [90, 50]}
    m = evaluate(prob, result([placed("A", 90, 45, side="distant", model="distant", leader=L), omitted("B")]))
    assert m["hard"]["leader_item"] == 1
    # whatever the margin
    prob["defaults"] = {"margin": 1.5}
    m = evaluate(prob, result([placed("A", 90, 45, side="distant", model="distant", leader=L), omitted("B")]))
    assert m["hard"]["leader_item"] == 1
    # 5 px are enough
    prob = problem([item("A", 20, 50), item("B", 50, 59, r=4)])
    m = evaluate(prob, result([placed("A", 90, 45, side="distant", model="distant", leader=L), omitted("B")]))
    assert m["hard"]["leader_item"] == 0
    # a mark covering the own anchor is no obstacle: no leader of A avoids it
    prob = problem([item("A", 20, 50), item("B", 24, 50, r=10)])
    m = evaluate(prob, result([placed("A", 90, 45, side="distant", model="distant", leader=L), omitted("B")]))
    assert m["hard"]["leader_item"] == 0


def test_leaders_near_and_parallel():
    # C's leader ends 2 px from A's leader: a near crossing; B starts next to A (exempt)
    prob = problem([item("A", 20, 50), item("B", 20, 57), item("C", 60, 90)])
    LA = {"points": [[22, 50], [120, 50]], "style": "straight", "port": [120, 50]}
    LB = {"points": [[22, 57], [100, 110]], "style": "straight", "port": [100, 110]}
    LC = {"points": [[60, 88], [60, 52]], "style": "straight", "port": [60, 52]}
    res = result([placed("A", 120, 45, side="distant", model="distant", leader=LA),
                  placed("B", 100, 110, side="distant", model="distant", leader=LB),
                  placed("C", 40, 30, side="distant", model="distant", leader=LC)])
    m = evaluate(prob, res)
    assert m["hard"]["leader_near"] == 1
    assert m["hard"]["examples"]["leader_near"] == [["A", "C"]]
    assert m["hard"]["leader_leader"] == 1          # C crosses B
    assert m["visual"]["near_crossings"]["count"] == 1
    # B leaves 7 px below A, 31 degrees apart: neither near nor parallel
    assert m["hard"]["leader_angle"] == 0
    LB["points"] = [[22, 57], [120, 60]]
    LB["port"] = [120, 60]
    m = evaluate(prob, result([placed("A", 120, 45, side="distant", model="distant", leader=LA),
                               placed("B", 120, 60, side="distant", model="distant", leader=LB)]))
    assert m["hard"]["leader_angle"] == 1
    assert m["visual"]["near_crossings"]["parallel"] == 1


def test_leader_order():
    from bench.common.geom import Box
    from bench.eval.visual import leader_order

    def right(x, y, dx, dy, w=30.0):   # a leader from (x, y) to the middle of its label's left edge
        return [(x, y), (x + dx, y + dy)], Box(x + dx, y + dy - 6, x + dx + w, y + dy + 6), 12.0

    # parallel, equally long, labels on one line
    column = [right(0, 20 * k, 20, 10) for k in range(5)]
    assert leader_order(column)["disorder"] == pytest.approx(0.0)
    # the same leaders on a diagonal: only the line is missing
    assert leader_order([right(9 * k, 20 * k, 20, 10) for k in range(5)])["disorder"] == pytest.approx(0.25)
    # a fan turns little by little
    fan = leader_order([right(0, 4 * k, 40, 8 * k) for k in range(-4, 5)])
    assert fan["aligned"] == 1.0 and fan["turn"] < 0.15
    # leaders at right angles to each other, one of each pair three times as long
    star = leader_order([right(5 * k, 0, *d) for k, d in enumerate([(20, 0), (0, 60), (-20, 0), (0, -60)])])
    assert star["turn"] == pytest.approx(1.0) and star["length"] == pytest.approx(2 / 3)
    # too few leaders to tell
    assert leader_order(column[:3]) is None


def test_leaders_starting_together():
    # B starts 3.6 px from A's start, nearest to A's segment 2 px further along: the start of
    # one leader does not count when the other starts within the clearance (spec §7)
    from bench.eval import visual as vis
    A = ([(22.0, 50.0), (120.0, 50.0)], [])
    B = ([(24.0, 53.0), (100.0, 90.0)], [])
    assert vis.leader_approach(A, B, 0.0) == pytest.approx(3.0)
    assert vis.leader_approach(A, B, 4.8) == pytest.approx(40.0)    # B's end, far below A
    prob = problem([item("A", 20, 50), item("B", 21, 55)])
    m = evaluate(prob, result([placed("A", 120, 45, side="distant", model="distant",
                                      leader={"points": A[0], "style": "straight", "port": [120, 50]}),
                               placed("B", 100, 90, side="distant", model="distant",
                                      leader={"points": B[0], "style": "straight", "port": [100, 90]})]))
    assert m["hard"]["leader_near"] == 0
    # B starts 5.5 px from A's start and 3.9 px from A's steep leader: near, unless both lead
    # to labels of columns, whose starts may be √2 clearances (6.8 px) apart
    prob = problem([item("A", 20, 50), item("B", 27.5, 52)])
    for model, near in (("distant", 1), ("fan", 0), ("boundary", 0)):
        m = evaluate(prob, result([placed("A", 52, 15, side=model, model=model,
                                          leader={"points": [[22, 50], [52, 20]], "style": "straight", "port": [52, 20]}),
                                   placed("B", 80, 40, side=model, model=model,
                                          leader={"points": [[27.5, 50], [80, 45]], "style": "straight", "port": [80, 45]})]))
        assert m["hard"]["leader_near"] == near, model


def test_near_crossings_do_not_depend_on_the_item_order():
    # B's straight leader ends 3 px below the first segment of A's elbow leader: a near
    # crossing whichever of the two comes first (the index once kept only the box of a
    # leader's last segment, and missed A when it was the later leader of the pair)
    ia, ib = item("A", 20, 50), item("B", 60, 90)
    pa = placed("A", 120, 10, side="distant", model="distant",
                leader={"points": [[22, 50], [120, 50], [120, 20]], "style": "elbow", "port": [120, 20]})
    pb = placed("B", 45, 20, side="distant", model="distant",
                leader={"points": [[60, 88], [60, 53]], "style": "straight", "port": [60, 53]})
    for items, placements in (([ia, ib], [pa, pb]), ([ib, ia], [pb, pa])):
        m = evaluate(problem(items, height=120), result(placements))
        assert m["hard"]["leader_near"] == 1
        assert m["visual"]["near_crossings"]["count"] == 1
        assert m["visual"]["near_crossings"]["min_px"] == pytest.approx(3.0)
    # the same with a straight leader that ends in an underline (its last segment): B ends
    # 2.7 px below the leader itself, far from the underline
    pa = placed("A", 90, 10, w=60, side="distant", model="distant",
                leader={"points": [[22, 50], [90, 20]], "style": "straight", "port": [90, 20],
                        "underline": [[90, 20], [150, 20]]})
    pb = placed("B", 41, 60, side="distant", model="distant",
                leader={"points": [[56, 88], [56, 38]], "style": "straight", "port": [56, 38]})
    ib = item("B", 56, 90)
    for items, placements in (([ia, ib], [pa, pb]), ([ib, ia], [pb, pa])):
        m = evaluate(problem(items, height=120), result(placements))
        assert m["visual"]["near_crossings"]["count"] == 1


def test_parallel_leaders_do_not_depend_on_the_item_order():
    # the leaders start 14 px apart, within 1 em of the larger font (20 px) but not of the
    # smaller (12 px): the pair counts whichever item comes first
    ia, ib = item("A", 20, 40), item("B", 20, 54)
    ia["label"]["font"] = {"size": 12}
    ib["label"]["font"] = {"size": 20}
    pa = placed("A", 120, 30, side="distant", model="distant",
                leader={"points": [[22, 40], [120, 40]], "style": "straight", "port": [120, 40]})
    pb = placed("B", 120, 54, side="distant", model="distant",
                leader={"points": [[22, 54], [120, 54]], "style": "straight", "port": [120, 54]})
    for items, placements in (([ia, ib], [pa, pb]), ([ib, ia], [pb, pa])):
        m = evaluate(problem(items, height=120), result(placements))
        assert m["hard"]["leader_angle"] == 1
        assert m["visual"]["near_crossings"]["parallel"] == 1


def test_fan_leaders_leave_crowded_marks():
    # A's leader leaves the crowd up and to the right; B's mark is 2.2 px from its start and
    # 1.7 px from the leader: a distant leader keeps the clearance, a fan or boundary leader
    # must only not cross a mark that close to its start (spec §7)
    L = {"points": [[22, 50], [90, 30]], "style": "straight", "port": [90, 30]}
    prob = problem([item("A", 20, 50), item("B", 25, 53)])
    for model, hard in (("distant", 1), ("fan", 0), ("boundary", 0)):
        m = evaluate(prob, result([placed("A", 90, 25, side=model, model=model, leader=L), omitted("B")]))
        assert m["hard"]["leader_item"] == hard, model
    # at 45° the leader passes B, 5.2 px from its start, at 2.2 px: that close holds up to √2
    # clearances (6.8 px)
    steep = {"points": [[22, 50], [52, 20]], "style": "straight", "port": [52, 20]}
    prob = problem([item("A", 20, 50), item("B", 28, 48.5, r=1)])
    for model, hard in (("distant", 1), ("fan", 0), ("boundary", 0)):
        m = evaluate(prob, result([placed("A", 52, 15, side=model, model=model, leader=steep), omitted("B")]))
        assert m["hard"]["leader_item"] == hard, model
    # ... but crossing it counts
    prob = problem([item("A", 20, 50), item("B", 25.5, 49)])
    m = evaluate(prob, result([placed("A", 90, 25, side="fan", model="fan", leader=L), omitted("B")]))
    assert m["hard"]["leader_item"] == 1
    # a mark covering a fan leader's start (not its anchor) is no obstacle of that leader
    prob = problem([item("A", 20, 50), item("B", 23.5, 50, r=1.6)])
    for model, hard in (("distant", 1), ("fan", 0), ("boundary", 0)):
        m = evaluate(prob, result([placed("A", 90, 25, side=model, model=model, leader=L), omitted("B")]))
        assert m["hard"]["leader_item"] == hard, model


def test_area_anchor_internal_label():
    sq = [[20, 20], [120, 20], [120, 80], [20, 80]]
    it = {"id": "R", "anchor": {"type": "area", "polygon": sq},
          "label": {"type": "text", "text": "R", "width": 30, "height": 10, "padding": 0}}
    prob = problem([it], width=200, height=100)
    m = evaluate(prob, result([placed("R", 55, 45, side="internal", model="internal")]))
    assert m["hard"]["total"] == 0
    assert m["shape"]["internal_eligible"] == 1 and m["shape"]["internal_rate"] == 1.0
    m = evaluate(prob, result([placed("R", 110, 45, side="internal", model="internal")]))
    assert m["hard"]["internal_outside"] == 1
    # omitted area item with room inside: the removal test finds the pole position
    m = evaluate(prob, result([omitted("R")]))
    assert m["priority"]["inversions"] == 1


def test_an_area_has_a_dot_only_where_it_does_not_show():
    from bench.common.model import load_problem

    def area(iid, x, size, **anchor):
        ring = [[x, 40], [x + size, 40], [x + size, 40 + size], [x, 40 + size]]
        return {"id": iid, "anchor": {"type": "area", "polygon": ring, **anchor},
                "label": {"type": "text", "text": iid, "width": 60, "height": 10, "padding": 0}}

    prob = problem([area("seen", 20, 20), area("tiny", 100, 3), area("given", 150, 20, dot={"shape": "circle", "r": 3})],
                   width=300, height=100)
    seen, tiny, given = load_problem(prob).items
    assert seen.mark is None and tiny.mark.r == 2 and given.mark.r == 3
    # over the edge of its area a label covers no mark of its own and has no gap to one
    m = evaluate(prob, result([placed("seen", 10, 45, w=60), omitted("tiny"), omitted("given")]))
    assert m["hard"]["total"] == 0 and m["shape"]["adjacent_n"] == 0
    # it has no place around a dot that is not drawn: beside it only the pole is tested
    m = evaluate(prob, result([omitted("seen"), omitted("tiny"), omitted("given")]))
    assert m["priority"]["inversion_examples"] == ["tiny", "given"]


def test_allow_outside_and_padding():
    prob = problem([item("A", 190, 50)])
    res = result([placed("A", 192, 40)])
    assert evaluate(prob, res)["hard"]["canvas_edge"] == 1
    prob["canvas"]["allow_outside"] = True
    assert evaluate(prob, res)["hard"]["canvas_edge"] == 0


def test_a_window_bounds_labels_by_its_region_alone():
    # canvas.overscan: the canvas is a window on a larger drawing (spec §2.3)
    prob = problem([item("A", 190, 50)])
    leader = {"points": [[192, 50], [205, 50]], "style": "straight", "port": [205, 50]}
    res = result([placed("A", 205, 45, side="distant", model="distant", leader=leader)])
    m = evaluate(prob, res)
    assert m["hard"]["canvas_edge"] == 1 and m["hard"]["leader_canvas"] == 1
    prob["canvas"]["overscan"] = 40
    m = evaluate(prob, res)
    assert m["hard"]["canvas_edge"] == 0 and m["hard"]["leader_canvas"] == 0
    # the drawing ends 10 px beyond the canvas: the label must stay inside it
    prob["canvas"]["region"] = [0, 0, prob["canvas"]["width"] + 10, prob["canvas"]["height"]]
    assert evaluate(prob, res)["hard"]["canvas_edge"] == 1


def test_generated_truth_is_equivalent_to_the_problem_layers():
    from bench.common.truth import complete_truth

    prob = problem([item("A", 5, 5), item("B", 15, 5)], width=300, height=200,
                   transform=[10, 0, 0, 10, 0, 0], y_axis="up",
                   obstacles={"vector": [
                       {"class": "pts", "points": [[6, 4], [14, 6]], "r": 3},
                       {"class": "walls", "polylines": [[[0, 9], [20, 9]]], "width": 2},
                       {"class": "blocks", "shapes": [{"shape": "rect", "w": 20, "h": 10, "x": 10, "y": 15}]}]},
                   avoid={"label": {"walls": "hard", "pts": 0.5, "blocks": "hard"}})
    res = naive.solve(prob)
    truth = complete_truth(prob)
    assert truth["includes_problem_vectors"] and set(truth["classes"]) == {"pts", "walls", "blocks"}
    assert truth["classes"]["pts"]["circles"][0] == [60.0, 160.0, 3.0]          # transformed + y flipped
    a, b = evaluate(prob, res), evaluate(prob, res, truth)
    assert a["hard"] == b["hard"] and a["coverage"] == b["coverage"]


def test_cli_roundtrip(tmp_path):
    prob = problem([item("A", 50, 50)])
    res = naive.solve(prob)
    pp, rp = tmp_path / "p.json", tmp_path / "r.json"
    pp.write_text(json.dumps(prob))
    rp.write_text(json.dumps(res))
    out = subprocess.run([sys.executable, "-m", "bench.eval", str(pp), str(rp), "--summary"],
                         capture_output=True, text=True, cwd=str(paths.REPO), check=True)
    s = json.loads(out.stdout)
    assert s["placed"] == 1 and s["hard_violations"] == 0


@pytest.mark.parametrize("solver", [naive.solve, greedy.solve])
def test_baseline_results_validate_against_the_schema(solver):
    prob = problem([
        item("A", 50, 50),
        {"id": "T", "anchor": {"type": "point", "x": 120, "y": 50},
         "label": {"type": "text", "text": "com.example.LongName", "wrap": {"max_width": "6em", "max_lines": 3}}},
        {"id": "C", "anchor": {"type": "point", "x": 160, "y": 70, "mark": {"shape": "rect", "w": 10, "h": 6}},
         "label": {"type": "composite", "gap": 2, "padding": 1,
                   "parts": [{"type": "icon", "width": 8, "height": 8, "padding": 0},
                             {"type": "text", "text": "Café", "padding": 0}]}},
        {"id": "Z", "anchor": {"type": "area", "polygon": [[10, 10], [60, 10], [60, 40], [10, 40]]},
         "label": {"type": "text", "text": "Zone"}},
    ], height=120)
    res = solver(prob)
    v = jsonschema.Draft202012Validator(spec.schema("result"))
    assert not list(v.iter_errors(res))
    m = evaluate(prob, res)
    assert m["result_check"]["schema_errors"] == []
    t = next(p for p in res["placements"] if p["id"] == "T")
    if t["placed"]:
        assert len(t["text"]["lines"]) >= 2          # wrapped at the package dots


def test_labels_across_contrast_borders():
    import base64

    # a black 10 x 10 raster at scale 0.1 (canvas x 0-100) on a white canvas of 200 x 100
    black = {"rgba": {"width": 10, "height": 10, "data": base64.b64encode(bytes([0, 0, 0, 255]) * 100).decode()},
             "scale": 0.1}
    prob = problem([item("A", 100, 50), item("B", 150, 50), item("C", 40, 50)], obstacles={"raster": black})
    res = result([placed("A", 85, 30), placed("B", 140, 30), placed("C", 25, 30)])
    c = evaluate(prob, res)["visual"]["contrast"]
    # A lies half on black, B on white only, C on black only
    assert (c["labels"], c["border"], c["examples"]) == (3, 1, ["A"])
    # a sliver of the other side is no border: B with 2 of its 30 px on black
    c = evaluate(prob, result([placed("B", 98, 30)]))["visual"]["contrast"]
    assert c["border"] == 0
    # a black canvas behind a black raster: no border anywhere
    prob["canvas"]["background"] = "#000000"
    assert evaluate(prob, res)["visual"]["contrast"]["border"] == 0
    # without rasters the metric is absent
    assert evaluate(problem([item("A", 100, 50)]), result([placed("A", 85, 30)]))["visual"]["contrast"] is None
