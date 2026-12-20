# Comparison and test suite

The comparison with other labeling tools is a small set of problems of its own, on the problem
every tool solves and at every tool's defaults; the suite that tests Label Anything's
features and guards its releases is separate and compares it with no other tool.

## Context
One suite served two purposes. It tested every feature of the engine before a release —
labels for lines and areas, raster backgrounds, priority modes, animations, problems of
growing size — and it compared the engine with other labeling tools on the same problems.
Most of those problems use features the other tools lack, so their adapters emulated them
or reported "n/a", and a comparison of emulations says little about a tool. The engine ran
with a preset tuned to each problem while the tools ran at their defaults; several measures
used the engine's own thresholds (labels nearer than 0.4 em, a clarity margin of 0.2 em,
its leader clearances); the engine's time was a warm median of seven solves, that of a tool
one cold run; and a method's averages covered the problems it happened to run. The suite
also held problems nobody can label (1,000 airports on one world map) and methods that are
not labeling tools a reader would consider (a simulated-annealing demo from 2013, an
outlier-labeling method reimplemented from its paper).

## Decision
- **Two things.** The *comparison* (`bench/compare`, the documentation's Comparison page)
  compares Label Anything with other tools. The *regression suite* (the rest of `bench/`,
  the Test suite page) tests Label Anything against its own previous releases: features,
  release gates, parity of the implementations, performance targets. They share the
  evaluator, the renderer and the tool adapters.
- **One problem all tools solve.** A problem of the comparison has points with round marks, one
  line of text per point in one type size, priorities, and unlabeled points or edges that
  labels may cover. Nothing else: no wrapping, no label inside its mark, no lines or areas
  to label, no images as obstacles, no animation, no series of growing sizes.
- **Widely used tools.** ggrepel, adjustText, textalloc, vega-label, the label layouts
  of ECharts and d3fc, and the labeling engines of QGIS (PAL) and MapLibre GL JS. No
  reference row of our own (the greedy baseline of the regression suite): the comparison
  compares Label Anything with tools people use. A tool is in when it places labels itself
  (not only draws them where it is told), avoids overlaps automatically, is open source,
  maintained, widely used in its field, and runs headless on Linux from pinned packages.
  The two map engines stand for cartography, where point labeling began: QGIS for the
  desktop GIS (PAL also serves the QGIS server), MapLibre GL JS for web maps (its rules are
  those of Mapbox GL and the native MapLibre SDKs). Both get the problem as a map maker
  would set it: QGIS a data-defined order of positions, the priorities and the obstacles at
  its highest weight; MapLibre variable anchors, the priority as sort key and the points,
  the edges and the outside of the label area as blocking icons, since it collides only
  labels and icons. Tools that need a commercial licence, a desktop session or a
  hand-placed result (Maplex, Illustrator plug-ins), that only draw labels where they are
  told, or that are one more variant of a family already in (Mapbox GL, OpenLayers'
  decluttering, Leaflet plug-ins) are out.
- **Defaults for everyone.** No preset and no per-problem setting for Label Anything; the
  tools' defaults for the tools. Label Anything also runs at its other two levels of
  `placement.aggressiveness`, `low` and `high`; like the tools, it keeps every label at its
  size at every level (ADR placement/aggressiveness). A tool is told what the problem
  states (boxes, marks, distances, priority order) and gets the switches for rules of the
  problem that are off by default (omit rather than overlap). Every tool reserves exactly the label box at the
  problem's distance from its mark: a tool's own space around labels, which would also keep
  a label off its own point (textalloc's margin, ggrepel's box padding, MapLibre's
  paddings), is set as small as the box allows. The tools that try fixed positions in an
  order try the problem's order, not their own. Default time limits become iteration
  limits, so that a result does not depend on the machine: the tool's own limit where it
  has one (ggrepel), else one beyond which its results hardly change (adjustText, 100).
- **Soft obstacles both ways.** A tool that can only forbid an obstacle solves each problem
  with and without the unlabeled points and edges; the result with more readable labels
  counts.
- **Measures of quality, without an engine threshold.** Every point's label has one of
  four outcomes, whose shares add up to 100%: readable, ambiguous (nearer to another
  point than to its own), lost to a conflict, not drawn. An ambiguous label is not a
  readable one, although Label Anything is the only method that follows this rule: the page
  says so, and the sum of the first two is the measure without it. The fifth measure is
  the share of the obstacles' area (the unlabeled points and edges) under labels, the sixth
  the time. How a
  method reaches its result (the distance of its labels, its leaders) is not reported, and
  neither are counts that grow with the size of a problem or tallies of problems won.
  Aggregates are means over the problems every method solved.
- **One timing protocol.** The method's own solve call, one thread, the median of five
  timed solves per problem with one untimed warm-up per process. The summary gives each
  problem equal weight in the arithmetic mean of the medians.
- **The page states losses.** Its summary is computed from the run and names the problems
  on which another tool keeps more labels.

## Consequences
The comparison is eleven problems instead of sixty (thirteen since a connected scatterplot
and a map of films were added: a UMAP layout whose named films lie inside clusters of
unlabeled ones, where no place for a label stands apart, as on the outliers of the other
scatterplots; twelve since the volcano plot names only its 50 most significant genes, not
also its 20) and says nothing about the features only Label Anything has; the Test suite
page shows those without a comparison. At its defaults and without wrapping or internal
labels, Label Anything keeps fewer labels than with a preset, and on crowded scatterplots a
tool that accepts longer distances or overlaps can keep more readable labels. The embedding
scenario, the digitized figures of the outlier-labeling paper, the maps with 1,000 and 3,000
labeled airports, D3-Labeler and the reimplementation of Mumtaz et al. are removed. Scale and
motion remain tests of the regression suite (scenarios 10 and 11), not results of the
comparison.
