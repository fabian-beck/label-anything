"""The Gallery's photographs: names in the margins, joined to small dots on the picture by leaders.

The photographs are the public-domain ones of scenario 08, shown as they are; the points were picked by hand
(CC0, in pixels of the image files).
"""
from __future__ import annotations

import sys
from pathlib import Path

from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[3]))

from bench.common.scenario import Writer, data_url, png_bytes  # noqa: E402
from bench.scenarios import load_module  # noqa: E402

S = load_module("13", "style")
PHOTOS = load_module("08", "build")

PORTRAIT = [
    ("Eileen Collins", 165, 70), ("US flag", 30, 120), ("STS-93 mission patch", 170, 385), ("Sleeve pocket", 38, 358),
    ("Neck ring", 128, 190), ("Name tag", 304, 359), ("External tank", 417, 66), ("Solid rocket booster", 446, 130),
    ("Space Shuttle orbiter", 393, 160), ("Helmet", 406, 430), ("Harness strap", 262, 440), ("Wrist ring", 133, 495),
]
ROCKET = [
    ("Payload fairing", 323, 139), ("Second stage", 323, 184), ("First stage", 323, 284), ("Launch mount", 320, 417),
    ("Lightning mast", 200, 164), ("Floodlight", 363, 397),
]


def photo(wr: Writer, name: str, file: str, box: tuple[int, int, int], parts: list[tuple[str, int, int]],
          description: str) -> None:
    """The square ``box`` (left, top, side) of the image, its ``parts`` labeled left and right of it. The image is
    a PNG, which every implementation decodes in a synchronous call."""
    left, top, side = box
    img = PHOTOS.image(file).crop((left, top, left + side, top + side))
    W, H = canvas = S.pick(S.HALF, (400.0, 236.0))
    shown = S.pick(448.0, 216.0)  # the photograph is a square of this side, in the middle of the canvas
    ox, oy, scale = (W - shown) / 2, (H - shown) / 2, side / shown
    items = [S.point(label.lower().replace(" ", "-"), ox + (x - left) / scale, oy + (y - top) / scale, 3.0, label,
                     wrap=S.pick(9, 7) if len(label) > S.pick(14, 12) else None) for label, x, y in parts]
    p = S.problem(canvas, "illustration", items, font=S.pick(13, 10.5), padding=S.pick(8, 2),
                  obstacles={"raster": {"source": data_url(png_bytes(img)), "mode": "saliency", "scale": scale,
                                        "offset": [ox, oy]}},
                  placement={"models": ["boundary"], "boundary": {"sides": ["left", "right"], "align": "stack",
                                                                  "margin": S.pick(12, 8)}},
                  leaders={"style": "elbow"})
    p["defaults"]["margin"] = 5
    bg = Image.new("RGB", (int(W), int(H)), "#ffffff")
    bg.paste(img.resize((int(shown), int(shown)), Image.Resampling.LANCZOS), (round(ox), round(oy)))
    wr.config(name, p, png=png_bytes(bg), description=description)


def build(wr: Writer) -> None:
    photo(wr, "portrait", "skimage/data/astronaut.png", (0, 0, 512), PORTRAIT,
          "NASA portrait of the astronaut Eileen Collins: 12 parts, elbow leaders, names in the margins.")
    photo(wr, "rocket", "skimage/data/rocket.jpg", (109, 0, 427), ROCKET,
          "Falcon 9 on the launch pad: 6 parts, elbow leaders, names in the margins.")
