"""Ablation study: what each feature of the engine is worth (``python -m bench.ablation``).

A *variant* is the engine with one feature switched off (or, for features that are off by
default, switched on), expressed as a patch of the problem's options. Every variant solves
the same problems as the reference (the problems as they are) and is scored by the same
evaluator **against the unpatched problem**, so that one yardstick measures all of them:
a variant without the label margin is still charged for labels that stand too close.

Problems: the benchmark suite (``--suite``), its sequences, and with ``--extra`` the sample
problems of the conformance suite, the tutorials and the showcase, which exercise features
the benchmark scenarios lack (regions, windows, stubs, turned area labels, font classes,
leader styles, raster modes).

Quality is measured without a clock (``place --no-clock``: no wall-clock guard, the same
result on every machine); the runtime is the median ``stats.runtime_ms`` of ``--runs``
clocked solves on one thread. Sequences are solved frame by frame with warm starts, as by
the runner.

    python -m bench.ablation run --engine rust/target/release/label-anything --suite quick --extra
    python -m bench.ablation report            # bench-report/ablation/summary.md from the stored cells
    python -m bench.ablation list              # the variants

Cells (one variant on one problem) are cached in ``<out>/cells`` by the hash of the engine
binary, the patched problem and the command, so a run can be resumed and extended.

The study of November 2026 and what it decided: ``docs/project/ablation.md``, ADR
project/ablation. A feature that is added gets a variant here.
"""
from __future__ import annotations

import argparse
import concurrent.futures as cf
import copy
import hashlib
import json
import math
import os
import statistics
import subprocess
import sys
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    __package__ = "bench"

from .common import paths
from .common.jsonio import read_json, write_json
from .common.spec import effective_options

Patch = Callable[[dict, dict], "dict | None"]


# ---------------------------------------------------------------------------
# patches
# ---------------------------------------------------------------------------
def _set(problem: dict, dotted: str, value: Any) -> dict:
    out = copy.copy(problem)
    cur = out
    parts = dotted.split(".")
    for k in parts[:-1]:
        nxt = cur.get(k)
        cur[k] = dict(nxt) if isinstance(nxt, dict) else {}
        cur = cur[k]
    cur[parts[-1]] = value
    return out


def setp(**kv: Any) -> Patch:
    """Set options by dotted path (``__`` for the dot)."""
    def f(problem: dict, _opts: dict) -> dict:
        for k, v in kv.items():
            problem = _set(problem, k.replace("__", "."), v)
        return problem
    return f


def weight0(*names: str) -> Patch:
    return setp(**{f"weights__{n}": 0 for n in names})


def drop_steps(*prefixes: str) -> Patch:
    """The effective ladder without the steps that start with one of ``prefixes``; not applicable
    to a problem whose ladder has none of them."""
    def f(problem: dict, opts: dict) -> dict | None:
        ladder = list(opts.get("degrade") or [])
        kept = [s for s in ladder if not any(s.startswith(p) for p in prefixes)]
        if kept == ladder:
            return None
        return _set(problem, "degrade", kept or ["omit"])
    return f


def only_omit(problem: dict, _opts: dict) -> dict:
    return _set(problem, "degrade", ["omit"])


def drop_model(name: str, *, steps: tuple[str, ...] = ()) -> Patch:
    """The effective models without ``name`` (which also ends the ``auto`` preset's rule that adds
    distant labels to crowded problems), and the ladder without ``steps``."""
    def f(problem: dict, opts: dict) -> dict | None:
        models = list((opts.get("placement") or {}).get("models") or [])
        ladder = list(opts.get("degrade") or [])
        auto = opts.get("preset") == "auto" and "models" not in (problem.get("placement") or {})
        kept = [m for m in models if m != name]
        kept_ladder = [s for s in ladder if s not in steps]
        if kept == models and kept_ladder == ladder and not auto:
            return None
        if not kept:
            return None
        out = _set(problem, "placement.models", kept)
        if steps:
            out = _set(out, "degrade", kept_ladder or ["omit"])
        return out
    return f


def add_model(name: str) -> Patch:
    def f(problem: dict, opts: dict) -> dict | None:
        models = list((opts.get("placement") or {}).get("models") or [])
        if name in models:
            return None
        return _set(problem, "placement.models", models + [name])
    return f


def chain(*patches: Patch) -> Patch:
    def f(problem: dict, opts: dict) -> dict | None:
        changed = False
        for p in patches:
            q = p(problem, effective_options(problem))
            if q is not None:
                problem, changed = q, True
        return problem if changed else None
    return f


def avoid_soft(problem: dict, opts: dict) -> dict | None:
    """Every soft class weight of labels and leaders set to 0: obstacles that are not hard cost nothing."""
    out, changed = problem, False
    for who in ("label", "leader"):
        amap = (opts.get("avoid") or {}).get(who) or {}
        for k, v in amap.items():
            if isinstance(v, (int, float)) and not isinstance(v, bool) and v != 0 and k != "lower_items":
                out = _set(out, f"avoid.{who}.{k}", 0)
                changed = True
    return out if changed else None


# ---------------------------------------------------------------------------
# variants
# ---------------------------------------------------------------------------
@dataclass(frozen=True)
class Variant:
    name: str
    group: str
    what: str
    patch: Patch | None = None
    args: tuple[str, ...] = ()
    on: bool = False  # True: switches a feature *on* that is off by default


V = Variant
VARIANTS: list[Variant] = [
    V("reference", "reference", "the problems as they are"),
    # --- search ---------------------------------------------------------------------------
    V("no-local", "search", "no local search (solver.strategy greedy)", setp(solver__strategy="greedy")),
    V("local-x10", "search", "ten times the local-search budget", setp(solver__time_budget_ms=1000, solver__strategy="local"), on=True),
    V("no-ladder", "search", "no degradation ladder (degrade omit)", only_omit),
    V("no-lookahead", "search", "greedy without lookahead (weights.lookahead 0)", weight0("lookahead")),
    V("no-starve", "search", "greedy without the starvation term (weights.starve 0)", weight0("starve")),
    V("no-lookahead-starve", "search", "greedy without both", weight0("lookahead", "starve")),
    V("no-prune", "search", "no candidate pruning (placement.prune_factor 1e9)", setp(placement__prune_factor=1e9)),
    V("prune-2", "search", "stronger pruning (placement.prune_factor 2)", setp(placement__prune_factor=2), on=True),
    # --- ladder steps ---------------------------------------------------------------------
    V("no-alternatives", "ladder", "ladder without alternatives", drop_steps("alternatives")),
    V("no-wrap", "ladder", "ladder without wrap", drop_steps("wrap")),
    V("no-distant-step", "ladder", "ladder without distant", drop_steps("distant")),
    V("no-evict", "ladder", "ladder without evict_lower", drop_steps("evict_lower")),
    V("high", "ladder", "aggressiveness high", setp(placement__aggressiveness="high"), on=True),
    V("high-no-shrink", "ladder", "high without shrink",
      chain(setp(placement__aggressiveness="high"), drop_steps("shrink")), on=True),
    V("low", "ladder", "aggressiveness low", setp(placement__aggressiveness="low"), on=True),
    # --- candidates -----------------------------------------------------------------------
    V("no-slider", "candidates", "no slider positions (placement.slider_per_quadrant 0)", setp(placement__slider_per_quadrant=0)),
    V("slider-2", "candidates", "two slider samples per quadrant instead of four", setp(placement__slider_per_quadrant=2)),
    V("no-distant", "candidates", "no distant labels: neither the model nor the ladder step",
      drop_model("distant", steps=("distant",))),
    V("distant-upfront", "candidates", "distant model for every item from the start (no crowded rule)", add_model("distant"), on=True),
    V("no-seeds", "candidates", "no free-space seeds, on region maps either (placement.free_space_seeds false)",
      setp(placement__free_space_seeds=False)),
    V("seeds-everywhere", "candidates", "free-space seeds without a region map too (placement.free_space_seeds true)",
      setp(placement__free_space_seeds=True), on=True),
    V("distant-12", "candidates", "half the distant candidates kept (placement.k_distant 12)", setp(placement__k_distant=12)),
    V("distant-rings-2", "candidates", "two distant rings instead of four", setp(placement__distant_rings=2)),
    V("distant-dirs-8", "candidates", "eight distant directions instead of sixteen", setp(placement__distant_directions=8)),
    V("no-internal", "candidates", "no internal labels (placement.internal never)", setp(placement__internal="never")),
    V("no-area-rotation", "candidates", "area labels always horizontal (placement.area_rotation 0)", setp(placement__area_rotation=0)),
    V("no-fan", "candidates", "no fan columns (placement.fan off)", setp(placement__fan="off")),
    V("stubs", "candidates", "stubs on (placement.stubs auto)", setp(placement__stubs="auto"), on=True),
    V("no-max-foreign", "candidates", "no limit on a label's share in other regions (placement.max_foreign 1)", setp(placement__max_foreign=1)),
    V("position-fixed4", "candidates", "four positions only (top, right, bottom, left), no slider",
      setp(placement__position_order=["top", "right", "bottom", "left"], placement__slider_per_quadrant=0)),
    # --- spacing rules --------------------------------------------------------------------
    V("no-margin", "spacing", "no margin to other marks (defaults.margin 0, spacing kept at 0.4 em)",
      setp(defaults__margin=0, defaults__spacing="0.4em")),
    V("no-spacing", "spacing", "labels may touch (defaults.spacing 0)", setp(defaults__spacing=0)),
    V("spacing-margin", "spacing", "label spacing equal to the margin (0.2 em) instead of twice", setp(defaults__spacing="0.2em")),
    V("no-side-margin", "spacing", "no side margin (defaults.side_margin 0)", setp(defaults__side_margin=0)),
    V("own-nearest-items", "spacing", "own_nearest for items' marks only, not unlabeled points", setp(placement__own_nearest="items")),
    V("no-own-nearest", "spacing", "no own_nearest rule (placement.own_nearest false)", setp(placement__own_nearest=False)),
    V("no-leader-clearance", "spacing", "leaders keep no distance (leaders.clearance 0)", setp(leaders__clearance=0)),
    V("no-min-angle", "spacing", "no least angle between neighbouring leaders", setp(leaders__min_angle_between=0)),
    # --- cost terms -----------------------------------------------------------------------
    V("no-w-position", "cost", "weights.position 0", weight0("position")),
    V("no-w-distance", "cost", "weights.distance 0", weight0("distance")),
    V("no-w-leader-length", "cost", "weights.leader_length 0", weight0("leader_length")),
    V("no-w-bends", "cost", "weights.bends 0", weight0("bends")),
    V("no-w-shape", "cost", "weights.shape 0", weight0("shape")),
    V("no-w-edge", "cost", "weights.edge 0", weight0("edge")),
    V("no-w-ambiguity", "cost", "weights.ambiguity 0", weight0("ambiguity")),
    V("no-w-contrast", "cost", "weights.contrast 0", weight0("contrast")),
    V("no-w-straddle", "cost", "weights.straddle 0", weight0("straddle")),
    V("no-w-foreign", "cost", "weights.foreign 0", weight0("foreign")),
    V("no-w-leader-borders", "cost", "weights.leader_borders 0", weight0("leader_borders")),
    V("no-w-stability", "cost", "weights.stability 0 (warm starts still give candidates)", weight0("stability")),
    V("no-soft-classes", "cost", "soft obstacle classes cost nothing", avoid_soft),
    V("local-x0.1", "search", "a tenth of the local-search moves (solver.max_iterations 1000)", setp(solver__max_iterations=1000)),
    V("local-x0.3", "search", "three tenths of the local-search moves (solver.max_iterations 3000)", setp(solver__max_iterations=3000)),
    V("soft-crossings", "spacing", "leader crossings soft (avoid.leader.leaders 5)", setp(avoid__leader__leaders=5), on=True),
]
GROUPS = ("reference", "search", "ladder", "candidates", "spacing", "cost")
VARIANTS.sort(key=lambda v: GROUPS.index(v.group))  # (stable: the order within a group stays)
BY_NAME = {v.name: v for v in VARIANTS}

# what the summary keeps of a cell
KEEP = ("placed", "total", "placed_rate", "placed_weighted", "usable", "usable_rate", "usable_weighted",
        "hard_violations", "hard_conflicts", "hard_spacing", "leader_rate", "stub_rate", "leader_len_p90_em",
        "leader_len_max_em", "leaders_far", "ambiguity_rate", "position_rank_mean", "priority_inversions",
        "soft_coverage_mean", "clarity_unclear_rate", "clarity_misattributed_rate", "leadered_unclear_rate",
        "points_covered_rate", "labels_close_rate", "clutter", "labels_on_contrast_border", "internal_rate",
        "region_coverage", "label_lines_em", "leader_mark_touches", "clarity_weak_rate", "clarity_margin_p10_em",
        "leader_near_crossings", "leader_parallel", "labels_covering_points_rate", "clutter_leader_share")


# ---------------------------------------------------------------------------
# problems
# ---------------------------------------------------------------------------
EXTRA_DIRS = (("conformance", "conformance/problems"), ("tutorials", "examples/tutorials/problems"),
              ("showcase", "examples/showcase"))


def discover(suite: str, extra: bool, scenarios: list[str] | None, max_items: int, min_items: int = 0):
    from .run import discover as bench_discover

    problems, sequences = [], []
    if suite != "none":
        ps, sequences = bench_discover(paths.PROBLEMS, suite, scenarios)
        for p in ps:
            if p["n_items"] is not None and not min_items <= p["n_items"] <= max_items:
                continue
            problems.append({"key": f"{p['scenario']}/{p['config']}", "group": p["scenario"], "path": p["path"],
                             "truth": p["truth"]})
        sequences = [{"key": f"{s['scenario']}/{s['name']}", "group": s["scenario"], "manifest": s["manifest"]}
                     for s in sequences]
    if extra:
        for group, rel in EXTRA_DIRS:
            if scenarios and group not in scenarios:
                continue
            for f in sorted((paths.REPO / rel).glob("*.json")):
                try:
                    doc = read_json(f)
                except ValueError:
                    continue
                if not isinstance(doc, dict) or "items" not in doc:
                    continue
                problems.append({"key": f"{group}/{f.stem}", "group": group, "path": f, "truth": None})
    return problems, sequences


def absolute_paths(problem: dict, base: Path) -> dict:
    """File references of a problem made absolute: the patched copy lies elsewhere."""
    obs = problem.get("obstacles")
    if not isinstance(obs, dict):
        return problem
    out = copy.copy(problem)
    out["obstacles"] = obs = dict(obs)
    for kind, key in (("svg", "path"), ("raster", "source")):
        src = obs.get(kind)
        many = isinstance(src, list)
        lst = src if many else [src] if isinstance(src, dict) else []
        new = []
        for s in lst:
            ref = s.get(key) if isinstance(s, dict) else None
            # (a raster source is a file path, a data: URL or base64)
            if isinstance(ref, str) and len(ref) < 1024 and not ref.startswith("data:") and not os.path.isabs(ref) \
                    and (base / ref).is_file():
                s = {**s, key: str((base / ref).resolve())}
            new.append(s)
        if lst:
            obs[kind] = new if many else new[0]
    return out


# ---------------------------------------------------------------------------
# solving one cell
# ---------------------------------------------------------------------------
def _digest(res: dict) -> str:
    return hashlib.sha256(json.dumps(res.get("placements"), sort_keys=True).encode()).hexdigest()[:16]


def _engine_id(engine: str) -> str:
    st = os.stat(engine)
    return f"{st.st_size}-{int(st.st_mtime)}"


def _child_cpu_ms() -> float:
    import resource

    u = resource.getrusage(resource.RUSAGE_CHILDREN)
    return (u.ru_utime + u.ru_stime) * 1000.0


def _solve(engine: str, variant: Variant, problem_path: Path, result_path: Path, *, clock: bool, warmup: int = 0,
           timeout: float = 900.0) -> dict:
    cmd = [engine, "place", str(problem_path), "-o", str(result_path), *variant.args]
    if not clock:
        cmd.append("--no-clock")
    if warmup:
        cmd += ["--warmup", str(warmup)]
    env = {**os.environ, "RAYON_NUM_THREADS": "1"}
    r = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout, env=env)
    if r.returncode != 0:
        raise RuntimeError(f"{variant.name} on {problem_path.name}: exit {r.returncode}: {r.stderr.strip()[:400]}")
    return read_json(result_path)


def _patched(variant: Variant, original: dict) -> dict | None:
    if variant.patch is None:
        return original
    return variant.patch(original, effective_options(original))


def _stats(res: dict) -> dict:
    st = res.get("stats") or {}
    return {"iterations": st.get("iterations"), "candidates": st.get("candidates"), "total_cost": st.get("total_cost"),
            "strategy_used": st.get("strategy_used"), "degraded": st.get("degraded"),
            "time_guard_hit": st.get("time_guard_hit")}


def run_cell(engine: str, vname: str, prob: dict, out: str, runs: int) -> dict:
    """One variant on one problem: the kept metrics, the digest of the placements and the runtime."""
    from .eval import evaluate

    variant = BY_NAME[vname]
    original = absolute_paths(read_json(prob["path"]), Path(prob["path"]).parent)
    patched = _patched(variant, original)
    cell_path = Path(out) / "cells" / vname / (prob["key"].replace("/", "__") + ".json")
    head = {"variant": vname, "problem": prob["key"], "group": prob["group"]}
    if patched is None:
        return {**head, "applies": False}
    key = hashlib.sha256(json.dumps([_engine_id(engine), patched, variant.args, runs],
                                    sort_keys=True).encode()).hexdigest()[:20]
    if cell_path.exists():
        cached = read_json(cell_path)
        if cached.get("key") == key:
            return cached
    with tempfile.TemporaryDirectory(prefix="la-ablation-") as d:
        pp, rp = Path(d) / "problem.json", Path(d) / "result.json"
        pp.write_text(json.dumps(patched), encoding="utf-8")
        try:
            res = _solve(engine, variant, pp, rp, clock=False)
            times, cpus, guard = [], [], False
            for _ in range(runs):
                c0 = _child_cpu_ms()
                t = _solve(engine, variant, pp, rp, clock=True, warmup=1).get("stats") or {}
                cpus.append((_child_cpu_ms() - c0) / 2.0)  # two solves in the process
                if isinstance(t.get("runtime_ms"), (int, float)):
                    times.append(float(t["runtime_ms"]))
                guard = guard or bool(t.get("time_guard_hit"))
        except Exception as e:  # noqa: BLE001 - report and continue
            return {**head, "applies": True, "error": f"{type(e).__name__}: {e}"}
    truth = read_json(prob["truth"]) if prob.get("truth") else None
    try:
        m = evaluate(original, res, truth)
    except Exception as e:  # noqa: BLE001 - a problem the evaluator cannot read
        return {**head, "applies": True, "error": f"evaluator: {type(e).__name__}: {e}"}
    s = m["summary"]
    cell = {**head, "applies": True, "key": key, "digest": _digest(res),
            "metrics": {k: s.get(k) for k in KEEP},
            "text": {k: (m.get("text") or {}).get(k) for k in ("wrapped", "alternative", "truncated", "shrunk")},
            "stats": _stats(res), "runtime_ms": statistics.median(times) if times else None,
            # processor time of one solve (with its share of the start-up): steadier than the clock under load
            "cpu_ms": min(cpus) if cpus else None, "bends_mean": (m.get("leaders") or {}).get("bends_mean"),
            "guard_when_clocked": guard}
    write_json(cell_path, cell, nd=6)
    return cell


def run_sequence_cell(engine: str, vname: str, seq: dict, out: str) -> dict:
    """One variant on one sequence: frames solved in order with warm starts (clocked, as a host runs them)."""
    from .eval import evaluate, evaluate_sequence
    from .run import shifted_warm_start

    variant = BY_NAME[vname]
    man = read_json(seq["manifest"])
    base = Path(seq["manifest"]).parent
    cell_path = Path(out) / "cells" / vname / (seq["key"].replace("/", "__") + ".seq.json")
    head = {"variant": vname, "problem": seq["key"], "group": seq["group"], "sequence": True}
    first = read_json(base / man["frames"][0]["file"])
    if _patched(variant, first) is None:
        return {**head, "applies": False}
    key = hashlib.sha256(json.dumps([_engine_id(engine), vname, variant.args,
                                     json.dumps(_patched(variant, first), sort_keys=True)],
                                    sort_keys=True).encode()).hexdigest()[:20]
    if cell_path.exists():
        cached = read_json(cell_path)
        if cached.get("key") == key:
            return cached
    frames, steps, digests, times = [], [], [], []
    placed = total = guards = 0
    prev = None
    with tempfile.TemporaryDirectory(prefix="la-ablation-") as d:
        pp, rp = Path(d) / "problem.json", Path(d) / "result.json"
        for fr in man["frames"]:
            original = absolute_paths(read_json(base / fr["file"]), base)
            if prev is not None and man.get("warm_start", True):
                original = {**original, "warm_start": shifted_warm_start(prev[0], prev[1], original)}
            patched = _patched(variant, original) or original
            pp.write_text(json.dumps(patched), encoding="utf-8")
            try:
                res = _solve(engine, variant, pp, rp, clock=True)
            except Exception as e:  # noqa: BLE001
                return {**head, "applies": True, "error": f"{type(e).__name__}: {e}"}
            frames.append((original, res))
            steps.append(fr.get("step", "unknown"))
            digests.append(_digest(res))
            st = res.get("stats") or {}
            placed += sum(1 for p in res.get("placements", []) if p.get("placed"))
            total += len(original["items"])
            times.append(float(st.get("runtime_ms") or 0.0))
            guards += bool(st.get("time_guard_hit"))
            prev = (original, res)
    sm = evaluate_sequence(frames, steps)
    picks = sorted({0, len(frames) // 2, len(frames) - 1})
    evs = [evaluate(frames[k][0], frames[k][1], removal_test=False)["summary"] for k in picks]

    def mean(k):
        vals = [e[k] for e in evs if isinstance(e.get(k), (int, float))]
        return sum(vals) / len(vals) if vals else None

    cell = {**head, "applies": True, "key": key,
            "digest": hashlib.sha256("".join(digests).encode()).hexdigest()[:16],
            "metrics": {"placed_rate": placed / total if total else None,
                        "displacement_mean_em": sm.get("displacement_mean_em"), "flip_rate": sm.get("flip_rate"),
                        "added_total": sm.get("added_total"), "removed_total": sm.get("removed_total"),
                        "nesting_rate": sm.get("nesting_rate"),
                        **{k: mean(k) for k in ("usable_rate", "usable_weighted", "clarity_unclear_rate",
                                                 "points_covered_rate", "labels_close_rate", "leader_rate")},
                        "hard_violations": sum(e["hard_violations"] for e in evs),
                        "hard_conflicts": sum(e["hard_conflicts"] for e in evs),
                        "hard_spacing": sum(e["hard_spacing"] for e in evs)},
            "runtime_ms": sum(times), "frames": len(frames), "guards": guards}
    write_json(cell_path, cell, nd=6)
    return cell


# ---------------------------------------------------------------------------
# report
# ---------------------------------------------------------------------------
def load_cells(out: Path) -> dict[str, dict[str, dict]]:
    cells: dict[str, dict[str, dict]] = {}
    for f in sorted((out / "cells").glob("*/*.json")):
        c = read_json(f)
        cells.setdefault(c["variant"], {})[c["problem"]] = c
    return cells


def _geo(ratios: list[float]) -> float | None:
    ratios = [r for r in ratios if r and r > 0]
    return math.exp(sum(math.log(r) for r in ratios) / len(ratios)) if ratios else None


def compare(ref: dict[str, dict], var: dict[str, dict], groups: set[str] | None = None) -> dict:
    """A variant against the reference over the problems both solved (optionally of ``groups``)."""
    keys = [k for k in var if k in ref and "metrics" in var[k] and "metrics" in ref[k]
            and (groups is None or var[k]["group"] in groups)]
    single = [k for k in keys if not var[k].get("sequence")]
    seqs = [k for k in keys if var[k].get("sequence")]

    def d(k, name):
        a, b = ref[k]["metrics"].get(name), var[k]["metrics"].get(name)
        return (b - a) if isinstance(a, (int, float)) and isinstance(b, (int, float)) else None

    def mean_d(ks, name, scale=1.0):
        vals = [x for x in (d(k, name) for k in ks) if x is not None]
        return scale * sum(vals) / len(vals) if vals else None

    def sum_d(ks, name):
        vals = [x for x in (d(k, name) for k in ks) if x is not None]
        return sum(vals) if vals else 0

    # (a measure moved: the digest also covers the explanations of omitted labels)
    changed = [k for k in keys if any(var[k]["metrics"][m] != ref[k]["metrics"][m]
                                     for m in var[k]["metrics"] if m in ref[k]["metrics"])]
    out = {
        "problems": len(keys), "changed": len(changed), "changed_keys": changed,
        "usable": sum_d(single, "usable"), "usable_ref": sum(ref[k]["metrics"]["usable"] for k in single),
        "usable_pp": mean_d(single, "usable_rate", 100), "usable_weighted_pp": mean_d(single, "usable_weighted", 100),
        "better": sum(1 for k in single if (d(k, "usable") or 0) > 0),
        "worse": sum(1 for k in single if (d(k, "usable") or 0) < 0),
        "conflicts": sum_d(keys, "hard_conflicts"), "spacing": sum_d(keys, "hard_spacing"),
        "unclear_pp": mean_d(single, "clarity_unclear_rate", 100),
        "covered_pp": mean_d(single, "points_covered_rate", 100),
        "close_pp": mean_d(single, "labels_close_rate", 100),
        "leader_pp": mean_d(single, "leader_rate", 100),
        "leader_p90_em": mean_d(single, "leader_len_p90_em"),
        "inversions": sum_d(single, "priority_inversions"),
        "soft_cover_pp": mean_d(single, "soft_coverage_mean", 100),
        "position_rank": mean_d(single, "position_rank_mean"),
        "clutter_rel": None,
        "runtime": _geo([var[k]["runtime_ms"] / ref[k]["runtime_ms"] for k in single
                         if var[k].get("runtime_ms") and ref[k].get("runtime_ms")]),
        "runtime_sum": (sum(var[k]["runtime_ms"] for k in single if var[k].get("runtime_ms") and ref[k].get("runtime_ms"))
                        / max(1e-9, sum(ref[k]["runtime_ms"] for k in single
                                        if var[k].get("runtime_ms") and ref[k].get("runtime_ms")))) if single else None,
        "cpu": _geo([var[k]["cpu_ms"] / ref[k]["cpu_ms"] for k in single if var[k].get("cpu_ms") and ref[k].get("cpu_ms")]),
        "cpu_sum": (sum(var[k]["cpu_ms"] for k in single if var[k].get("cpu_ms") and ref[k].get("cpu_ms"))
                    / max(1e-9, sum(ref[k]["cpu_ms"] for k in single if var[k].get("cpu_ms") and ref[k].get("cpu_ms")))),
        "weak_pp": mean_d(single, "clarity_weak_rate", 100),
        "seq": len(seqs),
        "seq_placed_pp": mean_d(seqs, "placed_rate", 100),
        "seq_displacement_em": mean_d(seqs, "displacement_mean_em"),
        "seq_flip_pp": mean_d(seqs, "flip_rate", 100),
        "seq_churn": sum_d(seqs, "added_total") + sum_d(seqs, "removed_total"),
        "seq_runtime": _geo([var[k]["runtime_ms"] / ref[k]["runtime_ms"] for k in seqs
                             if var[k].get("runtime_ms") and ref[k].get("runtime_ms")]),
    }
    cl = [var[k]["metrics"]["clutter"] / ref[k]["metrics"]["clutter"] for k in single
          if ref[k]["metrics"].get("clutter") and var[k]["metrics"].get("clutter")]
    out["clutter_rel"] = _geo(cl)
    return out


def _f(v, fmt="{:+.2f}", none="·"):
    if v is None:
        return none
    if isinstance(v, float) and abs(v) < 0.005 and "+" in fmt:
        return "0"
    return fmt.format(v)


def report(out: Path) -> str:
    cells = load_cells(out)
    ref = cells.get("reference")
    if not ref:
        raise SystemExit("no reference cells: run the variant `reference` first")
    lines = ["# Ablation summary", "",
             f"{len(ref)} problems and sequences. Every number is the variant minus the reference "
             "(`pp` = percentage points, mean over the problems; counts are sums). Runtime is the geometric "
             "mean of the per-problem ratios.", ""]
    head = ("| variant | changed | usable labels | usable pp | weighted pp | better / worse | conflicts | spacing | "
            "unclear pp | covered pp | close pp | leaders pp | inversions | runtime × | seq. moved em | seq. churn | seq. runtime × |")
    summary = {}
    group = None
    for v in VARIANTS:
        if v.name == "reference" or v.name not in cells:
            continue
        c = compare(ref, cells[v.name])
        summary[v.name] = {"group": v.group, "what": v.what, "on": v.on, **c,
                           "by_group": {g: compare(ref, cells[v.name], {g})
                                        for g in sorted({x["group"] for x in ref.values()})}}
        if v.group != group:
            group = v.group
            lines += ["", f"## {group}", "", head, "|" + "---|" * 17]
        lines.append(
            f"| `{v.name}` | {c['changed']}/{c['problems']} | {_f(c['usable'], '{:+d}')} | {_f(c['usable_pp'])} | "
            f"{_f(c['usable_weighted_pp'])} | {c['better']} / {c['worse']} | {_f(c['conflicts'], '{:+d}')} | "
            f"{_f(c['spacing'], '{:+d}')} | {_f(c['unclear_pp'])} | {_f(c['covered_pp'])} | {_f(c['close_pp'])} | "
            f"{_f(c['leader_pp'])} | {_f(c['inversions'], '{:+d}')} | {_f(c['runtime'], '{:.2f}')} | "
            f"{_f(c['seq_displacement_em'], '{:+.3f}')} | {_f(c['seq_churn'], '{:+d}')} | {_f(c['seq_runtime'], '{:.2f}')} |")
    text = "\n".join(lines) + "\n"
    (out / "summary.md").write_text(text, encoding="utf-8")
    write_json(out / "summary.json", summary, nd=4, indent=1)
    return text


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------
def main(argv=None) -> int:
    ap = argparse.ArgumentParser(prog="python -m bench.ablation", description=__doc__.split("\n\n")[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("run", help="solve and evaluate the variants")
    r.add_argument("--engine", required=True, help="the label-anything CLI")
    r.add_argument("--suite", default="quick", choices=["quick", "full", "none"])
    r.add_argument("--extra", action="store_true", help="also the conformance, tutorial and showcase problems")
    r.add_argument("--scenario", action="append", help="restrict to scenario ids or extra groups")
    r.add_argument("--variant", action="append", help="variants to run (default: all); `reference` always runs")
    r.add_argument("--group", action="append", help="variant groups to run")
    r.add_argument("--max-items", type=int, default=5000, help="skip larger problems (default 5000)")
    r.add_argument("--min-items", type=int, default=0, help="skip smaller benchmark problems")
    r.add_argument("--runs", type=int, default=3, help="clocked solves per cell for the runtime (0: none)")
    r.add_argument("--jobs", type=int, default=max(1, (os.cpu_count() or 2) - 1))
    r.add_argument("--no-sequences", action="store_true")
    r.add_argument("--out", default=str(paths.REPORT / "ablation"))
    p = sub.add_parser("report", help="summary.md and summary.json from the stored cells")
    p.add_argument("--out", default=str(paths.REPORT / "ablation"))
    sub.add_parser("list", help="the variants")
    a = ap.parse_args(argv)
    if a.cmd == "list":
        for v in VARIANTS:
            print(f"{v.name:24s} {v.group:11s} {v.what}")
        return 0
    out = Path(a.out)
    if a.cmd == "report":
        print(report(out))
        return 0
    names = [v.name for v in VARIANTS
             if (not a.variant and not a.group) or v.name in (a.variant or []) or v.group in (a.group or [])]
    unknown = set(a.variant or []) - set(BY_NAME)
    if unknown:
        raise SystemExit(f"unknown variants: {', '.join(sorted(unknown))}")
    if "reference" not in names:
        names.insert(0, "reference")
    problems, sequences = discover(a.suite, a.extra, a.scenario, a.max_items, a.min_items)
    if a.no_sequences:
        sequences = []
    engine = str(Path(a.engine).resolve())
    print(f"{len(names)} variants × ({len(problems)} problems + {len(sequences)} sequences), {a.jobs} jobs", flush=True)
    failed = 0
    with cf.ProcessPoolExecutor(max_workers=a.jobs) as ex:
        futs = {}
        for n in names:
            for p in problems:
                futs[ex.submit(run_cell, engine, n, p, str(out), a.runs)] = (n, p["key"])
            for s in sequences:
                futs[ex.submit(run_sequence_cell, engine, n, s, str(out))] = (n, s["key"])
        done = 0
        for f in cf.as_completed(futs):
            done += 1
            c = f.result()
            if c.get("error"):
                failed += 1
                print(f"  FAILED {c['variant']} {c['problem']}: {c['error']}", flush=True)
            if done % 200 == 0:
                print(f"  {done}/{len(futs)}", flush=True)
    report(out)
    print(f"wrote {out / 'summary.md'}; {failed} failed", flush=True)
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
