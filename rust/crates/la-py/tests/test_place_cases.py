"""The ``conformance/place`` cases through the Python binding (a port of the Rust runner
``rust/crates/label-anything/tests/conformance.rs``, with the same independent re-checks:
label overlaps, leader crossings, canvas bounds)."""

from __future__ import annotations

import math
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import pytest
from conftest import CONFORMANCE, load_json

import label_anything as la

CASES = sorted((CONFORMANCE / "place").glob("*.json"))

#: spec/defaults.md: placement.offset and defaults.mark
DEFAULT_OFFSET = 1.0  # placement.offset (spec/defaults.md)
DEFAULT_MARK = {"shape": "circle", "r": 2.0}

Seg = Tuple[Tuple[float, float], Tuple[float, float]]


def underline_at_port(p: Dict[str, Any]) -> bool:
    """The leader has an underline (baseline port) that starts at the leader's end, on a
    side edge of the box, runs horizontally inside the box below its vertical middle."""
    leader = p.get("leader") or {}
    pts, u, box = leader.get("points") or [], leader.get("underline") or [], p.get("box") or {}
    if not pts or len(u) < 2 or not box:
        return False
    (ex, ey), (ax, ay), (bx, by) = pts[-1], u[0], u[1]
    x, y, w, h = box["x"], box["y"], box["w"], box["h"]

    def near(s: float, t: float) -> bool:
        return abs(s - t) <= 1e-6

    return (near(ex, ax) and near(ey, ay) and near(ay, by) and (near(ax, x) or near(ax, x + w))
            and y + h * 0.5 < ay < y + h and x - 1e-6 <= bx <= x + w + 1e-6)


Quad = List[Tuple[float, float]]


def corners(p: Dict[str, Any]) -> Quad:
    """The corners of a placed label: its box, turned by its rotation about its center."""
    b = p["box"]
    cx, cy = b["x"] + b["w"] / 2, b["y"] + b["h"] / 2
    a = math.radians(p.get("rotation") or 0.0)
    s, c = math.sin(a), math.cos(a)
    return [
        (cx + (x - cx) * c - (y - cy) * s, cy + (x - cx) * s + (y - cy) * c)
        for x, y in ((b["x"], b["y"]), (b["x"] + b["w"], b["y"]), (b["x"] + b["w"], b["y"] + b["h"]), (b["x"], b["y"] + b["h"]))
    ]


def bounds(p: Dict[str, Any]) -> la.BBox:
    """The bounding box of a placed label (of its turned box)."""
    if not p.get("rotation"):
        return la.BBox(**p["box"])
    q = corners(p)
    x0, y0 = min(v[0] for v in q), min(v[1] for v in q)
    return la.BBox(x0, y0, max(v[0] for v in q) - x0, max(v[1] for v in q) - y0)


def quads_overlap(a: Quad, b: Quad, e: float) -> bool:
    """Whether two convex quadrilaterals overlap by more than ``e`` along every separating
    axis of their sides."""
    for q in (a, b):
        for i in range(4):
            (x0, y0), (x1, y1) = q[i], q[(i + 1) % 4]
            nx, ny = y1 - y0, x0 - x1
            n = math.hypot(nx, ny)
            if n == 0:
                continue
            da = [(x * nx + y * ny) / n for x, y in a]
            db = [(x * nx + y * ny) / n for x, y in b]
            if max(da) - min(db) <= e or max(db) - min(da) <= e:
                return False
    return True


def px(v: Any, em: float) -> float:
    if isinstance(v, (int, float)):
        return float(v)
    s = str(v).strip()
    for unit, mul in (("px", 1.0), ("pt", 4.0 / 3.0), ("em", em)):
        if s.endswith(unit):
            return float(s[: -len(unit)]) * mul
    return float(s)


def segments(p: Dict[str, Any]) -> List[Seg]:
    out: List[Seg] = []
    leaders = ([p["leader"]] if p.get("leader") else []) + list(p.get("leaders", []))
    for ld in leaders:
        pts = [(float(q[0]), float(q[1])) for q in ld["points"]]
        out.extend(zip(pts, pts[1:]))
    return out


def crosses(a: Tuple[float, float], b: Tuple[float, float], c: Tuple[float, float], d: Tuple[float, float]) -> bool:
    def o(p: Tuple[float, float], q: Tuple[float, float], r: Tuple[float, float]) -> float:
        return (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])

    d1, d2, d3, d4 = o(c, d, a), o(c, d, b), o(a, b, c), o(a, b, d)
    e = 1e-9
    return ((d1 > e and d2 < -e) or (d1 < -e and d2 > e)) and ((d3 > e and d4 < -e) or (d3 < -e and d4 > e))


def check(problem: Dict[str, Any], exp: Dict[str, Any]) -> List[str]:
    f: List[str] = []
    res = la.place_problem(problem)
    st = res.stats
    raw = res.raw["placements"]
    by_id = {p["id"]: p for p in raw}
    placed = [p for p in raw if p.get("placed")]
    for key in ("hard_violations", "leader_crossings", "priority_inversions", "placed"):
        if key in exp and st[key] != exp[key]:
            f.append(f"{key}: expected {exp[key]}, got {st[key]}")
    if "placed_min" in exp and len(placed) < exp["placed_min"]:
        f.append(f"placed_min: {len(placed)} < {exp['placed_min']}")
    if "placed_max" in exp and len(placed) > exp["placed_max"]:
        f.append(f"placed_max: {len(placed)} > {exp['placed_max']}")
    for key, want in (("placed_ids", True), ("unplaced_ids", False)):
        for i in exp.get(key, []):
            if i not in by_id:
                f.append(f"{key}: no placement for {i}")
            elif bool(by_id[i].get("placed")) != want:
                f.append(f"{key}: {i} has placed = {not want}")
    for key, field in (("reasons", "reason"), ("anchor_side", "anchor_side"), ("model", "model")):
        for i, want in exp.get(key, {}).items():
            got = by_id.get(i, {}).get(field)
            if got != want:
                f.append(f"{key}.{i}: expected {want}, got {got}")
    if "omission_order" in exp and st["omission_order"] != exp["omission_order"]:
        f.append(f"omission_order: expected {exp['omission_order']}, got {st['omission_order']}")
    for i, want in exp.get("dot", {}).items():
        got = by_id.get(i, {}).get("dot") is True
        if got != want:
            f.append(f"dot.{i}: expected {want}, got {got}")
    for i, want in exp.get("has_leader", {}).items():
        got = bool(segments(by_id[i])) if i in by_id else False
        if got != want:
            f.append(f"has_leader.{i}: expected {want}, got {got}")
    for i, want in exp.get("rotation", {}).items():
        got = (by_id[i].get("rotation") or 0.0) if i in by_id else None
        if got is None or not abs(got - want) <= 0.01:
            f.append(f"rotation.{i}: expected {want}, got {got}")
    for i, want in exp.get("stub", {}).items():
        got = bool(((by_id.get(i) or {}).get("leader") or {}).get("stub"))
        if got != want:
            f.append(f"stub.{i}: expected {want}, got {got}")
    for i, want in exp.get("underline", {}).items():
        got = underline_at_port(by_id[i]) if i in by_id else False
        if got != want:
            f.append(f"underline.{i}: expected {want}, got {got}")
    if "warnings" in exp:
        got = [{"pointer": w["pointer"], "code": w["code"]} for w in res.raw["warnings"]]
        if got != exp["warnings"]:
            f.append(f"warnings: expected {exp['warnings']}, got {got}")
    for i, want in exp.get("text_lines", {}).items():
        got = by_id.get(i, {}).get("text", {}).get("lines")
        if got != want:
            f.append(f"text_lines.{i}: expected {want}, got {got}")
    for i, want in exp.get("text_align", {}).items():
        # every line starts where the alignment puts it (spec §5.1): centered in the box, or
        # flush with the text block's left (start) or right (end) edge
        p = by_id.get(i, {})
        t = p.get("text") or {}
        if t.get("align") != want:
            f.append(f"text_align.{i}: expected {want}, got {t.get('align')}")
            continue
        w = (p.get("box") or {}).get("w", float("nan"))
        pad = t.get("x_offset", float("nan"))
        xs, ws = t.get("x_offsets") or [], t.get("line_widths") or []
        if len(xs) != len(ws) or not xs:
            f.append(f"text_align.{i}: {len(xs)} x_offsets for {len(ws)} lines")
        for k, (x, lw) in enumerate(zip(xs, ws)):
            off = x - pad if want == "start" else x + lw - (w - pad) if want == "end" else x + lw / 2 - w / 2
            if not abs(off) <= 1e-6:
                f.append(f"text_align.{i}: line {k} is {off} px off")
    for i, want in exp.get("box", {}).items():
        tol = want.get("tol", 0.01)
        got = by_id.get(i, {}).get("box") or {}
        for k in "xywh":
            if not abs(got.get(k, math.nan) - want[k]) <= tol:
                f.append(f"box.{i}.{k}: expected {want[k]} ± {tol}, got {got.get(k)}")
    # independent re-check: no two placed labels overlap (labels hard, the default)
    # (turned labels: as their turned boxes)
    boxes = [(p["id"], bounds(p)) for p in placed if p.get("box")]
    turned = {p["id"]: corners(p) for p in placed if p.get("box") and p.get("rotation")}
    quads = {p["id"]: corners(p) for p in placed if p.get("box")}
    if problem.get("avoid", {}).get("label", {}).get("labels", "hard") == "hard":
        for k, (ia, a) in enumerate(boxes):
            for ib, b in boxes[k + 1 :]:
                if a.intersects(b, 1e-6) and (
                    not (ia in turned or ib in turned) or quads_overlap(quads[ia], quads[ib], 1e-6)
                ):
                    f.append(f"labels {ia} and {ib} overlap")
    # independent re-check: no two leaders cross (crossings hard, the default)
    if problem.get("avoid", {}).get("leader", {}).get("leaders", "hard") == "hard":
        segs = [(p["id"], segments(p)) for p in placed]
        for k, (ia, sa) in enumerate(segs):
            for ib, sb in segs[k + 1 :]:
                if any(crosses(a, b, c, d) for a, b in sa for c, d in sb):
                    f.append(f"leaders of {ia} and {ib} cross")
    em = float(problem.get("defaults", {}).get("font", {}).get("size", 12.0))
    if exp.get("inside_canvas") and "canvas" in problem:
        c = problem["canvas"]
        pad = px(c.get("padding", 0.0), em)
        for i, b in boxes:
            if b.x < pad - 1e-6 or b.y < pad - 1e-6 or b.x1 > c["width"] - pad + 1e-6 or b.y1 > c["height"] - pad + 1e-6:
                f.append(f"inside_canvas: {i} at {b}")
    if exp.get("prefix"):
        ranked = sorted(
            (p["priority"]["rank"], bool(p.get("placed")))
            for p in raw
            if p.get("reason") not in ("grouped", "keep_with") and p.get("priority")
        )
        cut = next((k for k, (_, ok) in enumerate(ranked) if not ok), None)
        if cut is not None and any(ok for _, ok in ranked[cut:]):
            f.append("prefix: a placed item follows an omitted one in priority order")
    if "touch_gap_max" in exp:
        gap_max = exp["touch_gap_max"]
        offset = px(problem.get("placement", {}).get("offset", DEFAULT_OFFSET), em)
        for it in problem["items"]:
            p = by_id.get(it.get("id", ""))
            # (a label with a stub stands farther out)
            if not p or p.get("model") != "adjacent" or not p.get("box") or (p.get("leader") or {}).get("stub"):
                continue
            mark = it["anchor"].get("mark") or problem.get("defaults", {}).get("mark") or DEFAULT_MARK
            if mark.get("shape") != "circle":
                continue
            b = la.BBox(**p["box"])
            ax, ay = it["anchor"]["x"], it["anchor"]["y"]
            dx = max(b.x - ax, ax - b.x1, 0.0)
            dy = max(b.y - ay, ay - b.y1, 0.0)
            d = math.hypot(dx, dy) - float(mark.get("r", 0.0)) - offset
            if d > gap_max + 1e-9 or d < -1e-6:
                f.append(f"touch_gap_max: {it['id']} gap {d}")
    if exp.get("own_nearest"):
        # circle marks: no other item's mark is nearer to a label without a distant leader
        # (adjacent or slider, with or without a stub) than its own mark, unless the label
        # hides it entirely (the mark of a less important item under the label)
        default = problem.get("defaults", {}).get("mark") or DEFAULT_MARK
        circles = [(it.get("id", ""), it["anchor"]["x"], it["anchor"]["y"], float(m.get("r", 0.0)))
                   for it in problem["items"] for m in [it["anchor"].get("mark") or default]
                   if m.get("shape") == "circle"]
        for i, ax, ay, ar in circles:
            p = by_id.get(i)
            if not p or p.get("model") not in ("adjacent", "slider") or not p.get("box"):
                continue
            if p.get("leader") and not p["leader"].get("stub"):
                continue
            b = la.BBox(**p["box"])

            def dist(x: float, y: float, rr: float) -> float:
                return math.hypot(max(b.x - x, x - b.x1, 0.0), max(b.y - y, y - b.y1, 0.0)) - rr

            own = dist(ax, ay, ar)
            for j, x, y, rr in circles:
                hidden = x - rr >= b.x and x + rr <= b.x1 and y - rr >= b.y and y + rr <= b.y1
                if j != i and not hidden and dist(x, y, rr) < own - 1e-6:
                    f.append(f"own_nearest: {i} is {dist(x, y, rr)} from {j}, {own} from its mark")
    if exp.get("deterministic") and la.place_problem(problem).raw["placements"] != raw:
        f.append("deterministic: two runs differ")
    return f


def test_cases_present() -> None:
    assert len(CASES) >= 20, f"place cases not found under {CONFORMANCE}"


@pytest.mark.parametrize("path", CASES, ids=lambda p: p.stem)
def test_place_case(path: Path) -> None:
    case = load_json(path)
    assert case["kind"] == "place"
    problem: Optional[Dict[str, Any]] = case.get("problem")
    if problem is None:
        problem = load_json(path.parent / case["problem_file"])
    failures = check(problem, case["expect"])
    assert not failures, "; ".join(failures)
