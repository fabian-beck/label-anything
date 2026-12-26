"""The problems of the public comparison (``python -m bench.compare build``).

Every problem is the one task all compared tools support: **points with a round mark, one fixed text box per
point, labels that keep off each other and off the marks**. A problem holds nothing but data:

* the canvas and, on a chart, the area the labels stay in (``canvas.region``: the plot; on the line chart also a
  strip to its right),
* the labeled points in one type size, each with its mark radius and an explicit importance
  (``item.priority``; every tool gets the points in that order),
* two settings that keep the task the same for every tool: ``placement.internal: "never"`` (no label inside
  its own mark) and the default ladder without ``alternatives`` and ``wrap`` (the label box is fixed).

No preset, no type sizes by importance, no tiers, no per-problem tuning: Label Anything runs these problems
with its defaults, as the other tools run them with theirs. The unlabeled data points, the edges of the graphs, the
lines of the line chart, the path of the connected scatterplot, axes, grid lines, thresholds and country outlines are
drawn behind the result and told to no method, Label Anything included: the other tools know obstacles only as
forbidden areas, where Label Anything pays a cost for covering them, so avoiding them cannot be compared fairly. The
manifest counts the unlabeled points and the lines (``points``, ``lines``) for the page.

The data is that of the regression suite's scenarios (``bench/scenarios``: fetch it with
``python -m bench.scenarios fetch``); the problems are written to ``bench/out/compare/<group>/``.
"""
from __future__ import annotations

import csv
import io
import json
import math

from ..common import fetch, paths
from ..common.geo import Equirect
from ..common.scenario import Axes, Writer, png_bytes
from ..common.scene import Scene
from ..common.text import font
from ..scenarios import load_module

TEXT_STEPS = ("alternatives", "wrap", "truncate")
"""The ladder steps that change the text of a label, which the problems leave out."""


def ladder() -> list[str]:
    """The default ladder (``spec/defaults.md``) without the steps that change the text: the distant searches and
    ``omit``."""
    from ..common.spec import aggressiveness_table

    return [s for s in aggressiveness_table()["medium"]["degrade"] if s.split(":")[0] not in TEXT_STEPS]


FIXED = {"placement": {"internal": "never"}, "degrade": ladder()}
"""The two settings every problem carries (see the module text)."""
GREY = "#8d98a3"
GRAM_COLORS = {"positive": "#4f6fae", "negative": "#c0504d"}
"""The Gram staining of the bacteria: drawn by the renderer, read by no tool."""


def problem(width: float, height: float, font_size: float, items: list[dict],
            region: tuple[float, float, float, float] | None = None) -> dict:
    canvas = {"width": width, "height": height}
    if region is not None:
        x0, y0, x1, y1 = region
        canvas["region"] = [x0, y0, x1 - x0, y1 - y0]
    p = {"version": "1", "canvas": canvas, "defaults": {"font": {"size": font_size}}, "items": items,
         "placement": dict(FIXED["placement"]), "degrade": list(FIXED["degrade"])}
    return p


def point_item(iid: str, x: float, y: float, r: float, text: str, priority: float, color: str | None = None) -> dict:
    it = {"id": iid, "anchor": {"type": "point", "x": round(x, 3), "y": round(y, 3),
                                "mark": {"shape": "circle", "r": r}},
          "label": {"type": "text", "text": text}, "priority": round(priority, 6)}
    if color:
        it["attrs"] = {"color": color}  # drawn by the renderer, read by no tool
    return it


def backdrop(sc: Scene, pts=(), r: float = 0.0, fill: str = GREY, opacity: float = 0.7) -> dict:
    """The drawing behind a result: the scene with the unlabeled points on it."""
    for x, y in pts:
        sc.circle(x, y, r, "pt", "points", fill=fill, opacity=opacity)
    return {"svg": sc.svg(), "png": png_bytes(sc.png())}


# ---------------------------------------------------------------------------
# charts
# ---------------------------------------------------------------------------
def antibiotics(wr: Writer) -> None:
    """A small chart with few points and long names (vega-datasets ``burtin.json``): the doses of two antibiotics
    that stop each of 16 bacteria. Bacteria that respond alike lie close together, so their names compete for the same
    space although most of the plot is empty. The priority is a bacterium's distance from its neighbors, as for the
    software metrics."""
    M = load_module("01", "metrics")
    tgz = fetch.ensure("vega-datasets-3.2.1", verbose=False)
    rows = json.loads(fetch.read_tar_member(tgz, "package/data/burtin.json"))
    W, H = 560.0, 420.0  # a figure in a column of text
    plot = (70.0, 20.0, W - 20.0, H - 55.0)
    ax = Axes(*plot, (0.0005, 2000.0), (0.0005, 100.0), xlog=True, ylog=True)
    pos = [ax.px(q["Penicillin"], q["Neomycin"]) for q in rows]
    iso = M.knn_outlierness(pos, 5)
    items = [point_item(q["Bacteria"], *xy, 4.0, q["Bacteria"], v, GRAM_COLORS[q["Gram_Staining"]])
             for q, xy, v in zip(rows, pos, iso)]
    items.sort(key=lambda it: (-it["priority"], it["id"]))
    sc = Scene(W, H, background="#ffffff")
    ax.decorate(sc, xlabel="Minimum inhibitory concentration of penicillin (log scale)",
                ylabel="Minimum inhibitory concentration of neomycin (log scale)", size=10.0)
    wr.config(f"antibiotics-{len(items)}", problem(W, H, 11.0, items, plot), **backdrop(sc), kind="scatterplot",
              title=f"Antibiotics: {len(items)} bacteria",
              description=f"The lowest concentrations of penicillin and of neomycin that stop each of {len(items)} "
                          "bacteria, blue if Gram-positive and red if Gram-negative; every one is named.")


METRICS_N = (30, 100)
VOLCANO_N = (50,)
GAPMINDER_N = 20


def metrics(wr: Writer) -> None:
    """Outliers of a software-metrics scatterplot (the data of scenario 01), named by their class."""
    B = load_module("01", "build")
    M = B.M
    ms = M.load_metrics()
    ax, pts, xt, yt = B.chart(ms, lambda m: m.cbo, lambda m: m.rfc, "CBO", "RFC")
    outl = M.knn_outlierness(pts, 5)
    order = sorted(range(len(ms)), key=lambda k: (-outl[k], ms[k].name))
    for n in METRICS_N:
        sel = order[:n]
        rest = [pts[k] for k in range(len(ms)) if k not in set(sel)]
        items = [point_item(ms[k].name, *pts[k], 3.0, ms[k].name.rsplit(".", 1)[-1], outl[k]) for k in sel]
        sc = B.decorated_scene(ax, xt, yt, "Coupling between objects (CBO)", "Response for a class (RFC)")
        wr.config(f"metrics-{n}", problem(B.W, B.H, 10.0, items, B.PLOT),
                  **backdrop(sc, rest, 2.5), points=len(rest), kind="scatterplot",
                  title=f"Software metrics: {n} outlier classes",
                  description=f"Coupling against response for the {len(ms):,} Java classes of React Native; the "
                              f"{n} classes farthest from their neighbors are named.")


def volcano(wr: Writer) -> None:
    """The most significant genes of a volcano plot (the data of scenario 02)."""
    B = load_module("02", "build")
    rows = B.load_galaxy()
    ax = B.axes_for(rows)
    order = B.ranked(rows)

    def pos(r):
        return ax.px(r["fc"], -math.log10(r["p"]))

    for n in VOLCANO_N:
        sel = set(order[:n])
        rest = [pos(r) for k, r in enumerate(rows) if k not in sel]
        items, seen = [], {}
        for k in order[:n]:
            r = rows[k]
            seen[r["gene"]] = seen.get(r["gene"], 0) + 1
            iid = r["gene"] if seen[r["gene"]] == 1 else f"{r['gene']}#{seen[r['gene']]}"
            items.append(point_item(iid, *pos(r), 3.0, r["gene"], -math.log10(r["p"]), B.gene_color(r)))
        sc = Scene(B.W, B.H, background="#ffffff")
        ax.decorate(sc, xlabel="log2 fold change", ylabel="-log10 p value", size=10.0)
        wr.config(f"volcano-{n}", problem(B.W, B.H, 10.0, items, B.PLOT),
                  **backdrop(sc, rest, 1.8), points=len(rest), kind="scatterplot", title=f"Volcano plot: the top {n} genes",
                  description=f"A differential expression table of {len(rows):,} genes; the {n} most significant "
                              "are named.")


def gapminder(wr: Writer) -> None:
    """A bubble chart with marks of very different sizes (the data of scenario 03)."""
    B = load_module("03", "build")
    rows = B.load(2005)
    labeled = {r["country"] for r in rows[:GAPMINDER_N]}
    ax = Axes(*B.PLOT, (0.8, 8.4), (30.0, 86.0))
    pmax = rows[0]["pop"]
    items = []
    sc = Scene(B.W, B.H, background="#ffffff")
    ax.decorate(sc, xlabel="Fertility (babies per woman)", ylabel="Life expectancy (years)", size=10.0)
    for r in rows:  # largest first
        x, y = ax.px(r["fertility"], r["life_expect"])
        rad = B.radius(r["pop"], pmax)
        if r["country"] in labeled:
            items.append(point_item(r["country"], x, y, rad, r["country"], math.log1p(r["pop"]),
                                    B.COLORS[r["cluster"]]))
        else:
            sc.circle(x, y, rad, "bubble", "points", fill=B.COLORS[r["cluster"]], opacity=0.55, stroke="#ffffff",
                      stroke_width=0.5)
    wr.config("gapminder-2005", problem(B.W, B.H, 11.0, items, B.PLOT), **backdrop(sc),
              points=len(rows) - len(items), kind="bubble chart", title=f"Gapminder 2005: {GAPMINDER_N} countries",
              description=f"Life expectancy against fertility for {len(rows)} countries, bubble area by population; "
                          f"the {GAPMINDER_N} most populous countries are named, beside their bubbles.")


MOVIES_N = (50,)


def movies(wr: Writer) -> None:
    """A map of films (vega-datasets ``movies.json``): the UMAP layout (``common.umap``) of every film by its two
    ratings, its year, its budget and its IMDB votes (standardized) and its genre (one column per genre, 0 or 1):
    clusters by genre with narrow gaps between them, and no wide empty space where labels could go. The best-known
    film of each neighbourhood is named: in the order of their votes, a film is named unless one already named lies
    within ``0.5·sqrt(plot area / n)``. Unlike the outliers of the other scatterplots, most named films lie inside a
    crowd of unlabeled ones."""
    import numpy as np

    from ..common.umap import umap

    tgz = fetch.ensure("vega-datasets-3.2.1", verbose=False)
    rows = [q for q in json.loads(fetch.read_tar_member(tgz, "package/data/movies.json"))
            if q.get("Title") is not None and q.get("IMDB Rating") is not None
            and q.get("Rotten Tomatoes Rating") is not None and q.get("Production Budget") and q.get("IMDB Votes")
            and q.get("Major Genre")]
    rows.sort(key=lambda q: (-q["IMDB Votes"], str(q["Title"])))
    x = np.array([[q["IMDB Rating"], q["Rotten Tomatoes Rating"], int(q["Release Date"][-4:]),
                   math.log(q["Production Budget"]), math.log(q["IMDB Votes"])] for q in rows])
    genres = sorted({q["Major Genre"] for q in rows})
    onehot = np.array([[float(q["Major Genre"] == g) for g in genres] for q in rows])
    y = umap(np.hstack([(x - x.mean(axis=0)) / x.std(axis=0), onehot]), k=20, min_dist=0.5, seed=1)
    W, H = 760.0, 760.0
    plot = (24.0, 24.0, W - 24.0, H - 24.0)
    lo, hi = y.min(axis=0), y.max(axis=0)
    pos = [(plot[0] + 6 + (u - lo[0]) / (hi[0] - lo[0]) * (plot[2] - plot[0] - 12),
            plot[1] + 6 + (v - lo[1]) / (hi[1] - lo[1]) * (plot[3] - plot[1] - 12)) for u, v in y]
    for n in MOVIES_N:
        reach = 0.5 * math.sqrt((plot[2] - plot[0]) * (plot[3] - plot[1]) / n)
        named: list[int] = []
        for k in range(len(rows)):
            if all(math.dist(pos[k], pos[j]) >= reach for j in named):
                named.append(k)
                if len(named) == n:
                    break
        items, seen = [], {}
        for k in named:
            title = str(rows[k]["Title"])
            seen[title] = seen.get(title, 0) + 1
            iid = title if seen[title] == 1 else f"{title}#{seen[title]}"
            items.append(point_item(iid, *pos[k], 3.0, title, math.log10(rows[k]["IMDB Votes"])))
        rest = [pos[k] for k in range(len(rows)) if k not in set(named)]
        sc = Scene(W, H, background="#ffffff")
        sc.polyline([(plot[0], plot[1]), (plot[2], plot[1]), (plot[2], plot[3]), (plot[0], plot[3]),
                     (plot[0], plot[1])], "frame", "axes", stroke="#c8c8c8", width=1.0)
        wr.config(f"movies-umap-{n}", problem(W, H, 10.0, items, plot),
                  **backdrop(sc, rest, 2.5), points=len(rest), kind="embedding", title=f"A map of films: {n} named",
                  description=f"The UMAP layout of {len(rows):,} films by their ratings, year, budget, votes and "
                              f"genre; the best-known film of each of {n} neighborhoods is named.")


REGION_CLUSTER = {"south_asia": 0, "europe_central_asia": 1, "sub_saharan_africa": 2, "america": 3,
                  "east_asia_pacific": 4, "middle_east_north_africa": 5}
"""The regions of ``gapminder-health-income.csv`` as the clusters of scenario 03, whose names and colors they take."""


def swarm(xs: list[float], d: float) -> list[float]:
    """Offsets across the axis that keep circles of diameter ``d`` at ``xs`` apart: in the order of ``xs``, each
    circle takes the offset nearest the axis (on a tie, the one above it) at which it touches no circle before it."""
    off: dict[int, float] = {}
    for k in sorted(range(len(xs)), key=lambda k: (xs[k], k)):
        x = xs[k]
        near = [(xs[j], off[j]) for j in off if abs(xs[j] - x) < d]
        cands = {0.0}
        for xj, yj in near:
            h = math.sqrt(d * d - (xj - x) ** 2)
            cands |= {yj - h, yj + h}
        off[k] = min((c for c in cands if all((xj - x) ** 2 + (yj - c) ** 2 >= d * d - 1e-6 for xj, yj in near)),
                     key=lambda c: (abs(c), c))
    return [off[k] for k in range(len(xs))]


BEESWARM_POP = 10_000_000
"""The population from which a country is in the beeswarm: 87 of 187 countries, with 95% of the people."""


def beeswarm(wr: Writer) -> None:
    """The larger countries of the world by income as a beeswarm (vega-datasets ``gapminder-health-income.csv``): one dot
    per country, packed along a log axis, colored by region; every one is named, the most populous first."""
    B = load_module("03", "build")
    tgz = fetch.ensure("vega-datasets-3.2.1", verbose=False)
    raw = fetch.read_tar_member(tgz, "package/data/gapminder-health-income.csv").decode("utf-8")
    rows = sorted((q for q in csv.DictReader(io.StringIO(raw)) if int(q["population"]) >= BEESWARM_POP),
                  key=lambda q: (-int(q["population"]), q["country"]))
    W, H, r, sw = 1000.0, 420.0, 8.0, 5.0  # the radius of a dot and of a swatch of the legend
    plot = (40.0, 36.0, 960.0, 360.0)
    ax = Axes(*plot, (500.0, 150000.0), (0.0, 1.0), xlog=True)
    xs = [ax.px(float(q["income"]), 0.0)[0] for q in rows]
    cy = (plot[1] + plot[3]) / 2
    pos = [(x, cy + dy) for x, dy in zip(xs, swarm(xs, 2 * r + 1))]
    sc = Scene(W, H, background="#ffffff")
    for v in (500, 1000, 2000, 5000, 10000, 20000, 50000, 100000):
        x = ax.px(v, 0.0)[0]
        sc.polyline([(x, plot[1]), (x, plot[3])], "gridline", "grid", stroke="#e3e3e3", width=1.0)
        sc.polyline([(x, plot[3]), (x, plot[3] + 5)], "tick", "axes", stroke="#555555", width=1.0)
        sc.text(x, plot[3] + 17, f"${v // 1000}k" if v >= 1000 else f"${v}", "ticklabel", "text", size=10.0,
                anchor="middle", fill="#555555")
    sc.polyline([(plot[0], plot[3]), (plot[2], plot[3])], "axis", "axes", stroke="#555555", width=1.0)
    sc.text((plot[0] + plot[2]) / 2, plot[3] + 40, "Income per person (GDP per capita, PPP dollars, log scale)",
            "axistitle", "text", size=11.0, anchor="middle", fill="#333333")
    f, x = font(400), plot[0]
    for c in sorted(B.REGIONS):  # the legend, above the plot
        sc.circle(x + sw, 18, sw, "swatch", "legend", fill=B.COLORS[c])
        sc.text(x + 2 * sw + 5, 21.5, B.REGIONS[c], "legendtext", "text", size=10.0, fill="#333333")
        x += 2 * sw + 5 + f.width(B.REGIONS[c], 10.0) + 18
    items = [point_item(q["country"], *p, r, q["country"], math.log1p(int(q["population"])),
                        B.COLORS[REGION_CLUSTER[q["region"]]]) for q, p in zip(rows, pos)]
    wr.config("income-beeswarm", problem(W, H, 10.0, items, plot), **backdrop(sc), kind="beeswarm",
              title=f"Income per person: {len(rows)} countries",
              description=f"GDP per person of the {len(rows)} countries with at least {BEESWARM_POP // 10 ** 6} million "
                          "people, one dot each on a log axis, colored by region; every one is named.")


def life_lines(wr: Writer) -> None:
    """A line chart named at the ends of its lines (the data and chart of scenario 09's ``life-62-boundary``): life
    expectancy of 62 countries, 1955–2005. The ends crowd at the right edge of the plot, where a strip is left for
    the labels."""
    B = load_module("09", "build")
    G03 = load_module("03", "build")
    rows = json.loads(B.member("gapminder.json"))
    series: dict[str, list] = {}
    cluster, pop = {}, {}
    for q in sorted(rows, key=lambda q: (q["country"], q["year"])):
        series.setdefault(q["country"], []).append((float(q["year"]), float(q["life_expect"])))
        cluster[q["country"]], pop[q["country"]] = q["cluster"], q["pop"]  # the last year's population
    colors = {name: G03.COLORS[cluster[name]] for name in series}
    first, last = min(q["year"] for q in rows), max(q["year"] for q in rows)
    W, H = 900.0, 1040.0
    plot = (60.0, 40.0, 640.0, 980.0)
    ax, sc = B.chart(series, W, H, plot, (20.0, 85.0), "Year", "Life expectancy (years)", colors, xstep=10)
    x = plot[0]
    for c in sorted(G03.REGIONS):  # the legend, above the plot
        sc.circle(x + 4.5, 18, 4.5, "swatch", "legend", fill=G03.COLORS[c])
        sc.text(x + 14, 21.5, G03.REGIONS[c], "legendtext", "text", size=10.0, fill="#333333")
        x += 14 + font(400).width(G03.REGIONS[c], 10.0) + 18
    items = [point_item(name, *ax.px(*pts[-1]), 2.5, name, math.log1p(pop[name]), colors[name])
             for name, pts in sorted(series.items())]
    region = (plot[0], plot[1], W - 10.0, plot[3])  # the plot and a strip to its right for the labels
    wr.config(f"life-expectancy-{len(items)}", problem(W, H, 10.0, items, region), **backdrop(sc),
              lines=len(series), kind="line chart", title=f"Life expectancy: {len(items)} countries, {first}–{last}",
              description=f"One line per country from {first} to {last}, colored by region, each named at its end in "
                          "a strip to the right of the plot.")


PHILLIPS_YEARS = (1948, 2024)
"""The years of the Phillips curve: from the first year of BLS's postwar household survey to the last whose twelve
monthly CPI values are all there (October 2025 was not surveyed, during the federal government shutdown)."""
DECADES = ("#440154", "#482173", "#433e85", "#38588c", "#2d708e", "#25858e", "#1e9b8a", "#2ab07f", "#52c569")
"""One colour per decade, 1940s to 2020s (viridis, without its lightest end): drawn by the renderer, read by no tool."""


def phillips_table() -> list[dict]:
    """The US unemployment rate and inflation of each year of ``PHILLIPS_YEARS``: BLS's annual average unemployment
    rate (CPS table A-1) and the change of the annual average of the monthly CPI-U from the year before (%)."""
    rate = {int(r["year"]): float(r["unemployed_percent"])
            for r in csv.DictReader(io.StringIO(fetch.ensure("bls-employment-us", verbose=False).read_text("utf-8")))}
    months: dict[int, list[float]] = {}
    for r in csv.DictReader(io.StringIO(fetch.ensure("bls-cpi-us", verbose=False).read_text("utf-8"))):
        months.setdefault(int(r["Date"][:4]), []).append(float(r["Index"]))
    avg = {y: sum(v) / len(v) for y, v in months.items() if len(v) == 12}
    first, last = PHILLIPS_YEARS
    missing = [y for y in range(first - 1, last + 1) if y not in avg or (y >= first and y not in rate)]
    if missing:
        raise ValueError(f"Phillips curve: no complete year of data for {missing}")
    return [{"year": y, "unemployment": rate[y], "inflation": 100.0 * (avg[y] / avg[y - 1] - 1.0)}
            for y in range(first, last + 1)]


def phillips(wr: Writer) -> None:
    """A connected scatterplot: the US Phillips curve, unemployment against inflation, one point per year joined in
    the order of the years, every year named. The labeled points are a sequence on a path that runs through each
    of them and crosses itself; the neighbours of a year in
    the picture are often other years than those before and after it, so a label beside the wrong point names the
    wrong year. The priority is a year's distance from its neighbours, as for the software metrics: the extremes
    (1974–1975, 1980–1982, 2009, 2020, 2022) first. Data: BLS (``bls-employment-us``, ``bls-cpi-us``)."""
    M = load_module("01", "metrics")
    rows = phillips_table()
    W, H = 680.0, 500.0  # a chart as wide as an article's column of text, where connected scatterplots appear
    plot = (78.0, 24.0, W - 24.0, H - 62.0)
    ax = Axes(*plot, (2.5, 10.5), (-2.0, 14.0))
    pos = [ax.px(r["unemployment"], r["inflation"]) for r in rows]
    iso = M.knn_outlierness(pos, 5)
    items = [point_item(str(r["year"]), *q, 3.0, str(r["year"]), v, DECADES[r["year"] // 10 - 194])
             for r, q, v in zip(rows, pos, iso)]
    items.sort(key=lambda it: (-it["priority"], it["id"]))
    sc = Scene(W, H, background="#ffffff")
    ax.decorate(sc, xlabel="Unemployment rate (%)", ylabel="Inflation, consumer prices (%)", size=10.0)
    sc.polyline([(plot[0], ax.px(2.5, 0.0)[1]), (plot[2], ax.px(2.5, 0.0)[1])], "zero", "axes", stroke="#9aa3ad",
                width=1.0)
    sc.polyline(pos, "path", "lines", stroke="#9aa3ad", width=1.5)
    first, last = PHILLIPS_YEARS
    wr.config("phillips-curve", problem(W, H, 10.0, items, plot), **backdrop(sc), lines=1,
              kind="connected scatterplot", title=f"US Phillips curve: {len(items)} years, {first}–{last}",
              description=f"Unemployment against inflation in the United States, one point per year from {first} to "
                          f"{last}, joined in the order of the years and colored by decade; every year is named.")


# ---------------------------------------------------------------------------
# maps
# ---------------------------------------------------------------------------
def airports(wr: Writer) -> None:
    """The busiest airports of the world and of a window on Europe (the data of scenario 05: routes of June 2014), the
    others as dots. The map of the world comes twice, with 100 and with 300 airports: the same picture shows how a tool
    copes with more labels."""
    A = load_module("05", "airports")
    B = load_module("05", "build")
    aps = [a for a in A.load_airports() if A.WORLD.lat1 + 0.5 <= a.lat <= A.WORLD.lat0 - 0.5]
    countries = A.load_countries()
    ids = B.unique_ids(aps)

    def config(name, proj, vis, n, label_fn, font, graticule, tol, title, description):
        sc = A.map_scene(proj, proj.width, proj.height, countries, graticule=graticule, tol=tol)
        rest = [proj(a.lon, a.lat) for a in vis[n:]]
        items = [point_item(ids[a.id], *proj(a.lon, a.lat), B.hub_radius(a.routes), label_fn(a),
                            math.log1p(a.routes)) for a in vis[:n]]
        wr.config(name, problem(proj.width, proj.height, font, items),
                  **backdrop(sc, rest, 1.2, fill="#8a8a8a", opacity=1.0), points=len(rest), kind="map", title=title,
                  description=description)

    world = Equirect(-180.0, 180.0, 84.0, -58.0, 2160.0, 852.0)
    world_vis = [a for a in aps if B.in_window(a, world, world.width, world.height)]

    def of_world(n):
        config(f"airports-world-{n}", world, world_vis, n, lambda a: a.code, 8.0, 30.0, 0.35,
               f"The world's {n} busiest airports",
               f"IATA codes of the {n} airports with the most routes in 2014; the other {len(world_vis) - n:,} "
               "airports are dots.")

    of_world(100)
    eu = Equirect(-12.0, 32.0, 61.0, 35.0, 1320.0, 780.0)
    vis = [a for a in aps if B.in_window(a, eu, eu.width, eu.height)]
    cities: dict[str, int] = {}
    for a in vis[:100]:
        cities[a.city] = cities.get(a.city, 0) + 1
    config("airports-europe-100", eu, vis, 100,
           lambda a: a.city if cities.get(a.city, 0) == 1 else f"{a.city} ({a.code})", 10.0, 10.0, 0.4,
           "The 100 busiest airports in and around Europe",
           f"City names of the 100 airports on this map with the most routes in 2014; the other {len(vis) - 100:,} are "
           "dots.")
    of_world(300)


# ---------------------------------------------------------------------------
# graph
# ---------------------------------------------------------------------------
def lesmis(wr: Writer) -> None:
    """The characters of Les Misérables as a node-link diagram (the data of scenario 07)."""
    B = load_module("07", "build")
    G, pos = B.lesmis()
    W, H = 1000.0, 760.0
    items = []
    for n in sorted(G.nodes()):
        deg = G.degree(n)
        items.append(point_item(G.nodes[n]["name"], *pos[n], round(3 + 1.5 * math.sqrt(deg), 3),
                                B.display_name(G.nodes[n]["name"]), float(deg),
                                B.GROUP_COLORS[G.nodes[n]["group"] % len(B.GROUP_COLORS)]))
    edges = B.edge_layer(G, pos)
    sc = Scene(W, H, background="#ffffff")
    for line in edges["polylines"]:
        sc.polyline([tuple(q) for q in line], "edge", "lines", stroke="#b9c0c7", width=edges["width"])
    wr.config("lesmis", problem(W, H, 10.0, items), **backdrop(sc), lines=len(edges["polylines"]), kind="node-link diagram",
              title="Les Misérables: 77 characters",
              description="The co-occurrence network of the novel's characters in a force layout, node size by "
                          "the number of neighbors; every character is named.")


def flare(wr: Writer) -> None:
    """The import network of the Flare toolkit (the data of scenario 07): larger and denser than Les Misérables,
    with long names; the most connected classes are named."""
    B = load_module("07", "build")
    F = B.flare()
    pos = B.flare_force(F)
    labeled = B.flare_labeled(F)
    color = B.package_colors(F)
    W, H = B.FLARE_W, B.FLARE_H
    edges = B.edge_layer(F, pos, 0.6)
    sc = Scene(W, H, background="#ffffff")
    for line in edges["polylines"]:
        sc.polyline([tuple(q) for q in line], "edge", "lines", stroke="#b4bcc4", width=edges["width"], opacity=0.7)
    items = []
    for n in sorted(F.nodes()):
        name, r, c = F.nodes[n]["name"], B.flare_radius(F, n), color[F.nodes[n]["package"]]
        if n in labeled:
            items.append(point_item(name, *pos[n], r, name, float(F.degree(n)), c))
        else:
            sc.circle(*pos[n], r, "node", "points", fill=c, opacity=0.75, stroke="#ffffff", stroke_width=0.6)
    wr.config("flare-imports", problem(W, H, 9.0, items), **backdrop(sc), points=F.number_of_nodes() - len(items),
              lines=len(edges["polylines"]), kind="node-link diagram",
              title=f"Flare: {len(items)} of {F.number_of_nodes()} classes",
              description=f"The classes of the Flare visualization toolkit and their {F.number_of_edges()} imports in "
                          "a force layout, node size by the number of neighbors, color by package; the "
                          f"{len(items)} most connected classes are named.")


GROUPS = (
    # each group from the few labels among few points to the many in a crowd: the charts start with the scatterplots by
    # how crowded the labeled points are (a small chart, a bubble chart, outliers of a scatterplot, genes and
    # films inside a dense cloud, a beeswarm with every dot named), then the charts whose labels go with lines (the ends
    # of lines, the points of a path)
    ("charts", "Charts", (antibiotics, gapminder, metrics, volcano, movies, beeswarm, life_lines, phillips),
     ["react-native-0.63.5", "galaxy-volcano-input", "vega-datasets-3.2.1", "bls-employment-us", "bls-cpi-us"]),
    ("maps", "Maps", (airports,),
     ["openflights-airports", "openflights-routes", "ne-50m-countries", "ne-50m-disputed"]),
    ("graphs", "Graphs", (lesmis, flare), ["vega-datasets-3.2.1"]),
)


def build(root=None) -> int:
    """Write every problem; returns how many."""
    n = 0
    for name, title, makers, sources in GROUPS:
        wr = Writer(name, title, sources, root=root or paths.COMPARE)
        for make in makers:
            make(wr)
        wr.finish()
        n += len(wr.configs)
    return n
