"""Implementation-independent evaluation of one result.

``evaluate(problem, result, truth)`` re-derives everything from the JSON
problem/result pair (and the scenario's ``truth.json``): it never trusts the
result's own ``stats`` except for reporting them next to the re-verified values.
Hard tests use exact geometry with a tolerance of ``TOL`` = 0.5 px: a label box
violates something only if the box *shrunk by 0.5 px* still intersects it. A turned
label (``rotation``: the name of an area or a line along it) is tested as the box it
is drawn as: whatever it is tested against is turned back about the box's center into
the frame where the label is upright (``Placed``).
bench/README.md (Evaluator metrics) lists the metrics; the functions here define them.
"""
from __future__ import annotations

import functools
import math
import statistics
from dataclasses import dataclass, field
from typing import Any

from ..common import geom, spec
from ..common import text as textmod
from ..common.geom import TOL, Box, GridIndex, Point, Polygon
from ..common.model import (DIRECTIONS, PERCEPTUAL, Item, Problem, adjacent_box, load_problem,
                            position_order)
from . import association as assoc
from . import classes as clsmod
from . import clutter as cluttermod
from . import priority as pr
from . import visual as vis

SIDES = tuple(DIRECTIONS)
PERCEPT_RANK = {s: i for i, s in enumerate(PERCEPTUAL)}
RESERVED = spec.NON_OBSTACLE_CLASSES


def lower_policy(amap: dict) -> Any:
    """The policy for the marks of items of lower priority key (``lower_items``, else that of
    ``items``; spec §4.4)."""
    return amap["lower_items"] if "lower_items" in amap else spec.avoid_value(amap, "items")


def lower_cover(a_label: dict) -> bool:
    """``avoid.label.lower_items`` given and not hard: a label may cover the mark of a less
    important item, which then stays unlabeled (spec §4.4)."""
    return "lower_items" in a_label and a_label["lower_items"] != "hard"


def same_group(a: Item, b: Item) -> bool:
    g = a.raw.get("group")
    return g is not None and b.raw.get("group") == g


@dataclass
class Placed:
    """A placed label. ``box`` is the label's bounding box; a turned label (``rot`` degrees
    clockwise about its center) is the box ``upright`` turned, and its tests turn what they
    test back into the frame of that box."""

    id: str
    item: Item
    box: Box
    side: str | None
    model: str | None
    leaders: list[list[Point]] = field(default_factory=list)   # leader polylines (incl. fan leaders)
    underlines: list[list[Point]] = field(default_factory=list)
    ports: list[Point] = field(default_factory=list)
    raw: dict = field(default_factory=dict)
    rot: float = 0.0
    upright: Box | None = None     # the reported box (``box`` unless the label is turned)

    def __post_init__(self):
        if self.upright is None:
            self.upright = self.box

    @staticmethod
    def of(pid: str, item: Item, p: dict, leaders=(), underlines=(), ports=()) -> "Placed":
        up = Box.from_dict(p["box"])
        rot = float(p.get("rotation") or 0.0)
        box = up
        if rot:
            c = (up.cx, up.cy)
            q = [geom.turn_point(v, c, rot) for v in up.corners()]
            box = Box(min(v[0] for v in q), min(v[1] for v in q), max(v[0] for v in q), max(v[1] for v in q))
        return Placed(pid, item, box, p.get("anchor_side"), p.get("model"), list(leaders), list(underlines),
                      list(ports), p, rot, up)

    @property
    def internal(self) -> bool:
        return self.model == "internal" or self.side == "internal"

    @property
    def along(self) -> bool:
        """The label of a line anchor that lies along its line (on it or beside it, spec §6.5a)."""
        return self.item.line is not None and self.model == "internal"

    @property
    def center(self) -> Point:
        return (self.upright.cx, self.upright.cy)

    def local(self, q: Point) -> Point:
        """``q`` in the frame where the label is its upright box."""
        return geom.turn_point(q, self.center, -self.rot) if self.rot else q

    def frame(self, shape):
        """``shape`` (a shape or a primitive) in the frame where the label is its upright box."""
        return shape.turned(self.center, -self.rot) if self.rot else shape

    def quad(self, shrink: float = 0.0) -> list[Point]:
        """The corners of the label as drawn, the box shrunk by ``shrink`` first."""
        b = self.upright.shrink(shrink) if shrink else self.upright
        return [geom.turn_point(v, self.center, self.rot) for v in b.corners()] if self.rot else b.corners()

    def hits(self, shape, tol: float = 0.0) -> bool:
        """The label shrunk by ``tol`` intersects ``shape``."""
        return self.frame(shape).intersects_box(self.upright.shrink(tol))

    def within(self, shape, tol: float = 0.0) -> bool:
        """The label shrunk by ``tol`` lies inside ``shape``."""
        return self.frame(shape).contains_box(self.upright.shrink(tol))

    def sdist(self, shape) -> float:
        """The signed distance between the label and ``shape`` (≤ 0 when they overlap)."""
        return self.frame(shape).sdist_box(self.upright)

    def clip_area(self, shape) -> float:
        return self.frame(shape).clip_area(self.upright)

    def seg_hits(self, a: Point, b: Point, tol: float = 0.0) -> bool:
        """The segment ``a``–``b`` runs through the label shrunk by ``tol``."""
        return geom.seg_box_intersects(self.local(a), self.local(b), self.upright.shrink(tol))

    @functools.cached_property
    def ink(self) -> list[Point] | None:
        """The outline of what the label draws, in the frame where it is upright, as the engine outlines
        text for leaders (spec §7): the convex hull of the cells of the glyphs of its text (bundled
        Noto Sans, at the reported font size, line starts and baselines) and of a composite's text
        parts, and of the boxes of its icon and box parts; None for a label drawn as its box (one
        without text, or without the text's lines)."""
        pts: list[Point] = []

        def text_points(t: dict, x0: float, y0: float):
            lines = t.get("lines") or []
            bases = t.get("baseline_offsets") or []
            xs = t.get("x_offsets") or [t.get("x_offset", 0.0)] * len(lines)
            f = textmod.font(textmod.resolve_weight(t.get("font_weight", 400)))
            size = float(t.get("font_size", 12))
            for line, base, xo in zip(lines, bases, xs):
                for c0, c1, up, down in f.ink_cells(line, size) or ():
                    x, y = x0 + xo, y0 + base
                    pts.extend(((x + c0, y - up), (x + c1, y - up), (x + c1, y + down), (x + c0, y + down)))

        up = self.upright
        if self.raw.get("text"):
            text_points(self.raw["text"], up.x0, up.y0)
        for part in self.raw.get("parts") or []:
            b = part.get("box")
            if not b:
                continue
            if part.get("text"):
                text_points(part["text"], b["x"], b["y"])
            else:
                pts.extend(Box.xywh(b["x"], b["y"], b["w"], b["h"]).corners())
        hull = geom.convex_hull(pts)
        return hull if len(hull) >= 3 else None

    @functools.cached_property
    def outline(self) -> list[Point]:
        """What the label hides, on the canvas: ``ink`` (its box for a label drawn as its box), turned with the
        label; a convex polygon in ``convex_hull``'s order. A corner of the box that the text leaves empty
        hides nothing, as a leader may cross it (spec §7)."""
        pts = self.ink if self.ink is not None else self.upright.corners()
        if self.rot:
            pts = [geom.turn_point(v, self.center, self.rot) for v in pts]
        return geom.convex_hull(pts)

    def covers(self, shape, tol: float = 0.0) -> bool:
        """What the label draws (``outline``, shrunk by ``tol``) overlaps ``shape``."""
        return self.hits(shape, tol) and shape.clip_convex_area([self.outline], tol) > 1e-9

    def seg_hits_ink(self, a: Point, b: Point, tol: float = 0.0) -> bool:
        """The segment ``a``–``b`` runs through what the label draws (``ink``, shrunk by ``tol``):
        through its text, not only an empty corner of its box; for a label drawn as its box, through
        the box."""
        if self.ink is None:
            return self.seg_hits(a, b, tol)
        return geom.seg_hull_intersects(self.local(a), self.local(b), self.ink, tol)

    def hides(self, bb: Box) -> bool:
        """The box ``bb`` lies inside the label."""
        if not self.rot:
            return self.box.contains_box(bb)
        return all(self.upright.contains_point(self.local(v)) for v in bb.corners())

    def overlaps(self, o: "Placed", tol: float) -> bool:
        """The two labels overlap by more than ``tol`` both ways (each shrunk by half of it)."""
        if not self.rot and not o.rot:
            ox, oy = self.box.overlap_extent(o.box)
            return ox > tol and oy > tol
        if self.upright.w <= tol or self.upright.h <= tol:
            return False
        return o.hits(Polygon([self.quad(tol / 2)]), tol / 2)

    def gap(self, o: "Placed") -> float:
        """The distance between the two labels (0 when they overlap)."""
        if not self.rot and not o.rot:
            return geom.box_box_dist(self.box, o.box)
        return o.frame(Polygon([self.quad()])).dist_box(o.upright)

    def overlap_area(self, o: "Placed") -> float:
        if not self.rot and not o.rot:
            return self.box.intersection_area(o.box)
        return o.clip_area(Polygon([self.quad()]))

    @property
    def has_leader(self) -> bool:
        return bool(self.leaders)


@functools.lru_cache(maxsize=None)
def _result_validator():
    import jsonschema

    return jsonschema.Draft202012Validator(spec.schema("result"))


def _leader_own_shape(p, start, group_members: dict):
    """The mark a leader of the placed label ``p`` starts at: its item's, or for a group label
    the member's nearest to the leader's start."""
    members = group_members.get(p.item.raw.get("group"))
    if not members:
        return p.item.own_shape
    return min(members, key=lambda it: it.shape.sdist(start)).shape


def _segments(pl: list[Point]):
    for i in range(len(pl) - 1):
        yield pl[i], pl[i + 1]


def _mean(v: list[float]) -> float | None:
    return float(statistics.fmean(v)) if v else None


def _coverage_entry(vals: list[float], a_label: dict, name: str) -> dict:
    """The coverage of class ``name`` under the placed labels (``vals``: covered share per label)."""
    return {"mean": _mean(vals), "max": max(vals) if vals else None,
            "touching": (sum(1 for v in vals if v > 1e-3) / len(vals)) if vals else None,
            "hard": spec.is_hard(a_label, name), "weight": spec.avoid_value(a_label, name)}


def _union(hulls: list, measure) -> float:
    """``measure`` of a primitive under the union of the convex ``hulls``, by inclusion–exclusion
    (``measure(hs)``: under the intersection of the hulls ``hs``); a subset that meets nothing ends its branch."""
    def rec(start: int, chosen: list, sign: float) -> float:
        s = 0.0
        for k in range(start, len(hulls)):
            sub = chosen + [hulls[k]]
            m = measure(sub)
            if m > 0.0:
                s += sign * m + rec(k + 1, sub, -sign)
        return s
    return rec(0, [], 1.0)


def _obstacle_cover(oc: clsmod.ObstacleClass, outlines: list[list[Point]], index: GridIndex) -> dict:
    """How much of the class's vector primitives lies under what the labels draw (``outlines``: their
    ``Placed.outline``; what two labels cover together counts once), as area, whatever the primitives are:

    * ``area``: the area of the primitives, px²: a closed shape's (a point's circle, a polygon), a stroke's
      length × its width; each primitive on its own, so two drawn over each other count twice;
    * ``covered_area``: the part of that under a label, px². A corner of a label's box that its text leaves
      empty covers nothing.
    """
    area = under = 0.0
    for prim in oc.prims:
        near = [outlines[k] for k in index.query(prim.bbox())]
        if prim.kind == "polyline":
            segs = list(zip(prim.points, prim.points[1:]))
            area += prim.width * sum(math.dist(a, c) for a, c in segs)
            if near:
                under += prim.width * sum(_union(near, lambda hs, a=a, c=c: geom.seg_convex_len(a, c, hs))
                                          for a, c in segs)
        else:
            a = prim.shape.area()
            area += a
            if near:
                under += min(a, _union(near, prim.shape.clip_convex_area))
    return {"area": area, "covered_area": min(area, under)}


def _prefix_len(order: list[Item], ids: set[str]) -> int:
    """How many items at the start of ``order`` are in ``ids``."""
    n = 0
    for it in order:
        if it.id not in ids:
            break
        n += 1
    return n


def _parse_placed(prob: Problem, result: dict, checks: dict) -> tuple[list[Placed], dict[str, dict]]:
    by_id = {}
    for p in result.get("placements", []):
        if p.get("id") in by_id:
            checks["duplicate_ids"].append(p.get("id"))
        by_id[p.get("id")] = p
    items = prob.item_by_id()
    for pid in by_id:
        if pid not in items:
            checks["unknown_ids"].append(pid)
    placed = []
    for it in prob.items:
        p = by_id.get(it.id)
        if p is None:
            checks["missing_ids"].append(it.id)
            continue
        if not p.get("placed"):
            continue
        if "box" not in p:
            checks["placed_without_box"].append(it.id)
            continue
        leaders, unders, ports = [], [], []
        for L in ([p["leader"]] if p.get("leader") else []) + list(p.get("leaders") or []):
            pts = [tuple(q) for q in L.get("points", [])]
            if len(pts) >= 2:
                leaders.append(pts)
            if L.get("underline"):
                unders.append([tuple(q) for q in L["underline"]])
            if L.get("port"):
                ports.append(tuple(L["port"]))
        placed.append(Placed.of(it.id, it, p, leaders, unders, ports))
    return placed, by_id


def evaluate(problem: dict, result: dict, truth: dict | None = None, *, tol: float = TOL,
             removal_test: bool = True, max_list: int = 25, marks: bool = False, obstacle_cover: bool = False) -> dict:
    """The metrics of one result. ``out["outcome"]`` says what becomes of each item's label for a reader:
    ``readable``, ``ambiguous`` (nearer to another labeled point than to its own), lost to a ``conflict`` or
    ``omitted``. With ``obstacle_cover``, each entry of ``out["coverage"]`` for a
    class of vector primitives also says how much of the class's area lies under the placed labels
    (``_obstacle_cover``: ``area``, ``covered_area`` under what the labels draw, ``Placed.outline``). With ``marks``, ``out["marks"]`` also lists every violation the
    metrics count, with what a renderer needs to draw it (``bench/render.py``):

    * ``labels``, ``leaders``: ids of the labels in a conflict (over another label, a mark, a
      hard class, the canvas edge; its own mark) and of those whose leader is in one (crossing,
      through the text of a label, its own or another's, or a hard class; off the canvas);
    * ``overlaps``: the ``[x0, y0, x1, y1]`` areas two labels share, ``crossings``: the ``[x, y]``
      where leaders cross;
    * ``tight_leaders``: ids of labels whose leader comes nearer than the clearance to another leader
      or a mark (or runs through a mark), enters its own label's box beside its text, or starts beside
      another in nearly the same direction;
    * ``ambiguous``: ``{"label", "level", "point"}`` for labels another data point is nearer to
      (``misattributed``), about as near (``unclear``) or, with a leader, nearer than the margin
      (``leadered``): the point it may be taken for (``association.clarity``), and ``item``, the
      labeled point nearer to it than its own, where there is one;
    * ``covered``: ``{"point", "r", "hidden", "labeled"}`` for data points under another item's label
      (``labeled``: the mark of an item, not an unlabeled point);
    * ``close``: ``[x0, y0, x1, y1]`` from label to label where two are nearer than 0.4 em;
    * ``outcome``: the ids of the labels that ``out["outcome"]`` counts as ``ambiguous`` and as lost to a
      ``conflict`` (which, of the labels above, a host loses), and ``overlap_labels``, ``crossing_labels``:
      the ids of the two labels of each of ``overlaps`` and ``crossings``.
    """
    engine = pr.from_result(result.get("placements", []))
    prob = load_problem(problem, ranks={k: v.rank for k, v in engine.items()} if engine else None)
    opts = prob.opts
    a_label = opts.get("avoid", {}).get("label", {})
    a_leader = opts.get("avoid", {}).get("leader", {})
    checks = {"schema_errors": [], "duplicate_ids": [], "unknown_ids": [], "missing_ids": [],
              "placed_without_box": []}
    for e in sorted(_result_validator().iter_errors(result), key=lambda e: list(e.absolute_path))[:max_list]:
        checks["schema_errors"].append(f"/{'/'.join(map(str, e.absolute_path))}: {e.message[:200]}")
    placed, by_id = _parse_placed(prob, result, checks)
    n = len(prob.items)
    pidx = {p.id: k for k, p in enumerate(placed)}
    placed_ids = set(pidx)

    # ---------------------------------------------------------------- priority / ranks
    infos = engine
    rank_source = "result"
    if infos is None or set(infos) != {it.id for it in prob.items}:
        infos = pr.reference(prob)
        rank_source = "reference"
    ranks = {k: v.rank for k, v in infos.items()}
    gsum = sum(pr.gain(r) for r in ranks.values())
    placed_weighted = (sum(pr.gain(ranks[i]) for i in placed_ids) / gsum) if gsum > 0 else 0.0
    required = [it.id for it in prob.items if it.required]
    req_missing = [i for i in required if i not in placed_ids]

    # ---------------------------------------------------------------- indexes
    classes = clsmod.build_classes(prob, truth)
    box_index = GridIndex(32.0)
    for k, p in enumerate(placed):
        box_index.insert(k, p.box)
    item_index = GridIndex(32.0)       # marks of point items (class "items")
    shape_index = GridIndex(32.0)      # every item's own shape (ambiguity)
    for it in prob.items:
        if it.shape is not None:
            item_index.insert(it.index, it.shape.bbox())
        shape_index.insert(it.index, it.own_shape.bbox())

    hard = {"label_label": 0, "label_item": 0, "label_lower": 0, "own_mark": 0, "internal_outside": 0,
            "canvas_edge": 0, "leader_leader": 0, "leader_near": 0, "leader_angle": 0, "leader_label": 0, "leader_own_label": 0,
            "leader_item": 0, "leader_canvas": 0}
    examples: dict[str, list] = {}
    # conflicts (geometric overlaps every labeler must avoid) per placed label: unary (the label against
    # marks, classes, the canvas) and pairs of labels. A leader through another item's mark and a leader
    # through its own label's box but not its text break spacing rules of the engine (like leader_near
    # and leader_angle), not conflicts: the leader still ends at its own mark, the text stays legible.
    # A leader may cross another label's box where its text leaves it empty (spec §7)
    conf_unary: set[int] = set()
    conf_pairs: set[tuple[int, int]] = set()
    # for ``marks``: the labels and leaders in a conflict, leaders breaking a spacing rule
    leader_bad: set[int] = set()
    leader_tight: set[int] = set()
    lower_covering: set[int] = set()
    cross_points: list[Point] = []
    cross_labels: list[tuple[int, int]] = []  # the two labels of each of ``cross_points``

    def note(kind, what):
        lst = examples.setdefault(kind, [])
        if len(lst) < max_list:
            lst.append(what)

    labels_hard = spec.is_hard(a_label, "labels")
    items_hard = spec.is_hard(a_label, "items")
    lower_hard = lower_policy(a_label) == "hard"
    covers_lower = lower_cover(a_label)
    item_keys = pr.keys(infos, float(opts.get("priority", {}).get("band", 0) or 0))
    edge_hard = spec.is_hard(a_label, "canvas_edge")
    own_policy = a_label.get("own_mark", "hard")
    hard_classes = sorted(c for c in classes if c not in RESERVED and spec.is_hard(a_label, c))
    leader_hard_classes = sorted(c for c in classes if c not in RESERVED and spec.is_hard(a_leader, c))
    area = prob.label_area()
    canvas = prob.leader_area()

    # -- label vs label
    overlap_pairs = []
    for k, p in enumerate(placed):
        for j in box_index.query(p.box):
            if j <= k:
                continue
            if p.overlaps(placed[j], tol):
                overlap_pairs.append((p.id, placed[j].id))
    if labels_hard:
        hard["label_label"] = len(overlap_pairs)
        conf_pairs.update((pidx[a], pidx[b]) for a, b in overlap_pairs)
        for a, b in overlap_pairs[:max_list]:
            note("label_label", [a, b])

    # -- label vs items, own mark, internal containment, classes, canvas edge
    for p in placed:
        if items_hard or lower_hard or covers_lower:
            for j in item_index.query(p.box.shrink(tol)):
                other = prob.items[j]
                if other.id == p.id or not p.hits(other.shape, tol):
                    continue
                # the marks of less important items follow lower_items; a label covering one
                # excludes that item's label
                lower = item_keys[other.id] < item_keys[p.id] and not same_group(p.item, other)
                if lower and covers_lower and other.id in placed_ids:
                    hard["label_lower"] += 1
                    note("label_lower", [p.id, other.id])
                    conf_pairs.add((pidx[p.id], pidx[other.id]))
                    lower_covering.add(pidx[p.id])
                if lower_hard if lower else items_hard:
                    hard["label_item"] += 1
                    note("label_item", [p.id, other.id])
                    conf_unary.add(pidx[p.id])
        own = p.item.mark
        if p.along:
            # along its line (spec §6.5a): no farther from it than the offset and the bend a place
            # allows, the label's height; beside the line (side top or bottom), not on it
            stroke = p.item.own_shape
            if p.sdist(stroke) > p.item.offset + p.upright.h + tol:
                hard["internal_outside"] += 1
                note("internal_outside", p.id)
                conf_unary.add(pidx[p.id])
            elif p.side != "internal" and own_policy == "hard" and p.hits(stroke, tol):
                hard["own_mark"] += 1
                note("own_mark", p.id)
                conf_unary.add(pidx[p.id])
        elif p.internal:
            shp = p.item.own_shape
            if not p.within(shp, tol):
                hard["internal_outside"] += 1
                note("internal_outside", p.id)
                conf_unary.add(pidx[p.id])
        elif own is not None and own_policy != "ignore":
            if own_policy == "hard":
                if p.hits(own, tol):
                    hard["own_mark"] += 1
                    note("own_mark", p.id)
                    conf_unary.add(pidx[p.id])
            elif isinstance(own_policy, str) and own_policy.startswith("partial:"):
                f = float(own_policy.split(":", 1)[1])
                a = own.area()
                if a > 0 and p.clip_area(own) / a > f + 0.01:
                    hard["own_mark"] += 1
                    note("own_mark", p.id)
                    conf_unary.add(pidx[p.id])
        for c in hard_classes:
            if classes[c].label_hits(p, tol):
                key = f"class:{c}"
                hard[key] = hard.get(key, 0) + 1
                note(key, p.id)
                conf_unary.add(pidx[p.id])
        if area is not None and edge_hard and not area.contains_box(p.box, tol):
            hard["canvas_edge"] += 1
            note("canvas_edge", p.id)
            conf_unary.add(pidx[p.id])

    # the labels in a conflict of their own (the leaders' conflicts follow)
    label_bad = set(conf_unary) | lower_covering
    if labels_hard:
        label_bad.update(pidx[i] for pair in overlap_pairs for i in pair)

    # -- leaders
    seg_index = GridIndex(32.0)
    segs: list[tuple[int, Point, Point]] = []
    for k, p in enumerate(placed):
        for pl in p.leaders + p.underlines:
            for a, b in _segments(pl):
                sid = len(segs)
                segs.append((k, a, b))
                seg_index.insert(sid, geom.segment_bbox(a, b))
    crossing_pairs = set()
    for sid, (k, a, b) in enumerate(segs):
        q = geom.segment_bbox(a, b)
        for tid in seg_index.query(q):
            if tid <= sid:
                continue
            k2, c, d = segs[tid]
            if k2 == k:
                continue
            if geom.segments_cross(a, b, c, d, tol):
                crossing_pairs.add((min(k, k2), max(k, k2)))
                if marks:
                    cross_points.append(geom.crossing_point(a, b, c, d))
                    cross_labels.append((k, k2))
    leader_crossings = len(crossing_pairs)
    lopts = opts.get("leaders", {})

    def clearance(it):
        return spec.length(lopts["clearance"], it.label.em)

    if spec.is_hard(a_leader, "leaders"):
        hard["leader_leader"] = leader_crossings
        conf_pairs.update(crossing_pairs)
        leader_bad.update(k for pair in crossing_pairs for k in pair)
        for a, b in sorted(crossing_pairs)[:max_list]:
            note("leader_leader", [placed[a].id, placed[b].id])
        # leaders closer than the clearance (except where both start), and distant leaders
        # starting within 1 em in nearly the same direction (spec §7)
        min_angle = float(lopts.get("min_angle_between", 10))
        with_leaders = [k for k, p in enumerate(placed) if p.leaders]
        reach = max((max(clearance(placed[k].item), placed[k].item.label.em) for k in with_leaders), default=0.0)
        lb_index = GridIndex(32.0)
        lbox = {}
        for k in with_leaders:
            pts = [q for pl in placed[k].leaders + placed[k].underlines for q in pl]
            lbox[k] = Box(min(q[0] for q in pts), min(q[1] for q in pts), max(q[0] for q in pts), max(q[1] for q in pts))
            lb_index.insert(k, lbox[k])
        near_pairs, angle_pairs = set(), set()
        for k in with_leaders:
            pk = placed[k]
            for k2 in sorted(set(lb_index.query(lbox[k].grow(reach)))):
                if k2 <= k or (k, k2) in crossing_pairs:
                    continue
                pk2 = placed[k2]
                clr = max(clearance(pk.item), clearance(pk2.item))
                near = max(pk.item.label.em, pk2.item.label.em)
                for A in vis.label_leaders(pk):
                    for B in vis.label_leaders(pk2):
                        d = vis.leader_approach(A, B, clr)
                        if d is not None and d < clr - tol:
                            near_pairs.add((k, k2))
                        if (min_angle > 0 and pk.model == "distant" and pk2.model == "distant"
                                and vis.leaders_parallel(A, B, near, min_angle - 0.05)):
                            angle_pairs.add((k, k2))
        hard["leader_near"] = len(near_pairs)
        hard["leader_angle"] = len(angle_pairs)
        leader_tight.update(k for pair in near_pairs | angle_pairs for k in pair)
        for a, b in sorted(near_pairs)[:max_list]:
            note("leader_near", [placed[a].id, placed[b].id])
        for a, b in sorted(angle_pairs)[:max_list]:
            note("leader_angle", [placed[a].id, placed[b].id])
    leader_label_pairs = set()   # through another label's text
    own_label_box = own_label_text = 0
    leader_item_pairs = set()
    leader_class_hits: dict[str, int] = {}
    lengths_em, bends = [], []
    leader_items_hard = spec.is_hard(a_leader, "items")
    leader_lower_hard = lower_policy(a_leader) == "hard"
    group_members: dict = {}
    for it in prob.items:
        if it.raw.get("group") is not None and it.shape is not None:
            group_members.setdefault(it.raw["group"], []).append(it)
    baseline_port = opts.get("leaders", {}).get("port") == "baseline"
    for k, p in enumerate(placed):
        if not p.leaders:
            continue
        def through_labels(a, b, q):
            for j in box_index.query(q):
                if j != k and placed[j].seg_hits(a, b, tol) and placed[j].seg_hits_ink(a, b, tol):
                    leader_label_pairs.add((k, j))

        for pl in p.underlines:  # the underline is part of the leader (spec §7): other labels only
            for a, b in _segments(pl):
                through_labels(a, b, geom.segment_bbox(a, b))
        for pl in p.leaders:
            lengths_em.append(geom.polyline_length(pl) / p.item.label.em)
            bends.append(max(0, len(pl) - 2))
            # with port "baseline" the leader ends at the underline below the first line, which can lie
            # inside the box: its last segment is exempt; every other leader must stay out of its label
            if canvas is not None and not all(canvas.grow(tol).contains_point(e) for e in pl):
                hard["leader_canvas"] += 1
                note("leader_canvas", p.id)
                conf_unary.add(k)
                leader_bad.add(k)
            seglist = list(_segments(pl))
            for si, (a, b) in enumerate(seglist):
                q = geom.segment_bbox(a, b)
                through_labels(a, b, q)
                if not (baseline_port and si == len(seglist) - 1) and p.seg_hits(a, b, tol):
                    hard["leader_own_label"] += 1
                    note("leader_own_label", p.id)
                    own_label_box += 1
                    if p.seg_hits_ink(a, b, tol):
                        own_label_text += 1
                        conf_unary.add(k)
                        leader_bad.add(k)
                    else:
                        leader_tight.add(k)
                if leader_items_hard or leader_lower_hard:
                    # leaders keep the clearance from other marks (spec §7); a leader must only not
                    # cross a mark closer than the clearance to its start when it is a fan or boundary
                    # label's (crowded marks) or when that mark touches the box of its own mark
                    r = clearance(p.item) - tol
                    start = pl[0]
                    own_box = _leader_own_shape(p, start, group_members).bbox()
                    for j in (item_index.query(q.grow(r)) if r > 0 else ()):
                        other = prob.items[j]
                        if (j, k) in leader_item_pairs or vis.exempt_mark(p.item, other):
                            continue
                        if not (leader_lower_hard if item_keys[other.id] < item_keys[p.id] else leader_items_hard):
                            continue
                        rr = r
                        if p.model in ("fan", "boundary"):
                            if other.own_shape.contains(start):
                                continue
                            if other.own_shape.sdist(start) < clearance(p.item):
                                rr = 0.0
                        elif other.own_shape.sdist(start) < clearance(p.item) and other.shape.dist_box(own_box) <= tol:
                            rr = 0.0
                        if other.shape.intersects_segment(a, b, rr):
                            leader_item_pairs.add((j, k))
                            note("leader_item", [p.id, other.id])
                            leader_tight.add(k)
                for c in leader_hard_classes:
                    if classes[c].segment_hits(a, b):
                        leader_class_hits[c] = leader_class_hits.get(c, 0) + 1
                        note(f"leader_class:{c}", p.id)
                        conf_unary.add(k)
                        leader_bad.add(k)
    leader_labels_hard = spec.is_hard(a_leader, "labels")
    if leader_labels_hard:
        hard["leader_label"] = len(leader_label_pairs)
        conf_pairs.update(leader_label_pairs)
        leader_bad.update(k for k, _j in leader_label_pairs)
        for a, b in sorted(leader_label_pairs)[:max_list]:
            note("leader_label", [placed[a].id, placed[b].id])
    if leader_items_hard or leader_lower_hard:
        hard["leader_item"] = len(leader_item_pairs)
    for c, v in leader_class_hits.items():
        hard[f"leader_class:{c}"] = v
    hard_total = int(sum(v for v in hard.values()))
    spacing = hard["leader_near"] + hard["leader_angle"] + hard["leader_item"] + own_label_box - own_label_text
    usable = _usable(placed, ranks, conf_unary, conf_pairs)
    usable_weighted = (sum(pr.gain(ranks[placed[k].id]) for k in usable) / gsum) if gsum > 0 else 0.0

    # ---------------------------------------------------------------- soft coverage
    coverage: dict[str, dict] = {}
    for c, oc in sorted(classes.items()):
        if spec.avoid_value(a_label, c) == "ignore":
            coverage[c] = {"mean": None, "max": None, "touching": None, "hard": False, "weight": "ignore"}
            continue
        coverage[c] = _coverage_entry([oc.label_covered(p) / p.upright.area for p in placed if p.upright.area > 0],
                                      a_label, c)
    if obstacle_cover:
        outlines = [p.outline for p in placed]
        outline_index = GridIndex(32.0)
        for k, p in enumerate(placed):
            outline_index.insert(k, p.box)
        for c, oc in classes.items():
            if oc.prims:
                coverage[c].update(_obstacle_cover(oc, outlines, outline_index))
    vals_items, vals_labels = [], []
    for k, p in enumerate(placed):
        if p.upright.area <= 0:
            continue
        s = 0.0
        for j in item_index.query(p.box):
            other = prob.items[j]
            if other.id != p.id:
                s += p.clip_area(other.shape)
        vals_items.append(min(1.0, s / p.upright.area))
        s = 0.0
        for j in box_index.query(p.box):
            if j != k:
                s += p.overlap_area(placed[j])
        vals_labels.append(min(1.0, s / p.upright.area))
    for name, vals in (("items", vals_items), ("labels", vals_labels)):
        coverage[name] = _coverage_entry(vals, a_label, name)

    # ---------------------------------------------------------------- ambiguity
    ambiguous = []
    for p in placed:
        own = p.item.own_shape
        if p.has_leader:
            # a leader is read by the outline it ends at: where a mark lies on a larger one, the leader
            # ends inside the larger shape but at the smaller one's outline
            q = p.leaders[0][0]
            d_own = abs(own.sdist(q))
            probe = Box(q[0], q[1], q[0], q[1]).grow(d_own + 1e-6)
            nearest_other = min((abs(prob.items[j].own_shape.sdist(q)) for j in shape_index.query(probe)
                                 if prob.items[j].id != p.id), default=math.inf)
        else:
            d_own = p.sdist(own)
            probe = p.box.grow(max(d_own, 0.0) + 1e-6)
            nearest_other = min((p.sdist(prob.items[j].own_shape) for j in shape_index.query(probe)
                                 if prob.items[j].id != p.id), default=math.inf)
        if nearest_other < d_own - 1e-6:
            ambiguous.append(p.id)

    # ---------------------------------------------------------------- shape fidelity
    gaps = []
    eligible = internal_ok = 0
    inner_pad_opt = opts.get("placement", {}).get("inner_padding", "0.2em")
    for p in placed:
        own = p.item.own_shape if p.item.shape is not None or p.internal else p.item.dot
        if not p.internal and not p.has_leader and p.model in ("adjacent", "slider", None) and own is not None:
            gaps.append(p.sdist(own) - p.item.offset)
        if p.item.line is not None:
            continue  # a line holds no label inside (its labels along it: ``lines``)
        shp = p.item.own_shape
        pad = spec.length(inner_pad_opt, p.item.label.em)
        if shp.fits_box(p.upright.w, p.upright.h, pad):
            eligible += 1
            if p.internal:
                internal_ok += 1

    # ---------------------------------------------------------------- spread over the data
    region = _region_coverage(prob, placed_ids, float(opts.get("defaults", {}).get("font", {}).get("size", 12)))

    # ---------------------------------------------------------------- position preference
    pos_ranks = []
    hist = {s: 0 for s in PERCEPTUAL}
    for p in placed:
        if p.side in PERCEPT_RANK and not p.has_leader:
            pos_ranks.append(PERCEPT_RANK[p.side])
            hist[p.side] += 1

    # ---------------------------------------------------------------- priority fidelity
    order = sorted(prob.items, key=lambda it: ranks[it.id])
    prefix = _prefix_len(order, placed_ids)
    usable_prefix = _prefix_len(order, {placed[k].id for k in usable})
    ndcg = pr.ndcg_at_k([ranks[i] for i in placed_ids], list(ranks.values()))
    inversions = None
    inversion_ids: list[str] = []
    if removal_test:
        inversion_ids, untestable_ids = _removal_test(prob, placed, infos, classes, hard_classes, tol)
        inversions = len(inversion_ids)
    else:
        untestable_ids = []
    cov_metrics = None
    cg = pr.coverage_groups(prob)
    if cg:
        groups, m = cg
        sat = []
        for g, ids in sorted(groups.items()):
            need = min(m, len(ids))
            got = sum(1 for i in ids if i in placed_ids)
            sat.append((g, got >= need, got, need))
        cov_metrics = {"groups": len(sat), "satisfied": sum(1 for s in sat if s[1]),
                       "satisfaction": sum(1 for s in sat if s[1]) / len(sat) if sat else None,
                       "unsatisfied": [s[0] for s in sat if not s[1]][:max_list], "min_per_group": m}

    # ---------------------------------------------------------------- text degradation
    deg = {"wrapped": 0, "alternative": 0, "truncated": 0, "shrunk": 0}
    n_text = 0
    for p in placed:
        infos_t = []
        if p.raw.get("text"):
            infos_t.append((p.raw["text"], p.item.label))
        for part in p.raw.get("parts") or []:
            if part.get("text"):
                infos_t.append((part["text"], None))
        if not infos_t:
            continue
        n_text += 1
        flags = set()
        for t, lab in infos_t:
            used = t.get("used", "original")
            lines = t.get("lines", [])
            has_wrap = lab.has_wrap if lab is not None else False
            if len(lines) > 1 and not has_wrap:
                flags.add("wrapped")
            if used.startswith("alternative"):
                flags.add("alternative")
            if used == "truncated" or t.get("truncated"):
                flags.add("truncated")
            nominal = lab.font_size if lab is not None else None
            if t.get("scale", 1.0) < 0.999 or (nominal is not None and t.get("font_size", nominal) < nominal - 1e-6):
                flags.add("shrunk")
        for f in flags:
            deg[f] += 1
    text_deg = {k: (v / n_text if n_text else None) for k, v in deg.items()}
    text_deg["n_text"] = n_text

    stats = result.get("stats", {}) or {}
    n_placed = len(placed)
    stubs = sum(1 for p in placed if (p.raw.get("leader") or {}).get("stub"))
    found: dict | None = {"ambiguous": [], "covered": [], "close": []} if marks else None
    mis_ids: list[str] = []
    association = assoc.evaluate_association(prob, placed, classes, a_label, box_index, tol, max_list, collect=found,
                                             misattributed=mis_ids)
    # what becomes of each item's label for a reader: a label nearer to another labeled point than to its own is
    # ambiguous (an unlabeled point has no label to be mistaken for), no more use than one in a conflict, and is dropped before the conflicts between two labels are resolved, so that it costs no other
    # label its place
    mis = {pidx[i] for i in mis_ids} - conf_unary
    readable = _usable(placed, ranks, conf_unary | mis, conf_pairs)
    out = {
        "problem": {"n_items": n, "canvas": [prob.width, prob.height] if prob.bounded else None,
                    "preset": opts.get("preset"), "omission": opts.get("priority", {}).get("omission", "strict"),
                    "classes": sorted(classes), "hard_classes": hard_classes, "warnings": prob.warnings},
        "placement": {"placed": n_placed, "total": n, "placed_rate": n_placed / n if n else None,
                      "placed_weighted": placed_weighted, "required_total": len(required),
                      "required_placed": not req_missing, "required_missing": req_missing[:max_list],
                      "models": _hist(p.model or "none" for p in placed)},
        "hard": {"total": hard_total, **hard, "conflicts": hard_total - spacing, "spacing": spacing,
                 "examples": examples},
        "usable": {"count": len(usable), "rate": len(usable) / n if n else None, "weighted": usable_weighted,
                   "prefix": usable_prefix,
                   "in_conflict": len(conf_unary | {k for pair in conf_pairs for k in pair})},
        "leaders": {"count": sum(len(p.leaders) for p in placed),
                    "labels_with_leader": sum(1 for p in placed if p.leaders),
                    "rate": (sum(1 for p in placed if p.leaders) / n_placed) if n_placed else None,
                    "stubs": stubs, "stub_rate": (stubs / n_placed) if n_placed else None,
                    "crossings": leader_crossings, "label_intersections": len(leader_label_pairs),
                    "length_mean_em": _mean(lengths_em), "length_max_em": max(lengths_em) if lengths_em else None,
                    "bends_mean": _mean(bends), "bends_max": max(bends) if bends else None},
        "coverage": coverage,
        "ambiguity": {"rate": (len(ambiguous) / n_placed) if n_placed else None, "count": len(ambiguous),
                      "examples": ambiguous[:max_list]},
        "shape": {"adjacent_n": len(gaps), "adjacent_gap_mean": _mean(gaps),
                  "adjacent_gap_abs_mean": _mean([abs(g) for g in gaps]),
                  "adjacent_gap_max_abs": max((abs(g) for g in gaps), default=None),
                  "adjacent_touch_rate": (sum(1 for g in gaps if abs(g) <= tol) / len(gaps)) if gaps else None,
                  "own_mark_violations": hard["own_mark"], "internal_outside": hard["internal_outside"],
                  "internal_eligible": eligible,
                  "internal_rate": (internal_ok / eligible) if eligible else None},
        "position": {"n": len(pos_ranks), "rank_mean": _mean(pos_ranks), "hist": hist},
        "spread": region,
        "priority": {"rank_source": rank_source, "prefix_length": prefix, "prefix_rate": prefix / n if n else None,
                     "ndcg_at_k": ndcg, "k": n_placed, "inversions": inversions,
                     "inversion_examples": inversion_ids[:max_list],
                     "removal_untestable": len(untestable_ids),
                     "reported_inversions": stats.get("priority_inversions"), "coverage": cov_metrics,
                     "placed_weighted": placed_weighted},
        "text": text_deg,
        "runtime": {"runtime_ms": stats.get("runtime_ms"), "iterations": stats.get("iterations"),
                    "time_guard_hit": stats.get("time_guard_hit"), "candidates": stats.get("candidates"),
                    "implementation": stats.get("implementation"), "phases_ms": stats.get("phases_ms")},
        "reported": {k: stats.get(k) for k in ("placed", "total", "hard_violations", "leader_crossings",
                                                "priority_inversions", "placed_weighted")},
        "result_check": {k: v[:max_list] for k, v in checks.items()},
        "visual": vis.evaluate_visual(prob, placed, classes, a_label, a_leader, max_list),
        "association": association,
        "outcome": {"readable": len(readable), "ambiguous": len(mis),
                    "conflict": n_placed - len(readable) - len(mis), "omitted": n - n_placed},
        "clutter": cluttermod.evaluate_clutter(prob, placed),
        "lines": _line_labels(prob, placed, tol, max_list),
    }
    out["summary"] = summary(out)
    if found is not None:
        overlaps = []
        if labels_hard:
            for a, b in overlap_pairs:
                p, q = placed[pidx[a]].box, placed[pidx[b]].box  # (of turned labels: their bounding boxes)
                overlaps.append([max(p.x0, q.x0), max(p.y0, q.y0), min(p.x1, q.x1), min(p.y1, q.y1)])
        lost = set(range(n_placed)) - set(readable) - mis
        out["marks"] = {"labels": [placed[k].id for k in sorted(label_bad)],
                        "leaders": [placed[k].id for k in sorted(leader_bad)],
                        "tight_leaders": [placed[k].id for k in sorted(leader_tight - leader_bad)],
                        "overlaps": overlaps, "crossings": [list(q) for q in cross_points], **found,
                        # what ``outcome`` makes of each label: the ambiguous ones and those lost to a conflict;
                        # the two labels of each of ``overlaps`` and ``crossings``
                        "outcome": {"ambiguous": [placed[k].id for k in sorted(mis)],
                                    "conflict": [placed[k].id for k in sorted(lost)]},
                        "overlap_labels": [list(pair) for pair in overlap_pairs] if labels_hard else [],
                        "crossing_labels": [[placed[a].id, placed[b].id] for a, b in cross_labels]}
    return out


def _line_labels(prob: Problem, placed: list[Placed], tol: float, max_list: int = 25) -> dict | None:
    """The labels of line anchors (spec §6.5a; None for a problem without any). A label lies
    **along** its line when it is an ``internal`` one: ``on`` the line (side ``internal``) or
    beside it; the others stand ``beside_dot``, the point halfway along the line, or on a leader
    to it (``leadered``). For the labels along their lines:

    * ``middle_offset``: how far the label's center lies from the middle of the line, along the
      line, as a share of half its length (0: the middle, 1: an end);
    * ``angle_error``: for a turned label, the angle between the label and the line under it (the
      chord between the points half a label width before and after the point of the line nearest
      to the label's center), in degrees;
    * ``off_line``: labels farther from their line than ``placement.offset`` plus their height
      (counted as ``internal_outside`` among the hard violations);
    * ``over_line``: labels beside their line whose box (shrunk by the tolerance) lies on its
      stroke (counted as ``own_mark`` where ``avoid.label.own_mark`` is hard)."""
    lines = [it for it in prob.items if it.line is not None]
    if not lines:
        return None
    by_id = {p.id: p for p in placed}
    along = on = beside = leadered = turned = off = over = 0
    middle, angle = [], []
    off_ids, over_ids = [], []
    for it in lines:
        p = by_id.get(it.id)
        if p is None:
            continue
        if not p.along:
            leadered += p.has_leader
            beside += not p.has_leader
            continue
        along += 1
        on += p.side == "internal"
        stroke = it.own_shape
        if p.sdist(stroke) > it.offset + p.upright.h + tol:
            off += 1
            off_ids.append(p.id)
        elif p.side != "internal" and p.hits(stroke, tol):
            over += 1
            over_ids.append(p.id)
        length = it.line_length()
        s = it.line_project(p.center)
        if length > 0:
            middle.append(abs(s - length / 2) / (length / 2))
        if p.rot:
            turned += 1
            a, b = it.line_at(s - p.upright.w / 2), it.line_at(s + p.upright.w / 2)
            if a != b:
                d = (math.degrees(math.atan2(b[1] - a[1], b[0] - a[0])) - p.rot) % 180.0
                angle.append(min(d, 180.0 - d))
    n_placed = along + beside + leadered
    return {"items": len(lines), "placed": n_placed, "along": along, "on": on, "beside_dot": beside,
            "leadered": leadered, "turned": turned,
            "along_rate": along / len(lines), "placed_rate": n_placed / len(lines),
            "middle_offset_mean": _mean(middle), "middle_offset_max": max(middle, default=None),
            "angle_error_mean_deg": _mean(angle), "angle_error_max_deg": max(angle, default=None),
            "off_line": off, "over_line": over,
            "examples": {"off_line": off_ids[:max_list], "over_line": over_ids[:max_list]}}


REGION_EM = 8.0


def _region_coverage(prob: Problem, placed_ids: set[str], em: float) -> dict:
    """Of the populated regions (cells of ``REGION_EM`` em of the default font holding an item's reference
    point), the share with at least one label: whether the labels spread over the data or crowd where it is
    sparse (even distribution, Imhof 1975)."""
    cell = REGION_EM * em
    populated: dict[tuple[int, int], bool] = {}
    for it in prob.items:
        k = (math.floor(it.ref[0] / cell), math.floor(it.ref[1] / cell))
        populated[k] = populated.get(k, False) or it.id in placed_ids
    labeled = sum(1 for v in populated.values() if v)
    return {"cell_px": cell, "regions": len(populated), "labeled": labeled,
            "region_coverage": labeled / len(populated) if populated else None}


def _usable(placed: list[Placed], ranks: dict[str, int], unary: set[int], pairs: set[tuple[int, int]]) -> list[int]:
    """The placed labels a host keeps by dropping conflicts in priority order: a label in a unary conflict
    (over a mark, a hard class, the canvas edge; its leader through a hard class or its own text, or off
    the canvas) is dropped, and of two conflicting labels (overlap, crossing leaders, a leader through the
    other's text, a label over the mark of a placed item) the more important one is kept. Equals every
    placed label without conflicts."""
    other: dict[int, set[int]] = {}
    for a, b in pairs:
        other.setdefault(a, set()).add(b)
        other.setdefault(b, set()).add(a)
    kept: set[int] = set()
    for k in sorted(range(len(placed)), key=lambda k: (ranks[placed[k].id], k)):
        if k not in unary and not (other.get(k, set()) & kept):
            kept.add(k)
    return sorted(kept)


def _hist(vals) -> dict:
    h: dict[str, int] = {}
    for v in vals:
        h[v] = h.get(v, 0) + 1
    return dict(sorted(h.items()))


def summary(m: dict) -> dict:
    """Flat headline metrics for report tables."""
    cov = m["coverage"]
    soft = [v["mean"] for k, v in cov.items() if v["mean"] is not None and not v["hard"] and k != "labels"]
    return {
        "placed": m["placement"]["placed"], "total": m["placement"]["total"],
        "placed_rate": m["placement"]["placed_rate"], "placed_weighted": m["placement"]["placed_weighted"],
        "hard_violations": m["hard"]["total"], "hard_conflicts": m["hard"].get("conflicts"),
        "hard_spacing": m["hard"].get("spacing"), "usable": (m.get("usable") or {}).get("count"),
        "usable_rate": (m.get("usable") or {}).get("rate"),
        "usable_weighted": (m.get("usable") or {}).get("weighted"),
        "usable_prefix": (m.get("usable") or {}).get("prefix"),
        "leader_crossings": m["leaders"]["crossings"],
        "leader_rate": m["leaders"]["rate"], "stub_rate": m["leaders"].get("stub_rate"),
        "ambiguity_rate": m["ambiguity"]["rate"],
        "adjacent_gap_abs_mean": m["shape"]["adjacent_gap_abs_mean"], "internal_rate": m["shape"]["internal_rate"],
        "region_coverage": (m.get("spread") or {}).get("region_coverage"),
        "position_rank_mean": m["position"]["rank_mean"], "priority_inversions": m["priority"]["inversions"],
        "prefix_rate": m["priority"]["prefix_rate"], "ndcg_at_k": m["priority"]["ndcg_at_k"],
        "coverage_satisfaction": (m["priority"]["coverage"] or {}).get("satisfaction"),
        "soft_coverage_mean": _mean(soft), "runtime_ms": m["runtime"]["runtime_ms"],
        "schema_errors": len(m["result_check"]["schema_errors"]),
        **(vis.summary_fields(m["visual"]) if "visual" in m else {}),
        **(assoc.summary_fields(m["association"]) if "association" in m else {}),
        **(cluttermod.summary_fields(m["clutter"]) if "clutter" in m else {}),
        "line_labels": (m.get("lines") or {}).get("items"),
        "line_along_rate": (m.get("lines") or {}).get("along_rate"),
        "line_middle_offset": (m.get("lines") or {}).get("middle_offset_mean"),
        "line_angle_error_deg": (m.get("lines") or {}).get("angle_error_max_deg"),
    }


def _candidate_positions(it: Item) -> list[tuple[str, Box]]:
    """Candidates of the removal test that the item may actually use: the fixed adjacent positions of
    its position order (when the ``adjacent`` model is enabled; an explicit list restricts them, spec
    §6.1) and, for area anchors, the pole of inaccessibility (unless ``internal: never``). A line
    anchor has none: its labels go along the line, turned to it (spec §6.5a), where the test's
    upright boxes do not stand for them, and beside the dot halfway along it only when no stretch
    of the line takes the label — an omitted line item is untestable."""
    w, h = it.label.w, it.label.h
    out = []
    if it.line is not None:
        return out
    if it.anchor_type == "area":
        if it.internal != "never":
            c = it.area.inner_center()
            out.append(("internal", Box(c[0] - w / 2, c[1] - h / 2, c[0] + w / 2, c[1] + h / 2)))
        shape = it.dot
    else:
        shape = it.shape
    if "adjacent" in (it.models or ["adjacent"]):
        for s in position_order(it.position_order):
            if s in DIRECTIONS:
                out.append((s, adjacent_box(shape, it.offset, w, h, s)))
    return out


def _removal_test(prob: Problem, placed: list[Placed], infos: dict, classes: dict, hard_classes: list[str],
                  tol: float) -> tuple[list[str], list[str]]:
    """Omitted items that have a feasible adjacent position given only the placed items of
    higher or equal key (spec §9.2 removal test, 8 adjacent positions + area pole), and the
    omitted items without any such candidate (untestable).

    Conservative: a position counts as feasible only if the label box *grown* by ``tol``
    is free, so contacts within the tolerance never produce an inversion. Hard labels keep
    the label gap (the spacing, at least the margin) and hard marks the label margin
    (spec §4.4) from it, by ``tol`` more; with ``placement.own_nearest`` the position must
    be nearer to the item's own mark than to any other mark it may not cover by the margin
    (or the distance between the marks), by ``tol`` more, likewise than to the mark of any
    less important item it may cover (``lower_items`` given and not hard) but does not hide
    entirely, and than to any unlabeled point it does not hide entirely — each where one of
    the item's 8 fixed positions keeps clear of them (or hides the marks): the engine leaves
    such an item out rather than place a label that could be another's (ADR placement/margin,
    priority/lower-items, placement/unlabeled-points).
    """
    opts = prob.opts
    margin_opt = (opts.get("defaults") or {}).get("margin", "0.2em")
    spacing_opt = (opts.get("defaults") or {}).get("spacing")
    own_nearest_opt = (opts.get("placement") or {}).get("own_nearest", True)
    own_nearest = own_nearest_opt is not False

    def margin(it: Item) -> float:
        return spec.length(margin_opt, it.label.em)

    def label_gap(it: Item) -> float:
        m = margin(it)
        return max(m, 2 * m if spacing_opt is None else spec.length(spacing_opt, it.label.em))

    band = float(opts.get("priority", {}).get("band", 0) or 0)
    keys = pr.keys(infos, band)
    a_label = opts.get("avoid", {}).get("label", {})
    a_leader = opts.get("avoid", {}).get("leader", {})
    labels_hard = spec.is_hard(a_label, "labels")
    items_hard = spec.is_hard(a_label, "items")
    lower_hard = lower_policy(a_label) == "hard"
    covers_lower = lower_cover(a_label)
    leader_labels_hard = spec.is_hard(a_leader, "labels")
    edge_hard = spec.is_hard(a_label, "canvas_edge")
    area = prob.label_area()
    placed_ids = {p.id for p in placed}
    item_index = GridIndex(32.0)
    for it in prob.items:
        if it.shape is not None:
            item_index.insert(it.index, it.shape.bbox())
    order = sorted(placed, key=lambda p: keys[p.id], reverse=True)
    g_max = max((label_gap(p.item) for p in placed), default=0.0)
    box_index = GridIndex(32.0)
    seg_list: list[tuple[int, Point, Point]] = []
    seg_index = GridIndex(32.0)
    for k, p in enumerate(order):
        box_index.insert(k, p.box)
        for pl in p.leaders + p.underlines:
            for a, b in _segments(pl):
                seg_index.insert(len(seg_list), geom.segment_bbox(a, b))
                seg_list.append((k, a, b))
    # the unlabeled points (circles of the classes labels do not ignore, not drawn at an item's point)
    unlabeled = [shape for shape, owner in assoc.data_points(prob, classes, a_label) if owner is None] \
        if own_nearest_opt is True else []
    point_index = GridIndex(32.0)
    for k, shape in enumerate(unlabeled):
        point_index.insert(k, shape.bbox())

    # the engine flattens the curves of an SVG background (spec §4.5): a circle drawn there is a
    # polygon within the flattening tolerance inside it. Whether a fixed position keeps clear of
    # the points grants the engine that leeway, so that the rule never applies to fewer items here
    # than in the engine.
    svgs = (prob.raw.get("obstacles") or {}).get("svg") or []
    leeway = max((float(s.get("tolerance", spec.element_default("obstacles.svg.tolerance")))
                  for s in (svgs if isinstance(svgs, list) else [svgs])), default=0.0)

    def point_nearer(it: Item, b: Box, d_own: float, m: float, t: float) -> bool:
        """An unlabeled point the box does not hide entirely comes nearer to it than the own mark
        plus the margin (at most the distance to the own mark's point), by ``t`` more; with ``t``
        below 0, a point within the box grown by −t counts as hidden too."""
        for k in point_index.query(b.grow(max(d_own, 0.0) + m + max(t, 0.0))):
            shape = unlabeled[k]
            if b.grow(max(-t, 0.0)).contains_box(shape.bbox()):
                continue  # hidden entirely, not a competitor
            if shape.sdist_box(b) < d_own + min(m, math.dist(shape.ref, it.ref)) + t:
                return True
        return False

    @functools.lru_cache(maxsize=None)
    def points_rule_of(index: int) -> bool:
        # the rule holds for the item when one of its 8 fixed positions keeps clear of the points
        it = prob.items[index]
        shape = it.dot if it.anchor_type == "area" else it.shape
        for pos in PERCEPTUAL:
            b = adjacent_box(shape, it.offset, it.label.w, it.label.h, pos)
            if not point_nearer(it, b, shape.sdist_box(b), margin(it), -leeway):
                return True
        return False

    def points_rule(it: Item) -> bool:
        return bool(unlabeled) and points_rule_of(it.index)

    @functools.lru_cache(maxsize=None)
    def lower_rule_of(index: int) -> bool:
        # the rule holds against the less important marks the item may cover when one of its 8
        # fixed positions hides or keeps clear of them
        it = prob.items[index]
        shape = it.dot if it.anchor_type == "area" else it.shape
        m = margin(it)
        for pos in PERCEPTUAL:
            b = adjacent_box(shape, it.offset, it.label.w, it.label.h, pos)
            d_own = shape.sdist_box(b)
            for j in item_index.query(b.grow(max(d_own, 0.0) + m)):
                other = prob.items[j]
                if (other.id == it.id or keys[other.id] >= keys[it.id] or same_group(it, other)
                        or b.contains_box(other.shape.bbox())):
                    continue
                if other.shape.sdist_box(b) < d_own + min(m, math.dist(other.ref, it.ref)):
                    break
            else:
                return True
        return False

    def lower_rule(it: Item) -> bool:
        return covers_lower and own_nearest and lower_rule_of(it.index)
    out = []
    untestable = []
    for it in prob.items:
        if it.id in placed_ids:
            continue
        kh = keys[it.id]
        own = it.shape
        if covers_lower and own is not None and any(
                keys[order[k].id] > kh and not same_group(order[k].item, it)
                and own.intersects_box(order[k].box.grow(tol)) for k in box_index.query(own.bbox().grow(tol))):
            continue  # a more important label covers its mark (lower_items)
        cands = _candidate_positions(it)
        if not cands:
            untestable.append(it.id)
        m_h = margin(it)
        g_h = label_gap(it)
        for _side, b in cands:
            g = b.grow(tol)
            if area is not None and edge_hard and not area.contains_box(b):
                continue
            ok = True
            if labels_hard:
                for k in box_index.query(g.grow(g_h + g_max)):
                    o = order[k]
                    if keys[o.id] >= kh and (o.box.overlaps(g) or geom.box_box_dist(o.box, b)
                                             < max(g_h, label_gap(o.item)) + tol):
                        ok = False
                        break
            if ok and leader_labels_hard:
                for s in seg_index.query(g):
                    k, a, c = seg_list[s]
                    if keys[order[k].id] >= kh and geom.seg_box_intersects(a, c, g):
                        ok = False
                        break
            if ok and (items_hard or lower_hard):
                for j in item_index.query(g.grow(m_h)):
                    other = prob.items[j]
                    if other.id == it.id:
                        continue
                    if not other.shape.intersects_box(g):
                        # the margin, never more than the mark keeps from the own mark's box
                        d = other.shape.dist_box(b)
                        if own is None or d >= m_h + tol or d >= other.shape.dist_box(own.bbox()) + tol:
                            continue
                    lower = keys[other.id] < kh and not same_group(it, other)
                    if lower_hard if lower else items_hard:
                        ok = False
                        break
            if ok and own_nearest and own is not None:
                # clearly nearer to its own mark than to any mark it may not cover, or may cover
                # but does not hide (spec §4.4)
                d_own = own.sdist_box(b)
                for j in item_index.query(b.grow(max(d_own, 0.0) + m_h + tol)):
                    other = prob.items[j]
                    if other.id == it.id or same_group(it, other):
                        continue
                    lower = keys[other.id] < kh
                    if not (lower_hard if lower else items_hard):
                        # a less important mark it may cover competes unless it hides it entirely,
                        # where one of the item's 8 fixed positions hides or keeps clear of them
                        if not (lower and lower_rule(it)) or b.shrink(tol).contains_box(other.shape.bbox()):
                            continue
                    s = min(m_h, math.dist(other.ref, it.ref))
                    if other.shape.sdist_box(b) < d_own + s + tol:
                        ok = False
                        break
                if ok and points_rule(it) and point_nearer(it, b, d_own, m_h, tol):
                    ok = False
            if ok:
                for c in hard_classes:
                    if classes[c].box_hits(g):
                        ok = False
                        break
            if ok:
                out.append(it.id)
                break
    return out, untestable

