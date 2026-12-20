# 06 — City POIs and street names on raster tiles

**What.** 375 named points of interest of Monaco, labeled with composite labels (a category
icon plus the name) over a raster street map; one config also names 138 streets along their
lines.

**Why.** Labeling over a busy raster background where nothing is known but the pixels:
raster obstacle modes `ink` and `saliency`, composite labels, pin marks with a tip, and line
anchors (spec §6.5a) among points.

**Data.** An OpenStreetMap extract of Monaco from planetiler's test resources (ODbL;
[LICENSE.md](LICENSE.md)). Substitution: instead of map tiles, the raster map is rendered
here (`osmmap.py`, with the PBF reader `bench/common/osmpbf.py`).

**Configs** (`build.py` describes them): `monaco-ink` (quick), `monaco-saliency`,
`monaco-pins-ink`, `monaco-streets-ink`.

**Run** (from the repository root): `python -m bench.scenarios fetch 06 && python -m
bench.scenarios build 06`, then `python bench/run.py --suite full --scenario 06`.
