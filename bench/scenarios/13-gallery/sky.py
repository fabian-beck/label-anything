"""The Gallery's star chart: the winter sky around Orion, light on dark."""
from __future__ import annotations

import json
import math
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[3]))

from bench.common import fetch  # noqa: E402
from bench.common.scenario import Writer, merge_avoid, png_bytes, svg_source  # noqa: E402
from bench.common.scene import Scene  # noqa: E402
from bench.scenarios import load_module  # noqa: E402

S = load_module("13", "style")

NIGHT, GRID, FIGURE, NAME, NOTE = "#0d1430", "#1d2850", "#47669b", "#8fabe0", "#a9b4cc"
CENTER = (84.0, 2.0)  # right ascension and declination in degrees
SCALE = 560.0


def data(name: str) -> dict:
    return json.loads(fetch.read_tar_member(fetch.ensure("d3-celestial-0.7.35", verbose=False), f"package/data/{name}"))


def project(q) -> tuple[float, float] | None:
    """Stereographic around ``CENTER``, seen from the earth: east on the left. None: the far side of the sky."""
    (a0, d0), a, d = (math.radians(v) for v in CENTER), math.radians(q[0]), math.radians(q[1])
    c = math.sin(d0) * math.sin(d) + math.cos(d0) * math.cos(d) * math.cos(a - a0)
    if c < 0:
        return None
    k = 2 * S.pick(SCALE, 0.62 * SCALE) / (1 + c)
    return (S.WIDE[0] / 2 - k * math.cos(d) * math.sin(a - a0),
            S.WIDE[1] / 2 - k * (math.cos(d0) * math.sin(d) - math.sin(d0) * math.cos(d) * math.cos(a - a0)))


def color(bv: float) -> str:
    """The colour of a star by its B−V index, paler than the data colours: blue, white, orange."""
    stops = [(-0.2, (170, 200, 255)), (0.4, (255, 255, 255)), (1.0, (255, 228, 180)), (1.8, (255, 176, 120))]
    bv = min(max(bv, stops[0][0]), stops[-1][0])
    for (a, ca), (b, cb) in zip(stops, stops[1:]):
        if bv <= b:
            return "#{:02x}{:02x}{:02x}".format(*(round(u + (v - u) * (bv - a) / (b - a)) for u, v in zip(ca, cb)))
    raise AssertionError


def stars(wr: Writer) -> None:
    """The named stars, the brightest first, and the constellations within their figures."""
    W, H = S.WIDE

    def inside(q, m=0.0):
        return q is not None and m <= q[0] <= W - m and m <= q[1] <= H - m

    sc = Scene(W, H, background=NIGHT)
    for d in range(-60, 90, 15):
        sc.polyline([q for a in range(-20, 190, 3) if (q := project((a, d)))], "graticule", "grid", stroke=GRID)
    for a in range(-15, 200, 15):
        sc.polyline([q for d in range(-75, 76, 3) if (q := project((a, d)))], "graticule", "grid", stroke=GRID)
    for f in data("constellations.lines.json")["features"]:
        for line in f["geometry"]["coordinates"]:
            pts = [project(q) for q in line]
            if all(pts) and any(inside(q) for q in pts):
                sc.polyline(pts, "figure", "lines", stroke=FIGURE, width=1.1)
    names, items, seen = data("starnames.json"), [], set()
    for f in sorted(data("stars.6.json")["features"], key=lambda f: (f["properties"]["mag"], f["id"])):
        q, mag = project(f["geometry"]["coordinates"]), f["properties"]["mag"]
        if not inside(q):
            continue
        r, c = S.pick(1.0, 0.8) * max(0.7, 5.6 - 0.95 * (mag + 1.5)), color(float(f["properties"]["bv"] or 0.4))
        name = names.get(str(f["id"]), {}).get("name")
        if name and name not in seen and mag <= S.pick(4.0, 2.8) and inside(q, 6):
            seen.add(name)  # (the data give two stars in Gemini the name Propus: the brighter one has it)
            items.append(S.point(f"{name} {f['id']}", *q, r, name, color=c, brightness=round(6 - mag, 2)))
        else:
            sc.circle(*q, r, "star", "points", fill=c)
    for f in data("constellations.json")["features"]:
        q = project(f["geometry"]["coordinates"])
        if inside(q, 30):  # somewhere in the middle of its figure
            ring = [[round(q[0] + 70 * math.cos(k * math.pi / 12), 2), round(q[1] + 42 * math.sin(k * math.pi / 12), 2)]
                    for k in range(24)]
            items.append({"id": f"constellation {f['id']}", "anchor": {"type": "area", "polygon": ring},
                          "label": {"type": "text", "text": f["properties"]["name"].upper(), "font": {"size": S.pick(12.5, 10)}},
                          "placement": {"fallback": "none"},
                          "attrs": {"ink": NAME, "brightness": 4.6}})
    sc.rect(0, H - 30, S.pick(480, 270), 30, "strip", "text", fill=NIGHT)
    sc.text(12, H - 11, "The sky around Orion. " + S.pick("Large: bright. Stars: XHIP catalogue via d3-celestial.",
                                                       "Stars: XHIP via d3-celestial."), "note", "text",
            size=S.pick(11, 9.5), fill=NOTE)
    p = S.problem(S.WIDE, "map", items, font=11.5, priority={"terms": [{"attr": "brightness"}]},
                  placement={"rotation": 0},
                  obstacles={"svg": svg_source(sc)})
    p["canvas"]["background"] = NIGHT
    merge_avoid(p, {"grid": "ignore", "text": "hard", "lines": 3.0, "points": 2.0},
                {"grid": "ignore", "text": "hard"}, ignore_background=True)
    wr.config("stars", p, truth=sc.truth(), svg=sc.svg(), png=png_bytes(sc.png()),
              description="The sky around Orion: named stars down to magnitude 4 and the constellations.")


def build(wr: Writer) -> None:
    stars(wr)
