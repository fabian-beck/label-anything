"""The Gallery page of the documentation (``docs/gallery.md``): pictures of Label Anything's results.

    python -m bench.gallery --engine rust/target/release/label-anything [--out bench-report/gallery]

The pictures (``SECTIONS``, in the order of the page) and the animations (``SEQUENCES``) are problems of scenario 13,
made for the page (``python -m bench.scenarios build 13``), and once more for a phone, which shows its own. Each is
solved by the engine with the problem's settings and drawn as a host would draw it, as one self-contained SVG: a
picture by ``bench/picture.py``, an animation by ``bench/motion.py``, which needs Node and the JavaScript packages
(``npm ci && npm run build``). Under each is, folded, the code that makes its problem (``bench/excerpt.py``).
``<out>/page.json`` holds the page's fragment (``bench/page.py``), which the documentation's hook puts into the page
when the site is built with the run directory (``bench-report/``).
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

from bench import excerpt, motion, page, picture  # noqa: E402
from bench.common import paths  # noqa: E402
from bench.common.jsonio import read_json, write_json  # noqa: E402
from bench.page import animation, code, esc, save_svg, shot, viewer_html  # noqa: E402
from bench.run import shifted_warm_start  # noqa: E402

SCENARIO = "13-gallery"
PLAYGROUND = "https://fabian-beck.github.io/label-anything/playground/"


@dataclass(frozen=True)
class Fig:
    """A problem, or a sequence of them, of scenario 13. The page shows the picture and its title, and on demand
    the code, so the title says what it is and what the labeling does there. ``look``: how it is drawn (``bench/picture.py``). ``live``: the
    scene of the playground that shows the same data, to which the card links. ``data``: what the code under the picture
    calls its lists of items (``bench/excerpt.py``)."""
    name: str
    title: str
    wide: bool = False
    look: str = ""
    live: str = ""
    data: tuple[str, ...] = ()


SECTIONS: tuple[tuple[str, tuple[Fig, ...]], ...] = (  # charts first, the kinds of data that need a base map later
    ("Charts", (
        Fig("bubbles", "Bubble chart: names inside, beside and on leaders", wide=True, data=("giants", "countries")),
        Fig("atlas", "Atlas of papers: topics inside their areas, titles beside their marks", wide=True, live="atlas",
            data=("topics", "papers")),
        Fig("line-ends", "Line ends: a column in the order of the lines", data=("sectors",)),
        Fig("slopes", "Slope chart: a column on either side", data=("ends",)),
        Fig("volcano", "Volcano plot: the outliers named, clear of the cloud", data=("genes",)),
        Fig("raster", "Chart image: names placed by its pixels", data=("classes",)),
        Fig("treemap", "Treemap: names and sizes in the cells that hold them", wide=True, data=("packages", "files")),
        Fig("phases", "Phase diagram of carbon dioxide: areas, curves and points named together", data=("phases", "curves", "points")),
        Fig("driving", "Connected scatterplot: every year clear of the line", data=("years",)),
    )),
    ("Photographs", (
        Fig("portrait", "Portrait: names in the margins", look="photo", data=("parts", "wrapped")),
        Fig("rocket", "Rocket: names in the margins, the picture left clear", look="photo",
            data=("wrapped", "parts")),
    )),
    ("Networks", (
        Fig("characters", "Characters of Les Misérables: every node named", wide=True, data=("characters",)),
        Fig("ties", "Strongest ties: names at nodes, numbers along edges", data=("characters", "ties")),
        Fig("imports", "Software library: only the most connected classes named", look="ranking", data=("classes",)),
    )),
    ("Maps", (
        Fig("europe", "Airports in and around Europe: busy cities first and in bold", wide=True, data=("cities",)),
        Fig("monaco", "Monaco: places, streets and the harbor", wide=True,
            data=("places", "wrapped", "harbors", "streets")),
        Fig("world", "Airports of the world: names move out of dense regions", wide=True, look="ranking",
            data=("cities",)),
        Fig("stars", "Star chart: bright stars and their constellations on a dark sky", wide=True, look="night",
            data=("stars", "constellations")),
    )),
    ("Priority", (
        Fig("ranking-strict", "Strict omission: smaller cities fill the gaps", look="ranking", data=("cities",)),
        Fig("ranking-prefix", "Prefix omission: only the top of the ranking", look="ranking", data=("cities",)),
    )),
)
SEQUENCES = (
    Fig("zoom", "Zooming a map: closer in, more cities get their names", wide=True, look="ranking", data=("cities",)),
    Fig("layout", "A layout taking shape: names travel with their nodes", data=("nodes",)),
    Fig("drag", "Dragging a node: the names around it make room", data=("nodes",)),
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


def card(images: str, title: str, wide: bool, anchor: str, source: str, live: str = "") -> str:
    link = f"<p><a href='{PLAYGROUND}#{esc(live)}'>Explore it in the playground</a></p>" if live else ""
    return (f"<article class='case{' wide' if wide else ''}' id='{esc(anchor)}'>{images}<div class='about'>"
            f"<h4>{esc(title)}</h4>{link}</div>{source}</article>")


def drawing(fig: Fig, files: dict[str, Path], solve, out: Path, suffix: str = "") -> tuple[dict, dict]:
    """The problem of a picture, and the picture: the problem solved and drawn over its background."""
    problem = read_json(files["problem"])
    svg = picture.picture_svg(problem, solve(problem), files.get("background_svg"), files.get("background_png"),
                              title=fig.title.split(":")[0], look=fig.look)
    return problem, save_svg(svg, problem, out, f"img/{fig.name}{suffix}.svg")


def figure(fig: Fig, files: dict[str, Path], solve, out: Path, phone: dict[str, Path] | None = None) -> str:
    """The card of a picture; ``phone``: the files of the one for a phone."""
    problem, img = drawing(fig, files, solve, out)
    small = drawing(fig, phone, solve, out, "-phone")[1] if phone else None
    return card(shot(img, fig.title, fig.title, cls="shot hero", phone=small), fig.title, fig.wide, fig.name,
                code(fig.name, {lang: excerpt.excerpt(problem, lang, fig.data)[0] for lang in excerpt.LANGUAGES}), fig.live)


def film(fig: Fig, manifest: Path, solve, out: Path, move, suffix: str = "") -> tuple[dict, dict, dict, float]:
    """A sequence, every frame solved with the previous result as warm start: its first problem, all of them drawn as
    one animation, one frame as a still image (for those who prefer no motion) and the time of that frame."""
    man = read_json(manifest)
    problems, results = [], []
    for f in man["frames"]:
        problem = read_json(manifest.parent / f["file"])
        if results:
            problem = {**problem, "warm_start": shifted_warm_start(problems[-1], results[-1], problem)}
        problems.append(problem)
        results.append(solve(problem))
    title, k = fig.title.split(":")[0], man["still"]
    svg = motion.motion_svg(man, manifest.parent, problems, results, title, fig.look, move)
    img = save_svg(svg, problems[0], out, f"img/{fig.name}{suffix}.svg")
    still = save_svg(picture.picture_svg(problems[k], results[k], title=title, look=fig.look), problems[k], out,
                     f"img/{fig.name}{suffix}-still.svg")
    return problems[0], img, still, man["frames"][k]["t"]


def sequence(fig: Fig, manifest: Path, solve, out: Path, move=motion.label_motion, phone: Path | None = None) -> str:
    """The card of a sequence; ``phone``: the manifest of the one for a phone."""
    problem, img, still, at = film(fig, manifest, solve, out, move)
    small = film(fig, phone, solve, out, move, "-phone")[1:3] if phone else (None, None)
    return card(animation(img, still, at, fig.title, fig.title, *small), fig.title, fig.wide, fig.name,
                code(fig.name, {"javascript": excerpt.motion_excerpt(problem, fig.data)}))


def problem_files(problems: Path) -> tuple[dict[str, dict[str, Path]], dict[str, Path]]:
    """The files of the pictures' problems and the manifests of the sequences, by name."""
    root = problems / SCENARIO
    man = read_json(root / "scenario.json")
    return ({c["name"]: {k: root / f for k, f in c["files"].items()} for c in man["configs"]},
            {s["name"]: root / s["manifest"] for s in man["sequences"]})


def build(out: Path, solve, problems: Path = paths.PROBLEMS, move=motion.label_motion,
          phone: Path | None = None) -> Path:
    """Draw every picture and animation into ``out`` and write its ``page.json``. ``phone``: the problems of the
    pictures for a phone; without them a phone shows the others, scaled down."""
    shutil.rmtree(out / "img", ignore_errors=True)
    files, manifests = problem_files(problems)
    small, small_manifests = problem_files(phone) if phone else ({}, {})
    groups = [(title, [figure(f, files[f.name], solve, out, small.get(f.name)) for f in figs]) for title, figs in SECTIONS]
    groups.append(("Motion", [sequence(f, manifests[f.name], solve, out, move, small_manifests.get(f.name))
                              for f in SEQUENCES]))
    html = "".join(f"<h2 class='grp'>{esc(title)}</h2><div class='cases large'>{''.join(cards)}</div>"
                   for title, cards in groups)
    return page.write_page(out, {"pictures": f"<div class='la-bench'>{html}{viewer_html()}</div>"})


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(prog="python -m bench.gallery", description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--engine", required=True, help="the label-anything CLI binary (or a command)")
    ap.add_argument("--problems", default=str(paths.PROBLEMS), help="built problems (default bench/out/problems)")
    ap.add_argument("--phone", default=str(paths.PHONE), help="built problems for a phone (default bench/out/phone)")
    ap.add_argument("--out", default=str(paths.REPORT / "gallery"), help="output directory")
    a = ap.parse_args(argv)
    print(f"wrote {build(Path(a.out), lambda p: engine_solve(a.engine, p), Path(a.problems), phone=Path(a.phone))}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
