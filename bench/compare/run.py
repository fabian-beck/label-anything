"""The run of the public comparison: every method on every problem, measured the same way.

    python -m bench.compare run --engine rust/target/release/label-anything [--runs 5] [--out bench-report/compare]
                                [--cache DIR [--fresh]]

**Methods** (``METHODS``): Label Anything (Rust and TypeScript at their defaults, the Rust engine also at the
aggressiveness levels ``low`` and ``high``: ``LEVELS``) and eight well-known tools: ggrepel, adjustText, textalloc,
Vega's label transform, ECharts, d3fc, QGIS and MapLibre GL JS. Each tool runs with its defaults
(``bench/baselines/README.md`` lists the few settings that differ and why).

**The same input.** Every method gets the problem's label boxes, the points in priority order and the label area.
The unlabeled points and the edges are told to the tools that can avoid obstacles in their own way (as points,
circles or lines). Such a tool knows only forbidden areas where Label Anything pays a cost for covering them: told
the obstacles, it may lose labels to them; not told them, it covers them freely. So each of those tools
(``OBSTACLE_TOOLS``) is two methods, both solved, timed, scored and shown: ``<tool>`` avoids the unlabeled points and
edges (``soft``: ``hard``) and ``<tool>-ignore`` is not told them (``soft``: ``ignore``).

**The same clock.** The time of a method is that of its own solve call, without starting a process, reading the
problem or translating it: the median of ``--runs`` solves after one warm-up solve in the same process, on one
thread. Tools that run as a script (Node, R, PyQGIS) repeat the solve inside the script.

**The same judge.** ``bench/eval`` scores every result with exact geometry (``measures`` picks what the comparison
reports); ``bench/render.py`` draws it with what it counts marked, each kind of mark one the page can switch off
(``render.ISSUES``).

**Only what changed is solved again** (``--cache DIR``, ``bench/compare/cache.py``): Label Anything is solved in every
run; another tool's result and times on a problem are reused from DIR while the problem, the tool and the protocol are
unchanged, and scored and drawn again. ``--fresh`` solves everything (releases). ``python -m bench.compare plan``
names the tools that a run with the same arguments has something to solve for.

Output: ``results.json`` (every measure), ``results/``, ``metrics/``, ``img/`` (one vector drawing per result) and
``page.json``, what the documentation's Comparison page shows (``bench/compare/page.py``).
"""
from __future__ import annotations

import argparse
import os
import shlex
import shutil
import statistics
import subprocess
import sys
import time
from pathlib import Path

from .. import render
from ..baselines import BASELINES, Unsupported
from ..baselines.results import baseline_info
from ..common import paths
from ..common.jsonio import read_json, write_json
from ..eval import evaluate
from ..page import save_svg
from .cache import Cache

TOOLS = ("ggrepel", "adjusttext", "textalloc", "vega-label", "echarts", "d3fc", "qgis", "maplibre")
"""The other tools, in the order of the page."""
OBSTACLE_TOOLS = ("ggrepel", "adjusttext", "textalloc", "vega-label", "qgis", "maplibre")
"""The tools that can avoid obstacles (``Baseline.uses_obstacles``), each two methods: ``<tool>`` avoids the
unlabeled points and edges, ``<tool>-ignore`` (``IGNORE``) is not told them. ECharts and d3fc compare labels only with
each other: one method each."""
IGNORE = "-ignore"
METHODS = ("rust", "ts", "rust-low", "rust-high",
           *(m for t in TOOLS for m in ((t, t + IGNORE) if t in OBSTACLE_TOOLS else (t,))))
"""Label Anything (Rust and TypeScript, then the Rust engine at the other levels), then the tools in the order of the
page, each that can avoid obstacles avoiding them and then ignoring them."""
LEVELS = {"rust-low": "low", "rust-high": "high"}
"""The Rust engine at another aggressiveness level than the default (``medium``), with that level's ladder
(``bench/compare/problems.py``, ``ladder``)."""
SCRIPTED = ("vega-label", "ggrepel", "d3fc", "echarts", "qgis", "maplibre")
"""Tools that run as a script (Node, R, PyQGIS): the script warms up and repeats the solve itself."""
THREADS = ("RAYON_NUM_THREADS", "OMP_NUM_THREADS", "OPENBLAS_NUM_THREADS", "MKL_NUM_THREADS", "NUMEXPR_NUM_THREADS",
           "VECLIB_MAXIMUM_THREADS")
"""Set to 1 for the run (``python -m bench.compare`` does so before numpy loads): every method on one thread."""


def single_thread() -> None:
    for k in THREADS:
        os.environ[k] = "1"


def tool(method: str) -> str:
    """The tool a method runs: ``textalloc`` for ``textalloc-ignore``; any other method is its own."""
    base = method[: -len(IGNORE)]
    return base if method.endswith(IGNORE) and base in OBSTACLE_TOOLS else method


def soft(method: str) -> str:
    """How a method's tool meets the unlabeled points and edges (``bench/baselines/scene.py``): ``ignore``, not told
    them, or ``hard``, told them as forbidden (a tool that avoids no obstacles is told none either way)."""
    return "ignore" if tool(method) != method else "hard"


def chosen(method: str, only: list[str] | None) -> bool:
    """Whether ``--only`` selects the method: by its name, or by its tool's (both methods of a tool)."""
    return not only or method in only or tool(method) in only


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
      to any other labeled point, and not lost to a conflict,
    * ``ambiguous``: a label that stands nearer to another labeled point than to its own, so that it reads as
      that point's (a leader attributes its label; an unlabeled point has no label to be mistaken for, and what a
      label costs it is ``covered``),
    * ``in_conflict``: a label lost to a conflict: over a labeled point's mark or off the label area, or the less
      important of two labels that overlap, whose leaders cross or one of which has a leader through the other's
      text (a leader through a point or across the empty corner of a label's box is none),
    * ``unlabeled``: no label.

    One says what the labels cost the rest of the picture:

    * ``covered``: the share of the obstacles' area that lies under labels. The obstacles are what a label may
      cover but should not (the classes that are not hard: here the unlabeled points, the edges of the graphs, the
      lines of the line chart and the path of the connected scatterplot); a point counts with the area of its mark,
      an edge with its length × its width, whatever the kind of obstacle.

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
    """The evaluator's marks that the comparison's images draw: what its measures count, each label as the outcome
    counts it, and nothing else.

    * In conflict: the labels lost to a conflict (outlined) and their leaders where these are in one; the overlaps
      and crossings of leaders that a lost label is part of; and, in the conflict's colour (``over_marks``), the
      marks of labeled points under the text of a label (that label is lost: it lies over the mark). The more
      important of two colliding labels stays readable and is not outlined.
    * Ambiguous: the labels counted ambiguous, with the labeled point each reads as. A label that is in a conflict
      of its own as well (over a mark, off the label area) counts, and is marked, as in conflict.
    * Covered: the unlabeled points under the text of a label, the obstacles that ``covered`` counts.

    Not what only the regression suite measures by thresholds of Label Anything: labels a little nearer to their
    own point or to an unlabeled one, labels or leaders close to each other."""
    if marks is None:
        return None
    outcome = marks["outcome"]
    lost, ambiguous = set(outcome["conflict"]), set(outcome["ambiguous"])

    def of_lost(places: list, pairs: list) -> list:  # the marks of the pairs of labels a lost label is part of
        return [q for q, pair in zip(places, pairs, strict=True) if lost.intersection(pair)]

    covered = marks.get("covered", [])
    return {**marks,
            "labels": outcome["conflict"],
            "leaders": [i for i in marks.get("leaders", []) if i in lost],
            "overlaps": of_lost(marks.get("overlaps", []), marks.get("overlap_labels", [])),
            "crossings": of_lost(marks.get("crossings", []), marks.get("crossing_labels", [])),
            "ambiguous": [{**a, "point": a["item"]} for a in marks.get("ambiguous", [])
                          if "item" in a and a["label"] in ambiguous],
            "covered": [c for c in covered if not c.get("labeled")],
            "over_marks": [c for c in covered if c.get("labeled")],
            "close": [], "tight_leaders": []}


# ---------------------------------------------------------------------------
# solving and timing
# ---------------------------------------------------------------------------
def _reported(res: dict) -> float | None:
    v = (res.get("stats") or {}).get("runtime_ms")
    return float(v) if isinstance(v, (int, float)) else None


def solve_timed(solver, problem: dict, path: Path, res_path: Path, runs: int, timeout: float) -> tuple[dict, dict]:
    """One method on one problem by the protocol of the module text: the result and its timing ``{"median", "runs",
    "warmup"}`` (ms). A tool's method meets the obstacles as ``solver.soft`` says (``soft``)."""
    def call(options):
        res, _wall = solver.solve(problem, path, res_path, timeout, options)
        return res

    options = {"soft": solver.soft} if solver.kind == "baseline" else None
    scripted = solver.kind == "baseline" and solver.baseline.name in SCRIPTED
    if scripted:  # the script warms up and repeats in its own process
        res = call({**options, "repeat": runs})
        times = (res.get("stats") or {}).get("runtime_runs") or []
    else:
        if solver.kind != "external":  # external CLIs warm up internally
            call(options)
        times = []
        for _ in range(runs):
            res = call(options)
            times.append(_reported(res))
    if len(times) != runs or any(t is None for t in times):
        raise ValueError(f"expected {runs} solve times, got {times!r}")
    return res, {"median": statistics.median(times), "runs": times, "warmup": True}


def run_one(solver, p: dict, out: Path, runs: int, timeout: float, cache: Cache | None = None) -> dict:
    """One method on one problem: solved, or (another tool, with ``cache``) its entry reused; then scored and
    drawn. A reused row has ``measured``, the run that solved it."""
    problem = read_json(p["problem"])
    truth = read_json(p["truth"]) if p.get("truth") else None
    rel = Path(p["group"]) / f"{p['name']}.json"
    res_path = out / "results" / solver.name / rel
    entry = {"method": solver.name, "group": p["group"], "problem": p["name"]}
    cached = cache if solver.kind == "baseline" else None
    kept = cached.lookup(solver.name, p)[0] if cached is not None else None
    if kept is not None:
        entry["measured"] = kept["measured"]
        if "skipped" in kept:
            return {**entry, "skipped": kept["skipped"]}
        res, timing = kept["result"], kept["time_ms"]
    else:
        try:
            res, timing = solve_timed(solver, problem, p["problem"], res_path, runs, timeout)
        except Unsupported as e:
            if cached is not None:
                cached.store(solver.name, p, solver.baseline.version(), skipped=str(e))
            return {**entry, "skipped": str(e)}
        except Exception as e:  # noqa: BLE001 - reported on the page; the run goes on
            return {**entry, "error": f"{type(e).__name__}: {e}"}
        if cached is not None:
            cached.store(solver.name, p, solver.baseline.version(), result=res, time_ms=timing)
    write_json(res_path, res, nd=3)
    m = evaluate(problem, res, truth, marks=True, removal_test=False, obstacle_cover=True)
    marks = shown(m.pop("marks", None))
    write_json(out / "metrics" / solver.name / rel, m, nd=6, indent=1)
    svg = render.standalone_svg(problem, res, p.get("background_svg"), p.get("background_png"),
                                title=f"{p['title']} · {solver.name}", marks=marks, toggles=True)
    img = save_svg(svg, problem, out, f"img/{solver.name}/{p['group']}__{p['name']}.svg")
    entry.update(measures=measures(m), time_ms=timing, image=img,
                 result=str(res_path.relative_to(out)), implementation=(res.get("stats") or {}).get("implementation"))
    if solver.kind == "baseline":
        info = baseline_info(res)
        entry["tool"] = {"name": solver.baseline.name,
                         "soft": solver.soft if solver.baseline.name in OBSTACLE_TOOLS else None,
                         "emulations": info["emulations"], "unsupported": info["unsupported"]}
    return entry


# ---------------------------------------------------------------------------
# the run
# ---------------------------------------------------------------------------
def build_solvers(engine: str | None, only: list[str] | None, require: bool, log=print,
                  cached: frozenset[str] | set[str] = frozenset()):
    """The methods of the run and the ones left out with the reason; ``cached``: other tools every row of which is
    reused (``plan``), which need not be installed."""
    from ..run import Solver

    solvers, missing = [], {}
    for name in METHODS:
        if not chosen(name, only):
            continue
        if name == "ts":
            cli = paths.REPO / "ts/packages/cli/dist/main.js"
            if not shutil.which("node") or not cli.is_file():
                missing[name] = "requires Node.js and the built TypeScript CLI (npm ci && npm run build)"
                continue
            solvers.append(Solver(f"ts=node {shlex.quote(str(cli))} place {{problem}} -o {{result}} --warmup 1"))
            continue
        if name == "rust" or name in LEVELS:
            if not engine:
                missing[name] = "no engine given (--engine PATH)"
                continue
            eng = shlex.quote(str(Path(engine).resolve()))
            level = ""
            if name in LEVELS:  # the level and its ladder, as the problems carry that of the default
                from .problems import ladder

                lv = LEVELS[name]
                level = f" --aggressiveness {lv} --degrade {','.join(ladder(lv))}"
            solvers.append(Solver(f"{name}={eng} place {{problem}} -o {{result}} --warmup 1{level}"))
            continue
        t = tool(name)
        if t in BASELINES and name not in cached:
            why = BASELINES[t].check()
            if why is not None:
                missing[name] = why
                continue
        s = Solver(t, soft(name))
        s.name = name  # the method: the tool, and how it meets the obstacles
        solvers.append(s)
    if missing and require:
        raise SystemExit("; ".join(f"{k}: {v}" for k, v in missing.items()))
    for k, v in missing.items():
        log(f"skipping {k}: {v}")
    return solvers, missing


def plan(problems: list[dict], only: list[str] | None, cache: Cache | None) -> dict[str, dict]:
    """For each method of another tool in the run: ``solve``, the problems it is solved on, with the reason, and
    ``reused``, the entries reused for the others (by problem name). Without a cache every method is solved on every
    problem."""
    out = {}
    for name in METHODS:
        if tool(name) not in BASELINES or not chosen(name, only):
            continue
        todo, reused = [], {}
        for p in problems:
            if cache is None:
                todo.append((p, "no cache"))
                continue
            e, why = cache.lookup(name, p)
            if e is None:
                todo.append((p, why))
            else:
                reused[p["name"]] = e
        out[name] = {"solve": todo, "reused": reused}
    return out


def _log_plan(todo: dict[str, dict], log) -> None:
    for name, t in todo.items():
        why: dict[str, int] = {}
        for _p, w in t["solve"]:
            why[w] = why.get(w, 0) + 1
        log(f"{name:>17}  reused {len(t['reused'])}, solved {len(t['solve'])}"
            + (" (" + ", ".join(f"{w}: {n}" for w, n in why.items()) + ")" if why else ""))


def _parser(prog: str, text: str) -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(prog=prog, description=text, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--engine", help="Label Anything's Rust CLI (rust/target/release/label-anything)")
    ap.add_argument("--runs", type=int, default=5, help="timed solves per method and problem (default 5)")
    ap.add_argument("--only", action="append",
                    help="run only this method, or both methods of this tool (repeatable): " + ", ".join(METHODS))
    ap.add_argument("--problem", action="append", help="run only this problem (repeatable)")
    ap.add_argument("--require-tools", action="store_true",
                    help="fail when the engine or a tool that has something to solve is missing instead of leaving "
                         "it out")
    ap.add_argument("--problems", default=str(paths.COMPARE))
    ap.add_argument("--out", default=str(paths.COMPARE_REPORT))
    ap.add_argument("--timeout", type=float, default=900.0, help="seconds per solve of the engine's CLI")
    ap.add_argument("--cache", metavar="DIR",
                    help="keep the other tools' results in DIR and solve a tool on a problem again only when what "
                         "its result depends on changed (bench/compare/cache.py)")
    ap.add_argument("--fresh", action="store_true",
                    help="with --cache: solve every tool on every problem again and write the entries anew")
    return ap


def commit() -> str:
    """The commit checked out (in a workflow started by another one, ``GITHUB_SHA`` names the newest commit of the
    default branch instead), else ``GITHUB_SHA``."""
    try:
        sha = subprocess.run(["git", "rev-parse", "HEAD"], cwd=paths.REPO, capture_output=True, text=True,
                             check=True).stdout.strip()
    except (OSError, subprocess.CalledProcessError):
        sha = ""
    return (sha or os.environ.get("GITHUB_SHA", "") or "unknown")[:7]


def _setup(argv, prog: str, text: str):
    ap = _parser(prog, text)
    a = ap.parse_args(argv)
    if a.runs < 1:
        ap.error("--runs must be positive")
    if a.fresh and not a.cache:
        ap.error("--fresh needs --cache")
    from ..perf.runner import machine

    measured = {"generated_at": time.strftime("%Y-%m-%d %H:%M:%S"), "commit": commit(), "machine": machine()}
    cache = Cache(Path(a.cache), a.runs, measured, a.fresh) if a.cache else None
    return a, measured, cache


def plan_main(argv=None) -> int:
    """``python -m bench.compare plan``: the other tools that a run with the same arguments has something to solve
    for, on one line (for CI: which toolchains to install); what each method reuses and solves on stderr."""
    a, _measured, cache = _setup(argv, "python -m bench.compare plan", plan_main.__doc__)
    problems = discover(Path(a.problems), a.problem)
    if not problems:
        print("no problems found; run `python -m bench.compare build` first", file=sys.stderr)
        return 1
    todo = plan(problems, a.only, cache)
    _log_plan(todo, lambda m: print(m, file=sys.stderr))
    print(" ".join(dict.fromkeys(tool(n) for n, t in todo.items() if t["solve"])))
    return 0


def main(argv=None) -> int:
    a, measured, cache = _setup(argv, "python -m bench.compare run", __doc__)
    single_thread()
    out = Path(a.out)
    problems = discover(Path(a.problems), a.problem)
    if not problems:
        print("no problems found; run `python -m bench.compare build` first", file=sys.stderr)
        return 1
    todo = plan(problems, a.only, cache)
    if cache is not None:
        _log_plan(todo, print)
    solvers, missing = build_solvers(a.engine, a.only, a.require_tools,
                                     cached={n for n, t in todo.items() if not t["solve"]})
    for old in ("results", "metrics", "img"):
        shutil.rmtree(out / old, ignore_errors=True)
    out.mkdir(parents=True, exist_ok=True)
    solving = [s for s in solvers if s.name not in todo or todo[s.name]["solve"]]
    for s in solving:
        s.warmup()
    versions = {}
    for s in solvers:
        if s.baseline is not None:
            versions[s.name] = (s.baseline.version() if s in solving
                                else next(iter(todo[s.name]["reused"].values()))["version"])
    report = {**measured, "runs": a.runs, "methods": [s.name for s in solvers], "missing": missing,
              "versions": versions,
              "problems": [{**{k: p[k] for k in ("group", "group_title", "name", "title", "kind", "description",
                                                  "n_items")},
                            "canvas": read_json(p["problem"])["canvas"], **obstacles(read_json(p["problem"]))}
                           for p in problems],
              "results": []}
    for p in problems:
        for s in solvers:
            t0 = time.time()
            r = run_one(s, p, out, a.runs, a.timeout, cache)
            report["results"].append(r)
            if "measures" in r:
                m = r["measures"]
                c = m["counts"]
                msg = (f"readable {c['readable']}/{m['total']}, ambiguous {c['ambiguous']}, "
                       f"in conflict {c['in_conflict']}, not labeled {c['unlabeled']}, "
                       f"{r['time_ms']['median']:.1f} ms")
            else:
                msg = ("n/a: " + r["skipped"]) if "skipped" in r else r["error"]
            if "measured" in r:
                msg += f", reused from {r['measured']['generated_at'][:10]} ({r['measured']['commit']})"
            print(f"{s.name:>17}  {p['name']}: {msg}  ({time.time() - t0:.1f} s)", flush=True)
    if cache is not None and not a.only and not a.problem:
        for f in cache.prune({cache.path(n, p) for n in todo for p in problems}):
            print(f"removed {f} (no longer in the comparison)")
    write_json(out / "results.json", report, nd=6, indent=1)
    from .page import write_page

    page = write_page(out, report)
    shutil.rmtree(out / "tmp", ignore_errors=True)
    print(f"wrote {out / 'results.json'} and {page} (the documentation's Comparison page: mkdocs serve)")
    return 1 if any("error" in r for r in report["results"]) else 0
