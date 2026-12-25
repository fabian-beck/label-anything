"""Shapes (docs/tutorials/shapes.md): circles, ellipses, rotated rectangles, polygons,
paths, icons with tips and area anchors, with internal and external labels."""

from pathlib import Path

# --8<-- [start:shapes]
import label_anything as la

p = la.Problem(canvas=(640, 380))
p.item((100, 110), "Large bubble", mark=la.Mark.circle(52), id="big",
       placement={"internal": "prefer"})
p.item((232, 86), "Medium", mark=la.Mark.circle(18), id="medium")
p.item((250, 168), "Small", mark=la.Mark.circle(5), id="small")
p.item((410, 92), "Ellipse", mark=la.Mark.ellipse(74, 34, rotation=-20),
       id="ellipse")
p.item((560, 205), "Rotated card", id="card",
       mark=la.Mark.rect(120, 50, corner_radius=10, rotation=15))
p.item((105, 285), "Triangle", id="triangle",
       mark=la.Mark.polygon([(-48, 40), (0, -44), (48, 40)], relative=True))
p.item((255, 290), "Path", id="blob",
       mark=la.Mark.path("M-44 0 C-44 -40 30 -46 40 -6 C50 30 -10 44 -30 30 Z",
                         relative=True))
p.item((380, 250), "Pin (tip on the anchor)", id="pin",
       mark=la.Mark.icon(22, 32, tip=(11, 32)))
p.item(la.Area([(440, 280), (560, 262), (620, 320), (580, 368), (450, 360)]),
       "Region", id="region")
p.item(la.Area([(501, 126), (616, 45), (631, 66), (516, 147)]),
       "Slanted lake", id="lake")
p.item(la.Area([(352, 330), (372, 322), (376, 342), (356, 348)]),
       "Tiny region", id="islet")
res = p.solve()
# --8<-- [end:shapes]
for pl in res.placements:
    print(f"{pl.id:9} {pl.model:9} {pl.anchor_side:9} {pl.rotation:6.1f}°")
same = la.place_problem(Path("../problems/shapes.json"))
assert [(q.id, q.box) for q in same.placements] == [(q.id, q.box) for q in res.placements]
assert res["big"].model == "internal" and res["region"].model == "internal" and res["islet"].model != "internal"
assert res["lake"].model == "internal" and -36 < res["lake"].rotation < -34 and res["region"].rotation == 0

# the resolved geometry of a mark in canvas px
res = la.place([(120, 80)], ["Ellipse"], canvas=(300, 200), marks=[la.Mark.ellipse(40, 16, rotation=30)],
               internal="never", include=["item_shape"])
print(res.placements[0].raw["item_shape"])
assert res.placements[0].model != "internal" and res.placements[0].raw.get("item_shape")
print("ok")
