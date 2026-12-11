# Benchmark measures

The benchmark measures for every solver whose a label is, what it hides, how close labels
stand and how much clutter they add, with the engine's defaults as thresholds, and measures
text as the engine does.

## Context
The label decisions of 2026-10 (ADR placement/stubs, placement/margin, text/measurement)
started from the economies chart, not from the benchmark, which could not have shown what
was wrong there. Ambiguity counted a label only when another item's shape was strictly
nearer to it than its own. The unlabeled points of a chart given as obstacles never
competed. Covering a mark counted only where the avoidance settings made it a violation.
Labels 0.01 em apart passed every measure. And the benchmark's own text boxes, for the
baselines and the removal test, spanned the font's ascender and descender: 27 % taller
than the engine's at the median. Placing fewer labels to calm a picture (ADR
placement/aggressiveness) needs a measure of what more labels cost: the number of labels
and of leaders, and leader lengths, each tell one part.

The near crossings and parallel leaders of a result (`bench/eval/visual.py`) depended on
the order of its items, as an audit found in 2026-11. The index of the leaders kept one
box per leader, that of the segment added last, so a leader with a bend or an underline
was missed where it was the later leader of a pair and the other leader came close to
another of its segments. Parallel leaders were looked for within 1 em of the earlier
leader's font, although the measure takes the larger font of the two. Two items, one
straight leader ending 3 px from the first segment of an elbow leader, had one near
crossing in one order and none in the other; the hard rule `leader_near` counted the pair
in both.

## Decision
- **Data points** are the marks of point items, labeled or not, and the circles of every
  vector class labels do not ignore.
- **Clarity**: for a label without a leader, the margin by which its own mark is nearer
  than any other data point, in em: *misattributed* below 0, *unclear* below 0.2 em (the
  margin), *weak* below 0.5 em, each capped by the distance between the two points. A
  point entirely under the label is hidden, not a competitor. A label with a leader is
  unclear when another point comes within 0.2 em of its box.
- **Points covered**: data points under a label other than their own, whatever the
  avoidance settings, and those hidden entirely.
- **Label spacing**: labels nearer than 0.4 em to another, and pairs nearer than 0.2 em;
  ties within 0.001 px pass, as in stacked columns.
- **Stubs** are counted.
- **Clutter**: the edge density the labels and leaders add, from their geometry: the
  outline length of the glyphs of every placed text at its font size, twice the length of
  every leader and underline (the two edges of a stroke) and the perimeter of icon and box
  labels, per canvas pixel. Edge density predicts how complex a picture looks (Mack &
  Oliva 2004), visualizations too (Chu et al. 2025), and how clutter slows visual search
  as well as feature congestion and subband entropy do (Rosenholtz, Li & Nakano 2007;
  Henderson, Chanceaux & Smith 2009). Reported with the share of leaders and the edge
  length per label in em; for information, not in the release gate, since more labels add
  clutter.
- **Leader pairs**, the near crossings and the parallel leaders, are counted whatever the
  order of the items: a leader is indexed once, by the box around all its segments and
  its underline, and pairs are looked for within the largest font size of the result (at
  least 4 px), as for the hard rules `leader_near` and `leader_angle`.
- **Measured as the engine does**: text boxes fit the ink (from the outlines' `glyf`
  bounds) with the lines aligned per `align`, and the removal test keeps the engine's
  label spacing and own-mark rule, granting the circles of an SVG background the engine's
  flattening tolerance. Wrapped labels break where the specification says (§5.3): the
  benchmark's own line breaking is tested against the conformance cases of the engines
  (`conformance/text/wrap-*.json`), and so is its expression evaluator
  (`conformance/expr/`).
- **Turned labels and lines.** A label with a `rotation` is tested as the box it is drawn
  as: what it is tested against is turned back into the frame where the label is upright,
  for every conflict, coverage, distance and gap. Before, the evaluator read the reported
  box as if it were upright, which tests a place the label does not take. The labels of
  line anchors (spec §6.5a) get measures of their own, `lines`: the share that lies along
  its line (the others stand beside a point of it, as every tool without line labels puts
  them), the distance from the middle of the line, the angle between label and line, and
  two conflicts counted with the hard violations — a label "along" a line it is farther
  from than its own height, and a label beside its line that lies on it. A label along its
  line is an internal one and takes no part in the clarity measure, as a label inside its
  mark does not. An omitted line item has no candidate in the removal test, whose boxes
  are upright: it counts as untestable, not as an inversion. The bounding box of a turned
  label, the engine's stand-in for soft costs, would count the edge under every label
  along an edge as covered by it; upright candidates for line items would count every
  omitted edge with room beside its middle as an inversion, at a place the engine does
  not use.
- The report and the regression check of the release gate include the new measures, and
  the images of the report mark every instance where it happens, with the
  conflicts: a reader sees what a number counts.

The thresholds are the engine's defaults: every labeler is judged by the picture a reader
sees, not by its own settings.

## Consequences
On the quick suite (2026-10-24, the 9 problems every solver runs), 23.4 % of Label
Anything's labels are unclear (29.5 % before the label decisions), those of the other tools
25–45 %, and none stands nearer than 0.4 em to another label (the other tools up to 54 %).
The 300-airport map holds 142 of the engine's 148 unclear labels, among 2,917 unlabeled
airports that its own-mark rule does not see; on the other 8 problems it has 1.5 %. The
measures add at most 0.1 s to the evaluation of a problem. Earlier results have no values
for them, so the release gate compares them from the next release on.

On 469 results of eight settings of the engine over the benchmark, the clutter measure
agrees with the Canny edge density of the rendered labels and leaders (Pearson r = 0.991;
0.993 for the changes between settings of one problem), which counts a leader as 2.5 times
its length against text outlines, close to the two edges assumed. The share of the canvas
the label boxes cover agrees less (r = 0.961), the number of labels much less (r = 0.601):
a long name or a leader adds more than a short label beside its mark. The 90th percentile
of the edge density in windows of 8 em agrees least (r = 0.840): taking leaders away
raises it where labels then stay in the crowd. The measure counts what labels add, not
what they hide, which `points` and `labels_over` count.

Counting every leader pair (2026-11-14) can only raise the near crossings and the parallel
leaders, and only for results with bent or underlined leaders or with labels of different
font sizes; values measured before are lower bounds. For Label Anything's results on the
66 static problems of the full suite nothing changes: 23 near crossings and no parallel
leaders among 3,654 leaders, before and after, because only 11 of the leaders have a bend
and none an underline. The baselines draw straight leaders of two points without
underlines (`bench/baselines/results.py`), so their near crossings do not change either.

The benchmark's line breaking had drifted from the specification (no acronym rule, among
others: 21 of the 158 break, greedy and balanced cases of a font failed), which the
conformance cases now prevent. Of the 228 problems of the full suite four have wrapped
labels, and one had other boxes than the engine's: on `cbo-rfc-100-svg` two of the 100
class names broke one segment early (`uimanager.` · `UIImplementationProvider` for
`uimanager.UI` · `ImplementationProvider`), 9 and 10 px too wide. With the engine's boxes
(2026-11-14) the other tools place and count differently there (usable labels: textalloc
66 instead of 68, adjustText 55 instead of 59, the others as before; ggrepel not measured),
still behind the engine's 74, whose own numbers do not change. No problem of the quick
suite is affected.

The line measures were first run on 2026-12-11, on two new problems. Of the 72 labeled
edges of `07-node-link/lesmis-edges` the engine places 71, 69 of them along the edge (on
average 0.11 of half the edge from its middle), without a conflict; of the 138 streets of
`06-city-pois/monaco-streets-ink` it named 98, 53 along the street and the others beside a
point of a street that winds under its name or on a leader. Such names read as stray
labels: the scenario now gives the streets abbreviated alternatives and
`line_fallback: none`, and the engine names 68, all along their streets (14 abbreviated),
while 110 instead of 99 of the 375 points of interest keep their labels. The two built-in baselines label every line
as a point (none along). Evaluating the street map, 197 labels of which 53 are turned over
a raster class, takes 3.4 s.
