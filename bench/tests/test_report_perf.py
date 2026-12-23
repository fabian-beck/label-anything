"""Performance-target problems, the analyses of a run (changes, parity), what the pages share (bench/page.py) and
the runner."""
from __future__ import annotations

import copy
import sys

from bench import page, report, run
from bench.common import paths
from bench.common.jsonio import read_json, write_json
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


def test_parity_lines_name_the_problems_with_other_placements():
    cur = rep(entry("rust"), entry("rust", "c2"), entry("ts", ndcg_at_k=0.96, digest="other"), entry("ts", "c2"),
              entry("greedy"), solvers=["rust", "ts", "greedy"])
    head, off = report.parity(cur)
    assert head == "parity of ts and rust: 1 of 2 results identical"
    assert off.startswith("  01-x/c1: ") and off.endswith("0.950 -> 0.960") and off.count("->") == 1
    assert report.parity(rep(entry("rust"))) == []
    # the placements are compared by value, not as the JSON was written
    one, two = ({"placements": [{"id": "A", "placed": True, "box": {"x": x}}]} for x in (3, 3.0))
    assert run.digest(one) == run.digest(two)


def test_the_documentation_names_the_slots_the_page_writes():
    import re

    from bench.compare import page as benchmark

    docs = paths.REPO / "docs"

    def used(kind: str, *files: str) -> set[str]:
        return {m for f in files
                for m in re.findall(rf"<!-- la:{kind} ([a-z]+) -->", (docs / f).read_text(encoding="utf-8"))}

    # the Gallery page shows the pictures; the Comparison page and the home page every slot of the comparison
    assert used("gallery", "gallery.md") == {"pictures"} and not used("bench", "gallery.md")
    assert used("bench", "comparison.md", "index.md") == set(benchmark.SLOTS) and not used("gallery", "comparison.md")
    # the site's hook reads the version of page.json that the pages write, and the same name for files
    hook = (docs / "_hooks" / "la_docs.py").read_text(encoding="utf-8")
    assert f"BENCH_FORMAT = {page.FORMAT}\n" in hook and f'BENCH_FILE = "{page.FILE}"' in hook


def test_crop_window_shows_the_densest_part_of_a_large_canvas():
    dense = [item(f"a{k}", 1500 + k % 5 * 10, 600 + k // 5 * 10) for k in range(25)]
    x, y, w, h = page.crop_window(problem(dense + [item("b", 100, 100)], width=1800, height=800))
    assert (w, h) == (600, 400) and x <= 1500 and x + w >= 1540 and y <= 600 and y + h >= 640
    assert page.crop_window(problem(dense, width=1000, height=700)) is None    # legible as a whole
    html = page.shot({"img": "a.png", "size": [1800, 800]}, "alt", "cap", crop=[1200, 400, 600, 400],
                            canvas=[1800, 800])
    assert 'class="shot crop"' in html and 'data-crop="0.6667,0.5000,0.3333,0.5000"' in html
    assert 'style="width:300.00%;left:-200.00%;top:-100.00%"' in html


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
    assert read_json(out / "results.json")["perf"]["rows"][0]["passed"] is False
    # the same from the stored results (no solver runs)
    assert report.main([str(out / "results.json"), "--previous", str(keep)]) == 0
    assert "beyond 2%: 0 values better, 0 worse" in capsys.readouterr().out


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


