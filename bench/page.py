"""The test suite on the Gallery page of the documentation (``docs/gallery.md``): what a run contributes to it.

The run is one of the regression suite (``bench/run.py``); the comparison with other labeling tools has its own
page generator, ``bench/compare/page.py``, which uses the helpers and the style sheet of this one. The Gallery
page, written for users, shows only the slot ``showcase``; the others describe the run and compare its solvers (the
reference solvers, or an adapter of ``bench/baselines`` run ad hoc), for pages built from them.

There is no report page of its own. A run (``results.json``) and its gallery (``gallery/gallery.json``, written by
``python -m bench.gallery``: captions and vector drawings of the run's problems by every method, frames of the
stability sequences, notes on known limitations) become ``page.json`` in the run directory: HTML fragments for the
slots the page names (``<!-- la:suite SLOT -->``), the style sheet and script they need, and the list of the run's
files they show. The documentation's hook (``docs/_hooks/la_docs.py``) fills the slots and publishes those files
when the site is built with a run directory (``bench-report/``, or ``LA_BENCH_REPORT``); without one the page says
so.

The slots (``SLOTS``):

* ``run``: which run the page shows.
* ``summary``: Label Anything's headline numbers next to the range of the other methods, and where every method
  stands on six measures (a dot on a strip per measure, further right is better); folded, every aggregated value.
* ``gallery``: one card per problem of the run, by kind of data, with Label Anything's result, a caption and its
  numbers. A card unfolds into the comparison: the same problem drawn by every method, side by side, and a table of
  their measures (each value coloured against the median of all methods on that problem). The stability sequences
  are cards too, with three frames. Selecting an image opens a viewer that zooms and switches between the methods
  at the same view.
* ``results``: per question (validity, completeness, clarity, priority, efficiency, stability) the finding in a
  sentence, unfolding into the values per problem and method.
* ``limits``: the problems on which another method does better, the gallery's notes on known weaknesses, and what
  limits the comparison.
* ``methods``: the methods compared, their versions and configurations, and the definitions of the measures.
* ``details``: folded, the performance targets, release gates, implementation parity, changes since the previous
  release and the runtime against the problem size.
* ``teaser``: four of the gallery's cards as links, for the home page.
* ``showcase``: the gallery for users: the gallery's pictures of Label Anything's results with their titles, by kind
  of data; no numbers, comparisons, notes on the run or the stress test.

A fragment names a file of the run as ``la-bench:<path relative to the run directory>`` and the Gallery page as
``la-bench-page:``; the hook turns both into addresses. The texts are concise: declarative sentences, one term per
concept (method, item, mark, placed, omitted), no idioms. Nothing is loaded from other servers; without JavaScript
the page shows everything but the image viewer.
"""
from __future__ import annotations

import functools
import math
import re
import statistics
from pathlib import Path

from . import render
from .common import paths
from .common.jsonio import read_json, write_json
from .common.model import load_problem
from .perf import implementation
from .report import (EPS, HEAT_CLASS, HEAT_TEXT, META, METRICS, SCALING_SCENARIO, SEQ_METRICS, TABLE_COLS, _compact,
                     _mean, _numbers, esc, fmt, heat, heat_attrs, kind, others_better, runtime_panels, runtime_points,
                     runtime_svg, scaling_exponent)

ASSETS = Path(__file__).resolve().parent / "page_assets"
FORMAT = 1
"""The version of ``page.json``; the documentation's hook shows a run only in the version it knows."""
SLOTS = ("run", "summary", "gallery", "results", "limits", "methods", "details", "teaser", "showcase")
FILE, PAGE = "la-bench:", "la-bench-page:"
"""How a fragment names a file of the run (``la-bench:gallery/img/x.svg``) and the Gallery page."""

# ---------------------------------------------------------------------------
# labelers
# ---------------------------------------------------------------------------
NAMES = {"rust": "Label Anything", "ts": "Label Anything (TypeScript)", "wasm": "Label Anything (WebAssembly)",
         "ggrepel": "ggrepel", "adjusttext": "adjustText", "textalloc": "textalloc", "vega-label": "vega-label",
         "echarts": "ECharts", "d3fc": "d3fc", "qgis": "QGIS", "maplibre": "MapLibre GL JS",
         "greedy": "greedy", "naive": "naive", "rust-low": "Label Anything (low)",
         "rust-high": "Label Anything (high)"}
APPROACH = {  # solver: (platform, approach) for the table of methods and the tooltips
    "ggrepel": ("R, ggplot2", "force-based repulsion"),
    "adjusttext": ("Python, matplotlib", "iterative repulsion; never omits labels"),
    "textalloc": ("Python, matplotlib", "candidate positions around each point"),
    "vega-label": ("JavaScript, Vega", "candidate positions with an occupancy bitmap"),
    "echarts": ("JavaScript, Apache ECharts", "one position per label; overlapping labels hidden"),
    "d3fc": ("JavaScript, d3fc", "greedy placement with overlap removal"),
    "qgis": ("C++ (PyQGIS), QGIS", "candidate positions with costs, solved over all labels (PAL)"),
    "maplibre": ("JavaScript, MapLibre GL JS", "first free of the variable anchors, in priority order"),
    "greedy": ("Python, this benchmark", "the first free of 8 positions, in priority order"),
    "naive": ("Python, this benchmark", "every label at the top right; no collision test"),
}
LA_APPROACH = ("candidate positions with costs: greedy placement in priority order and local search; hard "
               "constraints verified exactly")


ORDER = ("ggrepel", "adjusttext", "textalloc", "vega-label", "echarts", "d3fc", "qgis", "maplibre", "greedy",
         "naive")
"""The order of the other methods: the most used tools (R, Python, JavaScript) first, the reference rows last."""


def name(s: str) -> str:
    if s in NAMES:
        return NAMES[s]
    return f"Label Anything ({s})" if implementation(s) else s


def about(s: str) -> str:
    """One line on a method, its platform and approach (tooltips)."""
    if implementation(s):
        return f"{name(s)}: {LA_APPROACH}"
    plat, appr = APPROACH.get(s, ("", ""))
    return f"{name(s)} ({plat}): {appr}" if plat else name(s)


def reference(solvers: list[str]) -> str | None:
    """The Label Anything solver every comparison starts with: the Rust engine where it ran, else the first
    implementation."""
    la = [s for s in solvers if implementation(s)]
    # the engine at its defaults; rust-low, rust-high (--levels) are other settings, not implementations
    if "rust" in la:
        return "rust"
    return next((s for s in la if implementation(s) == "rust"), la[0] if la else None)


class Pick:
    """The methods of a run in the order the page shows them: ``ref`` (Label Anything), its other implementations
    and settings, the tools in ``ORDER``, the rest."""

    def __init__(self, solvers: list[str]):
        self.ref = reference(solvers)
        others = [s for s in solvers if s != self.ref]
        la = [s for s in others if implementation(s)]
        tools = sorted((s for s in others if s in ORDER), key=ORDER.index)
        self.sel = la + tools + [s for s in others if s not in la and s not in tools]
        self.order = ([self.ref] if self.ref else []) + self.sel

    def rank(self, s: str) -> int:
        return self.order.index(s) if s in self.order else len(self.order)


# ---------------------------------------------------------------------------
# small pieces
# ---------------------------------------------------------------------------
def dur(ms: float | None) -> str:
    """A duration for reading: 0.42 ms, 8.5 ms, 85 ms, 1.2 s, 2.5 min."""
    if ms is None:
        return "–"
    if ms < 1:
        return f"{ms:.2f} ms"
    if ms < 10:
        return f"{ms:.1f} ms"
    if ms < 1000:
        return f"{ms:.0f} ms"
    if ms < 60_000:
        return f"{ms / 1000:.1f} s"
    return f"{ms / 60_000:.1f} min"


def count(n: int, noun: str) -> str:
    """``n`` and the noun, plural unless ``n`` is 1: "1 problem", "12 problems"."""
    return f"{n:,} {noun}{'' if n == 1 else 's'}"


def chips(items) -> str:
    """``[text, kind]`` pairs as chips; kind "", "ok", "warn" or "bad"."""
    return '<ul class="chips">' + "".join(f'<li class="{esc(k)}">{esc(t)}</li>' if k else f"<li>{esc(t)}</li>"
                                          for t, k in items) + "</ul>"


def _icon(d: str) -> str:
    return (f'<svg viewBox="0 0 20 20" aria-hidden="true"><path d="{d}" fill="none" stroke="currentColor" '
            'stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>')


def shot(m: dict, alt: str, caption: str, prefix: str = "", lazy: bool = True, crop: list | None = None,
         canvas: list | None = None, cls: str = "shot") -> str:
    """The image, linked to the image the viewer zooms into. ``m``: ``img``, ``size`` (shown at), ``full`` and
    ``full_size`` (the largest size the viewer zooms to; an SVG is drawn again at every zoom), paths relative to
    ``prefix`` in the run directory. With ``crop`` ([x, y, w, h] of the ``canvas`` [width, height]) only that detail
    is shown, at the image's width, and the viewer opens on it."""
    prefix = FILE + prefix
    full, fs, size = m.get("full", m["img"]), m.get("full_size") or m.get("size"), m.get("size")
    vec = ' data-vector="1"' if str(full).endswith(".svg") else ""
    dims = f' width="{size[0]}" height="{size[1]}"' if size else ""
    data = f' data-w="{fs[0]}" data-h="{fs[1]}" data-bw="{size[0]}"' if fs and size else ""
    load = ' loading="lazy" decoding="async"' if lazy else ""
    style, istyle, badge = "", "", ""
    if crop and canvas and canvas[0] and canvas[1]:
        (x, y, w, h), (cw, ch) = crop, canvas
        cls += " crop"
        data += f' data-crop="{x / cw:.4f},{y / ch:.4f},{w / cw:.4f},{h / ch:.4f}"'
        style = f' style="aspect-ratio:{w:g}/{h:g}"'
        istyle = f' style="width:{cw / w * 100:.2f}%;left:{-x / w * 100:.2f}%;top:{-y / h * 100:.2f}%"'
        badge = "<span class='badge'>densest region · select for the full image</span>"
    return (f'<a class="{cls}" href="{esc(prefix + full)}" target="_blank" rel="noopener"{data}{vec}{style} '
            f'data-caption="{esc(caption)}"><img src="{esc(prefix + m["img"])}" alt="{esc(alt)}"{dims}{load}'
            f'{istyle}>{badge}</a>')


def _image_size(path: Path) -> list[int] | None:
    try:
        from PIL import Image

        with Image.open(path) as im:
            return list(im.size)
    except (OSError, ValueError):
        return None


def _status_cell(passed: bool | None, text_ok="pass", text_bad="FAIL") -> str:
    if passed is None:
        return "<td class='l'>–</td>"
    return f"<td class='l good'>✓ {text_ok}</td>" if passed else f"<td class='l bad'>✗ {text_bad}</td>"


def _baseline_note(r: dict) -> str:
    b = r.get("baseline") or {}
    items = b.get("emulations", []) + [f"not supported: {u}" for u in b.get("unsupported", [])]
    if not items:
        return ""
    tip = "\n".join(items)
    return f"<span class='em' title='{esc(tip)}'>≈ {len(items)}</span>"


# ---------------------------------------------------------------------------
# what the measures mean
# ---------------------------------------------------------------------------
GLOSSARY = {
    "placed_rate": ("placed", "Share of items with a placed label."),
    "usable_rate": ("usable", "Share of items whose label remains after conflicts are resolved in priority order: a "
                              "label over a mark, a hard obstacle or the canvas edge is removed; of two conflicting "
                              "labels, the more important one is kept. Methods that never omit labels but let them "
                              "overlap score low."),
    "hard_violations": ("hard violations", "Violations of hard constraints: labels overlapping labels, marks or hard "
                                           "obstacles; labels outside the canvas; crossing leaders; leaders through "
                                           "the text of labels; and Label Anything's clearance rules for leaders "
                                           "(near or through marks)."),
    "hard_conflicts": ("conflicts", "Hard violations that apply to every method: overlaps, crossings and leaders "
                                    "through the text of a label, without Label Anything's clearance rules (a "
                                    "leader through another mark or the empty corner of a label's box is none)."),
    "clarity_unclear_rate": ("unclear", "Share of placed labels without a leader whose own mark is not unambiguously "
                                        "the nearest data point: another point is nearer, or less than 0.2 em "
                                        "farther away."),
    "ambiguity_rate": ("ambiguous", "Share of placed labels nearer to another item than to their own (a coarser "
                                    "criterion than unclear)."),
    "points_covered_rate": ("points covered", "Share of data points (marks and unlabeled points) covered by the "
                                              "label of another item."),
    "labels_close_rate": ("labels too close", "Share of placed labels less than 0.4 em from the nearest other "
                                              "label; such labels are read as one."),
    "line_along_rate": ("lines along", "Of the lines with a label of their own (edges, streets): the share whose "
                                       "label lies along the line, on it or beside it, rather than beside a "
                                       "point halfway along it, on a leader, or nowhere."),
    "line_middle_offset": ("line middle offset", "For labels along their line: the mean distance from the middle "
                                                 "of the line, as a share of half its length (0: the middle, "
                                                 "1: an end)."),
    "line_angle_error_deg": ("line angle error", "For turned labels along their line: the largest angle between "
                                                 "a label and the line under it, in degrees."),
    "clutter": ("clutter", "Edge density added by labels and leaders: outline length of the glyphs, twice the "
                           "length of each leader and the perimeter of icon and box labels, per canvas pixel; "
                           "informational, since more labels add clutter."),
    "priority_inversions": ("inversions", "Omitted items for which a position free of all more important labels "
                                          "existed; a less important label occupies it."),
    "ndcg_at_k": ("NDCG@k", "Normalized discounted cumulative gain of the placed labels with respect to priority; "
                            "1 if exactly the most important items are labeled."),
    "leader_crossings": ("crossings", "Pairs of crossing leaders."),
    "leader_near_crossings": ("near crossings", "Pairs of leaders closer than 4 px without crossing; they are "
                                                "perceived as crossing."),
    "leader_mark_touches": ("leader–mark", "Leaders passing within 1.5 px of the mark of another item."),
    "adjacent_gap_abs_mean": ("gap px", "Mean absolute deviation of adjacent labels from the intended distance to "
                                        "their mark, in px; 0 is best."),
    "position_rank_mean": ("pos. rank", "Mean preference rank of the chosen position (0 top, 1 right, 2 bottom, "
                                        "3 left, 4–7 corners)."),
    "region_coverage": ("regions labeled", "Share of populated regions (cells 8 em wide) with at least one label; "
                                           "a measure of spatial spread."),
    "soft_coverage_mean": ("soft cov.", "Mean share of label area over soft obstacles, e.g. lines that may be "
                                        "covered at a cost."),
    "engine_ms": ("engine ms", "Runtime reported by the method, median over runs."),
    "wall_ms": ("wall ms", "Wall-clock time of a complete run, including process start-up and I/O; median and "
                           "95th percentile."),
    "peak_mb": ("peak MB", "Peak memory of the method's process."),
    "displacement_mean_px": ("displacement", "Mean label displacement between consecutive frames, relative to the "
                                             "anchor, in px."),
    "flip_rate": ("flip rate", "Share of labels that change side between consecutive frames."),
    "nesting_rate": ("nesting rate", "Share of zoom-in steps after which all labels still in view remain placed."),
    "nesting_fraction_mean": ("nesting fraction", "Mean share of labels that remain placed after a zoom-in step."),
}


def tip(key: str) -> str:
    g = GLOSSARY.get(key)
    return f' title="{esc(g[1])}"' if g else ""


def heat_key(where: str, detail: bool = False) -> str:
    """The legend of the table colours: each value against the median of ``where``."""
    more = (" (counts, times and memory as ratios; small deviations grey; uncoloured columns unranked)"
            if detail else "")
    return (f"<div class='key heat'><span class='lead'><b>Colour scale</b>&nbsp;relative to the median of "
            f"{esc(where)}{more}:</span>"
            + "".join(f"<span><i class='sw {HEAT_CLASS[c]}'></i>{HEAT_TEXT[c]}</span>" for c in HEAT_CLASS)
            + "<span><b>bold</b>&nbsp;best value</span></div>")


def marks_key(violations=None) -> str:
    """How to read the images: labels, marks, leaders, omitted items and the violations drawn over them
    (``violations``: ``(key, text)`` of those a page draws, by default all of ``render.VIOLATIONS``)."""
    if violations is None:
        violations = [(k, text) for k, _c, text in render.VIOLATIONS]
    mark, lead, omit = render.MARK_STROKE, render.LEADER, render.UNPLACED
    base = [
        f'<svg width="44" height="18" viewBox="0 0 44 18" aria-hidden="true"><rect width="44" height="18" '
        f'fill="{render.OBST}"/><circle cx="33" cy="6" r="3" fill="{render.MARK_FILL}" stroke="{mark}" '
        f'stroke-width="0.8"/>{render.icon_text(9, 14, "Label")}</svg>label, over a white halo: the rest of its '
        "box hides nothing",
        f'<svg width="56" height="18" viewBox="0 0 56 18" aria-hidden="true"><circle cx="6" cy="12" r="4" '
        f'fill="{render.MARK_FILL}" stroke="{mark}"/><circle cx="17" cy="12" r="4" fill="#e15759" '
        f'fill-opacity="0.75" stroke="{render._darker("#e15759")}"/><polyline points="21,10 40,4 54,4" '
        f'fill="none" stroke="{lead}" stroke-width="1.5"/></svg>item mark (in its data colour, if any) and leader',
        f'<svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true"><path d="M4 4 L14 14 M14 4 L4 14" '
        f'stroke="{omit}" stroke-width="2.2"/></svg>item with omitted label',
    ]
    return ("<div class='key marks'>" + "".join(f"<span>{b}</span>" for b in base)
            + "".join(f"<span>{render.violation_icon(k)}{esc(text)}</span>" for k, text in violations)
            + "</div>")


# ---------------------------------------------------------------------------
# aggregates per solver
# ---------------------------------------------------------------------------
def engine_ms(r: dict) -> float | None:
    """The solver's own runtime (median), else the wall time."""
    v = (r.get("runtime_reported") or {}).get("median")
    if not isinstance(v, (int, float)):
        v = (r.get("runtime") or {}).get("median")
    return v if isinstance(v, (int, float)) else None


def aggregates(report: dict, solver: str) -> dict:
    """One solver over the problems it ran: means of the rates, sums of the counts and times, the median time per
    problem, the peak memory and the scaling exponent."""
    rs = [r for r in report["results"] if r["solver"] == solver]
    ok = [r for r in rs if "summary" in r]
    engs = [v for v in ((r.get("runtime_reported") or {}).get("median") for r in ok) if isinstance(v, (int, float))]
    mem = [v for v in ((r.get("peak_rss_mb") or {}).get("max") for r in ok) if isinstance(v, (int, float))]
    times = [t for t in (engine_ms(r) for r in ok) if t is not None]
    row = {"problems": len(ok), "n/a": sum(1 for r in rs if "skipped" in r),
           "errors": sum(1 for r in rs if "error" in r),
           "violating": sum(1 for r in ok if r["summary"].get("hard_violations")),
           "engine_ms": sum(engs) if engs else None, "wall_ms": sum(r["runtime"]["median"] for r in ok) if ok else None,
           "peak_mb": max(mem) if mem else None, "scaling": scaling_exponent(report["results"], solver),
           "time_ms": statistics.median(times) if times else None}
    for k in ("placed_rate", "usable_rate", "ambiguity_rate", "clarity_unclear_rate", "points_covered_rate",
              "labels_close_rate", "clutter"):
        row[k] = _mean(_numbers(ok, k))
    for k in ("hard_violations", "hard_conflicts", "priority_inversions"):
        v = _numbers(ok, k)
        row[k] = sum(v) if v else None
    return row


# ---------------------------------------------------------------------------
# summary
# ---------------------------------------------------------------------------
STAND = (  # key of ``aggregates``, title, how it aggregates, format, direction (+1: more is better), log scale
    ("usable_rate", "Usable labels", "mean", "{:.1%}", +1, False),
    ("hard_violations", "Hard violations", "sum", "{:,d}", -1, True),
    ("clarity_unclear_rate", "Unclear labels", "mean", "{:.1%}", -1, False),
    ("points_covered_rate", "Points covered", "mean", "{:.1%}", -1, False),
    ("labels_close_rate", "Labels too close", "mean", "{:.1%}", -1, False),
    ("time_ms", "Time per problem", "median", None, -1, True),
)
STRIP_W, STRIP_A, STRIP_B = 76, 6, 70


def _domain(vals: list[float], f: str | None, log: bool) -> tuple[float, float, callable]:
    """The strip's range: (lo, hi, transform); rates in steps of 5 points, log scales in decades."""
    if log:
        if f is None:  # times: log10(ms)
            t = lambda v: math.log10(max(v, 1e-3))  # noqa: E731
        else:  # counts: log10(1 + v), 0 at the left end
            t = lambda v: math.log10(1 + max(v, 0))  # noqa: E731
        ts = [t(v) for v in vals]
        lo, hi = math.floor(min(ts)), math.ceil(max(ts))
    else:
        t = lambda v: v  # noqa: E731
        lo, hi = math.floor(min(vals) * 20) / 20, math.ceil(max(vals) * 20) / 20
    if hi - lo < 1e-9:
        lo, hi = lo - (1 if log else 0.05), hi + (1 if log else 0.05)
    return lo, hi, t


def _end(v: float, f: str | None, log: bool) -> str:
    """A strip's end value for its axis label."""
    if not log:
        return f"{v:.0%}"
    if f is None:  # a decade of ms
        ms = 10 ** v
        return f"{ms:g} ms" if ms < 1000 else f"{ms / 1000:g} s"
    return _compact(10 ** v) if v > 0 else "0"


def _strip(field: list[float], x: float) -> str:
    def px(f: float) -> float:
        return STRIP_A + f * (STRIP_B - STRIP_A)
    return (f'<svg class="strip" width="{STRIP_W}" height="18" viewBox="0 0 {STRIP_W} 18" aria-hidden="true">'
            f'<line class="track" x1="{STRIP_A}" y1="9" x2="{STRIP_B}" y2="9"/>'
            + "".join(f'<circle class="ghost" cx="{px(f):.1f}" cy="9" r="2.5"/>' for f in field)
            + f'<circle class="me" cx="{px(x):.1f}" cy="9" r="5"/></svg>')


def standings_html(stats: dict[str, dict], pick: Pick, n_problems: int) -> str:
    """Where each labeler stands: per measure a strip with every labeler (grey) and the row's one (dark; Label
    Anything blue), further right is better, the value beside it."""
    rows = [s for s in pick.order if stats[s]["problems"]]
    cols = []
    for key, title, how, f, d, log in STAND:
        vals = [stats[s][key] for s in rows if stats[s].get(key) is not None]
        if not vals:
            continue
        lo, hi, t = _domain(vals, f, log)

        def pos(v, lo=lo, hi=hi, t=t, d=d):
            x = (t(v) - lo) / (hi - lo)
            return x if d > 0 else 1 - x
        cols.append((key, title, how, f, d, log, lo, hi, pos, [pos(v) for v in vals]))
    if not cols:
        return ""
    o = ["<div class='scroll'><table class='stand'><thead><tr><th>method</th>"
         + "".join(f"<th{tip(k)}>{esc(title)}<span class='dir'>{esc(how)} · better →</span></th>"
                   for k, title, how, *_ in cols) + "</tr>"
         "<tr class='axis'><td></td>" + "".join(
             f"<td><span class='pad'></span><span class='ends'><span>{esc(_end(lo if d > 0 else hi, f, lg))}</span>"
             f"<span>{esc(_end(hi if d > 0 else lo, f, lg))}</span></span></td>"
             for _k, _t, _h, f, d, lg, lo, hi, _p, _fl in cols) + "</tr></thead><tbody>"]
    for s in rows:
        st = stats[s]
        n = st["problems"]
        note = count(n, "problem") if n == n_problems else f"{n} of {count(n_problems, 'problem')}"
        cells = []
        for key, _t, _h, f, _d, _l, _lo, _hi, pos, field in cols:
            v = st.get(key)
            if v is None:
                cells.append("<td class='v'>–</td>")
                continue
            text = dur(v) if f is None else fmt(v, f)
            cells.append(f"<td class='v'><span>{esc(text)}</span>{_strip(field, pos(v))}</td>")
        cls = " class='la'" if s == pick.ref or implementation(s) else ""
        o.append(f"<tr{cls}><td class='solver' title='{esc(about(s))}'>{esc(name(s))}"
                 f"<small>{esc(note)}</small></td>" + "".join(cells) + "</tr>")
    o.append("</tbody></table></div>")
    return "".join(o)


SUMMARY_COLS = [  # (key, heading, format, direction, log scale)
    ("problems", "problems", "{:d}", 0, False),
    ("n/a", "n/a", "{:d}", 0, False),
    ("errors", "errors", "{:d}", -1, True),
    ("placed_rate", "placed (mean)", "{:.1%}", +1, False),
    ("usable_rate", "usable (mean)", "{:.1%}", +1, False),
    ("hard_violations", "hard viol. (sum)", "{:d}", -1, True),
    ("hard_conflicts", "conflicts (sum)", "{:d}", -1, True),
    ("violating", "problems with hard viol.", "{:d}", -1, True),
    ("ambiguity_rate", "ambig. (mean)", "{:.1%}", -1, False),
    ("clarity_unclear_rate", "unclear (mean)", "{:.1%}", -1, False),
    ("points_covered_rate", "points covered (mean)", "{:.1%}", -1, False),
    ("labels_close_rate", "labels close (mean)", "{:.1%}", -1, False),
    ("clutter", "clutter (mean)", "{:.2%}", 0, False),
    ("priority_inversions", "inversions (sum)", "{:d}", -1, True),
    ("engine_ms", "engine ms (sum of medians)", "{:,.1f}", -1, True),
    ("wall_ms", "wall ms (sum of medians)", "{:,.1f}", -1, True),
    ("peak_mb", "peak MB (max)", "{:,.0f}", -1, True),
    ("scaling", "runtime ∝ n^k", "{:.2f}", -1, False),
]


def summary_table(report: dict, stats: dict[str, dict], pick: Pick) -> str:
    """One row per solver, every column coloured against the median of all solvers."""
    tips = {"scaling": f"Exponent k: slope of log runtime over log number of items ({SCALING_SCENARIO})"}
    solvers = sorted(report["solvers"], key=pick.rank)
    o = ["<div class='scroll'><table><tr><th class='l'>method</th><th class='l'>type</th>"
         + "".join(f"<th title='{esc(tips[k])}'>{esc(h)}</th>" if k in tips else f"<th{tip(k)}>{esc(h)}</th>"
                   for k, h, _f, _d, _l in SUMMARY_COLS) + "</tr>"]
    rows = [stats[s] for s in solvers]
    attrs = heat_attrs(rows, [(k, f, d, lg) for k, _h, f, d, lg in SUMMARY_COLS])
    for s, row, a in zip(solvers, rows, attrs):
        k = kind(s)
        typ = NAMES["rust"] if k == "label-anything" else k
        o.append(f"<tr class='{'la' if k == 'label-anything' else ''}'><td class='l solver' "
                 f"title='{esc(s)}'>{esc(name(s))}</td><td class='l'>{esc(typ)}</td>"
                 + "".join(f"<td{a[c]}>{fmt(row[c], f)}</td>" for c, _h, f, _d, _l in SUMMARY_COLS) + "</tr>")
    o.append("</table></div>")
    return "".join(o)


# ---------------------------------------------------------------------------
# the gallery: one card per problem, unfolding into the comparison
# ---------------------------------------------------------------------------
CHAPTERS = (  # id, title, subtitle, lede, scenarios; the gallery's section of the same id gives the lede. In the
    # order of the page: charts first, maps after them
    ("charts", "Charts", "scatterplots, bubble charts, line charts",
     "Labels adjacent to their marks and clear of axes, legends and other labels: scatterplot outliers, Gapminder "
     "bubbles, genes in a volcano plot and line ends.",
     ("03-gapminder", "02-volcano", "09-line-end-labels", "01-software-metrics")),
    ("images", "Photographs", "area anchors, leaders, margin labels",
     "Regions of photographs and drawings, labeled inside, adjacent or in the margin with leaders.",
     ("08-illustration",)),
    ("graphs", "Networks", "nodes of graphs",
     "Nodes of node-link diagrams, between the edges.", ("07-node-link",)),
    ("maps", "Maps", "airports and points of interest",
     "Dense, unevenly distributed point sets in which major locations take precedence: the busiest airports "
     "worldwide and in Europe, and points of interest on a city map.", ("05-airports", "06-city-pois")),
    ("priority", "Priority", "selection under limited space",
     "When not all labels fit, priority determines which ones are placed.", ("12-priority",)),
    ("scale", "Scale", "hundreds to thousands of labels",
     "Airports at ten times their real density (jittered copies of real airports) at increasing problem sizes; "
     "runtime as a function of the number of labels.", ("10-stress",)),
)
MOTION = ("motion", "Motion", "zooming, panning, moving nodes",
          "In interactive maps and animated graphs, every frame is labeled anew; labels that move or change sides "
          "between frames are hard to track. Label Anything solves each frame with the previous result as warm "
          "start. Each card shows the first, the middle and the last frame.")


def case_id(scenario: str, config: str) -> str:
    """The anchor of a problem's card in the gallery."""
    return f"{scenario}--{config}"


def _card_chips(r: dict) -> list[tuple[str, str]]:
    s = r["summary"]
    out = [(f"{s['placed']:,} of {s['total']:,} placed", "")]
    u = s.get("usable")
    if isinstance(u, (int, float)) and u < s["placed"]:
        out.append((f"{int(u):,} usable", "warn"))
    hv = s.get("hard_violations") or 0
    out.append(("no hard violations", "ok") if hv == 0 else (f"{hv:,} hard violation{'s' if hv != 1 else ''}", "bad"))
    ur = s.get("clarity_unclear_rate")
    if ur:
        out.append((f"{ur:.0%} unclear", "warn"))
    ln = s.get("line_labels")
    if ln:
        out.append((f"{round((s.get('line_along_rate') or 0) * ln):,} of {ln:,} lines labeled along the line", ""))
    t = engine_ms(r)
    if t is not None:
        out.append((dur(t), ""))
    return out


def card_html(r: dict, cell: dict | None, out: Path, pick: Pick, caption: str, crop: list | None = None,
              canvas: list | None = None) -> str:
    """One labeler's result for a problem: its name, the image (the gallery's vector drawing, else the run's), the
    main numbers; or why it did not run."""
    s = r["solver"]
    la = " la" if s == pick.ref or implementation(s) else ""
    note = _baseline_note(r)
    head = (f"<figcaption class='ch'><span title='{esc(about(s))}'>{esc(name(s))}</span>"
            f"{note}</figcaption>")
    if "summary" not in r:
        why = r.get("skipped") or r.get("error") or "no result"
        return (f"<figure class='card{la}'>{head}<p class='naw'>"
                f"{'Not applicable' if 'skipped' in r else 'Failed'}: {esc(why)}</p></figure>")
    if cell and cell.get("img"):
        img = shot(cell, f"{name(s)}: {caption}", f"{name(s)} · {caption}", "gallery/", crop=crop, canvas=canvas)
    elif r.get("image"):
        size = _image_size(out / r["image"])
        m = {"img": r["image"], "size": size, "full": r["image"], "full_size": size}
        img = shot(m, f"{name(s)}: {caption}", f"{name(s)} · {caption}", crop=crop, canvas=canvas)
    else:
        img = "<p class='naw'>No image in this run.</p>"
    return f"<figure class='card{la}'>{head}{img}{chips(_card_chips(r))}</figure>"


CROP = (600.0, 400.0)
"""Canvas px of the detail a card shows of a large problem, at about its own size."""


def crop_window(problem: dict, size: tuple[float, float] = CROP) -> list[float] | None:
    """The window of ``size`` holding the most items' reference points (the densest part, where labelers differ
    most), as [x, y, w, h] in canvas px; None when the whole canvas stays legible at the window's size (an area
    less than 3.2 times the window's)."""
    c = problem.get("canvas") or {}
    W, H = float(c.get("width", 0) or 0), float(c.get("height", 0) or 0)
    w, h = size
    if not W or not H or W * H <= 3.2 * w * h:
        return None
    w, h = min(w, W), min(h, H)
    pts = [it.ref for it in load_problem(problem).items]
    if not pts:
        return None
    mx, my = sum(x for x, _ in pts) / len(pts), sum(y for _, y in pts) / len(pts)

    def starts(total: float, span: float) -> list[float]:
        n = max(1, math.ceil((total - span) / (span / 12)))
        return [(total - span) * k / n for k in range(n + 1)]
    best = None
    for x0 in starts(W, w):
        for y0 in starts(H, h):
            n = sum(1 for x, y in pts if x0 <= x < x0 + w and y0 <= y < y0 + h)
            d = (x0 + w / 2 - mx) ** 2 + (y0 + h / 2 - my) ** 2
            if best is None or (n, -d) > (best[0], -best[1]):
                best = (n, d, x0, y0)
    return [round(best[2], 1), round(best[3], 1), w, h]


def problem_crop(path: str) -> tuple[list[float] | None, list[float] | None]:
    """(crop_window, [canvas width, height]) of the problem file ``path`` (relative to the repository); (None, None)
    when it is not there, e.g. a report rebuilt away from the run."""
    f = paths.REPO / path
    if not path or not f.exists():
        return None, None
    return _crop_of(str(f), f.stat().st_mtime_ns)


@functools.lru_cache(maxsize=256)
def _crop_of(path: str, _mtime: int) -> tuple[list[float] | None, list[float] | None]:
    problem = read_json(Path(path))
    c = problem.get("canvas") or {}
    return crop_window(problem), [c.get("width"), c.get("height")]


KEY_COLS = ["placed_rate", "usable_rate", "hard_violations", "clarity_unclear_rate", "points_covered_rate",
            "labels_close_rate", "priority_inversions"]
SCENARIO_HEAT = ([(k, META[k][1], META[k][2], "d" in META[k][1]) for k in TABLE_COLS]
                 + [("engine_ms", "{:,.1f}", -1, True), ("wall_ms", "{:,.1f}", -1, True),
                    ("peak_mb", "{:,.0f}", -1, True)])


def _scenario_values(r: dict) -> dict:
    """The values a scenario table colours: the metrics of ``TABLE_COLS``, the runtimes and the memory."""
    return {**{k: r["summary"].get(k) for k in TABLE_COLS},
            "engine_ms": (r.get("runtime_reported") or {}).get("median"), "wall_ms": r["runtime"]["median"],
            "peak_mb": (r.get("peak_rss_mb") or {}).get("max")}


def _heat_by_group(items: list[dict], group: str, values, cols: list) -> dict[int, dict[str, str]]:
    """``heat_attrs`` per item (by id) for the columns ``cols`` of ``values(item)``, compared among the items with
    the same ``group`` value (one problem, one sequence)."""
    out = {}
    for g in {it[group] for it in items}:
        same = [it for it in items if it[group] == g]
        out.update(zip(map(id, same), heat_attrs([values(it) for it in same], cols)))
    return out


def metrics_table(rows: list[dict], pick: Pick, configs: list[str]) -> str:
    """The numbers of one scenario: per config the solvers, every value coloured against the median of all solvers
    on that problem; the main columns, the others (class ``x``) with "all metrics"."""
    extra = [k for k in TABLE_COLS if k not in KEY_COLS]
    attrs = _heat_by_group([r for r in rows if "summary" in r], "config", _scenario_values, SCENARIO_HEAT)
    many = len(configs) > 1
    head = (("<th class='l'>problem</th>" if many else "") + "<th class='l'>method</th><th class='x'>items</th>"
            + "".join(f"<th{tip(k)}>{esc(META[k][0])}</th>" for k in KEY_COLS)
            + f"<th{tip('engine_ms')}>time</th>"
            + "".join(f"<th class='x'{tip(k)}>{esc(META[k][0])}</th>" for k in extra)
            + f"<th class='x'{tip('wall_ms')}>wall ms (median / p95)</th><th class='x'{tip('peak_mb')}>peak MB</th>"
              "<th class='x' title='Deterministic: identical result in every run'>det.</th>"
              "<th class='x l'>notes</th>")
    o = [f"<div class='scroll'><table class='metrics'><tr>{head}</tr>"]
    ncols = len(KEY_COLS) + 1 + len(extra) + 4
    for r in sorted(rows, key=lambda r: (configs.index(r["config"]) if r["config"] in configs else 0,
                                         pick.rank(r["solver"]))):
        s = r["solver"]
        la = "la" if kind(s) == "label-anything" else ""
        cfg = f"<td class='l'>{esc(r['config'])}</td>" if many else ""
        head = f"{cfg}<td class='l solver'>{esc(name(s))}</td><td class='x'>{r.get('n_items') or ''}</td>"
        if "summary" not in r:
            what = f"n/a: {r['skipped']}" if "skipped" in r else str(r.get("error"))
            o.append(f"<tr class='{'na' if 'skipped' in r else la}'>{head}<td colspan='{ncols}' "
                     f"class='l{' err' if 'error' in r else ''}'>{esc(what)}</td></tr>")
            continue
        sm, rt, v, a = r["summary"], r["runtime"], _scenario_values(r), attrs[id(r)]
        hv = sm.get("hard_violations") or 0

        def td(k: str, text: str, extra_col: bool = False) -> str:
            c = " class='bad'" if k == "hard_violations" and hv and la else a.get(k, "")
            return (_x(c) if extra_col else f"<td{c}>") + text + "</td>"

        det = "–" if len(rt.get("runs", [])) < 2 else ("yes" if r.get("deterministic") else "<b>NO</b>")
        o.append(f"<tr class='{la}'>{head}"
                 + "".join(td(k, fmt(sm.get(k), META[k][1])) for k in KEY_COLS)
                 + td("engine_ms", esc(dur(v["engine_ms"])))
                 + "".join(td(k, fmt(sm.get(k), META[k][1]), True) for k in extra)
                 + td("wall_ms", f"{rt['median']:,.1f} / {rt['p95']:,.1f}", True)
                 + td("peak_mb", fmt(v["peak_mb"], "{:,.0f}"), True)
                 + f"<td class='x'>{det}</td><td class='x l'>{_baseline_note(r)}</td></tr>")
    o.append("</table></div>")
    return "".join(o)


def _x(attrs: str) -> str:
    """A cell of an extra column with the heat attributes ``attrs``: the opening tag."""
    if "class='" in attrs:
        return "<td" + attrs.replace("class='", "class='x ", 1) + ">"
    return f"<td class='x'{attrs}>"


# ---------------------------------------------------------------------------
# temporal stability
# ---------------------------------------------------------------------------
SEQ_HEAT = [(k, f, d, "d" in f) for k, _l, f, d in SEQ_METRICS] + [("frame_ms", "{:,.1f}", -1, True)]


def _frame_ms(s: dict) -> float | None:
    """The median engine runtime of a sequence's frames."""
    rts = sorted(f["runtime_ms"] for f in s.get("frames", []) if isinstance(f.get("runtime_ms"), (int, float)))
    return rts[len(rts) // 2] if rts else None


def sequence_table(report: dict, pick: Pick, only: str | None = None) -> str:
    """The stability measures per sequence and method, each value coloured against the median of all methods on
    that sequence; with ``only``, that sequence's rows."""
    seqs = sorted((s for s in report.get("sequences") or [] if only in (None, s["sequence"])),
                  key=lambda s: (s["sequence"], pick.rank(s["solver"])))
    if not seqs:
        return ""
    attrs = _heat_by_group([s for s in seqs if "metrics" in s], "sequence",
                           lambda s: {**s["metrics"], "frame_ms": _frame_ms(s)}, SEQ_HEAT)
    o = ["<div class='scroll'><table class='metrics'><tr><th class='l'>sequence</th><th class='l'>method</th>"
         f"<th>frames</th><th{tip('displacement_mean_px')}>displacement px (mean / median)</th>"
         f"<th{tip('flip_rate')}>flip rate</th><th{tip('nesting_rate')}>nesting rate</th>"
         f"<th{tip('nesting_fraction_mean')}>nesting fraction</th><th>added</th><th>removed</th>"
         "<th>time (median frame)</th></tr>"]
    for s in seqs:
        opt = s.get("options") or {}
        tp = (f"{opt['iter_lim']} iterations per frame (comparison budget of this sequence); "
              f"lines sampled every {opt['step']:g} px" if "iter_lim" in opt and "step" in opt else "")
        note = f" <span class='em' title='{esc(tp)}'>≈</span>" if tp else ""
        la = "la" if kind(s["solver"]) == "label-anything" else ""
        head = f"<td class='l'>{esc(s['sequence'])}</td><td class='l solver'>{esc(name(s['solver']))}{note}</td>"
        if "skipped" in s:
            o.append(f"<tr class='na'>{head}<td colspan='8' class='l'>n/a: "
                     f"{esc(s['skipped'])}</td></tr>")
            continue
        if "error" in s:
            o.append(f"<tr>{head}<td colspan='8' class='l err'>{esc(s['error'])}</td></tr>")
            continue
        m, a = s["metrics"], attrs[id(s)]
        o.append(f"<tr class='{la}'>{head}<td>{m['frames']}</td>"
                 f"<td{a['displacement_mean_px']}>{fmt(m['displacement_mean_px'], '{:.2f}')} / "
                 f"{fmt(m['displacement_median_px'], '{:.2f}')}</td>"
                 f"<td{a['flip_rate']}>{fmt(m['flip_rate'], '{:.1%}')}</td>"
                 f"<td{a['nesting_rate']}>{fmt(m['nesting_rate'], '{:.1%}')}</td>"
                 f"<td{a['nesting_fraction_mean']}>{fmt(m['nesting_fraction_mean'], '{:.3f}')}</td>"
                 f"<td>{m['added_total']}</td><td>{m['removed_total']}</td>"
                 f"<td{a['frame_ms']}>{esc(dur(_frame_ms(s)))}</td></tr>")
    o.append("</table></div>")
    return "".join(o)


# ---------------------------------------------------------------------------
# technical details
# ---------------------------------------------------------------------------
def _more(id_: str, title: str, status: str, body: str) -> str:
    """A folded block ``bench-<id_>``: its title, a status beside it, the body inside."""
    return (f"<details class='more' id='bench-{esc(id_)}'><summary><b>{esc(title)}</b><span>{status}</span></summary>"
            f"<div class='in'>{body}</div></details>")


def perf_html(perf: dict | None) -> str:
    if not perf or not perf.get("rows"):
        return _more("perf", "Performance targets", "not measured in this run",
                     "<p class='note'>Requires <code>--perf</code>; measured for the solvers rust, wasm and ts "
                     "only.</p>")
    m = perf.get("machine", {})
    threads = perf.get("threads")
    thr = ("one thread (as for the targets)" if threads == 1 else
           "all cores" if threads == 0 else f"{threads} threads" if threads else "the engine's default threads")
    o = [f"<p class='note'>Median of {perf['runs']} runs of the engine-reported time "
         f"(<code>stats.runtime_ms</code>; raster target: <code>stats.phases_ms.prepare</code>), excluding process "
         f"overhead; native engine on {thr}. Machine: {esc(m.get('cpu', '?'))}, "
         f"{esc(m.get('cores', '?'))} cores, {esc(m.get('platform', ''))}. Problems: "
         "<code>python -m bench.perf generate</code> (deterministic).</p>",
         "<div class='scroll'><table><tr><th class='l'>problem</th><th class='l'>implementation</th>"
         "<th class='l'>metric</th><th>median ms</th><th>target ms</th><th>ratio</th><th>runs (ms)</th>"
         "<th class='l'>result</th></tr>"]
    for r in perf["rows"]:
        if "median" in r:
            ratio = r["median"] / r["target"] if r["target"] else None
            vals = ", ".join(f"{v:.1f}" for v in r.get("values", []))
            o.append(f"<tr><td class='l'>{esc(r['problem'])}<br><span class='small note'>{esc(r['title'])}</span></td>"
                     f"<td class='l'>{esc(r['solver'])}</td><td class='l'><code>{esc(r['metric'])}</code></td>"
                     f"<td>{r['median']:.1f}</td><td>{r['target']:g}</td><td>{fmt(ratio, '{:.2f}×')}</td>"
                     f"<td class='small'>{vals}</td>" + _status_cell(r.get("passed"), "met", "missed") + "</tr>")
        else:
            o.append(f"<tr><td class='l'>{esc(r['problem'])}</td><td class='l'>{esc(r['solver'])}</td>"
                     f"<td class='l'><code>{esc(r['metric'])}</code></td><td>–</td><td>{r['target']:g}</td>"
                     f"<td>–</td><td class='l err' colspan='2'>{esc(r.get('error', 'not measured'))}</td></tr>")
    o.append("</table></div>")
    met = sum(1 for r in perf["rows"] if r.get("passed"))
    status = f"{met} of {len(perf['rows'])} met"
    return _more("perf", "Performance targets", status, "".join(o))


def gates_html(gate: dict | None) -> str:
    if not gate:
        return _more("gates", "Release gates", "not evaluated in this run",
                     "<p class='note'>Requires <code>--gate</code>, or <code>python -m bench.gates results.json "
                     "--previous previous/results.json</code>.</p>")
    o = ["<div class='scroll'><table><tr><th class='l'>gate</th><th class='l'>result</th>"
         "<th class='l'>details</th></tr>"]
    for c in gate["checks"]:
        res = "<td class='l warn'>– skipped</td>" if c.get("skipped") else _status_cell(c["passed"])
        det = "<br>".join(esc(d) for d in c.get("details", [])[:40])
        if len(c.get("details", [])) > 40:
            det += f"<br>… {len(c['details']) - 40} more"
        o.append(f"<tr><td class='l'>{esc(c['name'])}</td>{res}<td class='l wrap small'>{det}</td></tr>")
    o.append("</table></div>")
    status = ("<b class='good'>✓ all gates passed</b>" if gate["passed"] else "<b class='bad'>✗ gates failed</b>")
    return _more("gates", "Release gates", status, "".join(o))


def parity_html(par: dict | None) -> str:
    if not par or not par.get("pairs"):
        return _more("parity", "Implementation parity", "requires Rust and TypeScript or WebAssembly in one run",
                     "<p class='note'>Requires the Rust implementation and at least one other (solvers rust and ts "
                     "or wasm) in the same run.</p>")
    o = []
    for pair in par["pairs"]:
        o.append(f"<h3 class='subhead'>{esc(pair['solver'])} − {esc(par['reference'])}</h3><p class='note'>"
                 f"{pair['identical']} of {pair['compared']} problems with identical placements (ids, boxes, "
                 f"leaders). Cells show {esc(pair['solver'])} minus {esc(par['reference'])}; non-zero differences "
                 "are highlighted.</p>")
        keys = [k for k, _l, _f, _d in METRICS if k in pair["max_abs_delta"]]
        o.append("<div class='scroll'><table><tr><th class='l'>problem</th><th>identical</th>"
                 + "".join(f"<th>Δ {esc(META[k][0])}</th>" for k in keys) + "</tr>")
        for row in pair["rows"]:
            cells = []
            for k in keys:
                v = row["deltas"].get(k)
                if k not in row["deltas"]:
                    cells.append("<td>–</td>")
                elif v is None:
                    cells.append("<td class='warn'>differs</td>")
                else:
                    cells.append(f"<td class='warn'>{v:+.4g}</td>" if abs(v) > EPS else "<td>0</td>")
            o.append(f"<tr><td class='l'>{esc(row['scenario'])}/{esc(row['config'])}</td>"
                     f"<td>{'yes' if row['identical'] else '<b>no</b>'}</td>" + "".join(cells) + "</tr>")
        o.append("<tr><th class='l'>max |Δ|</th><th></th>" + "".join(
            f"<th>{pair['max_abs_delta'][k]:.4g}</th>" for k in keys) + "</tr></table></div>")
    status = "; ".join(f"{p['solver']}: {p['identical']} of {p['compared']} identical" for p in par["pairs"])
    return _more("parity", "Implementation parity", esc(status), "".join(o))


def diff_html(diff: dict | None) -> str:
    if not diff:
        return _more("diff", "Changes since the previous release", "no previous results",
                     "<p class='note'>Requires <code>--previous path/to/results.json</code>.</p>")
    pv = diff["previous"]
    o = [f"<p class='note'>Previous run: {esc(pv.get('generated_at'))}; suite {esc(pv.get('suite'))}; methods "
         f"{esc(', '.join(pv.get('solvers') or []))}. Threshold: {diff['threshold']:.0%} relative change (any change "
         f"from 0 counts). <span class='bad'>{diff['regressions']} regressions</span>, <span class='good'>"
         f"{diff['improvements']} improvements</span>. Runtimes are excluded (covered by the performance "
         "targets).</p>"]
    rows = sorted(diff["rows"], key=lambda r: ({"regression": 0, "improvement": 1}.get(r["status"], 2), r["solver"],
                                              r["scenario"], r["config"], r["metric"]))
    if rows:
        o.append("<div class='scroll'><table><tr><th class='l'>method</th><th class='l'>problem</th>"
                 "<th class='l'>metric</th><th>previous</th><th>current</th><th>change</th><th class='l'>status</th>"
                 "</tr>")
        for r in rows:
            label, f, _d = META[r["metric"]]
            rel = "new ≠ 0" if r["relative"] is None else f"{r['relative']:+.1%}".replace("+", "")
            status = {"regression": "<td class='l bad'>▲ regression</td>",
                      "improvement": "<td class='l good'>▼ improvement</td>"}.get(r["status"],
                                                                                 "<td class='l'>changed</td>")
            o.append(f"<tr><td class='l'>{esc(r['solver'])}</td><td class='l'>{esc(r['scenario'])}/"
                     f"{esc(r['config'])}</td><td class='l'>{esc(label)}</td><td>{fmt(r['old'], f)}</td>"
                     f"<td>{fmt(r['new'], f)}</td><td>{r['delta']:+.4g} ({rel})</td>{status}</tr>")
        o.append("</table></div>")
    else:
        o.append("<p>No metric changed.</p>")
    if diff.get("missing"):
        o.append("<p class='note small'>Previous run only: " + esc(", ".join(diff["missing"][:50])) + "</p>")
    status = (f"<span class='bad'>{diff['regressions']} regressions</span>, <span class='good'>"
              f"{diff['improvements']} improvements</span>")
    return _more("diff", "Changes since the previous release", status, "".join(o))


BASELINE_METHODS = {
    "naive": "Every label at the top right of its shape; no collision handling (bench/solvers/naive.py).",
    "greedy": "Items in priority order; each label at the first free one of 8 adjacent positions "
              "(bench/solvers/greedy.py).",
    "textalloc": "textalloc.allocate in matplotlib display space: anchors in priority order; marks and points as "
                 "x_scatter/y_scatter with sizes; polylines and outlines as x_lines/y_lines; connector lines on; "
                 "draw_all=False.",
    "adjusttext": "adjust_text with every label starting at its anchor; mark and obstacle boxes as objects; lines as "
                  "sampled points; arrows on; fixed iteration budget; never omits labels.",
    "vega-label": "Vega label transform, headless: base mark = the labeled marks; avoidMarks = obstacle layers "
                  "(raster masks as pixel-run paths); anchors in the problem's position order; sort = priority; no "
                  "leaders.",
    "ggrepel": "geom_text_repel on a png(type='cairo') device of canvas size at 288 dpi; positions read from the "
               "text grobs after grid.force(); obstacles as points with empty labels; default max.overlaps.",
    "d3fc": "d3fc-label-layout layoutRemoveOverlaps(layoutGreedy()) in Node: labels in priority order, enlarged by "
            "mark radius plus offset; 8 positions at the anchor; bounds = label area; avoids labels only (no "
            "obstacles); no leaders.",
    "echarts": "ECharts scatter series rendered server-side; every label at one position at the offset; "
               "labelLayout.hideOverlap (larger symbols first, then priority order); avoids labels only; no leaders.",
    "qgis": "QGIS 3.34 labeling engine (PAL) through PyQGIS, headless: a point layer labeled in the cartographic mode "
            "(problem's position order, engine version 2, data-defined priority by rank, per-label distance); "
            "obstacle points, lines and polygons as blocking layers of factor 2; label area = map extent; no "
            "leaders.",
    "maplibre": "MapLibre GL JS symbol layer in headless Chromium: label boxes as inline images, "
                "text-variable-anchor-offset in the problem's position order, symbol-sort-key = priority; marks, "
                "obstacle circles, sampled lines and the outside of the label area as blocking icons; no leaders.",
}


def baselines_html(report: dict) -> str:
    present = [s for s in report["solvers"] if s in BASELINE_METHODS]
    if not present:
        return ""
    o = ["<p class='cap'>Each of the other methods receives the problem's label boxes (measured per spec §5, padding "
         "included), canvas pixel coordinates and the items in priority order (as input order; vega-label: "
         "<code>sort</code>). All results are scored by the same evaluator and drawn by the same renderer. "
         "Parameters and emulations: <code>bench/baselines/README.md</code>.</p><div class='scroll'><table><tr>"
         "<th class='l'>method</th><th class='l'>version</th><th class='l'>configuration</th></tr>"]
    vers = report.get("baseline_versions", {})
    for s in present:
        o.append(f"<tr><td class='l'>{esc(s)}</td><td class='l small'>{esc(vers.get(s, ''))}</td>"
                 f"<td class='l wrap'>{esc(BASELINE_METHODS[s])}</td></tr>")
    o.append("</table></div>")
    skipped = report.get("skipped_solvers") or {}
    if skipped:
        o.append("<p class='note'>Not run (toolchain missing): " + "; ".join(
            f"<b>{esc(k)}</b>: {esc(v)}" for k, v in skipped.items()) + "</p>")
    return _more("baselines", "Configuration of the other methods", f"{count(len(present), 'method')}", "".join(o))


# ---------------------------------------------------------------------------
# questions, per-problem tables, findings
# ---------------------------------------------------------------------------
MEASURES = {  # the per-problem tables: key, label, format, direction (+1: higher is better), log scale
    "usable_rate": ("Usable labels", "{:.1%}", +1, False),
    "hard_violations": ("Hard violations", "{:d}", -1, True),
    "placed_rate": ("Placed labels", "{:.1%}", +1, False),
    "clarity_unclear_rate": ("Unclear labels", "{:.1%}", -1, False),
    "points_covered_rate": ("Points covered", "{:.1%}", -1, False),
    "labels_close_rate": ("Labels too close", "{:.1%}", -1, False),
    "priority_inversions": ("Inversions", "{:d}", -1, True),
    "ndcg_at_k": ("NDCG@k", "{:.3f}", +1, False),
    "time_ms": ("Runtime", "{:,.1f}", -1, True),
}
FINDINGS = ("usable_rate", "hard_violations", "clarity_unclear_rate", "points_covered_rate", "labels_close_rate",
            "priority_inversions", "time_ms")


def _pct(v: float | None) -> str:
    return "–" if v is None else f"{v:.1%}"


def _between(r: tuple | None, f) -> str:
    """A range of values as ``f`` formats them, "12.2%–46.3%", or one value."""
    if not r:
        return "–"
    a, b = f(r[0]), f(r[1])
    return a if a == b else f"{a}–{b}"


def _any(n: int) -> str:
    """"any of the 11 problems"; "the one problem"."""
    return "the one problem" if n == 1 else f"any of the {n} problems"


def _on(w: int, n: int, what: str, negated: str) -> str:
    """The clause ``what`` (such as "it was the fastest method") for ``w`` of ``n`` problems; ``negated`` for none."""
    if w == 0:
        return f"{negated} on {_any(n)}"
    return f"{what} on " + ("the one problem" if n == 1 else f"all {n} problems" if w == n else f"{w} of {n} problems")


def per_problem(report: dict) -> dict[tuple[str, str], dict[str, dict]]:
    """Every result of the run by problem and solver: {(scenario, config): {solver: result}}."""
    by: dict[tuple[str, str], dict[str, dict]] = {}
    for r in report["results"]:
        by.setdefault((r["scenario"], r["config"]), {})[r["solver"]] = r
    return by


def chapters(report: dict) -> list[tuple[str, str, str, str, list[str]]]:
    """The data types of the run's problems: (id, title, subtitle, lede, the run's scenarios); the scenarios that no
    data type names under "Other problems"."""
    present = {r["scenario"] for r in report["results"]}
    known = {sc for *_x, scs in CHAPTERS for sc in scs}
    out = [(cid, title, sub, lede, [sc for sc in scs if sc in present]) for cid, title, sub, lede, scs in CHAPTERS]
    out.append(("more", "Other problems", "", "", sorted(sc for sc in present if sc not in known)))
    return [c for c in out if c[4]]


def scenario_title(report: dict, sc: str) -> str:
    return next((p["title"] for p in report.get("problems", []) if p.get("scenario") == sc and p.get("title")), sc)


def problems_of(report: dict) -> list[tuple[str, str, str, str, dict]]:
    """Every problem of the run in the order of the report: (data type, scenario, config, scenario title, the
    problem's entry in ``report["problems"]``)."""
    entries = {(p["scenario"], p["config"]): p for p in report.get("problems", [])}
    order = list(entries)
    out = []
    for _cid, chapter, _sub, _lede, scs in chapters(report):
        for sc in scs:
            cfgs = sorted({r["config"] for r in report["results"] if r["scenario"] == sc},
                          key=lambda c, sc=sc: (order.index((sc, c)) if (sc, c) in entries else len(order), c))
            out += [(chapter, sc, cfg, scenario_title(report, sc), entries.get((sc, cfg), {})) for cfg in cfgs]
    return out


def _value(r: dict, key: str) -> float | None:
    """A result's value of ``key``; ``time_ms`` is the runtime the solver reports."""
    return engine_ms(r) if key == "time_ms" else (r.get("summary") or {}).get(key)


def _best(values: dict[str, float], f: str, d: int, log: bool) -> set[str]:
    """The solvers whose value the tables mark as the best: the best of ``values`` (direction ``d``, compared as the
    format ``f`` shows them) when it is better than the median of all of them."""
    solvers = list(values)
    marks, _mid = heat([values[s] for s in solvers], f, d, log)
    return {s for s, m in zip(solvers, marks) if m and m[1]}


def matrix(report: dict, pick: Pick, keys: list[str], tid: str, titles: dict | None = None) -> str:
    """Per measure of ``keys`` a table with a row per problem, grouped by data type, and a column per method; every
    value is coloured against the median of all methods on that problem, and the last row counts the problems on
    which a method has the best value. Several measures are tabs. A problem is named as its card in the gallery
    (``titles``, else by its scenario) and links to it."""
    probs, by, cols = problems_of(report), per_problem(report), pick.order
    panes, tabs = [], []
    for k, key in enumerate(keys):
        label, f, d, lg = MEASURES[key]
        head = "<tr><th class='l'>problem</th>" + "".join(
            f"<th{' class=la' if implementation(s) else ''} title='{esc(about(s))}'>{esc(name(s))}</th>"
            for s in cols) + "</tr>"
        best, rows, group = dict.fromkeys(cols, 0), [], None
        for chapter, sc, cfg, title, _p in probs:
            title = (titles or {}).get((sc, cfg), title)
            if chapter != group:
                group = chapter
                rows.append(f"<tr class='grp'><th class='l'>{esc(chapter)}</th>"
                            + "".join("<td></td>" for s in cols) + "</tr>")
            rs = by.get((sc, cfg), {})
            vals = [_value(rs[s], key) if s in rs and "summary" in rs[s] else None for s in cols]
            attrs = heat_attrs([{key: v} for v in vals], [(key, f, d, lg)])
            cells = []
            for s, v, a in zip(cols, vals, attrs):
                r, at = rs.get(s), a.get(key, "")
                best[s] += " best" in at
                if r is None:
                    cells.append("<td></td>")
                elif "summary" not in r:
                    why = r.get("skipped") or r.get("error") or ""
                    cells.append(f"<td class='na' title='{esc(why)}'>"
                                 f"{'n/a' if 'skipped' in r else 'error'}</td>")
                else:
                    cells.append(f"<td{at}>{esc(dur(v) if key == 'time_ms' else fmt(v, f))}</td>")
            rows.append(f"<tr><td class='l'><a href='#{esc(case_id(sc, cfg))}'>{esc(title)}</a> <span class='src'>"
                        f"{esc(cfg)}</span></td>" + "".join(cells) + "</tr>")
        foot = ("<tr class='sum'><th class='l'>best value (problems)</th>"
                + "".join(f"<td>{best[s]}</td>" for s in cols) + "</tr>")
        pid = f"{tid}-{key}"
        panes.append(f"<div class='cfg' id='{esc(pid)}' role='tabpanel'><div class='scroll'><table class='matrix'>"
                     f"{head}{''.join(rows)}{foot}</table></div></div>")
        tabs.append(f"<button type='button' class='tab' role='tab' aria-controls='{esc(pid)}' "
                    f"aria-selected='{'true' if k == 0 else 'false'}'>{esc(label)}</button>")
    bar = f"<div class='tabs' role='tablist' aria-label='Measures'>{''.join(tabs)}</div>" if len(keys) > 1 else ""
    return bar + "".join(panes)


def sequence_means(report: dict, ref: str, base: list[str]) -> dict | None:
    """Mean displacement and flip rate over the stability sequences: Label Anything's (``me``), the range of the
    baselines' means and the number of sequences; None without a sequence of Label Anything."""
    per: dict[str, dict[str, list[float]]] = {}
    for s in report.get("sequences") or []:
        m = s.get("metrics") or {}
        for k in ("displacement_mean_px", "flip_rate"):
            if isinstance(m.get(k), (int, float)):
                per.setdefault(s["solver"], {}).setdefault(k, []).append(m[k])
    if ref not in per:
        return None
    mean = {s: {k: sum(v) / len(v) for k, v in d.items()} for s, d in per.items()}
    out = {"me": mean[ref], "n": len({s["sequence"] for s in report["sequences"]
                                     if s.get("solver") == ref and s.get("metrics")})}
    for k in ("displacement_mean_px", "flip_rate"):
        v = [mean[s][k] for s in base if k in mean.get(s, {})]
        out[k] = (min(v), max(v)) if v else None
    return out


def findings(report: dict, stats: dict[str, dict], pick: Pick) -> dict | None:
    """The numbers that answer the questions: Label Anything's aggregates (``me``), the range of the baselines'
    aggregates (``range``), on how many problems Label Anything has the best value among itself and the baselines
    (``wins``: (wins, problems), ties included), how many baselines produced hard violations, and the stability
    sequences (``seq``). None without results of Label Anything."""
    ref = pick.ref
    if ref is None or not stats[ref]["problems"]:
        return None
    base = [s for s in report["solvers"] if not implementation(s) and stats[s]["problems"]]
    by = per_problem(report)
    wins, ranges = {}, {}
    for key in FINDINGS:  # the best value as the per-problem tables mark it: among all methods, above the median
        _label, f, d, lg = MEASURES[key]
        w = n = 0
        for rs in by.values():
            vals = {s: _value(r, key) for s, r in rs.items() if "summary" in r}
            vals = {s: v for s, v in vals.items() if isinstance(v, (int, float))}
            if ref in vals and len(vals) > 1:
                n += 1
                w += ref in _best(vals, f, d, lg)
        wins[key] = (w, n)
        v = [stats[s][key] for s in base if stats[s].get(key) is not None]
        ranges[key] = (min(v), max(v)) if v else None
    return {"me": stats[ref], "base": base, "wins": wins, "range": ranges,
            "violating": sum(1 for s in base if stats[s]["violating"]), "seq": sequence_means(report, ref, base)}


def answer(fd: dict | None, q: str) -> str:
    """The finding on question ``q`` (Q1–Q5; QP: priority) as HTML sentences; "" without the numbers."""
    if not fd:
        return ""
    me, rg, wins, nb = fd["me"], fd["range"], fd["wins"], len(fd["base"])
    if q == "Q1":
        hv, n = me["hard_violations"] or 0, me["problems"]
        s = (f"Label Anything produced no hard violations on {_any(n)}." if hv == 0 else
             f"Label Anything produced {hv:,} hard violations on {me['violating']} of {count(n, 'problem')}.")
        if nb:
            s += (f" {fd['violating']} of the {count(nb, 'other method')} produced hard violations on at least one "
                  "problem." if fd["violating"] else f" None of the {count(nb, 'other method')} produced hard "
                                                     "violations.")
        return s
    if q == "Q2":
        w, n = wins["usable_rate"]
        s = (f"On average, {_pct(me['usable_rate'])} of the items received a usable label from Label Anything "
             f"(other methods: {_between(rg['usable_rate'], _pct)}, each over the problems it ran).")
        best = _on(w, n, "It had the highest share of usable labels",
                   "It did not have the highest share of usable labels")
        return s + (f" {best}." if n else "")
    if q == "QP":
        inv = me.get("priority_inversions")
        if inv is None:
            return ""
        what = "no priority inversions" if inv == 0 else f"{inv:,} priority inversions"
        return (f"It produced {what} (other methods: "
                f"{_between(rg['priority_inversions'], lambda v: f'{v:,}')} in total).")
    if q == "Q3":
        w, n = wins["clarity_unclear_rate"]
        s = (f"On average, {_pct(me['clarity_unclear_rate'])} of the labels placed by Label Anything were unclear "
             f"(other methods: {_between(rg['clarity_unclear_rate'], _pct)})")
        best = _on(w, n, "its share of unclear labels was the lowest", "its share of unclear labels was not the lowest")
        s += f"; {best}." if n else "."
        if me.get("points_covered_rate") is not None and me.get("labels_close_rate") is not None:
            s += (f" Its labels covered {_pct(me['points_covered_rate'])} of the data points (other methods: "
                  f"{_between(rg['points_covered_rate'], _pct)}), and {_pct(me['labels_close_rate'])} of them were "
                  f"too close to another label (other methods: {_between(rg['labels_close_rate'], _pct)}).")
        return s
    if q == "Q4":
        if me.get("time_ms") is None:
            return ""
        w, n = wins["time_ms"]
        s = (f"The median runtime of Label Anything per problem was {dur(me['time_ms'])} (other methods: "
             f"{_between(rg['time_ms'], dur)})")
        best = _on(w, n, "it was the fastest method", "it was not the fastest method")
        s += f"; {best}." if n else "."
        if me.get("scaling") is not None:
            s += (" On the problems of the stress scenario, its runtime grew approximately as "
                  f"n<sup>{me['scaling']:.2f}</sup> with the number of items n.")
        return s
    if q == "Q5":
        sq = fd.get("seq")
        if not sq:
            return ""
        d, fl = sq["me"].get("displacement_mean_px"), sq["me"].get("flip_rate")
        parts = []
        if d is not None:
            parts.append(f"labels placed by Label Anything moved {d:.1f} px per frame on average (other methods: "
                         f"{_between(sq['displacement_mean_px'], lambda v: f'{v:.1f} px')})")
        if fl is not None:
            parts.append(f"{_pct(fl)} of them changed sides between consecutive frames (other methods: "
                         f"{_between(sq['flip_rate'], _pct)})")
        return (f"Across {count(sq['n'], 'sequence')}, " + ", and ".join(parts) + ".") if parts else ""
    return ""


# ---------------------------------------------------------------------------
# methods, measures and what limits the comparison
# ---------------------------------------------------------------------------
def methods_table(report: dict, gallery: dict | None, pick: Pick) -> str:
    vers = report.get("baseline_versions") or {}
    commit = (gallery or {}).get("meta", {}).get("commit")
    rows = []
    for s in pick.order:
        impl = implementation(s)
        if impl:
            plat = {"rust": "Rust", "ts": "TypeScript", "wasm": "WebAssembly (from Rust)"}.get(impl, impl)
            appr = LA_APPROACH if s == pick.ref else "the same algorithm in another implementation"
            ver = f"commit {commit}" if commit else ""
        else:
            plat, appr = APPROACH.get(s, ("", ""))
            ver = vers.get(s, "")
        rows.append(f"<tr{' class=la' if impl else ''}><td class='l solver'>{esc(name(s))}</td>"
                    f"<td class='l'>{esc(plat)}</td><td class='l wrap'>{esc(appr)}</td>"
                    f"<td class='l'>{esc(ver) or '–'}</td></tr>")
    return ("<div class='scroll'><table><tr><th class='l'>method</th><th class='l'>platform</th>"
            "<th class='l'>approach</th><th class='l'>version</th></tr>" + "".join(rows) + "</table></div>")


def measures_table(keys) -> str:
    def better(k: str) -> str:
        d = META[k][2] if k in META else -1
        return "higher" if d > 0 else "lower" if d < 0 else "–"
    rows = "".join(f"<tr><td class='l'>{esc(GLOSSARY[k][0])}</td><td class='l wrap'>{esc(GLOSSARY[k][1])}</td>"
                   f"<td class='l'>{better(k)}</td></tr>" for k in keys if k in GLOSSARY)
    return ("<div class='scroll'><table><tr><th class='l'>measure</th><th class='l'>definition</th>"
            "<th class='l'>better</th></tr>" + rows + "</table></div>")


FEATURES = (  # the last part of an unsupported feature's key (bench/baselines) and the feature
    ("obstacles", "avoiding marks and obstacles"),
    ("leaders", "leader lines"),
    ("style", "leader styles other than straight lines"),
    ("boundary", "labels in the margin"),
    ("internal", "labels inside their marks"),
    ("positions", "alternative positions per label"),
    ("variants", "text variants (wrapped or shortened)"),
    ("priority", "the priority order"),
    ("omission", "omitting labels"),
)


def runtime_panels_html(report: dict, pick: Pick) -> str:
    """The runtime panels on shared axes: Label Anything's and one per other method."""
    panels = sorted(runtime_panels(report, "engine", name), key=lambda p: -1 if p[0] is None else pick.rank(p[0]))
    if not panels:
        return ""
    return ("<div class='panels'>" + "".join(f"<div class='chart'>{svg}</div>"
                                             for s, svg in panels) + "</div>")


# ---------------------------------------------------------------------------
# the page
# ---------------------------------------------------------------------------
def viewer_html(extra: str = "") -> str:
    """The image viewer of a page; ``extra``: controls under its caption (the comparison's switches of the marks
    of issues)."""
    return f"""<dialog class="viewer" id="viewer" aria-label="Image viewer">
  <div class="stage" id="v-stage"><img id="v-img" alt="" draggable="false"></div>
  <div class="vbar top">
    <div class="vtitle"><p class="vcap" id="v-cap"></p>
      <p class="vhint"><span class="touch">Pinch or double-tap to zoom; swipe to switch images</span><span
        class="fine">Scroll or double-click to zoom; drag to pan; arrow keys switch images and keep the
        view</span></p>{extra}</div>
    <button type="button" class="vbtn" id="v-close" aria-label="Close"
      autofocus>{_icon("M5 5L15 15M15 5L5 15")}</button>
  </div>
  <div class="vbar bottom">
    <button type="button" class="vbtn" id="v-prev" aria-label="Previous image">{_icon("M12 4L6 10L12 16")}</button>
    <button type="button" class="vbtn" id="v-out" aria-label="Zoom out">{_icon("M4 10H16")}</button>
    <span class="vpct" id="v-pct">100 %</span>
    <button type="button" class="vbtn" id="v-in" aria-label="Zoom in">{_icon("M4 10H16M10 4V16")}</button>
    <button type="button" class="vbtn" id="v-fit">Fit</button>
    <button type="button" class="vbtn" id="v-next" aria-label="Next image">{_icon("M8 4L14 10L8 16")}</button>
  </div>
</dialog>"""


VIEWER_HTML = viewer_html()


def load_gallery(out: Path) -> dict | None:
    """The gallery of this run directory (``gallery/gallery.json``), if ``python -m bench.gallery`` wrote one."""
    p = out / "gallery" / "gallery.json"
    if not p.exists():
        return None
    g = read_json(p)
    return g if "sections" in g else None  # a gallery of an earlier version, with its own page


# ---------------------------------------------------------------------------
# the cards of the gallery
# ---------------------------------------------------------------------------
def cases(report: dict, gallery: dict | None) -> list[dict]:
    """The problems the gallery shows, by kind of data (``CHAPTERS``; the rest under "more"): the gallery's figures
    in its order, each in the chapter of its section, with their captions, then the run's other problems with the
    descriptions of their scenarios. A case: ``id``, ``scenario``, ``config``, ``group``, ``title``, ``text`` (HTML),
    ``wide``, ``limit`` (it shows a shortcoming), ``fig`` (the gallery's drawing and numbers of Label Anything's
    result, if any), ``rows`` (the run's result per solver, none for a figure the run did not solve) and ``cmp``
    (the gallery's drawings of them)."""
    figs = (gallery or {}).get("figures", {})
    by = per_problem(report)
    entries = {(p["scenario"], p["config"]): p for p in report.get("problems", [])}
    cmps = {(c["scenario"], c["config"]): c for c in (gallery or {}).get("comparisons", [])}
    group = {sc: cid for cid, _t, _s, _l, scs in CHAPTERS for sc in scs}
    order = [cid for cid, *_x in CHAPTERS] + ["more"]
    out: dict[tuple[str, str], dict] = {}

    def add(key: tuple[str, str], f: dict | None = None, sec: str = "") -> None:
        if key in out:
            return
        sc, cfg = key
        e = entries.get(key, {})
        cmp = cmps.get(key)
        text = f["text"] if f else esc(e.get("description") or "")
        if cmp and cmp.get("text"):
            text += (" " if text else "") + cmp["text"]
        out[key] = {"id": case_id(sc, cfg), "scenario": sc, "config": cfg,
                    "group": sec if sec in order else group.get(sc, "more"),
                    "title": f["title"] if f else scenario_title(report, sc), "text": text,
                    "wide": bool(f and f.get("wide")), "limit": bool(f and f.get("limit")),
                    "fig": figs.get(f["key"]) if f else None, "rows": by.get(key, {}), "cmp": cmp, "entry": e}

    for sec in (gallery or {}).get("sections", []):
        for f in sec.get("figures", []):
            if f["key"] in figs:
                add(tuple(f["key"].split("/", 1)), f, sec.get("id", ""))
    for key in list(entries) + sorted(k for k in by if k not in entries):
        if key in by:
            add(key)
    return sorted(out.values(), key=lambda c: order.index(c["group"]))


def titles_of(report: dict, gallery: dict | None) -> dict[tuple[str, str], str]:
    """The title of every problem's card: how the tables name the problem."""
    return {(c["scenario"], c["config"]): c["title"] for c in cases(report, gallery)}


def _lead(rows: list[dict], pick: Pick) -> dict | None:
    """The result a card shows first: Label Anything's, else the first method's that has one."""
    ok = [r for r in rows if "summary" in r or "metrics" in r]
    return next((r for r in ok if r["solver"] == pick.ref), ok[0] if ok else None)


def _spread(lead: dict | None, rows: list[dict], value, show) -> str:
    """"Label Anything 27 · other methods 12–24": the lead's value of ``value(row)`` as ``show`` formats it, next to
    the range of the other methods' (Label Anything's other implementations aside)."""
    mine = value(lead) if lead else None
    rest = [v for v in (value(r) for r in rows if r is not lead and not implementation(r["solver"]))
            if isinstance(v, (int, float))]
    parts = []
    if isinstance(mine, (int, float)):
        parts.append(f"{name(lead['solver'])} {show(mine)}")
    if rest:
        parts.append(("other methods " if parts else "") + _between((min(rest), max(rest)), show))
    return " · ".join(parts)


def _vs(n_others: int, teaser: str, body: str) -> str:
    """The comparison a card unfolds into: every method side by side and their numbers."""
    what = "the other method" if n_others == 1 else f"the {n_others} other methods"
    return (f"<details class='vs'><summary><b>Compare with {what}</b><span>{esc(teaser)}</span></summary>"
            f"<div class='in'>{body}</div></details>")


TABLE = "<table class='plain'>"
TOOLS = ("<label class='allm'><input type='checkbox' class='allm-toggle'> all metrics</label>")


def case_html(c: dict, out: Path, pick: Pick, public: bool = False) -> str:
    """A problem's card: Label Anything's result with its caption and numbers; unfolded, every method's result side
    by side (large canvases by their densest part) and the table of their measures. ``public``: the picture and its
    title only."""
    sc, cfg, fig = c["scenario"], c["config"], c["fig"]
    rows = sorted(c["rows"].values(), key=lambda r: pick.rank(r["solver"]))
    lead = _lead(rows, pick)
    cells = {x["solver"]: x for x in (c["cmp"] or {}).get("cells", [])}
    caption = c["title"] if public else f"{c['title']} · {sc} · {cfg}"
    numbers, who = [], ""
    if fig:
        hero = shot(fig, c["title"], caption, "gallery/", cls="shot hero")
        numbers = fig.get("chips") or []
    elif lead is not None:
        cell = cells.get(lead["solver"]) or {}
        if cell.get("img"):
            hero = shot(cell, c["title"], caption, "gallery/", cls="shot hero")
        elif lead.get("image"):
            size = _image_size(out / lead["image"])
            hero = shot({"img": lead["image"], "size": size, "full": lead["image"], "full_size": size}, c["title"],
                        caption, cls="shot hero")
        else:
            hero = "<p class='naw'>No image in this run.</p>"
        numbers = _card_chips(lead)
        who = "" if lead["solver"] == pick.ref else f"<span class='flag'>{esc(name(lead['solver']))}</span>"
    else:
        hero = "<p class='naw'>No result in this run.</p>"
    limit = "<span class='flag bad'>limitation</span>" if c["limit"] else ""
    st = (f"<details class='set'><summary>Problem settings</summary><pre>{esc(fig['settings_json'])}</pre>"
          "</details>") if fig and fig.get("settings_json") else ""
    vs = ""
    if len(rows) > 1:
        crop, canvas = problem_crop(next((r["problem"] for r in rows if r.get("problem")), ""))
        cards = "".join(card_html(r, cells.get(r["solver"]), out, pick, caption, crop, canvas) for r in rows)
        whole = ("<button type='button' class='lnk whole' aria-pressed='false'>show full images</button>"
                 if crop else "")
        teaser = _spread(lead, rows, lambda r: (r.get("summary") or {}).get("usable"), lambda v: f"{int(v):,}")
        vs = _vs(len(rows) - 1, f"usable labels: {teaser}" if teaser else "",
                 f"<div class='tools'>{whole}{TOOLS}</div><div class='cards' data-group='cmp-{esc(c['id'])}'>{cards}"
                 f"</div>{metrics_table(rows, pick, [cfg])}")
    if public:
        return (f"<article class='case{' wide' if c['wide'] else ''}' id='{esc(c['id'])}'>{hero}<div class='about'>"
                f"<h4>{esc(c['title'])}</h4></div></article>")
    cls = "case" + (" wide" if c["wide"] else "") + (" limit" if c["limit"] else "")
    return (f"<article class='{cls}' id='{esc(c['id'])}'>{hero}<div class='about'><div class='srcrow'>"
            f"<span class='src'>{esc(sc)} · {esc(cfg)}</span>{who}{limit}</div><h4>{esc(c['title'])}</h4>"
            f"<p>{c['text']}</p>{chips(numbers)}{st}</div>{vs}</article>")


def _run_frames(s: dict, out: Path, seq: str) -> str:
    """The frames the run drew of one method's sequence, in a row."""
    ims = []
    for im in s.get("images") or []:
        size = _image_size(out / im)
        k = Path(im).stem.removeprefix("frame")
        cap = f"{name(s['solver'])} · {seq} · frame {int(k) + 1 if k.isdigit() else k}"
        ims.append(shot({"img": im, "size": size, "full": im, "full_size": size}, cap, cap))
    return f"<div class='frames'>{''.join(ims)}</div>" if ims else "<p class='naw'>No image in this run.</p>"


def sequence_case_html(report: dict, seq: str, st: dict | None, out: Path, pick: Pick, public: bool = False) -> str:
    """A stability sequence's card: three frames of Label Anything (the gallery's vector drawings ``st``, else the
    run's), unfolding into the frames of every method and the stability measures. ``public``: the frames and the
    title only."""
    rows = sorted((s for s in report.get("sequences") or [] if s["sequence"] == seq),
                  key=lambda s: pick.rank(s["solver"]))
    lead = _lead(rows, pick)
    scenario = rows[0]["scenario"] if rows else (st or {}).get("scenario", "")
    title = (st or {}).get("title") or f"{scenario_title(report, scenario)}: {seq}"
    numbers = (st or {}).get("chips") or []
    if st:
        n = st.get("n_frames") or len(st["frames"])
        hero = "".join(shot(f, f"{st.get('kind', 'Sequence')}, frame {f['frame']} of {n}",
                            f"{title} · frame {f['frame']} of {n}", "gallery/") for f in st["frames"])
        hero = f"<div class='frames hero' data-group='seq-{esc(seq)}'>{hero}</div>"
    elif lead is not None:
        hero = _run_frames(lead, out, seq).replace("class='frames'", f"class='frames hero' data-group='seq-{esc(seq)}'")
        m = lead["metrics"]
        numbers = [(f"mean displacement {fmt(m.get('displacement_mean_px'), '{:.1f}')} px per frame", "")]
    else:
        hero = "<p class='naw'>No result in this run.</p>"
    if public:
        return (f"<article class='case wide' id='seq-{esc(seq)}'>{hero}<div class='about'><h4>{esc(title)}</h4>"
                "</div></article>")
    vs = ""
    if len(rows) > 1:
        cards = []
        for s in rows:
            la = " la" if s["solver"] == pick.ref or implementation(s["solver"]) else ""
            body = (_run_frames(s, out, seq) if "metrics" in s else
                    f"<p class='naw'>{'Not applicable' if 'skipped' in s else 'Failed'}: "
                    f"{esc(s.get('skipped') or s.get('error') or 'no result')}</p>")
            cards.append(f"<figure class='card{la}'><figcaption class='ch'><span title='{esc(about(s['solver']))}'>"
                         f"{esc(name(s['solver']))}</span></figcaption>{body}</figure>")
        teaser = _spread(lead, rows, lambda s: (s.get("metrics") or {}).get("displacement_mean_px"),
                         lambda v: f"{v:.1f} px")
        vs = _vs(len(rows) - 1, f"displacement per frame: {teaser}" if teaser else "",
                 f"<div class='cards' data-group='cmp-seq-{esc(seq)}'>{''.join(cards)}</div>"
                 + sequence_table(report, pick, seq))
    return (f"<article class='case wide' id='seq-{esc(seq)}'>{hero}<div class='about'><div class='srcrow'>"
            f"<span class='src'>{esc(scenario)} · {esc(seq)}</span></div><h4>{esc(title)}</h4>"
            f"<p>{(st or {}).get('text', '')}</p>{chips(numbers)}</div>{vs}</article>")


def gallery_html(report: dict, gallery: dict | None, out: Path, pick: Pick) -> str:
    """The gallery: the groups with their cards, a line of links to them, how to read the images, the viewer."""
    cs = cases(report, gallery)
    ledes = {s["id"]: s.get("lede") for s in (gallery or {}).get("sections", [])}
    groups = [(cid, title, sub, ledes.get(cid) or esc(lede),
               [case_html(c, out, pick) for c in cs if c["group"] == cid])
              for cid, title, sub, lede, _scs in CHAPTERS + (("more", "Other problems", "", "", ()),)]
    stab = {x["sequence"]: x for x in (gallery or {}).get("stability", [])}
    seqs = list(dict.fromkeys(s["sequence"] for s in report.get("sequences") or []))
    seqs.sort(key=lambda q: (q not in stab, list(stab).index(q) if q in stab else 0))
    groups.append((*MOTION[:3], esc(MOTION[3]), [sequence_case_html(report, q, stab.get(q), out, pick) for q in seqs]))
    groups = [g for g in groups if g[4]]
    if not groups:
        return ""
    nav = "".join(f"<a href='#bench-{esc(cid)}'>{esc(title)}<span>{len(cards)}</span></a>"
                  for cid, title, _s, _l, cards in groups)
    n = sum(len(g[4]) for g in groups)
    others = len([s for s in pick.order if s != pick.ref])
    who = name(pick.ref) if pick.ref else "the first method"
    lede = (f"{count(n, 'case')} of the run, by kind of data. Each card shows the result of {esc(who)}"
            + (f"; <b>Compare</b> unfolds the same problem as drawn by the {count(others, 'other method')}, with the "
               "measures of all of them. " if others else ". ")
            + "Select an image to enlarge it: it is a vector drawing that stays sharp, and the arrow keys switch "
              "between the methods at the same view.")
    o = [f"<p class='lede'>{lede}</p>", f"<nav class='groups' aria-label='Kinds of data'>{nav}</nav>",
         "<details class='more legend'><summary><b>Reading the images</b><span>labels, marks, leaders, omitted "
         "items, and the violations the measures count</span></summary><div class='in'>" + marks_key()
         + heat_key("all methods on the same problem") + "</div></details>"]
    for cid, title, sub, lede, cards in groups:
        small = f" <small>{esc(sub)}</small>" if sub else ""
        o.append(f"<h3 class='grp' id='bench-{esc(cid)}'>{esc(title)}{small}</h3>"
                 + (f"<p class='lede'>{lede}</p>" if lede else "")
                 + f"<div class='cases'>{''.join(cards)}</div>")
    o.append(VIEWER_HTML)
    return "".join(o)


def showcase_html(report: dict, gallery: dict | None, out: Path, pick: Pick) -> str:
    """The gallery for users: the gallery's pictures of Label Anything's results, each with its title, under the
    kinds of data; no numbers, comparisons, legend or notes on the run, and not the stress test. The cards are
    large, two in a row, so that the labels are readable on the page."""
    cs = cases(report, gallery)
    groups = [(title, [case_html(c, out, pick, public=True) for c in cs if c["group"] == cid and c["fig"]])
              for cid, title, *_x in CHAPTERS if cid != "scale"]
    groups.append((MOTION[1], [sequence_case_html(report, q, st, out, pick, public=True)
                               for q, st in {x["sequence"]: x for x in (gallery or {}).get("stability", [])}.items()]))
    groups = [g for g in groups if g[1]]
    if not groups:
        return ""
    return "".join(f"<h2 class='grp'>{esc(title)}</h2><div class='cases large'>{''.join(cards)}</div>"
                   for title, cards in groups) + VIEWER_HTML


def teaser_html(report: dict, gallery: dict | None, out: Path, pick: Pick, k: int = 4) -> str:
    """``k`` cards of the gallery as links to it, one per kind of data: the gallery's first figure of each."""
    picked, seen = [], set()
    for c in cases(report, gallery):
        if c["group"] not in seen and (c["fig"] or {}).get("img"):
            seen.add(c["group"])
            picked.append(c)
    items = "".join(
        f"<a href='{PAGE}#{esc(c['id'])}'><img src='{FILE}gallery/{esc(c['fig']['img'])}' alt='{esc(c['title'])}' "
        f"width='{c['fig']['size'][0]}' height='{c['fig']['size'][1]}' loading='lazy' decoding='async'>"
        f"<span>{esc(c['title'])}</span></a>" for c in picked[:k])
    return f"<div class='teaser'>{items}</div>" if items else ""


# ---------------------------------------------------------------------------
# the other slots
# ---------------------------------------------------------------------------
def run_html(report: dict, gallery: dict | None, pick: Pick) -> str:
    """Which run the page shows: suite, problems, methods, date, commit and machine."""
    probs = len({(r["scenario"], r["config"]) for r in report["results"]})
    seqs = len({s["sequence"] for s in report.get("sequences") or []})
    m = report.get("machine") or {}
    machine = ", ".join(x for x in (m.get("cpu"), f"{m['cores']} cores" if m.get("cores") else "") if x)
    commit = (gallery or {}).get("meta", {}).get("commit")
    what = count(probs, "problem") + (f" and {count(seqs, 'animated sequence')}" if seqs else "")
    return (f"<p class='run'>The results below are those of one run: the <b>{esc(report.get('suite', ''))}</b> suite"
            + (" with the gallery's problems" if report.get("gallery") else "")
            + f", {what}, solved by {count(len(pick.order), 'method')} on {esc(str(report['generated_at'])[:10])}"
            + (f" at commit <code>{esc(commit)}</code>" if commit else "")
            + (f" ({esc(machine)})" if machine else "") + ".</p>")


def tiles_html(fd: dict | None) -> str:
    """Label Anything's four headline numbers, each with the range of the other methods."""
    if not fd:
        return ""
    me, rg, wins, nb = fd["me"], fd["range"], fd["wins"], len(fd["base"])
    hv, n = me["hard_violations"] or 0, me["problems"]

    def won(key: str, what: str) -> str:
        w, k = wins[key]
        return f"; {what} on {w} of {count(k, 'problem')}" if k else ""

    tiles = [("Hard violations", f"{hv:,}",
              f"in {count(n, 'problem')}"
              + (f"; {fd['violating']} of the {count(nb, 'other method')} produce some" if nb else ""),
              "hard_violations")]
    if me.get("usable_rate") is not None:
        tiles.append(("Usable labels", _pct(me["usable_rate"]),
                      (f"other methods {_between(rg['usable_rate'], _pct)}" if rg["usable_rate"] else "mean over the "
                       "problems") + won("usable_rate", "the most"), "usable_rate"))
    if me.get("clarity_unclear_rate") is not None:
        tiles.append(("Unclear labels", _pct(me["clarity_unclear_rate"]),
                      (f"other methods {_between(rg['clarity_unclear_rate'], _pct)}" if rg["clarity_unclear_rate"]
                       else "mean over the problems") + won("clarity_unclear_rate", "the fewest"),
                      "clarity_unclear_rate"))
    if me.get("time_ms") is not None:
        tiles.append(("Time per problem", dur(me["time_ms"]),
                      (f"other methods {_between(rg['time_ms'], dur)}" if rg["time_ms"] else "median")
                      + won("time_ms", "the fastest"), "engine_ms"))
    return ("<div class='tiles'>" + "".join(
        f"<div class='tile'{tip(k)}><span class='label'>{esc(label)}</span><span class='value'>{esc(value)}</span>"
        f"<span class='sub'>{esc(sub)}</span></div>" for label, value, sub, k in tiles) + "</div>")


def summary_html(report: dict, stats: dict[str, dict], pick: Pick, fd: dict | None) -> str:
    n = len({(r["scenario"], r["config"]) for r in report["results"]})
    who = f"{esc(name(pick.ref))} (blue)" if pick.ref else "each method"
    return (tiles_html(fd)
            + (f"<p class='cap'>{esc(name(pick.ref))} over the problems of the run; the other methods each over the "
               "problems they can run.</p>" if fd else "")
            + standings_html(stats, pick, n)
            + f"<p class='cap'>Where {who} stands among all methods on six measures, aggregated over the problems "
              "that the method ran. In each strip the large dot is the row's method and the grey dots are the "
              "others; right is better. The column headings show the definitions as tooltips.</p>"
            + "<details class='more'><summary><b>All aggregated values</b><span>means of the rates, sums of the "
              "counts and runtimes, the largest peak memory, the growth of the runtime with the number of items"
              "</span></summary><div class='in'>" + heat_key("the column", detail=True)
            + summary_table(report, stats, pick) + "</div></details>")


def _question(id_: str, title: str, finding: str, body: str) -> str:
    """A question's finding in a sentence, unfolding into the values per problem."""
    return (f"<details class='more q' id='bench-{esc(id_)}'><summary><b>{esc(title)}</b><span>{finding}</span>"
            f"</summary><div class='in'>{body}</div></details>")


def results_html(report: dict, pick: Pick, fd: dict | None, titles: dict | None = None) -> str:
    """Per question the finding, unfolding into a table with a row per problem and a column per method."""
    if not report["results"]:
        return ""
    key = heat_key("all methods on the same problem")
    note = ("<p class='cap'>Rows are problems, grouped by kind of data, and link to their cards in the gallery; "
            "columns are methods. The last row counts the problems on which a method has the best value.</p>")

    def table(keys: list[str], tid: str) -> str:
        return note + key + matrix(report, pick, keys, tid, titles)

    o = [_question("validity", "Validity", answer(fd, "Q1"), table(["hard_violations"], "mx-valid")),
         _question("completeness", "Completeness and priority", f"{answer(fd, 'Q2')} {answer(fd, 'QP')}",
                   table(["usable_rate", "placed_rate", "priority_inversions", "ndcg_at_k"], "mx-usable")),
         _question("clarity", "Clarity", answer(fd, "Q3"),
                   table(["clarity_unclear_rate", "points_covered_rate", "labels_close_rate"], "mx-clear"))]
    panels = runtime_panels_html(report, pick)
    o.append(_question("efficiency", "Efficiency", answer(fd, "Q4"), table(["time_ms"], "mx-time") + (
        panels + "<p class='cap'>Runtime against the number of items, one panel per method, on shared log–log axes; "
                 "lines connect the sizes of the stress scenario.</p>" if panels else "")))
    if report.get("sequences"):
        o.append(_question("stability", "Stability", answer(fd, "Q5"),
                           "<p class='cap'>The stability measures per sequence and method.</p>"
                           + heat_key("all methods on the same sequence") + sequence_table(report, pick)))
    return "".join(o)


def better_table(report: dict, pick: Pick, rows: list[dict] | None = None, titles: dict | None = None) -> str:
    """The problems and measures on which another method does better than Label Anything (``others_better``)."""
    if not pick.ref:
        return ""
    rows = others_better(report, pick.ref) if rows is None else rows
    if not rows:
        return ""
    o = ["<div class='scroll'><table class='metrics'><tr><th class='l'>problem</th><th class='l'>measure</th>"
         f"<th>{esc(name(pick.ref))}</th><th class='l'>other method</th></tr>"]
    for r in rows:
        f = META[r["metric"]][1]
        measure = GLOSSARY.get(r["metric"], (META[r["metric"]][0],))[0]
        title = (titles or {}).get((r["scenario"], r["config"])) or scenario_title(report, r["scenario"])
        o.append(f"<tr><td class='l'><a href='#{esc(case_id(r['scenario'], r['config']))}'>"
                 f"{esc(title)}</a> <span class='src'>{esc(r['config'])}</span></td>"
                 f"<td class='l'{tip(r['metric'])}>{esc(measure)}</td><td>{fmt(r['ref_value'], f)}</td>"
                 f"<td class='l'>{esc(name(r['solver']))}: {fmt(r['value'], f)}</td></tr>")
    o.append("</table></div>")
    return "".join(o)


def comparison_limits(report: dict, pick: Pick, titles: dict | None = None) -> str:
    """What limits the comparison: features that other methods lack, results that are missing, the size of the
    suite."""
    unsup: dict[str, dict[str, str]] = {}  # feature: {solver: what the baseline reports}
    emul: dict[str, int] = {}
    for r in report["results"]:
        b = r.get("baseline") or {}
        for u in b.get("unsupported", []):
            key, _, msg = u.partition(": ")
            unsup.setdefault(key.rsplit("-", 1)[-1], {}).setdefault(r["solver"], msg or key)
        if b.get("emulations"):
            emul[r["solver"]] = emul.get(r["solver"], 0) + 1
    na = [r for r in report["results"] if "summary" not in r]
    o = []
    if unsup or emul:
        cols = [s for s in pick.order if s in emul or any(s in d for d in unsup.values())]
        known = [k for k, _t in FEATURES if k in unsup] + sorted(k for k in unsup if k not in dict(FEATURES))
        rows = "".join(f"<tr><td class='l'>{esc(dict(FEATURES).get(k, k))}</td>" + "".join(
            f"<td title='{esc(unsup[k][s])}'>✗</td>" if s in unsup[k] else "<td></td>" for s in cols) + "</tr>"
            for k in known)
        rows += ("<tr class='sum'><th class='l'>problems with emulated inputs</th>"
                 + "".join(f"<td>{emul.get(s, 0)}</td>" for s in cols) + "</tr>")
        o.append("<p class='cap'>Several methods do not support all features of the problems (✗; the tooltip gives "
                 "the reason). Their inputs are emulated where possible, for example obstacles as sampled points; "
                 "results with emulated inputs are marked ≈.</p><div class='scroll'><table class='matrix'><tr>"
                 "<th class='l'>feature</th>" + "".join(f"<th>{esc(name(s))}</th>" for s in cols) + "</tr>" + rows
                 + "</table></div>")
    if na:
        rows = "".join(f"<tr><td class='l solver'>{esc(name(r['solver']))}</td><td class='l'><a href='#"
                       f"{esc(case_id(r['scenario'], r['config']))}'>"
                       f"{esc((titles or {}).get((r['scenario'], r['config'])) or scenario_title(report, r['scenario']))}</a> "
                       f"<span class='src'>{esc(r['config'])}</span></td><td class='l wrap'>"
                       f"{esc(r.get('skipped') or r.get('error') or '')}</td></tr>"
                       for r in sorted(na, key=lambda r: (pick.rank(r["solver"]), r["scenario"], r["config"])))
        o.append(f"<p class='cap'>{count(len(na), 'result')} {'is' if len(na) == 1 else 'are'} not available; the "
                 "aggregated values of the affected methods cover fewer problems.</p><div class='scroll'>"
                 "<table class='metrics'><tr><th class='l'>method</th><th class='l'>problem</th><th class='l'>reason"
                 "</th></tr>" + rows + "</table></div>")
    m = report.get("machine") or {}
    machine = ", ".join(x for x in (m.get("cpu"), f"{m['cores']} cores" if m.get("cores") else "") if x)
    runs = report.get("runs") or 1
    probs = len({(r["scenario"], r["config"]) for r in report["results"]})
    o.append(f"<p class='cap'>The run comprises {count(probs, 'problem')}; each was solved "
             f"{'once' if runs == 1 else f'{runs} times'} by Label Anything and "
             f"{'once' if (report.get('baseline_runs') or 1) == 1 else str(report['baseline_runs']) + ' times'} by "
             "the other methods, on one machine" + (f" ({esc(machine)})" if machine else "") + ".</p>")
    status = "; ".join(x for x in (f"{count(len(unsup), 'feature')} not supported by every method" if unsup else "",
                                   f"{count(len(na), 'result')} not available" if na else "") if x)
    return _more("comparison", "What limits the comparison", esc(status or "one run on one machine"), "".join(o))


def limits_html(report: dict, gallery: dict | None, pick: Pick) -> str:
    """Where another method does better, the gallery's notes on known weaknesses, what limits the comparison."""
    o, titles = [], titles_of(report, gallery)
    notes = (gallery or {}).get("notes") or []
    if notes:
        o.append("<div class='notes'>" + "".join(f"<div class='notecard'><h4>{esc(n['title'])}</h4><p>{n['html']}</p>"
                                                 "</div>" for n in notes) + "</div>")
    if pick.ref:
        rows = others_better(report, pick.ref)
        text = ("<p class='cap'>The problems and measures for which another method achieves a value better than that "
                "of Label Anything by more than one percentage point, with at least as many usable labels and no "
                "more hard violations.</p>")
        o.append(_more("better", "Problems on which another method does better",
                       f"{count(len(rows), 'problem–measure combination')}",
                       text + better_table(report, pick, rows, titles) if rows else
                       "<p class='cap'>No other method achieves a value better than that of Label Anything by more "
                       "than one percentage point with at least as many usable labels and no more hard violations."
                       "</p>"))
    if report["results"]:
        o.append(comparison_limits(report, pick, titles))
    return "".join(o)


def methods_html(report: dict, gallery: dict | None, pick: Pick) -> str:
    """The methods compared with their versions; folded, the configuration of each and the measures' definitions."""
    main = ("usable_rate", "placed_rate", "hard_violations", "hard_conflicts", "clarity_unclear_rate",
            "points_covered_rate", "labels_close_rate", "priority_inversions", "ndcg_at_k", "engine_ms")
    return (methods_table(report, gallery, pick) + baselines_html(report)
            + _more("measures", "Definitions of the measures", "as the tables name them",
                    measures_table(list(main) + [k for k in GLOSSARY if k not in main])))


def runtime_html(report: dict) -> str:
    """The runtime of every method on every problem against the number of items, as reported and as wall time."""
    charts = [(title, runtime_svg(report, which)) for which, title in (
        ("engine", "Runtime reported by the method (stats.runtime_ms: the solve or the tool call)"),
        ("wall", "Wall-clock time per run (including process start-up and I/O)"))]
    if not any(svg for _t, svg in charts):
        return _more("runtime", "Runtime against the problem size", "no runtimes to plot", "")
    o = ["<p class='cap'>One dot per problem (median over the runs); log–log axes shared by all panels. Lines connect "
         "the sizes of the stress scenario when several sizes ran. Label Anything keeps its colour in all panels; "
         "each other panel shows one method (grey) with it. Tooltips name the problem.</p>"]
    o += [f"<h4 class='subhead'>{esc(title)}</h4><div class='chart'>{svg}</div>" for title, svg in charts if svg]
    pts_e = runtime_points(report, "engine")
    pts_w = runtime_points(report, "wall")
    o.append("<details class='set'><summary>Table view</summary><div class='scroll'><table class='metrics'><tr>"
             "<th class='l'>method</th><th class='l'>problem</th><th>items</th><th>reported ms</th><th>wall ms</th>"
             "</tr>")
    for s in report["solvers"]:
        wall = {(p["scenario"], p["config"]): p["ms"] for p in pts_w.get(s, [])}
        eng = {(p["scenario"], p["config"]): p["ms"] for p in pts_e.get(s, [])}
        for r in sorted((r for r in report["results"] if r["solver"] == s and "summary" in r),
                        key=lambda r: (r.get("n_items") or 0, r["scenario"])):
            key = (r["scenario"], r["config"])
            o.append(f"<tr><td class='l'>{esc(name(s))}</td><td class='l'>{esc(r['scenario'])}/{esc(r['config'])}</td>"
                     f"<td>{r.get('n_items') or '–'}</td><td>{fmt(eng.get(key), '{:,.1f}')}</td>"
                     f"<td>{fmt(wall.get(key), '{:,.1f}')}</td></tr>")
    o.append("</table></div></details>")
    return _more("runtime", "Runtime against the problem size", "all methods; reported and wall-clock time",
                 "".join(o))


def details_html(report: dict) -> str:
    """Folded: the performance targets, release gates, implementation parity, changes and runtimes of the run."""
    return (perf_html(report.get("perf")) + gates_html(report.get("gate")) + parity_html(report.get("parity"))
            + diff_html(report.get("diff")) + runtime_html(report))


# ---------------------------------------------------------------------------
# page.json
# ---------------------------------------------------------------------------
def slots(out: Path, report: dict, gallery: dict | None = None) -> dict[str, str]:
    """The fragment of every slot (``SLOTS``), each in a ``<div class="la-bench">``; "" where the run has nothing
    to show."""
    pick = Pick(report["solvers"])
    stats = {s: aggregates(report, s) for s in report["solvers"]}
    fd = findings(report, stats, pick)
    parts = {"run": run_html(report, gallery, pick),
             "summary": summary_html(report, stats, pick, fd),
             "gallery": gallery_html(report, gallery, out, pick),
             "results": results_html(report, pick, fd, titles_of(report, gallery)),
             "limits": limits_html(report, gallery, pick),
             "methods": methods_html(report, gallery, pick),
             "details": details_html(report),
             "teaser": teaser_html(report, gallery, out, pick),
             "showcase": showcase_html(report, gallery, out, pick)}
    # every table has a class: the theme styles and wraps those without
    return {k: f"<div class='la-bench la-bench-{k}'>{parts[k].replace('<table>', TABLE)}</div>" if parts[k] else ""
            for k in SLOTS}


def page(out: Path, report: dict, gallery: dict | None = None) -> dict:
    """``page.json`` of the run in ``out``: the fragments, their style sheet and script, and the files of the run
    they show (those that exist), relative to ``out``."""
    parts = slots(out, report, gallery)
    files = sorted({m for html in parts.values() for m in re.findall(re.escape(FILE) + r"([^\"'#?\s]+)", html)})
    return {"format": FORMAT, "suite": report.get("suite"), "generated_at": report.get("generated_at"),
            "commit": (gallery or {}).get("meta", {}).get("commit"), "slots": parts,
            "files": [f for f in files if (out / f).is_file()],
            "css": (ASSETS / "page.css").read_text(encoding="utf-8"),
            "js": (ASSETS / "page.js").read_text(encoding="utf-8")}


def write_page(out: Path, report: dict) -> Path:
    """``out/page.json``, with the gallery of ``out`` if it has one."""
    p = out / "page.json"
    write_json(p, page(out, report, load_gallery(out)), nd=6, indent=None)
    return p
