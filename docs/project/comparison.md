---
description: Label Anything compared with eight widely used labeling tools — ggrepel, adjustText, textalloc, vega-label, ECharts, d3fc, QGIS and MapLibre GL JS — on charts, maps and networks from open data, on the problem all of them solve, at every tool's defaults.
hide:
  - navigation
---

# Comparison

This page compares Label Anything with eight widely used labeling tools:
[ggrepel](https://ggrepel.slowkow.com/), [adjustText](https://github.com/Phlya/adjustText),
[textalloc](https://github.com/ckjellson/textalloc), Vega's
[label transform](https://vega.github.io/vega/docs/transforms/label/) (vega-label), the
label layouts of [Apache ECharts](https://echarts.apache.org/) and
[d3fc](https://github.com/d3fc/d3fc/tree/master/packages/d3fc-label-layout), and the labeling
engines of the desktop GIS [QGIS](https://qgis.org/) and the web map library
[MapLibre GL JS](https://maplibre.org/maplibre-gl-js/docs/). All of them
solve the same problem: a set of points, each with a mark and one line of text, and labels
that must not overlap each other or the marks. The problems are charts, maps and networks
built from open data. Every tool gets the same input and runs at its defaults, Label
Anything also at its other two aggressiveness levels
([what each tool is and how it was configured](#the-tools)); one evaluator scores every
result with exact geometry, and one renderer draws it. The code is in
[`bench/compare`](gh:bench/compare/README.md).

<!-- la:bench run -->

## Summary

<!-- la:bench summary -->

## The tools

What each tool is and how it was configured for the comparison; [Settings](#settings)
gives the rules behind the configurations.

<!-- la:bench methods -->

## The problems

<!-- la:bench problems -->

## Results by measure

<!-- la:bench measures -->

## How it is measured

### One problem for every method

A problem of the comparison is what every tool in the comparison can express:

* **Points with marks.** Each item is a point with a round mark and one line of text; the
  box of the text is measured once and handed to every tool.
* **Labels beside their marks.** A label may stand anywhere outside the marks, with or
  without a line to its point. It may not overlap another label or the mark of a labeled
  point, and it stays inside the plot or map (the line chart keeps a strip to the right
  of its plot free for the labels).
* **Priorities.** Every item has a priority; a tool that omits labels is told the order.
* **Unlabeled points and edges** are in the picture of most problems: the other points of
  a scatterplot, the other airports of a map, the other nodes and the edges of a network,
  the lines of a line chart. A label may cover them, at a cost to the reader that the
  comparison measures. One problem has nothing but its labeled points: the 32 cars of R's
  `mtcars`, the example that the documentation of ggrepel and adjustText shows, in the
  proportions of adjustText's figure (9 × 6 inches with 9-point type, here 720 × 480 px
  with 10 px type).

What only some tools do is left out: labels for lines and areas, labels inside their
marks, wrapped or shortened text, several type sizes, images as background, labels that
move with their points. The [test suite](test-suite.md) shows these for Label Anything
alone.

### Settings

Every method runs at its defaults, Label Anything included: no preset, no tuning per
problem. Label Anything also runs at the other two values of its one setting for how hard
to try, [`placement.aggressiveness`](../reference/defaults.md#aggressiveness): `low` (no
long leaders, more room around each label) and `high` (also smaller type, down to 85%,
where a label has no room at its size: the one method here that changes a label box); the
findings are those of the default, `medium`. The exceptions apply to every problem alike:

* **What a tool must be told to solve the problem at all**: the label boxes, the marks and
  points to avoid, the distance between a mark and its label, the order of priority, and
  the switches for rules of the problem that are off by default: that a label without room
  is omitted instead of drawn over others (textalloc's `draw_all=False`, ECharts'
  `hideOverlap`), and that leader lines keep off labels and each other (textalloc). The
  table of [the tools](#the-tools) names them for every tool. Label Anything is told not
  to wrap the text and not to place a label inside its mark, which the other tools cannot
  do.
* **The same box at the same distance.** Every tool reserves exactly the label box and
  keeps it the problem's distance (1 px) from its mark. A tool's own space around a label
  would also keep the label off its own point, so it is set as small as the box allows:
  textalloc's `margin` (0.5 px instead of 0.8% of the plot's width), ggrepel's
  `box.padding` (1.6–3.2 px instead of 3.6 px), MapLibre's `text-padding` and
  `icon-padding` (0 instead of 2 px). Label Anything keeps its own spacing: 0.4 em between
  labels, 0.2 em from other marks.
* **One order of positions.** The tools that try fixed positions in an order (vega-label,
  QGIS, MapLibre GL JS; ECharts takes the first one it has) try the problem's: top, right,
  bottom, left, then the corners. On these problems vega-label and QGIS keep more readable
  labels with it than with their own orders.
* **Time limits become iteration limits.** ggrepel and adjustText stop after half a second
  and a second by default; then the result depends on the machine. ggrepel runs to its own
  limit of 10,000 iterations instead. adjustText has no limit of its own; it runs 100
  iterations, after which more iterations change its results by at most one readable
  label on these problems.
* **The map engines get what a map maker would set.** QGIS labels points in its
  cartographic mode at a distance from the symbol's bounds, its defaults for points, and
  gets the priorities and the obstacles at its highest weight; it moves labels above and below a point
  toward it by its own margins, so each label gets the distance that keeps it off its point.
  MapLibre GL JS gets the positions as variable anchors and the priority as sort key; it
  collides only labels and icons, so the points, the edges and the outside of the plot reach
  it as icons.

Unlabeled points and edges are *soft* obstacles for Label Anything: covering them costs,
but is allowed. The tools that avoid obstacles know only forbidden areas, so each of them
solves every problem that has such obstacles twice, with them and without them, and the
result with more readable labels counts
([`bench/baselines/README.md`](gh:bench/baselines/README.md) describes each adapter). This
is the only choice made per problem, and it is made only for the other tools, in their
favour: Label Anything solves every problem once per level.

### The measures

The measures say how good a result is for a reader, not how a method reaches it: where it
puts a label and whether it draws a leader are means, not results.

**One number: the readable labels.** Of the labels to be placed, the share that a reader
can read and assign to its point: the label is drawn, stands nearer to its own point
than to any other, and is not lost to a conflict.

**The rest, by reason.** Every label that is not readable has exactly one reason, so the
readable share and the three reasons add up to 100%. The bars in the tables show this split.

| Not readable | because the label |
|---|---|
| **Ambiguous** | stands nearer to another data point, labeled or not, than to its own: a reader cannot tell whose it is. A leader attributes its label. |
| **In conflict** | lies over a labeled point's mark or outside the plot, or is the less important of two labels that overlap, whose leaders cross, or one of which has a leader through the other's text. |
| **Not labeled** | is not drawn. |

A leader may pass through another point, or across a corner of a label's box that the text
leaves empty, such as the space above the lowercase letters after a capital: the leader
still ends at its own point, and the text stays legible.

A label with more than one fault counts once: a conflict of its own first (over a mark,
outside the plot), then ambiguity, then a collision with another label. Of two
labels that collide only the less important one is lost, as if the host removed it: this
puts tools that omit labels and tools that draw every label on one scale. An ambiguous
label is removed before that, so that it costs no other label its place.

**Two measures beside it.**

* **Obstacles covered**: what the labels cost the rest of the picture. Obstacles are what
  a label may cover but should not: here the unlabeled points, the edges of the networks
  and the lines of the line chart. The measure is the share of their area that lies under
  labels, whatever the kind of obstacle: a point counts with the area of its mark, an edge
  with its length times its width. A method that draws fewer labels covers less, so this
  is read next to the readable labels. A problem without obstacles has no value here, and
  the summary's mean is over the problems with obstacles.
* **Time**, below.

The summary averages each share and each method's median solve time across the problems
that every method solved. Every column is coloured by where a value lies
between the worst and the best of that column, on a continuous scale (the time on a
logarithmic one).

### Time

Each method runs on one thread. We time only the solve call, excluding process startup
and file I/O. For each problem we take the median of five timed solves, with one untimed
warm-up per process. The summary reports the arithmetic mean of the problem medians.
Label Anything's time includes measuring the label texts. The other tools receive the
measured boxes.

## What the comparison does not show

<!-- la:bench limits -->

* The comparison covers one problem, point labels of one size. It says nothing about the
  features only some of the tools have; a tool built for one of them may do better there
  than here.
* Twelve problems from eight datasets are a sample. They were chosen as typical uses of
  these tools, but by the authors of one of the methods; one of them, the cars of
  `mtcars`, is the example that ggrepel's and adjustText's own documentation shows.
* Every tool runs at its defaults. Tuned by an expert for a problem, each of them, Label
  Anything included, can do better than shown.
* A label counts as ambiguous when another data point is nearer to it than its own.
  Label Anything follows this rule by default (`placement.own_nearest`); the other tools
  do not know it. Readable and Ambiguous together are the labels that are drawn and free
  of conflicts, the measure without this rule.
* The measures count geometry. Whether a reader finds a picture clearer is a question for
  a study with readers.

## Running it

```sh
python3 -m venv bench/.venv
bench/.venv/bin/pip install -r bench/requirements.txt -r bench/baselines/requirements.txt
cargo build --release --manifest-path rust/Cargo.toml -p label-anything-cli
npm ci && npm run build                              # TypeScript CLI
npm ci --prefix bench/baselines                        # vega-label, d3fc, ECharts, MapLibre GL JS
npx --prefix bench/baselines playwright-core install --with-deps --only-shell chromium
sudo bash bench/baselines/install-r.sh                 # ggrepel (R)
sudo bash bench/baselines/install-qgis.sh              # QGIS (Ubuntu 24.04)
bench/.venv/bin/python -m bench.scenarios fetch        # download and verify the data
bench/.venv/bin/python -m bench.compare build          # build the problems
bench/.venv/bin/python -m bench.compare run --engine rust/target/release/label-anything
mkdocs serve                                           # this page, with your run
```

A run writes `bench-report/compare/`: every result and measure (`results.json`), the
drawings, and what this page shows of them (`page.json`). A tool whose toolchain is not
installed is left out and named as missing. The site built with a run directory —
`bench-report/`, or the one `LA_BENCH_REPORT` names — shows that run here; the published
site shows the run of the latest release or of `main`. A release solves every tool again; a
run of `main` solves Label Anything and takes over the other tools' results on the problems
for which nothing they depend on changed (`--cache`, see `bench/compare/README.md`), and says
so above.

The comparison is separate from the [test suite](test-suite.md), which checks Label
Anything itself before every release: all its features, the parity of its
implementations, and its performance targets.
