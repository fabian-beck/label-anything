"""The Gallery's charts. Each shows one thing the labeling does; its data are those of an earlier scenario or of the
playground."""
from __future__ import annotations

import json
import math
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[3]))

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
    rows = [r for r in GAPMINDER.load(1975) if r["pop"] >= 8e6]
    W, H = S.WIDE
    ax = Axes(46, 40, W - 20, H - 54, (1.2, 8.2), (46.0, 78.0))
    sc = S.scene(S.WIDE)
    S.frame(sc, ax, "Children per woman", "Life expectancy (years)", range(2, 9), range(50, 76, 5))
    S.legend(sc, W - 220, 66, REGIONS, note="1975, area: population")
    credit(sc, 12, H - 14, "start")
    items = []
    for r in rows:  # the largest first, so that the smaller ones are drawn over them
        x, y = ax.px(r["fertility"], r["life_expect"])
        rad = max(3.0, 52.0 * math.sqrt(r["pop"] / rows[0]["pop"]))
        it = S.point(r["country"], x, y, rad, NAMES.get(r["country"], r["country"]),
                     wrap=8 if len(r["country"]) > 14 else None, color=REGIONS[REGION[r["cluster"]]][1], pop=r["pop"])
        if rad >= 24:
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
    order = VOLCANO.ranked(rows)[:28]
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
            sc.circle(*pos(r), 1.6, "gene" if c == S.POINT else "hit", "points",
                      fill=S.CONTEXT if c == S.POINT else c, opacity=0.7)
    S.legend(sc, W - 150, 60, [("more expressed", S.RED), ("less expressed", S.BLUE), ("small change", S.POINT)])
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
    ax = Axes(40, 40, W - 196, H - 34, (2001.0, x1), (0.0, 20.0))
    sc = S.scene(S.HALF)
    S.frame(sc, ax, "", "Unemployment rate (%), mean of twelve months", range(2001, 2011, 1), range(0, 21, 5),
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
                  placement={"models": ["adjacent"], "position_order": ["right"], "fan": "always",
                             "boundary": {"gap": 2}},
                  leaders={"style": "straight"})
    svg_config(wr, "line-ends", p, sc, "Unemployment in 14 industries: the lines named at their ends.",
               {"lines": 2.0}, {"lines": 0.5})


def slopes(wr: Writer) -> None:
    """Two columns of labels, one on either side, in the order of the values."""
    first, last = ({r["country"]: r for r in GAPMINDER.load(y)} for y in (1955, 2005))
    names = sorted(last, key=lambda n: -last[n]["pop"])[:16]
    W, H = S.HALF
    x0, x1 = 214.0, W - 214.0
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
                  placement={"models": ["adjacent"], "fan": "always", "boundary": {"gap": 2}},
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
    ax = Axes(52, 40, W - 18, H - 54, (log(0.55), log(260)), (log(1.6), log(1500)))
    pts = [ax.px(log(m.wmc), log(m.loc)) for m in ms]
    # neighbours are counted with every class at its own place: equal pairs of whole numbers are spread a little
    spread = [ax.px(log(m.wmc + METRICS.jitter(m.name, "x", 0.3)), log(m.loc + METRICS.jitter(m.name, "y", 0.3)))
              for m in ms]
    far = METRICS.knn_outlierness(spread, 5)
    named = [k for k in sorted(range(len(ms)), key=lambda k: (-far[k], ms[k].name)) if "$" not in ms[k].name][:14]
    cells = hexagons([q for k, q in enumerate(pts) if k not in named], 7.0)
    top = max(cells.values())
    sc = S.scene(S.HALF)
    ticks = [1, 3, 10, 30, 100, 300, 1000]
    S.frame(sc, ax, "Methods, weighted by complexity", "Lines of code", [log(v) for v in ticks if v <= 260],
            [log(v) for v in ticks if v >= 3], fmt=lambda v: f"{10 ** v - 1:,.0f}")
    light, dark = (205, 222, 242), (24, 79, 149)
    for (x, y), n in sorted(cells.items()):
        t = math.log1p(n - 1) / math.log1p(top - 1)
        c = "#{:02x}{:02x}{:02x}".format(*(round(a + (b - a) * t) for a, b in zip(light, dark)))
        ring = [(x + 6.6 * math.sin(math.pi / 3 * k), y + 6.6 * math.cos(math.pi / 3 * k)) for k in range(6)]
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
    pos = lambda q: (24 + q[0] * (W - 48), 20 + q[1] * (H - 40))  # noqa: E731
    radius = lambda p: 1.3 + math.sqrt(p["citations"]) / 6.5  # noqa: E731
    sc = S.scene(S.WIDE)
    items = []
    for k, t in enumerate(d["topics"]):
        hull = [tuple(round(v, 2) for v in pos(q)) for q in t["hull"]]
        c = colors[t["color"]]
        fill = "#{:02x}{:02x}{:02x}".format(*(round(255 + (int(c[i:i + 2], 16) - 255) * 0.09) for i in (1, 3, 5)))
        sc.polygon([hull], "topic", "background", fill=fill, stroke=fill, stroke_width=8)
        label = {"type": "text", "text": t["name"], "font": {"size": 12.5, "weight": 700}, "align": "center",
                 "wrap": {"max_width": "8em", "max_lines": 2}}
        items.append({"id": f"topic {k}", "anchor": {"type": "area", "polygon": hull}, "label": label, "tier": 1})
    named = 40
    for p in ps[named:]:
        sc.circle(*pos((p["x"], p["y"])), radius(p), "paper", "points", fill=colors[d["topics"][p["topic"]]["color"]],
                  opacity=0.55)
    sc.text(12, H - 14, "2,384 papers on visualization. Near: similar subjects. Large: often cited.", "note", "text",
            size=11, fill=S.MUTED)
    for k, p in enumerate(ps[:named]):
        head = re.split("[:?]", p["title"])[0].strip()
        it = S.point(f"paper {k}", *pos((p["x"], p["y"])), radius(p), p["title"], wrap=15,
                     color=colors[d["topics"][p["topic"]]["color"]], citations=p["citations"])
        it["label"].update(alternatives=[*([head] if len(head) < len(p["title"]) - 3 else []),
                                         f"{p['author']} {p['year']}"], truncate="end", align="start")
        items.append(it)
    p = S.problem(S.WIDE, "scatter", items, font=11.5, priority={"terms": [{"attr": "citations"}]},
                  degrade=["alternatives", "wrap", "evict_lower", "omit"])
    svg_config(wr, "atlas", p, sc, "2,384 papers on visualization by subject: 16 topics named inside their areas, and "
                                   "the 40 most cited papers by title or shorter.", {"background": "ignore",
                                   "points": 0.4, "lower_items": 2}, {"background": "ignore"})


def build(wr: Writer) -> None:
    for make in (bubbles, volcano, line_ends, slopes, raster, atlas):
        make(wr)
