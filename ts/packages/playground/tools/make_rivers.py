"""Derive data/rivers.json (the rivers of the map of Europe) from Natural Earth's rivers.

    bench/.venv/bin/python ts/packages/playground/tools/make_rivers.py

Source: ``ne_50m_rivers_lake_centerlines.geojson`` (Natural Earth, public domain), pinned and
checksummed like the countries (bench/common/sources.py, fetched into bench/data/). The data
has a river in pieces, under the names of the countries it runs through and with the
centerlines of the lakes on its way: the pieces of a river's names (``RIVERS`` below) are
joined end to end, and the longest chain is the river's line, simplified (Douglas–Peucker,
0.03°). ``zoom`` is the zoom factor of the map from which the river is shown and named: the
main rivers on the whole map, the others one step in.
"""
from __future__ import annotations

import json
import math
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[4]
sys.path.insert(0, str(ROOT))

from bench.common import fetch  # noqa: E402
from bench.common.geo import simplify  # noqa: E402

OUT = Path(__file__).resolve().parents[1] / "data" / "rivers.json"
TOLERANCE = 0.03
JOIN = 0.05  # degrees: pieces whose ends are this near are one line
ZOOM_MORE = 1.6  # one step of the map's zoom buttons (europe.ts: ZOOM_CITIES)

# English name: Natural Earth's names of its pieces, the zoom factor it is shown from
RIVERS: list[tuple[str, list[str], float]] = [
    ("Danube", ["Danube", "Donau"], 1),
    ("Rhine", ["Rhine", "Rhein", "Rhin", "Waal"], 1),
    ("Elbe", ["Elbe"], 1),
    ("Oder", ["Oder"], 1),
    ("Vistula", ["Vistula"], 1),
    ("Seine", ["Seine"], 1),
    ("Loire", ["Loire"], 1),
    ("Rhône", ["Rhône"], 1),
    ("Ebro", ["Ebro"], 1),
    ("Tagus", ["Tajo", "Tejo"], 1),
    ("Po", ["Po"], 1),
    ("Dnieper", ["Dnipro", "Dnepre"], 1),
    ("Dniester", ["Dniester"], 1),
    ("Don", ["Don"], 1),
    ("Volga", ["Volga"], 1),
    ("Daugava", ["Daugava"], 1),
    ("Garonne", ["Garonne"], ZOOM_MORE),
    ("Douro", ["Duero"], ZOOM_MORE),
    ("Thames", ["Thames"], ZOOM_MORE),
    ("Tisza", ["Tisza", "Tisa"], ZOOM_MORE),
    ("Drava", ["Drava"], ZOOM_MORE),
    ("Northern Dvina", ["Severnaya Dvina", "Sukhona"], ZOOM_MORE),
    ("Glomma", ["Glomma", "Vorma"], ZOOM_MORE),
    ("Kemijoki", ["Kemijoki"], ZOOM_MORE),
]
# of the names above, those other rivers of the world bear too: only pieces in this box count
EUROPE = (-12.0, 34.0, 62.0, 72.0)  # lon0, lat0, lon1, lat1


def chains(lines: list[list[tuple[float, float]]]) -> list[list[tuple[float, float]]]:
    """Lines joined end to end where their ends are within ``JOIN``: the first line in the
    list that continues a chain is appended, until none does."""
    near = lambda a, b: math.dist(a, b) <= JOIN  # noqa: E731
    segs = [list(ln) for ln in lines]
    out = []
    while segs:
        cur = segs.pop(0)
        changed = True
        while changed:
            changed = False
            for k, s in enumerate(segs):
                if near(s[0], cur[-1]):
                    cur += s[1:]
                elif near(s[-1], cur[-1]):
                    cur += s[::-1][1:]
                elif near(s[-1], cur[0]):
                    cur = s + cur[1:]
                elif near(s[0], cur[0]):
                    cur = s[::-1] + cur[1:]
                else:
                    continue
                segs.pop(k)
                changed = True
                break
        out.append(cur)
    return out


def length_km(pts: list[tuple[float, float]]) -> float:
    """Great-circle length of a lon/lat line."""
    total = 0.0
    for (l1, p1), (l2, p2) in zip(pts, pts[1:]):
        a, b, d = math.radians(p1), math.radians(p2), math.radians(l2 - l1)
        h = math.sin((b - a) / 2) ** 2 + math.cos(a) * math.cos(b) * math.sin(d / 2) ** 2
        total += 2 * 6371.0088 * math.asin(min(1.0, math.sqrt(h)))
    return total


def main() -> None:
    data = json.loads(fetch.ensure("ne-50m-rivers", verbose=False).read_text(encoding="utf-8"))
    by_name: dict[str, list[list[tuple[float, float]]]] = {}
    for f in data["features"]:
        g = f["geometry"]
        if not g:
            continue
        for line in g["coordinates"] if g["type"] == "MultiLineString" else [g["coordinates"]]:
            pts = [(float(x), float(y)) for x, y, *_ in line]
            if len(pts) >= 2 and all(EUROPE[0] <= x <= EUROPE[2] and EUROPE[1] <= y <= EUROPE[3] for x, y in pts):
                by_name.setdefault(f["properties"]["name"], []).append(pts)
    rivers = []
    for name, pieces, zoom in RIVERS:
        lines = [ln for p in pieces for ln in by_name.get(p, [])]
        if not lines:
            raise SystemExit(f"no piece of {name} in the data")
        best = max(chains(lines), key=length_km)
        line: list[list[float]] = []
        for x, y in simplify(best, TOLERANCE):
            q = [round(x, 2), round(y, 2)]
            if not line or line[-1] != q:
                line.append(q)
        rivers.append({"id": name.lower().replace(" ", "-"), "name": name, "zoom": zoom,
                       "km": round(length_km(best)), "line": line})
    out = {
        "source": "Natural Earth 1:50m rivers and lake centerlines (public domain), naturalearthdata.com; "
                  "the pieces of a river joined, simplified",
        "rivers": rivers,
    }
    OUT.write_text(json.dumps(out, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
    print(f"{OUT}: {len(rivers)} rivers, {sum(len(r['line']) for r in rivers)} points, {OUT.stat().st_size / 1024:.0f} KB")
    for r in rivers:
        print(f"  {r['name']}: {r['km']} km, {len(r['line'])} points")


if __name__ == "__main__":
    main()
