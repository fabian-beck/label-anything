# The comparison: Label Anything and other labeling tools

`bench/compare` compares Label Anything with eight widely used labeling tools on the problem
all of them solve. It is what the documentation's
[Comparison page](../../docs/project/comparison.md) shows. Everything else in `bench/` is the
regression suite that checks Label Anything itself ([`bench/README.md`](../README.md)); the
two share the evaluator, the renderer and the tool adapters, and nothing else.

```sh
python3 -m venv bench/.venv
bench/.venv/bin/pip install -r bench/requirements.txt -r bench/baselines/requirements.txt
cargo build --release --manifest-path rust/Cargo.toml -p label-anything-cli
npm ci && npm run build                       # TypeScript CLI
npm ci --prefix bench/baselines                 # vega-label, d3fc, ECharts, MapLibre GL JS
npx --prefix bench/baselines playwright-core install --with-deps --only-shell chromium  # MapLibre's browser
sudo bash bench/baselines/install-r.sh          # ggrepel
sudo bash bench/baselines/install-qgis.sh       # QGIS (Ubuntu 24.04)
bench/.venv/bin/python -m bench.scenarios fetch # the data, checked against its SHA-256
bench/.venv/bin/python -m bench.compare build   # the problems -> bench/out/compare/
bench/.venv/bin/python -m bench.compare run --engine rust/target/release/label-anything
bench/.venv/bin/python -m bench.compare page    # page.json again, from results.json
```

`run` options: `--runs N` (timed solves, default 5), `--only METHOD` and `--problem NAME`
(repeatable), `--require-tools` (fail when a toolchain is missing instead of leaving the
tool out), `--out DIR` (default `bench-report/compare`), `--cache DIR` and `--fresh` (below).

Use `--only rust --only ts` to compare just the two implementations on the same inputs.

## Only what changed is solved again

The other tools take minutes (adjustText alone about ten), and their result on a problem
changes only when the problem, the tool or the way it is solved and timed changes. With
`--cache DIR`, a run keeps each tool's result and times on each problem in DIR and solves a
tool on a problem again only when the key of the pair changed ([`cache.py`](cache.py)).
Label Anything is solved in every run. The key hashes:

* the problem file the tool is handed (the build writes the same bytes for the same problem);
* the tool: what pins it (its lines of `bench/baselines/requirements.txt`, its packages in
  `bench/baselines/package-lock.json` with their dependencies, or its install script),
  `bench/requirements.txt`, its adapter with every file of `bench/` the adapter imports
  (the evaluator's scoring is not among them) and the script it runs;
* the protocol: `--runs` and the code that solves and times.

The scores are not in the key: every run scores and draws every result again, so a change of
the evaluator reaches every row without solving anything. The choice between a tool's two
obstacle trials (below) is made again from the stored results of both; a pair whose choice
changes is solved again. A row taken over from an earlier run carries that run (`measured`:
date, commit, machine), and the page says how many rows were taken over. `--fresh` solves
every pair again and writes its entry anew.

```sh
bench/.venv/bin/python -m bench.compare plan --cache bench/cache/compare   # the tools with something to solve
bench/.venv/bin/python -m bench.compare run --engine rust/target/release/label-anything --cache bench/cache/compare
```

`plan` takes the arguments of `run` and prints the tools that the run would solve something
for (what each reuses and solves, and why, on stderr), so that CI installs only their
toolchains. The site of main is built this way (`.github/workflows/site-run.yml`, called by the
Pages workflow), with the cache kept between workflow runs; a release solves everything again
(`--fresh`), so that its page compares results and times of one run.

## The problem

Every problem is the one task all compared tools support
([`problems.py`](problems.py)):

* points with a round mark and one line of text in one type size; the text box is measured
  once and handed to every tool;
* labels keep off each other and off the marks of the labeled points, and stay inside the
  plot or map (`canvas.region`; the line chart's has a strip right of the plot for them);
* every point has an explicit priority, which is also the order the tools get them in;
* unlabeled data points (class `points`), and the edges of the graphs, the lines of the
  line chart and the path of the connected scatterplot (class `lines`) are what labels
  should rather not cover.

A problem carries two settings that keep the task the same for everyone:
`placement.internal: "never"` (no label inside its own mark) and the default degradation
ladder without `alternatives` and `wrap` (the label box is fixed; `problems.ladder`). No
level changes the type size: every label keeps its box. There is no preset, no type size
by importance, no tier and no tuning per problem.

Left out because only some tools support them: labels for lines and areas, labels inside
marks, wrapped or shortened text, raster and SVG backgrounds as obstacles, margin labels,
sequences. Left out because they are experiments, not a comparison: problems at growing
sizes and animations. The regression suite covers all of these for Label Anything alone.

The problems come in this order, here and on the page: by group, and in each group from a few
labels among few points to many labels in a crowd. The charts start with the scatterplots, by
how crowded the labeled points are, and end with the charts whose labels go with lines.

| Group | Problem | Labels | Also in the picture | Data |
|---|---|---|---|---|
| charts | `gapminder-2005` | the 20 most populous countries | the other 42 bubbles | vega-datasets |
| charts | `income-beeswarm` | the 40 most populous countries | the other 147 countries | vega-datasets |
| charts | `metrics-30`, `metrics-100` | 30, 100 outlier classes | the other classes of 1,206 | React Native 0.63.5 |
| charts | `volcano-50` | the 50 most significant genes | the other genes of 16,406 | Galaxy training data |
| charts | `movies-umap-50` | the best-known film of each of 50 neighbourhoods, inside the crowd | the other films of 2,129 in a UMAP layout by ratings, year, budget, votes and genre | vega-datasets |
| charts | `life-expectancy-62` | 62 countries at the ends of their lines | the 62 lines | vega-datasets |
| charts | `phillips-curve` | every year, 1948–2024 (77) | the path through the years | U.S. Bureau of Labor Statistics |
| maps | `airports-world-100` | the 100 busiest airports, IATA codes | all other airports | OpenFlights, Natural Earth |
| maps | `airports-europe-100` | Europe's 100 busiest, city names | all other airports | OpenFlights, Natural Earth |
| graphs | `lesmis` | 77 characters | 254 edges | vega-datasets |
| graphs | `flare-imports` | the 100 most connected of Flare's 220 classes | the other 120 classes, 708 edges | vega-datasets |

`phillips-curve` is a connected scatterplot: the US unemployment rate against inflation
(the change of the annual mean of the consumer price index), one point per year, joined in
the order of the years, every year named. No other problem has labeled points in a
sequence: the path runs through every point and crosses itself 89 times, and the points
nearest a year are often not the years before and after it, so that a label beside the
wrong point names the wrong year. It is drawn at 680 × 500 px, as wide as an article's
column of text, where such charts appear; the priority is a year's distance from its
neighbours, as for `metrics`.

The sources and licenses are listed with those of the regression suite
([`bench/README.md`](../README.md#data-sources-and-licenses)).

## The methods and their settings

`rust` and `ts` (Label Anything in native Rust and TypeScript on Node.js), `rust-low` and
`rust-high` (the Rust engine at the other aggressiveness levels), `ggrepel`, `adjusttext`,
`textalloc`, `vega-label`, `echarts`, `d3fc`, `qgis` and `maplibre`. Each runs at its
defaults; `rust-low` and `rust-high` set `placement.aggressiveness` and that level's ladder
without the steps that change the text (`--aggressiveness low --degrade evict_lower,omit`;
`high` has the ladder of the default). No level changes the type size. The page's findings
are those of the defaults (`rust`) and name the levels in a sentence of their own.
The exceptions hold for every problem:

* what a tool needs to solve the problem at all: the measured boxes, the marks and points
  as obstacles, the problem's distance between mark and label, the priority order, and the
  switches for rules of the problem that are off by default: omission instead of overlap
  (textalloc `draw_all=False`, ECharts `hideOverlap`) and leader lines that keep off labels
  and each other (textalloc `avoid_label_lines_overlap`, `avoid_crossing_label_lines`);
* the same box at the same distance: every tool reserves exactly the label box at the
  problem's distance from its mark (1 px). A tool's own space around a label would also keep
  the label off its own point (textalloc, MapLibre) or off the problem's distance (ggrepel),
  so it is set as small as the box allows: textalloc `margin` 0.5 px (default 0.008 of the
  axes, 6–17 px here, with `min_distance` 0 instead of 0.013 of the axes and the problem's
  distance in `text_scatter_sizes`), ggrepel `box.padding` the smallest that holds the box
  (1.6–3.2 px; default 0.25 lines, 3.6 px here), MapLibre `text-padding` and `icon-padding` 0
  (default 2 px). Label Anything keeps the spacing of its level (at the default, `medium`,
  0.4 em between labels and 0.2 em from other marks; at `high` half of that, at `low` 0.6 em
  and 0.3 em);
* one order of positions: the tools that try fixed positions in an order get the problem's
  (perceptual: top, right, bottom, left, then the corners) instead of their own: vega-label
  (default top-left, left, bottom-left, top, …), QGIS (default top-right, top-left,
  bottom-right, bottom-left, right, left, …), MapLibre (no default) and ECharts, which takes
  the first one it has (default: inside the symbol). On these problems the problem's order
  gives vega-label 415 and QGIS 383 readable labels in all, their own orders 370 and 320;
* the default time limits of ggrepel (0.5 s) and adjustText (1 s) are lifted, so that the
  result does not depend on the machine: ggrepel runs to its own iteration limit (10,000);
  adjustText, which has none, runs 100 iterations. It never reaches its own stopping rule (no
  overlap left) on these problems, and from 100 to 1,000 iterations its readable labels change
  by at most one (tried on gapminder, metrics-30, the volcano plot's top 20 genes, lesmis, airports-europe; more
  iterations only cost time);
* the two map engines get what a map maker would set: QGIS its defaults for point labels
  (the cartographic mode, the distance from the symbol's bounds), the problem's order of
  positions, priorities by rank and the obstacles at its highest weight, each label at the distance that
  keeps it off its point above and below; MapLibre GL JS the order as variable anchors with
  their offsets, the rank as sort key, and the points, edges and the outside of the plot as
  icons it collides with (it collides nothing else).

[`bench/baselines/README.md`](../baselines/README.md) describes each adapter.

**Soft obstacles.** Label Anything pays a cost for covering an unlabeled point or an edge;
the tools that avoid obstacles can only forbid it. Each such tool therefore solves every
problem twice, with these obstacles (`hard`) and without them (`ignore`), and the result
with more readable labels counts (on a tie, the one with the obstacles). The page marks a
result without them with ≈. This is the only choice made per problem, and only for the other
tools, in their favour: Label Anything solves every problem once per level.

## The measures

Computed by the suite's evaluator (`bench/eval`) from the result as the method returns it;
`measures()` in [`run.py`](run.py) picks them:

| Measure | Definition |
|---|---|
| readable | share of the points with a label a reader can read and assign to its point: drawn, nearer to its own point than to any other labeled point, and not lost to a conflict |
| ambiguous | share of the points whose label stands nearer to another labeled point than to its own, so that it reads as that point's; a leader attributes its label. An unlabeled point has no label to be mistaken for: a label over it covers an obstacle |
| in conflict | share of the points whose label is lost to a conflict: over a labeled point's mark or outside the region, or the less important of two labels that overlap, whose leaders cross or one of which has a leader through the other's text. A leader through a point, or across a corner of a label's box that its text leaves empty, is no conflict: it still ends at its own point, and the text stays legible |
| not labeled | share of the points without a label |
| obstacles covered | share of the obstacles' area under labels (`evaluate(..., obstacle_cover=True)`). Obstacles are what a label may cover but should not (the classes that are not hard: the unlabeled points, the edges); a point counts with the area of its mark, an edge with its length × its width. A label covers what lies under its text, the convex hull of its ink, not the empty corners of its box |
| time | see below |

The first four are the evaluator's `outcome`: every point is in exactly one of them, so
they add up to 1. An ambiguous label is dropped first, then the conflicts are resolved
in priority order, so that a label that is not readable costs no other label its place.
The summary averages each share and the per-problem median solve time across the
problems solved by every method. The covered share falls for a method that draws fewer labels and is read next to
the readable labels.

Label Anything follows the rule behind "ambiguous" by default
(`placement.own_nearest`); the other tools do not know it. Readable plus ambiguous is
the measure without it: the labels drawn and free of conflicts.

They measure what a result is worth to a reader, not how a method got there: where labels
stand and whether they have leaders is not reported. None of them uses a threshold from
Label Anything's defaults; the regression suite's
measures that do (labels too close, unclear labels, the engine's own spacing rules) are
not part of the comparison. A method's aggregate covers only the problems that every method
solved. In the page's tables, a value's colour is its place between the worst and the best
value of its column (min–max normalization; the time on a log scale).

## Time

The time is that of the method's own solve call (`stats.runtime_ms` of its result):
without starting a process, reading the problem or writing the result. Every method runs
on one thread (`RAYON_NUM_THREADS`, `OMP_NUM_THREADS` and the like are 1). For each method and
problem, the runner takes the median of exactly `--runs` timed solves (default 5), with
one untimed warm-up in each process. The summary reports the arithmetic mean of these problem medians.

* Rust and TypeScript: each timed solve runs in a fresh CLI process with `--warmup 1`.
  The engine reports the time of the following solve, including text measurement.
* Python tools (adjustText, textalloc): repeated calls in the runner's process.
* Node.js, R and PyQGIS tools (vega-label, d3fc, ECharts, MapLibre GL JS, ggrepel, QGIS): the
  adapter's script repeats the solve within one process and reports every time. QGIS's time is
  one rendering job of the map (its labeling included); MapLibre's runs from setting the data to
  the map's `idle` event in headless Chromium (tiling, symbol layout, placement and one frame,
  WebGL in software).

## Output

```
bench/out/compare/<group>/<problem>.json, .truth.json, .bg.svg, .bg.png, scenario.json
bench-report/compare/results.json     the run: methods, problems, measures and times per result
bench-report/compare/page.json        the Comparison page's fragments (bench/compare/page.py)
bench-report/compare/results/<method>/<group>/<problem>.json     the placements
bench-report/compare/metrics/<method>/<group>/<problem>.json     every metric of the evaluator
bench-report/compare/img/<method>/<group>__<problem>.svg         the drawing
```

A drawing marks what the measures count, each label as its outcome counts it (`run.shown`):
in red the labels lost to a conflict, with the overlaps, crossings and marks they are lost
for (the more important of two colliding labels stays readable and is not outlined); in
orange the ambiguous labels (a label that lies over a mark as well counts, and is marked, as
in conflict); the × of a point without a label; and the rings of covered obstacles. Each of
these is a group that the
drawing's address can leave out: `<problem>.svg#hide-ac` is the drawing without the ambiguous
labels and the conflicts marked (`ISSUES` in [`render.py`](../render.py), the letters in
alphabetical order). The page's switches set this address.

The documentation site built with a run directory (`bench-report/`, or `LA_BENCH_REPORT`)
shows `compare/page.json` on its Comparison page. Each problem shows Label Anything's drawing
at its defaults and the table of every method; the other drawings are folded below it.
