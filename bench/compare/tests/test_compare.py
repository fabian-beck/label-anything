"""The public comparison (bench/compare): its problems are the task every tool supports, its measures come from the
evaluator, a run becomes the Comparison page's fragments."""
from __future__ import annotations

import math
import os
import re
import stat
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

import pytest

from bench.common import paths
from bench.common.jsonio import read_json, write_json
from bench.common.text import font
from bench.compare import page, problems, run
from bench.eval import evaluate
from bench.eval.tests.helpers import item, omitted, placed, problem, result


# ---------------------------------------------------------------------------
# problems
# ---------------------------------------------------------------------------
@pytest.fixture(scope="module")
def built(tmp_path_factory) -> Path:
    root = tmp_path_factory.mktemp("compare")
    try:
        n = problems.build(root)
    except (FileNotFoundError, SystemExit) as e:  # the data is fetched by `python -m bench.scenarios fetch`
        pytest.skip(f"scenario data not fetched: {e}")
    assert n == 12
    return root


def test_problems_are_the_task_every_tool_supports(built):
    from bench import validate_problems

    assert validate_problems.main(["--root", str(built), "--quiet"]) == 0  # valid against problem.v1
    found = run.discover(built)
    # by group, and in each from a few labels among few points to many in a crowd
    assert [p["name"] for p in found] == ["gapminder-2005", "income-beeswarm", "metrics-30", "metrics-100",
                                          "volcano-50", "movies-umap-50", "life-expectancy-62", "phillips-curve",
                                          "airports-world-100", "airports-europe-100", "lesmis", "flare-imports"]
    for p in found:
        pr = read_json(p["problem"])
        # nothing but data and the two settings that fix the task: no preset, no tuning
        assert set(pr) <= {"version", "canvas", "defaults", "items", "obstacles", "placement", "degrade"}, p["name"]
        assert pr["placement"] == {"internal": "never"}
        assert pr["degrade"] == ["distant", "distant:2", "evict_lower", "omit"]  # every label keeps its size
        assert set(pr["defaults"]) == {"font"} and set(pr["defaults"]["font"]) == {"size"}
        assert len(pr["items"]) == p["n_items"]
        prios = []
        for it in pr["items"]:
            assert it["anchor"]["type"] == "point" and it["anchor"]["mark"]["shape"] == "circle"
            assert set(it["label"]) == {"type", "text"} and it["label"]["type"] == "text"
            assert "\n" not in it["label"]["text"] and "priority" in it
            prios.append(it["priority"])
        assert len(set(prios)) > 1
        layers = (pr.get("obstacles") or {}).get("vector", [])
        assert {layer["class"] for layer in layers} <= {"points", "lines"}
        assert set(pr.get("obstacles") or {}) <= {"vector"}  # no image is told to any tool
        assert p["truth"].exists() and p["background_svg"].exists()


def test_phillips_curve_names_every_year_on_its_path(built):
    # BLS's annual unemployment rate against the change of the annual mean CPI-U, 1948-2024, every year named; the
    # path joins the points in the order of the years and is the one obstacle
    rows = problems.phillips_table()
    assert [r["year"] for r in rows] == list(range(1948, 2025))
    by = {r["year"]: r for r in rows}
    assert (by[1982]["unemployment"], by[2020]["unemployment"]) == (9.7, 8.1)
    assert round(by[1980]["inflation"], 1) == 13.5 and round(by[2009]["inflation"], 1) == -0.4
    pr = read_json(built / "charts" / "phillips-curve.json")
    assert sorted(it["label"]["text"] for it in pr["items"]) == [str(y) for y in range(1948, 2025)]
    (path,) = pr["obstacles"]["vector"]
    (line,) = path["polylines"]
    at = {it["id"]: [it["anchor"]["x"], it["anchor"]["y"]] for it in pr["items"]}
    assert path["class"] == "lines" and line == [at[str(y)] for y in range(1948, 2025)]
    prios = [it["priority"] for it in pr["items"]]
    assert prios == sorted(prios, reverse=True) and pr["items"][0]["id"] == "1980"  # the most isolated year first


# ---------------------------------------------------------------------------
# measures
# ---------------------------------------------------------------------------
def test_every_point_has_one_outcome():
    # A and B overlap: the less important B is lost to the conflict; C is not drawn; D stands nearer to B's mark
    # (27 px) than to its own (102 px): a reader takes it for B's label
    pr = problem([item("A", 50, 50, priority=3), item("B", 100, 50, priority=2), item("C", 150, 20, priority=1),
                  item("D", 20, 80, priority=0)],
                 obstacles={"vector": [{"class": "points", "r": 2, "points": [[120, 80]]}]})
    res = result([placed("A", 54, 38), placed("B", 66, 38), omitted("C"), placed("D", 124, 68)])
    m = run.measures(evaluate(pr, res, None, obstacle_cover=True))
    assert (m["total"], m["placed"]) == (4, 3)
    assert m["counts"] == {"readable": 1, "ambiguous": 1, "in_conflict": 1, "unlabeled": 1}
    shares = [m[k] for k in ("readable_rate", "ambiguous", "in_conflict", "unlabeled")]
    assert shares == [0.25] * 4 and sum(shares) == 1  # an ambiguous label is not a readable one
    # quality only: how a method gets there (distances, leaders) is not a measure
    assert set(m) == {"total", "placed", "counts", "readable_rate", "ambiguous", "in_conflict", "unlabeled",
                      "covered"}
    # an ambiguous label costs no other label its place: A, drawn nearer to B's mark than to its own, is not
    # readable, so the less important B that it overlaps stays readable
    pr2 = problem([item("A", 150, 80, priority=3), item("B", 100, 50, priority=2)],
                  obstacles={"vector": [{"class": "points", "r": 2, "points": [[50, 50]]}]})
    m2 = run.measures(evaluate(pr2, result([placed("A", 54, 38), placed("B", 66, 38)]), None, obstacle_cover=True))
    assert m2["counts"] == {"readable": 1, "ambiguous": 1, "in_conflict": 0, "unlabeled": 0}
    # the images mark what the measures count, not the regression suite's thresholds: D with B's mark
    marks = run.shown(evaluate(pr, res, None, marks=True)["marks"])
    assert [(a["label"], a["point"]) for a in marks["ambiguous"]] == [("D", [100, 50])]
    assert marks["close"] == [] == marks["tight_leaders"]
    # an unlabeled point has no label to be mistaken for: D beside the one at (120, 80), and no labeled point
    # nearer than its own, is readable and marked as nothing
    pr3 = problem([item("D", 20, 80)], obstacles={"vector": [{"class": "points", "r": 2, "points": [[120, 80]]}]})
    m3 = evaluate(pr3, result([placed("D", 124, 68)]), None, obstacle_cover=True, marks=True)
    assert run.measures(m3)["counts"] == {"readable": 1, "ambiguous": 0, "in_conflict": 0, "unlabeled": 0}
    assert m3["association"]["clarity"]["misattributed"] == 1 and run.shown(m3["marks"])["ambiguous"] == []
    assert run.shown({"ambiguous": [{"label": "X", "level": "unclear"}], "close": [[0, 0, 1, 1]],
                      "outcome": {"ambiguous": ["X"], "conflict": []}})["ambiguous"] == []
    # nothing drawn
    none = run.measures(evaluate(pr, result([omitted(i) for i in "ABCD"]), None, obstacle_cover=True))
    assert (none["readable_rate"], none["unlabeled"], none["covered"]) == (0, 1, 0)


def test_the_images_mark_each_label_as_its_outcome_counts():
    # A and B overlap: the less important B is lost, A stays readable. C lies over the mark of F (whose label is
    # not drawn) and is nearer to E's mark than to its own: a conflict of its own, which counts before ambiguity.
    # D is nearer to E's mark than to its own and overlaps E's label: ambiguous, and so removed before it could
    # cost E its place. A's label covers an unlabeled point
    pr = problem([item("A", 50, 50, priority=5), item("B", 100, 50, priority=4), item("C", 20, 130, priority=3),
                  item("D", 20, 20, priority=1), item("E", 150, 120, priority=2), item("F", 215, 65, priority=0)],
                 width=300, height=150, obstacles={"vector": [{"class": "points", "r": 2, "points": [[80, 43]]}]})
    res = result([placed("A", 54, 38), placed("B", 66, 38), placed("C", 200, 60), placed("D", 170, 112),
                  placed("E", 154, 108), omitted("F")])
    m = evaluate(pr, res, None, marks=True, obstacle_cover=True)
    assert m["outcome"] == {"readable": 2, "ambiguous": 1, "conflict": 2, "omitted": 1}
    raw = m["marks"]
    # the regression suite marks every label in a conflict and every misattributed one
    assert raw["labels"] == ["A", "B", "C", "D", "E"] and len(raw["overlaps"]) == 2
    assert [a["label"] for a in raw["ambiguous"]] == ["C", "D"]
    assert raw["outcome"] == {"ambiguous": ["D"], "conflict": ["B", "C"]}
    assert raw["overlap_labels"] == [["A", "B"], ["D", "E"]]
    # the comparison marks each label as the outcome counts it: outlined in red only the lost B and C, in orange
    # only D; the overlap that costs B its place, not the one of the ambiguous D; F's mark under C in red, the
    # unlabeled point under A in teal
    marks = run.shown(raw)
    assert marks["labels"] == ["B", "C"] and marks["leaders"] == []
    assert [(a["label"], a["point"]) for a in marks["ambiguous"]] == [("D", [150, 120])]
    assert marks["overlaps"] == [[66, 38, 84, 48]] and marks["crossings"] == []
    assert [c["point"] for c in marks["over_marks"]] == [[215, 65]]
    assert [c["point"] for c in marks["covered"]] == [[80, 43]]
    counted = m["outcome"]
    assert (len(marks["labels"]), len(marks["ambiguous"])) == (counted["conflict"], counted["ambiguous"])


def test_lost_leaders_and_their_crossings_are_marked():
    # the leaders of A and B cross: the less important B is lost (outlined, its leader red, a dot where they
    # cross), A keeps its leader unmarked
    pr = problem([item("A", 40, 80, priority=2), item("B", 120, 80, priority=1)], width=300, height=150)
    res = result([placed("A", 130, 20, leader={"points": [[40, 80], [130, 30]]}, model="distant"),
                  placed("B", 20, 20, leader={"points": [[120, 80], [50, 30]]}, model="distant")])
    m = evaluate(pr, res, None, marks=True)
    assert m["outcome"] == {"readable": 1, "ambiguous": 0, "conflict": 1, "omitted": 0}
    assert m["marks"]["leaders"] == ["A", "B"] and m["marks"]["crossing_labels"] == [["A", "B"]]
    marks = run.shown(m["marks"])
    assert marks["labels"] == ["B"] == marks["leaders"] and len(marks["crossings"]) == 1


def test_covered_is_the_share_of_the_obstacle_area_under_labels():
    # the labels of A (x 54..84, y 20..30) and B (x 64..94, y 22..32) overlap; under them: two points at the same
    # place, each half under A; one point under both labels, covered once; one point in the open
    points = {"class": "points", "r": 2, "points": [[60, 30], [60, 30], [70, 26], [150, 80]]}
    edge = {"class": "lines", "polylines": [[[20, 25], [120, 25]]], "width": 1}  # 40 of 100 px under the labels
    res = result([placed("A", 54, 20), placed("B", 64, 22)])

    def covered(*layers):
        pr = problem([item("A", 50, 50), item("B", 60, 50)], obstacles={"vector": list(layers)})
        return run.measures(evaluate(pr, res, None, obstacle_cover=True))["covered"]

    assert covered(points) == pytest.approx((0.5 + 0.5 + 1.0 + 0.0) / 4, abs=0.01)
    assert covered(edge) == pytest.approx(0.4)
    # one reference for every kind of obstacle, its area: a point's mark, an edge's length x width
    dots, line = 4 * math.pi * 2 ** 2, 100 * 1
    assert covered(points, edge) == pytest.approx((0.5 * dots + 0.4 * line) / (dots + line), abs=0.01)
    big = {"class": "points", "r": 10, "points": [[150, 80]]}  # a large mark in the open weighs by its area
    assert covered(points, big) == pytest.approx(0.5 * dots / (dots + math.pi * 10 ** 2), abs=0.01)
    # a method that draws fewer labels covers less: the measure is read next to the readable labels
    pr = problem([item("A", 50, 50), item("B", 60, 50)], obstacles={"vector": [points]})
    fewer = run.measures(evaluate(pr, result([placed("B", 64, 22), omitted("A")]), None, obstacle_cover=True))
    assert fewer["covered"] == pytest.approx(0.25, abs=0.01) and fewer["unlabeled"] == 0.5


def test_umap_keeps_groups_apart_and_repeats_itself():
    import numpy as np

    from bench.common.umap import umap

    rng = np.random.default_rng(3)
    x = np.vstack([rng.normal(0.0, 1.0, (60, 5)), rng.normal(8.0, 1.0, (60, 5))])  # two groups in 5-D
    y = umap(x, k=10, epochs=200, seed=1)
    assert y.shape == (120, 2) and np.array_equal(y, umap(x, k=10, epochs=200, seed=1))
    a, b = y[:60], y[60:]
    within = np.median([np.linalg.norm(p - q) for g in (a, b) for p in g for q in g])
    between = min(np.linalg.norm(p - q) for p in a for q in b)
    assert between > within  # each group stays together, apart from the other


def test_an_empty_corner_of_a_label_covers_nothing():
    # B's label "Paris" over "a", 10 px, in the box its ink fills (x 102..125.2, y 30..49.5): the text leaves the
    # lower right corner of the box empty, below "Paris" and right of "a"
    f = font(400)
    top, _ = f.ink("Paris", 10)
    _, bottom = f.ink("a", 10)
    t = {"lines": ["Paris", "a"], "used": "original", "baseline_offsets": [top, top + 12], "x_offsets": [0.0, 0.0],
         "font_size": 10}
    res = result([placed("B", 102, 30, w=max(f.width("Paris", 10), f.width("a", 10)), h=top + 12 + bottom,
                         side="bottom-right", text=t)])

    def measured(layer):
        pr = problem([item("B", 100, 20)], height=120, padding=0, obstacles={"vector": [layer]})
        m = evaluate(pr, res, None, marks=True, removal_test=False, obstacle_cover=True)
        return run.measures(m)["covered"], m["marks"]["covered"]

    # a point and an edge in that corner, inside the box: not covered, no ring
    assert measured({"class": "points", "r": 1.5, "points": [[123, 47.5]]}) == (0, [])
    assert measured({"class": "lines", "polylines": [[[119, 52], [128, 43]]], "width": 1})[0] == 0
    # under "Paris": covered, the point hidden; the edge for the width of the text (23.2 of 50 px)
    covered, rings = measured({"class": "points", "r": 1.5, "points": [[110, 34]]})
    assert covered == pytest.approx(1, abs=0.01) and [r["hidden"] for r in rings] == [True]
    assert measured({"class": "lines", "polylines": [[[90, 34], [140, 34]]], "width": 1})[0] == pytest.approx(
        23.16 / 50, abs=0.01)


# ---------------------------------------------------------------------------
# a run and its page
# ---------------------------------------------------------------------------
def _tiny(root: Path) -> Path:
    d = root / "charts"
    pr = problem([item("A", 50, 50, priority=3), item("B", 120, 50, priority=2), item("C", 160, 70, priority=1)],
                 obstacles={"vector": [{"class": "points", "r": 2, "points": [[80, 20], [30, 80]]}]})
    write_json(d / "tiny.json", pr)
    write_json(d / "scenario.json", {"scenario": "charts", "title": "Charts", "configs": [
        {"name": "tiny", "quick": True, "n_items": 3, "kind": "scatterplot", "title": "Tiny & small",
         "description": "Three points.", "files": {"problem": "tiny.json"}}]})
    return root


def _engine(tmp: Path) -> Path:
    """A stand-in for the engine's CLI: ``place PROBLEM -o RESULT --warmup 1`` solved by the greedy reference."""
    if os.name == "nt":
        exe = tmp / "engine.cmd"
        exe.write_text(f'@"{sys.executable}" -m bench.solvers.greedy "%~2" -o "%~4"\n', encoding="utf-8")
        return exe
    exe = tmp / "engine"
    exe.write_text(f'#!/bin/sh\ncd "{paths.REPO}" && exec "{sys.executable}" -m bench.solvers.greedy "$2" -o "$4"\n',
                   encoding="utf-8")
    exe.chmod(exe.stat().st_mode | stat.S_IXUSR)
    return exe


def test_run_and_page(tmp_path, monkeypatch):
    monkeypatch.chdir(paths.REPO)
    for k in run.THREADS:  # the run sets them for its children; the test session keeps its own
        monkeypatch.setenv(k, os.environ.get(k, ""))
    root, out = _tiny(tmp_path / "problems"), tmp_path / "out"
    # a second method that needs no installed tool: the regression suite's built-in greedy solver
    monkeypatch.setattr(run, "METHODS", ("rust", "greedy"))
    assert run.main(["--problems", str(root), "--out", str(out), "--engine", str(_engine(tmp_path)),
                     "--only", "rust", "--only", "greedy", "--runs", "2"]) == 0
    assert all(os.environ[k] == "1" for k in run.THREADS)
    rep = read_json(out / "results.json")
    assert rep["methods"] == ["rust", "greedy"] and rep["missing"] == {} and rep["runs"] == 2
    (p,) = rep["problems"]
    assert (p["name"], p["points"], p["lines"], p["group_title"]) == ("tiny", 2, 0, "Charts")
    for r in rep["results"]:
        assert r["measures"]["counts"]["readable"] == 3 and r["measures"]["in_conflict"] == 0
        assert len(r["time_ms"]["runs"]) == 2 and r["time_ms"]["warmup"] and r["time_ms"]["median"] >= 0
        assert (out / r["image"]["img"]).is_file() and (out / r["result"]).is_file()
    pg = read_json(out / "page.json")
    assert pg["format"] == 1 and set(pg["slots"]) == set(page.SLOTS) and pg["css"] and pg["js"]
    assert sorted(pg["files"]) == sorted(r["image"]["img"] for r in rep["results"])
    assert "Tiny &amp; small" in pg["slots"]["problems"] and "Label Anything" in pg["slots"]["summary"]
    assert "id='bench-tiny'" in pg["slots"]["problems"]
    # the home page's summary: one sentence inside a paragraph, no block
    assert pg["slots"]["teaser"] == ("<span class='la-bench-teaser'>100% of its labels stay readable; with the other "
                                     "tool, 100%.</span>")
    # every drawing can hide the marks of issues by its address
    for r in rep["results"]:
        svg = (out / r["image"]["img"]).read_text(encoding="utf-8")
        assert 'id="hide-acno"' in svg and 'class="unplaced i-n"' in svg
    # a method that is not installed is left out and named
    assert run.main(["--problems", str(root), "--out", str(out), "--only", "rust", "--only", "greedy"]) == 0
    rep = read_json(out / "results.json")
    assert rep["methods"] == ["greedy"] and "rust" in rep["missing"]
    assert "Label Anything (Rust) is not in this run" in read_json(out / "page.json")["slots"]["limits"]
    with pytest.raises(SystemExit):
        run.main(["--problems", str(root), "--out", str(out), "--only", "rust", "--require-tools"])


def _report(readable: dict[str, dict[str, float]], skipped=()) -> dict:
    methods = list(readable)
    names = list(next(iter(readable.values())))
    results = []
    for m in methods:
        for p in names:
            if (m, p) in skipped:
                results.append({"method": m, "group": "charts", "problem": p, "skipped": "cannot"})
                continue
            results.append({"method": m, "group": "charts", "problem": p, "image": {"img": f"img/{m}/{p}.svg"},
                            "time_ms": {"median": 5.0 if m == "rust" else 50.0, "runs": [5.0], "warmup": True},
                            "measures": {"total": 10, "placed": 10,
                                         "counts": {"readable": round(readable[m][p] * 10), "ambiguous": 0,
                                                    "in_conflict": 10 - round(readable[m][p] * 10), "unlabeled": 0},
                                         "readable_rate": readable[m][p], "ambiguous": 0.0,
                                         "in_conflict": 1 - readable[m][p], "unlabeled": 0.0, "covered": 0.01}})
    return {"generated_at": "2026-01-01 00:00:00", "commit": "abc1234", "methods": methods, "missing": {},
            "versions": {}, "runs": 5, "results": results,
            "problems": [{"group": "charts", "group_title": "Charts", "name": p, "title": p.upper(), "kind": "chart",
                          "description": "", "n_items": 10, "canvas": {"width": 100, "height": 100}, "points": 0,
                          "lines": 0} for p in names]}


def test_summary_averages_problem_medians():
    report = _report({"rust": {"a": 1.0, "b": 1.0, "c": 1.0}})
    for row, ms in zip(report["results"], (1, 2, 27)):
        row["time_ms"] = {"median": ms, "runs": [ms, ms, ms, ms, 1000], "warmup": True}
    summary = page.Run(report)
    assert summary.aggregate("rust")["time_ms"] == 10
    assert "arithmetic mean" in page.summary_html(summary)


def test_long_warmup_is_excluded(tmp_path):
    class Solver:
        kind = "python"
        calls = 0

        def solve(self, *_):
            self.calls += 1
            return {"stats": {"runtime_ms": 3000 + self.calls}}, 0

    solver = Solver()
    _, timing = run.solve_timed(solver, {}, tmp_path, tmp_path, 5, 60)
    assert solver.calls == 6
    assert timing == {"median": 3004, "runs": [3002, 3003, 3004, 3005, 3006], "warmup": True}


def test_incomplete_script_timings_rejected(tmp_path):
    class Solver:
        kind = "baseline"
        name = "ggrepel"
        soft = "hard"

        def solve(self, problem, path, res_path, timeout, options):
            assert options == {"soft": "hard", "repeat": 5}
            return {"stats": {"runtime_ms": 5000, "runtime_runs": [5000]}}, 0

    solver = Solver()
    solver.baseline = solver
    with pytest.raises(ValueError, match="expected 5 solve times"):
        run.solve_timed(solver, {}, tmp_path, tmp_path, 5, 60)


def test_a_tool_that_avoids_obstacles_is_two_methods(tmp_path):
    from bench.baselines import BASELINES

    # the tools told the unlabeled points and edges, each avoiding them and ignoring them; the others once
    assert set(run.OBSTACLE_TOOLS) == {t for t, b in BASELINES.items() if b.uses_obstacles}
    assert set(run.TOOLS) == set(BASELINES)
    others = [m for m in run.METHODS if m not in page.ENGINES]
    assert others == [m for t in run.TOOLS for m in ((t, t + "-ignore") if t in run.OBSTACLE_TOOLS else (t,))]
    assert [(run.tool(m), run.soft(m)) for m in ("textalloc", "textalloc-ignore", "d3fc", "rust")] == [
        ("textalloc", "hard"), ("textalloc", "ignore"), ("d3fc", "hard"), ("rust", "hard")]
    assert run.tool("d3fc-ignore") == "d3fc-ignore"  # no such method: d3fc is told no obstacles
    # --only names a method, or both methods of a tool
    assert run.chosen("textalloc-ignore", ["textalloc"]) and run.chosen("textalloc", ["textalloc"])
    assert not run.chosen("textalloc", ["textalloc-ignore"]) and run.chosen("textalloc", None)

    # each method is solved, warmed up and timed as its own, with the tool told the obstacles or not
    class Solver:
        kind = "baseline"
        soft = "ignore"
        calls: list = []

        def solve(self, problem, path, res_path, timeout, options):
            self.calls.append(options)
            return {"stats": {"runtime_ms": 7.0}}, 0

    solver = Solver()
    solver.baseline = type("B", (), {"name": "textalloc"})()
    _, timing = run.solve_timed(solver, {}, tmp_path, tmp_path, 3, 60)
    assert solver.calls == [{"soft": "ignore"}] * 4 and timing["runs"] == [7.0] * 3


def test_both_engines_on_same_problem(tmp_path):
    engine = paths.REPO / "rust/target/release" / ("label-anything.exe" if os.name == "nt" else "label-anything")
    if not engine.is_file() or not (paths.REPO / "ts/packages/cli/dist/main.js").is_file():
        pytest.skip("requires both built CLIs")
    solvers, missing = run.build_solvers(str(engine), ["rust", "ts"], True)
    assert not missing and [s.name for s in solvers] == ["rust", "ts"]
    problem, = run.discover(_tiny(tmp_path / "problems"))
    rows = [run.run_one(s, problem, tmp_path, 2, 60) for s in solvers]
    for row in rows:
        assert "error" not in row, row
        assert row["implementation"].startswith(row["method"] + "/")
        assert row["time_ms"]["warmup"] and len(row["time_ms"]["runs"]) == 2
    assert rows[0]["measures"]["counts"] == rows[1]["measures"]["counts"]


def test_aggressiveness_levels(tmp_path):
    # the Rust engine also runs at low and high, with each level's ladder without the steps that change the text
    assert problems.ladder() == problems.FIXED["degrade"]
    assert problems.ladder("low") == ["evict_lower", "omit"]
    assert problems.ladder("high") == ["distant", "distant:2", "evict_lower", "omit"]
    engine = tmp_path / "label-anything"
    engine.write_text("")
    solvers, missing = run.build_solvers(str(engine), ["rust", "rust-low", "rust-high"], True)
    assert not missing and [s.name for s in solvers] == ["rust", "rust-low", "rust-high"]
    assert "--aggressiveness" not in solvers[0].cmd and "--degrade" not in solvers[0].cmd
    assert solvers[1].cmd.endswith("--warmup 1 --aggressiveness low --degrade evict_lower,omit")
    assert solvers[2].cmd.endswith("--aggressiveness high --degrade distant,distant:2,evict_lower,omit")
    # the page names every step the level runs, and tells the levels apart from the tools
    for m, lv in page.LEVELS.items():
        assert run.LEVELS[m] == lv and all(f"<code>{st}</code>" in page.ABOUT[m][2] for st in problems.ladder(lv))
    # no level changes the label box
    assert not any(st.startswith(("shrink", "truncate", "wrap", "alternatives"))
                   for lv in ("low", "medium", "high") for st in problems.ladder(lv))
    r = page.Run(_report({"rust-high": {"a": 0.95}, "d3fc": {"a": 0.8}, "rust": {"a": 0.9}, "rust-low": {"a": 0.7}}))
    assert r.methods == ["rust", "rust-low", "rust-high", "d3fc"] and r.others == ["d3fc"]
    # every table and grid lists the methods in one order: Label Anything first, then the other tools, each by the
    # share of readable labels, the most first
    assert r.ranked == ["rust-high", "rust", "rust-low", "d3fc"]
    p = r.problems[0]
    for html in (page.summary_html(r), page.problem_table(r, p), page.methods_html(r), page.measures_html(r)):
        at = [html.find(f">{page.name(m)}<") for m in r.ranked]
        assert -1 not in at and at == sorted(at)
    fd = page.findings(r)
    assert "(best: d3fc" in fd[0] and "Aggressiveness" in fd[-1]
    assert "At <code>low</code>, " in fd[-1] and "has 70% of the labels readable" in fd[-1]
    assert "at <code>high</code>, " in fd[-1] and "95% readable" in fd[-1]
    assert "(Rust)" in fd[-2] and "low" not in fd[-2]


def test_typescript_comparison(monkeypatch):
    monkeypatch.setattr(run.shutil, "which", lambda _: None)
    with pytest.raises(SystemExit, match="Node.js"):
        run.build_solvers(None, ["ts"], True)
    monkeypatch.setattr(run.shutil, "which", lambda _: "node")
    monkeypatch.setattr(Path, "is_file", lambda path: path.name == "main.js")
    (solver,), missing = run.build_solvers(None, ["ts"], True)
    assert not missing and solver.name == "ts" and solver.kind == "external"
    assert "--warmup 1" in solver.cmd and "--engine wasm" not in solver.cmd
    r = page.Run(_report({"ts": {"a": 0.9}, "rust": {"a": 0.9}, "d3fc": {"a": 0.8}}))
    assert r.methods == ["rust", "ts", "d3fc"] and r.others == ["d3fc"]
    assert "TypeScript" in page.summary_html(r) and "1 other tool" in page.run_html(r)


def test_summary_says_where_another_tool_is_ahead():
    r = page.Run(_report({"rust": {"a": 0.9, "b": 0.7}, "ggrepel": {"a": 0.8, "b": 0.8},
                          "d3fc": {"a": 0.5, "b": 0.5}}))
    assert r.common == ["a", "b"] and r.others == ["ggrepel", "d3fc"]
    assert r.ranked == ["rust", "ggrepel", "d3fc"]
    behind = page.Run(_report({"rust": {"a": 0.5}, "ggrepel": {"a": 0.8}, "d3fc": {"a": 0.9}}))
    assert behind.ranked == ["rust", "d3fc", "ggrepel"]  # Label Anything first, however readable
    agg = r.aggregate("rust")
    assert agg["readable_rate"] == pytest.approx(0.8) and agg["in_conflict"] == pytest.approx(0.2)
    assert r.aggregate("ggrepel")["in_conflict"] == pytest.approx(0.2)  # the mean of the shares, not a sum
    text = page.summary_html(r)
    assert "On 1 of the 2 problems another tool has more" in text and "#bench-b" in text and "#bench-a'" not in text
    ahead = page.summary_html(page.Run(_report({"rust": {"a": 0.9, "b": 0.9}, "ggrepel": {"a": 0.8, "b": 0.9}})))
    assert "No tool has more on any of the 2 problems" in ahead
    # no tally of best values: it counts ties for every method and ignores by how much a method is ahead
    assert ">Best<" not in text and "problems)</th>" not in page.measures_html(r) and "wins" not in agg


def test_results_by_measure_have_a_row_per_method_as_the_tables_of_the_problems():
    r = page.Run(_report({"rust": {"a": 0.9, "b": 0.7}, "ggrepel": {"a": 0.8, "b": 0.8}, "d3fc": {"a": 0.5, "b": 0.5}}))
    html = page.measures_html(r)
    table = re.search(r"<table class='matrix bym'>.*?</table>", html).group(0)
    rows = re.findall(r"<tr[^>]*>(.*?)</tr>", table)
    # two rows of headings (the kind of data, then a column per problem), then a row per method in the page's order
    assert len(rows) == 2 + len(r.ranked)
    assert re.findall(r"<td class='l solver'>(.*?)</td>", table) == [page.label(m) for m in r.ranked]
    assert re.findall(r"<th class='pr[^']*' title='([^']+)'", rows[1]) == [p["title"] for p in r.problems]
    assert all(row.count("<td") == 1 + len(r.problems) for row in rows[2:])
    # each column is coloured on its own: the methods on the same problem
    assert "each column: the methods on the same problem" in html and "each row" not in html


def test_both_methods_of_a_tool_stand_side_by_side():
    r = page.Run(_report({"rust": {"a": 0.9, "b": 0.9}, "d3fc": {"a": 0.7, "b": 0.7},
                          "textalloc": {"a": 0.6, "b": 0.6}, "textalloc-ignore": {"a": 0.8, "b": 0.8},
                          "ggrepel-ignore": {"a": 0.5, "b": 0.5}, "ggrepel": {"a": 0.75, "b": 0.75}}))
    # each tool by its better method; its methods side by side, avoiding obstacles first
    assert r.ranked == ["rust", "textalloc", "textalloc-ignore", "ggrepel", "ggrepel-ignore", "d3fc"]
    assert page.name("textalloc-ignore") == "textalloc, ignoring obstacles" and page.name("d3fc") == "d3fc"
    assert page.label("ggrepel") == "ggrepel<small class='var'>avoiding obstacles</small>"
    p = r.problems[0]
    for html in (page.summary_html(r), page.problem_table(r, p), page.measures_html(r)):
        at = [html.find(f">{page.label(m)}<") for m in r.ranked]
        assert -1 not in at and at == sorted(at)
    cards = page.problems_html(r, Path("."))
    assert cards.count("<figure class='card") == 12 and ">textalloc<small class='var'>ignoring obstacles" in cards
    assert "shown twice" in cards and "≈" not in cards + page.summary_html(r)
    # one row per tool for how it was configured
    methods = page.methods_html(r)
    assert methods.count(">textalloc</a>") == 1 and methods.count("Run twice") == 2
    limits = page.limits_html(r)
    assert "textalloc and ggrepel avoid obstacles only as forbidden areas" in limits and "Neither result is chosen" in limits
    assert "(best: textalloc, ignoring obstacles, 80%)" in page.findings(r)[0]
    # the tools are counted as tools, not as methods
    assert "and 3 other tools" in page.run_html(r) and "the best of the 3 other tools, 80%" in page.teaser_html(r)
    # a tool that is not installed is named once, not once per method
    r.report["missing"] = {"qgis": "not installed", "qgis-ignore": "not installed"}
    assert page.limits_html(r).count("QGIS is not in this run: not installed") == 1


def test_tables_show_the_readable_share_and_explain_the_rest():
    r = page.Run(_report({"rust": {"a": 0.9, "b": 0.7}, "ggrepel": {"a": 0.8, "b": 0.8}}))
    text = page.summary_html(r)
    # one whole: the labels to be placed; the readable share, then the rest by reason
    assert "Labels to be placed = 100%" in text and "not readable, because" in text
    assert "The other 20% of Label Anything's labels are not readable" in text
    vals = {"readable_rate": 0.8, "ambiguous": 0.0, "in_conflict": 0.15, "unlabeled": 0.05}
    b = page.bar(vals)
    assert "aria-label='80% readable, 0% ambiguous, 15% in conflict, 5% not labeled'" in b
    grow = [int(g) for g in re.findall(r"flex-grow:(\d+)", b)]
    assert grow == [800, 150, 50] and "o-m" not in b  # the parts fill the bar; a part of nothing is not drawn
    assert page.bar({**vals, "unlabeled": None}) == "" == page.bar(None)
    # every column has its colour scale and its best value, the reasons too
    row = page.measures_table([("<td>A</td>", "", {**vals, "covered": 0.01, "time_ms": 5.0}, ""),
                               ("<td>B</td>", "", {"readable_rate": 0.5, "ambiguous": 0.5, "in_conflict": 0.0,
                                                   "unlabeled": 0.0, "covered": 0.03, "time_ms": 50.0}, ""),
                               ("<td>C</td>", "na", None, "cannot")])
    assert row.count("class='cb best'") == 6 and "class='rest'" not in row
    assert "<td class='l' colspan='7'>cannot</td>" in row


def test_aggregates_cover_the_problems_every_method_solved():
    r = page.Run(_report({"rust": {"a": 1.0, "b": 0.5}, "d3fc": {"a": 0.5, "b": 1.0}}, skipped={("d3fc", "b")}))
    assert r.common == ["a"]
    assert r.aggregate("rust")["readable_rate"] == 1.0 and r.aggregate("d3fc")["readable_rate"] == 0.5
    assert "the 1 of 2 problems that every method solved" in page.summary_html(r)
    assert "d3fc has no result for b" in page.limits_html(r)


def test_a_problem_shows_the_first_drawing_with_the_measures_of_its_table():
    r = page.Run(_report({"rust-high": {"a": 0.9}, "rust": {"a": 0.8}, "ggrepel": {"a": 0.7}, "d3fc": {"a": 0.5}},
                         skipped={("d3fc", "a")}))
    p = r.problems[0]
    html = page.problem_html(r, p, Path("."))
    # Label Anything's drawing at its defaults beside the problem; the other methods' drawings folded below the table,
    # in its order; the viewer steps through all of them, folded or not
    head, folded = html.split("<details class='others'>")
    assert head.count("<figure") == 1 and "<figure class='card la first'>" in head and ">Label Anything (Rust)<" in head
    at = [folded.find(f">{page.label(m)}<") for m in ("rust-high", "ggrepel", "d3fc")]
    assert -1 not in at and at == sorted(at) and "The drawings of the other 3 methods" in folded
    assert "data-group='cmp-a' data-all='1'" in html and "Not applicable: cannot" in folded
    assert head.index("<figure") < html.index("<table") < html.index("<details class='others'>")
    # below every drawing, the columns of the table in its order, with its values and colours
    table = page.problem_table(r, p)
    for m in ("rust-high", "rust", "ggrepel"):
        row = re.search(rf"<td class='l solver'>{re.escape(page.label(m))}</td>(.*?)</tr>", table).group(1)
        cells = re.findall(r"<td( class='c[^>]*)?>([^<]*)</td>", row)
        fig = re.search(rf"<figure class='card[^']*'><figcaption class='ch'><span>{re.escape(page.label(m))}</span>"
                        r".*?</figure>", html).group(0)
        below = re.findall(r"<div( class='c[^>]*)?><dt[^>]*>.*?</dt><dd[^>]*>([^<]*)</dd></div>", fig)
        assert below == cells and len(below) == len(page.HEAT) == 6, m
        assert "class='obar'" in fig and "data-issues='1'" in fig
    names = re.findall(r"<dt[^>]*>(?:<i[^>]*></i>)?([^<]+)</dt>", html)
    assert names[:6] == ["Readable", "Ambiguous", "In conflict", "Not labeled", "Covered", "Time"]
    assert "title='8 of 10 labels'" in html  # the counts behind a share


def test_the_marks_of_issues_can_be_switched_off():
    from bench import render

    pr = problem([item("A", 50, 50, priority=3), item("B", 100, 50, priority=2), item("C", 150, 20, priority=1),
                  item("D", 20, 80, priority=0)],
                 obstacles={"vector": [{"class": "points", "r": 2, "points": [[120, 80]]}]})
    res = result([placed("A", 54, 38), placed("B", 66, 38), omitted("C"), placed("D", 124, 68)])
    marks = run.shown(evaluate(pr, res, None, marks=True)["marks"])
    svg = render.standalone_svg(pr, res, marks=marks, toggles=True)
    ids = render.hide_ids()
    letters = [k for k, _w in render.ISSUES]
    assert letters == sorted(letters) == ["a", "c", "n", "o"] and len(ids) == 15 and len(set(ids)) == 15
    assert ids[0] == "hide-a" and "hide-acno" in ids
    # the empty targets come first; every issue's marks are a group of their own after them
    first = min(svg.index('class="unplaced i-n"'), svg.index('class="violations"'))
    assert all(-1 < svg.find(f'<g id="{i}"/>') < first for i in ids)
    for k in letters:
        rule = re.search(r"([^}]*\.i-" + k + r")\{display:none\}", svg).group(1)
        hiders = set(re.findall(r"#(hide-[a-z]+):target~\.i-" + k, rule))
        assert hiders == {i for i in ids if k in i[5:]} == set(re.findall(r"#(hide-[a-z]+):target~\* \.i-" + k, rule))
    # the marks are still drawn, in the order of the violations: the ambiguous D, the conflict that B is lost to
    # (the overlap, B's outline; the readable A is not outlined), the × of C (no label covers a point here: an
    # empty group)
    ns = "{http://www.w3.org/2000/svg}"
    g = ET.fromstring(svg).find(f"{ns}g[@class='violations']")
    assert [(e.get("class"), len(e)) for e in g] == [("i-o", 0), ("i-a", 3), ("i-c", 2)]
    assert re.search(r'class="unplaced i-n"[^>]*>\s*<path', svg)
    plain = render.standalone_svg(pr, res, marks=marks)
    assert "hide-" not in plain and "display:none" not in plain
    # the page's switches name the same letters, above the problems and in the viewer
    sw = page.issues_html()
    assert re.findall(r"value='([a-z])'", sw) == letters and "hide all" in sw
    html = page.problems_html(page.Run(_report({"rust": {"a": 0.9}, "ggrepel": {"a": 0.8}})), Path("."))
    assert html.count(sw) == 2 and html.index(sw) < html.index("<article") < html.index("<dialog")


def test_colours_are_min_max_normalized_per_column():
    def k(attr: str) -> tuple[str, int]:
        m = re.search(r"class='(c[wb])[^']*' style='--k:(\d+)%'", attr)
        return (m.group(1), int(m.group(2))) if m else ("", 0)

    # more is better: the smallest value is the worst end, the largest the best, the middle neutral
    a = page.scale([0.5, 0.75, 1.0, None], "readable_rate")
    assert [k(x) for x in a] == [("cw", 100), ("cb", 0), ("cb", 100), ("", 0)]
    assert "'cb best'" in a[2] and "class='cb' " in a[1] and "worst value" in a[0]
    # fewer is better
    assert [k(x) for x in page.scale([0.0, 0.25, 1.0], "in_conflict")] == [("cb", 100), ("cb", 50), ("cw", 100)]
    # one unit for every time
    assert [page.millis(v) for v in (0.42, 5.04, 343.2, 1812.0, 5432.5)] == [
        "<1 ms", "5 ms", "343 ms", "1,812 ms", "5,433 ms"]
    # the time on a log scale: 10 ms is halfway between 1 ms and 100 ms
    assert [k(x) for x in page.scale([1.0, 10.0, 100.0], "time_ms")] == [("cb", 100), ("cb", 0), ("cw", 100)]
    # nothing to tell apart: no colour
    assert page.scale([0.3, 0.3, 0.3], "in_conflict") == ["", "", ""]
    # the same number as stated, the same colour: 0.0004 and 0 are both "0.0%"
    assert page.scale([0.0004, 0.0, 0.0], "covered") == ["", "", ""]
    tie = page.scale([0.0004, 0.0, 0.02], "covered")
    assert tie[0] == tie[1] and "best" in tie[0] and "cw" in tie[2]
