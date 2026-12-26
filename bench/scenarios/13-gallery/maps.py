"""The Gallery's maps: airports in Europe and the world, Monaco, and one map per rule for what is left out."""
from __future__ import annotations

import math
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[3]))

from bench import picture  # noqa: E402
from bench.common.geo import project_rings  # noqa: E402
from bench.common.geom import Box  # noqa: E402
from bench.common.scenario import Writer, data_url, merge_avoid, png_bytes, svg_source  # noqa: E402
from bench.common.scene import Scene  # noqa: E402
from bench.scenarios import load_module  # noqa: E402

S = load_module("13", "style")
A = load_module("05", "airports")
M = load_module("13", "monaco")

SEA, LAND, COUNTRY = "#dfe9f0", "#f7f6f2", "#cfcdc6"
CREDIT = "#5b7486"
AIRPORTS = "Data: OpenFlights 2014 (ODbL), Natural Earth"
NAMES = {"Dallas-Fort Worth": "Dallas", "Karlsruhe/Baden-Baden": "Karlsruhe", "Sao Paulo": "São Paulo",
         "Tel-aviv": "Tel Aviv"}


class Lambert:
    """Lambert's azimuthal equal-area projection around (lon0, lat0), ``km`` kilometres to the pixel."""

    def __init__(self, lon0: float, lat0: float, km: float, size: tuple[float, float],
                 shift: tuple[float, float] = (0.0, 0.0)):
        self.lon0, self.lat0 = math.radians(lon0), math.radians(lat0)
        self.k = 6371.0 / km
        self.width, self.height = size
        self.shift = shift

    def __call__(self, lon: float, lat: float) -> tuple[float, float]:
        la, dl = math.radians(lat), math.radians(lon) - self.lon0
        c = math.sin(self.lat0) * math.sin(la) + math.cos(self.lat0) * math.cos(la) * math.cos(dl)
        k = self.k * math.sqrt(2 / max(1e-6, 1 + c))
        x = k * math.cos(la) * math.sin(dl)
        y = k * (math.cos(self.lat0) * math.sin(la) - math.sin(self.lat0) * math.cos(la) * math.cos(dl))
        return self.width / 2 + self.shift[0] + x, self.height / 2 + self.shift[1] - y


class Miller:
    """Miller's cylindrical projection from ``lon0`` eastward around the world, ``north`` at the top."""

    def __init__(self, lon0: float, north: float, south: float, width: float):
        self.lon0, self.north, self.width = lon0, north, width
        self.k = width / (2 * math.pi)
        self.height = 0.0
        self.height = round(self(lon0, south)[1])

    @staticmethod
    def _y(lat: float) -> float:
        return 1.25 * math.log(math.tan(math.pi / 4 + 0.4 * math.radians(lat)))

    def __call__(self, lon: float, lat: float) -> tuple[float, float]:
        return (lon - self.lon0) / 360 * self.width, self.k * (self._y(self.north) - self._y(lat))


def base_map(proj, credit: bool = True, near: float = 180.0) -> Scene:
    """Countries and sea; ``near``: only countries within so many degrees of longitude and latitude of the middle."""
    W, H = proj.width, proj.height
    sc = Scene(W, H, background=SEA)
    clip = Box(-3, -3, W + 3, H + 3)
    wrap = getattr(proj, "north", None) is not None  # around the world: what is west of the edge comes in from the east
    for _name, _cont, polys in A.load_countries():
        for poly in polys:
            lons = [p[0] for p in poly[0]]
            if wrap and max(lons) <= proj.lon0:
                poly = [[(x + 360, y) for x, y in r] for r in poly]
            elif not wrap and (min(lons) > 40 + near or max(lons) < -near or max(p[1] for p in poly[0]) < 5):
                continue
            rings = project_rings(poly, proj, 0.35, clip=clip, min_area=0.6)
            if rings:
                sc.polygon(rings, "country", "areas", fill=LAND, stroke=COUNTRY, stroke_width=0.7)
    if credit:
        sc.text(S.pick(10, 6), H - S.pick(10, 6), AIRPORTS, "credit", "text", size=S.pick(10, 8), fill=CREDIT)
    return sc


def cities(proj, margin: float = 6.0) -> tuple[list, list]:
    """The airports on the map, the busiest first: the busiest of every city, and all the others."""
    first, rest, seen = [], [], set()
    for a in A.load_airports():
        x, y = proj(a.lon if a.lon >= getattr(proj, "lon0", -180) or isinstance(proj, Lambert) else a.lon + 360, a.lat)
        if not (margin <= x <= proj.width - margin and margin <= y <= proj.height - margin):
            continue
        if isinstance(proj, Lambert) and not (-40 < a.lon < 75 and a.lat > 15):
            continue
        (rest if (a.city, a.country) in seen else first).append((a, x, y))
        seen.add((a.city, a.country))
    return first, rest


def airports(wr: Writer, name: str, proj, n: int, hubs: int, description: str, font: float | None = None,
             label=lambda a: NAMES.get(a.city, a.city), r=lambda a: S.pick(1.0, 0.75) * (1.9 + 0.095 * math.sqrt(a.routes)),
             omission: str | None = None, credit: bool = True, **options) -> None:
    """``n`` cities labeled at their busiest airport, the first ``hubs`` in bold; all other airports as small dots.
    ``options``: further members of the problem."""
    first, rest = cities(proj)
    sc = base_map(proj, credit=credit)
    for _a, x, y in first[n:] + rest:
        sc.circle(x, y, S.pick(1.1, 0.8), "airport", "points", fill="#b3bac1")
    items = [S.point(a.code, x, y, r(a), label(a), color=S.BLUE, routes=a.routes) for a, x, y in first[:n]]
    priority = {"terms": [{"attr": "routes"}]}
    if hubs:
        priority["font_classes"] = [{"first": hubs, "scale": 1.15, "weight": "bold"}, {"scale": 1.0}]
    if omission:
        priority["omission"] = omission
    p = S.problem((proj.width, proj.height), "map", items, font=font or S.pick(11.5, 10.5), priority=priority,
                  obstacles={"svg": svg_source(sc)}, leaders={"style": "straight"}, **options)
    merge_avoid(p, {"points": 0.3, "text": "hard"}, {"points": 0.1, "text": "hard"}, ignore_background=True)
    wr.config(name, p, truth=sc.truth(), svg=sc.svg(), png=png_bytes(sc.png()), description=description)


def europe(wr: Writer) -> None:
    airports(wr, "europe", S.pick(Lambert(11.5, 49.5, 4.35, (1200.0, 720.0)), Lambert(9.0, 49.0, 8.6, (400.0, 440.0))),
             S.pick(70, 28), S.pick(20, 8),
             "Europe's airports: the 70 cities with the most flight routes labeled, the first 20 in bold.")


def world(wr: Writer) -> None:
    airports(wr, "world", Miller(-169.0, 72.0, -47.0, S.pick(1200.0, 400.0)), S.pick(90, 14), S.pick(12, 0),
             "The world's airports: the 90 cities with the most flight routes, the first 12 in bold.")


def rules(wr: Writer) -> None:
    """The same problem twice: which labels are left out where not all fit. The names are large and stay close to
    their dots, so that some do not fit: at a distance or in smaller type, almost all do and the rules look alike."""
    for mode, what in (("strict", "a label gives way only to more important ones"),
                       ("prefix", "labels in order of importance, up to the first that does not fit")):
        airports(wr, f"ranking-{mode}", Lambert(8.6, 47.6, S.pick(3.3, 5.0), S.HALF), S.pick(80, 64), 0,
                 f"80 cities by the number of flight routes, omission {mode}: {what}.", font=S.pick(13.5, 11), omission=mode,
                 placement={"models": ["adjacent"]})


SYMBOLS = {M.STAR: S.RED, M.MUSEUM: S.BLUE, M.STAGE: S.BLUE, M.CHURCH: S.BLUE, M.TREE: S.GREEN, M.BED: S.VIOLET}
LEGEND = [("Sight", M.STAR), ("Museum", M.MUSEUM), ("Theatre", M.STAGE), ("Church", M.CHURCH), ("Garden", M.TREE),
          ("Hotel", M.BED)]
STREETS = {"Avenue Princesse Grace", "Boulevard Albert 1er", "Boulevard du Jardin Exotique", "Boulevard Rainier III",
           "Boulevard Princesse Charlotte", "Boulevard des Moulins", "Boulevard d'Italie", "Rue Grimaldi",
           "Avenue de la Costa", "Avenue d'Ostende", "Boulevard Louis II", "Boulevard de Belgique",
           "Avenue de Fontvieille", "Avenue du Port", "Boulevard du Larvotto", "Avenue Albert II",
           "Avenue Saint-Martin", "Avenue de Grande-Bretagne"}


def monaco(wr: Writer) -> None:
    """Places, streets and harbours of one map: names beside points, along lines and in areas."""
    d, view = M.O.load(), S.pick(M.VIEW, M.PHONE_VIEW)
    W, H = view.width, view.height
    img = png_bytes(M.render(d, view), palette=True)
    sc = Scene(W, H, background=None)
    for line in M.border(d, view):
        sc.polyline(line, "border", "border", stroke=M.BORDER, width=1.6, dash="9 3 2 3")
    for x, y in S.pick(((62, 28), (762, 28)), ((215, 20),)):
        sc.text(x, y, "FRANCE", "country", "text", size=13, anchor="middle", fill=M.BORDER)
    sc.text(*S.pick((700, 440), (300, 340)), "Mediterranean Sea", "sea", "text", size=S.pick(15, 12), anchor="middle", fill="#5d8299")
    sc.text(10, H - 10, "© OpenStreetMap contributors", "credit", "text", size=10, fill=CREDIT)
    # legend and north arrow, in the sea
    x0, y0 = S.pick((W - 306, H - 78), (62, H - 92))
    sc.rect(x0 - 14, y0 - 18, 308, 84, "panel", "legend", fill="#ffffff", opacity=0.75)
    symbols = []
    for k, (name, glyph) in enumerate(LEGEND):
        x, y = x0 + 80 * (k // 2), y0 + 24 * (k % 2)
        symbols.append(picture.badge(x, y, 7.0, SYMBOLS[glyph], glyph))
        sc.text(x + 13, y + 4, name, "legendtext", "legend", size=11.5, fill=S.TEXT)
    sc.polyline([(x0 - 6, y0 + 50), (x0 + 24, y0 + 50)], "legendline", "legend", stroke=M.BORDER, width=1.6,
                dash="9 3 2 3")
    sc.text(x0 + 32, y0 + 54, "National border", "legendtext", "legend", size=11.5, fill=S.TEXT)
    a = math.radians(view.angle)
    nx, ny, cx, cy = math.sin(a), -math.cos(a), x0 + 256, y0 + 18
    tip = lambda u, v: (cx + u * nx - v * ny, cy + u * ny + v * nx)  # noqa: E731 (u to the north, v across)
    sc.polygon([[tip(14, 0), tip(-10, 7), tip(-5, 0), tip(-10, -7)]], "north", "legend", fill=S.TEXT)
    sc.text(*tip(23, 0), "N", "legendtext", "legend", size=11.5, anchor="middle", fill=S.TEXT)
    source = svg_source(sc)
    source["source"] = source["source"].replace("</svg>", f'<g class="symbols">{"".join(symbols)}</g></svg>')
    source["classes"].append({"selector": ".symbols *", "class": "legend"})
    where = M.centres(d, view)
    items = []
    for name, glyph, label in M.PLACES:
        if name not in where:
            continue
        x, y = where[name]
        if not (8 <= x <= W - 8 and 8 <= y <= H - 8):
            continue
        text = label or name
        items.append(S.point(name, x, y, 6.5, text, wrap=9 if len(text) > 20 else None, color=SYMBOLS[glyph],
                             icon=glyph, importance=100 - len(items)))
    for name, ring in M.harbours(d, view).items():
        items.append({"id": name, "anchor": {"type": "area", "polygon": [[round(x, 2), round(y, 2)] for x, y in ring]},
                      "label": {"type": "text", "text": name, "font": {"size": 12.5}},
                      "attrs": {"importance": 99, "ink": "#46728c"}, "placement": {"models": ["internal"]}})
    for s in M.O.streets(d, view):
        if s["name"] in STREETS:
            items.append({"id": f"street:{s['name']}", "anchor": {"type": "line", "points": s["points"], "width": 5.0},
                          "label": {"type": "text", "text": s["name"], "font": {"size": 9.5}, "wrap": {"max_lines": 1}},
                          "placement": {"internal": "prefer", "fallback": "none"},
                          "attrs": {"importance": round(s["rank"], 2), "ink": "#6d675e"}})
    p = S.problem((W, H), "map", items, font=S.pick(12, 10.5),
                  priority={"terms": [{"attr": "importance", "normalize": "none"}],
                            "font_classes": [{"first": S.pick(9, 4), "scale": 1.1, "weight": "bold"}, {"scale": 1.0}]},
                  obstacles={"raster": {"source": data_url(img), "mode": "saliency", "scale": 2}, "svg": source},
                  leaders={"style": "straight"})
    merge_avoid(p, {"legend": "hard", "text": "hard", "border": 3.0}, {"legend": "hard", "text": "hard", "border": 0.5})
    wr.config("monaco", p, svg=None, png=img,
              description="Monaco: places, streets and harbours named on a raster map, clear of the national border's "
                          "names and the legend.")


def build(wr: Writer) -> None:
    for make in (europe, world, monaco, rules):
        make(wr)
