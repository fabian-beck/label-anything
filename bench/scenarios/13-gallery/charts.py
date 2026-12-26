"""The Gallery's charts. Each shows one thing the labeling does; its data are those of an earlier scenario or of the
playground."""
from __future__ import annotations

import json
import math
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[3]))

from bench.common import fetch  # noqa: E402
from bench.common.scenario import (Axes, Writer, data_url, merge_avoid, png_bytes, svg_source)  # noqa: E402
from bench.scenarios import load_module  # noqa: E402

S = load_module("13", "style")
METRICS = load_module("01", "metrics")
VOLCANO = load_module("02", "build")
GAPMINDER = load_module("03", "build")
LINES = load_module("09", "build")

REGION = {0: 0, 4: 0, 1: 1, 2: 2, 3: 3, 5: 4}  # the data's six clusters in five regions (South and East Asia joined)
REGIONS = [("Asia and Pacific", S.RED), ("Europe and Central Asia", S.BLUE), ("Sub-Saharan Africa", S.VIOLET),
           ("Americas", S.YELLOW), ("Middle East and North Africa", S.GREEN)]
NAMES = {"Hong Kong, China": "Hong Kong"}
ATLAS = Path(__file__).resolve().parents[3] / "ts" / "packages" / "playground" / "data" / "atlas.json"


def svg_config(wr: Writer, name: str, p: dict, sc, description: str, label: dict | None = None,
               leader: dict | None = None) -> None:
    """A picture whose chart is an SVG: grid lines may be covered, axes, texts and the legend may not."""
    p["obstacles"] = {"svg": svg_source(sc)}
    frame = {c: v for c, v in (("grid", "ignore"), ("axes", "hard"), ("text", "hard"), ("legend", "hard"))
             if c in sc.truth()["classes"]}
    merge_avoid(p, {**frame, **(label or {})}, {**frame, **(leader or {})}, ignore_background=True)
    wr.config(name, p, truth=sc.truth(), svg=sc.svg(), png=png_bytes(sc.png()), description=description)


def credit(sc, x: float, y: float, anchor: str) -> None:
    """The attribution that the license of Gapminder's data (CC BY 4.0) asks for."""
    sc.text(x, y, "Data: Gapminder (CC BY 4.0)", "note", "text", size=10, anchor=anchor, fill=S.MUTED)


def bubbles(wr: Writer) -> None:
    """Labels inside the large bubbles, beside the others, on leaders where it is crowded."""
    rows = [r for r in GAPMINDER.load(1975) if r["pop"] >= S.pick(8e6, 2e7)]
    W, H = S.WIDE
    ax = Axes(S.pick(46, 30), 40, W - S.pick(20, 12), H - S.pick(54, 74), (1.2, 8.2), (46.0, 78.0))
    sc = S.scene(S.WIDE)
    S.frame(sc, ax, "Children per woman", "Life expectancy (years)", range(2, 9), range(50, 76, 5))
    S.legend(sc, *S.pick((W - 220, 66), (ax.x0 + 10, ax.y1 - 100)), REGIONS, note="1975, area: population")
    credit(sc, 12, H - 14, "start")
    items = []
    for r in rows:  # the largest first, so that the smaller ones are drawn over them
        x, y = ax.px(r["fertility"], r["life_expect"])
        rad = max(3.0, S.pick(52.0, 32.0) * math.sqrt(r["pop"] / rows[0]["pop"]))
        it = S.point(r["country"], x, y, rad, NAMES.get(r["country"], r["country"]),
                     wrap=8 if len(r["country"]) > 14 else None, color=REGIONS[REGION[r["cluster"]]][1], pop=r["pop"])
        if rad >= S.pick(24, 18):
            it["placement"] = {"internal": "prefer"}
        items.append(it)
    p = S.problem(S.WIDE, "scatter", items,
                  priority={"terms": [{"attr": "pop"}],
                            "font_classes": [{"first": 6, "scale": 1.25, "weight": "bold"}, {"scale": 1.0}]},
                  placement={"models": ["internal", "adjacent", "slider", "distant"], "max_distance": "6em",
                             "stubs": "auto"},
                  leaders={"style": "straight", "max_length": "8em"})
    svg_config(wr, "bubbles", p, sc, "Fertility and life expectancy of the 38 countries with at least 8 million "
                                     "people, 1975: labels inside, beside and on leaders.")


def volcano(wr: Writer) -> None:
    """The most significant of 16,406 points, labeled clear of the cloud."""
    rows = VOLCANO.load_galaxy()
    W, H = S.HALF
    ax = Axes(40, 40, W - 16, H - 54, (-2.35, 2.35), (0.0, 8.3))
    order = VOLCANO.ranked(rows)[:S.pick(28, 14)]
    sel = set(order)
    sc = S.scene(S.HALF)
    S.frame(sc, ax, "Fold change (log2)", "Significance (−log10 p)", range(-2, 3), range(0, 9, 2),
            xfmt=lambda v: f"{v:+g}".replace("-", "−") if v else "0")
    pos = lambda r: ax.px(r["fc"], -math.log10(r["p"]))  # noqa: E731

    def color(r: dict) -> str:
        return S.POINT if r["p"] >= 0.05 or abs(r["fc"]) < 1 else S.RED if r["fc"] > 0 else S.BLUE

    for k, r in enumerate(rows):
        if k not in sel:
            c = color(r)
            sc.circle(*pos(r), S.pick(1.6, 1.2), "gene" if c == S.POINT else "hit", "points",
                      fill=S.CONTEXT if c == S.POINT else c, opacity=0.7)
    S.legend(sc, W - S.pick(150, 112), 60, [("more expressed", S.RED), ("less expressed", S.BLUE), ("small change", S.POINT)])
    items = [S.point(rows[k]["gene"], *pos(rows[k]), 3.6, rows[k]["gene"], color=color(rows[k]),
                     significance=round(-math.log10(rows[k]["p"]), 4)) for k in order]
    p = S.problem(S.HALF, "scatter", items, font=11.5, priority={"terms": [{"attr": "significance"}]})
    svg_config(wr, "volcano", p, sc, "The 28 most significant of 16,406 genes in a volcano plot.")


def line_ends(wr: Writer) -> None:
    """The names of the lines beside their ends, in the order of the ends."""
    series: dict[str, list] = {}
    for r in sorted(json.loads(LINES.member("unemployment-across-industries.json")),
                    key=lambda r: (r["series"], r["year"], r["month"])):
        series.setdefault(r["series"], []).append((LINES.months(r["year"], r["month"]), float(r["rate"])))
    # the mean of the last twelve months: without the seasons, the lines can be followed
    smooth = {n: [(pts[k][0], sum(v for _x, v in pts[k - 11:k + 1]) / 12) for k in range(11, len(pts))]
              for n, pts in series.items()}
    accents = {"Construction": S.RED, "Agriculture": S.YELLOW, "Manufacturing": S.BLUE, "Government": S.GREEN}
    W, H = S.HALF
    x1 = max(x for pts in smooth.values() for x, _ in pts)
    ax = Axes(S.pick(40, 28), 40, W - S.pick(196, 184), H - 34, (2001.0, x1), (0.0, 20.0))
    sc = S.scene(S.HALF)
    S.frame(sc, ax, "", "US unemployment rate (%), mean of twelve months", range(2001, 2011, S.pick(1, 3)), range(0, 21, 5),
            vertical=False)
    for n in sorted(smooth, key=lambda n: (n in accents, n)):
        sc.polyline([ax.px(*q) for q in smooth[n]], "series", "lines", stroke=accents.get(n, S.CONTEXT),
                    width=2.2 if n in accents else 1.4)
    items = []
    for n, pts in sorted(smooth.items()):
        it = S.point(n, *ax.px(*pts[-1]), 3.0, n, color=accents.get(n, S.POINT), last=round(pts[-1][1], 3))
        items.append(it)
    p = S.problem(S.HALF, "scatter", items, font=11.5,
                  priority={"terms": [{"attr": "last"}]},
                  placement={"models": ["adjacent"], "position_order": ["right"], "fan": "always"},
                  leaders={"style": "straight"})
    svg_config(wr, "line-ends", p, sc, "Unemployment in 14 industries of the United States: the lines named at their ends.",
               {"lines": 2.0}, {"lines": 0.5})


def slopes(wr: Writer) -> None:
    """Two columns of labels, one on either side, in the order of the values."""
    first, last = ({r["country"]: r for r in GAPMINDER.load(y)} for y in (1955, 2005))
    names = sorted(last, key=lambda n: -last[n]["pop"])[:S.pick(16, 12)]
    W, H = S.HALF
    x0 = S.pick(214.0, 128.0)
    x1 = W - x0
    ax = Axes(x0, 60, x1, H - 14, (1955.0, 2005.0), (39.0, 84.0))
    sc = S.scene(S.HALF)
    sc.text(12, 26, "Life expectancy (years)", "axistitle", "text", size=12, fill=S.TEXT)
    sc.circle(W - 184, 22, 5, "swatch", "legend", fill=S.BLUE)
    sc.text(W - 174, 26, "gained more than 25 years", "legendtext", "legend", size=11, fill=S.TEXT)
    for x, year in ((x0, "1955"), (x1, "2005")):
        sc.polyline([(x, ax.y0), (x, ax.y1)], "axis", "axes", stroke=S.GRID, width=1.5)
        sc.text(x, 48, year, "year", "text", size=13, anchor="middle", fill=S.TEXT, weight=700)
    credit(sc, W - 12, H - 14, "end")
    items = []
    gain = {n: last[n]["life_expect"] - first[n]["life_expect"] for n in names}
    for n in sorted(names, key=lambda n: gain[n]):
        a, b = ax.px(1955, first[n]["life_expect"]), ax.px(2005, last[n]["life_expect"])
        much = gain[n] > 25
        sc.polyline([a, b], "slope", "lines", stroke=S.BLUE if much else S.CONTEXT, width=2.0 if much else 1.5)
        for side, q, r in (("left", a, first[n]), ("right", b, last[n])):
            v = f"{r['life_expect']:.0f}"
            it = S.point(f"{n} {side}", *q, 3.0, f"{n}  {v}" if side == "left" else f"{v}  {n}",
                         color=S.BLUE if much else S.POINT, pop=r["pop"], years=r["life_expect"])
            it["placement"] = {"position_order": [side]}
            items.append(it)
    p = S.problem(S.HALF, "scatter", items, font=11.5, priority={"terms": [{"attr": "pop"}]},
                  placement={"models": ["adjacent"], "fan": "always"},
                  leaders={"style": "straight"})
    svg_config(wr, "slopes", p, sc, "Life expectancy of the 16 most populous of 62 countries, 1955 and 2005: a "
                                    "column of labels on either side.", {"lines": 2.0}, {"lines": 0.5})


def hexagons(pts, r: float) -> dict[tuple[float, float], int]:
    """The points counted in the cells of a hexagonal grid with the circumradius ``r``, by the cell's centre."""
    dx, dy = math.sqrt(3) * r, 1.5 * r
    out: dict[tuple[float, float], int] = {}
    for x, y in pts:
        best = None
        for j in (math.floor(y / dy), math.floor(y / dy) + 1):
            off = dx / 2 if j % 2 else 0.0
            c = (round((x - off) / dx) * dx + off, j * dy)
            d = (c[0] - x) ** 2 + (c[1] - y) ** 2
            if best is None or d < best[0]:
                best = (d, c)
        out[best[1]] = out.get(best[1], 0) + 1
    return out


def raster(wr: Writer) -> None:
    """The chart is an image: the engine sees its pixels, not its data. Classes without methods are left out."""
    ms = [m for m in METRICS.load_metrics() if m.wmc >= 1]
    W, H = S.HALF
    log = METRICS.log1p_axis
    ax = Axes(S.pick(52, 44), 40, W - 18, H - 54, (log(0.55), log(260)), (log(1.6), log(1500)))
    pts = [ax.px(log(m.wmc), log(m.loc)) for m in ms]
    # neighbours are counted with every class at its own place: equal pairs of whole numbers are spread a little
    spread = [ax.px(log(m.wmc + METRICS.jitter(m.name, "x", 0.3)), log(m.loc + METRICS.jitter(m.name, "y", 0.3)))
              for m in ms]
    far = METRICS.knn_outlierness(spread, 5)
    named = [k for k in sorted(range(len(ms)), key=lambda k: (-far[k], ms[k].name)) if "$" not in ms[k].name][:S.pick(14, 8)]
    cells = hexagons([q for k, q in enumerate(pts) if k not in named], cell := S.pick(7.0, 5.0))
    top = max(cells.values())
    sc = S.scene(S.HALF)
    ticks = [1, 3, 10, 30, 100, 300, 1000]
    S.frame(sc, ax, "Methods, weighted by complexity", "Lines of code", [log(v) for v in ticks if v <= 260],
            [log(v) for v in ticks if v >= 3], fmt=lambda v: f"{10 ** v - 1:,.0f}")
    light, dark = (205, 222, 242), (24, 79, 149)
    for (x, y), n in sorted(cells.items()):
        t = math.log1p(n - 1) / math.log1p(top - 1)
        c = "#{:02x}{:02x}{:02x}".format(*(round(a + (b - a) * t) for a, b in zip(light, dark)))
        ring = [(x + (cell - 0.4) * math.sin(math.pi / 3 * k), y + (cell - 0.4) * math.cos(math.pi / 3 * k))
                for k in range(6)]
        sc.polygon([ring], "cell", "points", fill=c)
    sc.text(W - 22, H - 70, "Darker: more classes", "note", "text", size=11, anchor="end", fill=S.MUTED)
    img = png_bytes(sc.png(scale=2.0, supersample=2), palette=True)
    items = [S.point(ms[k].name, *pts[k], 3.6, ms[k].name.rsplit(".", 1)[-1], color=S.RED, distance=round(far[k], 3))
             for k in named]
    p = S.problem(S.HALF, "scatter", items, font=11.5, priority={"terms": [{"attr": "distance"}]},
                  obstacles={"raster": {"source": data_url(img), "mode": "ink", "class": "ink", "scale": 2}},
                  avoid={"label": {"ink": "hard"}})
    wr.config("raster", p, png=png_bytes(sc.png()),
              description=f"Size and complexity of {len(ms):,} Java classes, the chart given as an image: the 14 most "
                          "unusual classes labeled.")


def atlas(wr: Writer) -> None:
    """Topics named inside their areas, and the most cited papers by their titles or shorter: the playground's atlas."""
    d = json.loads(ATLAS.read_text(encoding="utf-8"))
    ps = [dict(zip(d["papers"], row)) for row in zip(*d["papers"].values())]  # by falling citations
    colors = [S.BLUE, S.YELLOW, S.VIOLET, S.RED]  # they tell neighbours apart, no more
    W, H = S.WIDE
    mx, my = S.pick((24, 20), (10, 16))
    pos = lambda q: (mx + q[0] * (W - 2 * mx), my + q[1] * (H - S.pick(40, 48)))  # noqa: E731
    radius = lambda p: S.pick(1.3, 0.8) + math.sqrt(p["citations"]) / S.pick(6.5, 13)  # noqa: E731
    sc = S.scene(S.WIDE)
    items = []
    for k, t in enumerate(d["topics"]):
        hull = [tuple(round(v, 2) for v in pos(q)) for q in t["hull"]]
        c = colors[t["color"]]
        fill = "#{:02x}{:02x}{:02x}".format(*(round(255 + (int(c[i:i + 2], 16) - 255) * 0.09) for i in (1, 3, 5)))
        sc.polygon([hull], "topic", "background", fill=fill, stroke=fill, stroke_width=S.pick(8, 4))
        label = {"type": "text", "text": t["name"], "font": {"size": S.pick(12.5, 10.5), "weight": 700}, "align": "center",
                 "wrap": {"max_width": "8em", "max_lines": 2}}
        items.append({"id": f"topic {k}", "anchor": {"type": "area", "polygon": hull}, "label": label, "tier": 1,
                      **S.pick({}, {"placement": {"rotation": 0}})})
    named = S.pick(40, 4)
    for p in ps[named:]:
        sc.circle(*pos((p["x"], p["y"])), radius(p), "paper", "points", fill=colors[d["topics"][p["topic"]]["color"]],
                  opacity=0.55)
    sc.text(12, H - 14, "2,384 papers on visualization." + S.pick(" Near: similar subjects. Large: often cited.", ""), "note", "text",
            size=11, fill=S.MUTED)
    for k, p in enumerate(ps[:named]):
        head = re.split("[:?]", p["title"])[0].strip()
        it = S.point(f"paper {k}", *pos((p["x"], p["y"])), radius(p), p["title"], wrap=15,
                     color=colors[d["topics"][p["topic"]]["color"]], citations=p["citations"])
        it["label"].update(alternatives=[*([head] if len(head) < len(p["title"]) - 3 else []),
                                         f"{p['author']} {p['year']}"], align="start")
        it["label"]["wrap"]["truncate"] = "end"
        items.append(it)
    p = S.problem(S.WIDE, "scatter", items, font=11.5, priority={"terms": [{"attr": "citations"}]},
                  degrade=["alternatives", "wrap", "omit"])
    svg_config(wr, "atlas", p, sc, "2,384 papers on visualization by subject: 16 topics named inside their areas, and "
                                   "the 40 most cited papers by title or shorter.", {"background": "ignore",
                                   "points": 0.4, "lower_items": 2}, {"background": "ignore"})


def vega(name: str):
    """A dataset of vega-datasets."""
    return json.loads(fetch.read_tar_member(fetch.ensure("vega-datasets-3.2.1", verbose=False), f"package/data/{name}"))


def tint(color: str, share: float) -> str:
    """``share`` of ``color`` on white."""
    return "#{:02x}{:02x}{:02x}".format(*(round(255 + (int(color[i:i + 2], 16) - 255) * share) for i in (1, 3, 5)))


def co2_curves(step: float = 2.0) -> dict[str, list[tuple[float, float]]]:
    """The phase boundaries of carbon dioxide as (K, bar), by the auxiliary equations of Span and Wagner (1996,
    doi:10.1063/1.555991): sublimation, vaporization and melting pressure."""
    Tt, pt, Tc, pc = CO2

    def sublimation(T):
        d = 1 - T / Tt
        return pt * math.exp(Tt / T * (-14.740846 * d + 2.4327015 * d ** 1.9 - 5.3061778 * d ** 2.9))

    def vaporization(T):
        d = 1 - T / Tc
        return pc * math.exp(Tc / T * (-7.0602087 * d + 1.9391218 * d ** 1.5 - 1.6463597 * d ** 2 - 3.2995634 * d ** 4))

    def melting(T):
        d = T / Tt - 1
        return pt * (1 + 1955.539 * d + 2055.4593 * d * d)

    def curve(p, a, b):
        n = math.ceil((b - a) / step)
        # closer together near ``a``, where the melting pressure rises steeply on the logarithmic axis
        return [(T, p(T)) for T in (a + (b - a) * (k / n) ** 2 for k in range(n + 1))]

    return {"Sublimation": curve(sublimation, 160.0, Tt), "Vaporization": curve(vaporization, Tt, Tc),
            "Melting": curve(melting, Tt, 400.0)}


CO2 = (216.592, 5.1795, 304.1282, 73.773)  # triple and critical point (K, bar)


def phases(wr: Writer) -> None:
    """Areas, curves and points named together: each kind of label finds its place among the others."""
    W, H = S.HALF
    top = 1e4
    ax = Axes(S.pick(48, 46), 40, W - 18, H - 54, (160.0, 400.0), (-1.0, 4.0))
    pos = lambda T, p: ax.px(T, math.log10(p))  # noqa: E731
    Tt, pt, Tc, pc = CO2
    curves = {n: [pos(*q) for q in c if 0.1 <= q[1] <= top] for n, c in co2_curves().items()}
    sub, vap, melt = (curves[n] for n in ("Sublimation", "Vaporization", "Melting"))
    left, right, low, high = ax.x0, ax.x1, ax.y1, ax.y0
    # above the critical temperature, the melting curve bounds the supercritical fluid
    x, y = vap[-1]
    below, above = [q for q in melt if q[0] < x], [q for q in melt if q[0] >= x]
    (x0, y0), (x1, y1) = below[-1], above[0]
    cross = (x, y0 + (x - x0) / (x1 - x0) * (y1 - y0))
    areas = {
        "Solid": ([*sub, *melt, (left, high), (left, low), (sub[0][0], low)], S.BLUE),
        "Liquid": ([*vap, cross, *reversed(below)], S.GREEN),
        "Gas": ([*sub, *vap, (right, y), (right, low), (sub[0][0], low)], S.YELLOW),
        "Supercritical fluid": ([(x, y), (right, y), (right, high), *reversed(above), cross], S.VIOLET),
    }
    sc = S.scene(S.HALF)
    items = []
    for name, (ring, color) in areas.items():
        fill = tint(color, 0.12)
        sc.polygon([ring], "phase", "background", fill=fill, stroke=fill, stroke_width=1)
        items.append({"id": name, "anchor": {"type": "area", "polygon": [[round(a, 2), round(b, 2)] for a, b in ring]},
                      "label": {"type": "text", "text": name, "font": {"size": S.pick(16, 13), "weight": 700}, "align": "center",
                                "wrap": {"max_width": "7em", "max_lines": 2}},
                      "attrs": {"halo": fill}, "tier": 1})
    S.frame(sc, ax, "Temperature (K)", "Pressure (bar)", range(160, 401, S.pick(40, 80)), range(-1, 5),
            fmt=lambda v: f"{10 ** v:,.0f}" if v >= 0 else f"{10 ** v:g}", xfmt=lambda v: f"{v:g}")
    for q in (cross, (right, y)):
        sc.polyline([(x, y), q], "limit", "lines", stroke=S.POINT, width=1.0, dash="4 4")
    for name, c in curves.items():
        sc.polyline(c, "curve", "lines", stroke=S.TEXT, width=2.0)
        items.append({"id": name, "anchor": {"type": "line", "points": [[round(a, 2), round(b, 2)] for a, b in c],
                                             "width": 2}, "label": {"type": "text", "text": name}})
    for name, T, p in (("Triple point", Tt, pt), ("Critical point", Tc, pc), ("Dry ice in air", 194.686, 1.01325)):
        items.append(S.point(name, *pos(T, p), 4.0, f"{name}\n{T:.1f} K, {p:.1f} bar", color=S.TEXT))
    p = S.problem(S.HALF, "scatter", items)
    svg_config(wr, "phases", p, sc, "Phase diagram of carbon dioxide: four phases, three boundaries and three points "
                                    "named.", {"lines": 3.0}, {"lines": 0.5})


def driving(wr: Writer) -> None:
    """A line that turns back on itself: every year beside its point, none on the line."""
    rows = sorted(vega("driving.json"), key=lambda r: r["year"])
    W, H = size = S.pick(S.HALF, (400.0, 520.0))
    ax = Axes(S.pick(46, 38), 40, W - S.pick(18, 12), H - 54, (3500.0, 10500.0), (1.3, 3.4))
    sc = S.scene(size)
    S.frame(sc, ax, "Miles driven per person and year in the US", "Price of a gallon of gasoline (inflation-adjusted $)",
            range(4000, 10001, S.pick(1000, 2000)), [1.5, 2.0, 2.5, 3.0], fmt=lambda v: f"{v:.2f}", xfmt=lambda v: f"{v:,}")
    pts = [ax.px(r["miles"], r["gas"]) for r in rows]
    sc.polyline(pts, "path", "lines", stroke=S.CONTEXT, width=1.8)
    items = []
    for r, q in zip(rows, pts):
        decade = r["year"] % 10 == 0
        items.append(S.point(str(r["year"]), *q, S.pick(4.4, 3.8) if decade else S.pick(2.8, 2.2), str(r["year"]), color=S.BLUE,
                             decade=int(decade)))
    p = S.problem(size, "scatter", items, font=S.pick(11, 10.5),
                  priority={"terms": [{"attr": "decade", "normalize": "none"}],
                            "font_classes": [{"first": 6, "scale": 1.15, "weight": "bold"}, {"scale": 1.0}]})
    svg_config(wr, "driving", p, sc, "Driving and the price of gasoline in the United States, 1956 to 2010: all 55 "
                                     "years beside their points.", {"lines": 3.0}, {"lines": 0.5})


def squarify(values: list[float], x: float, y: float, w: float, h: float) -> list[tuple[float, float, float, float]]:
    """Rectangles with areas in the ratio of ``values`` (falling), as square as rows allow (Bruls et al. 2000)."""
    out, k = [], 0
    while k < len(values):
        scale = w * h / sum(values[k:])
        side = min(w, h)

        def worst(row):
            t = sum(row) * scale / side
            return max(max(v * scale / t / t, t * t / (v * scale)) for v in row)

        n = 1
        while k + n < len(values) and worst(values[k:k + n + 1]) <= worst(values[k:k + n]):
            n += 1
        row = values[k:k + n]
        t, at = sum(row) * scale / side, 0.0
        for v in row:
            d = v * scale / t
            out.append((x, y + at, t, d) if w >= h else (x + at, y, d, t))
            at += d
        x, y, w, h = (x + t, y, w - t, h) if w >= h else (x, y + t, w, h - t)
        k += n
    return out


def treemap(wr: Writer) -> None:
    """Cells of every size: name and size where both fit, the name alone in smaller cells, nothing in the smallest."""
    nodes = {n["id"]: n for n in vega("flare.json")}

    def package(n):
        while nodes[n["parent"]].get("parent") is not None:
            n = nodes[n["parent"]]
        return n["name"]

    groups: dict[str, list[dict]] = {}
    classes = [n for n in nodes.values() if n.get("size")]
    if S.PHONE:  # the largest: most of the others' cells would be too small for a name
        classes = sorted(classes, key=lambda n: (-n["size"], n["id"]))[:75]
    for n in classes:
        groups.setdefault(package(n), []).append(n)
    W, H = size = S.pick(S.WIDE, (400.0, 560.0))
    head, foot = S.pick(21.0, 17.0), 26.0
    order = sorted(groups, key=lambda g: -sum(n["size"] for n in groups[g]))
    boxes = squarify([sum(n["size"] for n in groups[g]) for g in order], m := S.pick(10, 2), 8, W - 2 * m, H - 8 - foot)
    colors = [S.BLUE, S.YELLOW, S.GREEN, S.RED, S.VIOLET]  # they tell neighbours apart, no more
    sc = S.scene(size)
    items = []

    def cell(iid, x, y, w, h, label, **more):
        ring = [[round(a, 2), round(b, 2)] for a, b in ((x, y), (x + w, y), (x + w, y + h), (x, y + h))]
        items.append({"id": iid, "anchor": {"type": "area", "polygon": ring}, "label": {"type": "text", **label}, **more})

    for k, (g, (x, y, w, h)) in enumerate(zip(order, boxes)):
        c = colors[k % len(colors)]
        cell(f"package {g}", x + 1, y, w - 2, head, {"text": g, "font": {"size": S.pick(12.5, 10.5), "weight": 700}}, tier=1)
        fill = tint(c, 0.28)
        ns = sorted(groups[g], key=lambda n: (-n["size"], n["id"]))
        for n, (a, b, u, v) in zip(ns, squarify([n["size"] for n in ns], x + 1, y + head, w - 2, h - head - 3)):
            sc.rect(a + 0.75, b + 0.75, max(u - 1.5, 0.5), max(v - 1.5, 0.5), "cell", "background", fill=fill)
            cell(f"{n['name']} {n['id']}", a + 1.5, b + 1.5, max(u - 3, 0.5), max(v - 3, 0.5),
                 {"text": f"{n['name']} {n['size'] / 1000:.1f}\u00a0kB", "alternatives": [n["name"]], "align": "center"},
                 attrs={"size": n["size"], "halo": fill})
    sc.text(12, H - 9, S.pick("The 220 classes of the software library Flare by package. Area: size of the source code.",
                              "The 75 largest classes of the library Flare. Area: size of the code."), "note",
            "text", size=11, fill=S.MUTED)
    p = S.problem(size, "scatter", items, font=S.pick(11, 10), priority={"terms": [{"attr": "size"}]},
                  placement={"fallback": "none", "rotation": 0, "inner_padding": 1},
                  degrade=["wrap", "alternatives", "shrink:0.85", "omit"],
                  degrade_options={"min_font_size": S.pick(9, 8)})
    svg_config(wr, "treemap", p, sc, "A treemap of Flare's 220 classes: names and sizes inside the cells that hold them.")


def build(wr: Writer) -> None:
    for make in (bubbles, volcano, line_ends, slopes, raster, atlas, phases, driving, treemap):
        make(wr)
