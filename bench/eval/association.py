"""Whose label is it, and what does it hide: label–point association and the data around labels.

What the stubs, own-mark-nearest and spacing work showed (ADR project/benchmark-measures):

* **Strictly nearer is not enough.** A reader takes a label for the label of the point
  nearest to it, and one about as near to another point reads as either's: North Korea's
  label, 1.0 px from its bubble and 1.4 px from Cameroon's, or Norway's, centred under
  Singapore's bubble with only its corner at its own (1.0 against 2.2 px). The ``ambiguity``
  metric of ``metrics.py`` counts only labels another shape is strictly nearer to. ``clarity``
  measures the *margin* by which a label's own point is nearer than any other, in em of the
  label's font, and counts labels below 0 (misattributed), 0.2 em (unclear: the engine's
  label margin) and 0.5 em (weak).
* **Every data point competes, labelled or not.** An unlabelled dot of a scatterplot next to
  a label reads as its point as much as a labelled one: the competitors are the marks of
  point items and the circles of the classes labels do not ignore.
* **Coincident points are one spot.** A label of one of two points at the same place names
  the spot: points closer together than a threshold need only the distance between them
  (as the engine's rule, spec §4.4), and a background circle drawn exactly at an item's
  point is that item's mark.
* **Leaders and stubs say whose a label is,** so the margin is measured for labels without
  a leader (``metrics.py`` measures leadered labels from the leader's first point). A point
  that comes nearer to a leadered label than the margin still reads as its point:
  ``leadered_unclear`` counts those.
* **Covering a point hides it,** whatever the problem's avoidance settings: ``points``
  counts the data points (as above) that what a label other than their own draws overlaps,
  and those it hides entirely (``hidden``): the outline of its text (``Placed.outline``),
  which renderers draw with a halo. A corner of the label's box that its text leaves empty
  hides nothing, as a leader may cross it. A point inside the box cannot be taken for the
  label's point, so the clarity measure leaves it out; a point partly under a label's edge
  competes like one beside it (it is as good as touching the label).
* **Labels too close to each other read as one:** ``spacing`` measures the gap from each
  label to the nearest other label, in em of the larger font of the two.
"""
from __future__ import annotations

import math

from ..common import spec
from ..common.geom import Box, GridIndex

# margins of the clarity measure, em of the label's font: below 0 another point is nearer
CLEAR_EM = {"misattributed": 0.0, "unclear": 0.2, "weak": 0.5}
LEVELS = list(CLEAR_EM)
DRAWN = ("misattributed", "unclear")  # the levels ``collect["ambiguous"]`` lists (weak ones are many)
# label gaps of the spacing measure, em of the larger font: below 0.2 em labels kept the old
# label margin only, below 0.4 em less than the engine's default spacing (ADR placement/margin)
CLOSE_EM = {"tight": 0.2, "close": 0.4}
REACH_EM = 2.0           # margins and gaps beyond this count as clear (quantiles are capped)
COINCIDENT_PX = 0.5      # points closer together than this are one spot
EPS_PX = 1e-3            # rounding: labels placed exactly at a threshold (stacked columns) meet it
RESERVED = spec.NON_OBSTACLE_CLASSES


def _quantile(vals: list[float], q: float) -> float | None:
    if not vals:
        return None
    s = sorted(vals)
    return s[min(len(s) - 1, int(q * (len(s) - 1) + 0.5))]


def data_points(prob, classes: dict, a_label: dict) -> list[tuple]:
    """The data points of a problem: ``(shape, owner)`` for the mark of every point item
    (``owner`` = its index) and every circle of a class labels do not ignore (``owner`` =
    None), except circles drawn exactly at an item's point (that item's own mark)."""
    pts = []
    refs = GridIndex(32.0)
    for it in prob.items:
        if it.anchor_type == "point" and it.shape is not None:
            pts.append((it.shape, it.index))
            refs.insert(it.index, Box(it.ref[0], it.ref[1], it.ref[0], it.ref[1]))
    for c, oc in sorted(classes.items()):
        if c in RESERVED or spec.avoid_value(a_label, c) == "ignore":
            continue
        for prim in oc.prims:
            if prim.kind != "circle":
                continue
            cx, cy = prim.shape.ref
            near = refs.query(Box(cx, cy, cx, cy).grow(COINCIDENT_PX))
            if any(math.dist(prob.items[j].ref, (cx, cy)) < COINCIDENT_PX for j in near):
                continue
            pts.append((prim.shape, None))
    return pts


def _center(shape) -> list[float]:
    b = shape.bbox()
    return [b.cx, b.cy]


def _index(points: list[tuple]) -> GridIndex:
    ix = GridIndex(32.0)
    for k, (shape, _owner) in enumerate(points):
        ix.insert(k, shape.bbox())
    return ix


def _others(prob, it, owner) -> bool:
    """A point that competes with item ``it``: not its own, not of its group."""
    if owner is None:
        return True
    if owner == it.index:
        return False
    g = it.raw.get("group")
    return g is None or prob.items[owner].raw.get("group") != g


def clarity(prob, placed: list, points: list[tuple], point_index: GridIndex, max_list: int = 25,
            collect: dict | None = None, misattributed: list | None = None) -> dict:
    """The margin by which each label without a leader is nearer to its own point than to any
    other data point: ``m = d_other − d_own`` (signed distances from the label box), counted
    below each threshold of ``CLEAR_EM`` (``m < min(τ·em, distance between the two points)``),
    split by the kind of the nearer point (an item's mark or a background circle). Points the
    label hides entirely do not compete (``points_covered`` counts them). Rates are of all
    placed labels; internal labels are not measured (nor the labels along their lines, which are
    internal ones: ``metrics["lines"]``). Leadered labels with another point
    nearer than the ``unclear`` margin count as ``leadered_unclear``. ``collect["ambiguous"]``
    receives the misattributed, unclear and leadered unclear labels with the point each may be
    taken for (of the worst level, the one with the smallest margin) and, as ``item``, the nearest
    labeled point (an item's mark) nearer to the label than its own, if any; ``misattributed`` the
    id of every label that such a labeled point is nearer to (an unlabeled point, which has no
    label of its own, does not make a label another's)."""
    counts = {k: 0 for k in CLEAR_EM}
    by_item = {k: 0 for k in CLEAR_EM}
    by_background = {k: 0 for k in CLEAR_EM}
    examples: dict[str, list] = {k: [] for k in CLEAR_EM}
    margins = []
    plain = leadered = leadered_unclear = 0
    leadered_examples = []
    for p in placed:
        if p.internal:
            continue
        it = p.item
        em = it.label.em
        if p.has_leader:
            # the leader says whose the label is, unless another point comes about as near as a
            # plain label's own point would be
            leadered += 1
            tau = CLEAR_EM["unclear"] * em
            for k in point_index.query(p.box.grow(tau)):
                shape, owner = points[k]
                if (_others(prob, it, owner) and math.dist(shape.ref, it.ref) >= COINCIDENT_PX
                        and not p.hides(shape.bbox()) and p.sdist(shape) < tau - EPS_PX):
                    leadered_unclear += 1
                    if len(leadered_examples) < max_list:
                        leadered_examples.append(p.id)
                    if collect is not None:
                        collect["ambiguous"].append({"label": p.id, "level": "leadered", "point": _center(shape)})
                    break
            continue
        plain += 1
        d_own = p.sdist(it.own_shape)
        reach = REACH_EM * em
        best = reach
        flags: dict[str, set[str]] = {}
        worst = None  # ((level, margin), shape): the point the label is most likely taken for
        nearest_item = None  # (margin, shape): the labeled point nearer to the label than its own, if any
        for k in point_index.query(p.box.grow(max(d_own, 0.0) + reach)):
            shape, owner = points[k]
            if not _others(prob, it, owner) or p.hides(shape.bbox()):
                continue  # its own, its group's, or hidden under the label
            sep = math.dist(shape.ref, it.ref)
            if sep < COINCIDENT_PX:
                continue
            m = p.sdist(shape) - d_own
            best = min(best, m)
            hit = [name for name, tau in CLEAR_EM.items() if m < min(tau * em, sep) - EPS_PX]
            for name in hit:
                flags.setdefault(name, set()).add("background" if owner is None else "item")
            if hit and collect is not None and (worst is None or (LEVELS.index(hit[0]), m) < worst[0]):
                worst = ((LEVELS.index(hit[0]), m), shape)
            if owner is not None and "misattributed" in hit and (nearest_item is None or m < nearest_item[0]):
                nearest_item = (m, shape)
        if worst is not None and LEVELS[worst[0][0]] in DRAWN:
            mark = {"label": p.id, "level": LEVELS[worst[0][0]], "point": _center(worst[1])}
            if nearest_item is not None:
                mark["item"] = _center(nearest_item[1])
            collect["ambiguous"].append(mark)
        margins.append(best / em)
        if misattributed is not None and nearest_item is not None:
            misattributed.append(p.id)
        for name, kinds in flags.items():
            counts[name] += 1
            if "item" in kinds:
                by_item[name] += 1
            else:
                by_background[name] += 1
            if len(examples[name]) < max_list:
                examples[name].append(p.id)
    n = len(placed)
    return {"plain": plain,
            **{name: counts[name] for name in CLEAR_EM},
            **{f"{name}_rate": (counts[name] / n) if n else None for name in CLEAR_EM},
            "by_item": by_item, "by_background": by_background,
            "margin_p10_em": _quantile(margins, 0.1), "margin_p50_em": _quantile(margins, 0.5),
            "leadered": leadered, "leadered_unclear": leadered_unclear,
            "leadered_unclear_rate": (leadered_unclear / n) if n else None,
            "thresholds_em": dict(CLEAR_EM), "reach_em": REACH_EM,
            "examples": {**examples, "leadered_unclear": leadered_examples}}


def points_covered(prob, placed: list, points: list[tuple], box_index: GridIndex, tol: float,
                   max_list: int = 25, collect: dict | None = None) -> dict:
    """Data points (``data_points``) that what a placed label other than their own draws overlaps
    (``Placed.outline``, the outline of its text, shrunk by ``tol``) or hides entirely (``hidden``:
    inside it), and the labels that cover any: whatever the avoidance settings, a covered point is
    hidden from the reader; one under a corner of a box that the text leaves empty is not. ``collect["covered"]`` receives each covered point: its center, half its
    extent, whether it is hidden and whether it is an item's mark (``labeled``)."""
    covered = covered_bg = hidden = 0
    total_bg = sum(1 for _s, owner in points if owner is None)
    labels: set[int] = set()
    examples = []
    for shape, owner in points:
        hit = inside = False
        bb = shape.bbox()
        for j in box_index.query(bb):
            p = placed[j]
            if not _others(prob, p.item, owner):
                continue
            if p.covers(shape, tol):
                hit = True
                inside = inside or shape.inside_convex(p.outline)
                labels.add(j)
                if len(examples) < max_list:
                    examples.append([p.id, prob.items[owner].id if owner is not None else None])
        if hit:
            covered += 1
            covered_bg += owner is None
            hidden += inside
            if collect is not None:
                collect["covered"].append({"point": [bb.cx, bb.cy], "r": max(bb.w, bb.h) / 2, "hidden": inside,
                                           "labeled": owner is not None})
    n_pts, n = len(points), len(placed)
    return {"total": n_pts, "covered": covered, "rate": (covered / n_pts) if n_pts else None, "hidden": hidden,
            "items_total": n_pts - total_bg, "items_covered": covered - covered_bg,
            "background_total": total_bg, "background_covered": covered_bg,
            "labels_covering": len(labels), "labels_covering_rate": (len(labels) / n) if n else None,
            "examples": examples}


def _gap_segment(a: Box, b: Box) -> list[float]:
    """The shortest segment ``[x0, y0, x1, y1]`` from box ``a`` to box ``b`` (a point where they touch)."""
    def span(a0, a1, b0, b1):
        if a1 < b0:
            return a1, b0
        if b1 < a0:
            return a0, b1
        m = (max(a0, b0) + min(a1, b1)) / 2
        return m, m
    (ax, bx), (ay, by) = span(a.x0, a.x1, b.x0, b.x1), span(a.y0, a.y1, b.y0, b.y1)
    return [ax, ay, bx, by]


def label_spacing(placed: list, box_index: GridIndex, collect: dict | None = None) -> dict:
    """The gap from each placed label to the nearest other one, in em of the larger font of the
    two (overlapping labels: 0): pairs and labels below each threshold of ``CLOSE_EM``.
    ``collect["close"]`` receives the gap of each pair nearer than ``close`` that does not overlap."""
    pairs = {name: 0 for name in CLOSE_EM}
    close_labels = 0
    nearest = []
    for k, p in enumerate(placed):
        em = p.item.label.em
        best = REACH_EM
        close = False
        for j in box_index.query(p.box.grow(REACH_EM * em)):
            if j == k:
                continue
            q = placed[j]
            e = max(em, q.item.label.em)
            d = p.gap(q)
            best = min(best, d / e)
            close = close or d < CLOSE_EM["close"] * e - EPS_PX
            if j > k:
                for name, tau in CLOSE_EM.items():
                    if d < tau * e - EPS_PX:
                        pairs[name] += 1
                if collect is not None and d < CLOSE_EM["close"] * e - EPS_PX and d > 0:
                    collect["close"].append(_gap_segment(p.box, q.box))  # (overlaps are drawn as such)
        nearest.append(best)
        close_labels += close
    n = len(placed)
    return {**{f"pairs_{name}": pairs[name] for name in CLOSE_EM},
            "labels_close": close_labels, "labels_close_rate": (close_labels / n) if n else None,
            "nearest_p10_em": _quantile(nearest, 0.1), "nearest_p50_em": _quantile(nearest, 0.5),
            "thresholds_em": dict(CLOSE_EM)}


def evaluate_association(prob, placed: list, classes: dict, a_label: dict, box_index: GridIndex, tol: float,
                         max_list: int = 25, collect: dict | None = None, misattributed: list | None = None) -> dict:
    points = data_points(prob, classes, a_label)
    ix = _index(points)
    return {"clarity": clarity(prob, placed, points, ix, max_list, collect, misattributed),
            "points": points_covered(prob, placed, points, box_index, tol, max_list, collect),
            "spacing": label_spacing(placed, box_index, collect)}


def summary_fields(a: dict) -> dict:
    """Headline association metrics for report tables."""
    c, pt, sp = a["clarity"], a["points"], a["spacing"]
    return {
        "clarity_misattributed_rate": c["misattributed_rate"],
        "clarity_unclear_rate": c["unclear_rate"],
        "clarity_weak_rate": c["weak_rate"],
        "clarity_unclear_background": c["by_background"]["unclear"],
        "clarity_margin_p10_em": c["margin_p10_em"],
        "leadered_unclear_rate": c["leadered_unclear_rate"],
        "points_covered": pt["covered"],
        "points_covered_rate": pt["rate"],
        "points_inside_labels": pt["hidden"],
        "labels_covering_points_rate": pt["labels_covering_rate"],
        "labels_close_rate": sp["labels_close_rate"],
        "label_gap_p10_em": sp["nearest_p10_em"],
    }
