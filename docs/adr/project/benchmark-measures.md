# Benchmark measures

The evaluator measures for every solver whose a label is, what it hides, how close labels
stand and how much clutter they add, with the engine's defaults as thresholds, and measures
text as the engine does.

## Context
The benchmark could not show what a reader saw as wrong in a result. It counted a label
as ambiguous only when another item's shape was strictly nearer to it than its own,
ignored unlabeled points, and let labels 0.01 em apart pass. Its own text boxes were
taller than the engine's, and nothing measured what more labels cost a picture.

## Decision
The evaluator (`bench/eval`; `bench/README.md` defines each measure) judges every labeler
by the picture a reader sees, not by its own settings:

- **Data points** are the marks of point items, labeled or not, and the circles of every
  vector class labels do not ignore.
- **Clarity**: the margin by which a label's own mark is nearer than any other data
  point: *misattributed* below 0, *unclear* below 0.2 em (the engine's margin), *weak*
  below 0.5 em.
- **Ambiguous in the comparison**: a label that another *labeled* point is nearer to than
  its own reads as that point's. An unlabeled point has no label to be mistaken for: a
  label over or beside it costs the picture an obstacle, which the comparison measures as
  covered. The suite's clarity measures keep every data point, as the engine's rule does
  (ADR placement/unlabeled-points).
- **Points covered**: data points under a label other than their own, whatever the
  avoidance settings. A label covers what lies under its text, outlined as for leaders
  (below): a point in a corner of its box that the text leaves empty stays visible.
- **Label spacing**: labels nearer than 0.4 em to another.
- **Clutter**: the edge density the labels and leaders add, computed from their geometry.
  Edge density predicts how complex a picture looks and how clutter slows visual search
  (Mack & Oliva 2004; Rosenholtz, Li & Nakano 2007; Henderson, Chanceaux & Smith 2009;
  Chu et al. 2025). Reported, not gated, since more labels add clutter.
- **Leader pairs** (near crossings, parallel leaders) are counted whatever the order of
  the items.
- **Leaders over marks and labels**: a leader through another label's text is a conflict.
  Through another mark, or across a corner of a label's box that its text leaves empty, it
  is none: the leader still ends at its own point, and the text stays legible. The text is
  outlined as the engine outlines it (spec §7). A leader that passes or crosses a mark only
  breaks the engine's clearance, a spacing rule.
- **Measured as the engine does**: text boxes fit the ink, and the benchmark's line
  breaking is tested against the engines' conformance cases.
- **Turned labels and lines**: a label with a `rotation` is tested as the box it is drawn
  as, for every conflict, coverage and distance. The labels of line anchors have measures
  of their own (`lines`): the share along its line, the distance from the line's middle,
  the angle between label and line, and two conflicts counted with the hard violations (a
  label far from the line it is said to lie along, a label beside its line that lies on
  it). An omitted line item is untestable in the removal test, not an inversion.

## Consequences
The Test suite page and, clutter aside, the release gate include these measures, and the
page's images mark every instance counted. The benchmark against other tools reports only
measures without one of the engine's thresholds (ADR project/benchmark-scope). The clutter measure agrees with the Canny edge
density of the rendered labels and leaders (r = 0.991); the number of labels agrees much
less (r = 0.601). Since leaders over marks and empty corners are no conflicts, textalloc
keeps 40 more readable labels on the comparison (519 instead of 479), adjustText 9 and
ggrepel 5. Since an unlabeled point makes no label ambiguous, the other tools' ambiguous
labels on the 13 problems fell from 679 to 218 in a run without ggrepel and QGIS (ECharts
146 to 21, d3fc 210 to 54), most on the airport maps, the film map and the scatterplots;
Label Anything had none before or after.

## References
- Chu, Qiu, Ling, Jiang, Laramee, Sedlmair, Chen (2025). What makes a visualization image
  complex? *IEEE Transactions on Visualization and Computer Graphics*.
  [doi:10.1109/TVCG.2025.3633827](https://doi.org/10.1109/TVCG.2025.3633827)
- Henderson, Chanceaux, Smith (2009). The influence of clutter on real-world scene search.
  *Journal of Vision* 9(1):32.
  [doi:10.1167/9.1.32](https://doi.org/10.1167/9.1.32)
- Mack, Oliva (2004). Computational estimation of visual complexity. Presentation at
  Object, Perception, Attention, and Memory (OPAM) 2004; no DOI.
- Rosenholtz, Li, Nakano (2007). Measuring visual clutter. *Journal of Vision* 7(2):17.
  [doi:10.1167/7.2.17](https://doi.org/10.1167/7.2.17)
