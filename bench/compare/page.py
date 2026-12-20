"""The public comparison on the documentation's Comparison page (``docs/comparison.md``).

A run (``results.json`` of ``bench/compare/run.py``) becomes ``page.json`` in its directory: HTML fragments for
the slots the page names (``<!-- la:bench SLOT -->``), their style sheet and script (those of ``bench/page_assets``)
and the files of the run they show. The documentation's hook (``docs/_hooks/la_docs.py``) fills the slots when
the site is built with the run.

The slots (``SLOTS``):

* ``run``: which run the page shows.
* ``summary``: what the run shows in a few sentences, computed from it, and one row per method with every
  measure aggregated over the problems.
* ``problems``: every problem with Label Anything's drawing at its defaults and the measures of every method; the
  other methods' drawings unfold below them. Every drawing has its measures below it, as the table states them.
  Switches above the problems (and in the viewer) take the marks of issues off the drawings, each on its own or all.
* ``measures``: per measure a table of problems against methods.
* ``methods``: the methods, their versions and how each was run.
* ``limits``: what each tool was not told or cannot do, and which results are missing.
* ``teaser``: the home page's summary, one sentence inside one of its cards: the share of readable labels
  against that of the best other tool.

The measures say how good a result is, not how a method reaches it. Every value is coloured on a continuous scale
between the worst and the best value of its column (of the methods on the same problem). The texts state what the
run shows, where Label Anything is behind as well as where it is ahead.
"""
from __future__ import annotations

import math
import re
from pathlib import Path

from ..common.jsonio import read_json, write_json
from .. import render
from ..page import ASSETS, FILE, FORMAT, TABLE, chips, count, crop_window, marks_key, shot, viewer_html
from ..report import esc, fmt
from .run import OBSTACLE_TOOLS, soft, tool

SLOTS = ("run", "summary", "problems", "measures", "methods", "limits", "teaser")

NAMES = {"rust": "Label Anything (Rust)", "ts": "Label Anything (TypeScript)",
         "rust-low": "Label Anything (Rust, low)", "rust-high": "Label Anything (Rust, high)", "ggrepel": "ggrepel",
         "adjusttext": "adjustText", "textalloc": "textalloc", "vega-label": "vega-label", "echarts": "ECharts",
         "d3fc": "d3fc", "qgis": "QGIS", "maplibre": "MapLibre GL JS"}
ENGINES = ("rust", "ts", "rust-low", "rust-high")
"""Label Anything in the run: its two implementations at the defaults, then the Rust engine at the other
aggressiveness levels (``LEVELS``)."""
LEVELS = {"rust-low": "low", "rust-high": "high"}
"""The Rust engine at another level than the default, ``medium``."""
PLATFORM = {"rust": "Rust", "ts": "TypeScript (Node.js)"}
ABOUT = {  # method: (where to find it, what it is, how it was configured)
    "rust": (None,
             "The library of this documentation, as its native Rust engine. It rates candidate positions by cost, "
             "places labels in priority order and improves the result by local search; a label without a "
             "conflict-free position is omitted.",
             "The engine's defaults, no preset: the aggressiveness level <code>medium</code>. The problems only fix "
             "the label box: no wrapping, no label inside its mark."),
    "ts": (None,
           "The same engine as its TypeScript implementation, run on Node.js.",
           "As the Rust engine: the defaults, no preset."),
    "rust-low": (None,
                 "The Rust engine at the aggressiveness level low: no leaders but the short ones of the position "
                 "models, no fan columns, more room around every label.",
                 "<code>placement.aggressiveness: low</code> and its ladder without the steps that change the text "
                 "(<code>evict_lower</code>, <code>omit</code>); otherwise as the defaults."),
    "rust-high": (None,
                  "The Rust engine at the aggressiveness level high: the leaders of medium with a finer search for "
                  "their directions, and less room around every label (0.2 em between labels, 0.1 em from other "
                  "marks). Every label keeps its size.",
                  "<code>placement.aggressiveness: high</code> and its ladder without the steps that change the "
                  "text (<code>distant</code>, <code>distant:2</code>, <code>evict_lower</code>, "
                  "<code>omit</code>); otherwise as the defaults."),
    "ggrepel": ("https://ggrepel.slowkow.com/",
                "R package for ggplot2, widely used to label points in R charts. Labels repel each other and the "
                "data points by simulated forces; a line connects a moved label with its point.",
                "<code>geom_text_repel</code> at its defaults (<code>max.overlaps = 10</code>, 10,000 iterations), "
                "seed 1, the padding around a point set to the problem's distance between mark and label and the "
                "padding around a label as small as holds the label box (1.6–3.2 px; default 0.25 lines, 3.6 px "
                "here). The 0.5 s time limit is lifted, so the iterations end the solve, not the machine."),
    "adjusttext": ("https://github.com/Phlya/adjustText",
                   "Python library for matplotlib, inspired by ggrepel. It moves labels step by step away from each "
                   "other and from the points and never omits a label.",
                   "<code>adjust_text</code> at its defaults, with connector lines drawn as in its documentation; 100 "
                   "iterations in place of the 1 s time limit, for the same reason. adjustText has no iteration limit "
                   "of its own; beyond 100, its results change by at most one readable label on these problems."),
    "textalloc": ("https://github.com/ckjellson/textalloc",
                  "Python library for matplotlib. It tries candidate positions around each point and takes the "
                  "first free one, with a line to the point.",
                  "<code>allocate</code> at its defaults, except: <code>draw_all=False</code> (a label without a "
                  "free position is omitted instead of drawn over others), <code>avoid_label_lines_overlap</code> and "
                  "<code>avoid_crossing_label_lines</code> on (its lines keep off labels and each other), "
                  "<code>min_distance=0</code> with the mark's radius and the problem's distance as the point's size, "
                  "and <code>margin</code> 0.5 px instead of 0.8% of the plot's width, which would keep every label "
                  "off the places next to its own point."),
    "vega-label": ("https://vega.github.io/vega/docs/transforms/label/",
                   "The label transform of Vega, the JavaScript visualization grammar. It tests eight positions per "
                   "point on an occupancy bitmap and omits a label without room.",
                   "The <code>label</code> transform at its defaults (eight anchors, offset 1 px, "
                   "<code>avoidBaseMark</code>), the anchors in the problem's order of positions instead of its own, "
                   "the obstacles as <code>avoidMarks</code>, sorted by priority."),
    "echarts": ("https://echarts.apache.org/",
                "Apache ECharts, a JavaScript charting library. Its label layout draws every label at one position "
                "and can hide those that overlap.",
                "A scatter series with labels at the top at the problem's distance (defaults: inside the symbol, "
                "5 px) and <code>labelLayout: {hideOverlap: true}</code>."),
    "d3fc": ("https://github.com/d3fc/d3fc/tree/master/packages/d3fc-label-layout",
             "d3fc-label-layout, a label layout component for D3 (JavaScript). It chooses greedily among eight "
             "positions per point, then removes labels that still overlap.",
             "<code>layoutRemoveOverlaps(layoutGreedy())</code>, the strategy of its documentation."),
    "qgis": ("https://qgis.org/",
             "QGIS, the open-source desktop GIS, with its labeling engine PAL (C++, run headless through PyQGIS). "
             "It generates candidate positions per point, weighs them with costs, label priorities and obstacle "
             "weights, and solves for all labels at once; a label without room is omitted.",
             "Point labels in the cartographic mode at a distance from the symbol's bounds (QGIS's defaults for "
             "points) with the problem's order of positions instead of its own, placement engine version "
             "2, the priorities by rank, the marks, unlabeled points and edges as obstacles of the highest weight. "
             "Each label's distance is chosen so that labels above and below a point keep the problem's distance "
             "despite QGIS's visual margins."),
    "maplibre": ("https://maplibre.org/maplibre-gl-js/docs/",
                 "MapLibre GL JS, the open-source web map library (JavaScript, WebGL), run in headless Chromium. Its "
                 "symbol placement puts each label at the first of its anchors whose box is free, in priority "
                 "order, and hides the rest.",
                 "A symbol layer with <code>text-variable-anchor-offset</code> in the problem's order of positions "
                 "and <code>symbol-sort-key</code> = priority; the label boxes as inline images, "
                 "<code>text-padding</code> and <code>icon-padding</code> 0 (default 2 px, which would keep every "
                 "label off the places next to its own point). MapLibre collides only labels and icons, so the marks, "
                 "unlabeled points, sampled edges and the outside of the label area are blocking icons."),
}
LABEL_ONLY = ("echarts", "d3fc")
"""Tools that compare labels only with each other: marks and obstacles are not part of their model."""
OBSTACLES = {"hard": "avoiding obstacles", "ignore": "ignoring obstacles"}
"""How each of the two methods of a tool that can avoid obstacles meets the unlabeled points and edges
(``run.OBSTACLE_TOOLS``)."""

MARKS = (
    ("lost", "in conflict, the label is lost (outlined): it lies over a labeled point's mark (ring) or off the label "
             "area, or it is the less important of two labels that overlap (filled), whose leaders cross (dot) or one "
             "of which has a leader through the other's text. The other label stays readable: not outlined"),
    ("ambiguous", "ambiguous label (outlined), with a line to the labeled point that is nearer than its own"),
    ("covered", "unlabeled point under the text of a label (ring): a covered obstacle, a cost of the label, not a "
                "conflict"),
)
"""What the images mark (``run.shown``): what the measures count, each label as its outcome counts it, nothing
else."""
ISSUES = (("a", "ambiguous", "Ambiguous"), ("c", "lost", "In conflict"), ("n", "unplaced", "Not labeled"),
          ("o", "covered", "Obstacles covered"))
"""The marks of issues that the page can take off the drawings (``render.ISSUES``): letter, mark, the measure that
counts them."""

# What becomes of each label to be placed: the key of its share in ``measures``, its style class, its name in a
# sentence. Every label is in exactly one of them, so the shares add up to 1: the readable ones, and three reasons
# why the rest is not.
OUTCOMES = (("readable_rate", "u", "readable"), ("ambiguous", "m", "ambiguous"),
            ("in_conflict", "c", "in conflict"), ("unlabeled", "n", "not labeled"))
REASONS = tuple(k for k, _c, _w in OUTCOMES[1:])
HEAT = ("readable_rate", *REASONS, "covered", "time_ms")
"""The columns of a table of results with a colour scale: all of them, each on its own."""

# key of ``measures``, heading, format, direction (+1: more is better), colours on a log scale, definition
MEASURES = (
    ("readable_rate", "Readable", "{:.0%}", +1, False,
     "Share of the labels to be placed that a reader can read and assign to its point: drawn, nearer to its own point than to any "
     "other labeled point, and not lost to a conflict."),
    ("ambiguous", "Ambiguous", "{:.0%}", -1, False,
     "Not readable: the label stands nearer to another labeled point than to its own, so that it reads as that "
     "point's. A leader attributes its label. An unlabeled point has no label to be mistaken for: a label over it "
     "covers an obstacle."),
    ("in_conflict", "In conflict", "{:.0%}", -1, False,
     "Not readable: the label lies over a labeled point's mark or off the label area, or it is the less important "
     "of two labels that overlap, whose leaders cross or one of which has a leader through the other's text. A "
     "leader may pass through a point or the empty corner of a label's box."),
    ("unlabeled", "Not labeled", "{:.0%}", -1, False,
     "Not readable: the method draws no label for the point."),
    ("covered", "Obstacles covered", "{:.1%}", -1, False,
     "Share of the obstacles' area that lies under the text of labels; an empty corner of a label's box covers "
     "nothing. The obstacles are what a label may cover but should not: the unlabeled points, the edges of the "
     "graphs, the lines of the line chart and the path of the connected scatterplot."),
    ("time_ms", "Time", None, -1, True,
     "Median time of the method's own solve call after a warm-up solve, on one thread; without process start, "
     "input and output. The summary averages these medians across problems."),
)
META = {k: (label, f, d, lg, text) for k, label, f, d, lg, text in MEASURES}


def name(m: str) -> str:
    """A method in a sentence: its tool and, for a tool that can avoid obstacles, how it meets them."""
    t = tool(m)
    return NAMES.get(t, t) + (f", {OBSTACLES[soft(m)]}" if t in OBSTACLE_TOOLS else "")


def label(m: str) -> str:
    """A method in a heading or a table cell (HTML): its tool, and beneath how it meets the obstacles."""
    t = tool(m)
    return esc(NAMES.get(t, t)) + (f"<small class='var'>{OBSTACLES[soft(m)]}</small>" if t in OBSTACLE_TOOLS else "")


def value(r: dict | None, key: str):
    if not r or "measures" not in r:
        return None
    return r["time_ms"]["median"] if key == "time_ms" else r["measures"].get(key)


def millis(v: float | None) -> str:
    """Display whole milliseconds, keeping sub-millisecond solves distinct from zero."""
    if v is None:
        return "–"
    return "<1 ms" if 0 < v < 1 else f"{math.floor(v + 0.5):,} ms"


def show(v, key: str) -> str:
    if v is None:
        return "–"
    return millis(v) if key == "time_ms" else fmt(v, META[key][1])


def stated(v, key: str):
    """A share rounded as ``show`` prints it; any other value as it is."""
    digits = re.fullmatch(r"\{:\.(\d)%\}", META[key][1] or "")
    return round(v, int(digits.group(1)) + 2) if digits and isinstance(v, (int, float)) else v


def scale(values: list, key: str) -> list[str]:
    """The attributes of the cells of one column: each value's place between the worst and the best of ``values``
    (min-max normalization; the time on a log scale, where the methods are orders of magnitude apart) as a colour
    from red over neutral to blue, and ``best`` for the best value. The values count as the table states them
    (``stated``): the same number has the same colour, and there is no colour where all are equal."""
    d, log = META[key][2], META[key][3]
    values = [stated(v, key) for v in values]
    nums = [v for v in values if isinstance(v, (int, float)) and not isinstance(v, bool)]
    out = [""] * len(values)
    if not d or len(nums) < 2:
        return out

    def at(v: float) -> float:
        return math.log(max(v, 1e-6)) if log else float(v)

    lo, hi = min(map(at, nums)), max(map(at, nums))
    if hi - lo <= 0:
        return out
    worst, best = (min(nums), max(nums)) if d > 0 else (max(nums), min(nums))
    tip = f"between the worst ({show(worst, key)}) and the best value ({show(best, key)})"
    for i, v in enumerate(values):
        if not isinstance(v, (int, float)) or isinstance(v, bool):
            continue
        g = (at(v) - lo) / (hi - lo)  # 0 at the smallest value, 1 at the largest
        g = g if d > 0 else 1.0 - g   # 0 = worst, 1 = best
        cls, k = ("cb", (g - 0.5) * 2.0) if g >= 0.5 else ("cw", (0.5 - g) * 2.0)
        top = v == best
        out[i] = (f" class='{cls}{' best' if top else ''}' style='--k:{k * 100:.0f}%' "
                  f"title='{esc('best value' if top else 'worst value' if v == worst else tip)}'")
    return out


def scale_attrs(rows: list[dict], keys) -> list[dict[str, str]]:
    """``scale`` for every column of a table: per row, the cell attributes by key."""
    out: list[dict[str, str]] = [{} for _ in rows]
    for k in keys:
        for a, attr in zip(out, scale([r.get(k) for r in rows], k)):
            a[k] = attr
    return out


def scale_key(where: str) -> str:
    """The legend of the table colours."""
    return (f"<div class='key heat'><span class='lead'><b>Colour scale</b>&nbsp;from the worst to the best value of "
            f"{esc(where)}:</span><span>worst<i class='sw ramp'></i>best</span>"
            "<span><b>bold</b>&nbsp;best value</span></div>")


def swatch(key: str) -> str:
    cls = {k: c for k, c, _w in OUTCOMES}.get(key)
    return f"<i class='osw o-{cls}'></i>" if cls else ""


def outcome_key() -> str:
    """The legend of the bars: the labels to be placed, split into the readable ones and why the rest is not."""
    return ("<div class='key'><span class='lead'><b>Labels to be placed = 100%:</b></span>"
            + "".join(f"<span>{swatch(k)}{esc(w)}</span>" for k, _c, w in OUTCOMES) + "</div>")


def bar(vals: dict | None) -> str:
    """All labels to be placed as one bar: the readable part, then the rest by reason (``OUTCOMES``). ``vals``: the
    shares by key."""
    if not vals or any(vals.get(k) is None for k, _c, _w in OUTCOMES):
        return ""
    said = ", ".join(f"{show(vals[k], k)} {w}" for k, _c, w in OUTCOMES)
    parts = "".join(f"<i class='o-{c}' style='flex-grow:{vals[k] * 1000:.0f}' title='{esc(show(vals[k], k))} {esc(w)}'>"
                    "</i>" for k, c, w in OUTCOMES if vals[k] > 0)
    return f"<span class='obar' role='img' aria-label='{esc(said)}' title='{esc(said)}'>{parts}</span>"


def measures_table(rows: list[tuple], summary: bool = False) -> str:
    """The table of a set of results: per row ``(heading cell, row class, shares by key or None, why not)``. The
    labels to be placed are 100%: the readable share, the bar of all of them, and the rest by reason; beside them
    how much of the obstacles the labels cover, and the time. Every column has its colour scale (``HEAT``)."""
    attrs = scale_attrs([v or {} for _h, _c, v, _w in rows], HEAT)

    def th(k: str, span: str = "", sub: str = "") -> str:
        return (f"<th{span} title='{esc(META[k][4])}'>{swatch(k)}{esc(META[k][0])}"
                + (f"<br><small>{sub}</small>" if sub else "") + "</th>")

    head = ("<tr><th class='l' rowspan='3'>method</th><th class='grp' colspan='5'>Labels to be placed = 100%</th>"
            + th("covered", " rowspan='3'", "share of their area" if summary else "")
            + th("time_ms", " rowspan='3'", "mean" if summary else "") + "</tr>"
            "<tr>" + th("readable_rate", " rowspan='2'") + "<th class='l' rowspan='2'>all labels</th>"
            "<th class='grp' colspan='3'>not readable, because</th></tr>"
            "<tr>" + "".join(th(k) for k in REASONS) + "</tr>")
    body = []
    for (heading, cls, vals, why), a in zip(rows, attrs):
        tr = f"<tr class='{cls}'>" if cls else "<tr>"
        if vals is None:
            body.append(f"{tr}{heading}<td class='l' colspan='7'>{esc(why)}</td></tr>")
            continue
        body.append(f"{tr}{heading}<td{a.get('readable_rate', '')}>{esc(show(vals['readable_rate'], 'readable_rate'))}</td>"
                    f"<td class='l'>{bar(vals)}</td>"
                    + "".join(f"<td{a.get(k, '')}>{esc(show(vals[k], k))}</td>" for k in (*REASONS, "covered", "time_ms"))
                    + "</tr>")
    return f"<div class='scroll'><table class='metrics split'>{head}{''.join(body)}</table></div>"


class Run:
    """A run by method and problem."""

    def __init__(self, report: dict):
        self.report = report
        # Label Anything's implementations first, then the tools
        self.methods = sorted(report["methods"], key=lambda m: ENGINES.index(m) if m in ENGINES else len(ENGINES))
        self.problems = list(report["problems"])
        self.by = {(r["method"], r["problem"]): r for r in report["results"]}
        # the problems every method solved: only over these are the methods' aggregates comparable
        self.common = [p["name"] for p in self.problems
                       if all("measures" in self.by.get((m, p["name"]), {}) for m in self.methods)]
        self.engines = [m for m in self.methods if m in ENGINES]
        self.others = [m for m in self.methods if m not in ENGINES]
        # the order of every table and grid of the page: Label Anything first, by the share of readable labels over
        # the common problems, the most first; then the other tools, each by the share of its better method, with
        # its methods side by side, avoiding obstacles first (ties in the order above)
        readable = {m: self.aggregate(m).get("readable_rate") or 0.0 for m in self.methods} if self.common else {}
        best: dict[str, float] = {}
        first: dict[str, int] = {}
        for i, m in enumerate(self.methods):
            best[tool(m)] = max(best.get(tool(m), 0.0), readable.get(m, 0.0))
            first.setdefault(tool(m), i)

        def order(m: str) -> tuple:
            if m in ENGINES:
                return (0, -readable.get(m, 0.0), 0, False)
            return (1, -best[tool(m)], first[tool(m)], soft(m) == "ignore")

        self.ranked = sorted(self.methods, key=order)

    def values(self, method: str, key: str) -> list:
        return [v for v in (value(self.by.get((method, p)), key) for p in self.common) if v is not None]

    def aggregate(self, method: str) -> dict:
        """One method over the common problems: the mean of each share and of the per-problem median times."""
        row = {}
        for key, _l, _f, _d, _lg, _t in MEASURES:
            v = self.values(method, key)
            row[key] = sum(v) / len(v) if v else None
        return row


# ---------------------------------------------------------------------------
# slots
# ---------------------------------------------------------------------------
def reused(run: Run) -> list[dict]:
    """The rows that a run took over from earlier runs (``--cache``: their problem, tool and protocol unchanged)."""
    return [r for r in run.report["results"] if r.get("measured")]


def run_html(run: Run) -> str:
    rep = run.report
    m = rep.get("machine") or {}
    machine = ", ".join(x for x in (m.get("cpu"), f"{m['cores']} cores" if m.get("cores") else "") if x)
    tools = len({tool(m) for m in run.others})  # a tool that can avoid obstacles is two methods
    old = reused(run)
    dates = sorted({str(r["measured"].get("generated_at", ""))[:10] for r in old})
    return (f"<p class='run'>The results below are those of {'a' if old else 'one'} run: "
            f"{count(len(run.problems), 'problem')}, solved by Label Anything and {count(tools, 'other tool')} on "
            f"{esc(str(rep['generated_at'])[:10])}"
            + (f" at commit <code>{esc(rep['commit'])}</code>" if rep.get("commit") else "")
            + (f" ({esc(machine)}, one thread)" if machine else "")
            + (f". It took over {count(len(old), 'result')} of the other tools, with "
               f"{'its' if len(old) == 1 else 'their'} times, from earlier runs "
               f"({esc(dates[0] if len(dates) == 1 else dates[0] + ' to ' + dates[-1])}) with the same problem, "
               "the same tool and the same way of solving and timing; a release solves every one again"
               if old else "")
            + ".</p>")


def _range(vals: list, key: str) -> str:
    lo, hi = min(vals), max(vals)
    return show(lo, key) if show(lo, key) == show(hi, key) else f"{show(lo, key)} to {show(hi, key)}"


def findings(run: Run) -> list[str]:
    """What the run shows about Label Anything against the tools, measure by measure: each sentence is computed,
    and says so when a tool does better."""
    if not run.engines or not run.others or not run.common:
        return []
    agg = {m: run.aggregate(m) for m in run.methods}
    engine = run.engines[0]
    me, n = agg[engine], len(run.common)
    out = []

    def best(key: str, d: int) -> tuple[str, float]:
        m = max(run.others, key=lambda m: d * agg[m][key])
        return m, agg[m][key]

    who, v = best("readable_rate", +1)
    lost = [p for p in run.common if value(run.by[(engine, p)], "readable_rate") < max(
        value(run.by[(m, p)], "readable_rate") for m in run.others) - 1e-9]
    s = (f"<b>Readable labels.</b> Of the labels to be placed, a reader can read and assign "
         f"{show(me['readable_rate'], 'readable_rate')} of Label Anything's, on average over the problems, and "
         f"{_range([agg[m]['readable_rate'] for m in run.others], 'readable_rate')} of the other tools' "
         f"(best: {esc(name(who))}, {show(v, 'readable_rate')}).")
    if lost:
        titles = {p["name"]: p["title"] for p in run.problems}
        s += (f" On {len(lost)} of the {n} problems another tool has more: "
              + "; ".join(f"<a href='#bench-{esc(p)}'>{esc(titles[p])}</a>" for p in lost) + ".")
    else:
        s += f" No tool has more on any of the {n} problems."
    out.append(s)

    def others(key: str) -> str:
        return _range([agg[m][key] for m in run.others], key)

    def rest(a: dict) -> float:
        return 1.0 - a["readable_rate"]

    out.append(f"<b>The rest.</b> The other {show(rest(me), 'readable_rate')} of Label Anything's labels are not "
               f"readable: {show(me['unlabeled'], 'unlabeled')} are not drawn, "
               f"{show(me['ambiguous'], 'ambiguous')} are ambiguous (nearer to another labeled point than to their own), and "
               f"{show(me['in_conflict'], 'in_conflict')} are lost to a conflict. Of the other tools' labels "
               f"{_range([rest(agg[m]) for m in run.others], 'readable_rate')} are not readable: {others('unlabeled')} "
               f"not drawn, {others('ambiguous')} ambiguous, {others('in_conflict')} in conflict.")
    who, v = best("covered", -1)
    out.append(f"<b>Obstacles covered.</b> Label Anything's labels cover {show(me['covered'], 'covered')} of the "
               f"area of the obstacles (the unlabeled points and the edges); those of the other tools "
               f"{others('covered')} (least: {esc(name(who))}).")
    who, v = best("time_ms", -1)
    times = ", ".join(f"{millis(agg[m]['time_ms'])} ({PLATFORM[m]})" for m in run.engines if m in PLATFORM)
    out.append(f"<b>Time.</b> Label Anything took {times} per problem on average. The other tools take "
               f"{_range([agg[m]['time_ms'] for m in run.others], 'time_ms')} (fastest: {esc(name(who))}).")
    levels = [m for m in run.engines if m in LEVELS]
    if levels and engine not in LEVELS:
        what = {"rust-low": "which draws no long leaders and keeps more room around each label",
                "rust-high": "which keeps less room around each label and searches the directions of leaders more "
                             "finely"}

        def at(m: str, first: bool) -> str:
            a = agg[m]
            r, u = show(a["readable_rate"], "readable_rate"), show(a["unlabeled"], "unlabeled")
            c, t = show(a["covered"], "covered"), millis(a["time_ms"])
            head = f"at <code>{LEVELS[m]}</code>, {what.get(m, '')}, "
            if first:
                return (head[0].upper() + head[1:] + f"the Rust engine has {r} of the labels readable and {u} not "
                        f"drawn, covers {c} of the obstacles and takes {t}")
            return head + f"{r} readable and {u} not drawn, {c} covered, {t}"

        out.append("<b>Aggressiveness.</b> The figures above are those of the defaults, the level <code>medium</code>. "
                   + "; ".join(at(m, i == 0) for i, m in enumerate(levels)) + ".")
    return out


def summary_html(run: Run) -> str:
    if not run.common:
        return "<p>No problem was solved by every method.</p>"
    agg = {m: run.aggregate(m) for m in run.methods}
    rows = [(f"<td class='l solver'>{label(m)}</td>", "la" if m in ENGINES else "", agg[m], "")
            for m in run.ranked]
    n, total = len(run.common), len(run.problems)
    over = (f"over the {n} problems" if n == total
            else f"over the {n} of {total} problems that every method solved")
    fd = findings(run)
    return (("<ul class='findings'>" + "".join(f"<li>{s}</li>" for s in fd) + "</ul>" if fd else "")
            + f"<p class='cap'>Every method {over}: mean shares and the arithmetic mean of per-problem median times. <b>Readable</b> is "
              "the share of the labels to be placed that a reader can read and assign to its point; the three columns after "
              "the bar say why the rest is not readable, and the four add up to 100% (but for rounding). "
              "<b>Obstacles covered</b> and <b>Time</b> are measured beside that. A tool that can avoid obstacles is "
              "listed twice: avoiding the unlabeled points and edges, and ignoring them. Label Anything comes first, "
              "then the other tools, each by the share of readable labels of its better entry, with its two entries "
              "side by side; every table and grid of the page keeps this order. Hover over a heading for its "
              "definition.</p>"
            + measures_table(rows, summary=True) + outcome_key()
            + scale_key("each column"))


SHORT = {"covered": "Covered"}
"""The name of a measure below a drawing, where its heading in the tables is too long."""


def compact(r: dict, attrs: dict[str, str]) -> str:
    """The measures of one result below its drawing: the columns of the tables in their order, values and colours
    (``attrs``: the cells' attributes in the problem's table, ``scale``), in one row of small cells."""
    ms, c = r["measures"], r["measures"]["counts"]
    n = ms["total"]
    said = {"readable_rate": f"{c['readable']} of {n} labels", "ambiguous": f"{c['ambiguous']} of {n} labels",
            "in_conflict": f"{c['in_conflict']} of {n} labels", "unlabeled": f"{c['unlabeled']} of {n} labels",
            "covered": "of the obstacles' area",
            "time_ms": f"median of {len(r['time_ms'].get('runs') or [])} solves"}
    cells = "".join(f"<div{attrs.get(k, '')}><dt title='{esc(META[k][4])}'>{swatch(k)}{esc(SHORT.get(k, META[k][0]))}"
                    f"</dt><dd title='{esc(said[k])}'>{esc(show(value(r, k), k))}</dd></div>" for k in HEAT)
    return f"<dl class='mm'>{cells}</dl>"


def card(run: Run, p: dict, m: str, crop, canvas, attrs: dict[str, str] | None = None, cls: str = "") -> str:
    """One method's drawing of a problem, the bar of its labels and its measures (``compact``)."""
    r = run.by.get((m, p["name"]))
    cls = (" la" if m in ENGINES else "") + cls
    head = f"<figcaption class='ch'><span>{label(m)}</span></figcaption>"
    if not r or "measures" not in r:
        why = (r or {}).get("skipped") or (r or {}).get("error") or "no result"
        return (f"<figure class='card{cls}'>{head}<p class='naw'>"
                f"{'Not applicable' if (r or {}).get('skipped') else 'Failed'}: {esc(why)}</p></figure>")
    cap = f"{name(m)} · {p['title']}"
    img = shot(r["image"], cap, cap, crop=crop, canvas=canvas).replace("<a class=", "<a data-issues='1' class=", 1)
    return (f"<figure class='card{cls}'>{head}{img}<div class='split'>{bar(r['measures'])}</div>"
            f"{compact(r, attrs or {})}</figure>")


def problem_rows(run: Run, p: dict) -> list[tuple]:
    """The rows of a problem's table (``measures_table``), one per method in the order of the page."""
    rows = []
    for m in run.ranked:
        r = run.by.get((m, p["name"]))
        ok = bool(r) and "measures" in r
        vals = {k: value(r, k) for k, *_ in MEASURES} if ok else None
        why = "" if ok else (r or {}).get("skipped") or (r or {}).get("error") or ""
        rows.append((f"<td class='l solver'>{label(m)}</td>",
                     " ".join(c for c in ("la" if m in ENGINES else "", "" if ok else "na") if c), vals, why))
    return rows


def problem_table(run: Run, p: dict) -> str:
    return measures_table(problem_rows(run, p))


def lead(run: Run) -> str:
    """The method whose drawing a problem shows first: Label Anything at its defaults (the first implementation of
    the run), else the first method of the page's order."""
    return run.engines[0] if run.engines else run.ranked[0]


def problem_html(run: Run, p: dict, out: Path) -> str:
    """A problem: what it is, Label Anything's drawing beside it, the table of every method's measures, and the
    other methods' drawings folded below (the viewer steps through all of them, folded or not)."""
    c = p.get("canvas") or {}
    crop = crop_window_of(out, run, p)
    canvas = [c.get("width"), c.get("height")]
    facts = [(count(p["n_items"], "label"), "")]
    if p.get("points"):
        facts.append((count(p["points"], "unlabeled point"), ""))
    if p.get("lines"):
        facts.append((count(p["lines"], "line" if p.get("kind") in ("line chart", "connected scatterplot") else "edge"),
                      ""))
    facts.append((f"{c.get('width', 0):g} × {c.get('height', 0):g} px", ""))
    whole = ("<div class='tools'><button type='button' class='lnk whole' aria-pressed='false'>show full images"
             "</button></div>" if crop else "")
    rows = problem_rows(run, p)
    attrs = dict(zip(run.ranked, scale_attrs([v or {} for _h, _c, v, _w in rows], HEAT)))
    first = lead(run)
    rest = [m for m in run.ranked if m != first]
    others = ("<details class='others'><summary><b>The drawings of the other "
              f"{count(len(rest), 'method')}</b><span>in the order of the table</span></summary><div class='cards'>"
              + "".join(card(run, p, m, crop, canvas, attrs[m]) for m in rest) + "</div></details>" if rest else "")
    key = esc(p["name"])
    return (f"<article class='case open duo' id='bench-{key}' data-group='cmp-{key}' data-all='1'><div class='about'>"
            f"<div class='srcrow'><span class='src'>{esc(p['kind'])} · {key}</span></div><h4>{esc(p['title'])}</h4>"
            f"<p>{esc(p['description'])}</p>{chips(facts)}{whole}</div>"
            f"{card(run, p, first, crop, canvas, attrs[first], ' first')}"
            f"<div class='cmp'>{measures_table(rows)}{others}</div></article>")


def crop_window_of(out: Path, run: Run, p: dict):
    """The densest part of a large canvas (``bench.page.crop_window``), from any result's problem; None when the
    problem file is not there (a page rebuilt away from the run)."""
    from ..common import paths

    f = paths.COMPARE / p["group"] / f"{p['name']}.json"
    return crop_window(read_json(f)) if f.exists() else None


def issue_icon(k: str) -> str:
    """The legend's icon of an issue's mark (``ISSUES``); the × of an item without a label over its mark."""
    if k == "n":
        x = render.UNPLACED
        return (f'<svg width="44" height="18" viewBox="0 0 44 18" aria-hidden="true"><rect width="44" height="18" '
                f'fill="{render.OBST}"/><circle cx="22" cy="9" r="3" fill="{render.MARK_FILL}" '
                f'stroke="{render.MARK_STROKE}" stroke-width="0.8"/><path d="M19 6 L25 12 M25 6 L19 12" '
                f'stroke="{x}" stroke-width="1.2" stroke-linecap="round"/></svg>')
    return render.violation_icon({kk: mark for kk, mark, _w in ISSUES}[k])


def issues_html() -> str:
    """The switches of the marks of issues: each on its own, and all at once (``page.js`` keeps every set of them
    on the page in step, sets the drawings' fragment ``#hide-…`` and remembers the choice)."""
    what = dict(MARKS) | {"unplaced": "point without a label (×): not labeled"}
    boxes = "".join(f"<label class='iss' title='{esc(what[mark])}'><input type='checkbox' class='issue' value='{k}' "
                    f"checked>{issue_icon(k)}<span>{esc(word)}</span></label>" for k, mark, word in ISSUES)
    return ("<div class='issues' role='group' aria-label='Marks of issues in the drawings'>"
            f"<span class='lead'>Marked:</span>{boxes}<button type='button' class='lnk issues-all'>"
            "hide all</button></div>")


def problems_html(run: Run, out: Path) -> str:
    groups: dict[str, list] = {}
    for p in run.problems:
        groups.setdefault(p["group_title"], []).append(p)
    nav = "".join(f"<a href='#bench-group-{esc(g.lower())}'>{esc(g)}<span>{len(ps)}</span></a>"
                  for g, ps in groups.items())
    o = ["<p class='lede'>Every problem with Label Anything's drawing at its defaults and the measures of every "
         "method, in the order of the summary; the other methods' drawings unfold below the table. Below each drawing "
         "are its measures as the table states them. Select a drawing to enlarge it: it is a vector drawing that "
         "stays sharp, and the arrow keys step through every method's drawing of the problem at the same view. The "
         "switches take the marks of issues off the drawings, each on its own or all at once. A tool that can avoid "
         "obstacles is shown twice: avoiding the unlabeled points and edges, and ignoring them.</p>",
         f"<nav class='groups' aria-label='Kinds of data'>{nav}</nav>",
         "<details class='more legend'><summary><b>Reading the images</b><span>labels, marks, leaders, omitted "
         "labels, and what the measures count</span></summary><div class='in'>" + marks_key(MARKS)
         + outcome_key() + scale_key("each column: the methods on the same problem")
         + "</div></details>",
         "<div class='ptools'>" + issues_html() + "<button type='button' class='lnk others-all' "
         "aria-pressed='false'>unfold all drawings</button></div>"]
    for g, ps in groups.items():
        o.append(f"<h3 class='grp' id='bench-group-{esc(g.lower())}'>{esc(g)}</h3><div class='cases'>"
                 + "".join(problem_html(run, p, out) for p in ps) + "</div>")
    o.append(viewer_html(issues_html()))
    return "".join(o)


def measures_html(run: Run) -> str:
    """Methods against problems, as in the tables of the problems: a row per method, a column per problem under its
    kind of data. The readable share, the split of all labels to be placed (``bar``), how much of the obstacles the
    labels cover, and the time; each column coloured on its own, the methods on the same problem."""
    groups: dict[str, list] = {}
    for p in run.problems:
        groups.setdefault(p["group_title"], []).append(p)
    first = {ps[0]["name"] for ps in groups.values()}  # the columns that begin a kind of data
    # a column's heading: the start of the problem's title, with the number of labels where two start alike
    starts = [p["title"].split(":")[0] for p in run.problems]
    short = {p["name"]: t + (f" {p['n_items']}" if starts.count(t) > 1 else "") for p, t in zip(run.problems, starts)}

    def td(at: str, inner: str, p: dict) -> str:
        if p["name"] in first:
            at = at.replace("class='", "class='g0 ", 1) if "class='" in at else f"{at} class='g0'"
        return f"<td{at}>{inner}</td>"

    def matrix(cell) -> str:
        cols = {p["name"]: cell([run.by.get((m, p["name"])) for m in run.ranked]) for p in run.problems}
        head = ("<tr><th class='l'></th>"
                + "".join(f"<th class='kind g0' colspan='{len(ps)}'>{esc(g)}</th>" for g, ps in groups.items())
                + "</tr><tr><th class='l'>method</th>"
                + "".join(f"<th class='pr{' g0' if p['name'] in first else ''}' title='{esc(p['title'])}'>"
                          f"<a href='#bench-{esc(p['name'])}'>{esc(short[p['name']])}</a></th>"
                          for p in run.problems)
                + "</tr>")
        rows = []
        for i, m in enumerate(run.ranked):
            cells = []
            for p in run.problems:
                r = run.by.get((m, p["name"]))
                if not r or "measures" not in r:
                    why = (r or {}).get("skipped") or (r or {}).get("error") or ""
                    cells.append(td(f" class='na' title='{esc(why)}'", "n/a" if (r or {}).get("skipped") else "error", p))
                else:
                    cells.append(td(*cols[p["name"]][i], p))
            la = " class='la'" if m in ENGINES else ""
            rows.append(f"<tr{la}><td class='l solver'>{label(m)}</td>" + "".join(cells) + "</tr>")
        return f"<div class='scroll'><table class='matrix bym'>{head}{''.join(rows)}</table></div>"

    def numbers(key: str):
        def cell(rs: list) -> list[tuple[str, str]]:
            return [(at, esc(show(value(r, key), key))) for r, at in zip(rs, scale([value(r, key) for r in rs], key))]
        return cell

    def bars(rs: list) -> list[tuple[str, str]]:
        return [(" class='l'", bar((r or {}).get("measures"))) for r in rs]

    views = [("readable_rate", META["readable_rate"][0], META["readable_rate"][4], numbers("readable_rate"), ""),
             ("rest", "Readable and the rest",
              "All labels to be placed of a problem as one bar: the readable ones, and why the rest is not readable. "
              "Hover over a bar for the shares; the tables of the problems above state them.", bars, outcome_key()),
             ("covered", META["covered"][0], META["covered"][4], numbers("covered"), ""),
             ("time_ms", META["time_ms"][0], META["time_ms"][4], numbers("time_ms"), "")]
    panes, tabs = [], []
    for k, (key, heading, text, cell, key_html) in enumerate(views):
        pid = f"bench-m-{key}"
        panes.append(f"<div class='cfg' id='{pid}' role='tabpanel'><p class='cap'>{esc(text)}</p>{matrix(cell)}"
                     f"{key_html}</div>")
        tabs.append(f"<button type='button' class='tab' role='tab' aria-controls='{pid}' "
                    f"aria-selected='{'true' if k == 0 else 'false'}'>{esc(heading)}</button>")
    return (f"<div class='tabs' role='tablist' aria-label='Measures'>{''.join(tabs)}</div>" + "".join(panes)
            + scale_key("each column: the methods on the same problem"))


def methods_html(run: Run) -> str:
    """The methods of the run, a tool's two methods in one row: each with a link to the library, what it is, how it
    was configured, its version."""
    vers = run.report.get("versions") or {}
    of = {}  # tool: its methods in the run
    for m in run.ranked:
        of.setdefault(tool(m), []).append(m)
    rows = []
    for m, ms in of.items():
        url, what, how = ABOUT.get(m, (None, "", ""))
        if m in OBSTACLE_TOOLS:
            how += (" Run twice: once told the unlabeled points and edges as obstacles, which it avoids as forbidden "
                    "areas, and once not told them.")
        ver = (f"commit {run.report['commit']}" if m in ENGINES and run.report.get("commit")
               else next((vers[x] for x in ms if vers.get(x)), "–"))
        title = esc(NAMES.get(m, m))
        link = f"<a href='{esc(url)}'>{title}</a>" if url else title
        rows.append(f"<tr{' class=la' if m in ENGINES else ''}><td class='l solver'>{link}</td>"
                    f"<td class='l wrap'>{esc(what)}</td><td class='l wrap'>{how}</td>"
                    f"<td class='l wrap ver'>{esc(ver)}</td></tr>")
    return ("<div class='scroll'><table class='metrics'><tr><th class='l'>tool</th><th class='l'>what it is</th>"
            "<th class='l'>how it was configured</th><th class='l'>version</th></tr>"
            + "".join(rows) + "</table></div>")


def limits_html(run: Run) -> str:
    o = []
    label_only = [m for m in run.methods if m in LABEL_ONLY]
    if label_only:
        o.append("<li>" + " and ".join(esc(name(m)) for m in label_only)
                 + " compare labels only with each other: marks and unlabeled points are not part of their model, "
                   "so a label over another point's mark is a conflict they cannot avoid. They draw no leaders, "
                   "as vega-label draws none.</li>")
    both = [NAMES.get(t, t) for t in dict.fromkeys(tool(m) for m in run.ranked) if t in OBSTACLE_TOOLS]
    if both:
        o.append("<li>" + esc(" and ".join([", ".join(both[:-1]), both[-1]] if len(both) > 1 else both))
                 + (" avoid" if len(both) > 1 else " avoids") + " obstacles only as forbidden areas, where Label "
                 "Anything pays a cost for covering them. So each is shown twice: avoiding the unlabeled points and "
                 "edges, where a label without a free place is omitted or lost to a conflict, and ignoring them, "
                 "where its labels cover them freely. Neither result is chosen over the other.</li>")
    emul: dict[str, set] = {}
    for r in run.report["results"]:
        for e in (r.get("tool") or {}).get("emulations", []):
            key = e.split(":", 1)[0]
            if not key.startswith(("soft-classes", "ggrepel-box", "ggrepel-version", "d3fc-margin")):
                emul.setdefault(r["method"], set()).add(e.split(": ", 1)[-1])
    for m, es in emul.items():
        o.append(f"<li>{esc(name(m))}: " + "; ".join(esc(e) for e in sorted(es)) + ".</li>")
    na = [r for r in run.report["results"] if "measures" not in r]
    for r in na:
        o.append(f"<li>{esc(name(r['method']))} has no result for {esc(r['problem'])}: "
                 f"{esc(r.get('skipped') or r.get('error') or '')}</li>")
    said = set()
    for m, why in (run.report.get("missing") or {}).items():
        t = tool(m)
        if (t, why) not in said:  # a tool's two methods miss the same toolchain: named once
            said.add((t, why))
            o.append(f"<li>{esc(NAMES.get(t, t))} is not in this run: {esc(why)}</li>")
    o.append(("<li>Each result comes from one run on one machine (some of the other tools' from an earlier run than "
              "Label Anything's, see above)" if reused(run) else "<li>One run on one machine")
             + f"; {count(len(run.problems), 'problem')}. Label Anything's time includes "
             "measuring the label texts; the other tools are handed the measured boxes. The time of ECharts is "
             "that of laying out its chart, of which the labels are a part.</li>")
    return "<ul class='findings'>" + "".join(o) + "</ul>"


def teaser_html(run: Run) -> str:
    """The home page's summary of the run, one plain sentence inside a card: Label Anything's share of readable
    labels and that of the best other tool."""
    if not run.engines or not run.others or not run.common:
        return ""
    agg = {m: run.aggregate(m) for m in run.methods}
    best = max(run.others, key=lambda m: agg[m]["readable_rate"])
    k = len({tool(m) for m in run.others})
    other = f"the best of the {k} other tools" if k > 1 else "the other tool"
    return (f"{show(agg[run.engines[0]]['readable_rate'], 'readable_rate')} of its labels stay readable; with "
            f"{other}, {show(agg[best]['readable_rate'], 'readable_rate')}.")


# ---------------------------------------------------------------------------
# page.json
# ---------------------------------------------------------------------------
def slots(out: Path, report: dict) -> dict[str, str]:
    run = Run(report)
    parts = {"run": run_html(run), "summary": summary_html(run), "problems": problems_html(run, out),
             "measures": measures_html(run), "methods": methods_html(run), "limits": limits_html(run),
             "teaser": teaser_html(run)}
    wrap = {k: f"<div class='la-bench la-bench-{k}'>{{}}</div>" for k in SLOTS}
    wrap["teaser"] = "<span class='la-bench-teaser'>{}</span>"  # sentences inside a paragraph of the home page
    return {k: wrap[k].format(parts[k].replace('<table>', TABLE)) if parts[k] else "" for k in SLOTS}


def page(out: Path, report: dict) -> dict:
    parts = slots(out, report)
    files = sorted({m for html in parts.values() for m in re.findall(re.escape(FILE) + r"([^\"'#?\s]+)", html)})
    return {"format": FORMAT, "suite": "compare", "generated_at": report.get("generated_at"),
            "commit": report.get("commit"), "slots": parts, "files": [f for f in files if (out / f).is_file()],
            "css": (ASSETS / "page.css").read_text(encoding="utf-8"),
            "js": (ASSETS / "page.js").read_text(encoding="utf-8")}


def write_page(out: Path, report: dict) -> Path:
    p = out / "page.json"
    write_json(p, page(out, report), nd=6, indent=None)
    return p
