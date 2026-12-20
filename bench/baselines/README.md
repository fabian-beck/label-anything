# Adapters of other labeling tools

An adapter translates a problem into a third-party tool's native input, runs the tool and
converts its output back into a `result.v1` document, so that the same evaluator and renderer
score every tool.

The adapters serve **the comparison** ([`bench/compare`](../compare/README.md)), whose problems
every tool here can express. They also accept the problems of the regression suite
(`bench/run.py --solver NAME`), whose features most tools lack and the adapters emulate. Every
emulation is written into the result's `warnings` (codes `baseline_emulation` /
`baseline_unsupported`); [Emulations at a glance](#emulations-at-a-glance) lists them.

| solver name | tool | pinned version | runs in | license | leaders | omits labels |
|---|---|---|---|---|---|---|
| `textalloc` | [textalloc](https://github.com/ckjellson/textalloc) `allocate` | 1.2.4 (matplotlib 3.11.2) | Python, in-process | MIT | connector lines | yes (`draw_all=False`) |
| `adjusttext` | [adjustText](https://github.com/Phlya/adjustText) `adjust_text` | 1.4.0 (matplotlib 3.11.2) | Python, in-process | MIT | arrows | never |
| `vega-label` | Vega's [`label` transform](https://vega.github.io/vega/docs/transforms/label/) (vega-label) | vega 6.4.0, vega-label 2.1.3, canvas 3.2.3 | Node ≥ 20, subprocess | BSD-3-Clause | none | yes (opacity 0) |
| `ggrepel` | [ggrepel](https://github.com/slowkow/ggrepel) `geom_text_repel` | ggrepel 0.9.5, ggplot2 3.4.4, R 4.3.3 | Rscript, subprocess | GPL-3 (tool only) | segments | yes (`max.overlaps`) |
| `d3fc` | [d3fc-label-layout](https://github.com/d3fc/d3fc/tree/master/packages/d3fc-label-layout) `layoutRemoveOverlaps(layoutGreedy())` | 7.0.4 (d3-array 3.2.4) | Node ≥ 20, subprocess | MIT | none | yes (hidden) |
| `echarts` | [Apache ECharts](https://echarts.apache.org/) scatter labels, `labelLayout.hideOverlap` | echarts 6.1.0 (zrender 6.1.0), server-side rendering | Node ≥ 20, subprocess | Apache-2.0 | none | yes (hidden) |
| `qgis` | [QGIS](https://qgis.org/)'s labeling engine (PAL), point labels in the cartographic mode | QGIS 3.34.4 (Ubuntu 24.04 packages, Qt 5.15.13) | PyQGIS (system Python 3.12), subprocess | GPL-2.0-or-later (tool only) | none | yes (unplaced) |
| `maplibre` | [MapLibre GL JS](https://maplibre.org/) symbol placement, `text-variable-anchor-offset` | maplibre-gl 6.23.0, playwright-core 1.63.0 (Chromium 158, headless shell) | Node ≥ 20 + headless Chromium, subprocess | BSD-3-Clause | none | yes (hidden) |

The built-in reference solvers `naive` and `greedy` are no adapters:
[`bench/README.md`](../README.md#reference-solvers) describes them.

The first four tools avoid obstacles; d3fc and ECharts — the label layouts of two widely used
chart libraries — avoid only other labels, which is how they are used. QGIS and MapLibre GL JS
are the labeling engines of a desktop GIS and of a web map library: both avoid obstacles (QGIS
natively, MapLibre as icons it collides with).

## Installation and use

```sh
bench/.venv/bin/pip install -r bench/requirements.txt -r bench/baselines/requirements.txt  # textalloc, adjustText
npm ci --prefix bench/baselines                       # vega-label (canvas: a prebuilt binary), d3fc, ECharts, MapLibre GL JS
npx --prefix bench/baselines playwright-core install --with-deps --only-shell chromium   # MapLibre's browser
sudo bench/baselines/install-r.sh                     # Ubuntu 24.04: R + r-cran-ggrepel/ggplot2/jsonlite, pinned
bench/baselines/install-r.sh --cran                   # elsewhere (R ≥ 4.1 installed): CRAN archive versions
sudo bench/baselines/install-qgis.sh                  # Ubuntu 24.04: QGIS 3.34.4 + PyQGIS, pinned (≈ 950 MB)
bench/.venv/bin/python -m bench.baselines --list      # which toolchains are present

bench/.venv/bin/python bench/run.py --solver textalloc --solver vega-label --scenario 05   # on the suite's problems
bench/.venv/bin/python -m bench.baselines ggrepel problem.json -o result.json            # one problem
```

[`bench/compare/README.md`](../compare/README.md) says how the comparison runs them.

Every version is pinned, in `requirements.txt`, `package-lock.json`, `install-r.sh` and
`install-qgis.sh`. `LA_QGIS_PYTHON` names a Python that imports QGIS 3.34, `LA_CHROMIUM`
another browser binary. The adapters record the versions that actually ran in
`stats.implementation`.

## What every adapter does the same way

`scene.py` resolves a problem once for every adapter: the labels in priority order with their
exact box (spec §5 measurement), every item's mark, and the obstacle classes the problem does
not `ignore` for labels. SVG backgrounds reach the tools as the scenario's `truth.json`
geometry, raster backgrounds as the spec §4.6 masks thresholded at 0.5 (emulations).
`results.py` turns a tool's output back into a result, including when a connector line counts
as a leader and when a box counts as an internal label. Each tool works in its own space,
mapped so that one tool unit is one canvas px; each adapter's module says how.

**The label box.** Every tool reserves exactly the problem's label box. The tools measure text
differently, so each adapter hands its tool the box instead of a font: matplotlib through
`mpl.fix_extent`, vega-label through `textMetrics.width`, ggrepel through `box.padding`, QGIS
through the font size and letter spacing, MapLibre as an inline image of the box.

**Priority.** Items are handed over in the evaluator's reference priority order
(`bench/eval/priority.py`), and results report it. `priority.budget.max_labels` is emulated by
handing over only the first *k* items.

**Soft classes.** The tools have no soft costs. A class the problem gives a cost is either
avoided like a hard one (`hard`) or left out (`ignore`), and which comes closer depends on the
problem. The suite's runner therefore solves a problem with soft classes both ways and keeps
the result under which the tool does better by its own numbers: more usable labels,
priority-weighted, then fewer conflicts, then `hard` (`bench/run.py --baseline-soft best`, the
default; `hard` or `ignore` force one way; a sequence keeps the way chosen on its first
frame). The result's warnings say which (`soft-classes`), and `results.json` keeps what both
gave (`baseline.soft_choice`). The comparison chooses neither: it shows both, each tool there
being two methods ([`bench/compare/README.md`](../compare/README.md#the-methods)). Tools told no
obstacles (d3fc, ECharts) run once.

**Not applicable.** A problem a tool cannot run at all is reported "n/a" with the reason, not
as an error.

Each section below lists the settings that differ from the tool's defaults and why. The
adapter's module docstring has the full translation.

## textalloc

`textalloc.allocate` (`textalloc_baseline.py`):

* `text_scatter_sizes` = mark radius + `placement.offset` and `min_distance` 0 (default 0.013
  of the axes): the 12 fixed candidates then touch the mark's offset ring.
* `margin` 0.5 px (default 0.008 of the axes): the margin also keeps a label off its own point,
  so a larger one would rule out every place next to the point.
* `avoid_label_lines_overlap` and `avoid_crossing_label_lines` on, since leaders through labels
  and leader crossings are hard in the problems; `draw_all=False`, so a label without a free
  candidate is unplaced.

Lines have no width in textalloc (emulation). Deterministic.

## adjustText

`adjust_text` on texts placed at their anchors (`adjusttext_baseline.py`):

* `iter_lim` 100 and `time_lim=None` instead of the default 1-second wall-clock limit, so that
  results do not depend on machine speed (adjustText stops early only when no overlap is left).
* `avoid_self`, `prevent_crossings` and `ensure_inside_axes` on.

Lines are sampled as points and rasters as cells, at the finest step at which an iteration
stays within `PAIR_LIMIT` comparisons. The cost grows with the square of labels and
obstacles, so large problems are **n/a**. A sequence gets one sampling step for all frames and
as many iterations per frame as `SEQ_BUDGET` allows; below 5 per frame it is n/a. adjustText
never omits labels.

## vega-label

Vega's `label` transform in a headless view (`vega_label.mjs`). `anchor` is the problem's
position order, not vega-label's own, as for QGIS and MapLibre; `offset` is
`placement.offset`. vega-label rasterizes the avoided marks and places a label only where it
covers no avoided pixel, so where every adjacent position touches an obstacle (dense raster
ink, scenario 06) it places few or no labels. No leaders. Deterministic.

## ggrepel

`ggrepel.R` builds one `geom_text_repel` layer and reads the repelled positions back from the
drawn grob tree (its header describes the method). Obstacles are rows with empty labels.

* `max.time` 60 s instead of 0.5 s, so that the iteration cap (`max.iter`, default 10,000)
  binds and results do not depend on machine speed; `seed = 1`.
* `box.padding`: the smallest value for which ggrepel's box contains the label box, since the
  padding also lies between a label and its own point.
* `point.padding` = `placement.offset`. `max.overlaps` (default 10) counts data points, so
  obstacles are sampled one smallest label height apart.

## d3fc

The strategy of d3fc's README, `layoutRemoveOverlaps(layoutGreedy().bounds(area))`
(`d3fc_layout.mjs`; it imports the package's ES sources, as the `main` bundle is not in the npm
tarball). Each label is its box grown by mark radius + `placement.offset`, d3fc's own way to
keep a label off its point. d3fc compares labels only: marks and obstacles are not avoided, and
the labels of large bubbles overlap much and are hidden first. Above 2,500 labels a problem is
**n/a** (removeOverlaps is cubic in dense problems). Deterministic.

## ECharts

Scatter labels with `labelLayout.hideOverlap`, rendered server-side (`echarts_layout.mjs`).
Every label gets one position, the first of the problem's order that ECharts has (top / right /
bottom / left), at `placement.offset`; `hideOverlap` hides a label that overlaps one already
shown, larger symbols first. ECharts compares labels only: marks and obstacles are not avoided,
and there are no alternatives and no leaders. Deterministic.

## QGIS

`qgis_layout.py` runs under the Python that has the `qgis` module (not `bench/.venv`) and
renders the map once, with point labels in QGIS's cartographic mode and the problem's position
order. The adapter relies on two behaviours of QGIS 3.34 that were measured, not taken from
QGIS's documentation:

* An obstacle is hard for a label when the label's priority divided by 5 is below the
  obstacle's factor. Priorities run linearly from 9.9 (first label) to 0 (last), and every
  obstacle has factor 2, so every obstacle is hard for every label.
* The cartographic mode moves a label above a point toward it by descent + 1 px and one below
  by a quarter of the ascent, and a marker's bounds are Qt's whole-pixel rectangle around it
  (`bounds_half`). Each label gets the distance at which its box keeps `placement.offset` above
  and below its mark; beside the mark it then keeps more.

QGIS avoids a point by its symbol's bounding box and a line by its geometry, not its stroke.
Deterministic.

## MapLibre GL JS

`maplibre_layout.mjs` builds the map in headless Chromium and reads the placed labels'
collision boxes once the map is idle. Each label's text is an inline image of its box.
`text-padding` and the marks' `icon-padding` are 0 instead of 2 px: with 2 px, every anchor at
the problem's distance would collide with the label's own mark. MapLibre collides only
symbols, so lines, areas and raster cells become sampled squares, and invisible squares cover
everything outside the label area (emulations). Deterministic.

## Timing

An adapter reports the time of the tool's own call as `stats.runtime_ms`: the layout call
between building the tool's input and reading its output (allocate, adjust_text, the label
transform, `grid.force()`, …), without starting Python, Node.js or R and without reading or
writing files. QGIS's time is one rendering job of the built map, MapLibre's the time from
`setData` to the map's `idle` event. The wall time of a solve also covers the adapter and, for
the tools that run as a subprocess, starting Node.js, R or PyQGIS.

With `repeat` set to N, the Node.js, R and PyQGIS scripts run one untimed warm-up followed by
N timed calls in the same process and report all N timings as `stats.runtime_runs`; the Python
tools are repeated by the caller. The comparison's protocol is in
[`bench/compare/README.md`](../compare/README.md#the-measures-and-the-time).

## Emulations at a glance

| problem feature | textalloc | adjustText | vega-label | ggrepel | QGIS | MapLibre |
|---|---|---|---|---|---|---|
| unlabeled points / circles | native (scatter + sizes) | native (boxes) | native (symbols) | native (empty-label rows) | native (markers; avoided by their box) | ≈ icons (collided by their box) |
| polylines | native, no width | ≈ sampled points | native (stroked paths) | ≈ sampled points | native, no width | ≈ sampled squares |
| rects / polygons | ≈ outlines (+ rect centres) | rects native, polygons ≈ outline points | native | ≈ sampled points | native (polygons avoided whole) | ≈ sampled squares |
| raster backgrounds | ≈ cells as points | ≈ cells as boxes | ≈ pixel-run paths | ≈ cell centres | ≈ pixel-run polygons | ≈ cells as squares |
| SVG backgrounds | ≈ truth geometry | ≈ truth geometry | ≈ truth geometry | ≈ truth geometry | ≈ truth geometry | ≈ truth geometry |
| soft costs (weights) | ≈ hard or left out | ≈ hard or left out | ≈ hard or left out | ≈ hard or left out | ≈ hard or left out | ≈ hard or left out |
| label area | native | native | native | native | native (map extent) | ≈ blocking icons outside it |
| area anchors, internal / boundary labels | ≈ pole as a point; n/a | same | same | same | same | same |
| line anchors (labels along a line) | ≈ the point halfway along the line, upright label | same | same | same | same | same |
| composite / icon labels | ≈ box size via measurement | same | same | ≈ padded text | ≈ text the size of the box | ≈ image of the box |
| leader styles, angles, ports | straight connectors | straight arrows | n/a (no leaders) | straight segments | n/a (no leaders) | n/a (no leaders) |
| warm start (sequences) | n/a: each frame from scratch | same | same | same | same | same |

d3fc and ECharts avoid no obstacles at all.

## Licenses

Benchmark tooling only; nothing here is distributed with Label Anything. The tools' own
licenses are in the table at the top; their dependencies: Python: matplotlib (PSF-style
matplotlib license) and its dependencies BSD / MIT / Apache-2.0 / MPL-2.0 (`requirements.txt`).
npm (129 packages in `package-lock.json`): canvas MIT, zrender Apache-2.0, playwright-core
Apache-2.0, the rest MIT / ISC / BSD-2-Clause / BSD-3-Clause / Apache-2.0 / Unlicense / 0BSD
and dual licenses among these; the Chromium headless shell playwright-core downloads
BSD-3-Clause with its third-party licenses. R: R GPL-2 | GPL-3, ggplot2 MIT, jsonlite MIT.
Qt LGPL-3 (Ubuntu packages, run as a separate process).
