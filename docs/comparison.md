---
description: Label Anything compared with ggrepel, adjustText, textalloc, vega-label, ECharts, d3fc, QGIS and MapLibre GL JS on charts, maps and networks from open data, every tool at its defaults.
hide:
  - navigation
---

# Comparison

Label Anything next to eight widely used labeling tools, on charts, maps and networks from
open data:

* **The tools:** [ggrepel](https://ggrepel.slowkow.com/),
  [adjustText](https://github.com/Phlya/adjustText),
  [textalloc](https://github.com/ckjellson/textalloc), Vega's
  [label transform](https://vega.github.io/vega/docs/transforms/label/) (vega-label), the
  label layouts of [Apache ECharts](https://echarts.apache.org/) and
  [d3fc](https://github.com/d3fc/d3fc/tree/master/packages/d3fc-label-layout), and the
  labeling engines of [QGIS](https://qgis.org/) and
  [MapLibre GL JS](https://maplibre.org/maplibre-gl-js/docs/).
* **The problem:** one that all of them solve. Points get labels of one line, which must
  not overlap each other or the marks of the points.
* **Fair terms:** every tool gets the same labels, points and priorities, and runs at its
  defaults. The same program scores and draws all results. Avoiding other obstacles is
  [not compared](#settings).

<!-- la:bench run -->

## Summary

<!-- la:bench summary -->

## The tools

What each tool is and how it was configured, by the rules under [Settings](#settings).

<!-- la:bench methods -->

## The problems

<!-- la:bench problems -->

The data come from [Gapminder](https://www.gapminder.org/data/)
([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)), React Native's sources, the test data of
Galaxy's volcano plot tool, the U.S. Bureau of Labor Statistics, OpenFlights.org (ODbL, routes of
2014), Natural Earth, Will Burtin's chart of antibiotics (1951), Donald Knuth's Stanford GraphBase
(*Les Misérables*) and the Flare toolkit. Those of Gapminder, the antibiotics, the films and the
two networks are taken from vega-datasets. All are used under [these licenses](gh:bench/README.md#data-sources-and-licenses).

## Results by measure

<!-- la:bench measures -->

## How it is measured

### The problem

Each item is a point with a round mark and one line of text. The size of the text is
measured once and given to every tool. A label may stand anywhere in the plot or map, with
or without a leader, but not over another label or the mark of a labeled point. It may cover
unlabeled points, edges and lines. Tools that omit labels get the priorities of the items.

### The measures

The measures rate what a reader sees, not how a tool got there. None of them depends on a
default of Label Anything.

A label is **readable** if it is drawn, nearer to its own point than to any other labeled
point, and not in conflict. For every other label, one of three reasons counts, so the four
shares add up to 100%:

| Not readable | The label |
|---|---|
| **Ambiguous** | is nearer to another labeled point than to its own, so that it seems to name that point. A label with a leader is not ambiguous. |
| **In conflict** | lies over the mark of a labeled point or outside the plot, or is the less important of two labels that overlap, whose leaders cross, or of which one has a leader through the text of the other. |
| **Not labeled** | is not drawn. |

Of two labels in conflict, only the less important one is lost, as if it had been removed.
This puts tools that draw every label and tools that omit some on one scale.

**Time** is the median of five solves on one thread, after an untimed warm-up and without
starting the program or reading and writing files. Label Anything's time includes measuring
the texts. For QGIS and MapLibre GL JS, it is the time of drawing the map with its labels,
for ECharts that of laying out the chart.

The [exact definitions](gh:bench/README.md#evaluator-metrics) are on GitHub.

### Settings

Every tool runs at its defaults, Label Anything included: no preset, no tuning per problem.

??? note "Where a tool departs from its defaults, alike on every problem"

    * **What it must be told to solve the problem at all:** the label boxes, the marks to
      avoid, the distance between a mark and its label, the priorities, and switches for
      rules that are off by default, such as omitting a label without room instead of
      drawing it over others. Label Anything is told not to wrap the text and not to place
      a label inside its mark.
    * **The same box at the same distance.** Every tool reserves exactly the label box, 1 px
      from its mark. Where a tool's own padding would keep a label away from its point, it
      is as small as the box allows.
    * **The same order of positions.** Tools that try fixed positions in turn use the
      problem's order: top, right, bottom, left, then the corners. vega-label and QGIS keep
      more readable labels with it than with their own.
    * **Iterations instead of time limits**, so that results do not depend on the machine:
      10,000 for ggrepel, its own limit, and 100 for adjustText.
    * **No obstacles.** No tool is told the unlabeled points, edges and lines, Label
      Anything included. The other tools know obstacles only as forbidden areas, while Label
      Anything can also weigh them as a cost. Comparing them would not be fair.

    Each tool's exact configuration is under [The tools](#the-tools) and
    [on GitHub](gh:bench/baselines/README.md).

## What the comparison does not show

<!-- la:bench limits -->

* The comparison is about point labels of one size. It leaves out what only some tools do,
  such as labels for lines and areas or wrapped text. A tool made for that may do better
  there. The [gallery](gallery.md) shows such pictures by Label Anything.
* The problems are typical uses of these tools, but chosen by the authors of one of them.
* Every tool, Label Anything included, can do better if an expert tunes it for a problem.
* Label Anything keeps each label nearer to its own point than to any other. The other
  tools have no such rule. *Readable* and *Ambiguous* together count the labels without it.
* The measures count geometry. Whether readers find a picture clearer, only a study with
  readers can tell.
