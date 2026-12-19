"""The run of the public comparison: every method on every problem, measured the same way.

    python -m bench.compare run --engine rust/target/release/label-anything [--runs 5] [--out bench-report/compare]

**Methods** (``METHODS``): Label Anything (Rust and TypeScript at their defaults) and eight well-known tools:
ggrepel, adjustText, textalloc, Vega's label transform, ECharts, d3fc, QGIS and MapLibre GL JS. Each tool runs with its defaults
(``bench/baselines/README.md`` lists the few settings that differ and why).

**The same input.** Every method gets the problem's label boxes, the points in priority order and the label area.
The unlabeled points and the edges are told to the tools that can avoid obstacles in their own way (as points,
circles or lines). A tool that treats them as forbidden can lose most of its labels to them where another tool
merely pays a cost, so each of those tools solves a problem twice, with the obstacles and without, and the
result with more readable labels counts (``soft``: ``hard`` = told, ``ignore`` = left out); the page says which.

**The same clock.** The time of a method is that of its own solve call, without starting a process, reading the
problem or translating it: the median of ``--runs`` solves after one warm-up solve in the same process, on one
thread. Tools that run as a script (Node, R, PyQGIS) repeat the solve inside the script.

**The same judge.** ``bench/eval`` scores every result with exact geometry (``measures`` picks what the comparison
reports); ``bench/render.py`` draws it with what it counts marked.

Output: ``results.json`` (every measure), ``results/``, ``metrics/``, ``img/`` (one vector drawing per result) and
``page.json``, what the documentation's Comparison page shows (``bench/compare/page.py``).
"""
from __future__ import annotations

import argparse
import os
import shlex
import shutil
import statistics
import sys
import time
from pathlib import Path

from ..baselines import BASELINES, Unsupported
from ..baselines.results import baseline_info
from ..common import paths
from ..common.jsonio import read_json, write_json
from ..eval import evaluate

METHODS = ("rust", "ts", "ggrepel", "adjusttext", "textalloc", "vega-label", "echarts", "d3fc", "qgis", "maplibre")
"""Label Anything (Rust and TypeScript), then the tools in the order of the page."""
SCRIPTED = ("vega-label", "ggrepel", "d3fc", "echarts", "qgis", "maplibre")
"""Tools that run as a script (Node, R, PyQGIS): the script warms up and repeats the solve itself."""
THREADS = ("RAYON_NUM_THREADS", "OMP_NUM_THREADS", "OPENBLAS_NUM_THREADS", "MKL_NUM_THREADS", "NUMEXPR_NUM_THREADS",
           "VECLIB_MAXIMUM_THREADS")
"""Set to 1 for the run (``python -m bench.compare`` does so before numpy loads): every method on one thread."""


def single_thread() -> None:
    for k in THREADS:
        os.environ[k] = "1"


# ---------------------------------------------------------------------------
# problems
# ---------------------------------------------------------------------------
def discover(root: Path, only: list[str] | None = None) -> list[dict]:
    """The problems under ``root`` in the order of their groups (``bench/compare/problems.py``)."""
    from .problems import GROUPS

    out = []
    for group, group_title, _makers, _sources in GROUPS:
        man_path = root / group / "scenario.json"
        if not man_path.exists():
            continue
        for c in read_json(man_path)["configs"]:
            if only and c["name"] not in only:
                continue
            files = {k: man_path.parent / v for k, v in c["files"].items()}
            out.append({"group": group, "group_title": group_title, "name": c["name"], "title": c["title"],
                        "kind": c["kind"], "description": c["description"], "n_items": c["n_items"], **files})
    return out


def obstacles(problem: dict) -> dict[str, int]:
    """How many unlabeled points and edges (the lines of a line chart) a problem has."""
    n = {"points": 0, "lines": 0}
    for layer in (problem.get("obstacles") or {}).get("vector", []):
        n["points"] += len(layer.get("points", []))
        n["lines"] += len(layer.get("polylines", []))
    return n


# ---------------------------------------------------------------------------
# measures
# ---------------------------------------------------------------------------
def measures(m: dict) -> dict:
    """The comparison's measures of one evaluated result (``bench/eval``, with ``obstacle_cover``): what the result is
    worth to a reader, not how a method got there (where it puts labels, whether it draws leaders), and all
    defined without reference to any tool's settings.

    Four shares say what becomes of each point's label (the evaluator's ``outcome``); every point is in exactly
    one of them, so they add up to 1:

    * ``readable_rate``: a label a reader can read and assign to its point: drawn, nearer to its own point than
      to any other, and not lost to a conflict,
    * ``ambiguous``: a label that stands nearer to another data point, labeled or not, than to its own (a
      leader attributes its label),
    * ``in_conflict``: a label lost to a conflict: over a labeled point's mark or off the label area, or the less
      important of two labels that overlap, whose leaders cross or one of which has a leader through the other's
      text (a leader through a point or across the empty corner of a label's box is none),
    * ``unlabeled``: no label.

    One says what the labels cost the rest of the picture:

    * ``covered``: the share of the obstacles' area that lies under labels. The obstacles are what a label may
      cover but should not (the classes that are not hard: here the unlabeled points, the edges of the graphs and
      the lines of the line chart); a point counts with the area of its mark, an edge with its length × its width,
      whatever the kind of obstacle.

    ``total``, ``placed`` and ``counts`` hold the numbers of points behind the shares."""
    o, n = m["outcome"], m["summary"]["total"]
    soft = [v for v in m["coverage"].values() if v.get("area") and not v.get("hard")]
    area = sum(v["area"] for v in soft)
    return {"total": n, "placed": m["summary"]["placed"],
            "counts": {"readable": o["readable"], "ambiguous": o["ambiguous"], "in_conflict": o["conflict"],
                       "unlabeled": o["omitted"]},
            "readable_rate": o["readable"] / n if n else None, "ambiguous": o["ambiguous"] / n if n else None,
            "in_conflict": o["conflict"] / n if n else None, "unlabeled": o["omitted"] / n if n else None,
            "covered": sum(v["covered_area"] for v in soft) / area if area else None}


def shown(marks: dict | None) -> dict | None:
    """The evaluator's marks that the comparison's images draw: what its measures count (conflicts, ambiguous
    labels, covered points), not what only the regression suite measures by thresholds of Label Anything
    (labels a little nearer to their own point, labels or leaders close to each other)."""
    if marks is None:
        return None
    return {**marks, "ambiguous": [a for a in marks.get("ambiguous", []) if a["level"] == "misattributed"],
            "close": [], "tight_leaders": []}


# ---------------------------------------------------------------------------
# solving and timing
# ---------------------------------------------------------------------------
def _reported(res: dict) -> float | None:
    v = (res.get("stats") or {}).get("runtime_ms")
    return float(v) if isinstance(v, (int, float)) else None


def solve_timed(solver, problem: dict, path: Path, res_path: Path, truth: dict | None, runs: int,
                timeout: float) -> tuple[dict, dict, dict | None]:
    """One method on one problem by the protocol of the module text: the result, its timing ``{"median",
    "runs", "warmup"}`` (ms) and, for a tool that was tried with and
    without the obstacles, which counts and what both gave (``{"soft", "tried"}``)."""
    from ..run import choose_soft, has_soft_classes

    def call(options):
        res, _wall = solver.solve(problem, path, res_path, timeout, options)
        return res

    options, choice, first = None, None, None
    if solver.kind == "baseline":
        options = {"soft": "hard"}
        if solver.baseline.uses_obstacles and has_soft_classes(problem, path):
            mode, first, _wall, choice = choose_soft(
                solver, problem, path, res_path, timeout, truth,
                score=lambda m: (m["outcome"]["readable"], -m["outcome"]["conflict"]))
            options = {"soft": mode}
    scripted = solver.kind == "baseline" and solver.baseline.name in SCRIPTED
    if scripted:  # the script warms up and repeats in its own process
        res = call({**options, "repeat": runs})
        times = (res.get("stats") or {}).get("runtime_runs") or []
    else:
        # External CLIs warm up internally. For Python, the chosen obstacle trial
        # already warmed up the solver if both obstacle modes were tried.
        if solver.kind != "external" and first is None:
            call(options)
        times = []
        for _ in range(runs):
            res = call(options)
            times.append(_reported(res))
    if len(times) != runs or any(t is None for t in times):
        raise ValueError(f"expected {runs} solve times, got {times!r}")
    return res, {"median": statistics.median(times), "runs": times, "warmup": True}, choice


def run_one(solver, p: dict, out: Path, runs: int, timeout: float) -> dict:
    problem = read_json(p["problem"])
    truth = read_json(p["truth"]) if p.get("truth") else None
    rel = Path(p["group"]) / f"{p['name']}.json"
    res_path = out / "results" / solver.name / rel
    entry = {"method": solver.name, "group": p["group"], "problem": p["name"]}
    try:
        res, timing, choice = solve_timed(solver, problem, p["problem"], res_path, truth, runs, timeout)
    except Unsupported as e:
        return {**entry, "skipped": str(e)}
    except Exception as e:  # noqa: BLE001 - reported on the page; the run goes on
        return {**entry, "error": f"{type(e).__name__}: {e}"}
    write_json(res_path, res, nd=3)
    m = evaluate(problem, res, truth, marks=True, removal_test=False, obstacle_cover=True)
    marks = shown(m.pop("marks", None))
    write_json(out / "metrics" / solver.name / rel, m, nd=6, indent=1)
    from ..gallery import write_svg

    files = {"background_svg": p.get("background_svg"), "background": p.get("background_png")}
    img = write_svg(problem, res, files, out, f"img/{solver.name}/{p['group']}__{p['name']}.svg",
                    f"{p['title']} · {solver.name}", marks)
    entry.update(measures=measures(m), time_ms=timing, image=img,
                 result=str(res_path.relative_to(out)), implementation=(res.get("stats") or {}).get("implementation"))
    if solver.kind == "baseline":
        info = baseline_info(res)
        entry["tool"] = {"soft": (choice or {}).get("soft"), "tried": (choice or {}).get("tried"),
                         "emulations": info["emulations"], "unsupported": info["unsupported"]}
    return entry


# ---------------------------------------------------------------------------
# the run
# ---------------------------------------------------------------------------
def build_solvers(engine: str | None, only: list[str] | None, require: bool, log=print):
    from ..run import Solver

    solvers, missing = [], {}
    for name in METHODS:
        if only and name not in only:
            continue
        if name == "ts":
            cli = paths.REPO / "ts/packages/cli/dist/main.js"
            if not shutil.which("node") or not cli.is_file():
                missing[name] = "requires Node.js and the built TypeScript CLI (npm ci && npm run build)"
                continue
            solvers.append(Solver(f"ts=node {shlex.quote(str(cli))} place {{problem}} -o {{result}} --warmup 1"))
            continue
        if name == "rust":
            if not engine:
                missing[name] = "no engine given (--engine PATH)"
                continue
            eng = shlex.quote(str(Path(engine).resolve()))
            solvers.append(Solver(f"rust={eng} place {{problem}} -o {{result}} --warmup 1"))
            continue
        if name in BASELINES:
            why = BASELINES[name].check()
            if why is not None:
                missing[name] = why
                continue
        solvers.append(Solver(name, None, "best"))
    if missing and require:
        raise SystemExit("; ".join(f"{k}: {v}" for k, v in missing.items()))
    for k, v in missing.items():
        log(f"skipping {k}: {v}")
    return solvers, missing


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(prog="python -m bench.compare run", description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--engine", help="Label Anything's Rust CLI (rust/target/release/label-anything)")
    ap.add_argument("--runs", type=int, default=5, help="timed solves per method and problem (default 5)")
    ap.add_argument("--only", action="append", help="run only this method (repeatable): " + ", ".join(METHODS))
    ap.add_argument("--problem", action="append", help="run only this problem (repeatable)")
    ap.add_argument("--require-tools", action="store_true",
                    help="fail when the engine or a tool is missing instead of leaving it out")
    ap.add_argument("--problems", default=str(paths.COMPARE))
    ap.add_argument("--out", default=str(paths.COMPARE_REPORT))
    ap.add_argument("--timeout", type=float, default=900.0, help="seconds per solve of the engine's CLI")
    a = ap.parse_args(argv)
    if a.runs < 1:
        ap.error('--runs must be positive')
    single_thread()
    out = Path(a.out)
    problems = discover(Path(a.problems), a.problem)
    if not problems:
        print("no problems found; run `python -m bench.compare build` first", file=sys.stderr)
        return 1
    solvers, missing = build_solvers(a.engine, a.only, a.require_tools)
    for old in ("results", "metrics", "img"):
        shutil.rmtree(out / old, ignore_errors=True)
    out.mkdir(parents=True, exist_ok=True)
    from ..gallery import commit
    from ..perf.runner import machine

    for s in solvers:
        s.warmup()
    report = {"generated_at": time.strftime("%Y-%m-%d %H:%M:%S"), "commit": commit(), "machine": machine(),
              "runs": a.runs, "methods": [s.name for s in solvers], "missing": missing,
              "versions": {s.name: s.baseline.version() for s in solvers if s.baseline is not None},
              "problems": [{**{k: p[k] for k in ("group", "group_title", "name", "title", "kind", "description",
                                                  "n_items")},
                            "canvas": read_json(p["problem"])["canvas"], **obstacles(read_json(p["problem"]))}
                           for p in problems],
              "results": []}
    for p in problems:
        for s in solvers:
            t0 = time.time()
            r = run_one(s, p, out, a.runs, a.timeout)
            report["results"].append(r)
            if "measures" in r:
                m = r["measures"]
                c = m["counts"]
                msg = (f"readable {c['readable']}/{m['total']}, ambiguous {c['ambiguous']}, "
                       f"in conflict {c['in_conflict']}, not labeled {c['unlabeled']}, "
                       f"{r['time_ms']['median']:.1f} ms")
            else:
                msg = ("n/a: " + r["skipped"]) if "skipped" in r else r["error"]
            print(f"{s.name:>10}  {p['name']}: {msg}  ({time.time() - t0:.1f} s)", flush=True)
    for name in ("NotoSans-Regular.ttf", "OFL.txt"):
        (out / "fonts").mkdir(exist_ok=True)
        shutil.copy2(paths.FONTS / name, out / "fonts" / name)
    write_json(out / "results.json", report, nd=6, indent=1)
    from .page import write_page

    page = write_page(out, report)
    shutil.rmtree(out / "tmp", ignore_errors=True)
    print(f"wrote {out / 'results.json'} and {page} (the documentation's Comparison page: mkdocs serve)")
    return 1 if any("error" in r for r in report["results"]) else 0
