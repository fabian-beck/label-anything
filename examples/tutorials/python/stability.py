"""Pan and zoom maps (docs/tutorials/interactive-maps.md): re-label a map
after every pan and zoom from the previous frame, as a window on the map whose labels are
cut at the border of the view. A pan pins the labels: none moves. After a zoom they keep
their places beside their points, and give way only to more important ones."""

import json
import math
from pathlib import Path

import label_anything as la

cities = json.loads(Path("../problems/priority-cities.json").read_bytes())["items"]
world = {c["id"]: (c["anchor"]["x"], c["anchor"]["y"]) for c in cities}
pop = {c["id"]: c["attrs"]["pop"] for c in cities}
frames = []

# --8<-- [start:frames]
W, H, OVERSCAN = 480, 320, 100    # the view, and about a label's width


def view(zoom, cx, cy, reach=3 * OVERSCAN):
    """The cities in and around the view of a camera at (cx, cy)."""
    pos = {}
    for name, (x, y) in world.items():
        x, y = (x - cx) * zoom + W / 2, (y - cy) * zoom + H / 2
        if -reach <= x <= W + reach and -reach <= y <= H + reach:
            pos[name] = (x, y)
    return pos


def label(pos, zoom, cx, cy, warm_start=None, pin=False):
    # the bounds of the map in the view
    region = (W / 2 - cx * zoom, H / 2 - cy * zoom, W * zoom, H * zoom)
    return la.place(
        anchors=list(pos.values()), labels=list(pos), ids=list(pos),
        canvas=(W, H), overscan=OVERSCAN, region=region,
        font_size=14, models=["adjacent", "slider"],
        priority=[pop[name] for name in pos],
        warm_start=warm_start, pin=pin)


camera = [(1.0, 240, 160), (1.0, 252, 166), (1.3, 255, 168),
          (1.7, 258, 170), (1.7, 270, 176), (2.2, 274, 178)]
res = last_zoom = None
for zoom, cx, cy in camera:
    pos = view(zoom, cx, cy)
    pin = True if zoom == last_zoom else "yield"    # after a pan; after a zoom
    res = label(pos, zoom, cx, cy, res, pin)
    last_zoom = zoom
    f = res.stats.get("flicker") or {"moved": 0, "added": 0, "removed": 0}
    print(f"zoom {zoom}: {len(res.placed)} labels, {f['moved']} moved, "
          f"{f['added']} added, {f['removed']} removed")
# --8<-- [end:frames]
    frames.append((pos, res))


def offsets(pos, res):
    return {p.id: (p.box.cx - pos[p.id][0], p.box.cy - pos[p.id][1]) for p in res.placed}


def movement(frames):
    """Mean change of label offsets (box center - anchor) between consecutive frames, px."""
    d = []
    for (pa, ra), (pb, rb) in zip(frames, frames[1:]):
        oa, ob = offsets(pa, ra), offsets(pb, rb)
        d += [math.dist(oa[i], ob[i]) for i in oa.keys() & ob.keys()]
    return sum(d) / len(d)


# zooming in only adds labels
nested = 0
for (pa, ra), (pb, rb) in zip(frames[1:], frames[2:]):     # the steps after the first pan
    # (a city that left the overscan is a mark only: reason "outside")
    still_labeled = {p.id for p in ra.placed if p.id in pb and rb[p.id].reason != "outside"}
    nested += still_labeled <= {p.id for p in rb.placed}   # labels only get added when zooming in
print(f"{nested} of {len(frames) - 2} steps nest")

cold = []
for zoom, cx, cy in camera:
    pos = view(zoom, cx, cy)
    cold.append((pos, label(pos, zoom, cx, cy)))
warm_move, cold_move = movement(frames), movement(cold)
print(f"mean label movement per frame: {warm_move:.1f} px warm-started, {cold_move:.1f} px without")
# a label on a leader may come back to its point when a zoom makes room; of the labels
# beside their points, few move
beside = 0
for (pa, ra), (pb, rb) in zip(frames, frames[1:]):
    oa, ob = offsets(pa, ra), offsets(pb, rb)
    beside += sum(p.leader is None and p.id in ob and math.dist(oa[p.id], ob[p.id]) > 1e-6 for p in ra.placed)
print(f"of the labels beside their points, {beside} moved")


# the edge of the view
def in_view(box):
    return box.x < W and box.y < H and box.x1 > 0 and box.y1 > 0


def pan(solve, reach):
    """A pan to the right in 8 steps of 6 px: how often a label in view changes its place
    beside its point, and how often it goes while its place is still in view."""
    prev, moved, gone, seen = None, 0, 0, 0
    for step in range(9):
        cx = 240 + 6 * step
        pos = view(1.6, cx, 170, reach)
        res = solve(pos, cx, prev and prev[1])
        if prev:
            old_pos, old = prev
            now = {q.id: q for q in res.placements}
            for p in old.placed:
                if p.id not in pos or not in_view(p.box):
                    continue
                seen += 1
                q = now.get(p.id)
                if q is None or not q.placed:
                    gone += 1
                elif math.dist((p.box.cx - old_pos[p.id][0], p.box.cy - old_pos[p.id][1]),
                               (q.box.cx - pos[p.id][0], q.box.cy - pos[p.id][1])) > 1e-6:
                    moved += 1
        prev = (pos, res)
    return moved, gone, seen


def contained(pos, cx, warm):            # every label inside the view, only the cities in it
    ids = [i for i in pos if 0 <= pos[i][0] <= W and 0 <= pos[i][1] <= H]
    return la.place([pos[i] for i in ids], ids, ids=ids, canvas=(W, H), font_size=14,
                    priority=[pop[i] for i in ids], models=["adjacent", "slider"], warm_start=warm)


pinned = pan(lambda pos, cx, warm: label(pos, 1.6, cx, 170, warm, pin=True), 3 * OVERSCAN)
window = pan(lambda pos, cx, warm: label(pos, 1.6, cx, 170, warm), 3 * OVERSCAN)
inside = pan(contained, 3 * OVERSCAN)
for name, (moved, gone, seen) in (("pinned", pinned), ("window", window), ("contained", inside)):
    print(f"{name}: of {seen} labels in view, {moved} moved and {gone} went")

assert warm_move < cold_move, (warm_move, cold_move)
assert all(r.stats["hard_violations"] == 0 for _, r in frames)
assert all("flicker" in r.stats for _, r in frames[1:])
assert nested >= len(frames) - 3, nested
# every frame but the first is pinned; after a pan no label moved, after a zoom few
assert [bool(r.stats.get("pinned")) for _, r in frames] == [False, True, True, True, True, True]
assert all(r.stats["flicker"]["moved"] == 0 for _, r in (frames[1], frames[4]))
assert beside <= 2, beside
# while the view only pans, no label moves and none goes; kept inside the view, some do
assert pinned[:2] == (0, 0) and pinned[2] > 50, pinned
assert sum(inside[:2]) > sum(window[:2]) >= 0, (window, inside)
# and the labels of a window cross the edges of the view
assert any(in_view(p.box) and (p.box.x < 0 or p.box.y < 0 or p.box.x1 > W or p.box.y1 > H)
           for _, r in frames for p in r.placed)
print("omitted in the last frame:", [(p.id, p.reason) for p in frames[-1][1].unplaced])
print("ok")
