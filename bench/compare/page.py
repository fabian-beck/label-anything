"""The public benchmark on the documentation's Benchmark page (``docs/project/benchmark.md``).

A run (``results.json`` of ``bench/compare/run.py``) becomes ``page.json`` in its directory: HTML fragments for
the slots the page names (``<!-- la:bench SLOT -->``), their style sheet and script (those of ``bench/page_assets``)
and the files of the run they show. The documentation's hook (``docs/_hooks/la_docs.py``) fills the slots when
the site is built with the run.

The slots (``SLOTS``):

* ``run``: which run the page shows.
* ``summary``: what the run shows in a few sentences, computed from it, and one row per method with every
  measure aggregated over the problems.
* ``problems``: every problem as every method drew it, side by side, with the measures of each result.
* ``measures``: per measure a table of problems against methods.
* ``methods``: the methods, their versions and how each was run.
* ``limits``: what each tool was not told or cannot do, and which results are missing.
* ``teaser``: Label Anything's drawing of one problem per kind of data, as links to the page (the home page).

The measures say how good a result is, not how a method reaches it. Every value is coloured on a continuous scale
between the worst and the best value of its column (of the methods on the same problem). The texts state what the
run shows, where Label Anything is behind as well as where it is ahead.
"""
from __future__ import annotations

import math
import re
import statistics
from pathlib import Path

from ..common.jsonio import read_json, write_json
from ..page import ASSETS, FILE, FORMAT, PAGE, TABLE, VIEWER_HTML, chips, count, crop_window, dur, marks_key, shot
from ..report import esc, fmt

SLOTS = ("run", "summary", "problems", "measures", "methods", "limits", "teaser")

NAMES = {"rust": "Label Anything", "ggrepel": "ggrepel", "adjusttext": "adjustText", "textalloc": "textalloc",
         "vega-label": "vega-label", "echarts": "ECharts", "d3fc": "d3fc", "greedy": "greedy (reference)"}
ABOUT = {  # method: (platform, what it does, how it ran)
    "rust": ("Rust (also TypeScript, WebAssembly)",
             "candidate positions with costs; greedy placement in priority order, then local search; labels it "
             "cannot place without a conflict are omitted",
             "the engine's defaults; the problems only fix the label box (no wrapping, no label inside its mark)"),
    "ggrepel": ("R, ggplot2", "force-based repulsion of labels from each other and from all data points",
                "<code>geom_text_repel</code> at its defaults (<code>max.overlaps = 10</code>, 10,000 iterations), "
                "seed 1, the padding around a point set to the problem's distance between mark and label; the 0.5 s "
                "time limit is lifted, so the iterations end the solve, not the machine"),
    "adjusttext": ("Python, matplotlib", "iterative repulsion; never omits a label",
                   "<code>adjust_text</code> at its defaults, with connector lines drawn; at most 100 iterations "
                   "in place of the 1 s time limit, for the same reason"),
    "textalloc": ("Python, matplotlib", "candidate positions around each point, the first free one taken",
                  "<code>allocate</code> at its defaults, except: <code>draw_all=False</code> (a label without a "
                  "free position is omitted instead of drawn over others), <code>avoid_label_lines_overlap</code> and "
                  "<code>avoid_crossing_label_lines</code> on (its lines keep off labels and each other), "
                  "<code>min_distance=0</code>"),
    "vega-label": ("JavaScript, Vega", "eight positions per point tested on an occupancy bitmap",
                   "the <code>label</code> transform at its defaults (eight anchors, <code>avoidBaseMark</code>), "
                   "the obstacles as <code>avoidMarks</code>, sorted by priority"),
    "echarts": ("JavaScript, Apache ECharts", "one position for every label; overlapping labels hidden",
                "scatter series, labels at the top, with <code>labelLayout: {hideOverlap: true}</code>"),
    "d3fc": ("JavaScript, d3fc", "greedy choice among eight positions, then overlap removal",
             "<code>layoutRemoveOverlaps(layoutGreedy())</code>, the strategy of its documentation"),
    "greedy": ("Python, this benchmark", "the first free of eight positions, in priority order",
               "a reference row, not a tool: what the simplest correct method achieves"),
}
LABEL_ONLY = ("echarts", "d3fc")
"""Tools that compare labels only with each other: marks and obstacles are not part of their model."""

MARKS = (
    ("conflict", "in conflict: overlapping labels (filled); label over a labeled point's mark or off the label area "
                 "(outlined); leader through a label or a mark; crossing leaders (ring)"),
    ("ambiguous", "misattributed label (outlined), with a line to the data point that is nearer than its own"),
    ("covered", "data point under the label of another point: an unlabeled one counts as hidden"),
)
"""What the images mark (``run.shown``): what the measures count, nothing else."""

# what each share is a share of (the time: how it is aggregated), under the headings of the summary
OF = {"usable_rate": "of the points", "misattributed": "of the points", "in_conflict": "of the points",
      "unlabeled": "of the points", "hidden": "of the unlabeled marks", "time_ms": "median"}

# key of ``measures``, heading, format, direction (+1: more is better), colours on a log scale, definition
MEASURES = (
    ("usable_rate", "Usable", "{:.0%}", +1, False,
     "Share of the points with a label a reader can use: drawn, nearer to its own point than to any other, and "
     "not lost to a conflict."),
    ("misattributed", "Misattributed", "{:.0%}", -1, False,
     "Share of the points whose label stands nearer to another data point, labeled or not, than to its own: a "
     "reader takes it for that point's. A leader attributes its label."),
    ("in_conflict", "In conflict", "{:.0%}", -1, False,
     "Share of the points whose label is lost to a conflict: it lies over a labeled point's mark or off the label "
     "area, or it is the less important of two labels that overlap or whose leaders cross."),
    ("unlabeled", "Not labeled", "{:.0%}", -1, False,
     "Share of the points for which the method draws no label."),
    ("hidden", "Hidden", "{:.1%}", -1, False,
     "Share of the unlabeled points and edges that lies under labels: a point counts with the part of its mark "
     "that labels cover, every point the same; edges count by their length."),
    ("time_ms", "Time", None, -1, True,
     "Median time of the method's own solve call after a warm-up solve, on one thread; without process start, "
     "input and output."),
)
META = {k: (label, f, d, lg, text) for k, label, f, d, lg, text in MEASURES}


def name(m: str) -> str:
    return NAMES.get(m, m)


def value(r: dict | None, key: str):
    if not r or "measures" not in r:
        return None
    return r["time_ms"]["median"] if key == "time_ms" else r["measures"].get(key)


def show(v, key: str) -> str:
    if v is None:
        return "–"
    return dur(v) if key == "time_ms" else fmt(v, META[key][1])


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


class Run:
    """A run by method and problem."""

    def __init__(self, report: dict):
        self.report = report
        self.methods = list(report["methods"])
        self.problems = list(report["problems"])
        self.by = {(r["method"], r["problem"]): r for r in report["results"]}
        # the problems every method solved: only over these are the methods' aggregates comparable
        self.common = [p["name"] for p in self.problems
                       if all("measures" in self.by.get((m, p["name"]), {}) for m in self.methods)]
        self.others = [m for m in self.methods if m not in ("rust", "greedy")]

    def values(self, method: str, key: str) -> list:
        return [v for v in (value(self.by.get((method, p)), key) for p in self.common) if v is not None]

    def aggregate(self, method: str) -> dict:
        """One method over the common problems: the mean of each share, the median time."""
        row = {}
        for key, _l, _f, _d, _lg, _t in MEASURES:
            v = self.values(method, key)
            row[key] = None if not v else statistics.median(v) if key == "time_ms" else sum(v) / len(v)
        return row


# ---------------------------------------------------------------------------
# slots
# ---------------------------------------------------------------------------
def run_html(run: Run) -> str:
    rep = run.report
    m = rep.get("machine") or {}
    machine = ", ".join(x for x in (m.get("cpu"), f"{m['cores']} cores" if m.get("cores") else "") if x)
    tools = len([x for x in run.methods if x not in ("rust", "greedy")])
    return (f"<p class='run'>The results below are those of one run: {count(len(run.problems), 'problem')}, solved "
            f"by Label Anything and {count(tools, 'other tool')} on {esc(str(rep['generated_at'])[:10])}"
            + (f" at commit <code>{esc(rep['commit'])}</code>" if rep.get("commit") else "")
            + (f" ({esc(machine)}, one thread)" if machine else "") + ".</p>")


def _range(vals: list, key: str) -> str:
    lo, hi = min(vals), max(vals)
    return show(lo, key) if show(lo, key) == show(hi, key) else f"{show(lo, key)} to {show(hi, key)}"


def findings(run: Run) -> list[str]:
    """What the run shows about Label Anything against the tools, measure by measure: each sentence is computed,
    and says so when a tool does better."""
    if "rust" not in run.methods or not run.others or not run.common:
        return []
    agg = {m: run.aggregate(m) for m in run.methods}
    me, n = agg["rust"], len(run.common)
    out = []

    def best(key: str, d: int) -> tuple[str, float]:
        m = max(run.others, key=lambda m: d * agg[m][key])
        return m, agg[m][key]

    who, v = best("usable_rate", +1)
    lost = [p for p in run.common if value(run.by[("rust", p)], "usable_rate") < max(
        value(run.by[(m, p)], "usable_rate") for m in run.others) - 1e-9]
    s = (f"<b>Usable labels.</b> Label Anything gives {show(me['usable_rate'], 'usable_rate')} of the points a "
         f"label a reader can use, on average; the other tools "
         f"{_range([agg[m]['usable_rate'] for m in run.others], 'usable_rate')}"
         f" (best: {esc(name(who))}, {show(v, 'usable_rate')}).")
    if lost:
        titles = {p["name"]: p["title"] for p in run.problems}
        s += (f" On {len(lost)} of the {n} problems another tool has more: "
              + "; ".join(f"<a href='#bench-{esc(p)}'>{esc(titles[p])}</a>" for p in lost) + ".")
    else:
        s += f" No tool has more on any of the {n} problems."
    out.append(s)
    def others(key: str) -> str:
        return _range([agg[m][key] for m in run.others], key)

    out.append(f"<b>Labels lost.</b> Of Label Anything's points, {show(me['unlabeled'], 'unlabeled')} get no label, "
               f"{show(me['misattributed'], 'misattributed')} a label that stands nearer to another point than to "
               f"its own, and {show(me['in_conflict'], 'in_conflict')} a label lost to a conflict. The other tools "
               f"leave {others('unlabeled')} without a label, misattribute {others('misattributed')} and lose "
               f"{others('in_conflict')} to conflicts.")
    who, v = best("hidden", -1)
    out.append(f"<b>Data hidden.</b> Label Anything's labels cover {show(me['hidden'], 'hidden')} of the unlabeled "
               f"points and edges; those of the other tools {others('hidden')} (least: {esc(name(who))}).")
    who, v = best("time_ms", -1)
    out.append(f"<b>Time.</b> Label Anything solves a problem in {dur(me['time_ms'])} (median); the other tools take "
               f"{_range([agg[m]['time_ms'] for m in run.others], 'time_ms')} (fastest: {esc(name(who))}).")
    return out


def summary_html(run: Run) -> str:
    if not run.common:
        return "<p>No problem was solved by every method.</p>"
    agg = {m: run.aggregate(m) for m in run.methods}
    keys = [k for k, *_ in MEASURES]
    attrs = scale_attrs([agg[m] for m in run.methods], keys)
    head = ("<tr><th class='l'>method</th>"
            + "".join(f"<th title='{esc(META[k][4])}'>{esc(META[k][0])}<br><small>{OF[k]}</small></th>" for k in keys)
            + "</tr>")
    rows = []
    for m, a in zip(run.methods, attrs):
        cells = "".join(f"<td{a.get(k, '')}>{esc(show(agg[m][k], k))}</td>" for k in keys)
        rows.append(f"<tr{' class=la' if m == 'rust' else ''}><td class='l solver'>{esc(name(m))}</td>{cells}</tr>")
    n, total = len(run.common), len(run.problems)
    over = (f"over the {n} problems" if n == total
            else f"over the {n} of {total} problems that every method solved")
    fd = findings(run)
    return (("<ul class='findings'>" + "".join(f"<li>{s}</li>" for s in fd) + "</ul>" if fd else "")
            + f"<p class='cap'>Every method {over}: the mean of each share, the median of the time. The first four "
              "columns say what becomes of each point's label and add up to 100%. Hover over a heading for its "
              "definition.</p>"
            + f"<div class='scroll'><table class='metrics'>{head}{''.join(rows)}</table></div>"
            + scale_key("each column"))


def _soft_note(r: dict) -> str:
    t = r.get("tool") or {}
    if t.get("soft") == "ignore":
        return ("<span class='soft' title='More usable labels with the unlabeled points and edges left out than with "
                "them as obstacles: this result is the one without.'>≈</span>")
    return ""


def card(run: Run, p: dict, m: str, crop, canvas) -> str:
    r = run.by.get((m, p["name"]))
    la = " la" if m == "rust" else ""
    head = f"<figcaption class='ch'><span>{esc(name(m))}</span>{_soft_note(r or {})}</figcaption>"
    if not r or "measures" not in r:
        why = (r or {}).get("skipped") or (r or {}).get("error") or "no result"
        return (f"<figure class='card{la}'>{head}<p class='naw'>"
                f"{'Not applicable' if (r or {}).get('skipped') else 'Failed'}: {esc(why)}</p></figure>")
    ms = r["measures"]
    cap = f"{name(m)} · {p['title']}"
    img = shot(r["image"], cap, cap, crop=crop, canvas=canvas)
    c = ms["counts"]
    facts = [(f"{c['usable']} of {ms['total']} usable", ""),
             (f"{c['misattributed']} misattributed", "bad" if c["misattributed"] else "ok"),
             (f"{c['in_conflict']} in conflict", "bad" if c["in_conflict"] else "ok"),
             (dur(r["time_ms"]["median"]), "")]
    return f"<figure class='card{la}'>{head}{img}{chips(facts)}</figure>"


def problem_table(run: Run, p: dict) -> str:
    keys = [k for k, *_ in MEASURES]
    rs = [run.by.get((m, p["name"])) for m in run.methods]
    attrs = scale_attrs([{k: value(r, k) for k in keys} for r in rs], keys)
    head = ("<tr><th class='l'>method</th>"
            + "".join(f"<th title='{esc(META[k][4])}'>{esc(META[k][0])}</th>" for k in keys) + "</tr>")
    rows = []
    for m, r, a in zip(run.methods, rs, attrs):
        if not r or "measures" not in r:
            why = (r or {}).get("skipped") or (r or {}).get("error") or ""
            rows.append(f"<tr class='na'><td class='l solver'>{esc(name(m))}</td>"
                        f"<td class='l' colspan='{len(keys)}'>{esc(why)}</td></tr>")
            continue
        cells = "".join(f"<td{a.get(k, '')}>{esc(show(value(r, k), k))}</td>" for k in keys)
        rows.append(f"<tr{' class=la' if m == 'rust' else ''}><td class='l solver'>{esc(name(m))}{_soft_note(r)}</td>"
                    f"{cells}</tr>")
    return f"<div class='scroll'><table class='metrics'>{head}{''.join(rows)}</table></div>"


def problem_html(run: Run, p: dict, out: Path) -> str:
    c = p.get("canvas") or {}
    crop = crop_window_of(out, run, p)
    canvas = [c.get("width"), c.get("height")]
    facts = [(count(p["n_items"], "label"), "")]
    if p.get("points"):
        facts.append((count(p["points"], "unlabeled point"), ""))
    if p.get("lines"):
        facts.append((count(p["lines"], "edge"), ""))
    facts.append((f"{c.get('width', 0):g} × {c.get('height', 0):g} px", ""))
    whole = ("<div class='tools'><button type='button' class='lnk whole' aria-pressed='false'>show full images"
             "</button></div>" if crop else "")
    cards = "".join(card(run, p, m, crop, canvas) for m in run.methods)
    return (f"<article class='case open' id='bench-{esc(p['name'])}'><div class='about'><div class='srcrow'>"
            f"<span class='src'>{esc(p['kind'])} · {esc(p['name'])}</span></div><h4>{esc(p['title'])}</h4>"
            f"<p>{esc(p['description'])}</p>{chips(facts)}</div><div class='cmp'>{whole}"
            f"<div class='cards' data-group='cmp-{esc(p['name'])}'>{cards}</div>{problem_table(run, p)}</div>"
            "</article>")


def crop_window_of(out: Path, run: Run, p: dict):
    """The densest part of a large canvas (``bench.page.crop_window``), from any result's problem; None when the
    problem file is not there (a page rebuilt away from the run)."""
    from ..common import paths

    f = paths.COMPARE / p["group"] / f"{p['name']}.json"
    return crop_window(read_json(f)) if f.exists() else None


def problems_html(run: Run, out: Path) -> str:
    groups: dict[str, list] = {}
    for p in run.problems:
        groups.setdefault(p["group_title"], []).append(p)
    nav = "".join(f"<a href='#bench-group-{esc(g.lower())}'>{esc(g)}<span>{len(ps)}</span></a>"
                  for g, ps in groups.items())
    o = ["<p class='lede'>Every problem as every method drew it. Select an image to enlarge it: it is a vector "
         "drawing that stays sharp, and the arrow keys switch between the methods at the same view. ≈ marks a "
         "tool's result without the unlabeled points and edges, where that gave it more usable labels.</p>",
         f"<nav class='groups' aria-label='Kinds of data'>{nav}</nav>",
         "<details class='more legend'><summary><b>Reading the images</b><span>label boxes, marks, leaders, omitted "
         "labels, and what the measures count</span></summary><div class='in'>" + marks_key(MARKS)
         + scale_key("each column: the methods on the same problem") + "</div></details>"]
    for g, ps in groups.items():
        o.append(f"<h3 class='grp' id='bench-group-{esc(g.lower())}'>{esc(g)}</h3><div class='cases'>"
                 + "".join(problem_html(run, p, out) for p in ps) + "</div>")
    o.append(VIEWER_HTML)
    return "".join(o)


def measures_html(run: Run) -> str:
    """Per measure, problems against methods."""
    panes, tabs = [], []
    for k, (key, label, _f, _d, _lg, text) in enumerate(MEASURES):
        head = ("<tr><th class='l'>problem</th>"
                + "".join(f"<th{' class=la' if m == 'rust' else ''}>{esc(name(m))}</th>" for m in run.methods)
                + "</tr>")
        rows, group = [], None
        for p in run.problems:
            if p["group_title"] != group:
                group = p["group_title"]
                rows.append(f"<tr class='grp'><th class='l'>{esc(group)}</th>"
                            + "<td></td>" * len(run.methods) + "</tr>")
            rs = [run.by.get((m, p["name"])) for m in run.methods]
            cells = []
            for r, at in zip(rs, scale([value(r, key) for r in rs], key)):
                if not r or "measures" not in r:
                    why = (r or {}).get("skipped") or (r or {}).get("error") or ""
                    cells.append(f"<td class='na' title='{esc(why)}'>"
                                 f"{'n/a' if (r or {}).get('skipped') else 'error'}</td>")
                else:
                    cells.append(f"<td{at}>{esc(show(value(r, key), key))}</td>")
            rows.append(f"<tr><td class='l'><a href='#bench-{esc(p['name'])}'>{esc(p['title'])}</a></td>"
                        + "".join(cells) + "</tr>")
        pid = f"bench-m-{key}"
        panes.append(f"<div class='cfg' id='{pid}' role='tabpanel'><p class='cap'>{esc(text)}</p><div class='scroll'>"
                     f"<table class='matrix'>{head}{''.join(rows)}</table></div></div>")
        tabs.append(f"<button type='button' class='tab' role='tab' aria-controls='{pid}' "
                    f"aria-selected='{'true' if k == 0 else 'false'}'>{esc(label)}</button>")
    return (f"<div class='tabs' role='tablist' aria-label='Measures'>{''.join(tabs)}</div>" + "".join(panes)
            + scale_key("each row: the methods on the same problem"))


def methods_html(run: Run) -> str:
    vers = run.report.get("versions") or {}
    rows = []
    for m in run.methods:
        plat, what, how = ABOUT.get(m, ("", "", ""))
        ver = f"commit {run.report['commit']}" if m == "rust" and run.report.get("commit") else vers.get(m) or "–"
        rows.append(f"<tr{' class=la' if m == 'rust' else ''}><td class='l solver'>{esc(name(m))}</td>"
                    f"<td class='l'>{esc(plat)}</td><td class='l wrap'>{esc(what)}</td>"
                    f"<td class='l wrap'>{how}</td><td class='l'>{esc(ver)}</td></tr>")
    return ("<div class='scroll'><table class='metrics'><tr><th class='l'>method</th><th class='l'>platform</th>"
            "<th class='l'>approach</th><th class='l'>how it ran</th><th class='l'>version</th></tr>"
            + "".join(rows) + "</table></div>")


def limits_html(run: Run) -> str:
    o = []
    label_only = [m for m in run.methods if m in LABEL_ONLY]
    if label_only:
        o.append("<li>" + " and ".join(esc(name(m)) for m in label_only)
                 + " compare labels only with each other: marks and unlabeled points are not part of their model, "
                   "so a label over another point's mark is a conflict they cannot avoid. They draw no leaders, "
                   "as vega-label draws none.</li>")
    soft = {}
    for r in run.report["results"]:
        t = r.get("tool") or {}
        if t.get("tried"):
            soft.setdefault(r["method"], []).append(t.get("soft") == "ignore")
    if soft:
        o.append("<li>A tool that avoids obstacles treats them as forbidden where Label Anything pays a cost. Each "
                 "such tool solved every problem with the unlabeled points and edges and without them, and the "
                 "result with more usable labels counts. Without them (≈ in the tables): "
                 + ", ".join(f"{esc(name(m))} on {sum(v)} of {len(v)} problems" for m, v in soft.items()) + ".</li>")
    emul: dict[str, set] = {}
    for r in run.report["results"]:
        for e in (r.get("tool") or {}).get("emulations", []):
            key = e.split(":", 1)[0]
            if not key.startswith(("soft-classes", "ggrepel-box", "ggrepel-version", "d3fc-margin")):
                emul.setdefault(r["method"], set()).add(e.split(": ", 1)[-1])
    for m, es in emul.items():
        o.append(f"<li>{esc(name(m))}: " + "; ".join(esc(e) for e in sorted(es)) + ".</li>")
    slow = sorted({r["method"] for r in run.report["results"]
                   if "time_ms" in r and not r["time_ms"].get("warmup", True)})
    if slow:
        o.append("<li>Timed by a single solve without warm-up on the problems where a solve takes longer than "
                 f"{run.report['slow_ms'] / 1000:g} s: " + ", ".join(esc(name(m)) for m in slow) + ".</li>")
    na = [r for r in run.report["results"] if "measures" not in r]
    for r in na:
        o.append(f"<li>{esc(name(r['method']))} has no result for {esc(r['problem'])}: "
                 f"{esc(r.get('skipped') or r.get('error') or '')}</li>")
    for m, why in (run.report.get("missing") or {}).items():
        o.append(f"<li>{esc(name(m))} is not in this run: {esc(why)}</li>")
    o.append(f"<li>One run on one machine; {count(len(run.problems), 'problem')}. Label Anything's time includes "
             "measuring the label texts; the other tools are handed the measured boxes. The time of ECharts is "
             "that of laying out its chart, of which the labels are a part.</li>")
    return "<ul class='findings'>" + "".join(o) + "</ul>"


def teaser_html(run: Run) -> str:
    """Label Anything's result of the first problem of each kind of data, as links to the problems on the page."""
    items, seen = [], set()
    for p in run.problems:
        img = (run.by.get(("rust", p["name"])) or {}).get("image")
        if p["group"] in seen or not img:
            continue
        seen.add(p["group"])
        w, h = img.get("size") or (3, 2)
        items.append(f"<a href='{PAGE}#bench-{esc(p['name'])}'><img src='{FILE}{esc(img['img'])}' "
                     f"alt='{esc(p['title'])}' width='{w}' height='{h}' loading='lazy' decoding='async'>"
                     f"<span>{esc(p['title'])}</span></a>")
    return f"<div class='teaser'>{''.join(items)}</div>" if items else ""


# ---------------------------------------------------------------------------
# page.json
# ---------------------------------------------------------------------------
def slots(out: Path, report: dict) -> dict[str, str]:
    run = Run(report)
    parts = {"run": run_html(run), "summary": summary_html(run), "problems": problems_html(run, out),
             "measures": measures_html(run), "methods": methods_html(run), "limits": limits_html(run),
             "teaser": teaser_html(run)}
    return {k: f"<div class='la-bench la-bench-{k}'>{parts[k].replace('<table>', TABLE)}</div>" if parts[k] else ""
            for k in SLOTS}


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
