"""Raster backgrounds (docs/tutorials/raster-backgrounds.md): an image file with mode
options, and pixels from memory (NumPy, Pillow)."""

from pathlib import Path

# --8<-- [start:file]
import csv
import label_anything as la

rows = list(csv.DictReader(open("outliers.csv")))
res = la.place(
    anchors=[(float(r["x"]), float(r["y"])) for r in rows],
    labels=[r["name"] for r in rows],
    ids=[r["id"] for r in rows],
    background="scatter.png",
    background_mode="ink",
    avoid={"ink": "hard"},
    avoid_leader={"ink": 0.5},
)
# --8<-- [end:file]
assert res.stats["hard_violations"] == 0 and len(res.placed) >= 18, res
same = la.place_problem(Path("../problems/raster-ink.json"))
assert [(p.id, p.box) for p in same.placements] == [(p.id, p.box) for p in res.placements]

# --8<-- [start:numpy]
import label_anything as la
import numpy as np
from PIL import Image

pixels = np.asarray(Image.open("map.png").convert("RGBA"))    # H x W x 4
res = la.place(
    anchors=[(300, 140), (228, 178), (168, 262), (380, 178)],
    labels=["Harbour", "Old Town", "Mill", "Station"],
    background=pixels,
    background_mode="classmap",
    background_options={"classmap": {
        "#9cc3e6": "water", "#bfe0a8": "parks", "#8f8f8f": "roads"}},
    avoid={"water": "hard", "parks": 0.2, "roads": 1.0},
    mark=la.Mark.circle(3),
)
# --8<-- [end:numpy]
for p in res.placements:
    print(p.id, p.anchor_side, p.box)
assert res.stats["placed"] == 4 and res.stats["hard_violations"] == 0
assert set(res.stats["grid"]["classes"]) >= {"water", "parks", "roads"}, res.stats["grid"]

print(la.capabilities())
assert "png" in la.capabilities()["raster_formats"]
print("ok")
