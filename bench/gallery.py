"""Gallery: the drawings and captions of the documentation's Gallery page — the problems of a run drawn as
vector images for every solver, and Label Anything's figures with their captions.

    python -m bench.gallery --run bench-report [--engine rust/target/release/label-anything] [--out DIR]

``--run`` is the output directory of a ``bench/run.py`` run that rendered its results. Every problem of the run
is drawn for every solver that ran it, by the benchmark's renderer, as one self-contained SVG (``bench/render.py``,
``standalone_svg``: the background's vectors inlined, raster backgrounds embedded, the label text set in an
embedded subset of Noto Sans at the measured glyph positions), so that zooming in stays sharp; the page shows
them side by side, with the marks of the issues the evaluator counts. Label Anything's figures and three frames
of its sequences (``SEQUENCES``) are the Gallery's pictures: drawn by ``bench/picture.py`` as a host would draw them,
in the style of the home page's figures.

The figures (``SECTIONS``) are problems of scenario 13, made for the page (``bench/out/problems``, built by
``python -m bench.scenarios build``), with a title and a caption. The order of the sections is that of the page.
Each figure shows Label Anything's result: the run's result where the
run solved the problem (``bench/run.py --gallery`` adds the figures' problems to a suite, so that the other
methods solve them too), else, with ``--engine``, one solved here with the problem's settings and the engine's
defaults (``ENGINE place PROBLEM -o RESULT --warmup 3``, the command of ``bench/run.py --engine``); such a
figure has no comparison. The numbers under a figure come from the evaluator (``bench/eval``, independent of the
engine), the runtime from the engine (``stats.runtime_ms``); every figure also shows the settings its problem
gives and why the omitted labels were left out.

Output (default ``<run>/gallery``): ``gallery.json`` (the sections, the captions and numbers of the figures, the
drawings of the run's problems, the frames, the notes on known limitations) and ``img/*.svg``. Written into the
run directory, the gallery rebuilds that run's ``page.json`` (``bench/page.py``), from which the documentation
site shows the run on its Gallery page. CI's ``benchmark`` job does that, and the Pages workflow builds the
site with it.
"""
from __future__ import annotations

import argparse
import html
import json
import os
import shlex
import shutil
import statistics
import subprocess
import sys
import tempfile
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Callable

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from PIL import Image  # noqa: E402

from bench import picture, render  # noqa: E402
from bench.common import paths  # noqa: E402
from bench.common.jsonio import read_json, write_json  # noqa: E402
from bench.common.text import break_opportunities, is_space  # noqa: E402
from bench.eval import evaluate  # noqa: E402

E = html.escape
Solve = Callable[[Path, Path], dict]


@dataclass(frozen=True)
class Fig:
    """A benchmark problem (``scenario/config``) and its caption. The public page shows only the picture and its
    title, so the title says what it is and what the labeling does there. ``look``: how the picture is drawn
    (``bench/picture.py``). ``text`` is HTML; it may use the figure's numbers (``{placed}``, ``{total}``,
    ``{leaders}``, ``{omitted}``, ``{fans}``, ``{tier_placed}``, ``{tier_total}``, ``{omitted_ids}``,
    ``{top_omitted}``, ``{top_placed}``, ``{first_cut}``, ``{first_cut_rank}``, ``{lines}``, ``{lines_placed}``,
    ``{lines_along}``, ``{lines_beside}``, ``{points_placed}``, ``{points_total}``, …; see ``solve_figure``) as in
    str.format. ``limit``: the figure shows a shortcoming (drawn with the notes of the "Limitations" section).
    ``live``: the scene of the playground that shows the same data, to which the picture links."""
    key: str
    title: str
    text: str
    wide: bool = False
    limit: bool = False
    look: str = ""
    live: str = ""


@dataclass(frozen=True)
class Section:
    id: str
    title: str
    sub: str
    lede: str
    figs: tuple[Fig, ...]


SECTIONS = (  # in the order of the page: charts first, the kinds of data that need a base map later
    Section("charts", "Charts", "bubble charts, line charts, scatterplots", "", (
        Fig("13-gallery/bubbles", "Bubble chart: names inside, beside and on leaders",
            "Large bubbles hold their names. The others stand beside them, or on a leader where it is crowded.",
            wide=True),
        Fig("13-gallery/atlas", "Atlas of papers: topics inside their areas, titles beside their marks",
            "Topics stand inside their areas. The most cited papers go by their title, its first words, or author "
            "and year.", wide=True, live="atlas"),
        Fig("13-gallery/line-ends", "Line ends: a column in the order of the lines",
            "Where lines end close together, their names spread into a column in the same order."),
        Fig("13-gallery/slopes", "Slope chart: a column on either side",
            "Each side stacks its own column. No two leaders cross."),
        Fig("13-gallery/volcano", "Volcano plot: the outliers named, clear of the cloud",
            "The most significant genes have names, clear of the cloud of points below."),
        Fig("13-gallery/raster", "Chart image: names placed by its pixels",
            "The labeling reads the pixels: names keep off the cells and the axes."),
    )),
    Section("images", "Photographs", "names in the margins", "", (
        Fig("13-gallery/portrait", "Portrait: names in the margins",
            "The names stand in the margins, in the order of what they name.", look="photo"),
        Fig("13-gallery/rocket", "Rocket: names in the margins, the picture left clear",
            "Leaders run straight where they can, and the picture stays free of text.", look="photo"),
    )),
    Section("graphs", "Networks", "nodes and edges", "", (
        Fig("13-gallery/characters", "Characters of Les Misérables: every node named",
            "All characters of Les Misérables, with the most connected ones in bold.", wide=True),
        Fig("13-gallery/ties", "Strongest ties: names at nodes, numbers along edges",
            "Numbers follow the edges they belong to. Names stay beside their nodes."),
        Fig("13-gallery/imports", "Software library: only the most connected classes named",
            "Only the important nodes have names. The others remain visible.", look="ranking"),
    )),
    Section("maps", "Maps", "airports and a city", "", (
        Fig("13-gallery/europe", "Airports of Europe: busy cities first and in bold",
            "The busiest cities are set in bold and placed first.", wide=True),
        Fig("13-gallery/monaco", "Monaco: places, streets and the harbour",
            "Places, streets and the harbour are named together: beside a point, along a line, inside an area.",
            wide=True),
        Fig("13-gallery/world", "Airports of the world: names move out of dense regions",
            "In dense regions, names move out over the sea or give way to busier cities (grey dots).", wide=True,
            look="ranking"),
    )),
    Section("priority", "Priority", "which labels to leave out", "", (
        Fig("13-gallery/ranking-strict", "Strict omission: smaller cities fill the gaps",
            "A name gives way only to more important ones, and small cities use the space left (grey: no name).",
            look="ranking"),
        Fig("13-gallery/ranking-prefix", "Prefix omission: only the top of the ranking",
            "Names appear in order of importance, up to the first that does not fit (grey: no name).",
            look="ranking"),
    )),
)


@dataclass(frozen=True)
class Seq:
    """A sequence of frames the page shows (``scenario/sequence``): the first, the middle and the last one."""
    key: str
    title: str
    text: str
    look: str = ""


SEQUENCES = (
    Seq("13-gallery/zoom", "Zooming into a map: more cities get their names",
        "Names mostly stay where they are while the map grows, and others join in the space that opens.",
        look="ranking"),
    Seq("13-gallery/layout", "A layout taking shape: names travel with their nodes",
        "Names travel with their nodes, and change sides only when they must."),
    Seq("13-gallery/drag", "Dragging a node: the names around it make room",
        "One node is pulled through the graph, and the names around it make room."),
)
"""The page shows these when the run has them, else the run's first sequence."""


def figure_keys(sections=SECTIONS) -> list[str]:
    """The problems of the figures, ``scenario/config``: what ``bench/run.py --gallery`` adds to a suite."""
    return list(dict.fromkeys(f.key for sec in sections for f in sec.figs))


def sequence_keys(sequences=SEQUENCES) -> list[str]:
    """The sequences of the page, ``scenario/sequence``, which ``bench/run.py --gallery`` adds to a suite too."""
    return [q.key for q in sequences]


# (scenario, config, caption) of the problems the page shows with a caption on the comparison
COMPARISONS: tuple[tuple[str, str, str], ...] = ()
NAMES = {"rust": "Label Anything", "ggrepel": "ggrepel (R)", "adjusttext": "adjustText", "textalloc": "textalloc",
         "vega-label": "vega-label", "echarts": "ECharts (hideOverlap)", "d3fc": "d3fc label layout",
         "qgis": "QGIS (PAL)", "maplibre": "MapLibre GL JS", "greedy": "Greedy baseline",
         "naive": "Naive (no collision test)"}
REASONS = {"omitted_by_priority": "blocked by more important labels", "no_feasible_candidate": "no free position",
           "budget_exhausted": "time budget exhausted", "keep_with": "with linked items",
           "grouped": "merged into a group label", "outside": "beyond the window"}


# ---------------------------------------------------------------------------
# figures
# ---------------------------------------------------------------------------
def problem_files(problems: Path, key: str) -> dict | None:
    """Problem, truth and backgrounds of ``scenario/config`` from its scenario manifest (None if not built)."""
    scenario, _, config = key.partition("/")
    man_path = problems / scenario / "scenario.json"
    if not man_path.exists():
        return None
    c = next((c for c in read_json(man_path).get("configs", []) if c.get("name") == config), None)
    if c is None:
        return None
    files = {k: man_path.parent / v for k, v in c["files"].items()}
    return {"problem": files["problem"], "truth": files.get("truth"),
            "background_svg": files.get("background_svg"),
            "background": files.get("background_png") or render.default_background_png(files["problem"])}


def run_solve(run: Path, report: dict, solver: str = "rust") -> dict[str, Solve]:
    """Per problem of the run that ``solver`` solved (``scenario/config``), a ``Solve`` that hands out the run's
    result: the figure then shows the result the comparison shows."""
    out = {}
    for r in report.get("results", []):
        res = run / r["result"] if r.get("result") else None
        if r.get("solver") == solver and "summary" in r and res is not None and res.exists():
            out[f"{r['scenario']}/{r['config']}"] = lambda _problem, _result, res=res: read_json(res)
    return out


def engine_solve(engine: str, warmup: int, timeout: float) -> Solve:
    """``ENGINE place PROBLEM -o RESULT --warmup N`` (``engine`` may be a command with arguments)."""
    cmd = shlex.split(engine)

    def solve(problem: Path, result: Path) -> dict:
        args = cmd + ["place", str(problem), "-o", str(result)] + (["--warmup", str(warmup)] if warmup else [])
        r = subprocess.run(args, capture_output=True, text=True, timeout=timeout)
        if r.returncode != 0:
            raise RuntimeError(f"exit code {r.returncode}: {r.stderr.strip()[-500:]}")
        return read_json(result)

    return solve


ZOOM = 6.0  # the viewer zooms into a figure up to this many times its canvas size (it is a vector image)


def save_webp(img: Image.Image, path: Path, quality: int = 90) -> list[int]:
    path.parent.mkdir(parents=True, exist_ok=True)
    img.convert("RGB").save(path, "WEBP", quality=quality, method=6)
    return list(img.size)


def write_svg(problem: dict, result: dict, files: dict, out: Path, rel: str, title: str | None = None,
              marks: dict | None = None, toggles: bool = False, look: str | None = None) -> dict:
    """The figure as one self-contained SVG at ``out / rel``, with the violations of ``marks`` drawn over it; the
    page shows it at the canvas size, the viewer zooms into it (``full`` is the same file, ``full_size`` the
    largest size the viewer zooms to). ``toggles``: its address can hide the marks of issues
    (``render.ISSUES``). ``look``: a picture for the documentation's Gallery instead, drawn as a host would draw it
    (``picture.LOOKS``), without marks of issues or omitted items."""
    bg = (files.get("background_svg"), files.get("background"))
    svg = (picture.picture_svg(problem, result, *bg, title=title, look=look) if look is not None else
           render.standalone_svg(problem, result, *bg, title=title, marks=marks, toggles=toggles))
    path = out / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(svg, encoding="utf-8")
    c = problem.get("canvas") or {}
    w, h = round(float(c.get("width", 800))), round(float(c.get("height", 600)))
    return {"img": rel, "size": [w, h], "full": rel, "full_size": [round(w * ZOOM), round(h * ZOOM)]}


def settings(problem: dict) -> dict:
    """What a problem sets beyond the engine's defaults, for the figure's "Settings" box: the preset, the
    font size, the obstacles' kinds and the option groups it gives (priority, placement, leaders, avoid,
    degradation)."""
    obs = problem.get("obstacles") or {}
    kinds = []
    if obs.get("svg"):
        kinds.append("SVG")
    for r in ([obs["raster"]] if isinstance(obs.get("raster"), dict) else obs.get("raster") or []):
        kinds.append(f"raster ({r.get('mode', 'ink')})")
    vec = sorted({lay.get("class", "?") for lay in obs.get("vector") or []})
    if vec:
        kinds.append("vector: " + ", ".join(vec))
    out = {"items": len(problem.get("items", [])), "preset": problem.get("preset", "auto"),
           "font": ((problem.get("defaults") or {}).get("font") or {}).get("size", 12),
           "obstacles": kinds}
    for k in ("priority", "placement", "leaders", "avoid", "degrade", "degrade_options"):
        if problem.get(k):
            out[k] = problem[k]
    return out


def split_word(text: dict | None, original: str) -> bool:
    """Whether a placed label's lines end where the text has no break opportunity (spec §5.3: white space,
    punctuation, camelCase, acronym, CJK), i.e. inside a word: an emergency break."""
    lines = (text or {}).get("lines") or []
    breaks = set(break_opportunities(original))
    at = 0
    for a, b in zip(lines, lines[1:]):
        start = original.find(a, at) if a and b else -1
        if start < 0:
            continue  # not a line of this text (truncated, an alternative text)
        end = at = start + len(a)
        while at < len(original) and is_space(original[at]):
            at += 1  # the next line starts after the white space the line's end was trimmed of
        if original.startswith(b, at) and not any(k in breaks for k in range(end - 1, at)):
            return True
    return False


def solve_figure(fig: Fig, files: dict, solve: Solve, out: Path, tmp: Path) -> dict:
    """Solve, evaluate and render one figure; the numbers of its chips and caption, and its image."""
    name = fig.key.replace("/", "__")
    problem = read_json(files["problem"])
    result = solve(files["problem"], tmp / f"{name}.json")
    truth = read_json(files["truth"]) if files.get("truth") else None
    ev = evaluate(problem, result, truth, removal_test=False)
    s, clarity, points = ev["summary"], ev["association"]["clarity"], ev["association"]["points"]
    # the figure is the Gallery's picture; the measures count its issues
    images = write_svg(problem, result, files, out, f"img/{name}.svg", fig.title.split(":")[0], look=fig.look)
    pl = result.get("placements", [])
    by_id = {p["id"]: p for p in pl}
    leaders = sum(1 for p in pl if p.get("placed") and p.get("leader"))
    fans = sum(1 for p in pl if p.get("placed") and p.get("model") == "fan")
    reasons: dict[str, int] = {}
    for p in pl:
        if not p.get("placed"):
            reasons[p.get("reason") or "omitted"] = reasons.get(p.get("reason") or "omitted", 0) + 1
    texts = {it.get("id", str(k)): (it.get("label") or {}).get("text", "") for k, it in enumerate(problem["items"])}
    rank = {p["id"]: (p.get("priority") or {}).get("rank", 0) for p in pl}
    tier = {p["id"]: (p.get("priority") or {}).get("tier", 0) for p in pl}
    omitted = sorted((p["id"] for p in pl if not p.get("placed")), key=lambda i: rank.get(i, 0))
    top_omitted = [i for i in omitted if rank.get(i, 0) < 10]
    tiered = [i for i in by_id if tier[i] > 0]
    rest = [i for i in by_id if tier[i] <= 0]
    context = sum(len(lay.get("points") or []) + len(lay.get("circles") or [])
                  for lay in (problem.get("obstacles") or {}).get("vector") or [] if lay.get("class") == "points")
    if (problem.get("obstacles") or {}).get("svg"):
        src = problem["obstacles"]["svg"].get("source") or ""
        context += src.count('class="airport"')
    first = omitted[0] if omitted else None
    split = [" / ".join(p["text"]["lines"]) for p in pl
             if p.get("placed") and split_word(p.get("text"), texts.get(p["id"], ""))]
    return {"key": fig.key, **images, "placed": s["placed"], "total": s["total"], "omitted": s["total"] - s["placed"],
            "leaders": leaders, "fans": fans, "reasons": reasons,
            "tier_placed": sum(1 for i in tiered if by_id[i].get("placed")), "tier_total": len(tiered),
            "rest_placed": sum(1 for i in rest if by_id[i].get("placed")), "rest_total": len(rest),
            "context": context, "omitted_ids": ", ".join(omitted[:12]) or "none",
            "top_omitted": ", ".join(top_omitted) or "none", "n_top_omitted": len(top_omitted),
            "top_placed": sum(1 for p in pl if p.get("placed") and rank.get(p["id"], 0) < 10),
            "first_cut": texts.get(first, "") if first else "", "first_cut_rank": rank.get(first, -1) + 1,
            "split_words": split,
            # line anchors (spec §6.5a): how many there are, are labeled, and are labeled along their line
            "lines": (ev.get("lines") or {}).get("items", 0), "lines_placed": (ev.get("lines") or {}).get("placed", 0),
            "lines_along": (ev.get("lines") or {}).get("along", 0),
            "lines_beside": (ev.get("lines") or {}).get("placed", 0) - (ev.get("lines") or {}).get("along", 0),
            "points_placed": s["placed"] - (ev.get("lines") or {}).get("placed", 0),
            "points_total": s["total"] - (ev.get("lines") or {}).get("items", 0),
            "settings": settings(problem),
            "hard_violations": s["hard_violations"], "leader_len_max_em": s.get("leader_len_max_em"),
            "misattributed": clarity["misattributed"], "unclear": clarity["unclear"] + clarity["leadered_unclear"],
            "points_covered": points["covered"], "labels_close": ev["association"]["spacing"]["labels_close"],
            "leader_near_crossings": s.get("leader_near_crossings"),
            "leader_mark_touches": s.get("leader_mark_touches"),
            "runtime_ms": (result.get("stats") or {}).get("runtime_ms")}


# ---------------------------------------------------------------------------
# the run's baselines and stability frames
# ---------------------------------------------------------------------------
def comparisons(run: Path, report: dict, out: Path, problems: Path = paths.PROBLEMS,
                drawn: dict[str, dict] | None = None) -> list[dict]:
    """Every problem of the run drawn for every solver that rendered it, like the figures (the run's own raster
    rendering when its result or problem file is gone); the captions of COMPARISONS where they apply. The page
    shows them side by side. A figure of ``drawn`` that shows the run's result is Label Anything's drawing of its
    problem."""
    rows = {(r["solver"], r["scenario"], r["config"]): r for r in report.get("results", [])}
    texts = {(sc, cfg): text for sc, cfg, text in COMPARISONS}
    keys = sorted({(r["scenario"], r["config"]) for r in report.get("results", [])})
    figs = []
    for scenario, config in keys:
        cells = []
        for s in report.get("solvers", []):
            r = rows.get((s, scenario, config))
            if r is None:
                continue
            cell = {"solver": s, "name": NAMES.get(s, s)}
            src = run / r["image"] if r.get("image") else None
            fig = (drawn or {}).get(f"{scenario}/{config}") if s == "rust" else None
            if src is not None and src.exists() and "summary" in r:
                rel = f"img/cmp/{s}/{scenario}__{config}"
                res = run / r["result"] if r.get("result") else None
                prob = paths.REPO / r["problem"] if r.get("problem") else None
                if fig and fig.get("in_run"):
                    cell.update({k: fig[k] for k in ("img", "size", "full", "full_size")})
                elif res is not None and res.exists() and prob is not None and prob.exists():
                    files = problem_files(problems, f"{scenario}/{config}") or {
                        "background": render.default_background_png(prob)}
                    problem, result = read_json(prob), read_json(res)
                    truth = read_json(files["truth"]) if files.get("truth") else None
                    marks = evaluate(problem, result, truth, removal_test=False, marks=True)["marks"]
                    cell.update(write_svg(problem, result, files, out, rel + ".svg",
                                          f"{scenario} · {config} · {NAMES.get(s, s)}", marks))
                else:
                    with Image.open(src) as im:
                        size = save_webp(im, out / (rel + ".webp"))
                    cell.update(img=rel + ".webp", size=size, full=rel + ".webp", full_size=size)
                sm = r["summary"]
                cell.update(placed=sm["placed"], total=sm["total"], hard_violations=sm.get("hard_violations") or 0)
            else:
                cell["why"] = r.get("skipped") or r.get("error") or "no rendering"
            cells.append(cell)
        if any("img" in c for c in cells):
            figs.append({"scenario": scenario, "config": config, "text": texts.get((scenario, config), ""),
                         "cells": cells})
    return figs


def stability(run: Path, report: dict, out: Path, problems: Path = paths.PROBLEMS,
              sequence: Seq | None = None) -> dict | None:
    """The first and middle and last frame of the run's rendered Label Anything sequence ``sequence`` (default:
    the first), drawn like the figures from the run's results (the run's own raster rendering when a result or
    frame is gone)."""
    seq = next((q for q in report.get("sequences", []) if q.get("solver") == "rust" and q.get("images")
                and (sequence is None or sequence.key == f"{q.get('scenario')}/{q.get('sequence')}")), None)
    if seq is None:
        return None
    files = [f.get("file") for f in seq.get("frames") or []]
    frames = []
    for rel in seq["images"]:
        src = run / rel
        if not src.exists():
            return None
        stem = Path(rel).stem
        k = int(stem.removeprefix("frame"))
        dst = f"img/seq/{seq['sequence']}/{stem}"
        name = files[k] if k < len(files) else None
        res = run / "results" / "rust" / seq["scenario"] / seq["sequence"] / name if name else None
        prob = problems / seq["scenario"] / seq["sequence"] / name if name else None
        if res is not None and res.exists() and prob is not None and prob.exists():
            problem, result = read_json(prob), read_json(res)
            m = write_svg(problem, result, {}, out, dst + ".svg", f"Frame {k + 1}",
                          look=sequence.look if sequence else "")
        else:
            with Image.open(src) as im:
                size = save_webp(im, out / (dst + ".webp"))
            m = {"img": dst + ".webp", "size": size, "full": dst + ".webp", "full_size": size}
        frames.append({**m, "frame": k + 1})
    m = seq.get("metrics") or {}
    steps = m.get("steps") or []

    def median_flips(kind: str) -> float | None:
        v = [x["flip_rate"] for x in steps if x.get("step") == kind and x.get("flip_rate") is not None]
        return statistics.median(v) if v else None

    return {"scenario": seq["scenario"], "sequence": seq["sequence"], "frames": frames,
            **({"title": sequence.title, "caption": sequence.text} if sequence else {}),
            "n_frames": len(seq.get("frames") or []),
            "zoom_steps": sum(1 for x in steps if str(x.get("step", "")).startswith("zoom")),
            "pan_steps": sum(1 for x in steps if x.get("step") == "pan"),
            "tick_steps": sum(1 for x in steps if x.get("step") == "tick"),
            "drag_steps": sum(1 for x in steps if x.get("step") == "drag"),
            "flips_tick": median_flips("tick"), "flips_drag": median_flips("drag"),
            "displacement_median_px": m.get("displacement_median_px"),
            "displacement_mean_px": m.get("displacement_mean_px"),
            "nesting": m.get("nesting_fraction_mean"),
            "flips_pan": median_flips("pan"), "flips_zoom": median_flips("zoom_in")}


# ---------------------------------------------------------------------------
# captions, chips and notes: the page (bench/page.py) draws them
# ---------------------------------------------------------------------------
def fig_chips(m: dict) -> list[list[str]]:
    """The numbers under a figure: [text, kind], kind "" (neutral), "ok", "warn" or "bad"."""
    chips = [[f"{m['placed']:,} of {m['total']:,} placed", ""]]
    if m["leaders"]:
        chips.append([f"{m['leaders']:,} leader{'s' if m['leaders'] != 1 else ''}", ""])
        if m.get("leader_len_max_em") is not None:
            chips.append([f"longest leader {m['leader_len_max_em']:.1f} em", ""])
    hv = m["hard_violations"]
    chips.append(["no hard violations", "ok"] if hv == 0 else [f"{hv:,} hard violations", "bad"])
    for key, one, many in (("unclear", "unclear label", "unclear labels"),
                           ("points_covered", "point covered", "points covered"),
                           ("labels_close", "label too close", "labels too close")):
        if m.get(key):
            chips.append([f"{m[key]:,} {one if m[key] == 1 else many}", "warn"])
    if m.get("runtime_ms") is not None:
        chips.append([f"{m['runtime_ms']:,.0f} ms", ""])
    for reason, n in sorted((m.get("reasons") or {}).items(), key=lambda kv: (-kv[1], kv[0])):
        chips.append([f"{n:,} omitted: {REASONS.get(reason, reason.replace('_', ' '))}", "bad"])
    return chips


def settings_json(st: dict) -> str:
    """The settings as JSON, one line per short list or object."""
    def fmt(v, ind: int) -> str:
        one = json.dumps(v, ensure_ascii=False)
        if len(one) + ind <= 84 or not isinstance(v, (dict, list)) or not v:
            return one
        pad = " " * (ind + 2)
        if isinstance(v, list):
            return "[\n" + ",\n".join(pad + fmt(x, ind + 2) for x in v) + "\n" + " " * ind + "]"
        return ("{\n" + ",\n".join(f"{pad}{json.dumps(k)}: {fmt(x, ind + 2 + len(json.dumps(k)) + 2)}"
                                    for k, x in v.items()) + "\n" + " " * ind + "}")
    return fmt(st, 0)


def stability_text(st: dict) -> dict:
    """Title, caption (HTML) and chips of a stability sequence's frames (``SEQUENCES`` gives the title and caption of
    the page's own)."""
    n = st["n_frames"] or len(st["frames"])
    moving = not st.get("zoom_steps") and not st.get("pan_steps")
    chips = []
    if st.get("displacement_mean_px") is not None:
        chips.append([f"mean displacement {st['displacement_mean_px']:.1f} px per frame", ""])
    if st["displacement_median_px"] is not None:
        chips.append([f"median displacement {st['displacement_median_px']:.0f} px", ""])
    if st["nesting"] is not None and not moving:
        chips.append([f"{st['nesting'] * 100:.0f}% of labels retained per zoom-in step", ""])
    for key, step in (("flips_pan", "pan"), ("flips_zoom", "zoom"), ("flips_tick", "layout"),
                      ("flips_drag", "drag")):
        if st.get(key) is not None:
            chips.append([f"side changes per {step} step: {st[key] * 100:.0f}%", "bad" if st[key] > 0.1 else ""])
    flips = ""
    if st["flips_zoom"] is not None and st["flips_zoom"] > 0.1:
        flips = f" At each zoom step, {st['flips_zoom'] * 100:.0f}% of the labels still change sides."
    if moving and st.get("drag_steps"):
        title = "Dragging a node through a force layout"
        text = (f"{n} frames of the settled Les Misérables layout while one node (Valjean) is dragged along a half "
                "circle and the layout follows at every tick. Each frame is solved with the previous result as warm "
                "start: the labels of the nodes that give way move with them.")
    elif moving:
        title = "Force layout in motion"
        text = (f"{n} frames of the Les Misérables graph during its d3-force simulation (every fourth tick from the "
                "start, as in the tutorial's moving-node demo). Each frame is solved with the previous result as "
                "warm start: labels move with their nodes and change position only when the previous position is "
                "occupied.")
    else:
        title = "Zooming and panning an airport map"
        text = (f"{n} frames of an interactive map: {st['zoom_steps']} zoom steps followed by {st['pan_steps']} pan "
                "steps. Each frame is solved with the previous result as warm start, so most labels keep their "
                f"position.{flips}")
    kind = "Dragged node" if moving and st.get("drag_steps") else "Force layout" if moving else "Zoom sequence"
    return {"title": st.get("title") or title, "text": st.get("caption") or text, "chips": chips, "kind": kind}


def notes(figs: dict[str, dict]) -> list[dict]:
    """Known limitations of the defaults, with the numbers of this build: [{"title", "html"}], linking to the
    figures (``#scenario--config``)."""
    def n(key: str) -> dict | None:
        return figs.get(key)

    def ref(key: str, name: str) -> str:
        m = n(key)
        return f'<a href="#{key.replace("/", "--")}">{E(name)}</a> {m["placed"]:,} of {m["total"]:,}'

    out = []
    crowd = [(k, t) for k, t in (("13-gallery/world", "airports of the world"),
                                 ("13-gallery/ranking-strict", "Europe")) if n(k)]
    if crowd:
        out.append(("Dense clusters",
                    "Where marks overlap, labels that would require a leader across other marks or near another "
                    "leader are omitted rather than placed ambiguously (placed: "
                    f"{', '.join(ref(k, t) for k, t in crowd)}). Omitted items are reported with a reason. Placing "
                    "more of them requires a larger canvas, smaller text or fewer items."))
    ends = [(k, t) for k, t in (("13-gallery/line-ends", "unemployment"),
                                ("13-gallery/slopes", "life expectancy")) if n(k)]
    if ends:
        out.append(("Dense line ends",
                    "Labels of dense line ends are stacked in a column beside them, with fanned leaders (placed: "
                    f"{', '.join(ref(k, t) for k, t in ends)}). A column extends only as far as its leaders stay "
                    "within <code>leaders.max_length</code> (10 em) and clear of other marks; further ends remain "
                    "unlabeled. With the <code>boundary</code> model, the column is placed in the margin, where "
                    "longer leaders are permitted."))
    split = [(k, m["split_words"]) for k, m in figs.items() if m.get("split_words")]
    if split:
        k, ex = split[0]
        out.append(("Line breaks inside words",
                    "Labels with wrap settings receive balanced line breaks within <code>wrap.max_width</code> at "
                    "break opportunities. A word wider than <code>wrap.max_width</code> must be broken inside "
                    f"(emergency break, spec §5.3): <a href=\"#{k.replace('/', '--')}\">“{E(ex[0])}”</a>"
                    + (f" and {len(ex) - 1} more" if len(ex) > 1 else "") + ". A larger "
                    "<code>wrap.max_width</code> or a shorter text avoids this."))
    return [{"title": t, "html": h} for t, h in out]


# ---------------------------------------------------------------------------
# build
# ---------------------------------------------------------------------------
def commit() -> str:
    """The commit checked out (in a workflow started by another one, ``GITHUB_SHA`` names the newest commit of the
    default branch instead), else ``GITHUB_SHA``."""
    try:
        sha = subprocess.run(["git", "rev-parse", "HEAD"], cwd=paths.REPO, capture_output=True, text=True,
                             check=True).stdout.strip()
    except (OSError, subprocess.CalledProcessError):
        sha = ""
    return (sha or os.environ.get("GITHUB_SHA", "") or "unknown")[:7]


def machine_text(m: dict | None) -> str:
    if not m:
        return ""
    cpu, cores = m.get("cpu") or "", m.get("cores")
    return ", ".join(x for x in (cpu, f"{cores} cores" if cores else "") if x)


def build(out: Path, solve: Solve | None, problems: Path = paths.PROBLEMS, run: Path | None = None,
          sections=SECTIONS, log=print) -> int:
    """Draw the figures into ``out`` (``gallery.json``, ``img/``) — from the results of the run ``run`` where it
    solved their problems, else solved by ``solve`` (left out without one) — and with ``run`` its problems by every
    solver and its stability frames; then rebuild ``page.json`` of the run directory ``out`` lies in, which shows
    them. 1 if a figure failed (it is left out), else 0."""
    out.mkdir(parents=True, exist_ok=True)
    for old in ("img", "fonts"):
        if (out / old).is_dir():
            shutil.rmtree(out / old)  # images of an earlier build, fonts of the earlier gallery page
    if (out / "index.html").exists():
        (out / "index.html").unlink()  # the gallery page of earlier versions
    report = read_json(run / "results.json") if run is not None and (run / "results.json").exists() else None
    solved = run_solve(run, report) if report is not None else {}
    figs, failed = {}, []
    with tempfile.TemporaryDirectory(prefix="la-gallery-") as tmp:
        for f in dict.fromkeys(f for sec in sections for f in sec.figs):
            if f.key in figs:
                continue
            files = problem_files(problems, f.key)
            how = solved.get(f.key) or solve
            if files is None or how is None:
                log(f"{f.key}: {'not built' if files is None else 'not in the run and no engine given'}, skipped")
                continue
            t0 = time.time()
            try:
                figs[f.key] = m = solve_figure(f, files, how, out, Path(tmp))
            except Exception as e:  # noqa: BLE001 - report, leave the figure out
                failed.append(f.key)
                log(f"{f.key}: FAILED: {type(e).__name__}: {e}")
                continue
            m["in_run"] = f.key in solved
            log(f"{f.key}: placed {m['placed']}/{m['total']}, {m['leaders']} leaders, "
                f"hard {m['hard_violations']} ({time.time() - t0:.1f} s)")
    for m in figs.values():
        m["chips"] = fig_chips(m)
        m["settings_json"] = settings_json(m["settings"])
    secs = [{"id": sec.id, "title": sec.title, "sub": sec.sub, "lede": sec.lede,
             "figures": [{"key": f.key, "title": f.title.format(**figs[f.key]), "text": f.text.format(**figs[f.key]),
                          "wide": f.wide, "limit": f.limit, "live": f.live} for f in sec.figs if f.key in figs]}
            for sec in sections]
    cmps = comparisons(run, report, out, problems, figs) if report is not None else []
    stab = []
    if report is not None:
        stab = [st for st in (stability(run, report, out, problems, q) for q in SEQUENCES) if st]
        if not stab:
            stab = [st for st in (stability(run, report, out, problems),) if st]
    for st in stab:
        st.update(stability_text(st))
    meta = {"commit": commit(), "date": time.strftime("%Y-%m-%d"),
            "machine": machine_text((report or {}).get("machine") if report else None) or machine_text(_machine())}
    write_json(out / "gallery.json", {"meta": meta, "sections": secs, "figures": figs, "comparisons": cmps,
                                      "stability": stab, "notes": notes(figs)}, nd=3, indent=1)
    host = out.resolve().parent
    if (host / "results.json").exists():
        from bench import report as rep

        data = report if run is not None and host == run.resolve() and report is not None else \
            read_json(host / "results.json")
        page = rep.write_page(host, data)
        log(f"wrote {out / 'gallery.json'} and {page}: {len(figs)} figures, {len(cmps)} problems by "
            f"every solver" + (", stability frames" if stab else ""))
    else:
        log(f"wrote {out / 'gallery.json'}: {len(figs)} figures; the Gallery page shows them with a run "
            "(--run DIR, written into DIR/gallery)")
    return 1 if failed or not (figs or cmps) else 0


def _machine() -> dict:
    from bench.perf.runner import machine

    return machine()


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(prog="python -m bench.gallery", description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--run", help="output directory of a bench/run.py run with renderings (results.json): its "
                                  "problems drawn for every solver, its stability frames, and the figures whose "
                                  "problems it solved (bench/run.py --gallery)")
    ap.add_argument("--engine", help="the label-anything CLI binary (or a command): solves the figures whose "
                                     "problems the run did not solve (without it they are left out)")
    ap.add_argument("--problems", default=str(paths.PROBLEMS), help="built problems (default bench/out/problems)")
    ap.add_argument("--out", help="output directory (default <run>/gallery, else bench-report/gallery)")
    ap.add_argument("--warmup", type=int, default=3, help="warm-up solves before the reported one (default 3)")
    ap.add_argument("--timeout", type=float, default=600.0, help="seconds per solve")
    a = ap.parse_args(argv)
    if not a.run and not a.engine:
        ap.error("give --run (a run's directory), --engine (to solve the figures), or both")
    run = Path(a.run) if a.run else None
    out = Path(a.out) if a.out else (run / "gallery" if run is not None else paths.REPORT / "gallery")
    if run is not None and out.resolve() == run.resolve():
        ap.error("--out must not be the run directory")
    solve = engine_solve(a.engine, a.warmup, a.timeout) if a.engine else None
    return build(out, solve, Path(a.problems), run)


if __name__ == "__main__":
    raise SystemExit(main())
