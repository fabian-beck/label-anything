"""Runner of the regression suite: solve every problem with every solver, evaluate, render, report.

    python bench/run.py [--suite quick|full] [--solver SPEC ...] [--engine PATH] [--ts] [--wasm]
                        [--runs 7] [--baseline-runs 1] [--scenario NN ...] [--out bench-report]
                        [--perf] [--previous OLD/results.json] [--no-render] [--timeout 600]

The suite tests Label Anything itself, release by release: every feature on problems from open
data, the hard rules, the parity of the implementations and the performance targets. The
comparison with other labeling tools is a separate, smaller benchmark: ``bench/compare``.

Solvers (``--solver``, repeatable; default: the built-in references ``naive`` and ``greedy``):

* ``naive`` / ``greedy``                 built-in Python references (bench/solvers/),
* ``NAME=COMMAND``                       external command template with ``{problem}`` and
                                         ``{result}`` placeholders, e.g.
                                         ``rust=label-anything place {problem} -o {result}``,
* ``textalloc`` / ``adjusttext`` /       an adapter of bench/baselines, to look at one tool on one
  ``vega-label`` / ``ggrepel`` /         of the suite's problems (skipped with a message when its
  ``d3fc`` / ``echarts`` / ``qgis`` /    toolchain is missing).
  ``maplibre``

Solvers named ``rust``, ``wasm`` or ``ts`` (optionally ``-suffix``) are Label Anything
implementations: they must keep the hard rules, and get the performance targets and the parity
check. ``--engine PATH`` adds ``rust=PATH place {problem} -o {result} --warmup N``, ``--ts`` and
``--wasm`` the engines of the TypeScript CLI, ``--references`` ``naive`` and ``greedy``.

Problems are discovered from ``bench/out/problems/*/scenario.json``: the quick suite
takes the configs marked ``quick`` (one small config per scenario) and the quick
sequences of scenario 11; the full suite takes everything. Each (solver, problem) is
run ``--runs`` times (the Python solvers ``--baseline-runs`` times);
runtime = median and p95 (nearest rank) of the wall time of the process, warm-up solves
included, and of ``stats.runtime_ms``;
the last result is evaluated (and compared with the first for determinism). Sequences
are solved frame by frame with ``warm_start`` = the previous result, every previous
box and leader shifted by its anchor's movement. A solver that cannot express a problem at all
is reported "n/a" with the reason.

``--perf`` measures the performance targets (bench/perf), ``--previous`` adds the
changes against an earlier results.json and prints them. Both only report. The exit code is
1 when a solver failed on a problem ("n/a" is not a failure), or when a result of a Label
Anything implementation, frames of sequences included, breaks a hard rule or the result schema.

Output: ``<out>/results.json`` (all metrics), ``<out>/results/…`` (result JSON),
``<out>/metrics/…``, ``<out>/img/…``.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import shlex
import shutil
import statistics
import subprocess
import sys
import threading
import time
from pathlib import Path

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from bench import render  # noqa: E402
from bench import report as rep  # noqa: E402
from bench.baselines import BASELINES, Unsupported  # noqa: E402
from bench.baselines.results import baseline_info  # noqa: E402
from bench.baselines.scene import SOFT_MODES, build_scene  # noqa: E402
from bench.common import paths  # noqa: E402
from bench.common.jsonio import read_json, write_json  # noqa: E402
from bench.common.model import load_problem  # noqa: E402
from bench.eval import evaluate, evaluate_sequence  # noqa: E402
from bench.perf import implementation  # noqa: E402
from bench.solvers import greedy, naive  # noqa: E402

BUILTIN = {"naive": naive.solve, "greedy": greedy.solve}
BUILTIN_NAMES = set(BUILTIN) | set(BASELINES)
REFERENCES = ["naive", "greedy"]
RULES = ("hard_violations", "schema_errors")  # what a result of Label Anything must have none of
fmt = rep.fmt


# ---------------------------------------------------------------------------
# discovery
# ---------------------------------------------------------------------------
def discover(root: Path, suite: str, scenarios: list[str] | None):
    """The problems and sequences of ``suite`` under ``root``."""
    problems, sequences = [], []
    for man_path in sorted(root.glob("*/scenario.json")):
        man = read_json(man_path)
        sc = man["scenario"]
        if scenarios and not any(sc == s or sc.startswith(s.zfill(2) + "-") or sc.startswith(s + "-")
                                 for s in scenarios):
            continue
        for c in man.get("configs", []):
            if c.get("sequence_frame"):
                continue
            if suite == "full" or c.get("quick"):
                problems.append({"scenario": sc, "title": man.get("title", sc), "config": c["name"],
                                 "description": c.get("description", ""), "n_items": c.get("n_items"),
                                 "path": man_path.parent / c["files"]["problem"],
                                 "truth": (man_path.parent / c["files"]["truth"]) if "truth" in c["files"] else None,
                                 "background_png": (man_path.parent / c["files"]["background_png"])
                                 if "background_png" in c["files"] else None})
        for s in man.get("sequences", []):
            if suite == "full" or s.get("quick"):
                sequences.append({"scenario": sc, "title": man.get("title", sc), "name": s["name"],
                                  "manifest": man_path.parent / s["manifest"]})
    return problems, sequences


def _rel(p: Path) -> str:
    try:
        return str(Path(p).resolve().relative_to(paths.REPO))
    except ValueError:
        return str(p)


# ---------------------------------------------------------------------------
# solving
# ---------------------------------------------------------------------------
def run_command(args: list[str], timeout: float) -> tuple[int, str, float, float | None]:
    """Run ``args``; returns the exit code, stderr, the wall time in ms and the peak resident memory of the
    process in MB (``None`` where ``os.wait4`` is missing). The child is reaped by a thread blocked in
    ``wait4``, so the measurement adds no polling delay to the wall time."""
    if not hasattr(os, "wait4"):  # pragma: no cover - Windows
        t0 = time.perf_counter()
        r = subprocess.run(args, capture_output=True, text=True, timeout=timeout)
        return r.returncode, r.stderr, (time.perf_counter() - t0) * 1000.0, None
    t0 = time.perf_counter()
    proc = subprocess.Popen(args, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True)
    err: list[str] = []
    drain = threading.Thread(target=lambda: err.append(proc.stderr.read()), daemon=True)
    drain.start()
    waited: dict = {}
    reap = threading.Thread(target=lambda: waited.setdefault("w", os.wait4(proc.pid, 0)), daemon=True)
    reap.start()
    reap.join(timeout)
    if reap.is_alive():
        proc.kill()
        reap.join()
        drain.join()
        proc.returncode = -9
        raise subprocess.TimeoutExpired(args, timeout)
    wall = (time.perf_counter() - t0) * 1000.0
    _pid, status, usage = waited["w"]
    proc.returncode = os.waitstatus_to_exitcode(status)
    drain.join()
    proc.stderr.close()
    rss = usage.ru_maxrss / (1024.0 * 1024.0) if sys.platform == "darwin" else usage.ru_maxrss / 1024.0
    return proc.returncode, "".join(err), wall, rss


class Solver:
    """A built-in baseline (naive, greedy), a third-party baseline or an external command."""

    def __init__(self, spec: str, soft: str = "best"):
        self.soft = soft  # third-party baselines: how soft classes reach the tool (hard | ignore | best)
        self.last_rss_mb: float | None = None  # peak resident memory of the last external run
        self.cmd = None
        self.fn = None
        self.baseline = None
        if spec in BUILTIN:
            self.name, self.kind = spec, "builtin"
            self.fn = lambda problem, _path, _options=None, f=BUILTIN[spec]: f(problem)
        elif spec in BASELINES:
            self.name, self.kind = spec, "baseline"
            self.baseline = BASELINES[spec]
            self.fn = lambda problem, path, options=None, b=self.baseline: b.solve(problem, path, options)
        elif "=" in spec:
            self.name, self.cmd = spec.split("=", 1)
            self.kind = "external"
        else:
            raise SystemExit(f"unknown solver {spec!r} (built-ins: {', '.join(sorted(BUILTIN_NAMES))}; "
                             "or NAME=COMMAND)")

    @property
    def is_baseline(self) -> bool:
        return self.kind in ("builtin", "baseline")

    @property
    def is_la(self) -> bool:
        return self.kind == "external" and implementation(self.name) is not None

    def warmup(self) -> None:
        """One-time tool start-up (imports, font registration) outside the timed runs."""
        if self.baseline is not None:
            mod = self.baseline.load()
            if hasattr(mod, "warmup"):
                mod.warmup()

    def solve(self, problem: dict, problem_path: Path, result_path: Path, timeout: float,
              options: dict | None = None) -> tuple[dict, float]:
        """Solve and time one problem; ``options`` (baselines only) from ``Baseline.sequence_options``."""
        result_path.parent.mkdir(parents=True, exist_ok=True)
        if self.fn is not None:
            t0 = time.perf_counter()
            res = self.fn(problem, problem_path, options)
            wall = (time.perf_counter() - t0) * 1000.0
            write_json(result_path, res, nd=3)
            return res, wall
        cmd = self.cmd.format(problem=shlex.quote(str(problem_path)), result=shlex.quote(str(result_path)))
        code, err, wall, self.last_rss_mb = run_command(shlex.split(cmd), timeout)
        if code != 0:
            if err.rstrip().endswith("(unsupported)"):
                # a documented limit of the implementation (e.g. no JPEG decoder for the TypeScript
                # engine in Node.js): n/a with the reason, like a baseline that cannot run a problem
                raise Unsupported(err.strip()[:500])
            raise RuntimeError(f"{self.name} failed ({code}): {err.strip()[:500]}")
        return read_json(result_path), wall


def has_soft_classes(problem: dict, problem_path: Path) -> bool:
    """Whether the problem has obstacle classes with a cost (neither hard nor ignored) for labels: only then do
    the two soft emulations of the baselines differ."""
    return any(n.feature == "soft-classes" for n in build_scene(problem, problem_path, soft="ignore").notes)


def choose_soft(solver: Solver, problem: dict, problem_path: Path, result_path: Path, timeout: float,
                truth: dict | None, score=None, trials: dict | None = None) -> tuple[str, dict, float, dict]:
    """Solve with soft classes avoided like hard ones and with them left out, and keep the emulation under which
    the tool does better by its own result (``pick_soft``). Returns the mode, its result and wall time and what
    both gave; raises ``Unsupported`` only when the tool cannot run the problem either way. ``trials``, when
    given, receives the result of each mode that ran."""
    runs, why = {}, None
    for mode in SOFT_MODES:
        try:
            res, wall = solver.solve(problem, problem_path, result_path, timeout, {"soft": mode})
        except Unsupported as e:
            why = e
            continue
        runs[mode] = (res, wall, evaluate(problem, res, truth, removal_test=False))
    if not runs:
        raise why
    best, choice = pick_soft({m: r[2] for m, r in runs.items()}, score)
    write_json(result_path, runs[best][0], nd=3)
    if trials is not None:
        trials.update({m: r[0] for m, r in runs.items()})
    return best, runs[best][0], runs[best][1], choice


def pick_soft(metrics: dict[str, dict], score=None) -> tuple[str, dict]:
    """Of the metrics of a tool's results under each soft emulation (``{mode: metrics}``), the mode under which
    the tool does better by its own result: more usable labels (priority-weighted, ``usable_weighted``), then
    fewer conflicts, then ``hard``; or by ``score``, a function of the metrics that returns what to maximize.
    Returns the mode and ``{"soft": mode, "tried": what each mode gave}``."""
    if score is None:
        def score(m):
            return round(m["summary"]["usable_weighted"] or 0.0, 9), -(m["summary"]["hard_conflicts"] or 0)
    best = max(metrics, key=lambda mode: (*score(metrics[mode]), mode == "hard"))
    tried = {m: {**{k: metrics[m]["summary"][k] for k in ("placed", "usable", "usable_weighted", "hard_conflicts")},
                 "outcome": metrics[m]["outcome"]} for m in metrics}
    return best, {"soft": best, "tried": tried}


def pct(vals: list[float], q: float) -> float:
    s = sorted(vals)
    k = max(0, min(len(s) - 1, math.ceil(q * len(s)) - 1))
    return s[k]


def digest(res: dict) -> str:
    """Of the placements by value: an implementation writes 3, another 3.0."""
    keep = [{k: p.get(k) for k in ("id", "placed", "box", "leader")} for p in res.get("placements", [])]
    keep = json.loads(json.dumps(keep), parse_int=float)
    return hashlib.sha256(json.dumps(keep, sort_keys=True).encode()).hexdigest()[:16]


def _base_entry(solver: Solver, prob_entry: dict) -> dict:
    return {"solver": solver.name, "kind": rep.kind(solver.name), "scenario": prob_entry["scenario"],
            "config": prob_entry["config"], "problem": _rel(prob_entry["path"]), "n_items": prob_entry["n_items"]}


def run_problem(solver: Solver, prob_entry: dict, out: Path, runs: int, timeout: float, do_render: bool) -> dict:
    problem = read_json(prob_entry["path"])
    rel = Path(prob_entry["scenario"]) / prob_entry["config"]
    res_path = out / "results" / solver.name / rel.with_suffix(".json")
    walls, reported, digests, rss = [], [], [], []
    res = None
    error = None
    entry = _base_entry(solver, prob_entry)
    truth = read_json(prob_entry["truth"]) if prob_entry["truth"] else None
    options, choice = None, None
    if solver.kind == "baseline":
        mode = solver.soft
        if mode == "best" and not (solver.baseline.uses_obstacles and has_soft_classes(problem, prob_entry["path"])):
            mode = "hard"
        if mode == "best":
            try:
                mode, res, wall, choice = choose_soft(solver, problem, prob_entry["path"], res_path, timeout, truth)
            except Unsupported as e:
                entry["skipped"] = str(e)
                return entry
            except Exception as e:  # noqa: BLE001 - report and continue
                entry["error"] = f"{type(e).__name__}: {e}"
                return entry
            if runs == 1:  # the chosen run is the timed one
                walls.append(wall)
                rt = (res.get("stats") or {}).get("runtime_ms")
                if isinstance(rt, (int, float)):
                    reported.append(float(rt))
                digests.append(digest(res))
                runs = 0
        options = {"soft": mode}
    for _ in range(runs):
        try:
            res, wall = solver.solve(problem, prob_entry["path"], res_path, timeout, options)
        except Unsupported as e:
            entry["skipped"] = str(e)
            return entry
        except Exception as e:  # noqa: BLE001 - report and continue
            error = f"{type(e).__name__}: {e}"
            break
        walls.append(wall)
        rt = (res.get("stats") or {}).get("runtime_ms")
        if isinstance(rt, (int, float)):
            reported.append(float(rt))
        digests.append(digest(res))
        if solver.kind == "external" and solver.last_rss_mb is not None:
            rss.append(solver.last_rss_mb)
    if error is not None or res is None:
        entry["error"] = error
        return entry
    metrics = evaluate(problem, res, truth, marks=do_render)
    marks = metrics.pop("marks", None)  # drawn into the images, not written with the metrics
    metrics["runtime"]["wall_ms"] = {"median": statistics.median(walls), "p95": pct(walls, 0.95), "runs": walls}
    if reported:
        metrics["runtime"]["reported_ms"] = {"median": statistics.median(reported), "p95": pct(reported, 0.95)}
    if rss:
        metrics["runtime"]["peak_rss_mb"] = {"median": statistics.median(rss), "max": max(rss)}
    metrics["deterministic"] = len(set(digests)) == 1
    mpath = out / "metrics" / solver.name / rel.with_suffix(".json")
    write_json(mpath, metrics, nd=6, indent=1)
    entry.update({"result": str(res_path.relative_to(out)), "metrics": str(mpath.relative_to(out)),
                  "summary": metrics["summary"], "runtime": metrics["runtime"]["wall_ms"],
                  "runtime_reported": metrics["runtime"].get("reported_ms"),
                  "peak_rss_mb": metrics["runtime"].get("peak_rss_mb"),
                  "deterministic": metrics["deterministic"], "digest": digests[-1],
                  "implementation": (res.get("stats") or {}).get("implementation")})
    if solver.kind == "baseline":
        entry["baseline"] = {**baseline_info(res), "soft": options["soft"]}
        if choice is not None:
            entry["baseline"]["soft_choice"] = choice["tried"]
    if do_render:
        img = out / "img" / solver.name / rel.with_suffix(".png")
        img.parent.mkdir(parents=True, exist_ok=True)
        render.render_png(problem, res, prob_entry["background_png"], marks=marks).save(img, optimize=True)
        entry["image"] = str(img.relative_to(out))
    return entry


def shifted_warm_start(prev_problem: dict, prev_result: dict, problem: dict) -> dict:
    """Previous placements with every box and leader shifted by its anchor's movement between the frames."""
    pa = {it.id: it.ref for it in load_problem(prev_problem).items}
    na = {it.id: it.ref for it in load_problem(problem).items}
    out = []
    for p in prev_result.get("placements", []):
        i = p["id"]
        if i not in na or i not in pa:
            continue
        q = {"id": i, "placed": bool(p.get("placed"))}
        if p.get("placed") and "box" in p:
            dx, dy = na[i][0] - pa[i][0], na[i][1] - pa[i][1]
            b = p["box"]
            q["box"] = {"x": round(b["x"] + dx, 3), "y": round(b["y"] + dy, 3), "w": b["w"], "h": b["h"]}
            lead = p.get("leader")
            if isinstance(lead, dict) and lead.get("points") and "leaders" not in p:
                q["leader"] = {"style": lead.get("style"),
                               "points": [[round(x + dx, 3), round(y + dy, 3)] for x, y in lead["points"]]}
        out.append(q)
    return {"placements": out}


def run_sequence(solver: Solver, seq: dict, out: Path, timeout: float, do_render: bool) -> dict:
    man = read_json(seq["manifest"])
    base = seq["manifest"].parent
    frames, steps, per_frame, digests = [], [], [], []
    prev = None
    tmp = out / "tmp" / solver.name / seq["scenario"] / seq["name"]
    head = {"solver": solver.name, "kind": rep.kind(solver.name), "scenario": seq["scenario"], "sequence": seq["name"]}
    options = None
    if solver.baseline is not None:
        # one soft emulation for every frame, chosen on the first (as a host configures a tool once);
        # adjustText plans the whole sequence: one emulation and one iteration budget for all frames
        mode = solver.soft
        if mode == "best" and man["frames"]:
            f0 = base / man["frames"][0]["file"]
            p0 = read_json(f0)
            mode = "hard"
            if solver.baseline.uses_obstacles and has_soft_classes(p0, f0):
                try:
                    mode = choose_soft(solver, p0, f0, tmp / "soft-choice.json", timeout, None)[0]
                except Unsupported:
                    pass
                except Exception as e:  # noqa: BLE001
                    return {**head, "error": f"{type(e).__name__}: {e}"}
        try:
            options = solver.baseline.sequence_options([(read_json(base / fr["file"]), base / fr["file"])
                                                        for fr in man["frames"]], mode)
        except Unsupported as e:
            return {**head, "skipped": str(e)}
    for fr in man["frames"]:
        problem = read_json(base / fr["file"])
        if prev is not None and man.get("warm_start", True):
            problem = dict(problem)
            problem["warm_start"] = shifted_warm_start(prev[0], prev[1], problem)
        ppath = tmp / fr["file"]
        write_json(ppath, problem, nd=3)
        rpath = out / "results" / solver.name / seq["scenario"] / seq["name"] / fr["file"]
        try:
            res, wall = solver.solve(problem, ppath, rpath, timeout, options)
        except Unsupported as e:
            return {**head, "skipped": f"frame {fr['file']}: {e}"}
        except Exception as e:  # noqa: BLE001
            return {**head, "error": f"{type(e).__name__}: {e}"}
        frames.append((problem, res))
        steps.append(fr.get("step", "unknown"))
        digests.append(digest(res))
        placed = sum(1 for p in res.get("placements", []) if p.get("placed"))
        per_frame.append({"file": fr["file"], "items": len(problem["items"]), "placed": placed, "wall_ms": wall,
                          "runtime_ms": (res.get("stats") or {}).get("runtime_ms")})
        if implementation(solver.name):
            s = evaluate(problem, res, removal_test=False)["summary"]
            per_frame[-1].update({k: s[k] for k in RULES})
        prev = (problem, res)
    m = evaluate_sequence(frames, steps)
    entry = {**head, "metrics": m, "frames": per_frame,
             "digest": hashlib.sha256("".join(digests).encode()).hexdigest()[:16]}
    if options:
        entry["options"] = options
    if do_render and frames:
        imgs = []
        for k in (0, len(frames) // 2, len(frames) - 1):
            img = out / "img" / solver.name / seq["scenario"] / seq["name"] / f"frame{k:03d}.png"
            img.parent.mkdir(parents=True, exist_ok=True)
            marks = evaluate(frames[k][0], frames[k][1], removal_test=False, marks=True)["marks"]
            render.render_png(frames[k][0], frames[k][1], marks=marks).save(img, optimize=True)
            imgs.append(str(img.relative_to(out)))
        entry["images"] = imgs
    return entry


def build_solvers(a, log=print) -> tuple[list[Solver], dict[str, str]]:
    """Solvers from --solver / --engine / --references; adapters whose toolchain is missing are skipped."""
    specs: list[str] = list(a.solver or [])
    if a.engine:
        eng = shlex.quote(str(Path(a.engine).resolve()))
        if not any(s.split("=", 1)[0] == "rust" for s in specs):
            specs.insert(0, f"rust={eng} place {{problem}} -o {{result}} --warmup {a.warmup}")
    # the TypeScript CLI runs both JavaScript engines; every implementation reports a
    # steady-state solve after --warmup solves in the same process (a fresh process would
    # time loading fonts, first-touch memory and, for JavaScript, compiling the engine)
    ts_main = shlex.quote(str(Path(__file__).resolve().parent.parent / "ts/packages/cli/dist/main.js"))
    js = f"place {{problem}} -o {{result}} --warmup {a.warmup}"
    if a.ts and not any(s.split("=", 1)[0] == "ts" for s in specs):
        specs.append(f"ts=node {ts_main} {js}")
    if a.wasm and not any(s.split("=", 1)[0] == "wasm" for s in specs):
        specs.append(f"wasm=node {ts_main} {js} --engine wasm")
    if a.references:
        specs += [b for b in REFERENCES if b not in specs]
    if not specs:
        specs = ["naive", "greedy"]
    solvers, skipped = [], {}
    for spec in specs:
        if spec in BASELINES:
            why = BASELINES[spec].check()
            if why is not None:
                log(f"skipping baseline {spec}: {why}")
                skipped[spec] = why
                continue
        s = Solver(spec, a.baseline_soft)
        if any(t.name == s.name for t in solvers):
            raise SystemExit(f"duplicate solver name {s.name!r}")
        solvers.append(s)
    return solvers, skipped


def broken_rules(report: dict) -> list[str]:
    """The results of the Label Anything implementations, frames of sequences included, that break a hard rule
    or the result schema."""
    found = [(f"{r['solver']} {r['scenario']}/{r['config']}", r["summary"])
             for r in report["results"] if "summary" in r]
    found += [(f"{s['solver']} {s['scenario']}/{s['sequence']} {f['file']}", f)
              for s in report["sequences"] for f in s.get("frames", [])]
    return [f"{where}: {s.get('hard_violations') or 0} hard violations, {s.get('schema_errors') or 0} schema errors"
            for where, s in found if implementation(where.split()[0]) and any(s.get(k) for k in RULES)]


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--suite", choices=["quick", "full"], default="quick")
    ap.add_argument("--solver", action="append",
                    help="naive | greedy | NAME=COMMAND | an adapter of bench/baselines (repeatable)")
    ap.add_argument("--engine", help="Rust CLI binary: adds rust=ENGINE place {problem} -o {result}")
    ap.add_argument("--ts", action="store_true",
                    help="add ts= the TypeScript engine (ts/packages/cli, built with npm run build)")
    ap.add_argument("--wasm", action="store_true",
                    help="add wasm= the WebAssembly engine through the TypeScript CLI (npm run build:wasm)")
    ap.add_argument("--warmup", type=int, default=3,
                    help="warm-up solves before each timed rust/ts/wasm solve (steady state; default 3)")
    ap.add_argument("--references", action="store_true", help="add the built-in references naive and greedy")
    ap.add_argument("--runs", type=int, default=7, help="runs per problem (median and p95 runtime)")
    ap.add_argument("--baseline-runs", type=int, default=1, help="runs per problem for the baselines")
    ap.add_argument("--baseline-soft", choices=["best", *SOFT_MODES], default="best",
                    help="third-party baselines have no soft costs: soft classes are avoided like hard ones (hard), "
                         "left out (ignore), or per problem whichever gives the tool more usable labels (best, the "
                         "default; sequences: chosen on the first frame)")
    ap.add_argument("--scenario", action="append", help="restrict to scenario ids/names (repeatable)")
    ap.add_argument("--problems", default=str(paths.PROBLEMS))
    ap.add_argument("--out", default=str(paths.REPORT))
    ap.add_argument("--no-render", action="store_true")
    ap.add_argument("--timeout", type=float, default=600.0, help="seconds per external solver run")
    ap.add_argument("--perf", action="store_true", help="measure the performance targets (bench/perf)")
    ap.add_argument("--previous", help="results.json of an earlier run, as of the previous release: print the changes")
    ap.add_argument("--threshold", type=float, default=0.02,
                    help="relative change from which --previous calls a value better or worse")
    a = ap.parse_args(argv)
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    solvers, skipped = build_solvers(a)
    problems, sequences = discover(Path(a.problems), a.suite, a.scenario)
    if not problems and not sequences:
        print("no problems found; run `python -m bench.scenarios build` first", file=sys.stderr)
        return 1
    previous = read_json(a.previous) if a.previous else None
    from bench.perf.runner import machine

    report = {"generated_at": time.strftime("%Y-%m-%d %H:%M:%S"), "suite": a.suite, "runs": a.runs,
              "baseline_runs": a.baseline_runs, "solvers": [s.name for s in solvers], "python": sys.version.split()[0],
              "machine": machine(), "skipped_solvers": skipped,
              "baseline_versions": {s.name: s.baseline.version() for s in solvers if s.baseline is not None},
              "problems": [{k: (_rel(v) if isinstance(v, Path) else v) for k, v in p.items()} for p in problems],
              "results": [], "sequences": []}
    for s in solvers:
        s.warmup()
    for p in problems:
        for s in solvers:
            t0 = time.time()
            r = run_problem(s, p, out, a.baseline_runs if s.is_baseline else a.runs, a.timeout, not a.no_render)
            report["results"].append(r)
            if "skipped" in r:
                msg = f"n/a: {r['skipped']}"
            else:
                msg = r.get("error") or (f"placed {r['summary']['placed']}/{r['summary']['total']}, "
                                         f"hard {r['summary']['hard_violations']}, "
                                         f"wall {r['runtime']['median']:.1f} ms")
            print(f"{s.name:>10}  {p['scenario']}/{p['config']}: {msg}  ({time.time() - t0:.1f} s)", flush=True)
    for q in sequences:
        for s in solvers:
            t0 = time.time()
            r = run_sequence(s, q, out, a.timeout, not a.no_render)
            report["sequences"].append(r)
            if "skipped" in r:
                msg = f"n/a: {r['skipped']}"
            else:
                msg = r.get("error") or (f"nesting {fmt(r['metrics']['nesting_rate'], '{:.1%}')}, "
                                         f"displacement {fmt(r['metrics']['displacement_mean_px'], '{:.2f}')} px")
            print(f"{s.name:>10}  {q['scenario']}/{q['name']}: {msg}  ({time.time() - t0:.1f} s)", flush=True)
    if a.perf:
        from bench.perf.runner import run_perf

        report["perf"] = run_perf([(s.name, s.cmd) for s in solvers if s.is_la], timeout=a.timeout,
                                  log=lambda m: print(m, flush=True))
    if previous is not None:
        report["diff"] = rep.compare(previous, report, a.threshold)
    write_json(out / "results.json", report, nd=6, indent=1)
    shutil.rmtree(out / "tmp", ignore_errors=True)
    print(f"wrote {out / 'results.json'}")
    for line in rep.parity(report):
        print(line)
    if previous is not None:
        print("\n".join(rep.change_lines(report["diff"])))
    broken = broken_rules(report)
    for line in broken:
        print(f"BROKEN: {line}", file=sys.stderr)
    failed = any("error" in r for r in report["results"] + report["sequences"])
    return 1 if failed or broken else 0


if __name__ == "__main__":
    raise SystemExit(main())
