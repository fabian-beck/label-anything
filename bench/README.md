# Label Anything — comparison and regression suite

`bench/` holds two things that share an evaluator, a renderer and the tool adapters:

* **The comparison** ([`compare/`](compare/README.md)): Label Anything and eight widely used
  labeling tools on thirteen problems that all of them can solve, every tool at its defaults.
  It is what the documentation's Comparison page shows, and it is described in its own
  README.
* **The regression suite** (everything else, this README): eleven scenarios built from
  real, openly licensed data (one of them synthetic-from-real, one a synthetic camera path
  over real data) that exercise every feature of Label Anything, an
  implementation-independent evaluator, one renderer for every implementation, and a
  runner that produces `bench-report/` with the release gates, the parity of the
  implementations and the performance targets. The documentation's Test suite page shows
  a run. It tests Label Anything against its own previous releases, not against other
  tools.

Everything here depends only on the JSON formats
(`spec/schema/problem.v1.json`, `spec/schema/result.v1.json`) and on `spec/` itself, never
on an engine implementation.

```
bench/
  common/          shared library: sources + fetch, spec options, text measurement, geometry,
                   problem model, raster modes, scene/SVG builder, deterministic JSON
  scenarios/NN-*/  fetch.py, build.py, README.md, LICENSE.md (+ data helpers, polygons.json)
  eval/            evaluator package + CLI (python -m bench.eval) + tests/
  solvers/         built-in reference solvers: naive, greedy
  baselines/       adapters of the benchmark's tools: textalloc, adjustText, vega-label, ggrepel,
                   d3fc, ECharts (pinned toolchains, README.md with methods and emulations, tests/)
  compare/         the benchmark: its problems, runner and page (README.md, tests/)
  perf/            performance targets: problem generator + timing (python -m bench.perf)
  render.py        problem + result (+ background) -> SVG / PNG
  run.py           runner -> bench-report/results.json + page.json
  report.py        the analyses of a run: table colours, runtime plots, diff, parity
  gallery.py       every result of a run as a vector drawing, the figures' captions
  page.py          the run on the documentation's Test suite page: page.json (page_assets/: its style and script)
  gates.py         release gates (python -m bench.gates); gates-allow.json = ADR-backed exceptions
  tests/           tests of the analyses, the page, the gallery, gates, perf generator and runner
  Dockerfile       one image with every toolchain (docker-run.sh is its entrypoint)
  validate_problems.py
  requirements.txt
  data/            fetched third-party data (gitignored, never committed)
  out/problems/    generated problems, truths, backgrounds (gitignored, reproducible)
  out/compare/     the benchmark's problems (gitignored, reproducible)
  out/perf/        generated performance-target problems (gitignored, reproducible)
```

## Quick start

```sh
python3 -m venv bench/.venv && bench/.venv/bin/pip install -r bench/requirements.txt
bench/.venv/bin/python -m bench.scenarios fetch          # download + verify SHA-256 (≈ 85 MB)
bench/.venv/bin/python -m bench.scenarios build          # write bench/out/problems/ (a few minutes, see below)
bench/.venv/bin/python bench/validate_problems.py       # JSON Schema 2020-12 + size budgets
bench/.venv/bin/python bench/run.py --suite quick       # naive + greedy -> bench-report/
mkdocs serve                                             # the run on the documentation's Test suite page
bench/.venv/bin/python -m pytest bench/eval/tests bench/tests   # tests
# the benchmark against other labeling tools: bench/compare/README.md
```

Run from the repository root. Single scenarios: `python -m bench.scenarios build 05` (or
`python bench/scenarios/05-airports/build.py`). Requirements: Python 3.13 and the pinned
packages; scenario 01 also needs a JDK ≥ 11 (`java` on PATH) to run `CkLite.java`.
Building takes a few minutes the first time, ≈ 2 of them for
the Cora force layout of scenario 07, cached in `bench/data/` (later builds: under a
minute).

**Engine runs.** Build the Rust CLI (`cargo build --release --manifest-path
rust/Cargo.toml -p label-anything-cli`) and the TypeScript packages (`npm run build`,
which includes the `label-anything-ts` CLI) and pass them as solvers; `--engine` adds the
Rust CLI as `rust` together with its debug overlay, `--ts` and `--wasm` add the TypeScript
engine and the WebAssembly build (`npm run build:wasm -w @label-anything/wasm`) through the
TypeScript CLI. All three are timed in steady state, as a host application that solves
repeatedly sees them: `--warmup` solves (default 3) in the same process precede every timed
solve (a fresh process would also time loading fonts, first-touch memory and, for
JavaScript, compiling the engine); their wall time is that of a fresh process solving once
(`--warmup 0`, as many runs), what a host waits for one call, like the tools that run as
subprocesses; `--references` adds the reference solvers `naive` and `greedy`:

```sh
bench/.venv/bin/python bench/run.py --suite quick --engine rust/target/release/label-anything \
    --references --gallery --perf                       # Rust + naive, greedy + gallery + performance targets
bench/.venv/bin/python bench/run.py --suite quick --engine rust/target/release/label-anything \
    --ts --wasm --perf                                  # all three implementations
bench/.venv/bin/python bench/run.py --suite full \
    --solver naive --solver greedy \
    --solver 'rust=rust/target/release/label-anything place {problem} -o {result}' \
    --solver 'ts=node ts/packages/cli/dist/main.js place {problem} -o {result}'
rust/target/release/label-anything bench --references --gallery --perf -o bench-report  # the same via the CLI
```

`label-anything bench [--suite quick|full] [--references] [--gallery] [--perf] [--gate] [--previous P]
[--runs N] [-o DIR] [-- ARGS]` runs `bench/run.py` with the binary itself as the `rust` solver,
using `bench/.venv`'s interpreter when present (or `$LA_BENCH_PYTHON`); arguments after `--` are
passed on unchanged.

**Evaluate one result.** `python -m bench.eval problem.json result.json [--truth t.json]
[--summary] [-o metrics.json]` (the truth defaults to `<problem>.truth.json`).
Sequences: `python -m bench.eval sequence <sequence.json> --results <dir-with-frame-results>`.

**Render one result.** `python bench/render.py problem.json result.json -o out.svg --png out.png`
(the PNG uses `<problem>.bg.png` as background when present; `--font-href` embeds an
`@font-face` URL for Noto Sans in the SVG; `--standalone` makes `-o` a self-contained SVG as in
the gallery, with `<problem>.bg.svg` inlined when the problem has no background of its own;
`--violations [--truth truth.json]` marks the violations the evaluator counts, as on the documentation's pages).

## Output layout

```
bench/out/problems/<scenario>/<config>.json          problem (validates against problem.v1.json)
bench/out/problems/<scenario>/<config>.truth.json    exact geometry of every obstacle class
bench/out/problems/<scenario>/<config>.bg.svg|.png   background for rendering
bench/out/problems/<scenario>/scenario.json          manifest: configs (quick flag, size, files), sources
bench/out/problems/11-stability/<seq>/f000….json + sequence.json
bench/out/perf/scatter-200.json, scatter-2000.json, raster-2048.json   performance-target problems
bench-report/results.json, page.json, fonts/…, results/<solver>/…, metrics/<solver>/…, img/<solver>/…,
             overlay/<solver>/… (engine debug overlays)
bench-report/gallery/gallery.json, img/*.svg, img/cmp/<solver>/*.svg    the vector drawings and captions (--gallery)
```

**truth.json** (every config; `bench/common/truth.py`) — `{"version": 1, "canvas": [W, H],
"classes": {<class>: {"circles": [[x, y, r]], "rects": [[x, y, w, h]],
"polylines": [{"points": [[x, y], …], "width": w}], "polygons": [{"rings": [[[x, y], …], …],
"fill_rule": "evenodd"}]}}, "rasters": [{"index", "mode", "class", "scale", "offset"}],
"includes_problem_vectors": true}` in canvas px. Background geometry is emitted by the same
drawing list that produced the SVG (`bench/common/scene.py`): fills → polygons/circles/rects,
strokes → polylines with the stroke width, text → its bounding box measured with the bundled
font. The problem's `obstacles.vector` layers are added mapped through `transform`/`y_axis`
(positioned shapes as polygons). Raster classes cannot be listed as geometry: `rasters` says
which raster source yields which class, and the evaluator derives the mask per pixel with
the definitions of spec §4.6. Item marks are defined by the problem's anchors (spec §3.2).

## Scenarios

| # | scenario | configs (quick first) | data | synthetic? |
|---|---|---|---|---|
| 01 | software metrics outliers | `cbo-rfc-10-none`, `cbo-rfc-30-vector`, `cbo-rfc-100-svg`, `wmc-loc-30-raster` | React Native 0.63.5 Android Java sources (1,206 classes), CK-style metrics | no |
| 02 | volcano plot | `top20-vector`, `top50-svg`, `top30-transform`, `nfcore-top20-vector` | Galaxy volcanoplot table (16,406 genes); nf-core DESeq2 results | no |
| 03 | Gapminder bubbles | `y2005-vector`, `y2005-svg`, `y1955-all-vector` | vega-datasets gapminder.json | no |
| 05 | airports on an SVG world map | `world-iata-300-none`, `europe-names-400-svg`, `europe-hubs-svg`, `world-hubs-100-svg` | OpenFlights airports/routes, Natural Earth countries | no |
| 06 | city POIs and street names on raster tiles | `monaco-ink`, `monaco-saliency`, `monaco-pins-ink`, `monaco-streets-ink` (138 streets as line anchors) | OpenStreetMap extract of Monaco, map rendered here | no (rendered tiles) |
| 07 | node-link | `lesmis-circles`, `lesmis-edges` (72 labeled edges as line anchors), `lesmis-shapes`, `lesmis-force`, `flare-imports`, `cora-circles` | Les Misérables and Flare's imports (vega-datasets), Cora citation network | no |
| 08 | technical / anatomical illustration | `astronaut-boundary`, `retina-boundary`, `rocket-distant` | scikit-image sample photos + hand-made CC0 polygons | no |
| 09 | line chart end labels | `unemployment-14-vector`, `stocks-5-svg`, `life-62-boundary` | vega-datasets unemployment, stocks, gapminder | no |
| 10 | stress / scale | `n00200` … `n20000` (7 sizes) | scenario 05 at 10× density (jittered copies) | **yes** |
| 11 | interactive stability | sequences `zoom-pan-1000` (quick), `zoom-pan-3000` (30 frames each), `force-lesmis` (quick, 61 frames), `drag-lesmis` (quick, 41 frames) | scenarios 05 and 07 | camera path and force simulation only |
| 12 | priority showcase | `metrics-attr-strict` (quick) + 17 more `<dataset>-<type>-<mode>` (types attr, outlier, coverage; modes strict, prefix, weighted), `europe-attr-strict`, `europe-attr-prefix` | scenarios 01 and 05 | no |

220 problems in the full suite (incl. 162 sequence frames), all valid against the schema,
each under 5 MB; the quick suite (11 configs + the three quick sequences, 132 frames) is ≈ 7.3 MB.
Every scenario directory documents what and why, the configs and the rendering recipe
(`README.md`) and the data licenses (`LICENSE.md`).

### Substitutions, emulations and synthetic data

* **01 — CK.** CK's jar-with-dependencies is not published on Maven Central and its
  Eclipse-JDT dependency closure cannot be fetched reliably (Central is rate-limited from
  the build environment). `CkLite.java` implements CK's definitions of CBO, RFC, WMC, LOC,
  NOM and NOF on the JDK's own javac syntax tree (no type attribution; documented in the
  file). Java sources come from the `react-native` npm tarball.
* **02 — DE table.** Two MIT-licensed tables on raw GitHub (Galaxy tools-iuc test data;
  nf-core test-datasets).
* **06 — tiles.** Tile servers are blocked, so the raster map is rendered locally from an
  OSM extract (planetiler's Monaco test resource) with our own PBF reader and style.
* **07 — citation network.** Cora (LINQS selection, distributed in the MIT-licensed
  `tkipf/pygcn` repository); paper titles are not part of that copy, so labels are the
  paper ids (with the last four digits as an `alternatives` fallback).
* **10, 11 — synthetic.** Scenario 10 jitters copies of real airports (σ = 0.6°, seed 10)
  to reach 10× density and 20,000 anchors; scenario 11 is a synthetic camera path over
  real data and a force simulation of a real graph (`bench/common/forcesim.py`).
* **Everywhere — SVG `ignore`.** Elements that must not interact with labels are mapped
  to the class `background` with `avoid.label/leader.background = "ignore"`.

## Data sources and licenses

All downloads are pinned (commit-hash raw GitHub URLs, exact package versions) and
verified by SHA-256 (`bench/common/sources.py`); nothing is committed. Status: all 16
checksums verified on 2026-12-20 (the scikit-image sdist also matches PyPI's published
digest).

| source id | pinned location | SHA-256 | license | attribution |
|---|---|---|---|---|
| `react-native-0.63.5` | npm `react-native-0.63.5.tgz` | `4100debc…fd631eee` | MIT | React Native, © Facebook, Inc. and its affiliates |
| `galaxy-volcano-input` | `galaxyproject/tools-iuc@3b052d86` `tools/volcanoplot/test-data/input.tab` | `d80359b0…a16156a7` | MIT | Galaxy IUC; "Getting Genetics Done" (S. Turner) |
| `nfcore-srp254919-deseq2`, `-genemeta` | `nf-core/test-datasets@618f1541` `data/genomics/mus_musculus/rnaseq_expression/` | `4e62f213…76d8beae`, `adc433f0…b58a06b3` | MIT (SRA data unrestricted) | nf-core; SRA study SRP254919 |
| `vega-datasets-3.2.1` | npm `vega-datasets-3.2.1.tgz` | `6f72fda4…881cc5a3` | BSD-3-Clause package; gapminder CC BY 4.0, BLS data public domain | vega-datasets; Gapminder Foundation; U.S. BLS; D. E. Knuth (SGB) |
| `openflights-airports`, `-routes` | `jpatokal/openflights@56a3cce4` `data/` | `9387cdb3…d9ff59f9`, `bd373706…735f2390` | ODbL 1.0 / DbCL 1.0 | "Contains information from OpenFlights.org (ODbL)" |
| `ne-50m-countries` | `nvkelso/natural-earth-vector@ca96624a` `geojson/ne_50m_admin_0_countries.geojson` | `3e458fc0…a2b7fdeb` | public domain | "Made with Natural Earth" |
| `osm-monaco` | `onthegomap/planetiler@7a5e0c59` `planetiler-core/src/test/resources/monaco-latest.osm.pbf` | `a3fa87c1…7e88c9be` | ODbL 1.0 | "© OpenStreetMap contributors" |
| `cora-cites`, `cora-content` | `tkipf/pygcn@1600b5b7` `data/cora/` | `ec1a3723…42d5945e`, `b8ebed0f…46e9c8ee` | repository MIT; data: research use, no explicit license (not redistributed) | McCallum et al. 2000; Sen et al. 2008 |
| `bls-employment-us`, `bls-cpi-us` (comparison only) | `datasets/employment-us@7fe6d364` `data/aat1.csv`, `datasets/cpi-us@a3be3924` `data/cpiai.csv` | `33f6a6cd…d8010dad`, `de4082fe…d1cc48bb` | US public domain; ODC PDDL 1.0 | U.S. Bureau of Labor Statistics (CPS table A-1, CPI-U) |
| `scikit-image-0.26.0-sdist` | PyPI `scikit_image-0.26.0.tar.gz` | `f5f970ab…e59199fa` | BSD-3-Clause; images: NASA/SpaceX public domain, retina CC0 | NASA; SpaceX; M. Häggström |

Benchmark tooling dependencies (`requirements.txt`, transitive ones included) are BSD-3-Clause,
BSD-2-Clause, MIT, MIT-CMU or Apache-2.0 OR BSD-2-Clause.

## Evaluator metrics

`bench/eval/` (`evaluate(problem, result, truth)`, CLI `python -m bench.eval`). All
geometry is canvas px; tolerance **t = 0.5 px**: a box violates something only if the box
shrunk by t on every side still intersects it (label–label: overlap > t in both axes).
A **turned label** (`rotation`: the name of an area or of a line along it, spec §6.5, §6.5a)
is the box it is drawn as: every test turns what it tests back about the box's center into
the frame where the label is upright — marks, other labels, the primitives of a class,
leaders — and reads a raster class under the turned box in cells of at most 1 px. Its
bounding box stands for it only in the spatial queries, the canvas edge (exact for a
rectangle), the contrast measure and the label boxes the removal test keeps clear of.
Hard/soft/ignore come from the effective options (defaults.md ← preset ← problem).

| group | metric | definition |
|---|---|---|
| placement | `placed_rate` | placed / items |
| | `placed_weighted` | Σ_placed g(rank) / Σ_all g(rank), g(r) = 1/log2(r + 2); rank = the result's `priority.rank`, else the reference priority order (input order without priorities) |
| | `required_placed` | every `required` item is placed |
| hard | `hard.total` and breakdown | `label_label` (pairs), `label_item` (label vs another item's true mark, `items` hard; the marks of items of lower key follow `avoid.label.lower_items` where given), `label_lower` (a placed item whose mark a label of higher key covers, with `avoid.label.lower_items` given and not hard, spec §4.4), `own_mark` (external label vs own mark: `hard` = intersects, `partial:f` = covers > f + 0.01 of the mark; a label beside its line, side `top` or `bottom`, on the line's stroke), `internal_outside` (internal label not inside its shape; the label of a line anchor along its line: farther from the line's stroke than `placement.offset` plus its height), `class:<k>` (hard vector classes from the problem and truth.json; raster classes: integral of the §4.6 pixel mask over the shrunk box > 0), `canvas_edge` (outside the canvas/region minus padding, unless `allow_outside`; in a window, `canvas.overscan`: outside the region alone), `leader_leader` (proper crossings, contacts within t of an endpoint ignored), `leader_near` (leaders of two labels closer than the larger `leaders.clearance` − t without crossing, the start-start approach of neighbouring marks exempt, spec §7), `leader_angle` (distant leaders starting within 1 em that diverge by less than `leaders.min_angle_between`), `leader_label` (leader or underline through the text of another label: the convex hull of its glyph cells as the engine outlines text, spec §7, in bundled Noto Sans at the reported size, line starts and baselines; of a label without text, its box), `leader_own_label` (leader enters its own label's box; last segment exempt for `port: baseline`), `leader_item` (a leader within `leaders.clearance` − t of another item's mark, marks of its group and marks covering its anchor exempt) / `leader_class:<k>` (when hard for leaders), `leader_canvas` (a leader leaves the canvas; not in a window) |
| | `hard.conflicts`, `hard.spacing` | the hard violations split into **conflicts** — geometric overlaps every labeler must avoid: labels over labels, marks, hard classes or the canvas edge, crossing leaders, leaders through the text of a label (`leader_label`; through its own, `leader_own_label`) — and **spacing** rules of the engine: `leader_near`, `leader_angle`, `leader_item` (a leader that passes a mark or runs through it still ends at its own) and the `leader_own_label` cases whose leader enters its own label's box but not its text |
| usable labels | `usable.{count,rate,weighted,prefix,in_conflict}` | the labels a host keeps by dropping conflicts in priority order: a label in a conflict of its own (over a mark, a hard class or the canvas edge; its leader through a hard class or its own text, or off the canvas) is dropped, and of two conflicting labels (overlap, crossing leaders, a leader through the other's text, a label over the mark of a placed item) the more important one stays; `weighted` as `placed_weighted`; `prefix`: the items of the total order with a usable label before the first without (the measure of `prefix` omission); equals placed for a result without conflicts. Compares tools that never omit a label (adjustText) with tools that do |
| | `outcome.{readable,ambiguous,conflict,omitted}` | what becomes of each item's label for a reader, every item in exactly one: `ambiguous`: placed, without a conflict of its own, and nearer to another labeled point (an item's mark) than to its own, so that it reads as that point's (an unlabeled point has no label to be mistaken for; `clarity` below counts it as a competitor too); `readable`: as `usable.count` when the ambiguous labels are dropped first, so that none of them costs another label its place; `conflict`: the other placed labels; `omitted`: not placed. The measures of the benchmark against other tools |
| spread | `spread.{regions,labeled,region_coverage}` | of the populated regions (cells of 8 em of the default font holding an item's reference point), the share with at least one label: whether labels spread over the data or crowd where it is sparse (even distribution; Imhof 1975) |
| soft coverage | `coverage.<class>.{mean,max,touching}` | covered px² / label px² per placed label (union area: exact clipping for one primitive, 1/8 px point sampling otherwise, ≤ 6 thin strokes: clipped length × width; raster classes: integral of the value map), averaged; also `items` (other marks) and `labels` (other labels); classes ignored for labels are skipped |
| | `coverage.<class>.{area,covered_area}` | only with `evaluate(..., obstacle_cover=True)` (the benchmark against other tools): how much of a vector class lies under the placed labels, seen from the class rather than from the labels, in px². `area`: the area of the class's primitives, each on its own (a closed shape's area; a stroke's length × width); `covered_area`: the part of it under the union of what the labels draw, exact by clipping: each label's outline (`Placed.outline`, the convex hull of its text's ink, turned with the label), so an empty corner of a box covers nothing |
| leaders | `crossings`, `label_intersections`, `length_mean_em`, `length_max_em`, `bends_mean`, `rate`, `stubs`, `stub_rate` | pairs of crossing leaders (always counted), leader–other-label pairs through the text (always counted), polyline length / label font size, points − 2; stubs: labels whose leader is marked `stub` (placement.stubs) |
| visual (`bench/eval/visual.py`) | `leader_length.{p50_em,p90_em,max_em,max_diag,long,far}` | leader length / font size; `far` = longer than 25 % of the canvas diagonal (with `far_boundary`: those of boundary labels); `long` = longer than 10 em |
| | `near_crossings.{count,min_px,parallel}` | label pairs whose leaders come closer than 4 px without crossing (the start-start approach of neighbouring marks exempt): they read as crossing; `parallel` = distant leaders starting within 1 em that diverge by less than 10° |
| | `leader_marks.{touches,leaders_touching}`, `.classes.<k>.{points,lines,areas,leaders}` | leader–mark pairs passing within 1.5 px (half stroke + 1 px) of another item's mark (exemptions as `leader_item`); per vector class the primitives leaders pass that close (the first 3 px of a leader skipped: lines ending at the own mark) |
| | `labels_over.<k>.{points_hidden,lines_hidden,areas_hidden,lines_em}` | soft vector classes under placed labels: primitives touched (circles = points, polylines = lines, the rest = areas) and polyline length inside labels / font size |
| | `contrast.{labels,border,rate}` | with raster sources: labels across a contrast border, whose backdrop luma (Rec. 709 of the rasters in order over `canvas.background`, at each canvas pixel centre in the box) spreads by ≥ 0.5 between its 10th and 90th percentile, e.g. half on black and half on white; internal labels of point items skipped; `null` without rasters |
| ambiguity | `ambiguity.rate` | fraction of placed labels whose nearest item shape is not their own: signed distance from the label box (min over box points; ≤ 0 when overlapping); leadered labels: distance from the leader's first point to the outlines (a leader ending at a mark that lies on a larger one ends at the smaller one's outline) |
| association (`bench/eval/association.py`) | `clarity.{misattributed,unclear,weak}` (and `_rate`, `by_item`, `by_background`), `clarity.margin_p10_em`, `margin_p50_em` | how clearly a label says whose it is. **Data points** are the marks of point items and the circles of every vector class labels do not ignore (a circle within 0.5 px of an item's point is that item's mark). For a label without a leader (internal labels skipped), margin m = d(other point, box) − d(own shape, box), signed distances, over the points not its own nor of its group: `misattributed` m < 0, `unclear` m < 0.2 em (the label margin), `weak` m < 0.5 em, each threshold capped by the distance between the two points (points closer than 0.5 px are one spot: the label names it; as the engine's rule, spec §4.4); rates of all placed labels; `by_item`/`by_background`: whether a labelled or unlabelled item's mark or only background circles made it unclear; a point inside the label box is left out, not a competitor, while one partly under its edge competes; quantiles of the per-label margin in em (capped at 2 em) |
| | `clarity.leadered_unclear` (and `_rate`) | labels with a leader whose box another data point comes nearer than 0.2 em: the leader says whose it is, its position says another point's |
| | `points.{total,covered,rate,hidden,items_covered,background_covered,labels_covering,labels_covering_rate}` | data points (as above) that a label other than their own overlaps (its outline, the convex hull of its text's ink, shrunk by t: an empty corner of the box hides nothing), whatever the avoidance settings: a covered point is hidden from the reader; `hidden`: those entirely inside a label's outline; `labels_covering` = labels covering any |
| | `spacing.{pairs_tight,pairs_close,labels_close,labels_close_rate,nearest_p10_em,nearest_p50_em}` | the gap between label boxes in em of the larger font: pairs closer than 0.2 em (the label margin) and 0.4 em (the engine's default spacing, ADR placement/margin), labels whose nearest other label is closer than 0.4 em, quantiles of the nearest gap (capped at 2 em): labels too close to each other read as one |
| clutter (`bench/eval/clutter.py`) | `clutter.{edge_density,text,leaders,leader_share,per_label_em,edges_px,box_area}` | the edge density the labels add (ADR project/benchmark-measures): the outline length of the glyphs of every placed text at its font size (bundled Noto Sans, `.notdef` for missing glyphs), plus twice the length of every leader and underline (the two edges of a stroke), plus the box perimeter of icon and box labels, per canvas px (unbounded problems: the extent of marks and labels); `text`/`leaders` the two parts, `leader_share` the leaders' share, `per_label_em` the edge length per placed label in em of its font, `box_area` the label boxes' share of the canvas. Agrees with the Canny edge density of the rendered labels (r = 0.991); informational on the Comparison page (more labels add clutter), not gated |
| shape fidelity | `adjacent_gap_mean`, `_abs_mean`, `_max_abs`, `adjacent_touch_rate` | gap = signed distance(box, own shape) − `placement.offset` for adjacent/slider labels without leader (target 0; touch = \|gap\| ≤ t) |
| | `own_mark_violations`, `internal_outside` | as above |
| | `internal_eligible`, `internal_rate` | placed items whose shape can contain the placed box grown by `placement.inner_padding` (circles exactly, rects/ellipses at the center, polygons at the pole of inaccessibility); rate = fraction of them placed internally |
| lines (`metrics["lines"]`, null without line anchors) | `items`, `placed`, `along`, `on`, `beside_dot`, `leadered`, `turned`, `along_rate`, `placed_rate` | the labels of line anchors (spec §6.5a): **along** their line are the `internal` ones, on the line (`anchor_side` `internal`) or beside it; the others stand beside the dot halfway along the line or on a leader to it; `along_rate` = along / line items (a tool that labels the line as a point has 0) |
| | `middle_offset_mean`, `middle_offset_max` | for labels along their line: the distance of the label's center (its nearest point of the line) from the middle of the line, along the line, as a share of half its length (0 the middle, 1 an end) |
| | `angle_error_mean_deg`, `angle_error_max_deg` | for turned labels along their line: the angle between the label and the chord of the line under it (between the points half a label width before and after the point nearest to the label's center) |
| | `off_line`, `over_line` | labels along their line that are too far from it (`internal_outside` above) or lie on its stroke while beside it (`own_mark` above, counted here whatever `avoid.label.own_mark` says) |
| position | `position.rank_mean`, `hist` | rank in the `perceptual` order (top 0, right 1, bottom 2, left 3, top-right 4, bottom-right 5, top-left 6, bottom-left 7) of adjacent labels by `anchor_side` |
| priority | `inversions` | **removal test**: an omitted h counts if any of its fixed adjacent positions (support-function placement around the true shape ⊕ offset, spec §6.1: the 8 positions, or only those of an explicit `position_order` list, when the `adjacent` model is enabled; area anchors also their pole unless `internal: never`) is free given only the placed labels/leaders of key ≥ key(h), the marks of all other items (those of lower key per `lower_items`) and the hard classes; with `avoid.label.lower_items` soft, h whose mark a placed label of higher key covers is not counted; hard labels keep the label gap (`defaults.spacing`, twice the margin unless set, at least the margin) and hard marks the label margin (spec §4.4) from the position, and with `placement.own_nearest` the position is nearer to the item's own mark than to any other mark it may not cover by the margin or the distance between the two marks (ADR placement/margin), likewise than to the mark of any less important item it may cover (`lower_items` given and not hard) but does not hide entirely, for items of which one of the 8 fixed positions hides or keeps clear of those marks by that test (ADR priority/lower-items), and (unless `"items"`) likewise than to any unlabeled circle it does not hide entirely, for items of which one of the 8 fixed positions keeps clear of those circles by that test (ADR placement/unlabeled-points) — granting the circles of an SVG background the engine's flattening tolerance (`tolerance`, 0.25 px): there they are polygons up to that much inside the circle; conservative: the candidate box is *grown* by t (and the gap, the margin and the clear margin by t); key = (required, tier, reserved, band(score)); items without such candidates (e.g. `models: ["distant"]`) are counted in `removal_untestable` |
| | `prefix_length`, `prefix_rate` | items at the start of the priority order that are all placed |
| | `ndcg_at_k` | k = placed; DCG = Σ_j g(rank of the j-th placed in rank order)/log2(j + 2), normalized by the ideal (the top-k); 1 iff the placed set is a prefix |
| | `coverage.satisfaction` | groups of `priority.coverage.by` (canonical JSON of the value) with ≥ min(min_per_group, group size) placed labels / groups |
| | `rank_source`, `reported_inversions` | where ranks came from; the result's own stat for comparison |
| text | `wrapped`, `alternative`, `truncated`, `shrunk` | fractions of placed text labels (incl. composite text parts): > 1 line without wrap settings, `used` = `alternative:i`, `used` = `truncated`, `scale` < 1 or smaller font |
| runtime | `runtime_ms`, `wall_ms` (runner: median, p95, runs), `iterations`, `time_guard_hit` | from `stats` and the runner |
| memory | `peak_rss_mb` (runner: median, max) | peak resident memory of the solver process (external commands: the engines' CLIs, `os.wait4`), steady state after `--warmup` solves |
| checks | `result_check` | result schema errors, unknown/missing/duplicate ids, placed without box |
| stability | `displacement_mean_px`/`_median_px`/`_mean_em`, `flip_rate`, `added_total`, `removed_total`, `nesting_rate`, `nesting_fraction_mean` | consecutive frames: change of (box center − anchor) for labels placed in both; side flips; labels appearing/disappearing among items visible in both; zoom-in steps with P_t ∩ V_{t+1} ⊆ P_{t+1} |

The **reference priority** (used when a result does not report `priority` for every
placement) implements `item.priority/tier/required`, `priority.terms` (`attr`, `expr` via
a Python implementation of `spec/expr.peg`, transforms, `rank`/`minmax`/`none`
normalization), `priority.tiers`, `priority.coverage` reservations and the tie rules. The
built-in terms are approximated (their exact definitions live in the engine):
outlierness = mean distance to the k nearest anchors, isolation = nearest-anchor distance,
crowding = −anchors within 4 em, label_size, mark_size, centrality = −distance to
`priority.focus`, degree = `attrs.degree`, input_order = −index.

Text measurement for omitted items (removal test) and for the baselines re-implements spec
§5.2 simple shaping (cmap, hmtx, GPOS kern pair adjustment with IgnoreMarks, typo metrics,
the ink of the glyph outlines: a text box spans from the ink top of its first line to the
ink bottom of its last, ADR text/measurement) and §5.3 line breaking with fontTools on the bundled Noto
Sans; the label box is the first normal variant (`balanced(L_min)` under wrap settings),
its lines aligned per `align` (default `center`).

Both re-implementations are held to the repository's conformance cases
(`bench/tests/test_conformance.py`): the line breaking, wrapping, truncation and variants of
`conformance/text/wrap-*.json`, and every case of `conformance/expr/` with its value bit
for bit or its error code and offset. The expression functions `log` and `log1p` are the
platform's, not the engine's deterministic ones (spec §10.4), so their last bit can differ.

## Renderer

`bench/render.py` draws, identically for every solver: background (embedded raster, SVG
embedded as image in SVG output, `<config>.bg.png` for PNG output), vector obstacles
(only without a background image), item marks with their true shapes (area anchors
dashed, line anchors as their line with its width), a turned label turned about the center
of its box, label boxes, text at the reported `baseline_offsets` and `x_offsets` with Noto Sans
from `fonts/` (PNG: glyphs positioned with the same GPOS kerning as the measurement),
composite icon parts, leaders and underlines, and unplaced items as red ×. PNG output uses
Pillow (2× supersampling); no LGPL rasterizer is involved.

Over the result it marks the violations the evaluator counts, where they happen
(`evaluate(..., marks=True)["marks"]`, every one, not the examples of the metrics; the
runner, the gallery and `render.py --violations` draw them, with the legend
`render.VIOLATIONS`). The colour says what a violation costs, the shape what it is: warm
colours mark what costs a label (it is lost or may be misread), cool ones what a readable label
costs the picture. The four colours stay apart for every colour vision (checked under simulated
protan, deutan and tritan vision), and a ring always means a covered point:

* **conflicts**, red: the area two labels share; the outline of a label over a mark, a hard
  class, the canvas edge or its own mark; a leader through the text of a label (its own or
  another's) or a hard class, or off the canvas; a dot where two leaders cross;
* **ambiguous labels**, orange: the label's outline and a line from it to the data point it
  may be taken for — solid where that point is nearer than its own (`misattributed`), dashed
  where it is less than 0.2 em farther (`unclear`) or comes that near a label with a leader
  (`leadered unclear`); weak labels (0.5 em) are not marked;
* **covered points**, teal: a ring around each data point a label other than its own
  covers;
* **too close**, violet: a line across the gap of two labels less than 0.4 em apart (a dot
  where they touch; overlapping labels are conflicts), and, dashed, a leader nearer than the
  clearance to another leader or a mark (or through a mark), into its own label's box beside
  its text, or starting beside another in nearly the same direction.

## Runner

`bench/run.py` discovers problems from the scenario manifests, runs every solver
`--runs` times (default 7; the Python solvers `--baseline-runs` times, default 1; runtime median and
p95 by nearest rank, wall time and `stats.runtime_ms`), checks determinism (identical
placements across runs), evaluates the last result (with the truth), renders PNGs (`--svg`:
also SVGs; `--no-render`: none) and writes `bench-report/results.json` and
`bench-report/page.json`, the run as the documentation's Test suite page shows it (see *The
Test suite page*). Solvers: the built-in references `naive` and `greedy` (`--references` adds
both), or
`NAME=COMMAND` with `{problem}` and `{result}` placeholders (`--timeout` seconds per run,
default 600); `--engine PATH` adds `rust=PATH place {problem} -o {result}`. Solvers named
`rust`, `wasm` or `ts` (optionally `-suffix`) are the Label Anything implementations: they
get the performance targets, the parity table and the release gates. `--overlay
NAME=COMMAND` (`{problem}`, `{result}`, `{svg}`) renders the engine's debug overlay (cost
grids, candidates) from one extra untimed run; `--engine` sets it up for `rust` with `place
--debug-svg`. Sequences are solved frame by frame; frame t+1 gets `warm_start.placements` =
frame t's placements with each box (and leader) shifted by its anchor's movement.
`--levels` (with `--engine`) adds `rust-low` and `rust-high`, the engine at the other two
`placement.aggressiveness` levels (`rust` runs the default, `medium`; ADR
placement/aggressiveness), for comparing labels against clutter. The result of a command
with `--aggressiveness` is evaluated and drawn against the problem with that level set,
whose options (such as the margin of `low`) it solved.
A tool adapter of `bench/baselines` can be named as a solver too (`--solver ggrepel`), to look at
one tool on one of the suite's problems; it then solves a problem with soft classes twice —
avoided like hard ones and left out — and keeps the better result by its own usable labels
(`--baseline-soft best`, the default; see `bench/baselines/README.md`). The comparison with these
tools is the benchmark, `bench/compare`, not this suite. The peak resident memory of every external solver
run is recorded (`peak_rss_mb`).
`--suite quick` = configs marked `quick` (one small config per scenario) + the quick
sequences; `--suite full` = everything; `--gallery` adds the problems of the gallery's figures
and writes the gallery (see *Gallery*); `--scenario` restricts to scenario ids. Further
flags: `--perf` (performance targets), `--previous OLD/results.json` (changes), `--gate`
(release gates, implies `--perf`; the exit code reflects them), `--require-baselines` (a
missing toolchain is an error instead of a skip). Without `--gate` the exit code is 1 when
any solver failed on any problem ("n/a" is not a failure).

## Reference solvers

`naive` and `greedy` exist so the pipeline is testable without the engine and as reference
rows: `naive` puts every label top-right of its true shape (area anchors: internal at the
pole; line anchors: beside the dot halfway along the line) without collision handling; `greedy` processes items in the reference priority order
and takes the first position of the item's position order (area anchors: their pole
first; line anchors: around the dot halfway along the line, upright) that stays in the label area and is free of placed labels, other marks and hard
vector/raster classes. It always uses the adjacent model (no leaders, no degradation, it
ignores `models`) and does not parse SVG backgrounds.

The adapters of the benchmark's tools — **textalloc**, **adjustText**, **vega-label** (Vega's
label transform, headless in Node), **ggrepel** (R; final positions read from the drawn grob
tree after `grid.force()`), **d3fc** (`d3fc-label-layout`, greedy + removeOverlaps), **ECharts**
(`labelLayout.hideOverlap`, rendered server-side), **QGIS** (its labeling engine PAL, headless
PyQGIS) and **MapLibre GL JS** (symbol placement, headless Chromium) — live in
`bench/baselines/` with pinned toolchains (`requirements.txt`, `package.json` +
`package-lock.json`, `install-r.sh`, `install-qgis.sh`).
Each adapter translates a problem into the tool's native input in canvas pixel coordinates,
hands the tool the problem's own label boxes (spec §5 measurement, padding included) and the
items in priority order, and converts the tool's output back into a result. The benchmark's
problems need none of it, but on the suite's problems the features a tool cannot express are
emulated (raster masks as cells or pixel runs, SVG backgrounds as their truth geometry, lines
as sampled points, soft costs as hard obstacles or left out, whichever serves the tool better)
or reported "n/a", and every emulation is listed in the result's `warnings`. Methods,
parameters, the emulation table and the ggrepel extraction: `bench/baselines/README.md`.

## Performance targets

`bench/perf/` turns the targets of brief §5.8 into deterministic problems and measurements:

| problem | what | Rust | WASM | TS |
|---|---|---|---|---|
| `scatter-200` | 200 labels + 10k obstacle points, 800×600, preset scatter, greedy | ≤ 15 ms | ≤ 30 ms | ≤ 60 ms |
| `scatter-2000` | 2,000 labels + 100k obstacle points, 1920×1080, greedy | ≤ 120 ms | ≤ 250 ms | ≤ 600 ms |
| `raster-2048` | 2048² synthetic raster background, ink mode: `stats.phases_ms.prepare` | ≤ 25 ms | ≤ 60 ms | ≤ 150 ms |

Items are `{"id": "i<k>", "anchor": {"type": "point", "x", "y"}, "label": {"type": "text", "text":
"Label <k>"}}` with anchors (and obstacle points, one vector layer `{"class": "points", "r":
1.5}`) uniform in [10, w − 10] × [10, h − 10] from SplitMix64 with fixed seeds, rounded to 0.01 px,
so any implementation can regenerate byte-identical files; the raster is drawn without randomness
(grid lines, stripes, discs, a gradient band) and passed as raw RGBA, so no image codec is timed.
The measured value is the median over the runs of the engine's own timing (`stats.runtime_ms`,
or `stats.phases_ms.prepare`), not the process wall time, which process start-up dominates. The
targets hold for one thread: the native engine runs with `RAYON_NUM_THREADS=1` (`--threads N`,
`bench/run.py --perf-threads N`; 0 = all cores).

```sh
bench/.venv/bin/python -m bench.perf --engine rust/target/release/label-anything --runs 7
bench/.venv/bin/python -m bench.perf --solver 'ts=node ts/packages/cli/dist/main.js place {problem} -o {result}'
bench/.venv/bin/python -m bench.perf generate bench/out/perf      # the problems only
```

### Where they stand

`python -m bench.perf --engine rust/target/release/label-anything --ts --wasm --runs 7` at
commit a0a4eab (2026-10-17) on a 4-core cloud VM (Intel Xeon @ 2.1 GHz, Linux, Node 22),
median engine time in ms (target in parentheses):

| problem | Rust | WASM | TS |
|---|---:|---:|---:|
| 200 labels + 10k points | 23.3 (15) | **26.2** (30) | **59.1** (60) |
| 2,000 labels + 100k points, greedy | 313.5 (120) | 385.0 (250) | 825.4 (600) |
| 2048² raster preparation | 27.9 (25) | **36.8** (60) | **113.3** (150) |

Four of the nine targets are met on this VM (runs vary by about ±10 %); on the
GitHub-hosted runner of the CI benchmark the native engine took 18.1, 272.4 and 20.8 ms.
The brief sets the targets for a 2023 laptop; the gate checks them as measured, on whatever
machine runs the benchmark.

Where the time of the 2,000-label problem goes (native engine, instruction counts of one
solve): seven tenths in the greedy pass. 1,309 of the 2,000 labels find no room at level 0
and run the degradation ladder; 997 of them are omitted in the end. Their wrapped and
shrunk variants get candidate boxes of their own, each tested against the other items'
marks and the placed labels: 54 % of the greedy pass. The on-demand distant candidates at
level 0 take 21 %, explaining the omitted labels (`reason`, `blocked_by`) 9 %; preparing
the 100k obstacle points takes 13 % of the solve, building the model and the result about
6 %. No function takes more than 6 %. What would help is less work per omitted label —
fewer ladder variants, no distant candidates for shrunk ones — and each such change places
fewer labels. The label margin and spacing (ADR placement/margin) cost about a quarter of
the labels here: without them (`defaults.margin: 0`, `placement.offset: 2`) the problem
places 1,322 labels instead of 1,003. The TypeScript engine spends another 11 % in garbage
collection: a solve allocates about 355 MB of short-lived candidate objects, and the
ladder's candidates stay alive for the explanations; storing candidates as arrays of
numbers instead of objects would remove most of it.

## The Test suite page

A run has no report of its own: the documentation's Test suite page
([`docs/project/test-suite.md`](../docs/project/test-suite.md)) shows it. `bench/page.py` turns
a run into `bench-report/page.json` — HTML fragments for the slots the page names
(`<!-- la:suite SLOT -->`), their style sheet and script (`bench/page_assets/`), and the list
of the run's files they show — and the site's hook (`docs/_hooks/la_docs.py`) fills the slots
and publishes those files when the site is built with a run directory: `bench-report/`, or the
one `LA_BENCH_REPORT` names. `mkdocs serve` shows your run; a site built without one says so
on the page. The page shows the slots `run`, `gallery` and `details`; the others compare the
solvers of a run with each other and are there for a page that wants them.

| slot | what it shows |
|---|---|
| `run` | suite, problems, methods, date, commit and machine of the run |
| `summary` | Label Anything's headline numbers next to the range of the other methods; where every method stands on six measures; folded, every aggregated value |
| `gallery` | one card per problem, by kind of data, with Label Anything's result; a card unfolds into the same problem drawn by every method, side by side, and the table of their measures (large canvases by their densest part); the stability sequences as cards with three frames; an image viewer that zooms and switches between the methods at the same view |
| `results` | per question (validity, completeness and priority, clarity, efficiency, stability) the finding in a sentence, unfolding into the values per problem and method |
| `limits` | the gallery's notes on known weaknesses, the problems on which another method does better, and what limits the comparison |
| `methods` | the methods with their versions; folded, the configuration of each and the definitions of the measures |
| `details` | folded: performance targets, release gates, implementation parity, changes against `--previous`, runtime against the problem size |
| `teaser` | four cards of the gallery as links to it (the home page) |

The findings in its texts are computed from the run, and every table value is coloured blue
(better) or red (worse) against the median of the methods on the same problem.

`python -m bench.report bench-report/results.json [--previous OLD/results.json] [--gate]` rebuilds
the analyses and `page.json` of an existing run without solving anything again. Comparisons
happen at the precision `results.json` stores (6 decimals), so a stored run and a fresh one
with identical results show no change.

Reading it: Label Anything rows must show 0 hard violations; `naive` ignores collisions and
does not. Any non-zero parity delta between `rust`, `wasm` and `ts` is a bug or an
ADR-documented difference. Compare timings from the same machine only.

## Gallery

`bench/run.py --gallery` (or, for an existing run, `python -m bench.gallery --run bench-report`)
writes `bench-report/gallery/` (`gallery.json`, `img/`), from which the Test suite page takes
its drawings and captions. Every problem of the run is drawn for every method that ran it by
the renderer, as one self-contained vector image (`render.standalone_svg`: SVG backgrounds
inlined, raster backgrounds embedded, the label text in an embedded subset of Noto Sans with
every glyph at the measured pen position) with its violations marked (`img/cmp/`; 28 s for the
quick suite's 110 results); three frames of the stability sequences likewise. Vector images
stay sharp in the page's viewer: once a zoom settles, the image is drawn again at that size.

The figures (`bench/gallery.py` lists them with their captions) are selected problems of the
full suite — hub-first airport maps, charts, photos, networks, priority — with a
title, a caption written for the problem, the evaluator's numbers (placed, leaders and the
longest one, hard violations, unclear labels, covered points, labels too close, the omitted
labels by reason), the engine's runtime and the settings the problem gives; with them come
`--gallery` adds the figures' problems to the suite, so that
every method solves them and each figure's card unfolds into the comparison. A figure whose
problem the run did not solve is solved by `python -m bench.gallery --engine
rust/target/release/label-anything` (`--warmup 3`, as by the runner) and shown without a
comparison, or left out without `--engine`; one whose problem is not built
(`python -m bench.scenarios build` builds every config) is left out. The site run
(`.github/workflows/site-run.yml`) runs with `--gallery`, and the Pages workflow builds the
site with that run.

**Data colors.** An item whose `attrs.color` is a `#rrggbb` string is drawn in that color by the
renderer (PNG, SVG and standalone SVG) — the region of a bubble, the series of a line end, the
community of a node, the significance of a gene — so that labeled marks keep the color the
chart gives the data; other items are blue. The engine ignores the attribute.

## Release gates

`--gate` (or `python -m bench.gates results.json [--previous OLD/results.json]` on an existing run)
fails unless, for the Label Anything solvers, every problem was solved with **0 hard violations**,
**no metric regressed by more than 2 %** against `--previous` (skipped, not failed, without it),
and the **performance targets** were measured and met. Accepted regressions are listed in
`bench/gates-allow.json` (`metric`, `scenario`, optional `config` / `solver` patterns, `adr`,
`reason`); an entry counts only if the record `docs/adr/<adr>.md` exists. The summary is printed and
stored in `results.json` (`gate`). An accepted regression is a trade-off for a better result
elsewhere, explained in the record of the decision behind it:

```json
{"allow": [{"metric": "placed_rate", "scenario": "05-airports", "config": "*", "solver": "rust",
            "adr": "placement/leaders", "reason": "labels near the antimeridian now omitted instead of clipped"}]}
```

**Before tagging a release**, run the full suite with every implementation and baseline
against the results of the previous release, and keep this run's `bench-report/results.json`
with the release: it is the `--previous` of the next one.

```sh
cargo build --release --manifest-path rust/Cargo.toml -p label-anything-cli
npm ci && npm run build && npm run build:wasm -w @label-anything/wasm
bench/.venv/bin/python bench/run.py --suite full --runs 7 \
    --engine rust/target/release/label-anything --ts --wasm \
    --references --gate --previous path/to/previous-release/results.json
```

The site run of each tag (CI job `benchmark`) checks the gates on the quick suite; this full
run is the release run.

## Docker and CI

`bench/Dockerfile` builds one image with every toolchain — Python 3.13 with the bench and
baseline requirements, Node 22 with the vega-label lockfile, R 4.3.3 with ggrepel 0.9.5 /
ggplot2 3.4.4 (Ubuntu 24.04 packages), a JDK for scenario 01 and Rust for the engine CLI:

```sh
docker build -f bench/Dockerfile -t label-anything-bench .
docker run --rm -v la-bench-data:/la/bench/data -v la-bench-out:/la/bench/out \
    -v "$PWD/bench-report:/la/bench-report" label-anything-bench                    # benchmark + quick suite
docker run --rm -v la-bench-data:/la/bench/data -v la-bench-out:/la/bench/out \
    -v "$PWD/bench-report:/la/bench-report" label-anything-bench --suite full --runs 7 --gate
```

The entrypoint (`bench/docker-run.sh`) fetches the data, builds the problems (the slow derived
data stays cached in the data volume), runs the benchmark (`python -m bench.compare run
--require-tools`, into `bench-report/compare`) and then the regression suite
(`bench/run.py --suite quick --engine … --references --gallery --perf` plus the given
arguments). In CI, the `bench` job runs the quick suite with the engine on pull requests
and pushes to main (full suite on tags). The site run (`.github/workflows/site-run.yml`) runs
the comparison, then the quick suite and the gallery's problems with the performance targets,
and uploads both runs as one directory. On a release tag, CI's `benchmark` job makes it with
everything run again and checks the release gates; when the tag's CI run succeeds, the Pages
workflow (`.github/workflows/pages.yml`) builds the documentation site with that directory: its
Comparison page shows the comparison, its Test suite page the suite. For the site of main (after
the weekly CI run, or a dispatch of the Pages workflow), the Pages workflow makes the site run
itself and runs again only what changed: Label Anything is solved, another tool only on a
problem whose key changed (`bench/compare/README.md`, *Only what changed is solved again*), and
the suite only when the engine or the suite changed (`rust/`, `spec/`, `fonts/`, `bench/` but
the comparison and the adapters).

## Determinism and reproducibility

Fixed seeds everywhere (jitter, permutations, layouts); JSON is
written with sorted keys and floats rounded to 3 decimals; PNGs are encoded without
metadata. Rebuilding every scenario with the same inputs gives byte-identical problem,
truth and background files (checked for all scenarios).
