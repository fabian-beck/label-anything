"""Performance-target problems, the analyses of a run (diff, parity, runtime plots), the Gallery page's
fragments (bench/page.py) and the runner."""
from __future__ import annotations

import argparse
import copy
import sys
import xml.etree.ElementTree as ET

import pytest

from bench import page, report, run
from bench.common import paths
from bench.common.jsonio import read_json, write_json
from bench.common.spec import effective_options
from bench.eval.tests.helpers import item, problem
from bench.perf import TARGETS, implementation
from bench.perf.generate import SplitMix64, problems, scatter_problem
from bench.perf.runner import metric_value


# ---------------------------------------------------------------------------
# perf
# ---------------------------------------------------------------------------
def test_splitmix64_reference_values():
    r = SplitMix64(0)
    # reference outputs of SplitMix64 seeded with 0 (Vigna's splitmix64.c)
    assert [r.next() for _ in range(3)] == [0xE220A8397B1DCDAF, 0x6E789E6AA1B965F4, 0x06C45D188009454F]
    u = SplitMix64(7).uniform()
    assert 0.0 <= u < 1.0


def test_perf_problems_are_deterministic_and_as_specified():
    p = scatter_problem(200, 10_000, 800, 600, seed=1)
    assert p == scatter_problem(200, 10_000, 800, 600, seed=1)
    assert p["solver"] == {"strategy": "greedy"} and p["preset"] == "scatter"
    assert len(p["items"]) == 200 and p["items"][7]["id"] == "i7" and p["items"][7]["label"]["text"] == "Label 7"
    (layer,) = p["obstacles"]["vector"]
    assert layer["class"] == "points" and layer["r"] == 1.5 and len(layer["points"]) == 10_000
    xs = [it["anchor"]["x"] for it in p["items"]] + [q[0] for q in layer["points"]]
    ys = [it["anchor"]["y"] for it in p["items"]] + [q[1] for q in layer["points"]]
    assert min(xs) >= 10 and max(xs) <= 790 and min(ys) >= 10 and max(ys) <= 590
    probs = problems()
    assert set(probs) == set(TARGETS)
    ras = probs["raster-2048"]["obstacles"]["raster"]
    assert ras["rgba"]["width"] == 2048 and ras["mode"] == "ink"
    assert probs["scatter-2000"]["canvas"] == {"width": 1920, "height": 1080}
    assert len(probs["scatter-2000"]["obstacles"]["vector"][0]["points"]) == 100_000


def test_perf_problems_validate_against_the_schema():
    import jsonschema

    from bench.common import spec

    v = jsonschema.Draft202012Validator(spec.schema("problem"))
    for name, p in problems().items():
        if name == "raster-2048":
            p = copy.deepcopy(p)
            p["obstacles"]["raster"]["rgba"]["data"] = "AAAA"   # keep the check fast
        assert not list(v.iter_errors(p)), name


def test_implementation_names_and_metric_paths():
    assert [implementation(n) for n in ("rust", "ts", "wasm", "rust-local", "la-ts", "TS_node")] == \
           ["rust", "ts", "wasm", "rust", "ts", "ts"]
    assert implementation("trust") is None and implementation("textalloc") is None
    res = {"stats": {"runtime_ms": 12.5, "phases_ms": {"prepare": 3.0}}}
    assert metric_value(res, "runtime_ms") == 12.5 and metric_value(res, "phases_ms.prepare") == 3.0
    assert metric_value(res, "phases_ms.verify") is None


def test_perf_solvers_run_single_threaded(monkeypatch):
    from bench.perf.runner import solver_env

    monkeypatch.setenv("RAYON_NUM_THREADS", "8")
    assert solver_env(1)["RAYON_NUM_THREADS"] == "1" and solver_env(3)["RAYON_NUM_THREADS"] == "3"
    assert "RAYON_NUM_THREADS" not in solver_env(0)


# ---------------------------------------------------------------------------
# report analyses
# ---------------------------------------------------------------------------
def entry(solver, config="c1", n=10, digest="d", runtime=5.0, **summary):
    s = {"placed": 9, "total": 10, "placed_rate": 0.9, "hard_violations": 0, "leader_crossings": 0,
         "ambiguity_rate": 0.1, "priority_inversions": 0, "ndcg_at_k": 0.95, "soft_coverage_mean": 0.01}
    s.update(summary)
    return {"solver": solver, "scenario": "01-x", "config": config, "n_items": n, "summary": s, "digest": digest,
            "runtime": {"median": runtime * 3, "p95": runtime * 3, "runs": [runtime * 3]},
            "runtime_reported": {"median": runtime, "p95": runtime}, "deterministic": True}


def rep(*results, solvers=None, **kw):
    r = {"generated_at": "now", "suite": "quick", "runs": 1,
         "solvers": solvers or sorted({e["solver"] for e in results}), "results": list(results), "sequences": []}
    r.update(kw)
    return r


def test_compare_flags_regressions_by_direction_and_threshold():
    prev = rep(entry("rust"), entry("rust", "c2"))
    cur = rep(entry("rust", placed_rate=0.873), entry("rust", "c2", placed_rate=0.89, hard_violations=1,
                                                      soft_coverage_mean=0.005))
    d = report.compare(prev, cur, 0.02)
    st = {(r["config"], r["metric"]): r["status"] for r in d["rows"]}
    assert st[("c1", "placed_rate")] == "regression"          # -3 %
    assert st[("c2", "placed_rate")] == "changed"             # -1.1 %: below the threshold
    assert st[("c2", "hard_violations")] == "regression"      # from 0: always beyond the threshold
    assert st[("c2", "soft_coverage_mean")] == "improvement"  # lower is better
    assert d["regressions"] == 2 and d["improvements"] == 1
    assert report.compare(prev, prev)["rows"] == []
    # results.json keeps 6 decimals: a value read back must equal the unrounded one it was written from
    stored = rep(entry("rust", soft_coverage_mean=0.01027, ambiguity_rate=0.0))
    live = rep(entry("rust", soft_coverage_mean=0.0102700013, ambiguity_rate=4e-10))
    assert report.compare(stored, live)["rows"] == []


def test_change_lines_show_worse_values_beside_the_labels_placed():
    prev = rep(entry("rust"), entry("rust", "c2"), entry("rust", "gone"), entry("ts"), entry("greedy"))
    cur = rep(entry("rust", placed_rate=1.0, ambiguity_rate=0.2), entry("rust", "c2", ambiguity_rate=0.05),
              entry("ts", ambiguity_rate=0.9), entry("greedy", ambiguity_rate=0.9))
    lines = report.change_lines(report.compare(prev, cur))
    assert lines[0] == "changes since the run of now, beyond 2%: 2 values better, 1 worse"
    assert [ln.split() for ln in lines[1:3]] == [["placed", "better", "1", "worse", "0"],
                                                 ["ambig.", "better", "1", "worse", "1"]]
    # one implementation stands for all; the reference solvers are no part of it
    assert lines[4:] == ["  01-x/c1: placed 90.0% -> 100.0%; ambig. 10.0% -> 20.0%",
                         "in the earlier run only (1): rust/01-x/gone"]
    # a problem with as many labels says so, and a run without changes has nothing to list
    fewer = report.change_lines(report.compare(prev, rep(entry("rust", "c2", ambiguity_rate=0.2))))
    assert "  01-x/c2: placed as before; ambig. 10.0% -> 20.0%" in fewer
    assert report.change_lines(report.compare(prev, prev)) == [
        "changes since the run of now, beyond 2%: 0 values better, 0 worse"]


def test_parity_deltas_between_rust_and_ts():
    cur = rep(entry("rust"), entry("ts", ndcg_at_k=0.96, digest="other"), entry("greedy"),
              solvers=["rust", "ts", "greedy"])
    par = report.parity(cur)
    (pair,) = par["pairs"]
    assert par["reference"] == "rust" and pair["solver"] == "ts" and pair["compared"] == 1
    row = pair["rows"][0]
    assert row["identical"] is False and row["deltas"]["ndcg_at_k"] == pytest.approx(0.01)
    assert row["deltas"]["placed_rate"] == 0.0
    assert report.parity(rep(entry("rust")))["pairs"] == []


def test_sequence_table_notes_a_planned_baseline():
    metrics = {"frames": 3, "displacement_mean_px": 1.0, "displacement_median_px": 1.0, "flip_rate": 0.0,
               "nesting_rate": None, "nesting_fraction_mean": None, "added_total": 0, "removed_total": 0}
    seqs = [{"solver": "adjusttext", "scenario": "11-x", "sequence": "s", "metrics": metrics, "frames": [],
             "options": {"step": 32.0, "iter_lim": 18}},
            {"solver": "textalloc", "scenario": "11-x", "sequence": "s", "metrics": metrics, "frames": []},
            {"solver": "ggrepel", "scenario": "11-x", "sequence": "s", "skipped": "frame 0: too large"}]
    cur = rep(sequences=seqs, solvers=["adjusttext", "textalloc", "ggrepel"])
    html = page.sequence_table(cur, page.Pick(cur["solvers"]))
    assert html.count("class='em'") == 1
    assert "18 iterations per frame (comparison budget of this sequence); lines sampled every 32 px" in html
    assert "n/a: frame 0: too large" in html


def test_heat_colours_each_value_against_the_column_median():
    # higher is better: each side of the median (80 %) scaled to its farthest value
    hs, mid = report.heat([0.80, 0.90, 0.68, 0.40, 0.81, None], "{:.1%}", +1)
    assert mid == pytest.approx(0.80) and hs[5] is None
    assert hs[:5] == [(0, False), (2, True), (-1, False), (-2, False), (0, False)]
    # differences below the floor (5 percentage points) stay near the median
    assert report.heat([0.800, 0.805, 0.810], "{:.1%}", +1)[0] == [(0, False)] * 3
    # counts compare by ratio, lower is better: the zeros are the best, 3 is the median
    hs, mid = report.heat([0, 0, 3, 40, 1000], "{:d}", -1, log=True)
    assert mid == 3 and hs == [(2, True), (2, True), (0, False), (-1, False), (-2, False)]
    # values compare as shown: 99.96 % and 100 % are both the best
    assert report.heat([0.9996, 1.0, 0.5, 0.6, 0.7], "{:.1%}", +1)[0] == [
        (2, True), (2, True), (-2, False), (-1, False), (0, False)]
    # nothing to compare: no direction, or fewer than two values
    assert report.heat([1, 2, 3], "{:d}", 0) == ([None] * 3, None)
    assert report.heat([0.5, None], "{:.1%}", +1) == ([None, None], None)


def test_tables_are_coloured_per_column_with_tooltips(tmp_path):
    (a, b, c) = report.heat_attrs([{"x": 0.9}, {"x": 0.5}, {"x": None}], [("x", "{:.1%}", +1, False)])
    assert a["x"] == " class='hb2 best' title='much better than the median (70.0%); best value'"
    assert b["x"] == " class='hw2' title='much worse than the median (70.0%)'" and c["x"] == ""
    cur = rep(entry("rust", placed_rate=0.95), entry("greedy", placed_rate=0.6), solvers=["rust", "greedy"])
    pick = page.Pick(cur["solvers"])
    stats = {s: page.aggregates(cur, s) for s in cur["solvers"]}
    html = page.summary_table(cur, stats, pick)
    assert "<td class='hb2 best' title='much better than the median (77.5%); best value'>95.0%</td>" in html
    assert "<td class='h0' title='near the median (0)'>0</td>" in html          # equal hard violations
    # a card's table compares the methods on its problem alone
    cur = rep(entry("rust", placed_rate=0.9), entry("greedy", placed_rate=0.5),
              entry("rust", "c2", placed_rate=0.2, hard_violations=2), entry("greedy", "c2", placed_rate=0.6),
              solvers=["rust", "greedy"])
    pick = page.Pick(cur["solvers"])
    c1, c2 = page.cases(cur, None)
    assert (c1["id"], c2["id"], c1["group"]) == ("01-x--c1", "01-x--c2", "more")
    rows = page.case_html(c1, tmp_path, pick).split("<table class='metrics'>")[1].split("<tr")[2:]
    assert [r.count("class='hb2 best' title='much better than the median (70.0%); best value'>90.0%") for r in
            rows] == [1, 0]
    rows = page.case_html(c2, tmp_path, pick).split("<table class='metrics'>")[1].split("<tr")[2:]
    assert "class='hb2 best' title='much better than the median (40.0%); best value'>60.0%" in rows[1]
    assert "<td class='bad'>2</td>" in rows[0]                    # a hard violation by Label Anything


def test_page_shows_every_method_on_demand(tmp_path):
    tools = ["ggrepel", "adjusttext", "textalloc"]
    cur = rep(*(entry(s, usable_rate=0.9 if s == "rust" else 0.8) for s in ["rust", "naive", "greedy"] + tools),
              solvers=["rust", "naive", "greedy"] + tools,
              problems=[{"scenario": "01-x", "config": "c1", "title": "Tiny scatter", "description": "Ten points.",
                         "n_items": 10}])
    data = page.page(tmp_path, cur)
    slots = data["slots"]
    assert data["format"] == page.FORMAT and set(slots) == set(page.SLOTS) and data["css"] and data["js"]
    assert all(v.startswith(f"<div class='la-bench la-bench-{k}'>") for k, v in slots.items() if v)
    # Label Anything first, then the tools, then the reference rows
    assert page.Pick(cur["solvers"]).order == ["rust"] + tools + ["greedy", "naive"]
    assert page.Pick(["ts", "ggrepel"]).ref == "ts"
    # the summary and the findings are computed from the results, singular where it is one
    assert "<span class='label'>Hard violations</span><span class='value'>0</span>" in slots["summary"]
    assert "other methods 80.0%; the most on 1 of 1 problem" in slots["summary"]
    assert "<table class='stand'>" in slots["summary"]
    assert ("On average, 90.0% of the items received a usable label from Label Anything (other methods: 80.0%, "
            "each over the problems it ran)") in slots["results"]
    assert "Label Anything produced no hard violations on the one problem." in slots["results"]
    assert "It had the highest share of usable labels on the one problem." in slots["results"]
    order = ["bench-validity", "bench-completeness", "bench-clarity", "bench-efficiency"]
    pos = [slots["results"].index(f"id='{a}'") for a in order]
    assert pos == sorted(pos)
    assert "<table class='matrix'>" in slots["results"] and "best value (problems)" in slots["results"]
    # the gallery: one card per problem, Label Anything's result on it; folded, every method side by side
    g = slots["gallery"]
    assert g.count("<article class='case") == 1 and "id='01-x--c1'" in g and "href='#bench-more'" in g
    assert "<h4>Tiny scatter</h4><p>Ten points.</p>" in g
    assert "<b>Compare with the 5 other methods</b>" in g and g.count("<figure class='card") == 6
    assert g.index("<details class='vs'>") < g.index("<figure class='card la'>") < g.index("<figure class='card'>")
    assert "<table>" not in "".join(slots.values())                # every table has a class
    assert '<dialog class="viewer" id="viewer"' in g and "dlg.showModal()" in data["js"]
    # the tables link to the cards
    assert "<a href='#01-x--c1'>Tiny scatter</a>" in slots["results"]
    for anchor in ("id='bench-perf'", "id='bench-runtime'", "id='bench-parity'",
                   "id='bench-diff'"):
        assert anchor in slots["details"]
    assert "id='bench-better'" in slots["limits"] and "id='bench-measures'" in slots["methods"]
    # nothing from other servers; the run's files are named for the site to place them
    html = "".join(slots.values())
    assert "<script" not in html and "<link" not in html and "http://" not in html.replace("http://www.w3.org", "")
    assert data["files"] == []                                      # no image was rendered


def test_the_showcase_is_pictures_with_titles(tmp_path):
    cur = rep(entry("rust"), entry("greedy"), solvers=["rust", "greedy"],
              problems=[{"scenario": "01-x", "config": "c1", "title": "Tiny scatter", "description": "Ten points.",
                         "n_items": 10}])
    pic = {"img": "gallery/img/a.svg", "size": [40, 30], "full": "gallery/img/a.svg", "full_size": [40, 30],
           "chips": [("10 of 10 placed", "")], "settings_json": "{}"}
    gallery = {"figures": {"01-software-metrics/a": pic, "10-stress/b": pic},
               "sections": [{"id": "charts", "lede": "Charts.", "figures": [
                   {"key": "01-software-metrics/a", "title": "Outliers", "text": "A caption.", "live": "scatter"}]},
                   {"id": "scale", "figures": [{"key": "10-stress/b", "title": "Stress", "text": "Many."}]}]}
    s = page.slots(tmp_path, cur, gallery)["showcase"]
    # the gallery's pictures under their kind of data, each with its title, and the viewer
    assert "<h2 class='grp'>Charts</h2>" in s and "<h4>Outliers</h4>" in s and "gallery/img/a.svg" in s
    assert "/playground/#scatter'>Explore it in the playground</a>" in s
    assert '<dialog class="viewer" id="viewer"' in s
    # nothing else: no captions, numbers, settings, comparisons, legend, notes on the run, stress test or run-only
    # problems
    for internal in ("A caption.", "placed", "Problem settings", "Compare", "Reading the images", "commit",
                     "Stress", "Tiny scatter", "srcrow", "lede"):
        assert internal not in s, internal


def test_page_lists_the_files_it_shows(tmp_path):
    from PIL import Image

    cur = rep(entry("rust"), entry("greedy"), solvers=["rust", "greedy"])
    for r in cur["results"]:
        r["image"] = f"img/{r['solver']}/01-x/c1.png"
        (tmp_path / r["image"]).parent.mkdir(parents=True)
        Image.new("RGB", (40, 30), "white").save(tmp_path / r["image"])
    cur["results"][1]["image"] = "img/greedy/01-x/gone.png"         # a file the run no longer has
    data = page.page(tmp_path, cur)
    assert data["files"] == ["img/rust/01-x/c1.png"]
    assert 'src="la-bench:img/rust/01-x/c1.png"' in data["slots"]["gallery"]
    p = page.write_page(tmp_path, cur)
    assert p == tmp_path / "page.json" and read_json(p)["files"] == data["files"]


def test_the_documentation_names_the_slots_the_page_writes():
    import re

    from bench.compare import page as benchmark

    docs = paths.REPO / "docs"

    def used(kind: str, *files: str) -> set[str]:
        return {m for f in files
                for m in re.findall(rf"<!-- la:{kind} ([a-z]+) -->", (docs / f).read_text(encoding="utf-8"))}

    # the Gallery page, written for users, shows the showcase alone; the other slots describe and compare the run
    assert {"showcase"} == used("suite", "gallery.md") <= set(page.SLOTS)
    # the Comparison page and the home page show every slot of the comparison with other tools
    assert used("bench", "comparison.md", "index.md") == set(benchmark.SLOTS)
    assert not used("suite", "comparison.md") and not used("bench", "gallery.md")
    # the site's hook reads the version of page.json that the page writes, and the same names for files and links
    hook = (docs / "_hooks" / "la_docs.py").read_text(encoding="utf-8")
    assert f"BENCH_FORMAT = {page.FORMAT}\n" in hook
    assert f'BENCH_FILE, BENCH_LINK = "{page.FILE}", "{page.PAGE}"' in hook


def test_others_better_needs_as_many_usable_labels_and_no_more_violations():
    cur = rep(entry("rust", usable_rate=0.80, clarity_unclear_rate=0.20),
              entry("greedy", usable_rate=0.85, clarity_unclear_rate=0.10),               # better on both
              entry("ggrepel", usable_rate=0.95, clarity_unclear_rate=0.05, hard_violations=3),  # violates
              entry("d3fc", usable_rate=0.50, clarity_unclear_rate=0.01),                 # fewer usable labels
              entry("ts", usable_rate=0.99, clarity_unclear_rate=0.0),                    # Label Anything too
              solvers=["rust", "greedy", "ggrepel", "d3fc", "ts"])
    rows = report.others_better(cur, "rust")
    assert [(r["metric"], r["solver"], r["value"]) for r in rows] == [("usable_rate", "greedy", 0.85),
                                                                       ("clarity_unclear_rate", "greedy", 0.10)]
    html = page.better_table(cur, page.Pick(cur["solvers"]))
    assert "<td>20.0%</td><td class='l'>greedy: 10.0%</td>" in html


def test_crop_window_shows_the_densest_part_of_a_large_canvas():
    dense = [item(f"a{k}", 1500 + k % 5 * 10, 600 + k // 5 * 10) for k in range(25)]
    x, y, w, h = page.crop_window(problem(dense + [item("b", 100, 100)], width=1800, height=800))
    assert (w, h) == (600, 400) and x <= 1500 and x + w >= 1540 and y <= 600 and y + h >= 640
    assert page.crop_window(problem(dense, width=1000, height=700)) is None    # legible as a whole
    html = page.shot({"img": "a.png", "size": [1800, 800]}, "alt", "cap", crop=[1200, 400, 600, 400],
                            canvas=[1800, 800])
    assert 'class="shot crop"' in html and 'data-crop="0.6667,0.5000,0.3333,0.5000"' in html
    assert 'style="width:300.00%;left:-200.00%;top:-100.00%"' in html


def test_runtime_svg_small_multiples():
    cur = rep(entry("rust", n=10), entry("rust", "c2", n=1000, runtime=50.0), entry("textalloc", n=10, runtime=80.0),
              solvers=["rust", "textalloc"])
    svg = report.runtime_svg(cur, "engine")
    root = ET.fromstring(svg)
    ns = "{http://www.w3.org/2000/svg}"
    dots = [c for c in root.iter(f"{ns}circle") if "dot" in (c.get("class") or "")]
    # legend (2) + LA panel (2 rust dots) + textalloc panel (2 rust + 1 textalloc)
    assert len(dots) == 2 + 2 + 3
    titles = [t.text for t in root.iter(f"{ns}title")]
    assert any("textalloc · 01-x/c1 · 10 items · 80.0 ms" in t for t in titles)
    assert "var(" not in svg                                  # standalone viewers need literal colours
    assert report.runtime_svg(rep(), "engine") is None


# ---------------------------------------------------------------------------
# runner end to end (tiny scenario, an external "rust" solver, previous diff, broken rules)
# ---------------------------------------------------------------------------
def test_runner_end_to_end(tmp_path, monkeypatch, capsys):
    monkeypatch.chdir(paths.REPO)
    root = tmp_path / "problems" / "99-tiny"
    write_json(root / "tiny.json", problem([item("A", 50, 50), item("B", 120, 50), item("C", 160, 70)]))
    write_json(root / "scenario.json", {"scenario": "99-tiny", "title": "tiny",
                                        "configs": [{"name": "tiny", "quick": True, "n_items": 3,
                                                     "files": {"problem": "tiny.json"}}]})
    out = tmp_path / "rep"
    ext = f"rust={sys.executable} -m bench.solvers.greedy {{problem}} -o {{result}}"
    args = ["--problems", str(tmp_path / "problems"), "--out", str(out), "--solver", ext, "--solver", "naive",
            "--runs", "2", "--no-render"]
    assert run.main(args) == 0
    res = read_json(out / "results.json")
    assert res["solvers"] == ["rust", "naive"] and res["baseline_runs"] == 1
    by = {r["solver"]: r for r in res["results"]}
    assert by["rust"]["kind"] == "label-anything" and by["naive"]["kind"] == "baseline"
    assert by["rust"]["deterministic"] and len(by["rust"]["runtime"]["runs"]) == 2
    # no report page: what the documentation's Gallery page shows of the run
    assert not (out / "index.html").exists() and not (out / "plots").exists()
    slots = read_json(out / "page.json")["slots"]
    assert "id='99-tiny--tiny'" in slots["gallery"] and "id='bench-runtime'" in slots["details"]
    # second run: the changes, and performance targets, which only report: a missed one fails nothing
    prev = out / "results.json"
    keep = tmp_path / "prev.json"
    keep.write_text(prev.read_text(encoding="utf-8"), encoding="utf-8")
    missed = [{"solver": "rust", "implementation": "rust", "problem": p, "title": t["title"], "metric": t["metric"],
               "median": 1e9, "target": t["targets"]["rust"], "passed": False} for p, t in TARGETS.items()]
    monkeypatch.setattr("bench.perf.runner.run_perf", lambda *a, **k: {"runs": 1, "rows": missed, "machine": {}})
    capsys.readouterr()
    assert run.main(args + ["--previous", str(keep), "--perf"]) == 0
    assert "beyond 2%: 0 values better, 0 worse" in capsys.readouterr().out
    res = read_json(out / "results.json")
    assert res["diff"]["rows"] == [] and res["perf"]["rows"][0]["passed"] is False
    # rebuild the page from the stored results (no solver runs)
    (out / "page.json").unlink()
    assert report.main([str(out / "results.json"), "--previous", str(keep)]) == 0
    assert (out / "page.json").exists() and read_json(out / "results.json")["diff"]["rows"] == []


def test_a_broken_hard_rule_fails_the_run(tmp_path, monkeypatch, capsys):
    monkeypatch.chdir(paths.REPO)
    root = tmp_path / "problems" / "99-tiny"
    # two labels at the same place for the solver that ignores collisions; the first frame is fine
    apart, close = (problem([item("A", 50, 50), item("B", x, 50)]) for x in (120, 52))
    for name, p in (("apart", apart), ("close", close)):
        write_json(root / f"{name}.json", p)
    write_json(root / "sequence.json", {"frames": [{"file": "apart.json"}, {"file": "close.json"}]})

    def manifest(config, sequences=()):
        write_json(root / "scenario.json", {
            "scenario": "99-tiny", "title": "tiny", "sequences": list(sequences),
            "configs": [{"name": config, "quick": True, "n_items": 2, "files": {"problem": f"{config}.json"}}]})

    naive = f"{sys.executable} -m bench.solvers.naive {{problem}} -o {{result}}"
    args = ["--problems", str(tmp_path / "problems"), "--out", str(tmp_path / "rep"), "--runs", "1", "--no-render"]
    manifest("apart")
    assert run.main(args + ["--solver", f"rust={naive}"]) == 0
    # a problem: only the implementations of Label Anything must keep the rules
    manifest("close")
    assert run.main(args + ["--solver", "naive"]) == 0
    capsys.readouterr()
    assert run.main(args + ["--solver", f"rust={naive}"]) == 1
    assert "BROKEN: rust 99-tiny/close: 1 hard violations, 0 schema errors" in capsys.readouterr().err
    # a frame of a sequence
    manifest("apart", [{"name": "moving", "quick": True, "manifest": "sequence.json"}])
    assert run.main(args + ["--solver", f"rust={naive}"]) == 1
    assert "BROKEN: rust 99-tiny/moving close.json: 1 hard violations" in capsys.readouterr().err


def test_scaling_exponent_is_the_log_log_slope():
    from bench.report import scaling_exponent

    rows = [{"solver": "rust", "scenario": "10-stress", "n_items": n, "summary": {},
             "runtime_reported": {"median": 0.5 * n ** 1.5}} for n in (200, 2000, 20000)]
    assert abs(scaling_exponent(rows, "rust") - 1.5) < 1e-9
    assert scaling_exponent(rows[:2], "rust") is None
    # without an engine-reported runtime, the wall time
    walls = [{"solver": "b", "scenario": "10-stress", "n_items": n, "summary": {}, "runtime": {"median": float(n)}}
             for n in (100, 1000, 10000)]
    assert abs(scaling_exponent(walls, "b") - 1.0) < 1e-9


class _Stub:
    """A baseline that places A and B where soft classes are left out, only A where they are avoided."""

    name = "stub"

    def __init__(self):
        self.modes = []

    def solve(self, problem, path, result_path, timeout, options=None):
        mode = (options or {})["soft"]
        self.modes.append(mode)
        ids = ["A", "B"] if mode == "ignore" else ["A"]
        res = {"version": "1", "stats": {"placed": len(ids), "total": 2, "hard_violations": 0,
                                         "leader_crossings": 0, "runtime_ms": 1.0, "seed": 0},
               "placements": [{"id": i, "placed": i in ids, "anchor_side": "top-right", "model": "adjacent",
                               "box": {"x": x + 4, "y": 30, "w": 30, "h": 10}} if i in ids else
                              {"id": i, "placed": False, "reason": "no_feasible_candidate"}
                              for i, x in (("A", 50), ("B", 120))]}
        return res, 1.0


def test_choose_soft_keeps_the_emulation_with_more_usable_labels(tmp_path):
    prob = problem([item("A", 50, 45), item("B", 120, 45)],
                   obstacles={"vector": [{"class": "grid", "polylines": [[[0, 35], [200, 35]]], "width": 1}]},
                   avoid={"label": {"grid": 0.2}})
    path = tmp_path / "p.json"
    write_json(path, prob)
    assert run.has_soft_classes(prob, path)
    stub = _Stub()
    mode, res, _wall, choice = run.choose_soft(stub, prob, path, tmp_path / "r.json", 10.0, None)
    assert stub.modes == ["hard", "ignore"]
    assert mode == "ignore" and res["stats"]["placed"] == 2
    assert choice["tried"]["hard"]["usable"] == 1 and choice["tried"]["ignore"]["usable"] == 2
    assert read_json(tmp_path / "r.json")["stats"]["placed"] == 2
    # without soft classes there is nothing to choose
    plain = problem([item("A", 50, 45)])
    assert not run.has_soft_classes(plain, path)


def test_engine_wall_time_comes_from_a_cold_single_solve():
    s = run.Solver("rust=/bin/la place {problem} -o {result} --warmup 3")
    assert s.cold_cmd == "/bin/la place {problem} -o {result} --warmup 0"
    assert run.Solver("rust=/bin/la place {problem} -o {result}").cold_cmd is None
    assert run.Solver("rust=/bin/la place {problem} -o {result} --warmup 0").cold_cmd is None
    assert run.Solver("other=/bin/x {problem} {result} --warmup 3").cold_cmd is None  # not an engine


def test_levels_judge_each_run_against_the_problem_it_solved():
    a = argparse.Namespace(solver=None, overlay=None, engine="/bin/la", warmup=3, levels=True, ts=False,
                           wasm=False, references=False)
    solvers, _ = run.build_solvers(a, log=lambda *_: None)
    assert [s.name for s in solvers] == ["rust", "rust-low", "rust-high"]
    assert solvers[2].cmd.endswith("--warmup 3 --aggressiveness high")
    # the performance targets are those of the defaults
    assert [n for n, _c in run.perf_solvers(solvers)] == ["rust"]
    p = problem([item("A", 50, 50)], placement={"offset": 2})
    assert solvers[0].as_solved(p) is p
    low = solvers[1].as_solved(p)
    assert low["placement"] == {"offset": 2, "aggressiveness": "low"} and p["placement"] == {"offset": 2}
    assert effective_options(low)["defaults"]["margin"] == "0.3em"
    assert effective_options(p)["defaults"]["margin"] == "0.2em"
    # only Label Anything commands set the level
    assert run.Solver("other=/bin/x {problem} {result} --aggressiveness low").as_solved(p) is p
