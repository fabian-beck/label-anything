"""The base map of the Gallery's Monaco map: the principality from the OpenStreetMap extract, in quiet colours.

The map is turned so that the sea lies below, as on the town's own maps: the country, a strip along the coast, then
fills it. The extract ends at the national border. The map marks it with a line and shows France as one flat tone.
© OpenStreetMap contributors, ODbL.
"""
from __future__ import annotations

import math
import sys
from dataclasses import dataclass
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage

sys.path.insert(0, str(Path(__file__).resolve().parents[3]))

from bench.common.geo import WebMercator  # noqa: E402
from bench.scenarios import load_module  # noqa: E402

O = load_module("06", "osmmap")

LAND, FRANCE, SEA = "#f6f4ef", "#e4e5e3", "#d3e4ee"
BUILDING, GREEN, SAND, STREET, STREET_EDGE = "#e6e1d9", "#d3e5c8", "#f3e9c9", "#ffffff", "#d5d0c7"
BORDER, BAND = "#5f6670", "#c9ccd1"
MONACO = 36990  # the relation of the country's land area: its border and its coast, in order
GREENS = {("landuse", "grass"), ("landuse", "forest"), ("landuse", "cemetery"), ("leisure", "park"),
          ("leisure", "garden"), ("natural", "wood"), ("natural", "scrub")}
WIDTH = {"motorway": 7.0, "trunk": 7.0, "primary": 7.0, "primary_link": 5.0, "secondary": 6.5, "secondary_link": 5.0,
         "tertiary": 6.0, "residential": 5.0, "unclassified": 5.0, "living_street": 4.5, "pedestrian": 4.0,
         "service": 2.5}
"""The width of a street by its class, in px at zoom 16."""


@dataclass
class Turned:
    """Web Mercator around (lon, lat), turned by ``angle`` degrees (north to the right of up)."""

    lon: float
    lat: float
    zoom: float
    width: float
    height: float
    angle: float

    def __call__(self, lon: float, lat: float) -> tuple[float, float]:
        cx, cy = WebMercator.world(self.lon, self.lat, self.zoom)
        x, y = WebMercator.world(lon, lat, self.zoom)
        c, s = math.cos(math.radians(self.angle)), math.sin(math.radians(self.angle))
        dx, dy = x - cx, y - cy
        return (c * dx - s * dy + self.width / 2, s * dx + c * dy + self.height / 2)


VIEW = Turned(lon=7.428666, lat=43.736918, zoom=15.435, width=1200.0, height=560.0, angle=46.0)
PHONE_VIEW = Turned(lon=7.4235, lat=43.7335, zoom=15.1, width=400.0, height=460.0, angle=46.0)
"""The harbour with the old town, the palace and the casino around it."""


def border(d, view=VIEW) -> list[list[tuple[float, float]]]:
    """The land border as lines in canvas px. (The extract lacks a stretch in the west, which is outside the map.)"""
    return [O._proj(d, refs, view) for _w, (refs, t) in sorted(d.ways.items())
            if t.get("boundary") == "administrative" and t.get("admin_level") == "2" and t.get("maritime") != "yes"]


def country(d, view=VIEW) -> list[tuple[float, float]]:
    """The outline of the country, its missing stretch as a straight line."""
    out: list[int] = []
    for kind, way, _role in d.relations[MONACO][0]:
        if kind != "way" or way not in d.ways:
            continue
        refs = list(d.ways[way][0])
        if refs[0] == refs[-1]:
            continue  # an island
        if out and refs[-1] == out[-1]:
            refs.reverse()
        out += refs
    return O._proj(d, out, view)


def render(d, view=VIEW, scale: int = 2) -> Image.Image:
    """The map in ``scale`` image pixels per canvas px (drawn twice as fine and reduced)."""
    s = 2 * scale
    k = 2 ** (view.zoom - 16)  # line widths at this zoom
    W, H = round(view.width * s), round(view.height * s)
    img = Image.new("RGB", (W, H), LAND)
    dr = ImageDraw.Draw(img)

    def px(pts):
        return [(x * s, y * s) for x, y in pts]

    def areas(match, fill):
        for _w, (refs, t) in sorted(d.ways.items()):
            if refs and refs[0] == refs[-1] and match(t):
                pts = px(O._proj(d, refs, view))
                if len(pts) >= 3:
                    dr.polygon(pts, fill=fill)
        for _r, (members, t) in sorted(d.relations.items()):
            if t.get("type") == "multipolygon" and match(t):
                rings = O._rings_of_relation(d, members, view)
                for r in rings["outer"]:
                    dr.polygon(px(r), fill=fill)
                for r in rings["inner"]:
                    dr.polygon(px(r), fill=LAND)

    def line(pts, fill, width):
        if len(pts) >= 2:
            w = max(1, round(width * s))
            dr.line(pts, fill=fill, width=w, joint="curve")
            for x, y in (pts[0], pts[-1]):  # round ends, so that the ways of a street join
                dr.ellipse((x - w / 2, y - w / 2, x + w / 2, y + w / 2), fill=fill)

    areas(lambda t: any(t.get(a) == b for a, b in GREENS), GREEN)
    areas(lambda t: t.get("natural") == "beach", SAND)
    areas(lambda t: "building" in t, BUILDING)
    # the sea: what the coast closes off below
    coast = Image.new("L", (W, H), 0)
    cd = ImageDraw.Draw(coast)
    lines = [O._proj(d, refs, view) for _w, (refs, t) in sorted(d.ways.items()) if t.get("natural") == "coastline"]
    for pts in lines + border(d, view):
        if len(pts) >= 2:
            cd.line(px(pts), fill=255, width=s)
    free, _n = ndimage.label(np.asarray(coast) == 0)
    sea = free == free[-1, W // 2]
    sea |= ndimage.binary_dilation(sea, iterations=s) & (np.asarray(coast) > 0)
    img.paste(SEA, (0, 0), Image.fromarray((sea * 255).astype(np.uint8)))
    areas(lambda t: t.get("natural") == "water" or t.get("leisure") in ("marina", "swimming_pool"), SEA)
    roads = sorted(((WIDTH[t["highway"]], w, px(O._proj(d, refs, view))) for w, (refs, t) in d.ways.items()
                    if t.get("highway") in WIDTH and t.get("tunnel") != "yes"), key=lambda r: r[:2])
    for w, _id, pts in roads:
        line(pts, STREET_EDGE, w * k + 1.0)
    for w, _id, pts in roads:
        line(pts, STREET, w * k)
    inside = Image.new("L", (W, H), 0)
    ImageDraw.Draw(inside).polygon(px(country(d, view)), fill=255)
    outside, _n = ndimage.label((np.asarray(inside) == 0) & ~sea)
    france = np.isin(outside, [n for n in np.unique(outside[0]) if n])  # what reaches the top: not the breakwaters
    img.paste(FRANCE, (0, 0), Image.fromarray((france * 255).astype(np.uint8)))
    for pts in border(d, view):
        line(px(pts), BAND, 7.0)
    return img.resize((W // 2, H // 2), Image.Resampling.LANCZOS)


STAR, MUSEUM, CHURCH, STAGE, TREE, BED = "star", "museum", "church", "stage", "tree", "bed"
PLACES = [  # name in the data, symbol, the label where it is another; the most important first
    ("Palais Princier de Monaco", STAR, "Palais Princier"), ("Musée Océanographique", MUSEUM, ""),
    ("Casino de Monte Carlo", STAR, ""), ("Cathédrale Notre-Dame-Immaculée", CHURCH, "Cathédrale de Monaco"),
    ("Jardin Exotique", TREE, ""), ("Grimaldi Forum", STAGE, ""), ("Jardin Japonais", TREE, ""),
    ("Stade Louis-II", STAR, ""), ("Opéra de Monaco", STAGE, ""), ("Église Sainte-Dévote", CHURCH, ""),
    ("Chapelle Sainte-Dévote", CHURCH, ""), ("Nouveau Musée National - Villa Paloma", MUSEUM, "Villa Paloma"),
    ("Nouveau Musée National - Villa Sauber", MUSEUM, "Villa Sauber"), ("Hôtel de Paris", BED, ""),
    ("Musée d'Anthropologie Préhistorique", MUSEUM, "Musée d'Anthropologie"),
    ("Musée des Timbres et des Monnaies", MUSEUM, ""), ("Musée naval", MUSEUM, ""),
    ("Musée de la Chapelle de la Visitation", MUSEUM, "Musée de la Visitation"),
    ("La Collection de voitures anciennes de SAS le Prince de Monaco", MUSEUM, "Collection de voitures"),
    ("Jardins de Saint-Martin", TREE, ""), ("Roseraie Princesse Grace", TREE, ""),
    ("Parc Princesse Antoinette", TREE, ""), ("Jardins de la Petite Afrique", TREE, ""),
    ("Théâtre du Fort Antoine", STAGE, ""), ("Théatre Princesse Grace", STAGE, "Théâtre Princesse Grace"),
    ("Auditorium Rainier III", STAGE, ""), ("Chapiteau de Fontvieille", STAGE, ""), ("Espace Léo Ferré", STAGE, ""),
    ("Église Saint-Charles", CHURCH, ""), ("Église Saint-Martin", CHURCH, ""), ("Église Saint-Nicolas", CHURCH, ""),
    ("Église des Carmes", CHURCH, ""), ("Chapelle de la Miséricorde", CHURCH, ""),
    ("Saint Paul's Anglican Church", CHURCH, "Saint Paul's Church"), ("Hotel Hermitage", BED, "Hôtel Hermitage"),
    ("Hermitage", BED, "Hôtel Hermitage"), ("Metropole", BED, "Hôtel Metropole"), ("Fairmont", BED, "Fairmont"),
    ("Monte Carlo Bay", BED, ""), ("Le Meridien Beach Plaza", BED, "Le Méridien"),
    ("Columbus", BED, "Columbus Hôtel"),
    ("Novotel", BED, ""), ("Port Palace", BED, ""), ("Ambassador", BED, "Hôtel Ambassador"),
]
HARBOURS = {2221179: "Port Hercule"}  # the relation of the harbour basin


def centres(d, view=VIEW) -> dict[str, tuple[float, float]]:
    """Where each named point, building and site is: the point, or the middle of its outline; the first of a name."""
    out: dict[str, tuple[float, float]] = {}

    def add(name, pts):
        if name and pts:
            out.setdefault(name, (sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts)))

    for _r, (members, t) in sorted(d.relations.items()):
        if t.get("name") and t.get("type") == "multipolygon":
            rings = O._rings_of_relation(d, members, view)["outer"]
            add(t["name"], max(rings, key=len)[:-1] if rings else [])
    for n, t in sorted(d.node_tags.items()):
        if O.category(t):
            add(t.get("name"), [view(*d.nodes[n])])
    for _w, (refs, t) in sorted(d.ways.items()):
        if refs and refs[0] == refs[-1] and (O.category(t) or "building" in t):
            add(t.get("name"), O._proj(d, refs[:-1], view))
    return out


def harbours(d, view=VIEW) -> dict[str, list[tuple[float, float]]]:
    return {name: max(O._rings_of_relation(d, d.relations[r][0], view)["outer"], key=len)
            for r, name in sorted(HARBOURS.items())}
