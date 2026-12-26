#!/usr/bin/env python3
"""Generate the `place` conformance cases in conformance/place/ (format: conformance/README.md).

Every case is a small problem plus expected *properties* that any correct implementation
must satisfy (hard guarantees, forced outcomes, exact text layout), not one particular
solution. Usage: python3 tools/conformance/make_place_cases.py [--check]
"""
import base64
import json
import math
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "conformance/place"

SAFE = {"hard_violations": 0, "leader_crossings": 0, "priority_inversions": 0, "deterministic": True}


def pt(id_, x, y, text, **extra):
    item = {"id": id_, "anchor": {"type": "point", "x": x, "y": y}, "label": {"type": "text", "text": text}}
    item.update(extra)
    return item


def case(name, problem, expect, comment=None):
    c = {"kind": "place", "name": name}
    if comment:
        c["$comment"] = comment
    c.update(problem if "problem_file" in problem else {"problem": problem})
    c["expect"] = {**SAFE, **expect}
    return c


CASES = {}

# --- positions -------------------------------------------------------------------------
CASES["single-point-top"] = case(
    "a lone point gets the first position of the perceptual order",
    {"canvas": {"width": 200, "height": 120}, "items": [pt("a", 100, 60, "Alpha")]},
    {"placed": 1, "anchor_side": {"a": "top"}, "model": {"a": "adjacent"}, "inside_canvas": True,
     "touch_gap_max": 0.5})

CASES["cartographic-order"] = case(
    "cartographic order starts at top-right",
    {"canvas": {"width": 200, "height": 120}, "placement": {"position_order": "cartographic"},
     "items": [pt("a", 100, 60, "Alpha")]},
    {"placed": 1, "anchor_side": {"a": "top-right"}, "inside_canvas": True})

CASES["explicit-order"] = case(
    "an explicit position order is followed when nothing is in the way",
    {"canvas": {"width": 200, "height": 120}, "placement": {"position_order": ["bottom", "top"]},
     "items": [pt("a", 100, 60, "Alpha")]},
    {"placed": 1, "anchor_side": {"a": "bottom"}})

CASES["canvas-edge"] = case(
    "labels stay inside the canvas (minus padding) next to its edges",
    {"canvas": {"width": 160, "height": 100, "padding": 4},
     "items": [pt("tl", 2, 2, "TopLeftCorner"), pt("br", 158, 98, "BottomRight"),
               pt("r", 158, 50, "RightEdge")]},
    {"placed": 3, "inside_canvas": True})

CASES["two-close-points"] = case(
    "two nearby points both get non-overlapping labels",
    {"canvas": {"width": 300, "height": 200}, "items": [pt("a", 120, 80, "Alpha"), pt("b", 126, 84, "Beta")]},
    {"placed": 2, "inside_canvas": True})

CASES["no-room"] = case(
    "a label larger than the canvas cannot be placed",
    {"canvas": {"width": 40, "height": 30},
     "items": [pt("long", 20, 15, "A label much wider than the whole canvas")]},
    {"placed": 0, "unplaced_ids": ["long"], "reasons": {"long": "no_feasible_candidate"}})

CASES["hard-obstacle"] = case(
    "a hard vector obstacle above the point pushes the label elsewhere",
    {"canvas": {"width": 200, "height": 140},
     "obstacles": {"vector": [{"class": "blocker", "rects": [[60, 20, 80, 45]]}]},
     "avoid": {"label": {"blocker": "hard"}},
     "items": [pt("a", 100, 70, "Alpha")]},
    {"placed": 1, "inside_canvas": True})

CASES["blocked-everywhere"] = case(
    "a point surrounded by hard obstacles is reported with its blocking reason",
    {"canvas": {"width": 200, "height": 140}, "placement": {"models": ["adjacent", "slider"]},
     "obstacles": {"vector": [{"class": "wall", "rects": [[0, 0, 200, 64], [0, 76, 200, 64],
                                                          [0, 64, 94, 12], [106, 64, 94, 12]]}]},
     "avoid": {"label": {"wall": "hard"}},
     "degrade": ["omit"], "output": {"include": ["explanations"]},
     "items": [pt("a", 100, 70, "Alpha")]},
    {"placed": 0, "reasons": {"a": "no_feasible_candidate"}, "blocking": {"a": ["wall"]}})

CASES["blocked-with-others"] = case(
    "the blocking classes of an omitted item are reported whatever the search tries for others",
    {"canvas": {"width": 200, "height": 140}, "output": {"include": ["explanations"]},
     "items": [pt("off", -60, -20, "Outside"), pt("in", 100, 70, "Inside")]},
    {"placed_ids": ["in"], "reasons": {"off": "no_feasible_candidate"}, "blocking": {"off": ["canvas_edge"]}})

# --- priority and omission ------------------------------------------------------------
# one allowed position per item: co-located items compete for the same box
ONE_SLOT = {"models": ["adjacent"], "position_order": ["right"]}

CASES["priority-strict"] = case(
    "co-located items: the highest priority keeps its label, omissions lowest first",
    {"canvas": {"width": 200, "height": 60}, "placement": ONE_SLOT, "degrade": ["omit"],
     "items": [pt("low", 60, 30, "Low", priority=1.0), pt("high", 60, 30, "High", priority=3.0),
               pt("mid", 60, 30, "Mid", priority=2.0)]},
    {"placed": 1, "placed_ids": ["high"], "unplaced_ids": ["low", "mid"],
     "omission_order": ["low", "mid"], "reasons": {"low": "omitted_by_priority"}})

CASES["prefix-mode"] = case(
    "prefix omission: the placed set is a prefix of the priority order",
    {"problem_file": "../problems/priority-prefix.json"},
    {"prefix": True})

# t1's name is wider than the canvas and fits only wrapped (the ladder's wrap step): without
# the ladder the prefix would end at t1, and t2, which fits, would go without a label
CASES["prefix-ladder"] = case(
    "prefix omission runs the degradation ladder before it cuts the order",
    {"canvas": {"width": 120, "height": 160}, "priority": {"omission": "prefix"},
     "items": [pt("t0", 60, 30, "Alpha", priority=3.0),
               pt("t1", 60, 80, "Federal Republic of Germany", priority=2.0),
               pt("t2", 60, 130, "Gamma", priority=1.0)]},
    {"prefix": True, "placed": 3, "text_lines": {"t1": ["Federal Republic", "of Germany"]}})

# Port Moresby fits when Ljubljana, Johannesburg and Kuala Lumpur all move, which takes more
# steps than a visit has in the other modes (spec §10.2)
CASES["prefix-long-chain"] = case(
    "prefix omission: three labels move aside for the item that would end the order",
    {"canvas": {"width": 260, "height": 100}, "priority": {"omission": "prefix"},
     "items": [pt(name, x, y, name, priority=7.0 - k, anchor={
         "type": "point", "x": x, "y": y, "mark": {"shape": "circle", "r": 3}}) for k, (name, x, y) in enumerate((
         ("Tegucigalpa", 86, 29), ("Kuala Lumpur", 189, 76), ("Ljubljana", 223, 87),
         ("Rio de Janeiro", 114, 44), ("Johannesburg", 208, 86), ("Quito", 234, 76),
         ("Port Moresby", 129, 32)))]},
    {"prefix": True, "placed": 7})

# low has only distant candidates, generated once high's label fills the canvas: every one is
# dropped while generated (spec §6.7) but statically fine, and counts for the explanation (the
# strips beside high's label, 8.3 px wide, are too narrow even for low's shrunk label)
CASES["explain-blocked-by-labels"] = case(
    "an item whose statically feasible candidates placed labels block is omitted_by_priority",
    {"canvas": {"width": 396, "height": 296}, "output": {"include": ["explanations"]},
     "items": [{"id": "high", "anchor": {"type": "point", "x": 10, "y": 10},
                "label": {"type": "box", "width": 368, "height": 268}, "priority": 2.0},
               pt("low", 388, 288, "Low", priority=1.0, placement={"models": ["distant"]})]},
    {"placed_ids": ["high"], "reasons": {"low": "omitted_by_priority"}})

# found by a search over random problems: before the priority repair (spec §10.3) the local
# search left one item omitted whose position only a label of lower priority occupied
CASES["strict-repair"] = case(
    "strict omission: no omitted item is blocked only by labels of lower priority",
    {"problem_file": "../problems/strict-repair.json"},
    {"placed_min": 50})


def random_problem(seed):
    """The random problem of `seed` of rust/crates/la-core/tests/random_problems.rs (SplitMix64)."""
    m64 = (1 << 64) - 1
    state = [seed]

    def nxt():
        state[0] = (state[0] + 0x9E3779B97F4A7C15) & m64
        z = state[0]
        z = ((z ^ (z >> 30)) * 0xBF58476D1CE4E5B9) & m64
        z = ((z ^ (z >> 27)) * 0x94D049BB133111EB) & m64
        return z ^ (z >> 31)

    def rng(a, b):
        return a + (b - a) * ((nxt() >> 11) / (1 << 53))

    def below(n):
        return nxt() % n

    words = ["Alpha", "Beta", "Gamma", "Delta", "Epsilon", "Zeta", "Eta", "Theta", "Iota", "Kappa",
             "org.example.Name", "A much longer label"]
    w, h = rng(200.0, 500.0), rng(150.0, 400.0)
    n = 5 + below(40)
    clustered = below(2) == 0
    items = []
    for i in range(n):
        if clustered:
            x = w * 0.5 + rng(-60.0, 60.0)
            y = h * 0.5 + rng(-45.0, 45.0)
        else:
            x, y = rng(0.0, w), rng(0.0, h)
        text = words[below(len(words))]
        kind = below(6)
        if kind == 0:
            label = {"type": "composite", "gap": 2, "parts": [
                {"type": "icon", "width": 9, "height": 9, "shape": "circle"}, {"type": "text", "text": text}]}
        elif kind == 1:
            label = {"type": "text", "text": text, "wrap": {"max_width": 40, "max_lines": 2}}
        elif kind == 2:
            bw = rng(8.0, 40.0)
            label = {"type": "box", "width": bw, "height": rng(6.0, 20.0)}
        else:
            label = {"type": "text", "text": text}
        item = {"id": f"i{i}", "anchor": {"type": "point", "x": x, "y": y}, "label": label,
                "priority": float(below(4))}
        if below(10) == 0:
            item["required"] = True
        if below(12) == 0:
            item["tier"] = 1
        items.append(item)
    points = []
    for _ in range(below(200)):
        px = rng(0.0, w)
        points.append([px, rng(0.0, h)])
    walls = []
    for _ in range(below(4)):
        wx = rng(0.0, w)
        wy = rng(0.0, h)
        ww = rng(5.0, 60.0)
        walls.append([wx, wy, ww, rng(5.0, 60.0)])
    vector = [{"class": "points", "points": points, "r": 1.5}, {"class": "walls", "rects": walls}]
    if below(3) == 0:
        y0 = rng(0.0, h)
        vector.append({"class": "lines", "polylines": [[[0.0, y0], [w, rng(0.0, h)]]], "width": 1.5})
    models = [["adjacent", "slider"], ["adjacent", "slider", "distant"], ["adjacent", "slider", "boundary"],
              ["adjacent", "slider", "distant", "boundary"]][below(4)]
    style = ["straight", "angles", "orthogonal", "elbow", "curved"][below(5)]
    omission = ["strict", "strict", "prefix", "strict"][below(4)]
    effort = ["low", "medium", "medium"][below(3)]
    stubs = ["off", "auto"][int(below(3) == 0)]
    return {"canvas": {"width": w, "height": h, "padding": 2}, "items": items, "obstacles": {"vector": vector},
            "avoid": {"label": {"walls": "hard", "points": 0.3, "lines": 1.0}},
            "placement": {"models": models, "stubs": stubs}, "leaders": {"style": style},
            "priority": {"omission": omission},
            "solver": {"effort": effort, "time_budget_ms": 0.75}}


# random problem 537 of the property test: an insertion of the local search moved a more
# important label aside and freed the room of an omitted item but for the label it inserted,
# which the priority repair settles (spec §10.3). With the ladder of aggressiveness high then
# (with shrink:0.85), the default under which the property test found it.
INSERT = random_problem(537)
INSERT["degrade"] = ["alternatives", "wrap", "distant", "distant:2", "shrink:0.85", "omit"]
CASES["insert-no-inversion"] = case(
    "an insertion leaves no more important item blocked only by less important labels",
    INSERT, {"placed_min": 20})

# the hub's only position (27.288 × 12.84 px, from x = 63) hides the mark of a minor item (r 2 at
# (86, 50)) entirely: by default the mark blocks it; with lower_items soft the hub is labeled
# and the minor item is not, though its own position, 8 px right of its mark, is free
LOWER = {"canvas": {"width": 200, "height": 80}, "placement": ONE_SLOT, "degrade": ["omit"],
         "items": [pt("hub", 60, 50, "Hub", priority=2.0),
                   pt("minor", 86, 50, "Minor", priority=1.0, placement={"offset": 8})]}
CASES["lower-items-default"] = case(
    "by default a label avoids the marks of less important items",
    LOWER, {"placed": 1, "placed_ids": ["minor"], "unplaced_ids": ["hub"], "reasons": {"hub": "no_feasible_candidate"}})
CASES["lower-items-cover"] = case(
    "with lower_items soft a label hides the mark of a less important item, which stays unlabeled",
    {**LOWER, "avoid": {"label": {"lower_items": 2.0}}},
    {"placed": 1, "placed_ids": ["hub"], "unplaced_ids": ["minor"], "reasons": {"minor": "omitted_by_priority"},
     "own_nearest": True},
    "The minor item's mark lies inside the hub's label box: hidden, it does not compete with "
    "the hub's own mark (spec §4.4), and no label of the minor item may stand (its box would "
    "be 5.7 px from the hub's, clear of it).")

# with leaders, the hub has a place that covers no mark
LEADER = {**LOWER, "degrade": ["distant", "omit"]}
CASES["lower-items-last-resort"] = case(
    "with lower_items soft a label covers the mark of a less important item only where it finds no other place",
    {**LEADER, "avoid": {"label": {"lower_items": 0.01}}},
    {"placed": 2, "model": {"hub": "distant", "minor": "adjacent"}, "has_leader": {"hub": True, "minor": False}},
    "Beside its mark the hub's label would hide the minor item's, and cost less than a leader. "
    "That is its last resort (spec §4.4, §10.1): the ladder finds it a place on a leader.")

def _marked(id_, x, text, priority):
    return {"id": id_, "anchor": {"type": "point", "x": x, "y": 100, "mark": {"shape": "circle", "r": 3}},
            "label": {"type": "text", "text": text}, "priority": priority}


# a corridor between walls: the only place of `second` lies in the best one of `first`
CASES["lower-items-moved-aside"] = case(
    "a label that moved onto a less important mark for another label is wrapped to uncover it",
    {"canvas": {"width": 300, "height": 200}, "placement": {"models": ["adjacent"]}, "degrade": ["wrap", "omit"],
     "avoid": {"label": {"lower_items": 1, "walls": "hard"}},
     "obstacles": {"vector": [{"class": "walls", "rects": [
         [60, 60, 230, 22], [60, 118, 230, 22], [238, 82, 52, 36], [150, 82, 88, 9], [150, 109, 88, 9]]}]},
     "items": [_marked("first", 150, "Alpha Beta", 3), _marked("second", 234, "Gamma", 2), _marked("third", 98, "C", 1)]},
    {"placed": 3, "anchor_side": {"first": "left", "second": "left"}, "text_lines": {"first": ["Alpha", "Beta"]}},
    "On its right, where the greedy pass puts it, the label of `first` takes the only place of "
    "`second`. The search moves it to the left, over the mark of `third`: a last resort, so it "
    "comes to the places of the ladder (spec §10.2), and in two lines it fits beside that mark.")
CASES["lower-items-ignore"] = case(
    "with lower_items ignored a label covers the marks of less important items as if they were not there",
    {**LEADER, "avoid": {"label": {"lower_items": "ignore"}}},
    {"placed": 1, "placed_ids": ["hub"], "anchor_side": {"hub": "right"}, "unplaced_ids": ["minor"],
     "reasons": {"minor": "omitted_by_priority"}},
    "The label beside the mark costs nothing for the mark it hides (spec §4.4) and is taken at "
    "once.")

# the only place of a region's name inside it lies over the middle of a less important line
CASES["lower-items-undrawn-dot"] = case(
    "a name covers the dot of a less important line at its weight: it is not drawn, so it is no last resort",
    {"canvas": {"width": 300, "height": 120}, "degrade": ["distant", "omit"],
     "avoid": {"label": {"lower_items": 10}},
     "items": [{"id": "region", "anchor": {"type": "area", "polygon": [[70, 47], [130, 47], [130, 73], [70, 73]]},
                "label": {"type": "text", "text": "Region"}, "priority": 2},
               {"id": "river", "anchor": {"type": "line", "points": [[100, 10], [100, 110]]},
                "label": {"type": "text", "text": "River"}, "priority": 1}]},
    {"model": {"region": "internal"}, "placed_ids": ["region"]},
    "The area is 60 × 26 px and the name 43 × 15.3 px: every place inside covers the middle of the "
    "line at (100, 60). A mark that is drawn, the point of an item, would send the name out "
    "onto a leader (spec §4.4, §10.1).")

# the same with prefix omission and a third, least important item in free space: the minor
# item, whose mark the hub's label covers, has no candidate but does not end the prefix
# (spec §9.2), so the third item is labeled
CASES["prefix-covered-mark"] = case(
    "prefix omission: an item whose mark a more important label covers does not end the prefix",
    {**LOWER, "avoid": {"label": {"lower_items": 2.0}}, "priority": {"omission": "prefix"},
     "items": LOWER["items"] + [pt("next", 150, 20, "Next", priority=0.5)]},
    {"placed": 2, "placed_ids": ["hub", "next"], "unplaced_ids": ["minor"],
     "reasons": {"minor": "omitted_by_priority"}})

# the most important item is a group member that its group's label names (the first member
# represents the group): it does not end the prefix either
CASES["prefix-grouped"] = case(
    "prefix omission: a member of a group label does not end the prefix",
    {"canvas": {"width": 300, "height": 120}, "priority": {"omission": "prefix"},
     "items": [pt("a", 80, 60, "Pair", group="g", priority=1.0),
               pt("b", 84, 62, "Pair", group="g", priority=3.0),
               pt("c", 220, 60, "Gamma", priority=2.0)]},
    {"prefix": True, "placed": 2, "placed_ids": ["a", "c"], "reasons": {"b": "grouped"}})

CASES["max-labels"] = case(
    "a label budget keeps the highest priorities",
    {"canvas": {"width": 600, "height": 200}, "priority": {"budget": {"max_labels": 2}},
     "items": [pt(f"i{k}", 60 + 110 * k, 100, f"Item {k}", priority=float(k)) for k in range(5)]},
    {"placed": 2, "placed_ids": ["i4", "i3"], "unplaced_ids": ["i0", "i1", "i2"],
     "reasons": {"i0": "omitted_by_priority"}})

CASES["max-labels-make-room"] = case(
    "at the label limit, a more important item takes the share of the least important label",
    {"canvas": {"width": 240, "height": 100}, "preset": "none", "degrade": ["omit"],
     "priority": {"budget": {"max_labels": 2}}, "weights": {"lookahead": 0, "starve": 0},
     "items": [{"id": id_, "anchor": {"type": "point", "x": x, "y": 50}, "priority": priority,
                "label": {"type": "text", "text": id_, "width": w, "height": 10, "padding": 0},
                "placement": {"models": ["adjacent"], "position_order": order}}
               for id_, x, w, priority, order in [("B", 50, 40, 3.0, ["right", "left"]),
                                                  ("H", 100, 30, 2.0, ["top"]),
                                                  ("L", 200, 30, 1.0, ["top"])]]},
    {"placed": 2, "placed_ids": ["B", "H"], "unplaced_ids": ["L"], "anchor_side": {"B": "left", "H": "top"},
     "priority_inversions": 0},
    "B on its right blocks the only place of H, so the greedy pass labels B and L. The local search "
    "moves B to its left and removes L, as only two labels are allowed (spec §10.2).")

CASES["max-labels-group-label"] = case(
    "a group label, as important as its best member, keeps its share of the budget before less important labels",
    {"canvas": {"width": 240, "height": 100}, "preset": "none", "degrade": ["omit"],
     "priority": {"budget": {"max_labels": 2}}, "weights": {"lookahead": 0, "starve": 0},
     "items": [{"id": id_, "anchor": {"type": "point", "x": x, "y": 50}, "priority": priority,
                "label": {"type": "text", "text": id_, "width": w, "height": 10, "padding": 0},
                "placement": {"models": ["adjacent"], "position_order": order}, **group}
               for id_, x, w, priority, order, group in [("H", 100, 30, 1.0, ["top"], {"group": "g"}),
                                                         ("M", 102, 30, 4.0, ["top"], {"group": "g"}),
                                                         ("B", 50, 40, 3.0, ["right", "left"], {}),
                                                         ("L", 200, 30, 2.0, ["top"], {})]]},
    {"placed": 2, "placed_ids": ["B", "H"], "unplaced_ids": ["L"], "reasons": {"M": "grouped"},
     "anchor_side": {"B": "left", "H": "top"}, "priority_inversions": 0},
    "The group label H has the key of its member M, but its turn is the last. B on its right blocks "
    "its only place: B moves to its left, and L gives its share of the budget (spec §9.1, §10.2).")

CASES["required-first"] = case(
    "a required item outranks higher scores",
    {"canvas": {"width": 200, "height": 60}, "placement": ONE_SLOT, "degrade": ["omit"],
     "items": [pt("big", 60, 30, "Big", priority=100.0), pt("must", 60, 30, "Must", priority=0.0, required=True)]},
    {"placed": 1, "placed_ids": ["must"], "unplaced_ids": ["big"]})

CASES["tiers"] = case(
    "tiers outrank scores",
    {"canvas": {"width": 200, "height": 60}, "placement": ONE_SLOT, "degrade": ["omit"],
     "priority": {"tiers": [{"where": "attrs.capital", "tier": 1}]},
     "items": [pt("town", 60, 30, "Town", priority=50.0, attrs={"capital": False}),
               pt("capital", 60, 30, "Capital", priority=1.0, attrs={"capital": True})]},
    {"placed": 1, "placed_ids": ["capital"], "unplaced_ids": ["town"]})

CASES["keep-with-none"] = case(
    "a keep_with set is placed completely or not at all",
    {"canvas": {"width": 300, "height": 120},
     "obstacles": {"vector": [{"class": "wall", "rects": [[0, 0, 60, 120]]}]},
     "avoid": {"label": {"wall": "hard"}}, "placement": {"models": ["adjacent", "slider"]},
     "degrade": ["omit"],
     "items": [pt("a", 200, 60, "Free", keep_with="pair"),
               pt("b", 30, 60, "Walled in", keep_with="pair")]},
    {"placed": 0, "reasons": {"a": "keep_with", "b": "no_feasible_candidate"}})


def keep_with_order(keep_with, m_width=30):
    """B on its right blocks the only places of H and K, so the greedy pass labels B, L and M;
    then B moves to its left for H, and only L is in the way of K."""
    items = [("B", 50, 50, 40, 5.0, ["right", "left"]), ("H", 100, 50, 30, 4.0, ["top"]),
             ("K", 70, 66, 30, 3.0, ["top"]), ("L", 96, 74, 30, 2.0, ["top"]),
             ("M", 170, 50, m_width, 1.0, ["top"])]
    return {"canvas": {"width": 200, "height": 100}, "preset": "none", "degrade": ["omit"],
            "weights": {"lookahead": 0, "starve": 0},
            "items": [{"id": id_, "anchor": {"type": "point", "x": x, "y": y}, "priority": priority,
                       "label": {"type": "text", "text": id_, "width": w, "height": 10, "padding": 0},
                       "placement": {"models": ["adjacent"], "position_order": order},
                       **({"keep_with": keep_with[id_]} if id_ in keep_with else {})}
                      for id_, x, y, w, priority, order in items]}


CASES["keep-with-leaves"] = case(
    "a keep_with set leaves for a more important item as a whole",
    keep_with_order({"L": "set", "M": "set"}),
    {"placed_ids": ["B", "H", "K"], "unplaced_ids": ["L", "M"],
     "reasons": {"L": "omitted_by_priority", "M": "keep_with"}},
    "K takes the place of L (spec §10.3), and M leaves with it.")

CASES["keep-with-leaves-ids"] = case(
    "an item named in the keep_with of another belongs to the set like it",
    keep_with_order({"M": ["L"]}),
    {"placed_ids": ["B", "H", "K"], "unplaced_ids": ["L", "M"],
     "reasons": {"L": "omitted_by_priority", "M": "keep_with"}})

CASES["tier-make-room"] = case(
    "several labels of a lower tier give way to one of a higher tier",
    {"canvas": {"width": 140, "height": 68}, "avoid": {"label": {"lower_items": 1}},
     "placement": {"models": ["adjacent", "slider"]},
     "items": [pt("a", 38, 54, "Dorothea", tier=1), pt("b", 46, 49, "Anna", tier=1),
               pt("c", 45, 15, "Emil", tier=0), pt("d", 69, 51, "Benedikt", tier=0)]},
    {"placed_ids": ["a", "b", "c"], "unplaced_ids": ["d"], "reasons": {"d": "omitted_by_priority"}},
    "b, c and d hold the place of a between them. No label of the same tier may be removed, and "
    "of the ones that may move aside no more than two.")

CASES["keep-with-make-room"] = case(
    "a less important label gives way to a keep_with set that has places for all its members",
    keep_with_order({"K": "set", "M": "set"}),
    {"placed_ids": ["B", "H", "K", "M"], "unplaced_ids": ["L"], "reasons": {"L": "omitted_by_priority"}})

CASES["keep-with-hopeless"] = case(
    "no label gives way to a keep_with set that has a member without a place",
    keep_with_order({"M": ["K"]}, m_width=300),
    {"placed_ids": ["B", "H", "L"], "unplaced_ids": ["K", "M"],
     "reasons": {"K": "omitted_by_priority", "M": "keep_with"}},
    "K alone could take the place of L; with M, which is wider than the canvas, it cannot, and "
    "leaving L is no inversion (spec §9.2).")

CASES["keep-with-group"] = case(
    "an item of a group brings the label of the group into its keep_with set",
    {"canvas": {"width": 300, "height": 200},
     "placement": {"models": ["adjacent", "slider"]}, "degrade": ["omit"],
     "obstacles": {"vector": [{"class": "wall", "rects": [[0, 120, 60, 200]]}]},
     "avoid": {"label": {"wall": "hard"}},
     "items": [pt("a", 60, 50, "Alpha", group="g"), pt("b", 66, 50, "Bravo", group="g", keep_with="s"),
               pt("c", 200, 50, "Charlie", keep_with="s"),
               pt("d", 200, 150, "Delta", group="h"), pt("e", 206, 150, "Echo", group="h", keep_with=["f"]),
               pt("f", 30, 160, "Walled in")]},
    {"placed_ids": ["a", "c"], "unplaced_ids": ["b", "d", "e", "f"],
     "reasons": {"b": "grouped", "d": "keep_with", "e": "grouped", "f": "no_feasible_candidate"}},
    "b and e have no label of their own (spec §9.1).")

CASES["keep-with-ids"] = case(
    "a keep_with set named by ids on one member only: there is room for either label, not for both",
    {"canvas": {"width": 120, "height": 48}, "placement": {"models": ["adjacent"]}, "degrade": ["omit"],
     "items": [pt("a", 40, 36, "Bamberg", keep_with=["b"]), pt("b", 80, 36, "Coburg")]},
    {"placed": 0, "reasons": {"a": "keep_with", "b": "omitted_by_priority"}})

CASES["group-fan"] = case(
    "near-duplicate anchors in a group share one label with fan leaders",
    {"canvas": {"width": 300, "height": 200},
     "items": [pt("g1", 150, 100, "Cluster", group="c"), pt("g2", 153, 101, "Cluster", group="c"),
               pt("g3", 151, 104, "Cluster", group="c")]},
    {"placed_min": 1, "reasons": {"g2": "grouped", "g3": "grouped"}})
CASES["group-ring"] = case(
    "the label of a group reaches the members behind the others, from their own marks",
    {"canvas": {"width": 400, "height": 300}, "placement": {"models": ["distant"]},
     "items": [pt(f"g{i}", 200 + x, 150 + y, "Eight in a ring", group="r")
               for i, (x, y) in enumerate([(22, 0), (16, 16), (0, 22), (-16, 16), (-22, 0), (-16, -16), (0, -22), (16, -16)])]},
    {"placed": 1, "model": {"g0": "distant"}, "reasons": {f"g{i}": "grouped" for i in range(1, 8)}},
    "The leaders of the members on the far side cross the hull of the group, which is the mark of "
    "its label, not theirs (spec §7).")

CASES["blank-label"] = case(
    "an item with a blank label is not labeled; a group takes the text of the members that have one",
    {"canvas": {"width": 300, "height": 200},
     "items": [pt("a", 80, 60, ""), pt("b", 84, 60, "Beta"), pt("c", 200, 60, " \n\u00a0", required=True),
               pt("g1", 150, 150, "", group="g"), pt("g2", 153, 151, "Cluster", group="g"),
               pt("h1", 250, 150, "", group="h"), pt("h2", 253, 151, "", group="h")]},
    {"placed_ids": ["b", "g1"], "text_lines": {"g1": ["Cluster"]}, "omission_order": ["g2"],
     "reasons": {"a": "no_label", "c": "no_label", "g2": "grouped", "h1": "no_label", "h2": "no_label"}})

# --- text layout -----------------------------------------------------------------------
CASES["wrap-class-name"] = case(
    "wrapping at the dots of a qualified name (bundled font, simple shaping)",
    {"canvas": {"width": 400, "height": 200},
     "items": [pt("c", 200, 100, "org.example.package.ClassName",
                  label={"type": "text", "text": "org.example.package.ClassName",
                         "wrap": {"max_width": 90, "max_lines": 3}})]},
    {"placed": 1, "text_lines": {"c": ["org.example.", "package.", "ClassName"]}})

CASES["truncate-middle"] = case(
    "middle truncation keeps both ends of the name",
    {"canvas": {"width": 400, "height": 200},
     "items": [pt("t", 200, 100, "x", label={"type": "text", "text": "org.example.package.ClassName",
                                                "wrap": {"max_width": 90, "max_lines": 1, "truncate": "middle"}})]},
    {"placed": 1})

CASES["wrap-no-stranded-line"] = case(
    "a text that fits on one line is not broken into lines narrower than 1.5 em",
    {"canvas": {"width": 44, "height": 200}, "placement": {"models": ["adjacent"]},
     "items": [pt(i, 22, y, "x", label={"type": "text", "text": text, "wrap": {"max_width": 90, "max_lines": 2}})
               for i, y, text in (("u", 50, "UpSet"), ("n", 150, "NodeTrix"))]},
    {"placed": 1, "text_lines": {"n": ["Node", "Trix"]}, "unplaced_ids": ["u"]},
    "Neither name fits on one line of the narrow canvas. `Node / Trix` does on two; `Up / Set` "
    "would, but strands two letters (spec §5.3).")

CASES["truncate-alternative-first"] = case(
    "an alternative that fits the wrap settings comes before a truncated text",
    {"canvas": {"width": 400, "height": 200}, "degrade": ["omit"],
     "items": [pt("t", 200, 60, "x", label={"type": "text", "text": "org.example.package.ClassName",
                                               "alternatives": ["example.package.ClassName", "ClassName", "CN"],
                                               "wrap": {"max_width": 90, "max_lines": 1, "truncate": "end"}}),
               pt("n", 200, 140, "x", label={"type": "text", "text": "org.example.package.ClassName",
                                                "alternatives": ["example.package.ClassName"],
                                                "wrap": {"max_width": 90, "max_lines": 1, "truncate": "end"}})]},
    {"placed": 2, "text_lines": {"t": ["ClassName"], "n": ["org.example.…"]}},
    "The text and its first alternative are wider than 90 px, the second alternative is not: "
    "its variants are the normal ones, without the ladder. Where every alternative would be "
    "truncated, the text is (spec §5.3).")

CASES["truncate-none-keeps-lines"] = case(
    "without truncation the text keeps max_lines and may exceed max_width",
    {"canvas": {"width": 400, "height": 200},
     "items": [pt("n", 200, 100, "x", label={"type": "text", "text": "aaa bbb ccc ddd",
                                                "wrap": {"max_width": 20, "max_lines": 2, "truncate": "none"}})]},
    {"placed": 1, "text_lines": {"n": ["aaa bbb", "ccc ddd"]}})

LONG_NAME = "Central African Republic in 2015"
CASES["wrap-no-max-lines"] = case(
    "without max_lines a text gets as many lines as max_width needs",
    {"canvas": {"width": 400, "height": 200}, "defaults": {"wrap": {"max_width": "7em"}},
     "items": [pt("long", 100, 100, LONG_NAME), pt("short", 300, 100, "Cuba"),
               pt("cut", 200, 160, "x", label={"type": "text", "text": LONG_NAME, "wrap": {"max_width": "7em", "truncate": "end"}})]},
    {"placed": 3, "text_lines": {"long": ["Central African", "Republic in", "2015"], "short": ["Cuba"],
                                 "cut": ["Central Afric…"]}},
    "A truncated text has one line unless max_lines says otherwise (spec §5.3).")

CASES["wrap-soft-hyphens"] = case(
    "a word breaks at its soft hyphens, and one that is not needed does not show",
    {"canvas": {"width": 400, "height": 200},
     "items": [pt("broken", 80, 100, "x", label={"type": "text", "text": "Donau\u00addampf\u00adschiff\u00adfahrt", "wrap": {"max_width": "7em"}}),
               pt("whole", 200, 100, "Donau\u00addelta"), pt("lines", 320, 100, "Donau\u00adstadt\nWien")]},
    {"placed": 3, "text_lines": {"broken": ["Donaudampf-", "schifffahrt"], "whole": ["Donaudelta"], "lines": ["Donaustadt", "Wien"]}})

CASES["wrap-cjk"] = case(
    "a line of Japanese neither begins with a stop or a long vowel mark nor ends with an opening bracket",
    {"canvas": {"width": 400, "height": 200},
     "items": [pt("a", 100, 100, "x", label={"type": "text", "text": "東京タワー、大展望台（入口）", "wrap": {"max_width": "3em"}}),
               pt("b", 300, 100, "x", label={"type": "text", "text": "대한민국 서울", "wrap": {"max_width": "3em"}})]},
    {"placed": 2, "text_lines": {"a": ["東京タ", "ワー、大", "展望台", "（入口）"], "b": ["대한민국", "서울"]},
     "warnings": [{"pointer": "/items/0/label", "code": "missing_glyphs"}]},
    "The bundled font measures every character with its empty box, so that four fit. The third "
    "line leaves the opening bracket to the next one. Korean breaks at its spaces.")

CASES["wrap-label-replaces"] = case(
    "a label's own wrap settings replace the default ones, truncate included",
    {"canvas": {"width": 400, "height": 200},
     "defaults": {"wrap": {"max_width": "7em", "max_lines": 1, "truncate": "end"}},
     "items": [pt("default", 100, 100, LONG_NAME),
               pt("own", 300, 100, "x", label={"type": "text", "text": LONG_NAME, "wrap": {"max_width": "7em"}})]},
    {"placed": 2, "text_lines": {"default": ["Central Afric…"], "own": ["Central African", "Republic in", "2015"]}})

CASES["truncate-needs-width"] = case(
    "without a max_width, truncate does nothing: the ladder still breaks the text",
    {"canvas": {"width": 130, "height": 200}, "placement": {"models": ["adjacent"]},
     "items": [pt("t", 65, 100, "x", label={"type": "text", "text": LONG_NAME, "wrap": {"truncate": "end"}})]},
    {"placed": 1, "text_lines": {"t": ["Central African", "Republic in 2015"]}},
    "The text in one line is wider than the canvas. There is no width to shorten it to, so it "
    "is not held to one line either (spec §5.3).")

CASES["wrap-extra-lines"] = case(
    "without max_lines the ladder's wrap step adds up to three lines",
    {"canvas": {"width": 60, "height": 120}, "defaults": {"wrap": {"max_width": "12em"}},
     "degrade": ["wrap", "omit"], "placement": {"models": ["adjacent"]},
     "items": [pt("a", 30, 60, "Central African Republic")]},
    {"placed": 1, "text_lines": {"a": ["Central", "African", "Republic"]}},
    "The width needs two lines, which are too wide for the canvas.")

CASES["unknown-font"] = case(
    "a family the engine does not have gives one warning, where the first label takes it from",
    {"canvas": {"width": 400, "height": 200}, "defaults": {"font": {"family": "Segoe UI"}},
     "items": [pt("bundled", 60, 60, "x", label={"type": "text", "text": "Paris", "font": {"family": "NOTO SANS"}}),
               pt("list", 160, 60, "x", label={"type": "text", "text": "Rome", "font": {"family": "'Inter', sans-serif"}}),
               pt("sized", 260, 60, "x", label={"type": "text", "text": "Oslo", "font": {"family": "Lato"},
                                                "width": 24, "height": 14}),
               pt("a", 60, 140, "Bern"), pt("b", 160, 140, "Riga"),
               pt("part", 260, 140, "x", label={"type": "composite", "parts": [
                   {"type": "text", "text": "Baku"},
                   {"type": "text", "text": "2.3M", "font": {"family": "Georgia, serif"}}]})]},
    {"placed": 6, "warnings": [{"pointer": "/defaults/font/family", "code": "unknown_font"},
                               {"pointer": "/items/5/label/parts/1/font/family", "code": "unknown_font"}]})

CASES["missing-glyphs"] = case(
    "characters the font lacks give one warning, unless the host gives the text's size",
    {"canvas": {"width": 400, "height": 200},
     "items": [pt("latin", 60, 60, "A\u200bB\u00ad\u00a0C\ufe0f"),
               pt("sized", 300, 60, "x", label={"type": "text", "text": "\u6771\u4eac", "width": 24, "height": 14}),
               pt("ja", 60, 140, "\u845b\u98fe\u5317\u658e"),
               pt("alt", 300, 140, "x", label={"type": "text", "text": "Tokyo", "alternatives": ["\u6771\u4eac"]})]},
    {"placed": 4, "warnings": [{"pointer": "/items/2/label", "code": "missing_glyphs"}]},
    "The bundled font has Latin, Greek and Cyrillic letters. No one misses the glyph of a "
    "zero-width space, a soft hyphen or a variation selector.")

CASES["hard-line-breaks"] = case(
    "a line feed breaks the line; the given lines are never rewrapped (CRLF too)",
    {"canvas": {"width": 400, "height": 200},
     "items": [pt("p", 100, 100, "Paris\n2.1M"), pt("c", 300, 100, "Line one\r\nLine two")]},
    {"placed": 2, "text_lines": {"p": ["Paris", "2.1M"], "c": ["Line one", "Line two"]}})

CASES["composite-text-parts"] = case(
    "a text part has the size the host gives, or that of the lines between its line feeds",
    {"canvas": {"width": 300, "height": 200}, "defaults": {"font": {"size": 10}, "padding": 0},
     "items": [
         pt("host", 100, 60, "", label={"type": "composite", "gap": 3, "parts": [
             {"type": "icon", "width": 12, "height": 12},
             {"type": "text", "text": "Order Service", "width": 60, "height": 26, "lines": ["Order", "Service"]}]}),
         pt("feed", 100, 150, "", label={"type": "composite", "direction": "column", "parts": [
             {"type": "icon", "width": 60, "height": 10},
             {"type": "text", "text": "Order\nService\nBean", "font": {"line_height": 1.5}, "wrap": {"max_width": 9}}]})]},
    {"placed": 2, "box": {"host": {"x": 62.5, "y": 31, "w": 75, "h": 26}, "feed": {"x": 70, "y": 93.38, "w": 60, "h": 53.62}},
     "warnings": [{"pointer": "/items/1/label/parts/1/wrap", "code": "ignored"}]},
    "The boxes stand 3 px above their points. Three lines of 10 px reach from the ascent (10.69) of the first "
    "to the descent (2.93) of the last at a pitch of 15 px: 43.62 px below the icon. A part is not wrapped.")

# Lines of different widths: centered on each other by default, flush left or right when the
# label or the defaults say so (`text_align` re-checks every line's start against the box)
ALIGNED = {"canvas": {"width": 400, "height": 200},
           "items": [pt("p", 100, 100, "Rome\n2.8 million"), pt("s", 300, 100, "x", label={
               "type": "text", "text": "Saint Vincent and the Grenadines", "align": "start",
               "wrap": {"max_width": "8em", "max_lines": 2}})]}
CASES["text-align"] = case(
    "the lines of a label are centered on each other unless the label says otherwise",
    ALIGNED,
    {"placed": 2, "text_lines": {"s": ["Saint Vincent and", "the Grenadines"]},
     "text_align": {"p": "center", "s": "start"}})
CASES["text-align-defaults"] = case(
    "defaults.align sets the alignment of every label that does not set its own",
    {**ALIGNED, "defaults": {"align": "end"}},
    {"placed": 2, "text_align": {"p": "end", "s": "start"}})

CASES["wrap-no-short-lines"] = case(
    "the wrap step never strands a line narrower than 1.5 em (France / 3)",
    {"canvas": {"width": 50, "height": 200}, "degrade": ["wrap", "omit"],
     "items": [pt("sa", 25, 50, "Saudi Arabia"), pt("fr", 25, 150, "France 3")]},
    {"placed": 1, "text_lines": {"sa": ["Saudi", "Arabia"]}, "reasons": {"fr": "no_feasible_candidate"}})
CASES["wrap-short-first-word"] = case(
    "a short first word may stand on a line of its own (La / Paz), a fragment not (Up / Set)",
    {"canvas": {"width": 34, "height": 200}, "degrade": ["wrap", "omit"],
     "items": [pt("lp", 17, 50, "La Paz"), pt("us", 17, 150, "UpSet")]},
    {"placed": 1, "text_lines": {"lp": ["La", "Paz"]}, "reasons": {"us": "no_feasible_candidate"}})

# --- shapes ------------------------------------------------------------------------------
_RING = [[30, 130], [180, 130], [180, 300], [30, 300]]
_HOLE = [[50, 150], [160, 150], [160, 280], [50, 280]]
CASES["area-hole-either-winding"] = case(
    "a hole wound like its outer ring is still a hole: both areas label the same band",
    {"canvas": {"width": 500, "height": 400},
     "items": [{"id": "same", "anchor": {"type": "area", "polygon": [[x + 300, y] for x, y in _RING],
                                         "holes": [[[x + 300, y] for x, y in _HOLE]]},
                "label": {"type": "text", "text": "Holey"}},
               {"id": "opp", "anchor": {"type": "area", "polygon": _RING, "holes": [_HOLE[::-1]]},
                "label": {"type": "text", "text": "Holey"}}]},
    {"placed": 2, "model": {"same": "adjacent", "opp": "adjacent"},
     "box": {"same": {"x": 330.579, "y": 133.9, "w": 35.496, "h": 15.6, "tol": 0.01},
             "opp": {"x": 30.579, "y": 133.9, "w": 35.496, "h": 15.6, "tol": 0.01}}})

# --- names in bars and circles and on lines (the inner box, spec §6.3) -----------------------
# The bundled font at 12 px: capitals reach C = 8.568 px above the baseline, a `p` D = 2.88 px
# below it, and the padding is 1.8 px. Every name needs C + 2 · (1.8 + D) = 17.93 px, and its
# baseline is C / 2 = 4.284 px below the middle.
INNER_ABOUT = ("Letters decide neither whether a name fits inside nor where its baseline is: Bread has no "
               "descender, Mapping two, École an accent, 1,234 a comma (spec §6.3).")
IN_BARS = ["Bread", "Mapping", "École", "1,234"]


def bars(height):
    return {"canvas": {"width": 560, "height": 100},
            "items": [{"id": t, "anchor": {"type": "point", "x": 75 + 135 * k, "y": 50,
                                           "mark": {"shape": "rect", "w": 120, "h": height}},
                       "label": {"type": "text", "text": t}} for k, t in enumerate(IN_BARS)]}


CASES["names-in-bars"] = case(
    "names in a row of bars stand inside together, on one baseline",
    bars(18),
    {"placed": 4, "model": {t: "internal" for t in IN_BARS}, "baseline": {t: 54.284 for t in IN_BARS}},
    INNER_ABOUT + " Bars 18 px high, where 17.93 px are needed at 12 px type.")

CASES["names-beside-low-bars"] = case(
    "names in a row of bars that are too low stand outside together",
    bars(17.5),
    {"placed": 4, "model": {t: "adjacent" for t in IN_BARS}},
    INNER_ABOUT + " Bars 17.5 px high, where 17.93 px are needed at 12 px type: Bread, whose box is 12.84 px "
    "high, does not stand inside either.")

CASES["names-in-bars-wrapped"] = case(
    "a name of two lines in a bar is centered from its capitals to its last baseline",
    {"canvas": {"width": 300, "height": 100},
     "items": [{"id": t, "anchor": {"type": "point", "x": 75 + 150 * k, "y": 50,
                                    "mark": {"shape": "rect", "w": 120, "h": 60}},
                "label": {"type": "text", "text": t}} for k, t in enumerate(["New\nBread", "Any\nTopping"])]},
    {"placed": 2, "model": {"New\nBread": "internal", "Any\nTopping": "internal"},
     "baseline": {"New\nBread": 47.084, "Any\nTopping": 47.084}},
    INNER_ABOUT + " The lines are 14.4 px apart: the first baseline is 4.284 - 7.2 px below the middle.")

CASES["names-in-circles"] = case(
    "internal auto: the letters of a name do not decide whether a circle is large enough for it",
    {"canvas": {"width": 400, "height": 100},
     "items": [{"id": f"{t}{r}", "anchor": {"type": "point", "x": 50 + 90 * k, "y": 50,
                                            "mark": {"shape": "circle", "r": r}},
                "label": {"type": "text", "text": t}}
               for k, (t, r) in enumerate([("Go", 18.5), ("Up", 18.5), ("Go", 18), ("Up", 18)])]},
    {"placed": 4, "model": {"Go18.5": "internal", "Up18.5": "internal", "Go18": "adjacent", "Up18": "adjacent"},
     "baseline": {"Go18.5": 54.284, "Up18.5": 54.284}},
    INNER_ABOUT + " A circle takes a label by itself from a radius of 1.5 times the height of the capitals with "
    "the padding: 1.5 · 12.168 = 18.25 px.")

CASES["names-on-bars"] = case(
    "names on a row of bars given as lines stand on one baseline, and a pinned one stays",
    {"canvas": {"width": 560, "height": 100},
     "items": [{"id": t, "anchor": {"type": "line", "points": [[15 + 135 * k, 50], [135 + 135 * k, 50]], "width": 18},
                "label": {"type": "text", "text": t}} for k, t in enumerate(IN_BARS)],
     "warm_start": {"pin": True, "placements": [
         {"id": "Mapping", "placed": True, "box": {"x": 183.066, "y": 43.64, "w": 53.868, "h": 15.324}}]}},
    {"placed": 4, "anchor_side": {t: "internal" for t in IN_BARS}, "baseline": {t: 54.284 for t in IN_BARS}},
    INNER_ABOUT)

CASES["name-on-slanted-bar"] = case(
    "a name turned along a wide line is centered on it by its capitals",
    {"canvas": {"width": 300, "height": 200},
     "items": [{"id": t, "anchor": {"type": "line", "points": [[30 + d, 160], [150 + d, 40]], "width": 18},
                "label": {"type": "text", "text": t}} for t, d in (("Bread", 0), ("Mapping", 100))]},
    {"placed": 2, "anchor_side": {"Bread": "internal", "Mapping": "internal"},
     "rotation": {"Bread": -45, "Mapping": -45},
     "box": {"Bread": {"x": 71.349, "y": 93.427, "w": 36.996, "h": 12.84, "tol": 0.01},
             "Mapping": {"x": 163.987, "y": 93.259, "w": 53.868, "h": 15.324, "tol": 0.01}}},
    INNER_ABOUT + " The middles of the lines are (90, 100) and (190, 100). The middle of the capitals lies there; "
    "that of Mapping's box, which reaches down to its p, is 1.3 px below it as the name reads.")

# --- leaders and models ----------------------------------------------------------------
CASES["distant-when-crowded"] = case(
    "a point whose neighbourhood is hard-blocked gets a distant label with a leader",
    {"canvas": {"width": 300, "height": 200}, "placement": {"models": ["adjacent", "slider", "distant"]},
     "obstacles": {"vector": [{"class": "ring", "circles": [[150, 100, 40]]}]},
     "avoid": {"label": {"ring": "hard"}, "leader": {"ring": 0.5}},
     "items": [pt("a", 150, 100, "Alpha", label={"type": "text", "text": "Alpha"})]},
    {"placed": 1, "has_leader": {"a": True}, "model": {"a": "distant"}})

CASES["leader-baseline-port"] = case(
    "baseline port: the leader ends on the box side at an underline below the first line",
    {"canvas": {"width": 300, "height": 200}, "placement": {"models": ["adjacent", "slider", "distant"]},
     "leaders": {"port": "baseline"},
     "obstacles": {"vector": [{"class": "ring", "circles": [[150, 100, 40]]}]},
     "avoid": {"label": {"ring": "hard"}, "leader": {"ring": 0.5}},
     "items": [pt("a", 150, 100, "Alpha"), pt("b", 150, 95, "Beta")]},
    {"placed": 2, "has_leader": {"a": True, "b": True}, "underline": {"a": True, "b": True},
     "model": {"a": "distant", "b": "distant"}})

CASES["leader-baseline-elbow"] = case(
    "elbow leaders into the baseline port: horizontal last run into the underline",
    {"canvas": {"width": 300, "height": 200}, "placement": {"models": ["adjacent", "slider", "distant"]},
     "leaders": {"port": "baseline", "style": "elbow"},
     "obstacles": {"vector": [{"class": "ring", "circles": [[150, 100, 40]]}]},
     "avoid": {"label": {"ring": "hard"}, "leader": {"ring": 0.5}},
     "items": [pt("a", 150, 100, "Alpha"), pt("b", 150, 95, "Beta")]},
    {"placed": 2, "has_leader": {"a": True, "b": True}, "underline": {"a": True, "b": True}})

CASES["leader-past-empty-corner"] = case(
    "a leader may cross the corner of another label's box that its text leaves empty",
    {"canvas": {"width": 260, "height": 160}, "placement": {"position_order": ["right"], "aggressiveness": "high"},
     "items": [pt("b", 60, 60, "Alexandria\nEg", priority=2),
               pt("a", 75, 86, "Zed", priority=1,
                  placement={"models": ["distant"], "position_order": ["top-right"]})]},
    {"placed": 2, "model": {"b": "adjacent", "a": "distant"}, "has_leader": {"a": True}},
    "b's label stands right of its point; its centred second line leaves the box's lower right "
    "corner empty. a's label may only go up and to the right, which takes a leader through b's "
    "box: below the first line and right of the second, outside the outline of the text, so a "
    "is placed (spec §7, text outline).")

CASES["leader-beside-letters"] = case(
    "a leader does not touch the letters of another label",
    {"canvas": {"width": 260, "height": 160}, "placement": {"position_order": ["right"], "aggressiveness": "high"},
     "output": {"include": ["explanations"]},
     "items": [pt("b", 60, 60, "Alexandria\nEg", priority=2),
               pt("a", 75, 85, "Zed", priority=1,
                  placement={"models": ["distant"], "position_order": ["top-right"]})]},
    {"placed_ids": ["b"], "blocking": {"a": ["labels"]}},
    "The labels of `leader-past-empty-corner`, with a's point 1 px higher: its leader would pass "
    "less than 0.05 em from the g.")

CASES["leader-past-the-start-of-another"] = case(
    "a leader does not pass between another leader and its mark",
    {"canvas": {"width": 240, "height": 160}, "degrade": ["omit"],
     "placement": {"models": ["distant"], "min_distance": "2em", "max_distance": "2em"},
     "items": [pt("a", 120, 80, "Alpha", priority=2, placement={"position_order": ["top"]}),
               pt("b", 118, 76, "Beta", placement={"position_order": ["right"]})]},
    {"placed": 2, "model": {"a": "distant", "b": "distant"},
     "box": {"a": {"x": 130.524, "y": 38.993, "w": 35.892, "h": 15.6, "tol": 0.01},
             "b": {"x": 143.407, "y": 86.524, "w": 29.232, "h": 12.288, "tol": 0.01}}},
    "The leader of b 11.25° down would pass through the 1.5 px between the leader of a and its "
    "dot, although it touches neither (spec §7): it goes 22.5° down.")

CASES["leader-to-shapes"] = case(
    "a leader ends on the shape of its label, not on the box around it",
    {"canvas": {"width": 280, "height": 120}, "leaders": {"style": "angles", "angles": [45]},
     "placement": {"models": ["distant"], "min_distance": 20, "max_distance": 20},
     "items": [
         {**pt("circle", 40, 90, ""), "label": {"type": "box", "width": 26, "height": 26, "padding": 0, "shape": "circle"}},
         {**pt("diamond", 120, 90, ""), "label": {"type": "box", "width": 30, "height": 30, "padding": 0, "shape": "polygon",
                                                  "polygon": [[15, 0], [30, 15], [15, 30], [0, 15]]}},
         {**pt("rounded", 200, 90, ""), "label": {"type": "box", "width": 40, "height": 22, "padding": 0, "shape": "rounded:6"}}]},
    {"placed": 3, "max_bends": 0,
     "box": {"circle": {"x": 52.809, "y": 51.191, "w": 26, "h": 26, "tol": 0.001},
             "diamond": {"x": 129.117, "y": 50.883, "w": 30, "h": 30, "tol": 0.001},
             "rounded": {"x": 214.86, "y": 53.14, "w": 40, "h": 22, "tol": 0.001}}},
    "Each leader ends 23.5 px from its point (mark 2, gap 1.5, distance 20): on the line to the "
    "middle of the circle and of the diamond, and squarely on the round corner.")

CASES["boundary-labels"] = case(
    "boundary model: labels in the margins with leaders",
    {"canvas": {"width": 400, "height": 240}, "placement": {"models": ["boundary"],
                                                            "boundary": {"sides": ["left", "right"]}},
     "leaders": {"style": "orthogonal"},
     "items": [pt(f"b{k}", 120 + 40 * k, 60 + 30 * k, f"B{k}") for k in range(4)]},
    {"placed": 4, "model": {"b0": "boundary"}, "has_leader": {"b0": True}, "inside_canvas": True})

CASES["orthogonal-boundary-one-bend"] = case(
    "orthogonal leaders to boundary labels bend once: along the side, then into the label",
    {"canvas": {"width": 400, "height": 240}, "placement": {"models": ["boundary"],
                                                            "boundary": {"sides": ["left", "right"]}},
     "leaders": {"style": "orthogonal"},
     "items": [pt(f"o{k}", 170 + 12 * k, 104 + 6 * k, f"Item {k}") for k in range(6)]},
    {"placed": 6, "model": {f"o{k}": "boundary" for k in range(6)},
     "has_leader": {f"o{k}": True for k in range(6)}, "max_bends": 1, "inside_canvas": True},
    "Six anchors 6 px apart: their labels stack in the margins away from the anchors' heights, so "
    "the leaders bend. An orthogonal leader to a boundary label runs parallel to the side to the "
    "label's height, then straight into the label (po, spec §7).")

CASES["area-internal"] = case(
    "an area anchor gets its label inside the polygon",
    {"canvas": {"width": 300, "height": 200},
     "items": [{"id": "lake", "anchor": {"type": "area", "polygon": [[60, 40], [240, 50], [250, 160], [50, 150]]},
                "label": {"type": "text", "text": "Lake"}}]},
    {"placed": 1, "model": {"lake": "internal"}})

# Alpha's label goes on a leader, 72 px long: with min_distance = max_distance the four rings
# lie at the same distance. A dot of a hard obstacle stands 3 px beyond the end of the leader
# in each of the directions `k · 22.5° + turn`, inside the label's box there and clear of the
# boxes in the directions between them.
RING = 72 + 2 + 1.5  # max_distance, the mark's radius, leaders.anchor_gap


def dots(turn=0.0, ring=RING):
    out = []
    for k in range(16):
        t = math.radians(22.5 * k + turn)
        out.append([round(200 + (ring + 3) * math.cos(t) - 0.5, 3), round(200 - (ring + 3) * math.sin(t) - 0.5, 3), 1, 1])
    return out


def ringed(walls, aggressiveness="medium", **extra):
    return {"canvas": {"width": 400, "height": 400}, "degrade": ["distant", "omit"],
            "placement": {"models": ["distant"], "min_distance": "6em", "max_distance": "6em",
                          "aggressiveness": aggressiveness},
            "obstacles": {"vector": [{"class": "wall", "rects": walls}]},
            "avoid": {"label": {"wall": "hard"}},
            "items": [pt("a", 200, 200, "Alpha")], **extra}


CASES["distant-refine-off"] = case(
    "without the refined search, an item whose leader directions are all blocked gets no label",
    ringed(dots()),
    {"placed": 0, "unplaced_ids": ["a"], "reasons": {"a": "no_feasible_candidate"}},
    "The 16 directions of a straight leader (spec §6.4), a dot in each label's box.")
CASES["distant-refine"] = case(
    "the refined search tries the directions between those of the distant step",
    ringed(dots(), "high"),
    {"placed_ids": ["a"], "model": {"a": "distant"}, "has_leader": {"a": True},
     "box": {"a": {"x": 262.776, "y": 142.454, "w": 35.892, "h": 15.6, "tol": 0.01}}},
    "At aggressiveness high, an item without a place gets the directions halfway between the "
    "16 (11.25°, 33.75°, …; spec §6.4).")
CASES["distant-refine-once"] = case(
    "the refined search runs once",
    ringed(dots() + dots(11.25), "high"),
    {"placed": 0, "unplaced_ids": ["a"], "reasons": {"a": "no_feasible_candidate"}},
    "The 16 directions and those halfway between them are blocked.")
CASES["effort-high"] = case(
    "the effort high tries twice as many leader directions",
    ringed(dots(), solver={"effort": "high"}),
    {"placed_ids": ["a"], "model": {"a": "distant"}, "has_leader": {"a": True},
     "box": {"a": {"x": 262.776, "y": 142.454, "w": 35.892, "h": 15.6, "tol": 0.01}}},
    "With 32 directions (spec §6.4) the label stands in one between the 16 of the effort medium.")

CASES["distant-max-below-min"] = case(
    "a max_distance below the default min_distance holds for distant labels",
    {"canvas": {"width": 300, "height": 200}, "degrade": ["distant", "omit"],
     "placement": {"models": ["distant"], "max_distance": "0.75em"},
     "items": [pt("a", 150, 100, "Alpha")]},
    {"placed": 1, "model": {"a": "distant"}, "has_leader": {"a": True},
     "box": {"a": {"x": 161.548, "y": 79.616, "w": 35.892, "h": 15.6, "tol": 0.01}}},
    "Every ring lies at 9 px, 1.5 px (leaders.anchor_gap) outside the mark of radius 2: the "
    "default min_distance, 18 px, counts as max_distance (spec §6.4).")

# A leader from the centre of a mark (spec §7): its first segment crosses its own mark, and
# the rings lie outside the mark all the same.
# A disc of a soft class covers the boxes of the nearer rings; the label on the outer ring
# leaves it at the price of 30 px more leader.
def disc(**extra):
    return {"canvas": {"width": 300, "height": 200}, "degrade": ["omit"],
            "placement": {"models": ["distant"], "position_order": ["right"]},
            "obstacles": {"vector": [{"class": "disc", "circles": [[150, 100, 46]]}]},
            "avoid": {"label": {"disc": 0.15}, "leader": {"disc": 0}},
            "items": [pt("a", 150, 100, "Alpha")], **extra}


CASES["leader-weight"] = case(
    "a leader costs a quarter of its weight per em of length",
    disc(),
    {"placed": 1, "has_leader": {"a": True}, "box": {"a": {"x": 169.863, "y": 108.228, "w": 35.892, "h": 15.6, "tol": 0.01}}},
    "2.5 em more leader cost 0.63 (weights.leader 1, spec §8), more than the disc under the label.")
CASES["leader-weight-low"] = case(
    "with a lower leader weight a label takes a longer leader to a better place",
    disc(weights={"leader": 0.2}),
    {"placed": 1, "has_leader": {"a": True}, "box": {"a": {"x": 188.341, "y": 115.881, "w": 35.892, "h": 15.6, "tol": 0.01}}},
    "2.5 em more leader cost 0.13 (spec §8), less than the disc under the label.")

CASES["leader-attach-center"] = case(
    "a leader attached to the center of a large mark leaves the mark",
    {"canvas": {"width": 300, "height": 200}, "degrade": ["distant", "omit"],
     "placement": {"models": ["distant"], "internal": "never"},
     "leaders": {"attach": "center"},
     "items": [{**pt("a", 150, 100, "Alpha"),
                "anchor": {"type": "point", "x": 150, "y": 100, "mark": {"shape": "circle", "r": 30}}}]},
    {"placed": 1, "model": {"a": "distant"}, "has_leader": {"a": True},
     "box": {"a": {"x": 199.5, "y": 92.2, "w": 35.892, "h": 15.6, "tol": 0.01}}},
    "The label stands 18 px (min_distance) and 1.5 px (leaders.anchor_gap) from the mark, as "
    "with a leader from the boundary.")

CASES["path-under-transform"] = case(
    "a path in the units of the data is as round as one in px",
    {"canvas": {"width": 400, "height": 200}, "transform": [100, 0, 0, 100, 0, 0],
     "avoid": {"label": {"lake": "hard"}}, "degrade": ["omit"], "output": {"include": ["explanations"]},
     "placement": {"models": ["adjacent"], "position_order": ["top-right"], "internal": "never"},
     "items": [{"id": "round", "anchor": {"type": "point", "x": 1, "y": 1, "mark": {
                    "shape": "path", "d": "M0.6 1a0.4 0.4 0 1 1 0.8 0a0.4 0.4 0 1 1 -0.8 0Z"}},
                "label": {"type": "text", "text": "Lake"}},
               pt("pier", 2.8, 0.8, "Pier", placement={"position_order": ["top-left"]})],
     "obstacles": {"vector": [{"class": "lake", "shapes": [
         {"shape": "path", "x": 0, "y": 0, "d": "M2.6 1a0.4 0.4 0 1 1 0.8 0a0.4 0.4 0 1 1 -0.8 0Z"}]}]}},
    {"placed_ids": ["round"], "unplaced_ids": ["pier"], "blocking": {"pier": ["lake"]},
     "box": {"round": {"x": 127.47, "y": 56.73, "w": 29.8, "h": 12.84, "tol": 0.2}}},
    "Both lakes have a radius of 40 px (spec §3.2). Flattened with a tolerance of 0.25 of their own units they "
    "would be diamonds, with one label on its mark and the other in the obstacle.")

CASES["mark-off-anchor"] = case(
    "a mark around the origin instead of its anchor is told, one around its anchor or beside it is not",
    {"canvas": {"width": 300, "height": 120},
     "items": [
         {"id": k, "anchor": {"type": "point", "x": x, "y": 60, "mark": mark},
          "label": {"type": "text", "text": k.title()}}
         for k, x, mark in [
             ("offsets", 60, {"shape": "polygon", "points": [[-5, -5], [5, -5], [0, 5]]}),
             ("path", 120, {"shape": "path", "d": "M-5 -5 L5 -5 L0 5 Z"}),
             ("relative", 180, {"shape": "polygon", "relative": True, "points": [[-5, -5], [5, -5], [0, 5]]}),
             ("beside", 240, {"shape": "polygon", "points": [[250, 55], [260, 55], [255, 65]]})]]},
    {"warnings": [{"pointer": f"/items/{i}/anchor/mark", "code": "mark_off_anchor"} for i in (0, 1)]})

CASES["leader-from-the-middle-of-a-ring"] = case(
    "the leader of an anchor inside a ring starts on the ring's outside",
    {"canvas": {"width": 300, "height": 200}, "degrade": ["omit"],
     "placement": {"models": ["distant"], "position_order": ["right"]},
     "leaders": {"angles": [0], "style": "angles"},
     "items": [{**pt("a", 100, 100, "Alpha"),
                "anchor": {"type": "point", "x": 100, "y": 100, "mark": {
                    "shape": "polygon", "relative": True,
                    "points": [[-40, -40], [40, -40], [40, 40], [-40, 40]],
                    "holes": [[[-30, -30], [30, -30], [30, 30], [-30, 30]]]}}}]},
    {"placed": 1, "model": {"a": "distant"}, "has_leader": {"a": True},
     "box": {"a": {"x": 159.5, "y": 92.2, "w": 35.892, "h": 15.6, "tol": 0.01}}},
    "From the ring's right side (x = 140) the label stands 18 px (min_distance) and 1.5 px "
    "(leaders.anchor_gap) away; a leader from the reference point would cross the ring.")

CASES["whole-floats"] = case(
    "whole numbers written as floats count as the integers they are",
    {"canvas": {"width": 300, "height": 200},
     "priority": {"budget": {"max_labels": 2.0}, "tiers": [{"where": "attrs.key == true", "tier": 2.0}]},
     "items": [pt("plain", 60, 50, "Plain"), pt("tier", 240, 50, "Tier", tier=1.0),
               pt("rule", 60, 150, "Two short lines", attrs={"key": True},
                  label={"type": "text", "text": "Two short lines", "wrap": {"max_width": "3em", "max_lines": 1.0}})]},
    {"placed": 2, "placed_ids": ["rule", "tier"], "unplaced_ids": ["plain"]},
    "Python hosts write 2.0 where a number was computed; the schema's integer includes it.")

# The ladder's `distant:2` step (spec §6.4): two rings beyond max_distance (72 px), at 108 and
# 144 px.
def far(walls, aggressiveness="medium"):
    p = ringed(walls, aggressiveness)
    p["degrade"] = ["distant", "distant:2", "omit"]
    return p


CASES["distant-far"] = case(
    "the distant:f step tries the rings beyond max_distance for an item without a place nearer",
    far(dots()),
    {"placed_ids": ["a"], "model": {"a": "distant"}, "has_leader": {"a": True},
     "box": {"a": {"x": 278.842, "y": 105.558, "w": 35.892, "h": 15.6, "tol": 0.01}}},
    "The first of the two rings lies at 1.5 × max_distance (spec §6.4).")
FAR_DOTS = dots(ring=RING + 36) + dots(ring=RING + 72)
CASES["distant-far-blocked"] = case(
    "an item whose places on the outer rings are all blocked gets no label",
    far(dots() + FAR_DOTS),
    {"placed": 0, "unplaced_ids": ["a"], "reasons": {"a": "no_feasible_candidate"}})
CASES["distant-far-refined"] = case(
    "the distant:f step takes the directions of the refined search as well",
    far(dots() + dots(11.25) + FAR_DOTS, "high"),
    {"placed_ids": ["a"], "model": {"a": "distant"}, "has_leader": {"a": True},
     "box": {"a": {"x": 102.162, "y": 91.691, "w": 35.892, "h": 15.6, "tol": 0.01}}},
    "At aggressiveness high the outer rings take the directions of the first search and the "
    "refined ones (spec §6.4).")

# --- area labels (spec §6.5) --------------------------------------------------------------
def _slab(cx, cy, w, h, deg):
    """A w × h rectangle around (cx, cy), turned by deg (clockwise on screen)."""
    a = math.radians(deg)
    c, s = math.cos(a), math.sin(a)
    return [[round(cx + x * c - y * s, 3), round(cy + x * s + y * c, 3)]
            for x, y in ((-w / 2, -h / 2), (w / 2, -h / 2), (w / 2, h / 2), (-w / 2, h / 2))]


def _area(id_, polygon, text):
    return {"id": id_, "anchor": {"type": "area", "polygon": polygon}, "label": {"type": "text", "text": text}}


CASES["area-turned"] = case(
    "a label that fits its slanted area only along the area's main axis is turned along it",
    {"canvas": {"width": 300, "height": 200},
     "items": [_area("fjord", _slab(150, 100, 220, 26, 30), "Long Fjord")]},
    {"placed": 1, "model": {"fjord": "internal"}, "rotation": {"fjord": 30}, "inside_canvas": True},
    "A 220 × 26 px strip at 30°: an upright label of 15.6 px height with its inner padding "
    "fits nowhere, a label along the strip does (spec §6.5). The reported box is the label "
    "before it is turned about its center.")

CASES["area-rotation-off"] = case(
    "without rotation, the label of an area it does not fit in goes over the area's edge",
    {"canvas": {"width": 300, "height": 200}, "placement": {"rotation": 0},
     "items": [_area("fjord", _slab(150, 100, 220, 26, 30), "Long Fjord")]},
    {"placed": 1, "model": {"fjord": "adjacent"}, "rotation": {"fjord": 0}, "dot": {"fjord": False}})

CASES["area-rotation-limit"] = case(
    "a label is turned by placement.rotation at most",
    {"canvas": {"width": 300, "height": 300},
     "items": [_area("sound", _slab(150, 150, 240, 44, 65), "Sound")]},
    {"placed": 1, "model": {"sound": "internal"}, "rotation": {"sound": 45}},
    "The strip's main axis is at 65°, more than the 45° a label may be turned by default: "
    "the label takes 45°, where it still fits the 44 px wide strip.")

CASES["area-fallback-none"] = case(
    "with fallback none, an area without room for its label gets none",
    {"canvas": {"width": 400, "height": 300}, "placement": {"fallback": "none", "models": ["adjacent", "slider", "distant"]},
     "items": [_area("tiny", _slab(70, 65, 20, 10, 0), "Liechtenstein"),
               {**_area("point", _slab(210, 65, 20, 10, 0), "Luxembourg"), "placement": {"fallback": "point"}},
               _area("wide", _slab(200, 190, 200, 80, 0), "Austria")],
     "warm_start": {"placements": [{"id": "tiny", "placed": True, "box": {"x": 73, "y": 58, "w": 70, "h": 14}}]}},
    {"placed": 2, "placed_ids": ["point", "wide"], "unplaced_ids": ["tiny"],
     "reasons": {"tiny": "no_feasible_candidate"}, "model": {"wide": "internal"}},
    "The first area is smaller than its label. With fallback none the name goes neither "
    "over its edge, where the warm start has it, nor on a leader (the distant model); "
    "the item that sets fallback point for itself is labeled beside its area.")

CASES["area-narrow-place"] = case(
    "a label that fits its area only just is found between the points of the sampling grid",
    {"canvas": {"width": 400, "height": 300}, "placement": {"fallback": "none"},
     "items": [{**_area("boot", [[100, 40], [130, 40], [130, 150], [230, 150], [230, 170], [100, 170]], "Boot"),
                "label": {"type": "text", "text": "Boot", "width": 70, "height": 14, "padding": 0}}]},
    {"placed": 1, "model": {"boot": "internal"}, "rotation": {"boot": 0},
     "box": {"boot": {"x": 103.5, "y": 153, "w": 70, "h": 14, "tol": 0.7}}},
    "The label and the inner padding of 2.4 px around it fit into the lower part, 20 px high, with "
    "1.2 px to spare: the rows of the sampling grid, 14 px apart, miss it (spec §6.5, narrow places).")

CASES["area-upright-preferred"] = case(
    "a label with room inside its slanted area stays upright",
    {"canvas": {"width": 400, "height": 300},
     "items": [_area("bay", _slab(200, 150, 260, 120, 30), "Bay")]},
    {"placed": 1, "model": {"bay": "internal"}, "rotation": {"bay": 0}},
    "Turning costs a quarter of weights.shape per 45°: a label that has 1 em of room around "
    "it upright gains nothing from it.")

# A land and a province that covers it but for a square notch of `side` px in the middle of
# its upper edge. The land's pole, (200, 150), lies in the province; the notch is the land's
# own part, and its middle, (200, 40 + side / 2), is side / 2 from its sides (spec §6.5).
# All of it lies `up` px higher.
def _notched(side, up=0, **problem):
    a, b = 200 - side / 2, 200 + side / 2
    province = [[40, 40], [a, 40], [a, 40 + side], [b, 40 + side], [b, 40], [360, 40], [360, 260], [40, 260]]
    land, province = ([[x, y - up] for x, y in ring] for ring in (_slab(200, 150, 320, 220, 0), province))
    return {"canvas": {"width": 400, "height": 300}, **problem,
            "items": [_area("land", land, "Land"), _area("south", province, "South")]}


CASES["area-own-part"] = case(
    "the label of an area around a smaller one stands in its own part",
    _notched(40),
    {"placed": 2, "model": {"land": "internal", "south": "internal"},
     "box": {"land": {"x": 184.292, "y": 53.58, "w": 31.416, "h": 12.84, "tol": 0.5}}},
    "The middle of the notch, (200, 60), is 20 px from its sides: room for half the label's "
    "height (6.42 px) with the inner padding. The label is centered there, as exactly as "
    "the pole is found.")

CASES["area-own-part-low"] = case(
    "a label too high for the own part keeps to the middle of its area",
    _notched(10),
    {"placed": 2, "model": {"land": "internal", "south": "internal"},
     "box": {"land": {"x": 184.292, "y": 143.58, "w": 31.416, "h": 12.84, "tol": 0.01}}},
    "The middle of the notch is 5 px from its sides: room for a dot, not for half the "
    "label's height. The label is centered on the land's pole, (200, 150), as the name of "
    "a land is that its provinces cover but for a strip.")

CASES["area-own-part-leader"] = case(
    "the leader of an area around a smaller one leads to its own part",
    _notched(10, placement={"models": ["distant"]}),
    {"placed": 2, "has_leader": {"land": True, "south": True},
     "box": {"land": {"x": 221.344, "y": 38.736, "w": 31.416, "h": 12.84, "tol": 0.5}}},
    "The land's leader starts at the middle of the notch, (200, 45), not in the province: "
    "its label stands 105 px above the place it has in the next case, as exactly as the "
    "pole is found.")

CASES["area-own-part-small"] = case(
    "an own part without room for a dot is none",
    _notched(3, placement={"models": ["distant"]}),
    {"placed": 2, "has_leader": {"land": True, "south": True},
     "box": {"land": {"x": 221.5, "y": 143.58, "w": 31.416, "h": 12.84, "tol": 0.01}}},
    "The middle of the notch is 1.5 px from its sides, less than the 2 px of a dot: the "
    "land's leader starts at its pole, (200, 150).")

CASES["area-own-part-out-of-view"] = case(
    "an own part beyond the canvas edge is none",
    _notched(40, up=90, placement={"models": ["distant"]}),
    {"placed": 2, "has_leader": {"land": True, "south": True},
     "box": {"land": {"x": 221.5, "y": 53.58, "w": 31.416, "h": 12.84, "tol": 0.01}}},
    "The picture ends 90 px lower than in the cases before: the notch, 40 px wide, lies above "
    "the canvas, where no leader may go. The land's leader starts at its pole, (200, 60).")

CASES["area-own-part-off-canvas"] = case(
    "an own part beyond a soft canvas edge is none either",
    _notched(40, up=90, placement={"models": ["distant"]}, avoid={"label": {"canvas_edge": 1}}),
    {"placed": 2, "has_leader": {"land": True, "south": True},
     "box": {"land": {"x": 221.5, "y": 53.58, "w": 31.416, "h": 12.84, "tol": 0.01}}},
    "The case before with a canvas edge that costs and does not forbid: the land has no view "
    "(spec §2.3), and its leader would start in the notch, 30 px above the canvas, where no "
    "leader may go: no label. The canvas bounds the own part's pole as a view does, and the "
    "leader starts at the land's pole, (200, 60).")

CASES["area-own-part-budget"] = case(
    "areas in one another by the dozen use up the budget of the own parts",
    {**_notched(40), "items": _notched(40)["items"]
     + [_area(f"s{k}", _slab(90, 220, 2 + 0.5 * k, 2 + 0.5 * k, 0), "") for k in range(65)]},
    {"placed": 2, "model": {"land": "internal", "south": "internal"},
     "box": {"land": {"x": 184.292, "y": 143.58, "w": 31.416, "h": 12.84, "tol": 0.01}}},
    "The land and the province of `area-own-part`, and 65 squares without labels, each around "
    "the smaller ones. Of the budget of 32 × 67 = 2144 the squares take 1 + 2 + … + 64 = 2080; "
    "the land's search would cut out 66 polygons, more than the 64 left. The land has no own "
    "part: its label is centered on its pole, (200, 150), not in the notch.")

CASES["area-own-part-warm"] = case(
    "on a warm start the label in an area goes with the polygon, not with the own part",
    {"canvas": {"width": 400, "height": 300},
     "items": [_area("land", _slab(200, 150, 320, 220, 0), "Land"),
               _area("south", [[110, 52], [348, 52], [348, 248], [110, 248]], "South")],
     "warm_start": {"placements": [
         {"id": "land", "placed": True, "model": "internal", "anchor": [200, 150],
          "box": {"x": 64.683, "y": 73.971, "w": 31.416, "h": 12.84}},
         {"id": "south", "placed": True, "model": "internal", "anchor": [234, 150],
          "box": {"x": 215.694, "y": 143.58, "w": 36.612, "h": 12.84}}]}},
    {"placed": 2, "model": {"land": "internal", "south": "internal"},
     "box": {"land": {"x": 64.683, "y": 73.971, "w": 31.416, "h": 12.84, "tol": 0.01},
             "south": {"x": 210.694, "y": 143.58, "w": 36.612, "h": 12.84, "tol": 0.01}}},
    "The warm start is the result of this problem with the province 10 px narrower, from "
    "x = 120: the land's label stood in the land's own part, the strip on the left, around "
    "its pole, (80.4, 80.4). The strip is now 70 px wide and its pole lies at (75.2, 75.2). "
    "The land has not moved: its label in the area was reported with the polygon's pole, "
    "(200, 150), and keeps its place; with the own part's pole it would move 5.2 px up and "
    "to the left. The province's pole has moved from x = 234 to 229, and its label with it "
    "(spec §6.7, §11).")

# --- outside the area (spec §6.5) ---------------------------------------------------------
def _rect(x, y, w, h):
    return [[x, y], [x + w, y], [x + w, y + h], [x, y + h]]


def _named(id_, polygon, w=60, h=14, dot=None, **extra):
    """An area with a label of 60 × 14 px."""
    anchor = {"type": "area", "polygon": polygon}
    if dot:
        anchor["dot"] = dot
    return {"id": id_, "anchor": anchor,
            "label": {"type": "text", "text": id_, "width": w, "height": h, "padding": 0}, **extra}


OUTSIDE = "The label of 60 × 14 px does not fit inside the area (spec §6.5)."

CASES["area-over-edge"] = case(
    "the name of an area a little too small for it goes over the area's edge, without a dot",
    {"canvas": {"width": 300, "height": 200}, "items": [_named("isle", _rect(125, 80, 50, 40))]},
    {"placed": 1, "model": {"isle": "adjacent"}, "has_leader": {"isle": False}, "dot": {"isle": False},
     "box": {"isle": {"x": 120, "y": 93, "w": 60, "h": 14, "tol": 0.5}}},
    OUTSIDE + " Centred, it hides less than half of the area.")

CASES["area-beside-outline"] = case(
    "a name that would hide its area goes beside the area's outline, not beside a dot",
    {"canvas": {"width": 300, "height": 200}, "placement": {"offset": 3}, "items": [_named("isle", _rect(140, 90, 20, 12))]},
    {"placed": 1, "model": {"isle": "adjacent"}, "has_leader": {"isle": False}, "dot": {"isle": False},
     "anchor_side": {"isle": "top"}, "box": {"isle": {"x": 120, "y": 73, "w": 60, "h": 14, "tol": 0.01}}},
    OUTSIDE + " Over the edge it would hide more than half of the area, so it stands 3 px above it.")

CASES["area-internal-never"] = case(
    "with internal never, an area's name is not over its edge either",
    {"canvas": {"width": 300, "height": 200}, "placement": {"internal": "never", "offset": 3},
     "items": [_named("isle", _rect(125, 80, 50, 40))]},
    {"placed": 1, "model": {"isle": "adjacent"}, "dot": {"isle": False},
     "box": {"isle": {"x": 120, "y": 63, "w": 60, "h": 14, "tol": 0.01}}},
    "The area of case area-over-edge: the name stands 3 px above it.")

CASES["area-beside-position-order"] = case(
    "beside an area's outline, the name keeps to an explicit position order",
    {"canvas": {"width": 300, "height": 200}, "placement": {"position_order": ["right"], "offset": 3},
     "items": [_named("isle", _rect(100, 90, 20, 12))]},
    {"placed": 1, "anchor_side": {"isle": "right"}, "dot": {"isle": False},
     "box": {"isle": {"x": 123, "y": 89, "w": 60, "h": 14, "tol": 0.5}}},
    OUTSIDE)

CASES["area-tiny-dot"] = case(
    "an area that a dot would cover has one, and its name goes beside that",
    {"canvas": {"width": 300, "height": 200}, "items": [_named("reef", _rect(149, 99, 3.9, 3.9)),
                                                         _named("atoll", _rect(149, 159, 4.1, 4.1))]},
    {"placed": 2, "model": {"reef": "adjacent", "atoll": "adjacent"}, "dot": {"reef": True, "atoll": False},
     "has_leader": {"reef": False, "atoll": False}},
    "The pole of a square of 3.9 px is less than 2 px from its boundary; that of one of 4.1 px is not.")

CASES["area-explicit-dot"] = case(
    "an area with an anchor.dot is point-like: its name goes beside the dot, whatever the area's size",
    {"canvas": {"width": 300, "height": 200}, "placement": {"offset": 3},
     "items": [_named("isle", _rect(125, 80, 50, 40), dot={"shape": "circle", "r": 4}),
               _named("land", _rect(20, 140, 260, 50), dot={"shape": "circle", "r": 4})]},
    {"placed": 2, "model": {"isle": "adjacent", "land": "internal"}, "dot": {"isle": True, "land": False},
     "anchor_side": {"isle": "top"}, "box": {"isle": {"x": 120, "y": 79, "w": 60, "h": 14, "tol": 0.01}}},
    "The area of case area-over-edge, with a dot of radius 4 px at its pole (150, 100). A name inside "
    "its area needs none.")

CASES["area-no-dot-no-mark"] = case(
    "an area without a dot has no mark: another label may lie over its pole",
    {"canvas": {"width": 300, "height": 200},
     "items": [pt("a", 60, 100, "Port", label={"type": "text", "text": "Port", "width": 60, "height": 14, "padding": 0},
                  placement={"position_order": ["right"], "models": ["adjacent"]}, priority=2),
               _named("bay", _rect(80, 80, 40, 40))]},
    {"placed": 2, "anchor_side": {"a": "right"}, "has_leader": {"a": False, "bay": False}, "dot": {"bay": False}},
    "The label of the point covers the pole of the area, (100, 100). A dot there, which nothing would "
    "show, kept it away.")

CASES["area-no-dot-lower-items"] = case(
    "a label over the pole of a less important area without a dot does not leave that area out",
    {"canvas": {"width": 300, "height": 200}, "avoid": {"label": {"lower_items": 0.1}},
     "items": [pt("a", 60, 100, "Port", label={"type": "text", "text": "Port", "width": 60, "height": 14, "padding": 0},
                  placement={"position_order": ["right"], "models": ["adjacent"]}, priority=2),
               _named("bay", _rect(80, 80, 40, 40), priority=1)]},
    {"placed": 2, "anchor_side": {"a": "right"}, "dot": {"bay": False}},
    "The problem of case area-no-dot-no-mark with a soft lower_items: a label that covers the mark of a "
    "less important item excludes that item's label (spec §4.4), but the area has no mark.")

CASES["area-beside-neighbour"] = case(
    "outside its area, a name does not read as that of another area item",
    {"canvas": {"width": 300, "height": 200}, "placement": {"offset": 3},
     "items": [_named("west", _rect(130, 60, 20, 80)),
               {**_named("east", _rect(150, 60, 100, 80)), "placement": {"models": ["internal"]}}]},
    {"placed": 2, "model": {"west": "adjacent", "east": "internal"}, "dot": {"west": False},
     "box": {"west": {"x": 90, "y": 93, "w": 60, "h": 14, "tol": 1}}},
    OUTSIDE + " There is no region map: the polygons of the area items stand for one (spec §4.8). The "
    "name of the west lies over its open side, and no more than a quarter in the east.")

CASES["area-own-part-outside-warm"] = case(
    "on a warm start the label over an area's edge goes with the polygon, not with the own part",
    {"canvas": {"width": 300, "height": 200},
     "items": [_named("land", _rect(120, 90, 40, 24)), _area("south", _rect(132, 90, 28, 24), "")],
     "warm_start": {"placements": [
         {"id": "land", "placed": True, "model": "adjacent", "anchor": [140, 102],
          "box": {"x": 109.875, "y": 102.25, "w": 60, "h": 14}}]}},
    {"placed": 1, "model": {"land": "adjacent"}, "has_leader": {"land": False}, "dot": {"land": False},
     "box": {"land": {"x": 109.875, "y": 102.25, "w": 60, "h": 14, "tol": 0.01}}},
    OUTSIDE + " The land's pole, (140, 102), lies in the province, which has no label, and the "
    "strip on the left is the land's own part. The warm start is the result of this problem with "
    "the province 4 px narrower, from x = 136: the own part's pole has moved from (128.1, 98.1) "
    "to (126, 96). The land has not moved: its label over its edge has neither a leader nor a "
    "dot, was reported with the polygon's pole and keeps its place; with the own part's pole it "
    "would move 2.1 px up and to the left (spec §6.7, §11).")

# --- line labels (spec §6.5a) -------------------------------------------------------------
def _sized(id_, points, text="Line", **anchor):
    """A line with a label of 60 × 14 px."""
    return {"id": id_, "anchor": {"type": "line", "points": points, **anchor},
            "label": {"type": "text", "text": text, "width": 60, "height": 14, "padding": 0}}


CASES["line-above"] = case(
    "the label of a line stands above its middle",
    {"canvas": {"width": 400, "height": 300}, "items": [_sized("edge", [[50, 150], [350, 150]])]},
    {"placed": 1, "model": {"edge": "internal"}, "anchor_side": {"edge": "top"}, "rotation": {"edge": 0},
     "has_leader": {"edge": False}, "box": {"edge": {"x": 170, "y": 134.5, "w": 60, "h": 14, "tol": 0.01}}},
    "The label is centered on the point halfway along the line, its lower edge "
    "placement.offset (1 px) above the stroke (1 px wide): y = 150 - 0.5 - 1 - 14 (spec §6.5a).")

CASES["line-turned"] = case(
    "the label of a slanted line is turned along it and reads from the left",
    {"canvas": {"width": 400, "height": 300},
     "items": [_sized("down", [[100, 60], [300, 160]]), _sized("back", [[300, 240], [100, 140]])]},
    {"placed": 2, "model": {"down": "internal", "back": "internal"},
     "rotation": {"down": 26.56505117707799, "back": 26.56505117707799},
     "anchor_side": {"down": "top", "back": "top"}},
    "Both lines fall by 1 in 2 to the right (atan(1/2) = 26.565°), one given from its right "
    "end: the labels have the same rotation, and above is the same side.")

CASES["line-vertical"] = case(
    "the label of a vertical line reads upwards",
    {"canvas": {"width": 400, "height": 300}, "items": [_sized("pole", [[200, 40], [200, 260]])]},
    {"placed": 1, "model": {"pole": "internal"}, "rotation": {"pole": -90},
     "box": {"pole": {"x": 161.5, "y": 143, "w": 60, "h": 14, "tol": 0.01}}},
    "The box is the label before it is turned by -90° about its center (191.5, 150): 1.5 px "
    "to the left of the line, the side above the text.")

CASES["line-rotation-off"] = case(
    "without rotation, the label of a slanted line is upright beside it",
    {"canvas": {"width": 400, "height": 300}, "placement": {"rotation": 0},
     "items": [_sized("down", [[100, 60], [300, 160]])]},
    {"placed": 1, "model": {"down": "internal"}, "rotation": {"down": 0}, "anchor_side": {"down": "top"}})

CASES["line-rotation-limit"] = case(
    "a line steeper than placement.rotation gets an upright label",
    {"canvas": {"width": 400, "height": 300}, "placement": {"rotation": 45},
     "items": [_sized("steep", [[150, 40], [250, 260]]), _sized("flat", [[20, 250], [180, 200]])]},
    {"placed": 2, "rotation": {"steep": 0, "flat": -17.354024636261322}})

CASES["rotation-by-anchor"] = case(
    "without a placement.rotation, an area's label is turned by 45° at most and a line's along the line",
    {"canvas": {"width": 600, "height": 300},
     "items": [_area("sound", _slab(150, 150, 240, 44, 65), "Sound"), _sized("steep", [[300, 40], [400, 260]]),
               {**_sized("upright", [[450, 40], [550, 260]]), "placement": {"rotation": 0}}]},
    {"placed": 3, "rotation": {"sound": 45, "steep": 65.55604521958347, "upright": 0}},
    "Area and lines are about 65° steep. The last line sets rotation 0 for itself.")

CASES["line-on-wide"] = case(
    "a label goes on a line that is at least as wide as the label is high",
    {"canvas": {"width": 400, "height": 300},
     "items": [_sized("street", [[50, 100], [350, 100]], width=20),
               _sized("lane", [[50, 200], [350, 200]], width=6)]},
    {"placed": 2, "anchor_side": {"street": "internal", "lane": "top"},
     "box": {"street": {"x": 170, "y": 93, "w": 60, "h": 14, "tol": 0.01},
             "lane": {"x": 170, "y": 182, "w": 60, "h": 14, "tol": 0.01}}},
    "placement.internal auto: the label, 12 px type in a box 14 px high, lies on the 20 px "
    "street and above the 6 px lane, 1 px clear of its stroke.")

CASES["line-on-type-size"] = case(
    "a label goes on a line as wide as its type, though its box is higher",
    {"canvas": {"width": 400, "height": 300},
     "items": [_sized("wide", [[50, 100], [350, 100]], width=12),
               _sized("narrow", [[50, 200], [350, 200]], width=11.5)]},
    {"placed": 2, "anchor_side": {"wide": "internal", "narrow": "top"}},
    "The font size is 12 px, the label box 14 px high: a stroke of 12 px carries the text "
    "(spec §6.5a), one of 11.5 px does not.")

CASES["line-on-own-ink"] = case(
    "a label on its line does not pay for covering it",
    {"canvas": {"width": 400, "height": 300},
     "items": [_sized("street", [[50, 100], [350, 40]], width=18),
               {**_sized("contour", [[50, 250], [200, 215], [350, 250]], width=2), "placement": {"internal": "prefer"}}],
     "avoid": {"label": {"roads": 1}},
     "obstacles": {"vector": [{"class": "roads", "polylines": [[[50, 100], [350, 40]]], "width": 18},
                              {"class": "roads", "polylines": [[[50, 250], [200, 215], [350, 250]]], "width": 2}]}},
    {"placed": 2, "anchor_side": {"street": "internal", "contour": "internal"}},
    "Both lines are listed as obstacles, to keep other labels off them. What a class has under "
    "the stroke of the label's own line is free (spec §6.5a), so the labels go on their lines.")

CASES["line-beside-own-ink"] = case(
    "a turned label beside its line does not pay for the line",
    {"canvas": {"width": 300, "height": 200}, "placement": {"models": ["adjacent", "distant"]},
     "items": [_sized("street", [[60, 180], [220, 20]], width=2)],
     "avoid": {"label": {"roads": 10}},
     "obstacles": {"vector": [{"class": "roads", "polylines": [[[60, 180], [220, 20]]], "width": 2}]}},
    {"placed": 1, "anchor_side": {"street": "top"}, "rotation": {"street": -45}, "has_leader": {"street": False}},
    "The label is clear of the stroke by the offset. The boxes that a turned label is measured by "
    "(spec §6.5) reach over it, and what lies under the stroke in them is free (spec §6.5a): else "
    "the label would cost more there than on a leader.")

CASES["line-steep-reads-up"] = case(
    "the label of a steep line reads upwards, whichever way the line leans",
    {"canvas": {"width": 400, "height": 300},
     "items": [_sized("right", [[90, 40], [110, 260]]), _sized("left", [[310, 40], [290, 260]]),
               _sized("flat", [[150, 200], [250, 80]])]},
    {"placed": 3, "rotation": {"right": -95.1944289077348, "left": -84.8055710922652, "flat": -50.19442890773481}},
    "Both steep lines are 84.8° from the horizontal: the one leaning to the right would read "
    "downwards at 84.8° and is turned by 180° less (-95.2°); the one leaning to the left "
    "reads upwards as it is (-84.8°). A "
    "line at 50° reads from the left as it is.")

CASES["line-fallback-none"] = case(
    "with fallback none, a line without a place for its label gets none",
    {"canvas": {"width": 400, "height": 300}, "placement": {"fallback": "none", "models": ["adjacent", "slider", "distant"]},
     "items": [_sized("zigzag", [[50 + 2 * k, 140 if k % 2 == 0 else 160] for k in range(151)]),
               {**_sized("point", [[50 + 2 * k, 40 if k % 2 == 0 else 60] for k in range(151)]),
                "placement": {"fallback": "point"}},
               _sized("straight", [[50, 250], [350, 250]])]},
    {"placed": 2, "placed_ids": ["point", "straight"], "unplaced_ids": ["zigzag"],
     "reasons": {"zigzag": "no_feasible_candidate"}, "model": {"straight": "internal"},
     "has_leader": {"point": False}},
    "The zigzag has no stretch straight enough for its label. With fallback none it is "
    "not labeled beside a point halfway along it, nor on a leader (the distant model); the "
    "item that sets fallback point for itself is.")


CASES["line-other-alongside"] = case(
    "a label along its line does not stand against another line that runs along it",
    {"canvas": {"width": 400, "height": 300}, "placement": {"fallback": "none"},
     "items": [_sized("lower", [[50, 150], [350, 150]], "Lower"), _sized("upper", [[50, 134], [350, 134]], "Upper")]},
    {"placed": 2, "anchor_side": {"lower": "bottom", "upper": "top"},
     "box": {"lower": {"x": 170, "y": 151.5, "w": 60, "h": 14, "tol": 0.01},
             "upper": {"x": 170, "y": 118.5, "w": 60, "h": 14, "tol": 0.01}}},
    "Above the lower line (y 134.5 to 148.5) the label would touch the upper line, which "
    "runs along all of it: it could be either line's. Each label stands on the far side of "
    "its line from the other (spec §6.5a, other lines).")

CASES["line-other-crossing"] = case(
    "a line that only crosses a label does not forbid it",
    {"canvas": {"width": 400, "height": 300}, "placement": {"fallback": "none"},
     "items": [_sized("street", [[170, 150], [230, 150]], "Street"), _sized("cross", [[200, 100], [200, 290]], "Cross")]},
    {"placed": 2, "model": {"street": "internal", "cross": "internal"},
     "box": {"street": {"x": 170, "y": 134.5, "w": 60, "h": 14, "tol": 0.01}}},
    "The street is as long as its label, so the label has one place, and the other line "
    "crosses it at a right angle on both sides of the street. It runs along none of the "
    "label's width: the label stays (spec §6.5a, other lines).")

CASES["line-same-name"] = case(
    "a line does not keep the label of another line of the same name away",
    {"canvas": {"width": 400, "height": 300}, "placement": {"fallback": "none"},
     "items": [_sized("out", [[50, 150], [350, 150]], "Bus 29"), _sized("back", [[350, 150], [50, 150]], "Bus 29")]},
    {"placed": 2, "anchor_side": {"out": "top", "back": "top"}},
    "A bus line drawn once per direction: whatever line a label stands at, the name is right "
    "(spec §6.5a, other lines).")

CASES["line-internal-policy"] = case(
    "placement.internal puts a label on a thin line or keeps it off a wide one",
    {"canvas": {"width": 400, "height": 300},
     "items": [{**_sized("edge", [[50, 100], [350, 100]]), "placement": {"internal": "prefer"}},
               {**_sized("street", [[50, 200], [350, 200]], width=20), "placement": {"internal": "never"}}]},
    {"placed": 2, "anchor_side": {"edge": "internal", "street": "top"}})

CASES["line-position-order"] = case(
    "position_order chooses the side of the line",
    {"canvas": {"width": 400, "height": 300}, "placement": {"position_order": ["bottom", "top"]},
     "items": [_sized("edge", [[50, 150], [350, 150]])]},
    {"placed": 1, "anchor_side": {"edge": "bottom"},
     "box": {"edge": {"x": 170, "y": 151.5, "w": 60, "h": 14, "tol": 0.01}}})

CASES["line-avoids-marks"] = case(
    "a mark on the middle of a line moves the line's label along the line",
    {"canvas": {"width": 400, "height": 300},
     "items": [_sized("edge", [[20, 150], [380, 150]]),
               {"id": "node", "anchor": {"type": "point", "x": 200, "y": 150, "mark": {"shape": "circle", "r": 12}},
                "label": {"type": "text", "text": "N", "width": 8, "height": 8, "padding": 0}},
               {"id": "right", "anchor": {"type": "point", "x": 275, "y": 150, "mark": {"shape": "circle", "r": 12}},
                "label": {"type": "text", "text": "R", "width": 8, "height": 8, "padding": 0}}]},
    {"placed": 3, "model": {"edge": "internal"}, "anchor_side": {"edge": "top"},
     "box": {"edge": {"x": 95, "y": 134.5, "w": 60, "h": 14, "tol": 0.01}}},
    "The places lie 37.5 px apart along the line (nine from end to end). The mark of 12 px "
    "radius reaches into the labels of the middle and of the places next to it on either "
    "side, and a second one into the place as far on the right: the label stands two places "
    "from the middle, on the left.")

CASES["line-corner"] = case(
    "a label lies along one leg of an orthogonal edge, clear of the corner",
    {"canvas": {"width": 400, "height": 300},
     "items": [_sized("edge", [[40, 200], [220, 200], [220, 60]])]},
    {"placed": 1, "model": {"edge": "internal"}, "rotation": {"edge": 0}, "anchor_side": {"edge": "top"},
     "box": {"edge": {"x": 137.5, "y": 184.5, "w": 60, "h": 14, "tol": 0.01}}},
    "Halfway along the line the stretch under the label goes around the corner: a label "
    "above it would lie across the vertical leg (no candidate), one below it pays for the "
    "bend. The next place towards the start lies on the horizontal leg alone, its label "
    "22.5 px short of the vertical leg.")

CASES["line-bent"] = case(
    "a line that bends everywhere under its label gets the label beside its middle",
    {"canvas": {"width": 400, "height": 300},
     "items": [_sized("zigzag", [[50 + 2 * k, 140 if k % 2 == 0 else 160] for k in range(151)])]},
    {"placed": 1, "model": {"zigzag": "adjacent"}, "rotation": {"zigzag": 0}},
    "Every 60 px of the zigzag bend by more than the label's 14 px or fold to a chord of a "
    "third of their length: the item is point-like, a dot halfway along the line (spec §6.5a).")

CASES["line-winding"] = case(
    "a river that winds along a straight course is labeled along its course",
    {"canvas": {"width": 400, "height": 300}, "placement": {"fallback": "none"},
     "items": [_sized("river", [[50 + 3 * k, 148 if k % 2 == 0 else 152] for k in range(101)])]},
    {"placed": 1, "model": {"river": "internal"}, "anchor_side": {"river": "top"},
     "box": {"river": {"x": 170, "y": 132.5, "w": 60, "h": 14, "tol": 0.01}}},
    "60 px of the river lead only 36 px on, but the 100 px under the label lead from one end of the "
    "label to the other and bend by 4 px: the stretch is as long as it takes, up to twice the "
    "label's width (spec §6.5a).")

CASES["line-short"] = case(
    "a line shorter than its label is labeled at its middle",
    {"canvas": {"width": 400, "height": 300}, "items": [_sized("stub", [[190, 150], [210, 150]])]},
    {"placed": 1, "model": {"stub": "internal"},
     "box": {"stub": {"x": 170, "y": 134.5, "w": 60, "h": 14, "tol": 0.01}}})

CASES["line-window"] = case(
    "in a window, the label of a long line lies on the piece in view",
    {"canvas": {"width": 400, "height": 300, "overscan": 0},
     "items": [_sized("street", [[-2000, 150], [300, 150]])]},
    {"placed": 1, "model": {"street": "internal"},
     "box": {"street": {"x": 120, "y": 134.5, "w": 60, "h": 14, "tol": 0.01}}},
    "The view shows the line from x = 0 to 300: the label is centered on that piece, "
    "although the point halfway along the line lies far to the left.")

CASES["line-canvas-edge"] = case(
    "the label of a line that runs out of the canvas lies on the piece inside",
    {"canvas": {"width": 400, "height": 300, "padding": 4}, "items": [_sized("series", [[200, 150], [9000, 150]])]},
    {"placed": 1, "model": {"series": "internal"},
     "box": {"series": {"x": 268, "y": 134.5, "w": 60, "h": 14, "tol": 0.01}}},
    "A line of a zoomed chart. Its label is centered on the piece from x = 200 to 396, where the label area "
    "ends; the point halfway along the line lies far beyond (spec §6.5a).")

CASES["line-graph"] = case(
    "the edges and the nodes of a node-link diagram are labeled together",
    {"problem_file": "../problems/line-anchor.json"},
    {"placed": 7, "model": {"ab": "internal", "bc": "internal", "ca": "internal", "bend": "internal"},
     "anchor_side": {"ca": "internal"}, "inside_canvas": True})

CASES["area-avoids-marks"] = case(
    "the label of an area moves inside it, away from the marks in its middle",
    {"canvas": {"width": 400, "height": 300},
     "items": [_area("land", [[40, 40], [360, 30], [370, 260], [30, 270]], "Hinterland"),
               pt("a", 200, 150, "Alpha"), pt("b", 214, 156, "Beta")]},
    {"placed": 3, "model": {"land": "internal"}, "rotation": {"land": 0}})

CASES["area-canvas-edge"] = case(
    "an area that runs out of the canvas is labeled in its part inside, where the label has room there",
    {"canvas": {"width": 300, "height": 200, "padding": 4},
     "items": [_area("land", [[180, 20], [2000, -400], [2000, 900], [180, 120]], "Hinterland"),
               _area("cape", [[-2000, 130], [40, 130], [40, 170], [-2000, 170]], "Promontory")]},
    {"placed_ids": ["land"], "unplaced_ids": ["cape"], "reasons": {"cape": "no_feasible_candidate"},
     "model": {"land": "internal"}, "inside_canvas": True},
    "Both areas have their middle far beyond the canvas edge. 116 px of land lie inside the label area, "
    "36 px of cape: too little for its label (spec §6.5).")

CASES["area-narrow-rows"] = case(
    "a label that fits its area in a single row of the grid has places half a row above and below",
    {"canvas": {"width": 400, "height": 120},
     "obstacles": {"vector": [{"class": "wall", "rects": [[20, 51.5, 360, 2]]}]},
     "avoid": {"label": {"wall": "hard"}},
     "items": [_area("strip", [[20, 30], [380, 30], [380, 66], [20, 66]], "Narrows")]},
    {"placed": 1, "model": {"strip": "internal"}, "rotation": {"strip": 0}},
    "A 360 × 36 px strip and a label 12.288 px tall with 2.4 px of inner padding: its center "
    "fits between y = 38.544 and 57.456, where the grid (spacing 12.288 from y = 36.144) has a "
    "single row, y = 48.432, which a hard wall from y = 51.5 to 53.5 blocks, as it blocks the "
    "pole. The points half a spacing below the grid's are sampled as well (spec §6.5): the row "
    "y = 42.288 above the wall takes the label, which otherwise leaves the strip on a leader.")

# leaders keep their clearance from the other marks of the cluster (spec §7)
CASES["leader-angles"] = case(
    "angle-restricted leaders on a crowded sample",
    {"problem_file": "../problems/leaders-angles.json"},
    {"placed_min": 6})

CASES["elbow-boundary"] = case(
    "elbow leaders to boundary labels",
    {"problem_file": "../problems/elbow-boundary.json"},
    {"placed_min": 8, "inside_canvas": True})

_GREEK = ["Alpha", "Beta", "Gamma", "Delta", "Epsilon", "Zeta", "Eta", "Theta", "Iota", "Kappa"]
CASES["boundary-column"] = case(
    "boundary labels for crowded line ends: one column, aligned toward the picture",
    {"canvas": {"width": 320, "height": 240},
     "placement": {"models": ["adjacent", "boundary"], "position_order": ["right"], "fan": "off",
                   "boundary": {"sides": ["right"]}},
     "items": [pt(n.lower(), 150, 100 + 3 * k, n) for k, n in enumerate(_GREEK)]},
    {"placed": 10, "inside_canvas": True,
     "model": {n.lower(): "boundary" for n in _GREEK},
     "has_leader": {n.lower(): True for n in _GREEK},
     "box": {"alpha": {"x": 263.76, "y": 24.767, "w": 35.892, "h": 15.6, "tol": 0.01},
             "kappa": {"x": 263.76, "y": 186.407, "w": 39.252, "h": 15.048, "tol": 0.01}}},
    "Ten ends 3 px apart that allow only `right`; no fans. Next to the ends a label would come "
    "closer to the other ends' marks than the label margin, even shrunk, and boundary labels at "
    "their ends' heights leave no room for each other. The right side's column takes all ten (spec §6.6): stacked around the ends' heights, "
    "matched to the slots by leader length and left-aligned on one line, x = 320 − 4 (canvas "
    "padding) − 4 (boundary margin) − 48.24 (Gamma, the widest label) = 263.76; its leaders leave "
    "the crowd past the neighbouring marks, which they only must not cross.")

CASES["boundary-column-full-size"] = case(
    "a label the search shrank takes its full size in a boundary column",
    {"canvas": {"width": 320, "height": 240},
     "placement": {"models": ["adjacent", "boundary"], "position_order": ["right"], "fan": "off",
                   "boundary": {"sides": ["right"]}},
     "items": [pt(n.lower(), 150, 100 + 4 * k, n) for k, n in enumerate(_GREEK)]},
    {"placed": 10, "model": {n.lower(): "boundary" for n in _GREEK},
     "font": {n.lower(): {"size": 12} for n in _GREEK}},
    "The ends of `boundary-column` 4 px apart: the search labels iota beside its end, shrunk "
    "to 0.7225 (8.67 px; the ends 8 px away keep the label margin from so low a box). The "
    "column takes it with the others at its full size, 12 px (spec §6.6).")

CASES["boundary-column-spread"] = case(
    "a boundary column with `spread` is evenly spread, whatever its leaders cost",
    {"canvas": {"width": 300, "height": 180},
     "placement": {"models": ["boundary"], "boundary": {"sides": ["right"], "align": "spread"}},
     "items": [pt(f"v{k}", 100, 70 + 10 * k, f"Valve {k}") for k in (1, 2, 3)]},
    {"placed": 3, "box": {f"v{k}": {"x": 248.764, "y": round(83.58 + (k - 2) * 172 / 3, 3),
                                    "w": 43.236, "h": 12.84, "tol": 0.01} for k in (1, 2, 3)}},
    "The rows are a third of the label area's height, 172 px, apart. Beside the points (y = 80, "
    "90, 100) the leaders would be shorter.")

CASES["boundary-column-straightened"] = case(
    "labels of a boundary column that does not fit as a whole still move onto its line",
    {"canvas": {"width": 300, "height": 180},
     "placement": {"models": ["boundary"], "boundary": {"sides": ["right"]}},
     "avoid": {"label": {"wall": "hard"}},
     "obstacles": {"vector": [{"class": "wall", "rects": [[215, 60, 10, 60]]}]},
     "items": [pt("a", 100, 40, "Alpha"), pt("b", 100, 90, "Be"), pt("c", 100, 140, "Gamma Delta")]},
    {"placed": 3,
     "box": {"a": {"x": 210.952, "y": 32.2, "w": 35.892, "h": 15.6, "tol": 0.01},
             "b": {"x": 273.832, "y": 83.856, "w": 18.168, "h": 12.288, "tol": 0.01},
             "c": {"x": 210.952, "y": 133.58, "w": 81.048, "h": 12.84, "tol": 0.01}}},
    "The wall keeps `Be` off the line, 292 − 81.048 (the widest label) = 210.952: it stays at "
    "the edge, and the other two leave it.")

CASES["boundary-elbow-angles"] = case(
    "the elbow of a boundary leader bends at a listed angle",
    {"canvas": {"width": 220, "height": 120},
     "placement": {"models": ["boundary"], "boundary": {"sides": ["right"], "align": "spread"}},
     "leaders": {"style": "elbow", "angles": [30, 330]},
     "avoid": {"leader": {"wall": "hard"}},
     "obstacles": {"vector": [{"class": "wall", "rects": [[84, 20, 8, 20], [84, 80, 8, 20]]}]},
     "items": [pt("up", 60, 58, "Bow"), pt("down", 60, 62, "Keel")]},
    {"placed": 2, "max_bends": 1,
     "box": {"up": {"x": 184.148, "y": 25.856, "w": 27.852, "h": 12.288, "tol": 0.01},
             "down": {"x": 184.148, "y": 81.58, "w": 27.66, "h": 12.84, "tol": 0.01}}},
    "At 30° the leaders reach the labels' rows (y = 32 and 88) past the walls; at 45° they would "
    "bend in front of them, and the labels would not stand in the rows.")

# --- backgrounds and coordinates ------------------------------------------------------
CASES["svg-background"] = case(
    "SVG background geometry is avoided",
    {"problem_file": "../problems/svg-background.json"},
    {"placed": 2})

CASES["svg-text-box"] = case(
    "SVG text boxes span the bundled font's ascender and descender",
    {"canvas": {"width": 200, "height": 120}, "items": [pt("a", 100, 70, "Alpha")],
     "obstacles": {"svg": {
         "source": '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="120">'
                   '<text x="100" y="41.4" font-size="40" text-anchor="middle">MMMM</text></svg>',
         "classes": [{"selector": "text", "class": "text"}]}}},
    {"placed": 1, "anchor_side": {"a": "right"}, "inside_canvas": True},
    "The top position (box top at y = 51.4: the label box fits the ink of `Alpha`) is free of "
    "the text's box only if the box ends 0.2 em below the baseline (49.4); with the descender of "
    "the bundled font (0.293 em, 53.12) it is blocked and the label goes right.")

CASES["svg-curve-across-the-picture"] = case(
    "a curve across the whole picture is a line, not the background",
    {"canvas": {"width": 200, "height": 120},
     "placement": {"models": ["adjacent"], "position_order": ["top-right", "bottom-right"]},
     "obstacles": {"svg": {
         "source": '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="120">'
                   '<rect width="200" height="120" fill="#fff"/>'
                   '<path d="M0 120L200 0" fill="none" stroke="#369" stroke-width="3"/></svg>'}},
     "items": [pt("a", 100, 60, "Alpha")]},
    {"placed": 1, "anchor_side": {"a": "bottom-right"}},
    "The curve passes the point and the box above it on the right.")

CASES["svg-stroke-marks"] = case(
    "a mark from the SVG is as wide as its strokes are drawn",
    {"canvas": {"width": 300, "height": 120}, "placement": {"position_order": ["right"]},
     "obstacles": {"svg": {
         "source": '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="120" '
                   'fill="none" stroke="#369" stroke-width="20">'
                   '<path id="pipe" d="M40 20 V100"/><circle id="ring" cx="180" cy="60" r="30"/></svg>',
         "auto_mark_items": True}},
     "items": [pt("pipe", 40, 60, "Pipe", svg_id="pipe"),
               pt("ring", 180, 60, "Ring", svg_id="ring")]},
    {"placed": 2,
     "box": {"pipe": {"x": 51, "y": 52.338, "w": 28.104, "h": 15.324, "tol": 0.01},
             "ring": {"x": 221, "y": 52.338, "w": 28.956, "h": 15.324, "tol": 0.25}}},
    "The strokes end 10 px beside their lines, at x = 50 and 220.")

CASES["svg-marks-of-nothing"] = case(
    "a mark that the SVG does not draw is a point, with a warning",
    {"canvas": {"width": 300, "height": 120}, "placement": {"position_order": ["right"]},
     "obstacles": {"svg": {
         "source": '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="120">'
                   '<g id="empty"/><rect id="box" x="20" y="50" width="20" height="20"/></svg>',
         "auto_mark_items": True}},
     "items": [pt("box", 30, 60, "Box", svg_id="box"),
               pt("missing", 130, 60, "Missing", svg_id="boxes"),
               pt("empty", 230, 60, "Empty", svg_id="empty"),
               {"id": "circle", "anchor": {"type": "point", "x": 30, "y": 20,
                                           "mark": {"shape": "from_svg", "selector": "circle"}},
                "label": {"type": "text", "text": "Circle"}}]},
    {"placed": 4,
     "warnings": [{"pointer": f"/items/{i}/anchor/mark", "code": "ignored"} for i in (1, 2, 3)]})

CASES["svg-skipped-content"] = case(
    "what an SVG background uses but does not have is skipped, with a warning for each reference",
    {"canvas": {"width": 300, "height": 120},
     "obstacles": {"svg": {
         "source": '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="120">'
                   '<use href="#pin" x="20"/><use href="#pin" x="90"/><use href="icons.svg#pin"/></svg>'}},
     "items": [pt("a", 100, 60, "Alpha")]},
    {"placed": 1, "warnings": [{"pointer": "/obstacles/svg/source", "code": "ignored"}] * 2})

CASES["distant-keeps-sides"] = case(
    "distant labels keep to the sides of an explicit position order",
    {"canvas": {"width": 400, "height": 160}, "placement": {"position_order": ["right"]},
     "avoid": {"label": {"wall": "hard", "box": "hard"}, "leader": {"wall": "hard"}},
     "obstacles": {"vector": [{"class": "wall", "rects": [[103, 0, 297, 80]]},
                              {"class": "box", "rects": [[103, 105, 60, 30]]}]},
     "items": [pt("a", 100, 40, "Alpha"), pt("b", 100, 120, "Beta")]},
    {"placed": 1, "unplaced_ids": ["a"], "reasons": {"a": "no_feasible_candidate"},
     "model": {"b": "distant"}, "has_leader": {"b": True},
     "box": {"b": {"x": 138.341, "y": 91.831, "w": 29.232, "h": 12.288, "tol": 0.01}}},
    "Both items allow only `right`. Left of them everything is free, but distant labels keep to "
    "directions within 22.5° of the listed positions: a, walled in on the right for labels and "
    "leaders, is omitted; b goes up-right, its leader over the soft-for-leaders box.")

CASES["leaders-align"] = case(
    "neighbouring leaders point the same way and their labels stand on one line",
    {"canvas": {"width": 400, "height": 220}, "placement": {"models": ["distant"]},
     "items": [pt("a", 200, 60, "Alpha"), pt("b", 206, 90, "Beta"),
               pt("c", 198, 120, "Gamma"), pt("d", 204, 150, "Delta")]},
    {"placed": 4, "model": {k: "distant" for k in "abcd"}, "has_leader": {k: True for k in "abcd"},
     "box": {"a": {"x": 223.6, "y": 34.739, "w": 35.892, "h": 15.6, "tol": 0.31},
             "b": {"x": 223.6, "y": 65.767, "w": 29.232, "h": 12.288, "tol": 0.31},
             "c": {"x": 223.6, "y": 97.104, "w": 48.24, "h": 12.408, "tol": 0.31},
             "d": {"x": 223.6, "y": 128.931, "w": 33.288, "h": 12.84, "tol": 0.31}}},
    "Each label is as good on either side of its point, and the search puts c's on the left. The "
    "align pass (spec §6.10) turns it to the side of its neighbours and brings the left edges of "
    "all four within 0.05 em (0.6 px) of each other, though the points are up to 8 px apart in x.")

CASES["fan-line-ends"] = case(
    "fan labels: crowded line ends get a column of labels with fanning leaders",
    {"canvas": {"width": 320, "height": 200}, "placement": {"position_order": ["right"]},
     "items": [pt(n.lower(), 150, 88 + 5 * k, n)
               for k, n in enumerate(["Alpha", "Beta", "Gamma", "Delta", "Epsilon", "Zeta"])]},
    {"placed": 6, "inside_canvas": True,
     "model": {k: "fan" for k in ("alpha", "beta", "gamma", "delta", "epsilon", "zeta")},
     "anchor_side": {k: "fan" for k in ("alpha", "beta", "gamma", "delta", "epsilon", "zeta")},
     "has_leader": {k: True for k in ("alpha", "beta", "gamma", "delta", "epsilon", "zeta")}},
    "Six ends 5 px apart that allow only `right`: the search labels three of them (beta and "
    "zeta beside their ends, alpha with a leader) and leaves the others without one. The crowd's "
    "column (placement.fan = auto, the default) takes all six, the three placed labels in its "
    "way included, stacked in the order of the ends (spec §6.8).")

CASES["fan-keeps-positions"] = case(
    "a fan takes only the items whose own positions allow its side",
    {"canvas": {"width": 320, "height": 200}, "placement": {"position_order": ["right"]},
     "items": [pt(n.lower(), 150, 88 + 4 * k, n, **({"placement": {"position_order": ["top"]}} if n == "Epsilon" else {}))
               for k, n in enumerate(["Alpha", "Beta", "Gamma", "Delta", "Epsilon", "Zeta"])]},
    {"placed": 5, "reasons": {"epsilon": "no_feasible_candidate"},
     "model": {k: "fan" for k in ("alpha", "beta", "gamma", "delta", "zeta")}},
    "Epsilon allows only `top`, where the other ends leave it no room: it gets no label, instead of "
    "one in the column on the right (spec §6.8).")

CASES["fan-always"] = case(
    "fan labels with placement.fan = always: a crowd's labels move into a column",
    {"canvas": {"width": 240, "height": 140}, "placement": {"fan": "always"},
     "items": [pt("a", 100, 70, "Alpha"), pt("b", 104, 76, "Beta")]},
    {"placed": 2, "model": {"a": "fan", "b": "fan"}, "has_leader": {"a": True, "b": True},
     "box": {"a": {"x": 124.0, "y": 55.828, "w": 35.892, "h": 15.6, "tol": 0.01},
             "b": {"x": 124.0, "y": 76.228, "w": 29.232, "h": 12.288, "tol": 0.01}}},
    "Both points get adjacent labels (top and bottom; their centers count as right of the "
    "anchors). With `always` the crowd's column takes them: right of the marks' boxes "
    "(x1 = 106) by the least run of 1.5 em (18 px), stacked around the anchors' heights with "
    "the labels' spacing (0.4 em = 4.8 px): centers 63.628 "
    "and 82.372.")

CASES["fan-near-starts"] = case(
    "fan leaders pass the starts beside theirs",
    {"canvas": {"width": 240, "height": 140},
     "placement": {"position_order": ["right"], "fan": "always"},
     "items": [pt(t, 100, 62 + 4 * k, t) for k, t in enumerate(("alpha", "beta", "gamma", "delta", "epsilon"))]},
    {"placed": 5, "model": {k: "fan" for k in ("alpha", "beta", "gamma", "delta", "epsilon")}},
    "Ends 4 px apart, whose leaders start up to 5.2 px apart: more than the clearance of 4.8 px, "
    "at which a leader 45 degrees steep passes a start 6.8 px away.")
CASES["fan-lone-end"] = case(
    "fan labels: an item without a label alone gathers the labels in its way",
    {"canvas": {"width": 300, "height": 180}, "placement": {"position_order": ["right"]},
     "items": [pt(t, 100, y, t) for t, y in (("Go", 112), ("TypeScript", 117), ("Kotlin", 70), ("C++ (since 2011)", 93), ("Zig", 72))]},
    {"placed": 5},
    "The labels of the ends above and below take the place of C++, whose end is too far from "
    "theirs (19 px and more) to form a crowd with them.")
CASES["fan-steep-leaders"] = case(
    "fan leaders are steeper where they would be too long",
    {"canvas": {"width": 300, "height": 300}, "placement": {"position_order": ["right"]},
     "items": [pt(f"line {k + 1}", 100, 144 + k, f"line {k + 1}") for k in range(12)]},
    {"placed": 12, "model": {f"line {k + 1}": "fan" for k in range(12)}},
    "Twelve ends 1 px apart: at 45 degrees the outer leaders would be longer than 10 em "
    "(leaders.max_length).")
CASES["fan-too-tall"] = case(
    "a fan column that is too tall for its leaders leaves out the least important labels",
    {"canvas": {"width": 300, "height": 300}, "placement": {"position_order": ["right"]},
     "items": [pt(f"line {k + 1}", 100, 150, f"line {k + 1}", priority=18 - k) for k in range(18)]},
    {"placed_ids": [f"line {k + 1}" for k in range(15)], "unplaced_ids": ["line 16", "line 17", "line 18"]},
    "Eighteen ends at one point. In a column of 16 the outer leaders are longer than 10 em "
    "(leaders.max_length) however steep they are.")
_UPPER = ["Alpha", "Beta"]
_LOWER = ["Gamma", "Delta", "Epsilon", "Zeta", "Eta", "Theta"]
_ROWS = [n.lower() for n in _UPPER + _LOWER]
CASES["fan-row"] = case(
    "fan columns that stand in a row share one line",
    {"canvas": {"width": 320, "height": 260}, "placement": {"fan": "always", "position_order": ["right"]},
     "items": [pt(n.lower(), 150, 40 + 6 * k, n) for k, n in enumerate(_UPPER)]
     + [pt(n.lower(), 150, 130 + 3 * k, n) for k, n in enumerate(_LOWER)]},
    {"placed": 8, "inside_canvas": True, "model": {k: "fan" for k in _ROWS},
     "box": {"alpha": {"x": 189.662, "y": 25.828, "w": 35.892, "h": 15.6, "tol": 0.01},
             "beta": {"x": 189.662, "y": 46.228, "w": 29.232, "h": 12.288, "tol": 0.01},
             "gamma": {"x": 189.662, "y": 86.134, "w": 48.24, "h": 12.408, "tol": 0.01},
             "theta": {"x": 189.662, "y": 175.558, "w": 35.52, "h": 12.84, "tol": 0.01}}},
    "Two crowds of ends beside one axis, with `always`. Each gets its column: the upper one at "
    "the least run of 1.5 em (x = 170), the lower one, six ends 3 px apart, as far out as its "
    "steepest leader needs (x = 189.662). Between beta's label and gamma's are 27.6 px, less "
    "than three label heights (46.8 px): the columns stand in a row and are laid out as one, "
    "on the line of the lower one, their slots as they were (spec §6.8).")

CASES["fan-row-apart"] = case(
    "fan columns farther apart than three label heights keep their lines",
    {"canvas": {"width": 320, "height": 260}, "placement": {"fan": "always", "position_order": ["right"]},
     "items": [pt(n.lower(), 150, 40 + 6 * k, n) for k, n in enumerate(_UPPER)]
     + [pt(n.lower(), 150, 160 + 3 * k, n) for k, n in enumerate(_LOWER)]},
    {"placed": 8, "inside_canvas": True, "model": {k: "fan" for k in _ROWS},
     "box": {"alpha": {"x": 170.0, "y": 25.828, "w": 35.892, "h": 15.6, "tol": 0.01},
             "beta": {"x": 170.0, "y": 46.228, "w": 29.232, "h": 12.288, "tol": 0.01},
             "gamma": {"x": 189.662, "y": 116.134, "w": 48.24, "h": 12.408, "tol": 0.01},
             "theta": {"x": 189.662, "y": 205.558, "w": 35.52, "h": 12.84, "tol": 0.01}}},
    "The ends of `fan-row` with the lower crowd 30 px farther down: 57.6 px between the two "
    "columns, more than three label heights. They are no row, and the upper column keeps its "
    "short leaders (spec §6.8).")


def _fanned(id_, box, start, port):
    """The label of a fan column as a warm start has it."""
    return {"id": id_, "placed": True, "model": "fan", "box": dict(zip("xywh", box)),
            "leader": {"points": [list(start), list(port)], "style": "straight"}}


CASES["fan-row-off"] = case(
    "without fans, the fan columns of a warm start are no row",
    {"canvas": {"width": 320, "height": 260}, "placement": {"fan": "off", "position_order": ["right"]},
     "items": [pt(n.lower(), 150, 40 + 6 * k, n) for k, n in enumerate(_UPPER)]
     + [pt(n.lower(), 150, 130 + 3 * k, n) for k, n in enumerate(_LOWER)],
     "warm_start": {"placements": [
         _fanned("alpha", (170.0, 25.828, 35.892, 15.6), (153.335, 38.938), (170.0, 33.628)),
         _fanned("beta", (170.0, 46.228, 29.232, 12.288), (153.335, 47.062), (170.0, 52.372)),
         _fanned("gamma", (189.662, 86.134, 48.24, 12.408), (152.538, 127.59), (189.662, 92.338)),
         _fanned("delta", (189.662, 103.342, 33.288, 12.84), (153.02, 131.231), (189.662, 109.762)),
         _fanned("epsilon", (189.662, 120.982, 44.268, 15.6), (153.443, 135.373), (189.662, 128.782)),
         _fanned("zeta", (189.662, 141.382, 28.296, 12.288), (153.422, 139.736), (189.662, 147.526)),
         _fanned("eta", (189.662, 158.47, 21.336, 12.288), (153.041, 143.734), (189.662, 164.614)),
         _fanned("theta", (189.662, 175.558, 35.52, 12.84), (152.56, 147.387), (189.662, 181.978))]}},
    {"placed": 8, "model": {k: "fan" for k in _ROWS},
     "box": {"alpha": {"x": 170.0, "y": 25.828, "w": 35.892, "h": 15.6, "tol": 0.01},
             "beta": {"x": 170.0, "y": 46.228, "w": 29.232, "h": 12.288, "tol": 0.01},
             "gamma": {"x": 189.662, "y": 86.134, "w": 48.24, "h": 12.408, "tol": 0.01},
             "theta": {"x": 189.662, "y": 175.558, "w": 35.52, "h": 12.84, "tol": 0.01}}},
    "The warm start has the labels of `fan-row` in their two columns, each on its own line, "
    "as an earlier solve with fans left them; this one has none (`placement.fan` off). The "
    "labels keep their places: no pass lays out fan columns, and none puts them on one line "
    "(spec §6.8).")

_COLUMN = ["Alpha", "Beta", "Gamma", "Delta", "Epsilon"]
_FANNED = {n.lower(): "fan" for n in _COLUMN}


def _column_and(ys):
    """Five ends 3 px apart, which get a column, and the ends at `ys` below them."""
    return {"canvas": {"width": 320, "height": 320}, "placement": {"position_order": ["right"]},
            "items": [pt(n.lower(), 150, 88 + 3 * k, n) for k, n in enumerate(_COLUMN)]
            + [pt(n.lower(), 150, y, n) for n, y in zip(["Eta", "Theta", "Iota", "Kappa"], ys)]}


CASES["fan-join"] = case(
    "a fan column takes in the labels with a leader that stand in a row with it",
    _column_and([142, 156, 174, 192]),
    {"placed": 9, "inside_canvas": True,
     "model": {**_FANNED, "eta": "adjacent", "theta": "fan", "iota": "adjacent", "kappa": "fan"},
     "box": {"epsilon": {"x": 182.278, "y": 122.478, "w": 44.268, "h": 15.6, "tol": 0.01},
             "theta": {"x": 182.278, "y": 149.58, "w": 35.52, "h": 12.84, "tol": 0.01},
             "kappa": {"x": 182.278, "y": 184.476, "w": 39.252, "h": 15.048, "tol": 0.01}}},
    "Five ends 3 px apart get a column (x = 182.278, its last label ends at y = 138.078). Of "
    "the four ends below them the search labels eta and iota beside their ends, theta and kappa "
    "with leaders. Theta's label (y = 149.58 to 162.42) is 11.5 px from the column's labels, "
    "less than three label heights (46.8 px): a row. Kappa's (from y = 200.228) is 62.2 px from "
    "them, but 37.8 px from theta's, less than three of its heights (45.1 px): a row with "
    "theta. The column takes both in, at the heights of their ends, and the column stays on "
    "its line (spec §6.8).")

CASES["fan-join-fails"] = case(
    "a label that fails in the column stays where it is, and the others join",
    _column_and([142, 156, 174, 186]),
    {"placed": 9, "inside_canvas": True,
     "model": {**_FANNED, "eta": "adjacent", "theta": "fan", "iota": "adjacent", "kappa": "distant"},
     "box": {"theta": {"x": 182.278, "y": 149.58, "w": 35.52, "h": 12.84, "tol": 0.01},
             "kappa": {"x": 169.863, "y": 194.228, "w": 39.252, "h": 15.048, "tol": 0.01}}},
    "The ends of `fan-join` with kappa's 6 px higher. In the column its label would stand at "
    "y = 178.476, 3.3 px from iota's label beside its end: less than the label gap (4.8 px). It "
    "fails and keeps its place; the row is found again without it, and theta joins the column "
    "(spec §6.8).")

_BELOW_ONLY = _column_and([142, 156, 174, 192])
_BELOW_ONLY["items"][6]["placement"] = {"position_order": ["bottom"]}
CASES["fan-join-side"] = case(
    "a label that may not stand on the column's side of its end joins no column",
    {**_BELOW_ONLY, "obstacles": {"vector": [{"class": "wall", "rects": [[0, 0, 146, 320]]}]},
     "avoid": {"label": {"wall": "hard"}}},
    {"placed": 8, "unplaced_ids": ["iota"], "inside_canvas": True,
     "model": {**_FANNED, "eta": "adjacent", "theta": "distant", "kappa": "distant"},
     "box": {"theta": {"x": 158.228, "y": 175.863, "w": 35.52, "h": 12.84, "tol": 0.01},
             "kappa": {"x": 169.863, "y": 200.228, "w": 39.252, "h": 15.048, "tol": 0.01}}},
    "The ends of `fan-join` with a wall on their left, and theta's label may stand below its "
    "end only (its position_order). It stands on a leader, below and to the right of the end, "
    "in a row with the column. A label in a column on the right stands to the right of its "
    "end, where theta's may not: it joins none, and kappa's label, 62.2 px from the column's, "
    "is in a row with none without it (spec §6.8).")

CASES["fan-join-apart"] = case(
    "a label with a leader farther from the column than three label heights keeps its place",
    _column_and([164, 178]),
    {"placed": 7, "inside_canvas": True,
     "model": {**_FANNED, "eta": "adjacent", "theta": "distant"},
     "box": {"theta": {"x": 169.863, "y": 186.228, "w": 35.52, "h": 12.84, "tol": 0.01}}},
    "Two ends below the column of `fan-join`: eta gets a label beside its end, theta one with a "
    "leader, from y = 186.228: 48.2 px from the column's labels, more than three label heights "
    "(46.8 px). It is no row; 2 px higher, theta joins (spec §6.8).")

_TWO_LINES = {"canvas": {"width": 320, "height": 440}, "placement": {"fan": "always", "position_order": ["right"]}}
_TOP = [pt("a1", 150, 40, "Alpha"), pt("a2", 150, 46, "Beta")]
_BOTTOM = [pt("b1", 150, 380, "Alpha"), pt("b2", 150, 386, "Beta")]
_OUTER = {k: {"x": 170.0, "y": y, "w": 35.892, "h": 15.6, "tol": 0.01} for k, y in (("a1", 25.828), ("b1", 365.828))}
CASES["fan-join-line"] = case(
    "labels on one line that are far apart are columns of their own, and take in what is beside them",
    {**_TWO_LINES, "items": _TOP + [pt("eta", 150, 200, "I"), pt("theta", 150, 214, "Theta")] + _BOTTOM},
    {"placed": 6, "inside_canvas": True,
     "model": {"a1": "fan", "a2": "fan", "b1": "fan", "b2": "fan", "eta": "adjacent", "theta": "distant"},
     "box": {**_OUTER, "theta": {"x": 169.863, "y": 222.228, "w": 35.52, "h": 12.84, "tol": 0.01}}},
    "Two pairs of ends 340 px apart, with `always`: each gets a column at the least run of 1.5 em, "
    "so that both stand on the line x = 170. Between them theta's label stands on a leader, "
    "163.7 px below the upper column's labels and 130.8 px above the lower one's: more than "
    "three label heights (46.8 px) from either. The two columns are not one column that reaches "
    "from the first label to the last: theta's label is beside none and keeps its place "
    "(spec §6.8).")

CASES["fan-row-line"] = case(
    "two columns on one line are no row with a column between them that is far from both",
    {**_TWO_LINES,
     "items": _TOP + [pt(f"z{k}", 150, 200 + 3 * k, n) for k, n in enumerate(_COLUMN)] + _BOTTOM},
    {"placed": 9, "inside_canvas": True,
     "model": {k: "fan" for k in ["a1", "a2", "b1", "b2"] + [f"z{k}" for k in range(5)]},
     "box": {**_OUTER, "z0": {"x": 182.278, "y": 162.142, "w": 35.892, "h": 15.6, "tol": 0.01},
             "z4": {"x": 182.278, "y": 234.478, "w": 44.268, "h": 15.6, "tol": 0.01}}},
    "The pairs of `fan-join-line` with five ends 3 px apart between them, whose column stands "
    "farther out (x = 182.278): 103.6 px below the upper pair's labels and 115.8 px above the "
    "lower pair's. The pairs' columns share a line, but each is a column of its own, in a row "
    "with nothing: the three keep their lines (spec §6.8).")

_CLUSTER = [("ANS5", 533.141, 489.008, 1.62, 2), ("LSC0", 544.002, 569.581, 2.32, 14),
            ("JUL7", 545.573, 497.099, 2.28, 13), ("CJC9", 554.281, 535.428, 2.28, 13),
            ("LPB8", 559.251, 501.876, 3.34, 51), ("CZS8", 532.822, 461.091, 1.62, 2),
            ("ERN9", 551.087, 456.072, 1.62, 2), ("IQQ1", 551.798, 529.38, 2.51, 19),
            ("PEM3", 553.653, 482.05, 1.93, 6), ("AYP8", 529.458, 484.77, 1.8, 4),
            ("CUZ2", 542.394, 488.674, 2.61, 22), ("IQQ8", 550.493, 522.083, 2.51, 19),
            ("PEM1", 552.036, 482.832, 1.93, 6), ("TPP9", 520.042, 454.526, 2.24, 12),
            ("PCL9", 527.041, 460.193, 2.24, 12), ("ANF7", 551.747, 542.989, 2.61, 22),
            ("CJC4", 557.174, 531.029, 2.28, 13), ("JUL9", 550.678, 500.004, 2.28, 13),
            ("LSC9", 544.696, 569.599, 2.32, 14), ("LPB0", 559.039, 502.566, 3.34, 51)]
CASES["fan-row-low"] = case(
    "without a search the rows are joined before the repair, which fills the place a label left",
    {"canvas": {"width": 1800, "height": 710}, "preset": "map", "defaults": {"font": {"size": 9}},
     "solver": {"effort": "low"},
     "priority": {"terms": [{"expr": "log1p(attrs.routes)", "normalize": "minmax"}]},
     "items": [{"id": i, "anchor": {"type": "point", "x": x, "y": y, "mark": {"shape": "circle", "r": r}},
                "label": {"type": "text", "text": i[:3]}, "attrs": {"routes": n}}
               for i, x, y, r, n in _CLUSTER]},
    {"placed": 19, "unplaced_ids": ["JUL9"], "model": {"PEM3": "fan", "ERN9": "adjacent"},
     "box": {"ERN9": {"x": 552.943, "y": 445.089, "w": 20.142, "h": 9.126, "tol": 0.01}}},
    "Twenty airports of a crowded map, with effort `low`: no search. The greedy pass gives PEM3 a "
    "label on a leader, which stands where the only place of ERN9 is, a less important item. A "
    "fan column beside it takes PEM3's label in (spec §6.8), and the place is free. The one "
    "repair of the solve comes after that and gives ERN9 its label (spec §10.3); before the "
    "rows it would have found no place, and the result would leave one free.")

CASES["fan-max-labels"] = case(
    "fan labels keep to the label budget",
    {"canvas": {"width": 320, "height": 200}, "placement": {"position_order": ["right"]},
     "priority": {"budget": {"max_labels": 4}},
     "items": [pt(n.lower(), 150, 88 + 3 * k, n)
               for k, n in enumerate(["Alpha", "Beta", "Gamma", "Delta", "Epsilon", "Zeta"])]},
    {"placed": 4, "unplaced_ids": ["delta", "zeta"],
     "model": {k: "fan" for k in ("alpha", "beta", "gamma", "epsilon")}},
    "The ends of `fan-line-ends`, 3 px apart, with at most 4 labels. Beside the ends a label "
    "would come closer to other ends than the label margin; the search labels alpha and "
    "epsilon with leaders, which leave the crowd beside the marks touching their own (spec "
    "§7). The column, which keeps to the budget and removes no label without placing it again, "
    "takes them, beta and gamma, and leaves delta and zeta out (their keys are all equal).")

CASES["fan-full-size"] = case(
    "labels the search shrank take their full size in a fan column",
    {"canvas": {"width": 320, "height": 200}, "placement": {"position_order": ["right"]},
     "items": [pt(n.lower(), 150, 88 + 4 * k, n)
               for k, n in enumerate(["Alpha", "Beta", "Gamma", "Delta", "Epsilon", "Zeta"])]},
    {"placed": 6, "model": {k: "fan" for k in ("alpha", "beta", "gamma", "delta", "epsilon", "zeta")},
     "font": {k: {"size": 12} for k in ("alpha", "beta", "gamma", "delta", "epsilon", "zeta")}},
    "The ends of `fan-line-ends` 4 px apart: the search labels beta and zeta beside their ends, "
    "shrunk to 0.7225 (8.67 px), and no other. The crowd's column takes all six, the two "
    "shrunk labels at their full size, 12 px, like the others (spec §6.8).")

_CORNERS = [("nw", 100, 200), ("ne", 300, 200), ("sw", 100, 100), ("se", 300, 100), ("mid", 210, 150)]
CASES["centrality-focus"] = case(
    "centrality prefers items near the term's focus, given in the coordinates of the anchors",
    {"canvas": {"width": 400, "height": 300}, "y_axis": "up",
     "priority": {"terms": [{"builtin": "centrality", "focus": [310, 90]}], "budget": {"max_labels": 1}},
     "items": [pt(i, x, y, i) for i, x, y in _CORNERS]},
    {"placed_ids": ["se"]},
    "y points up: the focus (310, 90) is near `se`, the point at the lower right.")

CASES["centrality-center"] = case(
    "without a focus, centrality is the closeness to the canvas center",
    {"canvas": {"width": 400, "height": 300}, "y_axis": "up",
     "priority": {"terms": [{"builtin": "centrality"}], "budget": {"max_labels": 1}},
     "items": [pt(i, x, y, i) for i, x, y in _CORNERS]},
    {"placed_ids": ["mid"]})

CASES["centrality-two-foci"] = case(
    "every centrality term has a focus of its own",
    {"canvas": {"width": 400, "height": 300}, "y_axis": "up",
     "priority": {"terms": [{"builtin": "centrality", "focus": [100, 200], "normalize": "minmax"},
                            {"builtin": "centrality", "focus": [300, 200], "normalize": "minmax", "weight": 0.9}],
                  "budget": {"max_labels": 2}},
     "items": [pt(i, x, y, i) for i, x, y in _CORNERS]},
    {"placed_ids": ["ne", "nw"]},
    "Each of the two is at one of the points.")

CASES["font-classes"] = case(
    "font classes scale labels by priority",
    {"canvas": {"width": 480, "height": 200}, "defaults": {"font": {"size": 10}},
     "placement": {"position_order": ["right"], "offset": "0.5em"},
     "priority": {"terms": [{"attr": "pop"}],
                  "font_classes": [{"first": 1, "scale": 1.5, "weight": "bold"},
                                   {"first": "50%", "scale": 1.2}, {"scale": 0.9}]},
     "items": [pt(k, 40 + 100 * i, 100, "Aa", attrs={"pop": 40 - 10 * i}) for i, k in enumerate("abcd")]},
    {"placed": 4,
     "font": {"a": {"size": 15, "weight": 700, "class": 0}, "b": {"size": 12, "weight": 400, "class": 1},
              "c": {"size": 9, "weight": 400, "class": 2}, "d": {"size": 9, "class": 2}},
     "box": {"a": {"x": 49.5, "y": 92.2975, "w": 23.865, "h": 15.405},
             "b": {"x": 148.0, "y": 93.838, "w": 18.0, "h": 12.324},
             "c": {"x": 246.5, "y": 95.3785, "w": 13.5, "h": 9.243}}},
    "Four items ranked by `pop`: the first class takes rank 0 (bold, 1.5 × 10 px), the second "
    "ends at ceil(50 % × 4) = 2 and takes rank 1 (1.2 ×), the last the rest (0.9 ×). The offset "
    "(0.5 em) and the padding (0.15 em) follow each label's font size: the label of a starts at "
    "40 + 2 (mark) + 7.5, of b at 140 + 2 + 6, of c at 240 + 2 + 4.5; 'Aa' is 1.2 em wide "
    "(regular) and 0.727 em high (the ink from the top of A to the bottom of a), plus twice the "
    "padding.")

CASES["font-class-shrink-floor"] = case(
    "the shrink step ends at min_font_size, in em of the size before a smaller font class",
    {"canvas": {"width": 51, "height": 60, "padding": 0}, "defaults": {"font": {"size": 10}},
     "degrade": ["shrink:0.85", "omit"], "placement": {"models": ["adjacent"], "position_order": ["right"]},
     "priority": {"font_classes": [{"first": 1, "scale": 1}, {"scale": 0.9}]},
     "items": [pt("a", 10, 15, "Abcdefghij", priority=2), pt("b", 10, 45, "Abcdefghij", priority=1)]},
    {"placed": 2, "font": {"a": {"size": 7, "class": 0}, "b": {"size": 7, "class": 1}}},
    "The text fits the canvas at 7 px, not at 7.225 px (0.85² of 10 px). The next factor would "
    "pass min_font_size (0.7em), so a, in a class of scale 1, gets the smallest size itself, "
    "0.7 × 10 px. So does b: its class (0.9) makes it 9 px, and its limit is 0.7 em of the size "
    "before the class, 7 px, not 6.3 px.")

CASES["shrink-min-font-size"] = case(
    "the shrink step makes no text smaller than min_font_size",
    {"canvas": {"width": 51, "height": 90, "padding": 0}, "defaults": {"font": {"size": 10}},
     "degrade": ["shrink:0.85", "omit"], "degrade_options": {"min_font_size": 7},
     "placement": {"models": ["adjacent"], "position_order": ["right"]},
     "items": [pt("large", 10, 15, "Abcdefghij"),
               pt("small", 10, 45, "x", label={"type": "text", "text": "Abcdefghijkl", "font": {"size": 8}}),
               pt("mixed", 10, 75, "x", label={"type": "composite", "direction": "column", "parts": [
                   {"type": "text", "text": "Abcdefghij"}, {"type": "text", "text": "2015", "font": {"size": 7}}]})]},
    {"placed": 1, "placed_ids": ["large"], "font": {"large": {"size": 7}}},
    "At 0.7225 (0.85²) the text of 10 px is still too wide, and the next factor would make it "
    "smaller than 7 px: it gets 7 px, where it fits. The one of 8 px may shrink to 7 px, too, "
    "where it is too wide, and the composite's small line is at the limit already.")

CASES["shrink-min-font-size-em"] = case(
    "min_font_size in em is a share of the size each label has",
    {"canvas": {"width": 50, "height": 60, "padding": 0}, "defaults": {"font": {"size": 10}},
     "degrade": ["shrink:0.85", "omit"], "degrade_options": {"min_font_size": "0.6em"},
     "placement": {"models": ["adjacent"], "position_order": ["right"]},
     "items": [pt("a", 10, 15, "Abcdefghijkl"),
               pt("b", 10, 45, "x", label={"type": "text", "text": "Abcdefghijklmnop", "font": {"size": 9}})]},
    {"placed": 1, "placed_ids": ["a"], "font": {"a": {"size": 6}}},
    "At 0.614 (0.85³) the text of 10 px is still too wide; at 60 % of its size, 6 px, it fits. "
    "The longer one of 9 px may shrink to 5.4 px, where it is too wide.")

# --- own mark nearest, stubs -------------------------------------------------------------
# Beta's mark overlaps Alpha's, so the label margin does not keep it from Alpha's label; above
# its mark (Alpha's only position) the label would be 0.5 px from Beta's mark but 1 px from
# its own.
NEAREST = {"canvas": {"width": 200, "height": 120}, "degrade": ["omit"],
           "placement": {"models": ["adjacent"]},
           "items": [pt("a", 100, 60, "Alpha", priority=2,
                        placement={"models": ["adjacent"], "position_order": ["top"]}),
                     pt("b", 103.5, 59.5, "Beta", priority=1,
                        placement={"models": ["adjacent"], "position_order": ["right"]})]}
CASES["own-nearest"] = case(
    "a label comes no closer to another item's mark than to its own",
    NEAREST,
    {"placed_ids": ["b"], "unplaced_ids": ["a"], "reasons": {"a": "no_feasible_candidate"},
     "own_nearest": True})
CASES["own-nearest-off"] = case(
    "without own_nearest a label may come closer to another item's mark than to its own",
    {**NEAREST, "placement": {**NEAREST["placement"], "own_nearest": False}},
    {"placed_ids": ["a"], "anchor_side": {"a": "top"}})

# Beta's mark lies 5 px right of Alpha's (1 px between them). Above its mark, Alpha's label
# would be as near to Beta's mark as to its own (1 px): a reader could take it for Beta's.
CLEAR = {"canvas": {"width": 200, "height": 120}, "degrade": ["omit"],
         "placement": {"models": ["adjacent"]},
         "items": [pt("a", 100, 60, "Alpha", priority=2, placement={"position_order": ["top", "left"]}),
                   pt("b", 105, 60, "Beta", priority=1, placement={"position_order": ["right"]})]}
CASES["own-nearest-clear"] = case(
    "without a stub a label is nearer to its own mark than to any other by its margin",
    CLEAR,
    {"placed": 2, "anchor_side": {"a": "left", "b": "right"}, "has_leader": {"a": False}, "own_nearest": True},
    "Above its mark Alpha's label is 1 px from its own mark and from Beta's, not the margin "
    "(0.2 em = 2.4 px) farther from Beta's (spec §4.4): it stands left of its mark, where "
    "Beta's mark is 6 px away.")
CASES["own-nearest-clear-stub"] = case(
    "with a stub a label may come as near to another mark as to its own",
    {**CLEAR, "placement": {"models": ["adjacent"], "stubs": "auto"},
     "items": [pt("a", 100, 60, "Alpha", priority=2, placement={"position_order": ["top"]}),
               pt("b", 106, 60, "Beta", priority=1, placement={"position_order": ["bottom"]})]},
    {"placed": 2, "anchor_side": {"a": "top", "b": "bottom"}, "stub": {"a": True, "b": True},
     "own_nearest": True},
    "Alpha may only stand above its mark and Beta below its own, where without a stub each "
    "label would be 1 px from both marks. With a stub, 0.5 em farther out, each is 7 px from "
    "both marks, and its stub, which keeps the leader clearance (0.4 em) from the other mark, "
    "says whose it is.")

# Beta's label prefers the place below and left of its mark, where its box ends at the mark's
# corner (1 px away). Alpha's point lies 5 px from the left side of that box, at its middle:
# where Alpha's own label would go. The ambiguity cost is off, so only the hard rule decides.
def side_case(ax, ay, **extra):
    return {"canvas": {"width": 300, "height": 160}, "weights": {"ambiguity": 0}, **extra,
            "items": [pt("a", ax, ay, "A", placement={"position_order": ["left"]}),
                      pt("b", 200, 70, "Luxembourg", placement={"position_order": ["bottom-left", "right"]})]}


CASES["own-nearest-side"] = case(
    "a mark beside a side of the label, where its own label would go, keeps the side margin",
    side_case(115.2, 80),
    {"placed": 2, "anchor_side": {"a": "left", "b": "right"}, "own_nearest": True},
    "Below left of its mark Beta's label is 1 px from its own mark and 5 px from Alpha's, which "
    "faces the middle of its left side: more than the margin (2.4 px) farther, but not the side "
    "margin (0.5 em = 6 px; spec §4.4). It stands right of its mark.")
CASES["own-nearest-side-margin"] = case(
    "the side margin is 2.5 times the margin",
    side_case(115.2, 80, defaults={"margin": "0.1em"}),
    {"placed": 2, "anchor_side": {"a": "left", "b": "bottom-left"}},
    "With a margin of 0.1 em the side margin is 0.25 em (3 px): Alpha's mark, 4 px farther from "
    "Beta's label than Beta's own, is far enough.")
CASES["own-nearest-side-diagonal"] = case(
    "a mark on the diagonal of the label's corner needs only the margin",
    side_case(117.26, 67.17),
    {"placed": 2, "anchor_side": {"a": "left", "b": "bottom-left"}, "own_nearest": True},
    "Alpha's point lies 5 px from the box's top left corner, on its diagonal, where no label of "
    "Alpha's would go: the margin (2.4 px) suffices, as before the side margin.")


# Alpha may only stand above its point: its label (35.892 × 15.6 px) spans x 82.054–117.946
# and y 41.4–57, 1 px from its mark. An unlabeled point (r 0.5) at (119, 50) is 0.554 px from
# that box: nearer than Alpha's own mark, so a reader could take the label for the point's.
POINTS = {"canvas": {"width": 200, "height": 120}, "degrade": ["omit"], "placement": {"models": ["adjacent"]},
          "obstacles": {"vector": [{"class": "points", "r": 0.5, "points": [[119, 50]]}]},
          "items": [pt("a", 100, 60, "Alpha", placement={"position_order": ["top"]})]}
CASES["own-nearest-points"] = case(
    "a label comes no closer to an unlabeled point than to its own mark",
    POINTS,
    {"placed": 0, "unplaced_ids": ["a"], "reasons": {"a": "no_feasible_candidate"}},
    "The point is a disc of a vector layer of class points (soft for labels): the label could "
    "cover it at a cost, but not stand nearer to it than to its own mark (spec §4.4).")
CASES["own-nearest-points-items"] = case(
    "with own_nearest items an unlabeled point may come nearer to a label than its own mark",
    {**POINTS, "placement": {**POINTS["placement"], "own_nearest": "items"}},
    {"placed_ids": ["a"], "anchor_side": {"a": "top"}})
# A field of points of radius 2.6 px every 6 px around Alpha's mark: beside every box some
# point lies or shows from under its edge, nearer than Alpha's own mark, and 134 points lie
# around the mark, a dense field. The rule does not hold for Alpha, and its label stands above
# its mark among the points (covering points at their class's cost).
FIELD = [[x, y] for x in range(40, 161, 6) for y in range(12, 109, 6) if math.hypot(x - 100, y - 60) > 4]
CASES["own-nearest-points-field"] = case(
    "in a dense field of points where no place beside the mark is nearer to it, the rule for unlabeled points does not hold",
    {**POINTS, "obstacles": {"vector": [{"class": "points", "r": 2.6, "points": FIELD}]}},
    {"placed_ids": ["a"], "anchor_side": {"a": "top"}},
    "At every one of Alpha's 8 fixed positions a point that the label does not hide is nearer to "
    "it than Alpha's mark, and more than 64 points lie around the mark: the rule could not be met "
    "anywhere beside the mark, and a leader would end among the same points (spec §4.4).")
# A point 2 px beyond the far edge of each of Alpha's 8 fixed positions (1.5 px from that
# box, within the margin of 2.4 px, but farther than Alpha's own mark at 1 px), and for the
# box above the mark the point beyond its left edge: no fixed position keeps clear by the margin.
RING = [[80.054, 49.2], [140.013, 50.08], [140.892, 60], [140.013, 69.92], [100, 80.6], [59.987, 69.92],
        [59.108, 60], [59.987, 50.08]]
CASES["own-nearest-points-slider"] = case(
    "where no fixed position keeps clear of the unlabeled points but a slider position does, the rule holds",
    {"canvas": {"width": 200, "height": 120}, "degrade": ["omit"],
     "obstacles": {"vector": [{"class": "points", "r": 0.5, "points": RING}]},
     "items": [pt("a", 100, 60, "Alpha")]},
    {"placed_ids": ["a"], "model": {"a": "slider"}},
    "Every fixed position has a point within its margin; the slider positions right of the one "
    "above the mark are more than the margin from every point. The rule holds in full for Alpha "
    "(spec §4.4), so its label takes a slider position, not the place above its mark.")
# The same ring, and 57 more points in the top left corner of the area that is counted (the
# 8 boxes, each inflated by its distance from the mark plus the margin: x 57.7–142.3, y 38–82),
# none of them within the margin of the place above the mark: 65 points, more than 64.
DENSE = [[58 + 0.3 * i, 38.3 + 0.3 * j] for i in range(19) for j in range(3)]
# The reach of Alpha's leaders (10 em = 120 px beyond the label box on every side) overlaps
# all 9 × 5 cells of 24 px of the grid of points (8 × 8 grid cells of 3 px over the canvas):
# 25,920 px², 180 em². The ring and the corner alone are 65 points there, fewer than one per
# em²; with a lattice of points 8 px apart outside the area that is counted, 363.
LATTICE = [[x, y] for x in range(4, 200, 8) for y in range(4, 120, 8) if not (54 <= x <= 146 and 34 <= y <= 86)]
CASES["own-nearest-points-cluster"] = case(
    "with more than 64 unlabeled points around the mark but few within the reach of its leaders, a slider position "
    "makes the rule hold",
    {"canvas": {"width": 200, "height": 120}, "degrade": ["omit"],
     "obstacles": {"vector": [{"class": "points", "r": 0.5, "points": [*RING, *DENSE]}]},
     "items": [pt("a", 100, 60, "Alpha")]},
    {"placed_ids": ["a"], "model": {"a": "slider"}},
    "No fixed position keeps clear by the margin, and 65 points lie around the mark, but within the "
    "reach of Alpha's leaders there are fewer than one per em²: a leader could end clear of them, "
    "the slider positions count, and the rule holds in full for Alpha (spec §4.4).")
CASES["own-nearest-points-dense"] = case(
    "with more than 64 unlabeled points around the mark and more than one per em² within the reach of its leaders, "
    "a slider position does not make the rule hold",
    {"canvas": {"width": 200, "height": 120}, "degrade": ["omit"],
     "obstacles": {"vector": [{"class": "points", "r": 0.5, "points": [*RING, *DENSE, *LATTICE]}]},
     "items": [pt("a", 100, 60, "Alpha")]},
    {"placed_ids": ["a"], "anchor_side": {"a": "top"}, "model": {"a": "adjacent"}},
    "No fixed position keeps clear by the margin, 65 points lie around the mark and 363 within "
    "the reach of Alpha's leaders, more than one per em² of the cells it overlaps: a dense field. "
    "The slider positions are not tried, and the rule does not hold for Alpha (spec §4.4). Its "
    "label stands above its mark, 1.5 px from the point beyond its left edge.")
CASES["own-nearest-points-nearer"] = case(
    "where no position keeps clear by the margin, a label is still no nearer to a point than to its own mark",
    {"canvas": {"width": 200, "height": 120}, "degrade": ["omit"], "placement": {"models": ["adjacent"]},
     "obstacles": {"vector": [{"class": "points", "r": 0.5, "points": [[100, 39.4], *RING[1:], [119, 50]]}]},
     "items": [pt("a", 100, 60, "Alpha", placement={"position_order": ["top", "right"]})]},
    {"placed_ids": ["a"], "anchor_side": {"a": "right"}},
    "Every fixed position has a point within its margin, so the rule cannot hold with it. Right "
    "of the mark the nearest point is 1.5 px from the label and its own mark 1 px: the rule holds "
    "without the margin (spec §4.4). Above the mark the point at (119, 50) would be 0.554 px "
    "from the label, nearer than its own mark, so the label stands right of it.")
# Alpha's mark (r 5) in a band of dots of its size 1 px apart, five rows 9.5 px apart, as in a
# beeswarm: 44 points, no dense field.
SWARM = [[round(100 + 11 * k + (5.5 if row % 2 else 0), 3), 60 + dy]
         for row, dy in enumerate((-19, -9.5, 0, 9.5, 19)) for k in range(-4, 5)
         if (k, row) != (0, 2)]
CASES["own-nearest-points-leader"] = case(
    "where no place beside the mark is nearer to it than to every unlabeled point, the label takes a leader",
    {"canvas": {"width": 200, "height": 140},
     "obstacles": {"vector": [{"class": "points", "r": 5, "points": SWARM}]},
     "items": [pt("a", 100, 60, "Alpha", anchor={"type": "point", "x": 100, "y": 60,
                                                  "mark": {"shape": "circle", "r": 5}})]},
    {"placed_ids": ["a"], "model": {"a": "distant"}},
    "Beside every fixed and slider position a dot that the label does not hide is nearer to it "
    "than Alpha's mark, 1 px away: a label there could be any of them. The rule holds without "
    "the margin (spec §4.4), and the label stands on a leader above the band.")
CASES["own-nearest-points-hidden"] = case(
    "an unlabeled point entirely under a label does not compete with the label's own mark",
    {**POINTS, "obstacles": {"vector": [{"class": "points", "r": 0.5, "points": [[100, 50]]}]}},
    {"placed_ids": ["a"], "anchor_side": {"a": "top"}},
    "The point lies inside the label box above Alpha's mark: the label hides it (at the cost of "
    "its class) rather than stand nearer to it than to its own mark.")
CASES["own-nearest-points-beside-a-line"] = case(
    "an unlabeled point in the label box beside a shorter line is not hidden",
    {**POINTS, "obstacles": {"vector": [{"class": "points", "r": 1, "points": [[82, 48]]}]},
     "items": [pt("a", 100, 60, "Alpha Beta\nC", placement={"position_order": ["top", "right"]})]},
    {"placed_ids": ["a"], "anchor_side": {"a": "right"}},
    "Above Alpha's mark the point would lie in the label box, left of the short second line: it "
    "stays in view, and a reader would take the label for its label (spec §4.4).")

# The marks of less important items that a label may cover (lower_items soft) compete with its
# own mark unless it hides them entirely. The hub's label right of its mark spans x 63–90.288
# and y 43.58–56.42, 1 px from its mark; the minor item's mark (r 2 at (93.5, 50)) is 1.212 px
# from that box, not the margin (0.2 em = 2.4 px) farther than the hub's own.
BESIDE = {"canvas": {"width": 200, "height": 80}, "degrade": ["omit"], "placement": {"models": ["adjacent"]},
          "avoid": {"label": {"lower_items": 2.0}},
          "items": [pt("hub", 60, 50, "Hub", priority=2.0, placement={"position_order": ["right"]}),
                    pt("minor", 93.5, 50, "Minor", priority=1.0, placement={"position_order": ["right"]})]}
CASES["own-nearest-lower"] = case(
    "a label is clearly nearer to its own mark than to the mark of a less important item beside it",
    BESIDE,
    {"placed_ids": ["minor"], "unplaced_ids": ["hub"], "reasons": {"hub": "no_feasible_candidate"},
     "own_nearest": True},
    "In its only position the hub's label could be the minor item's, whose own label stands "
    "right of its mark (spec §4.4).")
CASES["own-nearest-lower-off"] = case(
    "without own_nearest a label may stand beside the mark of a less important item",
    {**BESIDE, "placement": {**BESIDE["placement"], "own_nearest": False}},
    {"placed": 2, "anchor_side": {"hub": "right", "minor": "right"}})
# The minor item's mark (r 12 at (85, 50)) is too large for the hub's label to hide: the label
# would lie partly on it.
PARTLY = {"canvas": {"width": 200, "height": 80}, "placement": ONE_SLOT, "degrade": ["omit"],
          "avoid": {"label": {"lower_items": 2.0}},
          "items": [pt("hub", 60, 50, "Hub", priority=2.0),
                    {**pt("minor", 85, 50, "Minor", priority=1.0, placement={"position_order": ["top"]}),
                     "anchor": {"type": "point", "x": 85, "y": 50, "mark": {"shape": "circle", "r": 12}}}]}
CASES["own-nearest-lower-partly"] = case(
    "a label hides the mark of a less important item entirely or keeps clear of it",
    PARTLY,
    {"placed": 1, "placed_ids": ["minor"], "unplaced_ids": ["hub"], "reasons": {"hub": "no_feasible_candidate"}},
    "The hub's only position covers part of the minor item's mark, which would show beside the "
    "label: a reader could take the label for that mark's (spec §4.4).")
CASES["own-nearest-lower-partly-off"] = case(
    "without own_nearest a label may lie partly on the mark of a less important item, which stays unlabeled",
    {**PARTLY, "placement": {**ONE_SLOT, "own_nearest": False}},
    {"placed": 1, "placed_ids": ["hub"], "unplaced_ids": ["minor"], "reasons": {"minor": "omitted_by_priority"}})
# Two marks at one point: the label of either names the spot (the margin is capped by the
# distance between the marks), whichever is more important.
CASES["own-nearest-lower-coincident"] = case(
    "the label of one of two coincident marks may stand beside the other, less important one",
    {"canvas": {"width": 200, "height": 80}, "degrade": ["omit"], "placement": {"models": ["adjacent"]},
     "avoid": {"label": {"lower_items": 2.0}},
     "items": [pt("hub", 100, 40, "Hub", priority=2.0, placement={"position_order": ["right"]}),
               pt("minor", 100, 40, "Minor", priority=1.0, placement={"position_order": ["left"]})]},
    {"placed": 2, "anchor_side": {"hub": "right", "minor": "left"}, "own_nearest": True})
# The marks of 90 minor items every 6 px around the hub's mark: none of the hub's 8 fixed
# positions hides or keeps clear of all of them, so the rule does not hold for the hub, and
# its label stands above its mark among them (covering marks at the cost of lower_items).
MINOR_FIELD = [(x, y) for x in range(64, 137, 6) for y in range(42, 79, 6) if math.hypot(x - 100, y - 60) > 4]
CASES["own-nearest-lower-field"] = case(
    "among minor marks where no place beside the mark is clear, the rule for less important marks does not hold",
    {"canvas": {"width": 200, "height": 120}, "degrade": ["omit"], "placement": {"models": ["adjacent"]},
     "avoid": {"label": {"lower_items": 2.0}}, "priority": {"budget": {"max_labels": 1}},
     "items": [pt("hub", 100, 60, "Hub", priority=2.0, placement={"position_order": ["top"]})]
     + [{**pt(f"m{k}", x, y, "m", priority=1.0),
         "anchor": {"type": "point", "x": x, "y": y, "mark": {"shape": "circle", "r": 0.5}}}
        for k, (x, y) in enumerate(MINOR_FIELD)]},
    {"placed": 1, "placed_ids": ["hub"], "anchor_side": {"hub": "top"}},
    "Every one of the hub's 8 fixed positions has a minor mark within its margin that it does "
    "not hide: the rule could not be met anywhere beside the mark (spec §4.4), and the hub "
    "keeps the place its priority gives it.")
# A crowd of 36 marks on a spiral, the innermost the most important, with the avoidance of the
# `map` preset for labels: the rule holds for the items with a clear place beside their mark
# and not for the others. The parity fixture of this case holds the mix, which TypeScript
# must reproduce.
CASES["own-nearest-lower-crowd"] = case(
    "in a crowd, labels hide or keep clear of the marks of less important items where a place beside their mark can",
    {"canvas": {"width": 320, "height": 240},
     "placement": {"models": ["adjacent", "slider"]},
     "avoid": {"label": {"lower_items": 10}}, "output": {"include": ["explanations"]},
     "items": [pt(f"m{k}", round(160 + 9.5 * math.sqrt(k) * math.sin(2.4 * k), 2),
                  round(120 + 9.5 * math.sqrt(k) * math.cos(2.4 * k), 2),
                  ["Ash", "Birch", "Cedar", "Elm", "Fir", "Hazel", "Oak", "Pine", "Yew"][k % 9],
                  priority=36 - k)
               for k in range(36)]},
    {"placed_min": 18})

# Alpha may only stand right of its point; Beta's point, 16 px below it, comes within the
# stub reach (0.75 em = 9 px) of that place: Alpha stands 0.5 em farther right, joined to its
# mark by a horizontal stub to the middle of its left side, and Beta's mark is still farther
# from it than Alpha's. Gamma's point has no other mark near: its label touches its mark.
STUBS = {"canvas": {"width": 240, "height": 160}, "placement": {"stubs": "auto"},
         "items": [pt("a", 100, 100, "Alpha", priority=3,
                      placement={"models": ["adjacent"], "position_order": ["right"]}),
                   pt("b", 100, 116, "Beta", priority=2), pt("g", 60, 40, "Gamma", priority=1)]}
CASES["stubs-near-other-marks"] = case(
    "a label that another mark comes near stands farther out with a stub; others touch their mark",
    STUBS,
    {"placed": 3, "anchor_side": {"a": "right"}, "model": {"a": "adjacent", "g": "adjacent"},
     "has_leader": {"a": True, "g": False}, "stub": {"a": True}, "own_nearest": True,
     "box": {"a": {"x": 109, "y": 92.2, "w": 35.892, "h": 15.6, "tol": 0.01}}},
    "Without the stub Alpha's box would start at x = 103 (mark radius 2, offset 1); with it "
    "the box starts 6 px (0.5 em) farther right, and the stub runs from 1.5 px outside the "
    "mark to (109, 100).")
CASES["stubs-not-nearer"] = case(
    "no stub where the label would come nearer to another mark than to its own",
    {**STUBS, "items": [STUBS["items"][0], pt("b", 120, 116, "Beta", priority=2), STUBS["items"][2]]},
    {"placed": 3, "anchor_side": {"a": "right"}, "has_leader": {"a": False}, "own_nearest": True,
     "box": {"a": {"x": 103, "y": 92.2, "w": 35.892, "h": 15.6, "tol": 0.01}}},
    "Beta's mark is 6.2 px below the middle of Alpha's label: 0.5 em farther right it would "
    "still be 6.2 px away, nearer than Alpha's own mark (7 px), so Alpha keeps its place "
    "against its mark, without a stub.")

# Alpha may stand right of its point or above it; Beta's point, 17 px below and 4 px right of
# Alpha's, comes within the stub reach (0.75 em = 9 px) of the right position but is no
# nearer to it than 0.5 em more than Alpha's own mark (no ambiguity cost).
CROWD = {"canvas": {"width": 240, "height": 160}, "placement": {"stubs": "auto"},
         "items": [pt("a", 100, 100, "Alpha", priority=2,
                      placement={"models": ["adjacent"], "position_order": ["right", "top"]}),
                   pt("b", 104, 117, "Beta", priority=1, placement={"position_order": ["bottom"]})]}
CASES["stubs-crowd"] = case(
    "with stubs, a crowded label without a stub costs as much as a leader",
    CROWD,
    {"anchor_side": {"a": "top"}, "has_leader": {"a": False}},
    "Right of its point Alpha's label would be crowded: plain it costs the distance term "
    "(0.025) and `w_leader` (1), with a stub (centered on its left side, 0.5 em farther out) "
    "0.29. Above its point, clear of Beta's mark, it costs 0.1 (the second position): it "
    "goes there (spec §6.9).")
CASES["stubs-crowd-off"] = case(
    "without stubs, a crowded position costs nothing extra",
    {**CROWD, "placement": {"stubs": "off"}},
    {"anchor_side": {"a": "right"}, "has_leader": {"a": False}},
    "The problem of `stubs-crowd` without stubs: the right position (0.025) is cheaper "
    "than the top one (0.1).")

# --- label spacing -----------------------------------------------------------------------
# Two labels right of points 16 px apart: their boxes, 12.288 px high, are 3.712 px apart,
# more than the margin (0.2 em = 2.4 px) but less than the spacing (0.4 em = 4.8 px).
SPACED = {"canvas": {"width": 240, "height": 160}, "degrade": ["omit"],
          "placement": {"models": ["adjacent"], "position_order": ["right"]},
          "items": [pt("a", 100, 100, "Ham", priority=2), pt("b", 100, 116, "Ham", priority=1)]}
CASES["label-spacing"] = case(
    "labels keep their spacing from each other, more than their margin from other marks",
    SPACED,
    {"placed_ids": ["a"], "unplaced_ids": ["b"], "reasons": {"b": "omitted_by_priority"}},
    "b's only position is 3.712 px from a's label: less than the spacing of 0.4 em "
    "(spec §4.4), so b goes without a label.")
CASES["label-spacing-twice-margin"] = case(
    "the spacing is twice the margin",
    {**SPACED, "defaults": {"margin": "0.1em"}},
    {"placed": 2},
    "With a margin of 0.1 em the spacing is 0.2 em (2.4 px): b's label, 3.712 px from a's, "
    "keeps it.")

# Alpha's cheapest leader points down and right and passes Beta's dot on the way.
def passing(y, **extra):
    return {"canvas": {"width": 240, "height": 120}, "degrade": ["omit"], **extra,
            "placement": {"models": ["distant"], "min_distance": "4em", "max_distance": "4em"},
            "items": [pt("a", 40, 60, "Alpha", placement={"position_order": ["right"]}),
                      pt("b", 64, y, "B", placement={"models": ["adjacent"]})]}


CASES["leader-clearance"] = case(
    "a leader keeps 0.4 em from other marks",
    passing(64),
    {"placed": 2, "box": {"a": {"x": 87.58, "y": 24.692, "w": 35.892, "h": 15.6, "tol": 0.01}}},
    "The leader down would pass 3.49 px from Beta's dot, less than 0.4 em (4.8 px, spec §7): "
    "the label goes up instead.")
CASES["leader-clearance-small-margin"] = case(
    "without a margin, leaders still keep 0.4 em from other marks",
    passing(64, defaults={"margin": 0}),
    {"placed": 2, "box": {"a": {"x": 87.58, "y": 24.692, "w": 35.892, "h": 15.6, "tol": 0.01}}},
    "The clearance is no share of the margin (spec §7).")
CASES["leader-clearance-large-margin"] = case(
    "with a larger margin, leaders need no more space",
    passing(62, defaults={"margin": "0.5em"}),
    {"placed": 2, "box": {"a": {"x": 87.58, "y": 79.708, "w": 35.892, "h": 15.6, "tol": 0.01}}},
    "The leader down passes 5.34 px from Beta's dot: enough (4.8 px), whatever the margin (6 px).")

# Small marks of every shape in a crowd (the concave L is pushed in, spec §4.5): the parity
# fixture of this case holds every stub of the Rust core, which TypeScript must reproduce.
# The innermost 20 points of a spiral of 32: distances to ellipses are slow to compute, and
# the solve stays well within the time guard (3 × the budget, ADR solver/time-budget) on a busy machine.
STUB_MARKS = [{"shape": "polygon", "relative": True,
               "points": [[-5, -5], [5, -5], [5, 0], [0, 0], [0, 5], [-5, 5]]},
              {"shape": "rect", "w": 8, "h": 6}, {"shape": "ellipse", "rx": 5, "ry": 3, "rotation": 30},
              {"shape": "circle", "r": 3}]
CASES["stubs-mark-shapes"] = case(
    "stubs from marks of every shape in a crowd keep the guarantees",
    {"canvas": {"width": 320, "height": 240},
     "placement": {"stubs": "auto", "models": ["adjacent", "slider", "distant"]},
     "items": [pt(f"m{k}", round(160 + 70 * math.sin(2.4 * k) * (k / 32) ** 0.5, 2),
                  round(120 + 55 * math.cos(2.4 * k) * (k / 32) ** 0.5, 2),
                  ["Ash", "Birch", "Cedar", "Elm", "Fir", "Hazel", "Oak", "Pine", "Yew"][k % 9],
                  priority=20 - k)
               for k in range(20)]},
    {"placed_min": 12, "own_nearest": True})
for k, it in enumerate(CASES["stubs-mark-shapes"]["problem"]["items"]):
    it["anchor"]["mark"] = STUB_MARKS[k % 4]

# --- warm starts -------------------------------------------------------------------------
CASES["warm-start-follows-anchor"] = case(
    "a previous box that comes with its anchor moves with the item",
    {"canvas": {"width": 240, "height": 160},
     "items": [pt("a", 150, 100, "Alpha")],
     "warm_start": {"placements": [
         {"id": "a", "placed": True, "anchor": [100, 80],
          "box": {"x": 104, "y": 72.2, "w": 35.892, "h": 15.6}}]}},
    {"placed": 1, "anchor_side": {"a": "right"}, "model": {"a": "slider"},
     "box": {"a": {"x": 154, "y": 92.2, "w": 35.892, "h": 15.6, "tol": 0.01}}},
    "The previous result placed Alpha right of its point at (100, 80); the point is now at "
    "(150, 100), and the box moves by the same (50, 20): it stays right of the point (top "
    "would be first otherwise). Without the shift the old box, 50 px away, would be "
    "kept as a distant label.")

CASES["warm-start-group"] = case(
    "the label of a group stays where it was: its warm start refers to the middle of the group",
    {"canvas": {"width": 400, "height": 240},
     "items": [pt("a", 180, 100, "Pair", group="g"), pt("b", 220, 130, "Pair", group="g"),
               pt("c", 60, 60, "Pair of two", group="h"), pt("d", 100, 60, "Pair of two", group="h")],
     "warm_start": {"placements": [
         {"id": "a", "placed": True, "anchor": [200.0, 115.0], "box": {"x": 167.178, "y": 84.434, "w": 25.644, "h": 12.564}},
         {"id": "c", "placed": True, "anchor": [70.0, 57.0], "box": {"x": 16.051, "y": 41.098, "w": 64.296, "h": 12.9}}]}},
    {"placed": 2, "reasons": {"b": "grouped", "d": "grouped"},
     "box": {"a": {"x": 167.178, "y": 84.434, "w": 25.644, "h": 12.564, "tol": 0.01},
             "c": {"x": 26.051, "y": 44.098, "w": 64.296, "h": 12.9, "tol": 0.01}}},
    "a and c represent their groups. The first group is where it was, the second has moved by "
    "(10, 3): its label moves along, not by the distance of c to the middle of the group.")

CASES["warm-start-group-leaders"] = case(
    "the label of a group that came on leaders keeps them, though it lies along the line of a member",
    {"canvas": {"width": 160, "height": 100},
     "items": [{"id": "ridge", "group": "g", "anchor": {"type": "line", "points": [[27, 58], [57, 75], [86, 62]]},
                "label": {"type": "text", "text": "Hawaii"}},
               pt("peak", 44, 86, "Hawaii", group="g")],
     "warm_start": {"placements": [
         {"id": "ridge", "placed": True, "model": "distant",
          "box": {"x": 29.122, "y": 45.29, "w": 41.58, "h": 12.564},
          "leaders": [{"points": [[55.825, 70.834], [55.825, 57.854]], "style": "straight", "member": "ridge"},
                      {"points": [[44, 82.5], [44, 57.854]], "style": "straight", "member": "peak"}]}]}},
    {"placed": 1, "model": {"ridge": "distant"}, "has_leader": {"ridge": True},
     "box": {"ridge": {"x": 29.122, "y": 45.29, "w": 41.58, "h": 12.564, "tol": 0.001}}},
    "The box is where a label above the line would be, too. Without its leaders the label would not "
    "say any more that it names the peak as well (spec §6.7).")

CASES["warm-start-line-nearest"] = case(
    "a thin label above a line stays above it, though it is almost on the line",
    {"canvas": {"width": 200, "height": 60}, "placement": {"offset": 0},
     "items": [{"id": "a", "anchor": {"type": "line", "points": [[20, 30], [180, 30]]},
                "label": {"type": "box", "width": 30, "height": 3, "padding": 0}}],
     "warm_start": {"placements": [{"id": "a", "placed": True, "box": {"x": 80, "y": 27, "w": 30, "h": 3}}]}},
    {"placed": 1, "model": {"a": "internal"}, "anchor_side": {"a": "top"},
     "box": {"a": {"x": 80, "y": 27, "w": 30, "h": 3, "tol": 0.001}}},
    "The box is 1.5 px from its place on the line, which a warm start would accept, and at its place "
    "above the line: the nearest place that the item has counts (spec §6.5a).")

CASES["warm-start-degraded"] = case(
    "a label shrunk in the previous solve keeps its box instead of running the ladder again",
    {"canvas": {"width": 240, "height": 180},
     "placement": {"models": ["adjacent", "slider"]},
     "degrade": ["alternatives", "wrap", "distant", "distant:2", "shrink:0.85", "omit"],
     "obstacles": {"vector": [{"class": "walls", "rects": [
         [60, 60, 34, 80], [94, 60, 24, 28], [94, 112, 60, 28], [138, 88, 16, 24]]}]},
     "avoid": {"label": {"walls": "hard"}, "leader": {"walls": "hard"}},
     "items": [pt("a", 100, 100, "Alpha")],
     "warm_start": {"placements": [
         {"id": "a", "placed": True, "anchor": [100, 100],
          "box": {"x": 104, "y": 93.37, "w": 30.508, "h": 13.26}}]}},
    {"placed": 1, "anchor_side": {"a": "right"}, "model": {"a": "slider"},
     "font": {"a": {"size": 10.2}},
     "box": {"a": {"x": 104, "y": 93.37, "w": 30.508, "h": 13.26, "tol": 0.01}}},
    "Walls (hard for labels and leaders) leave a pocket around the point: the full-size "
    "label fits nowhere next to it, the label shrunk to 0.85 (the box in warm_start) fits "
    "on its right. An opening in the top wall lets the ladder's distant step place the "
    "full-size label with a leader, but the previous, shrunk box is still free and is "
    "kept (ADR motion/warm-starts). The ladder has a shrink step, as no level's has.")

CASES["warm-start-nudge"] = case(
    "a previous box that an obstacle now clips slides along the mark instead of jumping",
    {"canvas": {"width": 200, "height": 140},
     "obstacles": {"vector": [{"class": "blocker", "rects": [[70, 50, 12.554, 20]]}]},
     "avoid": {"label": {"blocker": "hard"}},
     "items": [pt("a", 100, 80, "Alpha")],
     "warm_start": {"placements": [
         {"id": "a", "placed": True, "anchor": [100, 80],
          "box": {"x": 82.054, "y": 61.4, "w": 35.892, "h": 15.6}}]}},
    {"placed": 1, "anchor_side": {"a": "top"}, "model": {"a": "slider"},
     "box": {"a": {"x": 82.654, "y": 61.4, "w": 35.892, "h": 15.6, "tol": 0.01}}},
    "The previous result placed Alpha above its point; a hard obstacle now covers the "
    "box's left 0.5 px. The box slides 0.05 em (0.6 px, the smallest nudge) to the right "
    "along the top of the mark; the nearest slider candidate would be 4.1 px away.")

CASES["warm-start-grown-mark"] = case(
    "a previous box that the grown mark now touches moves off the mark, not along it",
    {"canvas": {"width": 200, "height": 60}, "placement": {"offset": 0},
     "items": [{"id": "a", "anchor": {"type": "point", "x": 60, "y": 30, "mark": {"shape": "circle", "r": 4.3}},
                "label": {"type": "box", "width": 40, "height": 12, "padding": 0}}],
     "warm_start": {"placements": [
         {"id": "a", "placed": True, "anchor": [60, 30], "box": {"x": 64, "y": 22, "w": 40, "h": 12}}]}},
    {"placed": 1, "anchor_side": {"a": "right"}, "model": {"a": "slider"},
     "box": {"a": {"x": 64.3, "y": 22, "w": 40, "h": 12, "tol": 0.001}}},
    "The label stood 2 px off the middle, right of a mark of radius 4. The first nudge is the nearest "
    "point of the slider path, 0.3 px away; the next ones are 0.6 px along it (spec §6.7).")

CASES["warm-start-keeps-leader"] = case(
    "a previous leadered label keeps its leader, moved with the anchor",
    {"canvas": {"width": 240, "height": 180},
     "placement": {"models": ["adjacent", "slider", "distant"]},
     "leaders": {"style": "angles"},
     "obstacles": {"vector": [{"class": "walls", "rects": [
         [90, 70, 60, 24], [90, 106, 60, 24], [90, 94, 24, 12], [126, 94, 24, 12]]}]},
     "avoid": {"label": {"walls": "hard"}, "leader": {"walls": "ignore"}},
     "items": [pt("a", 120, 100, "Alpha")],
     "warm_start": {"placements": [
         {"id": "a", "placed": True, "anchor": [110, 95],
          "box": {"x": 147.83, "y": 41.57, "w": 35.892, "h": 15.6},
          "leader": {"points": [[112.475, 92.525], [147.83, 57.17]], "style": "angles",
                     "port": [147.83, 57.17]}}]}},
    {"placed": 1, "model": {"a": "distant"}, "has_leader": {"a": True},
     "box": {"a": {"x": 157.83, "y": 46.57, "w": 35.892, "h": 15.6, "tol": 0.01}}},
    "Walls that labels may not overlap (leaders may cross them) surround the point, so "
    "its label needs a leader. The previous result had a 50 px leader at 45°, between "
    "the distant rings (44 and 70 px from the leader start); the point moved by (10, 5) "
    "and the label keeps that leader, moved by the same: the box is the previous one "
    "moved, which no ring candidate reproduces.")

CASES["raster-background"] = case(
    "raster background ink is avoided",
    {"problem_file": "../problems/raster-ink.json"},
    {"placed": 1})

# a black 10 × 12 raster at scale 0.1: canvas x 0–100, the full height
BLACK_STRIP = {"rgba": {"width": 10, "height": 12, "data": base64.b64encode(bytes([0, 0, 0, 255]) * 120).decode()},
               "scale": 0.1}

CASES["hard-class-raster-and-vector"] = case(
    "a class that comes from a raster and from vectors is hard beyond the canvas too",
    {"canvas": {"width": 300, "height": 120, "allow_outside": True},
     "placement": {"position_order": ["top"]}, "degrade": ["omit"],
     "avoid": {"label": {"wall": "hard"}, "leader": {"wall": "hard"}},
     "obstacles": {"raster": {**BLACK_STRIP, "mode": "classmap", "classmap": {"#000000": "wall"}},
                   "vector": [{"class": "wall", "rects": [[0, -17, 300, 4]]}]},
     "items": [pt("label", 160, -3, "Alpha", placement={"models": ["adjacent"]}),
               pt("leader", 240, -3, "Beta", placement={"models": ["distant"]})]},
    {"placed": 0, "reasons": {"label": "no_feasible_candidate", "leader": "no_feasible_candidate"}},
    "The wall above the canvas is a vector, where the grid with the raster's share of the class ends. "
    "The one label would stand on it, the other's leader would cross it.")

CASES["classes-of-an-image"] = case(
    "an image has no points and no texts, only ink",
    {"canvas": {"width": 300, "height": 120}, "obstacles": {"raster": BLACK_STRIP},
     "avoid": {"label": {"points": "hard", "ink": "hard", "text": "ignore"}, "leader": {"text": 3}},
     "items": [pt("a", 200, 60, "Alpha")]},
    {"placed": 1, "warnings": [{"pointer": "/avoid/label/points", "code": "unknown_class"},
                               {"pointer": "/avoid/leader/text", "code": "unknown_class"}]})

CASES["grid-many-classes"] = case(
    "the grids of many classes have fewer cells each",
    {"canvas": {"width": 4000, "height": 3000}, "avoid": {"label": {"c0": "hard"}},
     "obstacles": {"raster": {**BLACK_STRIP, "mode": "classmap", "scale": 0.004, "unmatched": "ignore",
                              "classmap": {f"#{i:06x}": f"c{i}" for i in range(80)}}},
     "items": [pt("a", 2510, 2000, "Alpha")]},
    {"placed": 1, "box": {"a": {"x": 2512, "y": 1992, "w": 35, "h": 16, "tol": 9}}},
    "With 80 classes a grid has at most 800 000 cells, whether or not a pixel has the class. The black "
    "strip ends at x = 2500; the cells are larger than with a single class.")

CASES["shrink-needs-a-text"] = case(
    "the shrink steps leave a label without a text as it is",
    {"canvas": {"width": 60, "height": 60}, "degrade": ["shrink:0.7", "omit"],
     "degrade_options": {"min_font_size": 8},
     "items": [pt("box", 30, 30, "x", label={"type": "box", "width": 70, "height": 24})]},
    {"placed": 0, "reasons": {"box": "no_feasible_candidate"}},
    "Shrunk to 0.7 the box would fit on the canvas.")

FONT = "data:font/ttf;base64," + base64.b64encode((ROOT / "conformance/text/fonts/synthetic-kern.ttf").read_bytes()).decode()
CASES["font-families"] = case(
    "a font file belongs to its family",
    {"canvas": {"width": 300, "height": 60}, "defaults": {"font": {"family": "Main", "file": FONT}},
     "items": [pt(id_, 50 + 65 * k, 30, "AVA", label={"type": "text", "text": "AVA", "font": font}) for k, (id_, font) in enumerate({
         "main": {}, "same": {"family": "main", "weight": 700}, "other": {"family": "Other"}, "named": {"family": "Named", "file": FONT}}.items())]},
    {"placed": 4, "font": {"main": {"family": "Main"}, "same": {"family": "Main"}, "other": {"family": "Other"}, "named": {"family": "Named"}},
     "warnings": [{"pointer": "/items/2/label/font/family", "code": "unknown_font"}]},
    "Other is not measured with the file of Main, and no label takes the family of another.")

CASES["font-style"] = case(
    "an italic text says so in the result",
    {"canvas": {"width": 300, "height": 60}, "defaults": {"font": {"style": "italic"}},
     "items": [pt("river", 40, 30, "Rhine"),
               pt("town", 130, 30, "x", label={"type": "text", "text": "Basel", "font": {"style": "normal"}}),
               pt("parts", 210, 30, "x", label={"type": "composite", "parts": [
                   {"type": "text", "text": "Lek"}, {"type": "text", "text": "62 km", "font": {"style": "normal"}}]})]},
    {"placed": 3, "font": {"river": {"style": "italic"}, "town": {"style": None}}},
    "Whoever draws the labels from the result alone needs it. The bundled font has no italic and "
    "measures the text upright.")

CASES["font-file-ink"] = case(
    "the box of a text in a font file fits its letters, as with the bundled font",
    {"canvas": {"width": 300, "height": 60}, "defaults": {"font": {"family": "Main", "file": FONT, "size": 20}, "padding": 0},
     "items": [pt("capitals", 60, 30, "AVA"), pt("descender", 160, 30, "ay"), pt("low", 240, 30, "a")]},
    {"placed": 3, "box": {"capitals": {"x": 63, "y": 23, "w": 73.9, "h": 14}, "descender": {"x": 163, "y": 22.3, "w": 37.6, "h": 15.4},
                          "low": {"x": 243, "y": 24.5, "w": 19.6, "h": 11}}},
    "The outlines reach from 0 to 0.7 em in the capitals, from −0.01 to 0.54 em in the a and down "
    "to −0.23 em in the y; the font's ascent and descent together are more than 1 em.")

CASES["prefix-window"] = case(
    "a point out of the window does not end the prefix",
    {"canvas": {"width": 200, "height": 100, "overscan": 0}, "priority": {"omission": "prefix"},
     "items": [pt("out", 100, -300, "Alpha", priority=3), pt("in", 100, 50, "Beta")]},
    {"placed_ids": ["in"], "reasons": {"out": "outside"}})

CASES["contrast-border"] = case(
    "a label does not straddle the edge between a black raster and the white canvas",
    {"canvas": {"width": 300, "height": 120}, "obstacles": {"raster": BLACK_STRIP},
     "items": [pt("a", 100, 60, "Border")]},
    {"placed": 1, "anchor_side": {"a": "right"}, "inside_canvas": True},
    "The point lies on the raster's right edge. The first position (top) would be half on "
    "black, half on white (contrast cost 0.5 per em² of the box); the right position lies "
    "on the white canvas only.")

CASES["contrast-off"] = case(
    "without the contrast weight the label takes the first position across the edge",
    {"canvas": {"width": 300, "height": 120}, "obstacles": {"raster": BLACK_STRIP},
     "weights": {"contrast": 0}, "items": [pt("a", 100, 60, "Border")]},
    {"placed": 1, "anchor_side": {"a": "top"}})

CASES["contrast-canvas-background"] = case(
    "a black canvas behind a black raster is no contrast border",
    {"canvas": {"width": 300, "height": 120, "background": "#000000"}, "obstacles": {"raster": BLACK_STRIP},
     "items": [pt("a", 100, 60, "Border")]},
    {"placed": 1, "anchor_side": {"a": "top"}})

# --- regions (spec §4.8) ------------------------------------------------------------------
# two regions side by side, open space below them
WEST_EAST = {"vector": [{"region": "west", "rects": [[0, 0, 150, 80]]},
                        {"region": "east", "rects": [[150, 0, 150, 80]]}]}

CASES["regions-stay-home"] = case(
    "a label next to a border stays in its item's region",
    {"canvas": {"width": 300, "height": 120}, "obstacles": WEST_EAST, "items": [pt("a", 146, 40, "Border")]},
    {"placed": 1, "anchor_side": {"a": "left"}, "inside_canvas": True},
    "The point lies in the west, 4 px from the border. Top and bottom would straddle the border "
    "(straddle cost), right lies in the east (foreign cost); left lies in the west only.")

CASES["regions-off"] = case(
    "with regions off the label takes the first position across the border",
    {"canvas": {"width": 300, "height": 120}, "obstacles": WEST_EAST,
     "placement": {"regions": "off"}, "items": [pt("a", 146, 40, "Border")]},
    {"placed": 1, "anchor_side": {"a": "top"}})

CASES["regions-item-home"] = case(
    "an item's home region by name: the label goes into it",
    {"canvas": {"width": 300, "height": 120}, "obstacles": WEST_EAST,
     "items": [pt("a", 146, 40, "Border", region="east")]},
    {"placed": 1, "anchor_side": {"a": "right"}})

CASES["regions-unknown-home"] = case(
    "an item's home region that no region has: a warning, and the home is the region at its anchor",
    {"canvas": {"width": 300, "height": 120}, "obstacles": WEST_EAST,
     "items": [pt("a", 146, 40, "Border", region="north")]},
    {"placed": 1, "anchor_side": {"a": "left"}},
    "The result warns (unknown_region at /items/0/region); the label stays in the west, as in "
    "regions-stay-home.")

# a strip too narrow for its name between two regions, open space below (or none); the open
# space is within the default leader reach (4 em) of the strip's pole
STRIP = {"vector": [{"region": "west", "rects": [[0, 0, 140, 80]]},
                    {"region": "east", "rects": [[160, 0, 140, 80]]},
                    {"region": "each", "rects": [[140, 0, 20, 80]]}]}
STRIP_ITEM = {"id": "s", "anchor": {"type": "area", "polygon": [[140, 0], [160, 0], [160, 80], [140, 80]]},
              "label": {"type": "text", "text": "Stripland"}}

CASES["regions-area-to-open"] = case(
    "an area's name that fits only in other regions goes out on a leader into open space",
    {"canvas": {"width": 300, "height": 160}, "obstacles": STRIP, "items": [STRIP_ITEM]},
    {"placed": 1, "model": {"s": "distant"}, "has_leader": {"s": True}},
    "Over the edge of the strip the name would lie more than a quarter in the west or the east; "
    "the ladder's distant step finds open space below the regions.")

CASES["regions-area-omitted"] = case(
    "an area's name that fits only in other regions is left out rather than misplaced",
    {"canvas": {"width": 300, "height": 80}, "obstacles": STRIP, "items": [STRIP_ITEM]},
    {"placed": 0, "reasons": {"s": "no_feasible_candidate"}})

CASES["regions-tiny-home"] = case(
    "an area smaller than a grid cell has its own region as its home, not the one around it",
    {"canvas": {"width": 300, "height": 160},
     "obstacles": {"vector": [{"region": "big", "rects": [[0, 0, 300, 80]]}, {"region": "tiny", "rects": [[149, 39, 2, 2]]}]},
     "items": [{"id": "t", "anchor": {"type": "area", "polygon": [[149, 39], [151, 39], [151, 41], [149, 41]]},
                "label": {"type": "text", "text": "Tinyland"}}]},
    {"placed": 1, "model": {"t": "distant"}, "has_leader": {"t": True}},
    "No grid cell has its centre in the 2 px of the tiny region, so the cells there are the big one's. "
    "The home is found in the regions themselves (spec §4.8): the name goes out into open space.")

CASES["regions-soft"] = case(
    "with soft regions an area's name may lie in another region",
    {"canvas": {"width": 300, "height": 120}, "obstacles": STRIP, "placement": {"regions": "soft"},
     "items": [STRIP_ITEM]},
    {"placed": 1})

# the strip between two regions that reach the bottom edge, and a round bay of open space
# within the leader reach of the strip's dot that no ring position of the dot meets
BAY = {"vector": [{"region": "west", "rects": [[0, 0, 140, 200]]},
                  {"region": "east", "rects": [[160, 0, 140, 200]]},
                  {"region": "each", "rects": [[140, 0, 20, 200]]},
                  {"region": "open", "circles": [[172, 134, 22]]}]}
BAY_ITEM = {"id": "s", "anchor": {"type": "area", "polygon": [[140, 0], [160, 0], [160, 200], [140, 200]]},
            "label": {"type": "text", "text": "Stripland"}}

CASES["regions-turned-label"] = case(
    "a turned label inside a slanted region is not taken for one in the regions beside it",
    {"canvas": {"width": 300, "height": 200},
     "obstacles": {"vector": [{"region": "land", "rects": [[0, 0, 300, 200]]},
                              {"region": "fjord", "polygons": [_slab(150, 100, 220, 26, 45)]}]},
     "items": [_area("fjord", _slab(150, 100, 220, 26, 45), "Long Fjord")]},
    {"placed": 1, "model": {"fjord": "internal"}, "rotation": {"fjord": 45}, "has_leader": {"fjord": False}},
    "The bounding box of the turned label reaches far into the land on both sides; the label itself, "
    "which the boxes of its cover stand for (spec §6.5), hardly does.")

CASES["regions-coast"] = case(
    "over the edge of its area a name may reach into open space, but not into another region",
    {"canvas": {"width": 300, "height": 200},
     "obstacles": {"vector": [{"region": "coast", "rects": [[130, 40, 40, 120]]},
                              {"region": "inland", "rects": [[170, 40, 130, 120]]}]},
     "items": [_named("coast", _rect(130, 40, 40, 120))]},
    {"placed": 1, "model": {"coast": "adjacent"}, "dot": {"coast": False}, "has_leader": {"coast": False},
     "box": {"coast": {"x": 105, "y": 89, "w": 60, "h": 14, "tol": 0.01}}},
    OUTSIDE + " It lies on the coast and the sea to its left. The straddle cost counts these two as one "
    "region, so the name does not leave the coast for the sea.")

CASES["regions-seed-open-space"] = case(
    "free-space seeds: on a region map an area's name finds the open space that no ring position meets",
    {"canvas": {"width": 300, "height": 200}, "obstacles": BAY, "items": [BAY_ITEM]},
    {"placed": 1, "model": {"s": "distant"}, "has_leader": {"s": True},
     "box": {"s": {"x": 145.212, "y": 125.7, "w": 54.576, "h": 15.6, "tol": 0.001}}},
    "placement.free_space_seeds is auto: the problem has a region map, so the distance transform is "
    "computed with every region as occupied (spec §4.7). Its maximum is the middle of the bay, and the "
    "name is centred there, on a leader from the strip's pole. Every ring position (spec §6.4) lies "
    "more than a quarter in the west or the east.")

# walls all over the canvas but for a gap of 60 x 60 px within the leader reach of the point,
# which no ring position of the point meets
GAP = {"vector": [{"class": "walls", "rects": [[0, 0, 300, 108], [0, 168, 300, 32], [0, 108, 112, 60],
                                               [172, 108, 128, 60]]}]}

CASES["free-space-seeds-true"] = case(
    "free-space seeds for every problem: a label finds the gap in a hard class that no ring position meets",
    {"canvas": {"width": 300, "height": 200}, "obstacles": GAP, "avoid": {"label": {"walls": "hard"}},
     "placement": {"free_space_seeds": True}, "items": [pt("a", 150, 100, "Stripland")]},
    {"placed": 1, "model": {"a": "distant"}, "has_leader": {"a": True},
     "box": {"a": {"x": 115.212, "y": 131.7, "w": 54.576, "h": 15.6, "tol": 0.001}}},
    "The distance transform of the walls has its maximum in the middle of the gap (spec §4.7); the "
    "label is centred on that seed.")

CASES["regions-svg"] = case(
    "the paths of an SVG background are regions, the rest open space",
    {"canvas": {"width": 300, "height": 120},
     "obstacles": {"svg": {"source": '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="120">'
                                     '<rect width="300" height="120" fill="#cde"/>'
                                     '<path d="M0 0 H150 V80 H0 Z" fill="#eda"/>'
                                     '<path d="M150 0 H300 V80 H150 Z" fill="#ade"/></svg>',
                           "classes": [{"selector": "*", "class": "ignore"}], "regions": "path"}},
     "items": [pt("a", 154, 40, "Border")]},
    {"placed": 1, "anchor_side": {"a": "right"}, "inside_canvas": True},
    "The point lies in the eastern path, 4 px from the western one: the label goes right.")

CASES["transform-rect-obstacle"] = case(
    "transform maps both corners of a rect obstacle: its width and height scale with it",
    {"canvas": {"width": 400, "height": 300}, "transform": [2, 0, 0, 2, 200, 100],
     "placement": ONE_SLOT, "degrade": ["omit"],
     "obstacles": {"vector": [{"class": "blocker",
                               "rects": [[-20, -3, 25, 6], [-20, 47, 12, 6]]}]},
     "avoid": {"label": {"blocker": "hard"}},
     "items": [pt("reached", 0, 0, "Alpha"), pt("clear", 0, 50, "Alpha")]},
    {"placed_ids": ["clear"], "unplaced_ids": ["reached"],
     "reasons": {"reached": "no_feasible_candidate"}},
    comment="Both labels start right of x = 200 (canvas). The first rect spans x 160..210 "
            "when its width is scaled (160..185 if it were not) and blocks its label; the "
            "second spans 160..184 and does not.")

CASES["y-up-transform"] = case(
    "y-up input coordinates",
    {"problem_file": "../problems/y-up-transform.json"},
    {"placed_min": 9, "inside_canvas": True})

CASES["many-points"] = case(
    "200 labels over dense points (deterministic)",
    {"problem_file": "../problems/many-points.json"},
    {"placed_min": 190})

CASES["region"] = case(
    "labels stay inside canvas.region",
    {"problem_file": "../problems/region.json"},
    {"placed_min": 9})

# --- windows (canvas.overscan, spec §2.3) --------------------------------------------------
WINDOW = {"width": 160, "height": 100, "overscan": 40}
WINDOW_ABOUT = ("The canvas is a window on a larger drawing: with canvas.overscan, labels are placed as if "
                "the drawing went on beyond its edges.")

CASES["window-crosses-edge"] = case(
    "window: a label next to the canvas edge keeps its first position and crosses the edge",
    {"canvas": WINDOW, "items": [pt("r", 150, 50, "RightEdge"), pt("t", 80, 3, "TopEdge")]},
    {"placed": 2, "anchor_side": {"r": "top", "t": "top"}, "model": {"r": "adjacent", "t": "adjacent"},
     "box": {"r": {"x": 119.256, "y": 31.4, "w": 61.488, "h": 15.6, "tol": 0.01},
             "t": {"x": 53.864, "y": -15.6, "w": 52.272, "h": 15.6, "tol": 0.01}}},
    WINDOW_ABOUT + " Without the overscan, r would go to the left and t below (case canvas-edge).")

CASES["window-overscan-item"] = case(
    "window: the label of an item beyond the canvas takes its place, and labels in view keep off it",
    {"canvas": WINDOW,
     "items": [pt("out", 190, 50, "Outside", priority=2, placement={"position_order": ["left"]}),
               pt("in", 130, 50, "Inside", priority=1, placement={"position_order": ["right", "left"]})]},
    {"placed": 2, "anchor_side": {"out": "left", "in": "left"}, "model": {"out": "adjacent", "in": "adjacent"}},
    WINDOW_ABOUT + " out is 30 px beyond the right edge; its label reaches into the canvas, where in's first "
    "position (right) would cover it.")

CASES["window-obstacle-beyond-edge"] = case(
    "window: an obstacle is avoided beyond the canvas edge as well",
    {"canvas": WINDOW, "obstacles": {"vector": [{"class": "wall", "rects": [[162, 20, 40, 26]]}]},
     "avoid": {"label": {"wall": "hard"}}, "items": [pt("r", 150, 50, "RightEdge")]},
    {"placed": 1, "anchor_side": {"r": "bottom"}},
    WINDOW_ABOUT + " The wall lies beyond the right edge; the top position would cross the edge into it.")

CASES["window-region"] = case(
    "window: labels stay inside canvas.region, the bounds of the whole drawing, and may cross the canvas edge",
    {"canvas": {"width": 160, "height": 100, "overscan": 60, "region": [-50, 0, 260, 100], "padding": 4},
     "items": [pt("c", 155, 80, "Crossing"), pt("e", 205, 30, "EdgeOfDrawing"), pt("top", 60, 3, "TopOfDrawing")]},
    {"placed": 3, "anchor_side": {"c": "top", "e": "left", "top": "bottom"},
     "box": {"c": {"x": 128.726, "y": 61.676, "w": 52.548, "h": 15.324, "tol": 0.01}}},
    WINDOW_ABOUT + " The drawing is 260 px wide and begins 50 px left of the canvas: c crosses the canvas edge, "
    "e and top keep 4 px inside the drawing's right and top edges.")

CASES["window-area"] = case(
    "window: the label of an area comes into view with the middle of the area",
    {"canvas": WINDOW,
     "items": [_area("a", [[120, 10], [190, 10], [190, 35], [900, 35], [900, 65], [190, 65], [190, 90], [120, 90]],
                     "Area")]},
    {"placed": 1, "model": {"a": "internal"},
     "box": {"a": {"x": 141.821, "y": 43.526, "w": 29.484, "h": 12.324, "tol": 0.01}}},
    WINDOW_ABOUT + " The middle of the area (155, 50), where it has most room, lies in the working extent: "
    "the label stands there, across the right edge of the canvas.")

CASES["window-area-large"] = case(
    "window: an area whose middle lies far beyond the view is labeled in view",
    {"canvas": WINDOW,
     "items": [_area("a", [[-300, -400], [4000, -200], [4200, 2600], [-500, 2400]], "Area")]},
    {"placed": 1, "model": {"a": "internal"},
     "box": {"a": {"x": 65.258, "y": 43.838, "w": 29.484, "h": 12.324, "tol": 0.01}}},
    WINDOW_ABOUT + " The places are those of the area's part in view (spec §6.5): the work does not grow "
    "with the area.")

CASES["window-area-near-view"] = case(
    "window: where the middle of the view is taken, the label of a large area goes beside it",
    {"canvas": WINDOW, "obstacles": {"vector": [{"class": "wall", "rects": [[20, 20, 120, 60]]}]},
     "avoid": {"label": {"wall": "hard"}},
     "items": [_area("a", [[-900, -700], [1060, -700], [1060, 800], [-900, 800]], "Area")]},
    {"placed": 1, "model": {"a": "internal"},
     "box": {"a": {"x": 70.916, "y": -3.028, "w": 29.484, "h": 12.324, "tol": 0.01}}},
    WINDOW_ABOUT + " The middle of the area is the middle of the view, under the wall; the label takes the "
    "place of the grid nearest to it, above the wall.")

CASES["window-area-turned"] = case(
    "window: a slanted area through the view has its turned label on its part in view",
    {"canvas": WINDOW, "items": [_area("fjord", _slab(420, 220, 1400, 26, 30), "Long Fjord")]},
    {"placed": 1, "model": {"fjord": "internal"}, "rotation": {"fjord": 28.899},
     "box": {"fjord": {"x": 67.967, "y": 27.354, "w": 63.744, "h": 15.6, "tol": 0.01}}},
    WINDOW_ABOUT + " A 1400 × 26 px strip at 30° through the view; its middle lies beyond the overscan. The "
    "label goes along the main axis of the part in view, whose ends the view cuts aslant.")

CASES["window-line-out-of-sight"] = case(
    "window: the name of a street gets a place in view again when a pan has carried it out of sight",
    {"canvas": WINDOW, "items": [_sized("street", [[-400, 50], [400, 50]])],
     "warm_start": {"pin": True, "placements": [{"id": "street", "placed": True, "box": {"x": -65, "y": 34.5, "w": 60, "h": 14}}]}},
    {"placed": 1, "box": {"street": {"x": 50, "y": 34.5, "w": 60, "h": 14, "tol": 0.01}}},
    WINDOW_ABOUT + " The pinned label ends 5 px left of the canvas, while the street crosses all of it "
    "(spec §6.7).")

CASES["window-area-beside"] = case(
    "window: a long narrow area whose pole is far beyond the view is named in the view",
    {"canvas": WINDOW, "items": [_named("strait", _rect(-900, 60, 1060, 8), placement={"rotation": 0})]},
    {"placed": 1, "model": {"strait": "adjacent"}, "dot": {"strait": False}, "has_leader": {"strait": False},
     "box": {"strait": {"x": 50, "y": 57, "w": 60, "h": 14, "tol": 0.01}}},
    WINDOW_ABOUT + " The pole of the area is at (-370, 64). Its label goes over the edge of the area's part "
    "in the canvas, at the middle of that part.")

CASES["window-marks-only"] = case(
    "window: a point beyond the working extent is a mark only, and labels keep off it",
    {"canvas": WINDOW, "items": [pt("near", 185, 50, "NearEdge"), pt("far", 205, 40, "Far")]},
    {"placed_ids": ["near"], "unplaced_ids": ["far"], "reasons": {"far": "outside"},
     "anchor_side": {"near": "bottom"}},
    WINDOW_ABOUT + " The working extent ends at x = 200. far lies beyond it: it gets no label, and its mark "
    "is where near's first position (top) would be. When the view moves on and far comes in, near's "
    "label is not in its way.")

CASES["window-label-still-shows"] = case(
    "window: a point beyond the working extent keeps the label that still reaches into the canvas",
    {"canvas": WINDOW,
     "items": [pt("far", 215, 50, "Far", label={"type": "text", "text": "Far", "width": 70, "height": 14, "padding": 0})],
     "warm_start": {"pin": True, "placements": [{"id": "far", "placed": True, "box": {"x": 142, "y": 43, "w": 70, "h": 14}}]}},
    {"placed": 1, "anchor_side": {"far": "left"}, "box": {"far": {"x": 142, "y": 43, "w": 70, "h": 14, "tol": 0.001}}},
    WINDOW_ABOUT + " far lies 15 px beyond the working extent, and would be a mark only (case "
    "window-marks-only); its label of the previous solve begins 18 px inside the canvas, so it stays.")

# --- pinned labels (warm_start.pin, spec §10.1) ---------------------------------------------
PIN_ABOUT = ("With warm_start.pin every label keeps its warm-start box, moved with its anchor, where the hard "
             "rules still allow it, whatever its priority; the solve only adds labels around the pinned ones.")
ALPHA_BOX = {"x": 82.054, "y": 41.4, "w": 35.892, "h": 15.6}  # "Alpha" above (100, 60)


def pinned(*entries):
    return {"pin": True, "placements": [{"id": i, "placed": True, "box": box, "anchor": anchor}
                                         for i, box, anchor in entries]}


CASES["pin-keeps-box"] = case(
    "pin: a label keeps its box, moved with its anchor, and a newcomer takes a place beside it",
    {"canvas": {"width": 300, "height": 120},
     "items": [pt("a", 140, 70, "Alpha", priority=1), pt("b", 164, 54, "Beta", priority=2)],
     "warm_start": pinned(("a", ALPHA_BOX, [100, 60]))},
    {"placed": 2, "anchor_side": {"a": "top", "b": "right"},
     "box": {"a": {"x": 122.054, "y": 51.4, "w": 35.892, "h": 15.6, "tol": 0.001}}},
    PIN_ABOUT + " The view moved by (40, 10) since a was labeled above its point; b is new.")

CASES["pin-outranks-priority"] = case(
    "pin: a more important newcomer waits for a pinned label in its way",
    {"canvas": {"width": 300, "height": 120}, "degrade": ["omit"], "output": {"include": ["explanations"]},
     "items": [pt("a", 100, 60, "Alpha", priority=1),
               pt("b", 100, 30, "Beta", priority=2, placement={"position_order": ["bottom"]})],
     "warm_start": pinned(("a", ALPHA_BOX, [100, 60]))},
    {"placed_ids": ["a"], "unplaced_ids": ["b"], "reasons": {"b": "omitted_by_priority"},
     "priority_inversions": 1, "box": {"a": {**ALPHA_BOX, "tol": 0.001}}},
    PIN_ABOUT + " b may only stand below its point, where a's label is. Without the pin, b takes that "
    "place first and a moves to the right.")

CASES["pin-keep-with"] = case(
    "pin: the labels of a keep_with set are pinned together",
    {"canvas": {"width": 300, "height": 120}, "degrade": ["omit"],
     "items": [pt("a", 100, 60, "Alpha", priority=1, keep_with="pair"),
               pt("b", 100, 30, "Beta", priority=2, placement={"position_order": ["bottom"]}),
               pt("c", 220, 60, "Gamma", priority=1, keep_with="pair")],
     "warm_start": pinned(("a", ALPHA_BOX, [100, 60]),
                          ("c", {"x": 148.76, "y": 53.796, "w": 48.24, "h": 12.408}, [200, 60]))},
    {"placed_ids": ["a", "c"], "unplaced_ids": ["b"], "priority_inversions": 1,
     "box": {"a": {**ALPHA_BOX, "tol": 0.001}, "c": {"x": 168.76, "y": 53.796, "w": 48.24, "h": 12.408, "tol": 0.001}}},
    PIN_ABOUT + " As pin-outranks-priority: b waits for a, although a is in a set with c.")

CASES["pin-curved-leader"] = case(
    "pin: a label on a leader of any style keeps its box and the leader",
    {"canvas": {"width": 240, "height": 180}, "placement": {"models": ["distant"]},
     "leaders": {"style": "curved", "port": "side-center"},
     "items": [pt("a", 110, 100, "Alpha")],
     "warm_start": {"pin": True, "placements": [
         {"id": "a", "placed": True, "anchor": [100, 100], "model": "distant",
          "box": {"x": 48.905, "y": 76.997, "w": 35.892, "h": 15.6},
          "leader": {"points": [[96.853, 98.468], [84.797, 92.597]], "style": "curved", "port": [84.797, 92.597],
                     "curve": [[96.853, 98.468], [90.825, 95.532], [84.797, 92.597]]}}]}},
    {"placed": 1, "model": {"a": "distant"}, "has_leader": {"a": True},
     "box": {"a": {"x": 58.905, "y": 76.997, "w": 35.892, "h": 15.6, "tol": 0.001}}},
    PIN_ABOUT + " The leader comes with the box, moved like it: its curve cannot be told from the box.")

CASES["pin-boundary-column"] = case(
    "pin: boundary labels stay in their margin and follow their anchors along it",
    {"canvas": {"width": 260, "height": 120},
     "placement": {"models": ["boundary"], "boundary": {"sides": ["left"]}},
     "items": [pt("a", 130, 48, "Alpha"), pt("b", 150, 68, "Beta"), pt("c", 140, 92, "Gamma")],
     "warm_start": {"pin": True, "placements": [
         {"id": i, "placed": True, "anchor": [x, y], "model": "boundary",
          "box": {"x": 56.24 - w, "y": y - h / 2, "w": w, "h": h},
          "leader": {"points": [[x - 3.5, y], [56.24, y]], "style": "straight", "port": [56.24, y]}}
         for i, x, y, w, h in (("a", 110, 40, 35.892, 15.6), ("b", 130, 60, 29.232, 12.288), ("c", 120, 84, 48.24, 12.408))]}},
    {"placed": 3, "model": {"a": "boundary", "b": "boundary", "c": "boundary"},
     "box": {"a": {"x": 20.348, "y": 40.2, "w": 35.892, "h": 15.6, "tol": 0.001},
             "b": {"x": 27.008, "y": 61.856, "w": 29.232, "h": 12.288, "tol": 0.001},
             "c": {"x": 8, "y": 85.796, "w": 48.24, "h": 12.408, "tol": 0.001}}},
    PIN_ABOUT + " The view moved by (20, 8): the labels of a column move by the 8 px along their "
    "margin, not by the 20 px away from it, and their leaders grow.")

CASES["pin-boundary-round"] = case(
    "pin: a round label wider than high stays in its margin",
    {"canvas": {"width": 200, "height": 120},
     "placement": {"models": ["boundary"], "boundary": {"sides": ["right"]}},
     "items": [{"id": "a", "anchor": {"type": "point", "x": 60, "y": 40},
                "label": {"type": "icon", "width": 40, "height": 12, "shape": "circle"}}],
     "warm_start": {"pin": True, "placements": [
         {"id": "a", "placed": True, "anchor": [60, 40], "model": "boundary",
          "box": {"x": 148.4, "y": 60, "w": 43.6, "h": 15.6},
          "leader": {"points": [[63.32, 41.11], [162.4, 67.8]], "style": "straight", "port": [162.4, 67.8]}}]}},
    {"placed": 1, "model": {"a": "boundary"},
     "box": {"a": {"x": 148.4, "y": 60, "w": 43.6, "h": 15.6, "tol": 0.001}}},
    PIN_ABOUT + " The leader ends on the disc in the middle of the box, 14 px from the left side of the box "
    "and 7.8 px from the top and the bottom, and still belongs to the column on the right.")

CASES["pin-yield"] = case(
    "pin yield: a pinned label gives way to a more important item that has no other place",
    {"canvas": {"width": 300, "height": 120}, "degrade": ["omit"],
     "items": [pt("a", 100, 60, "Alpha", priority=1),
               pt("b", 100, 30, "Beta", priority=2, placement={"position_order": ["bottom"]}),
               pt("c", 220, 60, "Gamma", priority=1)],
     "warm_start": {"pin": "yield", "placements": [
         {"id": "a", "placed": True, "box": ALPHA_BOX, "anchor": [100, 60]},
         {"id": "c", "placed": True, "box": {"x": 148.76, "y": 53.796, "w": 48.24, "h": 12.408}, "anchor": [200, 60]}]}},
    {"placed": 3, "anchor_side": {"a": "right", "b": "bottom", "c": "left"},
     "box": {"c": {"x": 168.76, "y": 53.796, "w": 48.24, "h": 12.408, "tol": 0.001}}},
    PIN_ABOUT + " The items of pin-outranks-priority, and a third. With pin: yield, as after a zoom, the "
    "pinned label of the less important a leaves the only place b has to b; a is placed again, "
    "to the right. c, in nobody's way, keeps its box. With pin: true b would wait (pin-outranks-priority).")

CASES["pin-yield-required"] = case(
    "pin yield: a required label gives way to a more important required item",
    {"canvas": {"width": 300, "height": 120}, "degrade": ["omit"],
     "items": [pt("a", 100, 60, "Alpha", priority=1, required=True),
               pt("b", 100, 30, "Beta", priority=2, required=True, placement={"position_order": ["bottom"]})],
     "warm_start": {"pin": "yield", "placements": [
         {"id": "a", "placed": True, "box": ALPHA_BOX, "anchor": [100, 60]}]}},
    {"placed": 2, "anchor_side": {"a": "right", "b": "bottom"}},
    PIN_ABOUT + " As pin-yield, both items required: that ranks them above the others, not above each other.")

PAIR_ABOUT = (" As in pin-yield, b comes new and can only stand where a's label is. But a and c are a keep_with "
              "set: a's label takes that of c along, and the two are tried again together. ")
CASES["pin-yield-set"] = case(
    "pin yield: a keep_with set that loses a place is placed again as a whole",
    {"canvas": {"width": 300, "height": 120}, "degrade": ["omit"],
     "items": [pt("a", 100, 60, "Alpha", priority=1, keep_with="pair"),
               pt("b", 100, 30, "Beta", priority=2, placement={"position_order": ["bottom"]}),
               pt("c", 220, 60, "Gamma", priority=1, keep_with="pair"),
               pt("d", 220, 100, "Delta", priority=1)],
     "warm_start": {"pin": "yield", "placements": [
         {"id": "a", "placed": True, "box": ALPHA_BOX, "anchor": [100, 60]},
         {"id": "c", "placed": True, "box": {"x": 195.88, "y": 41.4, "w": 48.24, "h": 15.6}, "anchor": [220, 60]},
         {"id": "d", "placed": True, "box": {"x": 223, "y": 93.58, "w": 33.288, "h": 12.84}, "anchor": [220, 100]}]}},
    {"placed": 4, "anchor_side": {"a": "right", "b": "bottom", "c": "top"}},
    PIN_ABOUT + PAIR_ABOUT + "a finds a place to the right of its point.")

CASES["pin-yield-set-omitted"] = case(
    "pin yield: a keep_with set of which one member loses its only place loses all its labels",
    {"canvas": {"width": 300, "height": 120}, "degrade": ["omit"],
     "items": [pt("a", 100, 60, "Alpha", priority=1, keep_with="pair", placement={"position_order": ["top"]}),
               pt("b", 100, 30, "Beta", priority=2, placement={"position_order": ["bottom"]}),
               pt("c", 220, 60, "Gamma", priority=1, keep_with="pair")],
     "warm_start": {"pin": "yield", "placements": [
         {"id": "a", "placed": True, "box": ALPHA_BOX, "anchor": [100, 60]},
         {"id": "c", "placed": True, "box": {"x": 195.88, "y": 41.4, "w": 48.24, "h": 15.6}, "anchor": [220, 60]}]}},
    {"placed_ids": ["b"], "unplaced_ids": ["a", "c"], "reasons": {"a": "omitted_by_priority", "c": "keep_with"}},
    PIN_ABOUT + PAIR_ABOUT + "a may only stand above its point, so neither gets a label, though c's place is free.")


def _box(id_, x, y, width, priority, **extra):
    """A point with a label of `width` × 14 px."""
    return {"id": id_, "anchor": {"type": "point", "x": x, "y": y},
            "label": {"type": "box", "width": width, "height": 14, "padding": 0}, "priority": priority, **extra}


CASES["pin-yield-set-jointly"] = case(
    "pin yield: a keep_with set finds its places together where the cheapest of one leaves none to the other",
    {"canvas": {"width": 160, "height": 80},
     "items": [_box("a", 60, 60, 40, 4),
               _box("b", 50, 14, 15, 3, keep_with="pair"),
               _box("c", 35, 40, 40, 2, keep_with="pair"),
               _box("d", 15, 64, 50, 2),
               _box("e", 50, 10, 40, 1),
               _box("f", 120, 40, 40, 0)],
     "warm_start": {"pin": "yield", "placements": [
         {"id": "a", "placed": True, "box": {"x": 46.5, "y": 45, "w": 40, "h": 14}, "anchor": [64, 62]},
         {"id": "b", "placed": True, "box": {"x": 17.5, "y": 6, "w": 15, "h": 14}, "anchor": [54, 13]},
         {"id": "e", "placed": True, "box": {"x": 75.9, "y": 17.2, "w": 40, "h": 14}, "anchor": [56, 9]}]}},
    {"placed_ids": ["a", "b", "c", "f"], "unplaced_ids": ["d", "e"]},
    PIN_ABOUT + " b and c are a keep_with set. The place that costs b least leaves none to c, so the greedy "
    "pass labels neither. The priority repair looks for their places together (spec §10.3): b keeps the one "
    "it had, and c takes one for which e's label has to go. d, as important as c, gets none: the set has "
    "the priority of b.")

CASES["pin-yield-line"] = case(
    "pin yield: a line's label that the zoom took off the line stays at its place along it",
    {"canvas": {"width": 400, "height": 300},
     "items": [_sized("river", [[-24, 214], [200, 134], [424, 214]])],
     "warm_start": {"pin": "yield", "placements": [
         {"id": "river", "placed": True, "rotation": -19.451020329818853,
          "box": {"x": 120.66, "y": 130.002, "w": 60, "h": 14}}]}},
    {"placed": 1, "model": {"river": "internal"}, "anchor_side": {"river": "top"},
     "rotation": {"river": -19.654},
     "box": {"river": {"x": 122.432, "y": 134.963, "w": 60, "h": 14, "tol": 0.01}}},
    PIN_ABOUT + " The line [[60, 190], [200, 140], [340, 190]], its label above it at zoom 1, "
    "zoomed by 1.6 about (200, 150) with the label's centre: the box is no longer beside the line "
    "(its gap grew with the scale), so it is re-seated at the point of the line nearest to its centre, "
    "above it, turned as the line runs there (spec §10.1). Placed anew it would stand 1.7 px "
    "farther along.")

CASES["pin-yield-bent-line"] = case(
    "pin yield: the label of a line that bends under it stays though the line's places are new",
    {"canvas": {"width": 400, "height": 300}, "placement": {"fallback": "none"},
     "items": [{**_sized("brook", [[150, 150], [158, 140], [162, 134], [176, 142], [188, 134], [204, 146], [254, 156]]),
                "label": {"type": "text", "text": "Brook", "width": 40, "height": 14, "padding": 0}}],
     "warm_start": {"pin": "yield", "placements": [
         {"id": "brook", "placed": True, "rotation": 14.64748566156954,
          "box": {"x": 161.6878631454941, "y": 145.27214267313803, "w": 40, "h": 14}}]}},
    {"placed": 1, "model": {"brook": "internal"}, "anchor_side": {"brook": "bottom"},
     "rotation": {"brook": 14.64748566156954},
     "box": {"brook": {"x": 161.6878631454941, "y": 145.27214267313803, "w": 40, "h": 14, "tol": 1e-6}}},
    PIN_ABOUT + " The label got its place when the line ended at (204, 146). It still lies at the line, "
    "but the line's point nearest to its centre is not the middle of the stretch it stands at, and the "
    "stretch runs in another direction a few px along the line: it bends too much for a direction "
    "known to 5° (spec §6.5a, warm start).")

CASES["pin-yield-line-near"] = case(
    "pin yield: a line's label keeps its side of the line where a little way along it there is room for it",
    {"canvas": {"width": 200, "height": 100}, "placement": {"fallback": "none"},
     "items": [{**_sized("brook", [[37, 22], [86, 40], [106, 42], [123, 54]]),
                "label": {"type": "text", "text": "Brook", "width": 34, "height": 10, "padding": 0}}],
     "warm_start": {"pin": "yield", "placements": [
         {"id": "brook", "placed": True, "rotation": 11, "box": {"x": 83, "y": 55, "w": 34, "h": 10}}]}},
    {"placed": 1, "model": {"brook": "internal"}, "anchor_side": {"brook": "bottom"}},
    PIN_ABOUT + " The zoom took the box some 15 px off the line. Below the stretch it lies at, the label "
    "would touch the line's right end, which runs down: it is re-seated a few px to the left of it, not "
    "above the line (spec §10.1).")

for _name, _pin, _was in (
        ("pin-beside-line", True, "With pin: true it once moved by 0.6 px with every solve."),
        ("pin-yield-beside-line", "yield", "With pin: yield it was once laid along the line.")):
    CASES[_name] = case(
        "pin" + (" yield" if _pin == "yield" else "") + ": the name beside the middle of a line stays there",
        {"canvas": {"width": 160, "height": 140},
         "items": [{"id": "road", "anchor": {"type": "line", "points": [[38, 75], [71, 82], [84, 99], [82, 132]]},
                    "label": {"type": "text", "text": "Ring Road", "width": 50, "height": 12, "padding": 0}}],
         "warm_start": {"pin": _pin, "placements": [
             {"id": "road", "placed": True, "model": "slider", "box": {"x": 52.3, "y": 75.23, "w": 50, "h": 12}}]}},
        {"placed": 1, "model": {"road": "slider"}, "anchor_side": {"road": "top"},
         "box": {"road": {"x": 52.3, "y": 75.23, "w": 50, "h": 12, "tol": 0.001}}},
        PIN_ABOUT + " The line has places for its name along it, but this one came as the label of a point "
        "(model slider), above the middle of the line, and stays one (spec §6.7). " + _was)

CASES["pin-not-this-label"] = case(
    "pin: a label whose placement says pin: false is placed like in a solve without the pin",
    {"canvas": {"width": 300, "height": 120}, "degrade": ["omit"],
     "items": [pt("a", 100, 60, "Alpha", priority=1),
               pt("b", 100, 30, "Beta", priority=2, placement={"position_order": ["bottom"]}),
               pt("c", 220, 60, "Gamma", priority=1)],
     "warm_start": {"pin": True, "placements": [
         {"id": "a", "placed": True, "box": ALPHA_BOX, "anchor": [100, 60], "pin": False},
         {"id": "c", "placed": True, "box": {"x": 148.76, "y": 53.796, "w": 48.24, "h": 12.408}, "anchor": [200, 60]}]}},
    {"placed": 3, "anchor_side": {"a": "right", "b": "bottom", "c": "left"},
     "box": {"c": {"x": 168.76, "y": 53.796, "w": 48.24, "h": 12.408, "tol": 0.001}}},
    PIN_ABOUT + " As in pin-outranks-priority, b may only stand below its point, where a's label was. "
    "a's placement says pin: false: a is warm-started but not pinned, b takes the place and a moves to "
    "the right. c, pinned, keeps its box left of its point, moved by 20 px with it.")

CASES["pin-freed-label"] = case(
    "pin: a label freed from its leader takes the better place there is now, one at a good place stays",
    {"canvas": {"width": 400, "height": 160},
     "items": [pt("a", 100, 100, "Alpha"), pt("b", 200, 100, "Beta"), pt("c", 300, 100, "Gamma")],
     "warm_start": {"pin": True, "placements": [
         {"id": "a", "placed": True, "box": {"x": 60, "y": 30, "w": 35.892, "h": 15.6}, "anchor": [100, 100], "pin": False},
         {"id": "b", "placed": True, "box": {"x": 167.768, "y": 93.856, "w": 29.232, "h": 12.288}, "anchor": [200, 100], "pin": False},
         {"id": "c", "placed": True, "box": {"x": 248.76, "y": 93.796, "w": 48.24, "h": 12.408}, "anchor": [300, 100]}]}},
    {"placed": 3, "model": {"a": "adjacent"}, "anchor_side": {"a": "top", "b": "left", "c": "left"},
     "box": {"b": {"x": 167.768, "y": 93.856, "w": 29.232, "h": 12.288, "tol": 0.001},
             "c": {"x": 248.76, "y": 93.796, "w": 48.24, "h": 12.408, "tol": 0.001}}},
    PIN_ABOUT + " a and b say pin: false, so each takes its cheapest place (spec §10.1). a's label was on a "
    "leader, 60 px above its point: above the point it is cheaper by more than the move costs. b's was left "
    "of its point: moving it to the first position, above, costs more than that position gains. c is pinned, "
    "so the solve has no local search, and a would keep its leader if it took its old place first.")

CASES["pin-freed-boundary"] = case(
    "pin: a freed label takes its place before an item that had none",
    {"canvas": {"width": 200, "height": 40}, "degrade": ["omit"],
     "placement": {"models": ["boundary"], "boundary": {"sides": ["right"]}},
     "items": [_box("a", 60, 14, 40, 0), _box("b", 90, 26, 40, 0)],
     "warm_start": {"pin": True, "placements": [
         {"id": "a", "placed": False},
         {"id": "b", "placed": True, "pin": False, "model": "boundary", "anchor": [90, 26],
          "box": {"x": 152, "y": 19, "w": 40, "h": 14},
          "leader": {"points": [[93.5, 26], [152, 26]], "style": "straight", "port": [152, 26]}}]}},
    {"placed_ids": ["b"], "unplaced_ids": ["a"],
     "box": {"b": {"x": 152, "y": 19, "w": 40, "h": 14, "tol": 0.001}}},
    PIN_ABOUT + " The margin has room for one label. b says pin: false and may move, but the items that "
    "had a label come first (spec §10.1): with one round of bands for both, a would take the place and b "
    "take it back in the next solve, without end.")

CASES["pin-blocked-box"] = case(
    "pin: a label whose box a hard obstacle covers now is placed like any other",
    {"canvas": {"width": 300, "height": 120}, "items": [pt("a", 100, 60, "Alpha")],
     "obstacles": {"vector": [{"class": "wall", "rects": [[80, 40, 40, 10]]}]},
     "avoid": {"label": {"wall": "hard"}}, "warm_start": pinned(("a", ALPHA_BOX, [100, 60]))},
    {"placed": 1, "anchor_side": {"a": "right"}},
    PIN_ABOUT)

CASES["pin-degraded-label"] = case(
    "pin: an abbreviated label keeps its text and its box, although the full text fits now",
    {"canvas": {"width": 300, "height": 120},
     "items": [pt("a", 150, 60, "Alphabetical",
                  label={"type": "text", "text": "Alphabetical", "alternatives": ["Alph."]})],
     "warm_start": pinned(("a", {"x": 13.812, "y": 41.4, "w": 32.376, "h": 15.6}, [30, 60]))},
    {"placed": 1, "text_lines": {"a": ["Alph."]},
     "box": {"a": {"x": 133.812, "y": 41.4, "w": 32.376, "h": 15.6, "tol": 0.001}}},
    PIN_ABOUT + " The warm-start box has the size of the alternative text, which a canvas of 60 px had "
    "forced; without the pin the label grows back to its full text.")

CASES["pin-turned-label"] = case(
    "pin: a turned label keeps its box and its rotation",
    {"canvas": {"width": 300, "height": 200},
     "items": [_area("fjord", _slab(190, 110, 220, 26, 30), "Long Fjord")],
     "warm_start": {"pin": True, "placements": [
         {"id": "fjord", "placed": True, "rotation": 30, "anchor": [150, 100],
          "box": {"x": 152.769, "y": 112.2, "w": 63.744, "h": 15.6}}]}},
    {"placed": 1, "model": {"fjord": "internal"}, "rotation": {"fjord": 30},
     "box": {"fjord": {"x": 192.769, "y": 122.2, "w": 63.744, "h": 15.6, "tol": 0.001}}},
    PIN_ABOUT + " The strip of case area-turned, moved by (40, 10) with the view. Its label was 40 px "
    "along the strip from the pole, where a fresh solve has it; with its rotation the warm start names "
    "that turned label, and it stays. Without the rotation it would be an upright box, which the strip "
    "has no room for.")

CASES["pin-regions"] = case(
    "pin: a label keeps its box, wherever the cells of the region map lie under it now",
    {"canvas": {"width": 300, "height": 80},
     "obstacles": {"vector": [{"region": "west", "rects": [[0, 0, 160, 80]]},
                              {"region": "east", "rects": [[180, 0, 120, 80]]},
                              {"region": "each", "rects": [[160, 0, 20, 80]]}]},
     "items": [{**STRIP_ITEM, "anchor": {"type": "area", "polygon": [[160, 0], [180, 0], [180, 80], [160, 80]]}}],
     "warm_start": pinned(("s", {"x": 153, "y": 32.2, "w": 54.576, "h": 15.6}, [150, 40]))},
    {"placed": 1, "anchor_side": {"s": "right"},
     "box": {"s": {"x": 173, "y": 32.2, "w": 54.576, "h": 15.6, "tol": 0.001}}},
    PIN_ABOUT + " The strip of case regions-area-omitted, moved by 20 px with the view. Its name lay "
    "in the east, more than a quarter of it; the regions class, which the cells of the region map "
    "decide, does not take the place of a pinned label. Without the pin the name is left out.")

CASES["pin-area-beside"] = case(
    "pin: an area's name keeps its box beside the outline",
    {"canvas": {"width": 300, "height": 200}, "placement": {"offset": 3}, "items": [_named("isle", _rect(140, 90, 20, 12))],
     "warm_start": pinned(("isle", {"x": 53, "y": 86, "w": 60, "h": 14}, [126, 92]))},
    {"placed": 1, "model": {"isle": "adjacent"}, "anchor_side": {"isle": "left"}, "dot": {"isle": False},
     "box": {"isle": {"x": 77, "y": 90, "w": 60, "h": 14, "tol": 0.001}}},
    PIN_ABOUT + " The area of case area-beside-outline, moved by (24, 4) with the view.")

CASES["pin-own-nearest"] = case(
    "pin: a label keeps its box although the mark of another item is nearer to it now",
    {"canvas": {"width": 300, "height": 120}, "placement": {"offset": 4},
     "items": [pt("a", 150, 60, "Alpha"), pt("b", 196, 60, "Beta")],
     "warm_start": pinned(("a", {"x": 106, "y": 52.2, "w": 35.892, "h": 15.6}, [100, 60]))},
    {"placed": 2, "box": {"a": {"x": 156, "y": 52.2, "w": 35.892, "h": 15.6, "tol": 0.001}}},
    PIN_ABOUT + " A view zoomed in: b, whose mark lay under a's label, comes out of it at the end, nearer "
    "to the label than a's mark. placement.own_nearest does not take the place of a pinned label.")

CASES["window-raster"] = case(
    "window: a raster background keeps its place on the canvas, and its borders count as without overscan",
    {"canvas": {"width": 300, "height": 120, "overscan": 30}, "obstacles": {"raster": BLACK_STRIP},
     "items": [pt("a", 100, 60, "Border"), pt("b", 310, 60, "Beyond")]},
    {"placed": 2, "anchor_side": {"a": "right", "b": "top"}},
    WINDOW_ABOUT + " As in contrast-border, a keeps off the edge between the black raster and the white "
    "canvas: the grids begin 30 px left of and above the canvas, the raster at the canvas origin.")

CASES["window"] = case(
    "window: a view of a map with items, an area and a road beyond its edges",
    {"problem_file": "../problems/window.json"},
    {"placed_min": 40})

CASES["scatter-basic"] = case(
    "scatter preset over points and a trend line",
    {"problem_file": "../problems/scatter-basic.json"},
    {"placed": 20})

CASES["coverage-minmax"] = case(
    "coverage reservation with a normalized term, ties by anchor x",
    {"problem_file": "../problems/coverage-minmax.json"},
    {"placed_min": 36})

CASES["outliers-hard"] = case(
    "hard outlier class is never covered",
    {"problem_file": "../problems/outliers-hard.json"},
    {"placed": 12})

CASES["search-restore-true-total"] = case(
    "local search keeps the best state it saw only when its total cost is lower than the walk's",
    {"canvas": {"width": 400, "height": 300}, "placement": {"models": ["adjacent", "slider", "distant"]},
     "items": [pt("p0", 205.8, 159, "Ash"), pt("p1", 203.2, 179, "Birch"), pt("p2", 189.1, 62.1, "Cedar"),
               pt("p3", 156.3, 140.7, "Elm"), pt("p4", 169.7, 105.9, "Fir"), pt("p5", 138.8, 165.7, "Hazel"),
               pt("p6", 267.4, 158.1, "Larch"), pt("p7", 192, 156.6, "Maple"), pt("p8", 189.4, 119.9, "Oak"),
               pt("p9", 216, 101.7, "Pine"), pt("p10", 219.2, 179.3, "Rowan"), pt("p11", 231.4, 214.5, "Yew"),
               pt("p12", 160, 156.3, "Alder"), pt("p13", 250.4, 155.3, "Aspen"),
               pt("p14", 163.3, 137.6, "Beech"), pt("p15", 164.9, 166.8, "Holly")]},
    {"placed": 16})


CASES["repair-pruned-candidate"] = case(
    "the priority repair tries the positions the pruning dropped",
    {"canvas": {"width": 200, "height": 160}, "degrade": ["omit"],
     "placement": {"models": ["adjacent", "slider"]},
     "obstacles": {"vector": [{"class": "walls", "rects": [[58, 95, 22, 15], [120, 95, 22, 15]]},
                              {"class": "shade", "rects": [[40, 103, 120, 50]]}]},
     "avoid": {"label": {"walls": "hard", "shade": 3}},
     "items": [pt("a", 100, 60, "Alpha", priority=2, placement={"position_order": ["bottom"]}),
               pt("h", 100, 100, "Alpha", priority=1)]},
    {"placed": 2, "anchor_side": {"a": "bottom", "h": "bottom"}, "model": {"h": "adjacent"},
     "box": {"h": {"x": 82.054, "y": 103, "w": 35.892, "h": 15.6, "tol": 0.01}}},
    "a's label stands below a, too close to h's places above h; walls (hard) take h's places "
    "left and right of it. Below h, over the soft class shade (3 per em²), its label costs "
    "about 12, so the pruning of spec §6.7 drops those places before the search. The priority "
    "repair tries them (spec §10.3): h is labeled below, where nothing more important is.")


# --- aggressiveness ----------------------------------------------------------------------
def pocket(dx, closed):
    """Hard walls around the point (100 + dx, 100): a full-size "Alpha" fits nowhere next to
    it (the label shrunk to 0.85 would fit on its right); an opening in the top wall unless closed."""
    walls = [[60 + dx, 60, 34, 80], [94 + dx, 60, 24, 28], [94 + dx, 112, 60, 28], [138 + dx, 88, 16, 24]]
    return walls + ([[118 + dx, 60, 36, 28]] if closed else [])


LEVELS = {"canvas": {"width": 400, "height": 200},
          "placement": {"models": ["adjacent", "slider"]},
          "obstacles": {"vector": [{"class": "walls", "rects": pocket(0, False) + pocket(160, True)}]},
          "avoid": {"label": {"walls": "hard"}, "leader": {"walls": "hard"}},
          "items": [pt("a", 100, 100, "Alpha"), pt("b", 260, 100, "Alpha"),
                    pt("c", 330, 30, "Ham", priority=2, placement={"position_order": ["right"]}),
                    pt("d", 330, 48, "Ham", priority=1, placement={"position_order": ["right"]}),
                    pt("e", 330, 120, "Ham", priority=2, placement={"position_order": ["right"]}),
                    pt("f", 330, 136, "Ham", priority=1, placement={"position_order": ["right"]})]}
LEVELS_ABOUT = ("a's pocket opens upwards, where a distant label fits; b's is closed, and b's label "
                "fits there only in smaller type, which no level uses. c's and d's labels, right of "
                "points 18 px apart, are 5.712 px apart: more than the label spacing of medium "
                "(0.4 em = 4.8 px), less than that of low (0.6 em = 7.2 px). e's and f's, right of "
                "points 16 px apart, are 3.712 px apart: more than the spacing of high (0.2 em = "
                "2.4 px).")


def with_level(problem, level):
    return {**problem, "placement": {**problem["placement"], "aggressiveness": level}}


CASES["aggressiveness-low"] = case(
    "aggressiveness low: no distant labels from the ladder, more room",
    with_level(LEVELS, "low"),
    {"placed_ids": ["c", "e"], "unplaced_ids": ["a", "b", "d", "f"],
     "reasons": {"a": "no_feasible_candidate", "b": "no_feasible_candidate", "d": "omitted_by_priority",
                 "f": "omitted_by_priority"}},
    LEVELS_ABOUT + " Low: the ladder has no distant step, and labels keep 0.6 em from each other "
    "(spec §2.4): only c and e are labeled.")
CASES["aggressiveness-medium"] = case(
    "aggressiveness medium (the default): distant labels from the ladder",
    LEVELS,
    {"placed_ids": ["a", "c", "d", "e", "f"], "unplaced_ids": ["b"], "reasons": {"b": "no_feasible_candidate"},
     "model": {"a": "distant", "c": "adjacent", "d": "adjacent", "e": "adjacent", "f": "distant"},
     "has_leader": {"a": True, "f": True}, "font": {"c": {"size": 12}, "d": {"size": 12}}},
    LEVELS_ABOUT + " Medium: the ladder's distant step gives a a leader, and f, too near e for "
    "0.4 em, one as well; b keeps no label.")
CASES["aggressiveness-high"] = case(
    "aggressiveness high: less room around labels, never smaller type",
    with_level(LEVELS, "high"),
    {"placed_ids": ["a", "c", "d", "e", "f"], "unplaced_ids": ["b"], "reasons": {"b": "no_feasible_candidate"},
     "model": {"a": "distant", "e": "adjacent", "f": "adjacent"}, "anchor_side": {"f": "right"},
     "font": {"e": {"size": 12}, "f": {"size": 12}}},
    LEVELS_ABOUT + " High: labels keep 0.2 em from each other, so f's label stands beside its "
    "point; b keeps no label, as no level shrinks type.")


def main():
    check = "--check" in sys.argv
    OUT.mkdir(parents=True, exist_ok=True)
    stale = False
    for name, c in sorted(CASES.items()):
        p = OUT / f"{name}.json"
        text = json.dumps(c, indent=2, ensure_ascii=False) + "\n"
        if check:
            if not p.exists() or p.read_text() != text:
                print(f"stale: {p.relative_to(ROOT)}")
                stale = True
        else:
            p.write_text(text)
    names = {f"{n}.json" for n in CASES}
    for p in OUT.glob("*.json"):
        if p.name not in names:
            print(f"{'stale' if check else 'extra'}: {p.relative_to(ROOT)}")
            stale = stale or check
    if check and stale:
        sys.exit(1)
    if not check:
        print(f"wrote {len(CASES)} cases to {OUT.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
