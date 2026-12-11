"""Build scenario 06: city POIs on a raster map (Monaco, OpenStreetMap).

The raster "tiles" are rendered locally from the OSM extract (osmmap.py) and
embedded as a PNG data URL (``obstacles.raster``). Named POIs (food, shops,
sights, culture, hotels, services, leisure, artworks) are labeled with
composite labels: a 9 px category icon + the name. Priority: category
importance (sights 5 … shops/artworks 1), ties by name.

Configs:
* ``monaco-ink`` (quick)  raster mode ``ink`` (soft 0.5 under preset ``map``), circle marks r = 3,
* ``monaco-saliency``     raster mode ``saliency`` (soft), same items,
* ``monaco-pins-ink``     POIs as map pins: ``icon`` marks with a pin silhouette, tip on the location,
* ``monaco-streets-ink``  the POIs of ``monaco-ink`` and the names of the streets, along their lines
                          (line anchors, spec §6.5a; a name lies on its street: ``internal: prefer``).
"""
from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[3]))

from bench.common.scenario import FONT_CLASSES_DENSE, Writer, base_problem, data_url, png_bytes  # noqa: E402
from bench.scenarios import load_module  # noqa: E402

O = load_module("06", "osmmap")
SCENARIO = "06-city-pois"
PIN = {"shape": "icon", "w": 10, "h": 14, "tip": [5, 14],
       "silhouette": [[5, 14], [1.5, 8], [0, 4.5], [1.5, 1.3], [5, 0], [8.5, 1.3], [10, 4.5], [8.5, 8]]}


def items_for(pois, pins: bool) -> list[dict]:
    out = []
    for p in pois:
        imp = O.CATEGORIES[p["cat"]][1]
        iid = p["osm"]
        mark = dict(PIN) if pins else {"shape": "circle", "r": 3.0}
        out.append({"id": iid,
                    "anchor": {"type": "point", "x": round(p["x"], 3), "y": round(p["y"], 3), "mark": mark},
                    "label": {"type": "composite", "direction": "row", "gap": 2, "padding": 1.5, "align": "center",
                              "parts": [{"type": "icon", "width": 9, "height": 9, "shape": "circle", "padding": 0},
                                        {"type": "text", "text": p["name"], "padding": 0}]},
                    "attrs": {"category": p["cat"], "importance": imp, "name": p["name"], "osm": p["osm"]}})
    return out


STREET_ABBREV = [("Avenue", "Av."), ("Boulevard", "Bd"), ("Rue", "R."), ("Place", "Pl."), ("Chemin", "Ch."),
                 ("Impasse", "Imp."), ("Promenade", "Prom."), ("Square", "Sq."), ("Passage", "Pass."),
                 ("Allées", "All."), ("Allée", "All."), ("Tunnel", "Tun."), ("Rond-Point", "Rd-Pt"),
                 ("Sainte", "Ste"), ("Saint", "St"), ("Princesse", "Pcesse"), ("Prince", "Pce"),
                 ("Président", "Prés."), ("Docteur", "Dr"), ("Général", "Gén.")]
"""The usual abbreviations of French street names (a street sign's and a map's)."""


def street_alternatives(name: str) -> list[str]:
    """Shorter forms of a street's name, the longer first: its words abbreviated as a map does
    (Avenue → Av., Saint → St), then also without the articles between the kind and the name
    ("R. de la Turbie" → "R. Turbie"). None when nothing shortens the name."""
    words = name.split()
    short = [dict(STREET_ABBREV).get(w, w).replace("Sainte-", "Ste-").replace("Saint-", "St-") for w in words]
    out = []
    if short != words:
        out.append(" ".join(short))
    bare = [short[0]] + [w for w in short[1:] if w.lower() not in ("de", "du", "des", "la", "le", "les", "d'", "l'")]
    if len(bare) >= 2 and bare != short and bare != words:
        out.append(" ".join(bare))
    return out


def street_items(streets) -> list[dict]:
    """The named streets as line anchors with the width they are drawn with. A street of the map is
    narrower than its type is high, and a map writes the name on it all the same (``internal:
    prefer``), in a shorter form where the street is short (``alternatives``), and not at all
    rather than beside a point of the street (``line_fallback: none``)."""
    out = []
    for s in streets:
        label = {"type": "text", "text": s["name"], "font": {"size": 9.0}}
        alternatives = street_alternatives(s["name"])
        if alternatives:
            label["alternatives"] = alternatives
        out.append({"id": f"street:{s['name']}",
                    "anchor": {"type": "line", "points": s["points"], "width": s["width"]},
                    "label": label,
                    "placement": {"internal": "prefer", "line_fallback": "none"},
                    "attrs": {"category": "street", "importance": s["rank"], "name": s["name"], "osm": s["osm"],
                              "highway": s["highway"]}})
    return out


def problem(items, png: bytes, mode: str) -> dict:
    p = base_problem(O.VIEW.width, O.VIEW.height, "map", font_size=10.0)
    p["items"] = items
    p["priority"] = {"terms": [{"attr": "importance", "normalize": "none"}], "font_classes": FONT_CLASSES_DENSE}
    p["obstacles"] = {"raster": {"source": data_url(png), "mode": mode, "class": "ink"}}
    return p


def main() -> None:
    d = O.load()
    img = O.render(d)
    png = png_bytes(img, palette=True)
    pois = O.pois(d)
    wr = Writer(SCENARIO, "Points of interest on a raster map", O.SOURCES,
                notes=f"Monaco, Web Mercator z16; {len(pois)} named POIs in the viewport.")
    wr.config("monaco-ink", problem(items_for(pois, False), png, "ink"), png=png, quick=True,
              description="Composite labels (icon and name) over a locally rendered OpenStreetMap raster (ink mode).")
    wr.config("monaco-saliency", problem(items_for(pois, False), png, "saliency"), png=png,
              description="Same items, raster saliency mode (Sobel gradient and local contrast).")
    wr.config("monaco-pins-ink", problem(items_for(pois, True), png, "ink"), png=png,
              description="Points of interest as pin icons (silhouette marks, tip at the location) over the raster "
                          "(ink mode).")
    streets = O.streets(d)
    wr.config("monaco-streets-ink", problem(items_for(pois, False) + street_items(streets), png, "ink"), png=png,
              description=f"The points of interest and the names of {len(streets)} streets, along the streets "
                          "(line anchors) over the raster (ink mode).")
    wr.finish()


if __name__ == "__main__":
    main()
