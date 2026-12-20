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

Label Anything also runs at its other two aggressiveness levels. The code is in
[`bench/compare`](gh:bench/compare/README.md).

<!-- la:bench run -->

## Summary

<!-- la:bench summary -->

## The tools

What each tool is and how it was configured. [Settings](#settings) gives the rules behind
the configurations.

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

### One problem for every tool

A problem of the comparison is what every tool can express:

* **Points with marks.** Each item is a point with a round mark and one line of text. The
  box of the text is measured once and handed to every tool.
* **Labels beside their marks.** A label may stand anywhere outside the marks, with or
  without a line to its point. It may not overlap another label or the mark of a labeled
  point. It stays inside the plot or map; the line chart keeps a strip right of its plot
  free for the labels.
* **Priorities.** Every item has a priority. A tool that omits labels is told the order.
* **Unlabeled points and edges** are in most pictures: other points of a scatterplot,
  other airports of a map, the edges of a network, the lines of a line chart. A label may
  cover them, at a cost that the comparison measures.

What only some tools do is left out: labels for lines and areas, labels inside marks,
wrapped or shortened text, several type sizes, labels in the margins, image backgrounds as
obstacles, and labels that must stay in place while the view zooms or moves. So are
problems at growing sizes, which are experiments rather than a comparison. The
[gallery](gallery.md) shows all of these for Label Anything alone.

### The measures

The measures rate a result for a reader. Where a tool puts a label, and whether it draws a
leader, are means, not results. None of the measures uses a threshold from Label
Anything's defaults: the test suite's measures that do, such as labels too close together,
are not part of the comparison.

**Readable labels** is the headline number: the share of labels that a reader can read
and assign to their points. Such a label is drawn, stands nearer to its own point than to
any other, and is not lost to a conflict.

Every other label has exactly one reason, so the readable share and the three reasons add
up to 100%. The bars in the tables show this split.

| Not readable | because the label |
|---|---|
| **Ambiguous** | stands nearer to another data point, labeled or not, than to its own: a reader cannot tell whose it is. A leader attributes its label. |
| **In conflict** | lies over a labeled point's mark or outside the plot. Or it is the less important of two labels that overlap, whose leaders cross, or one of which has a leader through the other's text. |
| **Not labeled** | is not drawn. |

A leader may pass through another point. It may also cross an empty corner of a label's
box, such as the space above the lowercase letters after a capital. The leader still ends
at its own point, and the text stays legible.

A label with several faults counts once. Its own conflict comes first (over a mark,
outside the plot), then ambiguity, then a collision with another label. Of two labels that
collide, only the less important one is lost, as if the host removed it. This puts tools
that omit labels and tools that draw every label on one scale. An ambiguous label is
removed before that, so that it costs no other label its place.

**Obstacles covered** is what the labels cost the rest of the picture. Obstacles are what
a label may cover but should not, such as unlabeled points, edges and lines. The measure is the share
of their area that lies under labels. A point counts with the area of its mark, an edge
with its length times its width. A label covers what lies under its text (the outline of
its ink), not an empty corner of its box. A tool that draws fewer labels covers less, so
read this next to the readable labels.

**Time.** Each tool runs on one thread. Only the solve call is timed, without process
startup and file I/O. Per problem, the time is the median of five solves, after one
untimed warm-up per process. Label Anything's time includes measuring the label texts; the
other tools receive the measured boxes. For the two map engines, the call is a whole job:
for QGIS one rendering of the map, which draws only the marks besides the labels; for
MapLibre GL JS everything from handing over the data until the map is idle, one frame
drawn with WebGL in software included.

The summary averages each share and each tool's median time over the problems that every
tool solved. Each column is coloured by where a value lies between the worst and the best
of that column, on a continuous scale (a logarithmic one for time).

### Settings

Every tool runs at its defaults, Label Anything included: no preset, no tuning per problem.
Label Anything also runs at the other two values of
[`placement.aggressiveness`](reference/defaults.md#aggressiveness). They are `low` (no long
leaders, more room around each label) and `high` (less room, a finer search for the
directions of leaders). At every level, like every tool, it keeps each label at its size.
The findings are those of the default, `medium`.

??? info "The exceptions, which apply to every problem alike"

    * **What a tool must be told to solve the problem at all.** That is the label boxes,
      the marks and points to avoid, the distance between a mark and its label, and the
      order of priority. It includes switches for rules that are off by default. A label
      without room is omitted instead of drawn over others (textalloc's `draw_all=False`,
      ECharts' `hideOverlap`). Leader lines keep off labels and each other (textalloc). [The tools](#the-tools) names them for every tool. Label Anything
      is told not to wrap the text and not to place a label inside its mark, which the
      other tools cannot do.
    * **The same box at the same distance.** Every tool reserves exactly the label box and
      keeps it 1 px from its mark, the problem's distance. A tool's own space around a
      label would also keep the label off its own point. So it is set as small as the box
      allows: textalloc's `margin` is 0.5 px instead of 0.8% of the plot's width. ggrepel's
      `box.padding` is 1.6–3.2 px instead of 3.6 px. MapLibre's `text-padding` and
      `icon-padding` are 0 instead of 2 px. Label Anything keeps the spacing of its level:
      at `medium`, 0.4 em between labels and 0.2 em from other marks. That is half as much
      at `high`, and 0.6 em and 0.3 em at `low`.
    * **One order of positions.** vega-label, QGIS and MapLibre GL JS try fixed positions in
      an order; ECharts takes the first one it has. They all try the problem's order: top,
      right, bottom, left, then the corners. On these problems vega-label and QGIS keep
      more readable labels with it than with their own orders.
    * **Iteration limits instead of time limits.** By default ggrepel stops after half a
      second and adjustText after a second, so their results depend on the machine.
      ggrepel runs to its own limit of 10,000 iterations instead. adjustText has no limit
      of its own, and runs 100 iterations. More iterations change its results by at most
      one readable label on these problems.
    * **The map engines get what a map maker would set.** QGIS labels points in its
      cartographic mode, at a distance from the symbol's bounds, its defaults for points.
      It gets the priorities, and the obstacles at its highest weight. It moves labels
      above and below a point toward it by its own margins, so each label gets the
      distance that keeps it off its point. MapLibre GL JS gets the positions as variable
      anchors and the priority as sort key. It collides only labels and icons, so the
      points, the edges and the outside of the plot reach it as icons.

    Unlabeled points and edges are *soft* obstacles for Label Anything: covering them
    costs, but is allowed. The other tools that avoid obstacles know only forbidden areas.
    So each of them solves every problem twice, with these obstacles and without, and the
    result with more readable labels counts. On a tie, the one with fewer conflicts counts,
    then the one with the obstacles.
    [`bench/baselines/README.md`](gh:bench/baselines/README.md) describes each adapter.
    This is the only choice made per problem, and it is made only for the other tools, in
    their favour. Label Anything solves every problem once per level.

## What the comparison does not show

<!-- la:bench limits -->

* The comparison covers one problem: point labels of one size. It says nothing about the
  features only some tools have, and a tool built for one of them may do better there.
* Fourteen problems from eight datasets are a sample. They were chosen as typical uses of
  these tools, but by the authors of one of them.
* Every tool runs at its defaults. Tuned by an expert for a problem, each of them can do
  better than shown, Label Anything included.
* A label counts as ambiguous when another data point is nearer to it than its own. Label
  Anything follows this rule by default (`placement.own_nearest`); the other tools do not
  know it. *Readable* and *Ambiguous* together measure the labels without this rule: drawn
  and free of conflicts.
* The measures count geometry. Whether readers find a picture clearer is a question for a
  study with readers.

## Running it

[`bench/compare/README.md`](gh:bench/compare/README.md) lists the tools to install and the
commands. A run writes `bench-report/compare/`. A site built with that directory, or with
the one `LA_BENCH_REPORT` names, shows the run on this page.

The published site shows the run of the latest release or of `main`. A release solves
every tool again. A run of `main` solves Label Anything, and takes over the other tools'
results where nothing they depend on changed; the run's note above says so.
