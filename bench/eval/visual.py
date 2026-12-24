"""Visual-quality metrics: clutter a reader perceives although no hard constraint is violated.

* **Leader length** in em and as a fraction of the canvas diagonal: leaders longer than
  ``FAR`` × the diagonal cross a large part of the picture.
* **Near crossings:** two leaders that do not cross but come closer than ``NEAR_PX``
  (stroke edges less than about 3 px apart) read as crossing or touching. Two leaders
  are always close where both start, when their items are close; that approach does not
  count (the leaders diverge from neighbouring marks). Every other approach does: an end
  or bend of one leader near the other leader, or a leader passing another leader's
  anchor end.
* **Parallel leaders:** leaders of neighbouring items (anchor ends within 1 em) whose
  directions differ by less than ``PARALLEL_DEG``.
* **Leader disorder:** what a leader lacks in common with the ``NEIGHBOURS`` leaders that
  start nearest to it, from 0 to 1: half of it for the *turn* between them (full from 60°), a
  quarter for the difference of their *lengths* (full where one is about twice as long), a
  quarter where no label of the three begins or ends on the same line as its own (*aligned*).
  Leaders that turn little by little, are about as long as their neighbours and end on a line
  read as one group; leaders that each go their own way make a picture look chaotic.
* **Leaders over marks and data:** a leader passing within ``TOUCH_PX`` of another item's
  mark (beyond half its stroke) touches it and seems to point at it; the same test
  against the vector primitives of every other class gives the leader touches per class.
* **Labels over data:** the vector primitives of soft classes under placed labels: points
  (circles) and areas (rects, polygons) counted once per primitive, polyline length in
  em.
* **Labels across a contrast border:** with raster sources, the luma (Rec. 709) of what
  lies behind a label — the rasters in order over ``canvas.background``, at every canvas
  pixel centre inside the box — spreads by at least ``CONTRAST_SPREAD`` between its 10th
  and 90th percentile: a tenth of the label lies on a markedly darker backdrop than
  another tenth (half on black and half on white, say). Internal labels of point items,
  which cover their own mark, do not count.

The metrics count, they do not judge: whether a class is data (points, lines, nodes) or
context (grid, areas) is up to the reader of the numbers.
"""
from __future__ import annotations

import math

import numpy as np

from ..common import geom, spec
from ..common.geom import TOL, GridIndex, Point
from .classes import clip_len

NEAR_PX = 4.0         # leaders closer than this look like they cross
TOUCH_PX = 1.0        # a leader passing this close to a mark (beyond half its stroke) touches it
LONG_EM = 10.0        # the default leaders.max_length
FAR = 0.25            # fraction of the canvas diagonal
PARALLEL_DEG = 10.0   # as the engine keeps leaders that start together apart (spec §7)
NEIGHBOURS = 3        # the nearest leaders a leader is compared with
START_SKIP_PX = 3.0   # the start of a leader may touch lines that end at its own mark
RESERVED = spec.NON_OBSTACLE_CLASSES
CONTRAST_SPREAD = 0.5  # luma spread (10th to 90th percentile) under a label that reads as a border


def _quantile(vals: list[float], q: float) -> float | None:
    if not vals:
        return None
    s = sorted(vals)
    pos = q * (len(s) - 1)
    lo = int(math.floor(pos))
    hi = min(lo + 1, len(s) - 1)
    return s[lo] + (s[hi] - s[lo]) * (pos - lo)


def leader_segments(L) -> list[tuple[Point, Point]]:
    """Segments of a leader ``(points, extra segments)``: the polyline and its underline."""
    pts, extra = L
    return list(zip(pts, pts[1:])) + list(extra)


def leader_approach(A, B, starts: float) -> float | None:
    """Closest approach of two leaders that counts as a near crossing (spec §7, the engine's
    clearance test): None when they intersect (a crossing). Leaders ``(points, extra segments)``
    start at ``points[0]``; non-intersecting leaders are closest at a vertex of one of them, and
    the start of one leader does not count when the other leader starts within ``starts`` of it
    (leaders of neighbouring marks start close together)."""
    SA, SB = leader_segments(A), leader_segments(B)
    for a, b in SA:
        for c, d in SB:
            if geom.segments_intersect(a, b, c, d):
                return None
    best = math.inf
    for L, S, other_start in ((A, SB, B[0][0]), (B, SA, A[0][0])):
        pts, extra = L
        for k, p in enumerate(list(pts) + [q for seg in extra for q in seg]):
            d = min(geom.point_seg_dist(p, c, e) for c, e in S)
            if k == 0 and math.dist(p, other_start) <= starts:
                continue
            best = min(best, d)
    return best


def leaders_parallel(A, B, near: float, max_deg: float) -> bool:
    """Leaders starting closer than ``near`` whose first segments differ by less than ``max_deg``."""
    a, b = A[0], B[0]
    if len(a) < 2 or len(b) < 2 or math.dist(a[0], b[0]) >= near:
        return False
    t1, t2 = _direction(a), _direction(b)
    return t1 is not None and t2 is not None and _angle_between(t1, t2) < max_deg


def leader_order(leaders: list[tuple[list[Point], object, float]]) -> dict[str, float] | None:
    """The disorder of leaders ``(polyline, label box, em)`` and its parts (module docstring);
    None for a picture with too few leaders to tell."""
    rays = []   # start, direction, length, label edge the leader ends on: (is it the left one, x), em
    for pl, box, em in leaders:
        (ax, ay), (bx, by) = pl[0], pl[-1]
        n = math.hypot(bx - ax, by - ay)
        if n < 1e-9:
            continue
        edge = next(((left, x) for left, x in ((True, box.x0), (False, box.x1)) if abs(bx - x) < 0.05 * em), None)
        rays.append(((ax, ay), ((bx - ax) / n, (by - ay) / n), n, edge, em))
    if len(rays) <= NEIGHBOURS:
        return None
    starts = np.array([r[0] for r in rays], dtype=float)
    turn = length = aligned = 0.0
    for i, (_s, u, a, edge, em) in enumerate(rays):
        dist = ((starts - starts[i]) ** 2).sum(axis=1)
        dist[i] = math.inf
        on_line = False
        for j in np.argsort(dist, kind="stable")[:NEIGHBOURS]:
            _s2, v, b, edge2, _em2 = rays[j]
            turn += min(1.0, 2 * (1 - u[0] * v[0] - u[1] * v[1])) / NEIGHBOURS
            length += min(1.0, 8 * ((a - b) / (a + b)) ** 2) / NEIGHBOURS
            on_line |= (edge is not None and edge2 is not None and edge[0] == edge2[0]
                        and abs(edge[1] - edge2[1]) <= 0.05 * em)
        aligned += on_line
    turn, length, aligned = turn / len(rays), length / len(rays), aligned / len(rays)
    return {"disorder": turn / 2 + length / 4 + (1 - aligned) / 4, "turn": turn, "length": length, "aligned": aligned}


def label_leaders(p) -> list:
    """The leaders of a placed label as ``(points, extra segments)``; the underline belongs to
    the first leader."""
    out = []
    for li, pl in enumerate(p.leaders):
        extra = [tuple(u[:2]) for u in p.underlines if len(u) >= 2] if li == 0 else []
        out.append((pl, extra))
    return out


def exempt_mark(own, other) -> bool:
    """Marks a leader of ``own`` may pass (spec §7): its own, those of its group, and marks
    that cover its anchor (no leader avoids them)."""
    if other.id == own.id:
        return True
    g = own.raw.get("group")
    if g is not None and other.raw.get("group") == g:
        return True
    return other.shape is not None and other.shape.contains(own.ref)


def _direction(pl: list[Point]) -> float | None:
    dx, dy = pl[1][0] - pl[0][0], pl[1][1] - pl[0][1]
    if abs(dx) < 1e-12 and abs(dy) < 1e-12:
        return None
    return math.degrees(math.atan2(dy, dx))


def _angle_between(a: float, b: float) -> float:
    d = abs(a - b) % 360.0
    return min(d, 360.0 - d)


def evaluate_visual(prob, placed, classes: dict, a_label: dict, a_leader: dict, max_list: int = 25) -> dict:
    opts = prob.opts
    half = float(opts.get("leaders", {}).get("width", 1.0)) / 2
    touch = half + TOUCH_PX
    diag = math.hypot(prob.width, prob.height) if prob.bounded else None

    # ------------------------------------------------------------ leader length
    leaders = []   # (placed index, (polyline, underline segments), em, model)
    for k, p in enumerate(placed):
        for L in label_leaders(p):
            leaders.append((k, L, p.item.label.em, p.model))
    lens_em, lens_px = [], []
    far, far_boundary, long_n = [], 0, 0
    for k, (pl, _x), em, model in leaders:
        L = geom.polyline_length(pl)
        lens_px.append(L)
        lens_em.append(L / em)
        if L / em > LONG_EM:
            long_n += 1
        if diag and L > FAR * diag:
            far.append(placed[k].id)
            far_boundary += model == "boundary"
    length = {"n": len(leaders), "p50_em": _quantile(lens_em, 0.5), "p90_em": _quantile(lens_em, 0.9),
              "max_em": max(lens_em, default=None), "max_px": max(lens_px, default=None),
              "max_diag": (max(lens_px) / diag) if (diag and lens_px) else None,
              "long": long_n, "far": len(far), "far_boundary": far_boundary, "far_examples": far[:max_list]}

    # ------------------------------------------------------------ leader vs leader
    # one box per leader (all its segments), and one reach for every query: a pair is found
    # from its earlier leader only, so the test must not depend on which of the two that is
    leader_index = GridIndex(32.0)
    lbox = []
    for li, (_k, L, _em, _m) in enumerate(leaders):
        pts = [q for seg in leader_segments(L) for q in seg]   # a leader has two points or more
        lbox.append(geom.Box(min(q[0] for q in pts), min(q[1] for q in pts),
                             max(q[0] for q in pts), max(q[1] for q in pts)))
        leader_index.insert(li, lbox[li])
    reach = max([NEAR_PX] + [em for _k, _L, em, _m in leaders])
    near_pairs: dict[tuple[int, int], float] = {}
    parallel = []
    for li, (k, L, em, model) in enumerate(leaders):
        for lj in leader_index.query(lbox[li].grow(reach)):
            if lj <= li:
                continue
            k2, L2, em2, model2 = leaders[lj]
            if k2 == k:
                continue
            d = leader_approach(L, L2, NEAR_PX)
            if d is not None and d < NEAR_PX:
                key = (min(k, k2), max(k, k2))
                near_pairs[key] = min(d, near_pairs.get(key, math.inf))
            if model == "distant" and model2 == "distant" and leaders_parallel(L, L2, max(em, em2), PARALLEL_DEG):
                parallel.append((placed[k].id, placed[k2].id))
    near_sorted = sorted(near_pairs.items(), key=lambda kv: (kv[1], kv[0]))
    near = {"count": len(near_pairs),
            "min_px": min(near_pairs.values(), default=None),
            "examples": [[placed[a].id, placed[b].id, round(d, 2)] for (a, b), d in near_sorted[:max_list]],
            "parallel": len(parallel), "parallel_examples": [list(p) for p in parallel[:max_list]]}

    order = leader_order([(pl, placed[k].box, em) for k, (pl, _x), em, _m in leaders]) or \
        dict.fromkeys(("disorder", "turn", "length", "aligned"))

    # ------------------------------------------------------------ leaders vs marks and classes
    item_index = GridIndex(32.0)
    for it in prob.items:
        if it.shape is not None:
            item_index.insert(it.index, it.shape.bbox())
    mark_pairs = set()
    class_touch: dict[str, dict[str, int]] = {}
    leaders_touching_class: dict[str, int] = {}
    vec_classes = {c: oc for c, oc in classes.items() if c not in RESERVED and oc.prims
                   and spec.avoid_value(a_leader, c) != "ignore"}
    for k, (pl, _x), _em, _m in leaders:
        own = placed[k].item
        hit_prims: dict[str, set[int]] = {}
        for si, (a, b) in enumerate(zip(pl, pl[1:])):
            for j in item_index.query(geom.segment_bbox(a, b, touch)):
                other = prob.items[j]
                if not exempt_mark(own, other) and other.shape.intersects_segment(a, b, touch):
                    mark_pairs.add((k, j))
            if si == 0:
                # lines and edges ending at the own mark pass the leader's start: skip its first px
                L = math.dist(a, b)
                if L <= START_SKIP_PX:
                    continue
                t = START_SKIP_PX / L
                a = (a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)
            for c, oc in vec_classes.items():
                for pi in oc.index().query(geom.segment_bbox(a, b, touch)):
                    if oc.prims[pi].intersects_segment(a, b, touch):
                        hit_prims.setdefault(c, set()).add(pi)
        for c, s in hit_prims.items():
            ct = class_touch.setdefault(c, {"points": 0, "lines": 0, "areas": 0})
            for pi in s:
                ct[_kind(vec_classes[c].prims[pi])] += 1
            leaders_touching_class[c] = leaders_touching_class.get(c, 0) + 1
    marks = {"touches": len(mark_pairs),
             "leaders_touching": len({k for k, _j in mark_pairs}),
             "examples": [[placed[k].id, prob.items[j].id] for k, j in sorted(mark_pairs)[:max_list]],
             "classes": {c: {**class_touch.get(c, {"points": 0, "lines": 0, "areas": 0}),
                             "leaders": leaders_touching_class.get(c, 0), "hard": spec.is_hard(a_leader, c)}
                         for c in sorted(vec_classes)}}

    # ------------------------------------------------------------ labels over data
    under: dict[str, dict] = {}
    for c, oc in sorted(classes.items()):
        if c in RESERVED or not oc.prims:
            continue
        pol = spec.avoid_value(a_label, c)
        if pol == "ignore" or spec.is_hard(a_label, c):
            continue
        hit: set[int] = set()
        lines_len = 0.0
        for p in placed:
            b = p.upright.shrink(TOL)
            for pi in oc.index().query(p.box.shrink(TOL)):
                prim = p.frame(oc.prims[pi])  # (a turned label: in its own frame)
                if prim.kind == "polyline":
                    if prim.intersects_box(b):
                        hit.add(pi)
                        em = p.item.label.em
                        lines_len += sum(clip_len(q, r, b) for q, r in zip(prim.points, prim.points[1:])) / em
                elif prim.intersects_box(b):
                    hit.add(pi)
        n_by_kind = {"points": 0, "lines": 0, "areas": 0}
        for pi in hit:
            n_by_kind[_kind(oc.prims[pi])] += 1
        total_by_kind = {"points": 0, "lines": 0, "areas": 0}
        for prim in oc.prims:
            total_by_kind[_kind(prim)] += 1
        under[c] = {"weight": pol, **{f"{kd}_hidden": n_by_kind[kd] for kd in n_by_kind if total_by_kind[kd]},
                    **{f"{kd}_total": total_by_kind[kd] for kd in total_by_kind if total_by_kind[kd]},
                    "lines_em": lines_len if total_by_kind["lines"] else None}

    # ------------------------------------------------------------ labels across contrast borders
    contrast = None
    luma = backdrop_luma(prob)
    if luma is not None:
        border, n = [], 0
        for p in placed:
            if p.internal and p.item.anchor_type == "point":
                continue
            b = p.box
            x0, x1 = max(math.ceil(b.x0 - 0.5), 0), min(math.ceil(b.x1 - 0.5), luma.shape[1])
            y0, y1 = max(math.ceil(b.y0 - 0.5), 0), min(math.ceil(b.y1 - 0.5), luma.shape[0])
            if x1 <= x0 or y1 <= y0:
                continue
            n += 1
            lo, hi = np.percentile(luma[y0:y1, x0:x1], [10, 90])
            if hi - lo >= CONTRAST_SPREAD:
                border.append(p.id)
        contrast = {"labels": n, "border": len(border), "rate": len(border) / n if n else None,
                    "examples": border[:max_list]}

    return {"leader_length": length, "near_crossings": near, "leader_order": order, "leader_marks": marks,
            "labels_over": under, "contrast": contrast,
            "thresholds": {"near_px": NEAR_PX, "touch_px": TOUCH_PX, "long_em": LONG_EM, "far": FAR,
                           "parallel_deg": PARALLEL_DEG, "contrast_spread": CONTRAST_SPREAD}}


def backdrop_luma(prob) -> np.ndarray | None:
    """Rec. 709 luma in [0, 1] behind the labels at every canvas pixel centre: the raster
    sources in order (the nearest raster pixel, composited by its alpha) over
    ``canvas.background``; None without raster sources or canvas."""
    from ..common.raster import decode_rgba, parse_color

    srcs = (prob.raw.get("obstacles") or {}).get("raster")
    if not srcs or not prob.bounded:
        return None
    w, h = int(math.ceil(prob.width)), int(math.ceil(prob.height))
    weights = np.array([0.2126, 0.7152, 0.0722])
    bg = parse_color(prob.opts.get("canvas", {}).get("background", "#ffffff")) / 255.0
    out = np.full((h, w), float(bg @ weights))
    xs, ys = np.arange(w) + 0.5, np.arange(h) + 0.5
    for src in srcs if isinstance(srcs, list) else [srcs]:
        try:
            rgba = decode_rgba(src)
        except Exception:  # noqa: BLE001 - an undecodable source draws nothing
            continue
        scale = float(src.get("scale", 1.0))
        ox, oy = (float(v) for v in src.get("offset", [0.0, 0.0]))
        px = np.floor((xs - ox) * scale).astype(np.int64)
        py = np.floor((ys - oy) * scale).astype(np.int64)
        cx = (px >= 0) & (px < rgba.shape[1])
        cy = (py >= 0) & (py < rgba.shape[0])
        if not cx.any() or not cy.any():
            continue
        sub = rgba[np.ix_(py[cy], px[cx])].astype(np.float64) / 255.0
        y, a = sub[..., :3] @ weights, sub[..., 3]
        region = out[np.ix_(cy, cx)]
        out[np.ix_(cy, cx)] = a * y + (1 - a) * region
    return out


def _kind(prim) -> str:
    if prim.kind == "polyline":
        return "lines"
    if prim.kind == "circle":
        return "points"
    return "areas"


def summary_fields(v: dict) -> dict:
    """Headline visual metrics for report tables."""
    under = v["labels_over"]
    return {
        "leader_len_p90_em": v["leader_length"]["p90_em"],
        "leader_len_max_em": v["leader_length"]["max_em"],
        "leaders_far": v["leader_length"]["far"],
        "leader_near_crossings": v["near_crossings"]["count"],
        "leader_parallel": v["near_crossings"]["parallel"],
        "leader_disorder": v["leader_order"]["disorder"],
        "leader_mark_touches": v["leader_marks"]["touches"],
        "leader_point_touches": sum(c["points"] for c in v["leader_marks"]["classes"].values()),
        "leader_line_touches": sum(c["lines"] for c in v["leader_marks"]["classes"].values()),
        "label_points_hidden": sum(c.get("points_hidden", 0) for c in under.values()),
        "label_lines_em": sum(c["lines_em"] or 0.0 for c in under.values()),
        "labels_on_contrast_border": (v.get("contrast") or {}).get("border"),
    }
