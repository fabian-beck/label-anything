"""What a run of the regression suite (``results.json``) says beside its values: the changes against a previous
run and the parity of the implementations (Rust, TypeScript, WebAssembly).

``python -m bench.report results.json [--previous old.json]`` prints both for an existing run.
"""
from __future__ import annotations

import math

from .perf import implementation

# (summary key, column label, format, direction: +1 higher is better, -1 lower is better, 0 informational)
METRICS = [
    ("placed_rate", "placed", "{:.1%}", +1),
    ("placed_weighted", "placed (weighted)", "{:.3f}", +1),
    ("hard_violations", "hard viol.", "{:d}", -1),
    ("hard_conflicts", "conflicts", "{:d}", -1),
    ("hard_spacing", "spacing viol.", "{:d}", -1),
    ("usable_rate", "usable", "{:.1%}", +1),
    ("usable_weighted", "usable (weighted)", "{:.3f}", +1),
    ("leader_crossings", "crossings", "{:d}", -1),
    ("leader_rate", "leaders", "{:.1%}", 0),
    ("ambiguity_rate", "ambig.", "{:.1%}", -1),
    ("clarity_misattributed_rate", "misattributed", "{:.1%}", -1),
    ("clarity_unclear_rate", "unclear", "{:.1%}", -1),
    ("clarity_weak_rate", "weak", "{:.1%}", -1),
    ("clarity_unclear_background", "unclear by bg. points", "{:d}", -1),
    ("clarity_margin_p10_em", "margin p10 em", "{:.2f}", 0),
    ("leadered_unclear_rate", "leadered unclear", "{:.1%}", -1),
    ("points_covered_rate", "points covered", "{:.1%}", -1),
    ("points_inside_labels", "points inside labels", "{:d}", -1),
    ("labels_covering_points_rate", "labels covering points", "{:.1%}", -1),
    ("labels_close_rate", "labels close", "{:.1%}", -1),
    ("label_gap_p10_em", "label gap p10 em", "{:.2f}", 0),
    ("stub_rate", "stubs", "{:.1%}", 0),
    ("priority_inversions", "inversions", "{:d}", -1),
    ("prefix_rate", "prefix", "{:.1%}", +1),
    ("ndcg_at_k", "NDCG@k", "{:.3f}", +1),
    ("coverage_satisfaction", "cov. groups", "{:.1%}", +1),
    ("adjacent_gap_abs_mean", "gap px", "{:.2f}", -1),
    ("internal_rate", "internal", "{:.1%}", 0),
    ("position_rank_mean", "pos. rank", "{:.2f}", -1),
    ("region_coverage", "regions labeled", "{:.1%}", +1),
    ("soft_coverage_mean", "soft cov.", "{:.3f}", -1),
    ("leader_near_crossings", "near cross.", "{:d}", -1),
    ("leader_disorder", "leader disorder", "{:.2f}", -1),
    ("leader_mark_touches", "leader–mark", "{:d}", -1),
    ("leaders_far", "far leaders", "{:d}", -1),
    ("leader_len_p90_em", "leader p90 em", "{:.1f}", -1),
    ("label_points_hidden", "points hidden", "{:d}", -1),
    ("label_lines_em", "lines hidden em", "{:.1f}", -1),
    ("labels_on_contrast_border", "contrast border", "{:d}", -1),
    ("clutter", "clutter", "{:.2%}", 0),
    ("clutter_leader_share", "clutter by leaders", "{:.1%}", 0),
    ("clutter_per_label_em", "edges per label em", "{:.1f}", 0),
    ("line_along_rate", "lines along", "{:.1%}", +1),
    ("line_middle_offset", "line middle offset", "{:.2f}", -1),
    ("line_angle_error_deg", "line angle err. °", "{:.1f}", -1),
    ("schema_errors", "schema err.", "{:d}", -1),
]
SEQ_METRICS = [
    ("displacement_mean_px", "displacement px", "{:.2f}", -1),
    ("flip_rate", "flip rate", "{:.1%}", -1),
    ("nesting_rate", "nesting rate", "{:.1%}", +1),
    ("nesting_fraction_mean", "nesting fraction", "{:.3f}", +1),
    ("added_total", "added", "{:d}", 0),
    ("removed_total", "removed", "{:d}", 0),
]
META = {k: (label, f, d) for k, label, f, d in METRICS + SEQ_METRICS}
SEQUENCE = {m[0] for m in SEQ_METRICS}
EPS = 1e-9
DIGITS = 6  # results.json stores floats with 6 decimals: comparisons happen at that precision


def fmt(v, f: str) -> str:
    if v is None:
        return "–"
    try:
        if "d" in f:
            return f.format(int(v))
        return f.format(v)
    except (TypeError, ValueError):
        return str(v)


def kind(solver: str) -> str:
    """``label-anything`` (rust / wasm / ts), ``baseline`` (built-in names) or ``other``."""
    from .baselines import BASELINES

    if implementation(solver):
        return "label-anything"
    return "baseline" if solver in ("naive", "greedy") or solver in BASELINES else "other"


# ---------------------------------------------------------------------------
# changes against a previous run
# ---------------------------------------------------------------------------
def _change(key: str, old, new, threshold: float) -> dict | None:
    if not isinstance(old, (int, float)) or not isinstance(new, (int, float)) or isinstance(old, bool):
        return None
    d = META[key][2]
    old, new = round(float(old), DIGITS), round(float(new), DIGITS)
    delta = new - old
    if abs(delta) <= EPS:
        return None
    rel = abs(delta) / abs(old) if abs(old) > EPS else math.inf
    worse = d != 0 and delta * d < 0
    better = d != 0 and delta * d > 0
    status = "changed"
    if worse and rel > threshold:
        status = "regression"
    elif better and rel > threshold:
        status = "improvement"
    return {"metric": key, "old": old, "new": new, "delta": delta, "relative": None if math.isinf(rel) else rel,
            "status": status}


def compare(previous: dict, current: dict, threshold: float = 0.02) -> dict:
    """Metric changes per (solver, scenario, config) and (solver, sequence) between two results.json."""
    rows = []
    prev = {(r["solver"], r["scenario"], r["config"]): r for r in previous.get("results", []) if "summary" in r}
    seen = set()
    for r in current.get("results", []):
        if "summary" not in r:
            continue
        key = (r["solver"], r["scenario"], r["config"])
        seen.add(key)
        p = prev.get(key)
        if p is None:
            continue
        for k, _l, _f, _d in METRICS:
            c = _change(k, p["summary"].get(k), r["summary"].get(k), threshold)
            if c:
                rows.append({"solver": r["solver"], "scenario": r["scenario"], "config": r["config"], **c})
    prev_seq = {(s["solver"], s["scenario"], s["sequence"]): s for s in previous.get("sequences", []) if "metrics" in s}
    for s in current.get("sequences", []):
        if "metrics" not in s:
            continue
        key = (s["solver"], s["scenario"], s["sequence"])
        seen.add(key)
        p = prev_seq.get(key)
        if p is None:
            continue
        for k, _l, _f, _d in SEQ_METRICS:
            c = _change(k, p["metrics"].get(k), s["metrics"].get(k), threshold)
            if c:
                rows.append({"solver": s["solver"], "scenario": s["scenario"], "config": s["sequence"], **c})
    missing = sorted("/".join(k) for k in list(prev) + list(prev_seq) if k not in seen)
    return {"previous": {k: previous.get(k) for k in ("generated_at", "suite", "solvers", "version")},
            "threshold": threshold, "rows": rows,
            "regressions": sum(1 for r in rows if r["status"] == "regression"),
            "improvements": sum(1 for r in rows if r["status"] == "improvement"), "missing": missing}


def change_lines(diff: dict) -> list[str]:
    """The changes (:func:`compare`) of Label Anything, to read before a release: per measure on how many problems
    it is better or worse, then per problem or sequence with a worse value the worse values, after a problem's
    share of labels placed.
    One implementation stands for all (:func:`parity`): ``rust`` where it ran."""
    solvers = {r["solver"] for r in diff["rows"] if implementation(r["solver"])}
    ref = "rust" if "rust" in solvers else min(solvers, default=None)
    rows = [r for r in diff["rows"] if r["solver"] == ref]
    count = {m: [sum(r["metric"] == m and r["status"] == s for r in rows) for s in ("improvement", "regression")]
             for m in META}
    worse: dict[str, list[str]] = {}
    placed = {}
    for r in rows:
        label, f, _d = META[r["metric"]]
        where, change = f"{r['scenario']}/{r['config']}", f"{fmt(r['old'], f)} -> {fmt(r['new'], f)}"
        if r["metric"] == "placed_rate":
            placed[where] = change
        elif r["status"] == "regression":
            worse.setdefault(where, []).append(f"{label} {change}")
            if r["metric"] in SEQUENCE:
                placed[where] = None
    totals = [sum(c[k] for c in count.values()) for k in (0, 1)]
    out = [f"changes since the run of {diff['previous'].get('generated_at')}, beyond {diff['threshold']:.0%}: "
           f"{totals[0]} values better, {totals[1]} worse"]
    out += [f"  {META[m][0]:24s} better {b:3d}   worse {w:3d}" for m, (b, w) in count.items() if b or w]
    if worse:
        out.append("worse values, after the share of labels placed:")
        for where, v in sorted(worse.items()):
            share = placed.get(where, "as before")
            out.append(f"  {where}: " + (f"placed {share}; " if share else "") + ", ".join(v))
    if gone := diff["missing"]:
        out.append(f"in the earlier run only ({len(gone)}): " + ", ".join(gone[:10] + ["…"] * (len(gone) > 10)))
    return out


# ---------------------------------------------------------------------------
# implementation parity
# ---------------------------------------------------------------------------
def parity(report: dict) -> list[str]:
    """Per implementation beside ``rust``: on how many problems and sequences its placements are Rust's, and where
    they are not, the measures that differ."""
    def rows(solver: str) -> dict[str, dict]:
        return {f"{r['scenario']}/{r.get('config') or r.get('sequence')}": r
                for r in report["results"] + report.get("sequences", [])
                if r["solver"] == solver and "digest" in r}

    rust, out = rows("rust"), []
    for s in report["solvers"]:
        if implementation(s) not in ("ts", "wasm"):
            continue
        both = [(where, rust[where], r) for where, r in rows(s).items() if where in rust]
        off = [x for x in both if x[1]["digest"] != x[2]["digest"]]
        out.append(f"parity of {s} and rust: {len(both) - len(off)} of {len(both)} results identical")
        for where, a, b in off:
            a, b = (r.get("summary") or r["metrics"] for r in (a, b))
            diffs = [f"{label} {fmt(a.get(k), f)} -> {fmt(b.get(k), f)}" for k, (label, f, _d) in META.items()
                     if a.get(k) != b.get(k)]
            out.append(f"  {where}: " + (", ".join(diffs) or "other placements, the same measures"))
    return out


def main(argv=None) -> int:
    """Print the changes and the parity of an existing run (no solver is run again)."""
    import argparse

    from .common.jsonio import read_json

    ap = argparse.ArgumentParser(prog="python -m bench.report",
                                 description="Print what an existing results.json says: the parity of the "
                                             "implementations and, with --previous, the changes.")
    ap.add_argument("results", help="results.json of the run")
    ap.add_argument("--previous", help="results.json of an earlier run, as of the previous release")
    ap.add_argument("--threshold", type=float, default=0.02)
    a = ap.parse_args(argv)
    report = read_json(a.results)
    for line in parity(report):
        print(line)
    if a.previous:
        print("\n".join(change_lines(compare(read_json(a.previous), report, a.threshold))))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
