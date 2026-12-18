---
description: Label Anything compared with six widely used labeling tools — ggrepel, adjustText, textalloc, vega-label, ECharts and d3fc — on charts, maps and a network from open data, on the problem all of them solve, at every tool's defaults.
hide:
  - navigation
---

# Benchmark

The benchmark ([`bench/compare`](gh:bench/compare/README.md)) compares Label Anything with
six widely used labeling tools on the problem all of them solve: a set of points, each with
a mark and one line of text, and labels that must not overlap each other or the marks. The
problems are charts, maps and a network built from open data. Every method gets the same
input and runs at its defaults; one evaluator scores every result with exact geometry, and
one renderer draws it.

<!-- la:bench run -->

## Summary

<!-- la:bench summary -->

## The problems

<!-- la:bench problems -->

## Results by measure

<!-- la:bench measures -->

## How it is measured

### One problem for every method

A benchmark problem is what every tool in the comparison can express:

* **Points with marks.** Each item is a point with a round mark and one line of text; the
  box of the text is measured once and handed to every tool.
* **Labels beside their marks.** A label may stand anywhere outside the marks, with or
  without a line to its point. It may not overlap another label or the mark of a labeled
  point, and it stays inside the plot or map.
* **Priorities.** Every item has a priority; a tool that omits labels is told the order.
* **Unlabeled points and edges** are in the picture of most problems: the other points of
  a scatterplot, the other airports of a map, the edges of the network. A label may cover
  them, at a cost to the reader that the benchmark measures.

What only some tools do is left out: labels for lines and areas, labels inside their
marks, wrapped or shortened text, several type sizes, images as background, labels that
move with their points. The [test suite](test-suite.md) shows these for Label Anything
alone.

### The methods

Label Anything, the six tools, and `greedy` as a reference row: the first free of eight
positions around each point, in priority order.

<!-- la:bench methods -->

### Settings

Every method runs at its defaults, Label Anything included: no preset, no tuning per
problem. Two kinds of exceptions apply to every problem alike:

* **What a tool must be told to solve the problem at all**: the label boxes, the marks and
  points to avoid, the distance between a mark and its label, the order of priority, and
  the switches for rules of the problem that are off by default: that a label without room
  is omitted instead of drawn over others (textalloc's `draw_all=False`, ECharts'
  `hideOverlap`), and that leader lines keep off labels and each other (textalloc). The
  table above names them for every tool. Label Anything is told not to wrap the text and
  not to place a label inside its mark, which the other tools cannot do.
* **Time limits become iteration limits.** ggrepel and adjustText stop after half a second
  and a second by default; then the result depends on the machine. Both run to their
  iteration limits instead (10,000 and 100).

Unlabeled points and edges are *soft* obstacles for Label Anything: covering them costs,
but is allowed. The tools that avoid obstacles know only forbidden areas, so each of them
solves every problem twice, with these obstacles and without them, and the result with
more usable labels counts ([`bench/baselines/README.md`](gh:bench/baselines/README.md)
describes each adapter).

### The measures

The measures say how good a result is for a reader, not how a method reaches it: where it
puts a label and whether it draws a leader are means, not results. Nothing in them depends
on a setting of Label Anything. Each is a share, so that problems of different sizes
compare, and each answers one question:

| Measure | Question | Share of |
|---|---|---|
| **Usable** | How many points get a label a reader can use? | the points to label |
| **In conflict** | How many of the labels collide in the picture as the method returns it? | the labels drawn |
| **Misattributed** | How many of the labels would a reader take for another point's? | the labels drawn |
| **Hidden** | How much of the rest of the data do the labels cover? | the unlabeled points and edges |

* **Usable**, the main measure: the labels that remain when every conflict is resolved in
  priority order. A label over a mark or outside the plot is dropped; of two labels that
  overlap or whose leaders cross, the less important one is dropped. This puts tools that
  omit labels and tools that draw every label on one scale.
* **In conflict**: a label counts when it overlaps another label or a labeled point's
  mark, lies outside the plot, or has a leader that crosses another leader, a label or a
  mark. Usable says what is left after cleaning up; this says how much there is to clean
  up.
* **Misattributed**: a label counts when it stands nearer to another data point, labeled
  or not, than to its own. A leader attributes its label.
* **Hidden**: of the unlabeled points, the mean share of a point's mark that lies under a
  label, every point counting the same; of the edges of the network, the share of their
  length under a label.

Usable is the only measure that rewards drawing a label. The other three describe the
picture as drawn, and a method that draws fewer labels collides less and hides less, so
they are read next to Usable, never alone. **Time** is the fifth column.

A method's row in the summary is the mean of each share over the problems that every
method solved, and the median of the time. The colour of a value shows where it lies
between the worst and the best value of its column, on a continuous scale (the time on a
logarithmic one).

### Time

The time is that of the method's own solve call, on one thread, without starting a
process and without reading and writing files: the median of five solves after one
warm-up solve in the same process. A solve that takes longer than two seconds is measured
once. Label Anything's time includes measuring the label texts; the other tools are
handed the boxes.

## What the comparison does not show

<!-- la:bench limits -->

* The comparison covers one problem, point labels of one size. It says nothing about the
  features only some of the tools have; a tool built for one of them may do better there
  than here.
* Eight problems from five datasets are a sample. They were chosen as typical uses of
  these tools, but by the authors of one of the methods.
* Every tool runs at its defaults. Tuned by an expert for a problem, each of them, Label
  Anything included, can do better than shown.
* The measures count geometry. Whether a reader finds a picture clearer is a question for
  a study with readers.

## Running it

```sh
python3 -m venv bench/.venv
bench/.venv/bin/pip install -r bench/requirements.txt -r bench/baselines/requirements.txt
npm ci --prefix bench/baselines                        # vega-label, d3fc, ECharts (Node.js)
sudo bash bench/baselines/install-r.sh                 # ggrepel (R)
bench/.venv/bin/python -m bench.scenarios fetch        # download and verify the data
bench/.venv/bin/python -m bench.compare build          # build the problems
bench/.venv/bin/python -m bench.compare run --engine rust/target/release/label-anything
mkdocs serve                                           # this page, with your run
```

A run writes `bench-report/compare/`: every result and measure (`results.json`), the
drawings, and what this page shows of them (`page.json`). A tool whose toolchain is not
installed is left out and named as missing. The site built with a run directory —
`bench-report/`, or the one `LA_BENCH_REPORT` names — shows that run here; the published
site shows the run of the latest release or of the weekly run of `main`.

The benchmark is separate from the [test suite](test-suite.md), which checks Label
Anything itself before every release: all its features, the parity of its
implementations, and its performance targets.
