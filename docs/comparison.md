---
description: Label Anything compared with eight widely used labeling tools — ggrepel, adjustText, textalloc, vega-label, ECharts, d3fc, QGIS and MapLibre GL JS — on charts, maps and networks from open data, at every tool's defaults.
hide:
  - navigation
---

# Comparison

How Label Anything does next to eight widely used labeling tools, on charts, maps and
networks built from open data:

* **The tools:** [ggrepel](https://ggrepel.slowkow.com/),
  [adjustText](https://github.com/Phlya/adjustText),
  [textalloc](https://github.com/ckjellson/textalloc), Vega's
  [label transform](https://vega.github.io/vega/docs/transforms/label/) (vega-label), the
  label layouts of [Apache ECharts](https://echarts.apache.org/) and
  [d3fc](https://github.com/d3fc/d3fc/tree/master/packages/d3fc-label-layout), and the
  labeling engines of [QGIS](https://qgis.org/) and
  [MapLibre GL JS](https://maplibre.org/maplibre-gl-js/docs/).
* **The problem:** the one all of them solve. Points with a mark and one line of text get
  labels that must not overlap each other or the marks.
* **Fair terms:** every tool gets the same input and runs at its defaults. One evaluator
  scores every result with exact geometry, and one renderer draws it.

<!-- la:bench run -->

## Summary

<!-- la:bench summary -->

## The tools

What each tool is and how it was configured, by the rules under [Settings](#settings).

<!-- la:bench methods -->

## The problems

<!-- la:bench problems -->

The data come from React Native's sources, the test data of Galaxy's volcano plot tool,
vega-datasets, the U.S. Bureau of Labor Statistics, OpenFlights.org (ODbL) and Natural
Earth. [`bench/README.md`](gh:bench/README.md#data-sources-and-licenses) lists the sources
and their licenses.

## Results by measure

<!-- la:bench measures -->

## How it is measured

### The problem

Each item is a point with a round mark and one line of text, whose box is measured once and
handed to every tool. A label may stand anywhere in the plot or map, with or without a
leader, but not over another label or the mark of a labeled point. Tools that omit labels
are told the items' priorities. Unlabeled points, edges and lines may be covered, at a
cost.

### The measures

The measures rate what a reader sees, not how a tool got there. None of them uses a
threshold from Label Anything's defaults.

**Readable labels** is the headline number: the share of labels that a reader can read and
assign to their points. Such a label is drawn, stands nearer to its own point than to any
other labeled point, and is not lost to a conflict. Every other label is not readable for exactly one
reason, so the readable share and the three reasons add up to 100%:

| Not readable | because the label |
|---|---|
| **Ambiguous** | stands nearer to another labeled point than to its own: it reads as that point's label. A leader attributes its label. An unlabeled point has no label to be mistaken for: a label over it covers an obstacle. |
| **In conflict** | lies over a labeled point's mark or outside the plot, or it is the less important of two labels that overlap, whose leaders cross, or one of which has a leader through the other's text. |
| **Not labeled** | is not drawn. |

Of two labels that collide, only the less important one is lost, as if the host removed it.
This puts tools that omit labels and tools that draw every label on one scale.

**Obstacles covered** is what the labels cost the rest of the picture: the share of the
area of the unlabeled points, edges and lines that lies under the text of labels. A tool
that draws fewer labels covers less, so read it next to the readable labels.

**Time** is the median of five solves on one thread, after an untimed warm-up. Only the
solve call is timed, without process startup and file input or output. Label Anything's
time includes measuring the label texts; the other tools are handed the measured boxes. For
QGIS and MapLibre GL JS, it is the time of drawing the map with its labels.

[`bench/README.md`](gh:bench/README.md#evaluator-metrics) has the exact definitions.

### Settings

Every tool runs at its defaults, Label Anything included: no preset, no tuning per problem.
Label Anything also runs at `low` and `high`, the other two values of
[`placement.aggressiveness`](reference/defaults.md#aggressiveness); the findings are those
of the default, `medium`.

??? info "Where a tool departs from its defaults, alike on every problem"

    * **What a tool must be told to solve the problem at all:** the label boxes, the marks
      to avoid, the distance between a mark and its label, the priorities, and switches
      for rules that are off by default, such as omitting a label without room instead of
      drawing it over others. Label Anything is told not to wrap the text and not to place
      a label inside its mark.
    * **The same box at the same distance.** Every tool reserves exactly the label box, 1 px
      from its mark. Where a tool's own padding would keep a label off its own point, it is
      set as small as the box allows.
    * **The same order of positions.** Tools that try fixed positions in turn try the
      problem's order: top, right, bottom, left, then the corners. vega-label and QGIS keep
      more readable labels with it than with their own.
    * **Iterations instead of time limits**, so that results do not depend on the machine:
      ggrepel runs to its own limit of 10,000 iterations, adjustText 100 iterations.
    * **Obstacles both ways.** For Label Anything, unlabeled points and edges are soft
      obstacles: covering them costs, but is allowed. The other tools know only forbidden
      areas. So each tool that can avoid obstacles is shown twice: avoiding the unlabeled
      points and edges, where it may lose labels to them, and ignoring them, where its
      labels cover them freely. Neither result is chosen for it; both are measured.
      ECharts and d3fc avoid no obstacles and are shown once.

    Each tool's exact configuration is under [The tools](#the-tools) and in
    [`bench/baselines/README.md`](gh:bench/baselines/README.md).

## What the comparison does not show

<!-- la:bench limits -->

* The comparison covers one problem: point labels of one size. It leaves out what only some
  tools do, such as labels for lines and areas or wrapped text, and a tool built for that
  may do better there. The [gallery](gallery.md) shows such problems for Label Anything.
* The problems are a sample. They were chosen as typical uses of these tools, but by the
  authors of one of them.
* Tuned by an expert for a problem, each tool can do better than at its defaults, Label
  Anything included.
* By default, Label Anything keeps each label nearer to its own point than to any other
  (`placement.own_nearest`); the other tools do not know this rule. *Readable* and
  *Ambiguous* together count the labels without it: drawn and free of conflicts.
* The measures count geometry. Whether readers find a picture clearer is a question for a
  study with readers.

## Running it

[`bench/compare/README.md`](gh:bench/compare/README.md) lists the tools to install and the
commands. The published site shows the run of the latest release or of `main`.
