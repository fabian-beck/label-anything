"""The Gallery page of the documentation (``docs/gallery.md``): pictures of Label Anything's results.

    python -m bench.gallery --engine rust/target/release/label-anything [--out bench-report/gallery]

The pictures (``SECTIONS``, in the order of the page) and the animations (``SEQUENCES``: the first, the middle and
the last frame) are problems of scenario 13, made for the page (``python -m bench.scenarios build 13``). Each is
solved by the engine with the problem's settings and drawn by ``bench/picture.py`` as a host would draw it, as one
self-contained SVG. ``<out>/page.json`` holds the page's fragment (``bench/page.py``), which the documentation's
hook puts into the page when the site is built with the run directory (``bench-report/``).
"""
from __future__ import annotations

import argparse
import shlex
import shutil
import subprocess
import sys
import tempfile
from dataclasses import dataclass
from pathlib import Path

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from bench import page, picture  # noqa: E402
from bench.common import paths  # noqa: E402
from bench.common.jsonio import read_json, write_json  # noqa: E402
from bench.page import esc, save_svg, shot, viewer_html  # noqa: E402
from bench.run import shifted_warm_start  # noqa: E402

SCENARIO = "13-gallery"
PLAYGROUND = "https://fabian-beck.github.io/label-anything/playground/"


@dataclass(frozen=True)
class Fig:
    """A problem, or a sequence of them, of scenario 13. The page shows the picture and its title alone, so the
    title says what it is and what the labeling does there. ``look``: how it is drawn (``bench/picture.py``). ``live``: the
    scene of the playground that shows the same data, to which the card links."""
    name: str
    title: str
    wide: bool = False
    look: str = ""
    live: str = ""


SECTIONS: tuple[tuple[str, tuple[Fig, ...]], ...] = (  # charts first, the kinds of data that need a base map later
    ("Charts", (
        Fig("bubbles", "Bubble chart: names inside, beside and on leaders", wide=True),
        Fig("atlas", "Atlas of papers: topics inside their areas, titles beside their marks", wide=True, live="atlas"),
        Fig("line-ends", "Line ends: a column in the order of the lines"),
        Fig("slopes", "Slope chart: a column on either side"),
        Fig("volcano", "Volcano plot: the outliers named, clear of the cloud"),
        Fig("raster", "Chart image: names placed by its pixels"),
        Fig("treemap", "Treemap: names and sizes in the cells that hold them", wide=True),
        Fig("phases", "Phase diagram: areas, curves and points named together"),
        Fig("driving", "Connected scatterplot: every year clear of the line"),
    )),
    ("Photographs", (
        Fig("portrait", "Portrait: names in the margins", look="photo"),
        Fig("rocket", "Rocket: names in the margins, the picture left clear", look="photo"),
    )),
    ("Networks", (
        Fig("characters", "Characters of Les Misérables: every node named", wide=True),
        Fig("ties", "Strongest ties: names at nodes, numbers along edges"),
        Fig("imports", "Software library: only the most connected classes named", look="ranking"),
    )),
    ("Maps", (
        Fig("europe", "Airports of Europe: busy cities first and in bold", wide=True),
        Fig("monaco", "Monaco: places, streets and the harbour", wide=True),
        Fig("world", "Airports of the world: names move out of dense regions", wide=True, look="ranking"),
        Fig("stars", "Star chart: bright stars and their constellations on a dark sky", wide=True, look="night"),
    )),
    ("Priority", (
        Fig("ranking-strict", "Strict omission: smaller cities fill the gaps", look="ranking"),
        Fig("ranking-prefix", "Prefix omission: only the top of the ranking", look="ranking"),
    )),
)
SEQUENCES = (
    Fig("zoom", "Zooming into a map: more cities get their names", look="ranking"),
    Fig("layout", "A layout taking shape: names travel with their nodes"),
    Fig("drag", "Dragging a node: the names around it make room"),
)


def engine_solve(engine: str, problem: dict) -> dict:
    """``ENGINE place`` (``engine`` may be a command with arguments) without a clock: the pictures depend on the
    problems and the engine alone."""
    with tempfile.TemporaryDirectory(prefix="la-gallery-") as tmp:
        src, res = Path(tmp) / "problem.json", Path(tmp) / "result.json"
        write_json(src, problem)
        r = subprocess.run([*shlex.split(engine), "place", str(src), "-o", str(res), "--no-clock"],
                           capture_output=True, text=True)
        if r.returncode != 0:
            raise RuntimeError(f"exit code {r.returncode}: {r.stderr.strip()[-500:]}")
        return read_json(res)


def card(images: str, title: str, wide: bool, anchor: str, live: str = "") -> str:
    link = f"<p><a href='{PLAYGROUND}#{esc(live)}'>Explore it in the playground</a></p>" if live else ""
    return (f"<article class='case{' wide' if wide else ''}' id='{esc(anchor)}'>{images}<div class='about'>"
            f"<h4>{esc(title)}</h4>{link}</div></article>")


def figure(fig: Fig, files: dict[str, Path], solve, out: Path) -> str:
    """The card of a picture: its problem solved and drawn over its background."""
    problem = read_json(files["problem"])
    svg = picture.picture_svg(problem, solve(problem), files.get("background_svg"), files.get("background_png"),
                              title=fig.title.split(":")[0], look=fig.look)
    img = save_svg(svg, problem, out, f"img/{fig.name}.svg")
    return card(shot(img, fig.title, fig.title, cls="shot hero"), fig.title, fig.wide, fig.name, fig.live)


def sequence(fig: Fig, manifest: Path, solve, out: Path) -> str:
    """The card of a sequence: three of its frames, each frame solved with the previous result as warm start."""
    frames = [read_json(manifest.parent / f["file"]) for f in read_json(manifest)["frames"]]
    n, last, shots = len(frames), None, []
    for k, problem in enumerate(frames):
        if last is not None:
            problem = {**problem, "warm_start": shifted_warm_start(*last, problem)}
        result = solve(problem)
        last = (problem, result)
        if k in (0, n // 2, n - 1):
            svg = picture.picture_svg(problem, result, title=f"Frame {k + 1}", look=fig.look)
            img = save_svg(svg, problem, out, f"img/{fig.name}/frame{k:03d}.svg")
            of = f"frame {k + 1} of {n}"
            shots.append(shot(img, f"{fig.title.split(':')[0]}, {of}", f"{fig.title} · {of}"))
    return card(f"<div class='frames hero' data-group='{esc(fig.name)}'>{''.join(shots)}</div>", fig.title, True,
                fig.name)


def build(out: Path, solve, problems: Path = paths.PROBLEMS) -> Path:
    """Draw every picture into ``out`` and write its ``page.json``."""
    shutil.rmtree(out / "img", ignore_errors=True)
    root = problems / SCENARIO
    man = read_json(root / "scenario.json")
    files = {c["name"]: {k: root / f for k, f in c["files"].items()} for c in man["configs"]}
    manifests = {s["name"]: root / s["manifest"] for s in man["sequences"]}
    groups = [(title, [figure(f, files[f.name], solve, out) for f in figs]) for title, figs in SECTIONS]
    groups.append(("Motion", [sequence(f, manifests[f.name], solve, out) for f in SEQUENCES]))
    html = "".join(f"<h2 class='grp'>{esc(title)}</h2><div class='cases large'>{''.join(cards)}</div>"
                   for title, cards in groups)
    return page.write_page(out, {"pictures": f"<div class='la-bench'>{html}{viewer_html()}</div>"})


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(prog="python -m bench.gallery", description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--engine", required=True, help="the label-anything CLI binary (or a command)")
    ap.add_argument("--problems", default=str(paths.PROBLEMS), help="built problems (default bench/out/problems)")
    ap.add_argument("--out", default=str(paths.REPORT / "gallery"), help="output directory")
    a = ap.parse_args(argv)
    print(f"wrote {build(Path(a.out), lambda p: engine_solve(a.engine, p), Path(a.problems))}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
