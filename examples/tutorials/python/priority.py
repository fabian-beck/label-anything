"""Priority and omission (docs/tutorials/priority.md): explicit priorities, terms, tiers,
coverage, keep_with, expressions, callables, the omission modes, and the explanations of
every omitted label. 40 cities in a small canvas: not every name fits."""

# --8<-- [start:data]
import json
from pathlib import Path
import label_anything as la

problem = json.loads(Path("../problems/priority-cities.json").read_bytes())
cities = problem["items"]
anchors = [(c["anchor"]["x"], c["anchor"]["y"]) for c in cities]
names = [c["label"]["text"] for c in cities]
attrs = [c["attrs"] for c in cities]
# e.g. {"pop": 54222, "region": "North", "capital": True}

common = dict(ids=names, attrs=attrs, canvas=(480, 320), font_size=14,
              models=["adjacent", "slider"], degrade=["omit"])
# --8<-- [end:data]

# --8<-- [start:explicit]
population = [a["pop"] for a in attrs]
res = la.place(anchors, names, priority=population, **common)
print(res)    # <Result placed=34/40 hard_violations=0 omitted=6>
# --8<-- [end:explicit]
pop = {n: a["pop"] for n, a in zip(names, attrs)}
assert res.stats["placed"] < len(cities) and res.stats["priority_inversions"] == 0, res

# --8<-- [start:explain]
res = la.place(anchors, names, priority=population,
               include="explanations", **common)
for p in res.unplaced:
    print(p.id, p.reason, p.blocking, *p.blocked_by)
# --8<-- [end:explain]
for p in res.unplaced:   # blocked by more important labels, or too close to other cities everywhere
    assert (p.reason == "omitted_by_priority" and p.blocked_by
            or p.reason == "no_feasible_candidate" and p.blocking == ("items",)), p
assert res["Linsted"].blocked_by == ("Kelsted", "Dorsted", "Berau", "Roslin"), res["Linsted"]
assert res.omission_order == sorted((p.id for p in res.unplaced), key=lambda i: pop[i])

# --8<-- [start:terms]
priority = (la.Priority.expr("log1p(attrs.pop)", normalize="minmax")
            + 0.5 * la.Priority.outlierness()
            - 0.2 * la.Priority.label_size())
res = la.place(anchors, names, priority=priority, **common)
# --8<-- [end:terms]
assert res.stats["priority_inversions"] == 0 and res.placed[0].priority["terms"], res.placed[0].priority

# --8<-- [start:tiers]
res = la.place(anchors, names, priority=la.Priority.attr("pop"),
               tiers=[("attrs.capital == true", 1)], **common)
# --8<-- [end:tiers]
assert all(p.placed for p in res if p.priority["tier"] == 1)

# --8<-- [start:coverage]
res = la.place(anchors, names, priority=la.Priority.attr("pop"),
               coverage=("attrs.region", 2), **common)
# --8<-- [end:coverage]
by_region = {}
for p, a in zip(res.placements, attrs):
    by_region.setdefault(a["region"], []).append(p.id) if p.placed else None
assert all(len(ids) >= 2 for ids in by_region.values()), by_region

# --8<-- [start:modes]
for omission in ["strict", "prefix"]:
    res = la.place(anchors, names, priority=population,
                   omission=omission, **common)
    print(omission, res.stats["placed"])
# --8<-- [end:modes]
    assert res.stats["placed"] == {"strict": 34, "prefix": 2}[omission], res   # the numbers of the tutorial
    ranks = sorted(p.priority["rank"] for p in res.placed)
    if omission == "prefix":
        assert ranks == list(range(len(ranks))), ranks            # the top of the priority order
    assert res.stats["priority_inversions"] == 0

# --8<-- [start:every]
every = {**common, "models": ["adjacent", "slider", "distant"],
         "max_distance": "8em"}
avoid = {"label": {"labels": 100, "items": 10},
         "leader": {"labels": 10, "items": 1, "leaders": 10}}
res = la.place(anchors, names, avoid=avoid, **every)
print(res)    # <Result placed=40/40 hard_violations=0 omitted=0>
# --8<-- [end:every]
assert len(res.placed) == len(cities), res

# --8<-- [start:font-classes]
classes = [
    {"first": 4, "scale": 1.4, "weight": "bold"},   # the 4 most important
    {"first": "25%", "scale": 1.15},                # then up to a quarter
    {"scale": 0.85},                                # and the rest
]
res = la.place(anchors, names, priority=population,
               font_classes=classes, **common)
# --8<-- [end:font-classes]
assert [p.priority["font_class"] for p in res.placements] == [
    0 if p.priority["rank"] < 4 else 1 if p.priority["rank"] < 10 else 2 for p in res.placements]
assert all(p.text["font_size"] == 14 * classes[p.priority["font_class"]]["scale"] for p in res.placed
           if not p.degrade_steps)

# --8<-- [start:keep-with]
keep = ["twins" if n in ("Hofkel", "Roskel") else None for n in names]
res = la.place(anchors, names, priority=population,
               keep_with=keep, **common)
# --8<-- [end:keep-with]
assert res["Hofkel"].placed == res["Roskel"].placed

res = la.place(anchors, names, priority=la.Priority.expr("attrs.region == 'North'") + la.Priority.attr("pop"),
               tiers=[("attrs.pop > 100000 || attrs.capital == true", 1)], **common)
assert res.stats["priority_inversions"] == 0

def importance(item: dict) -> tuple[int, float]:
    """(tier, score) from the item dict, evaluated once per item before the solve."""
    a = item["attrs"]
    return (1 if a.get("capital") else 0, a["pop"] / (1 + len(item["label"]["text"])))


res = la.place(anchors, names, priority=importance, **common)
assert all(p.placed for p, a in zip(res.placements, attrs) if a.get("capital"))

# the problem of the figure
res = la.place(anchors, names, priority=la.Priority.attr("pop"),
               tiers=[("attrs.capital == true", 1)], coverage=("attrs.region", 2), omission="strict", **common)
same = la.place_problem(Path("../problems/priority-cities.json"))
assert [(p.id, p.box) for p in same.placements] == [(p.id, p.box) for p in res.placements]
print("ok")
