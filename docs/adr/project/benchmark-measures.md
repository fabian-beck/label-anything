# Benchmark measures

The evaluator judges every solver by what a reader sees: whose each label is, what it
hides, how close labels stand and how much clutter they add, with the engine's defaults as
thresholds and text measured as the engine measures it.

## Context
The benchmark could not show what a reader saw as wrong in a result: it ignored unlabeled
points, let labels 0.01 em apart pass, and nothing measured what more labels cost a
picture.

## Decision
The evaluator (`bench/eval`; `bench/README.md` defines each measure) judges the picture,
not a labeler's own settings:
- **Clarity**: how much nearer a label's own mark is than any other data point, labeled or
  not; below 0 the label is misattributed, below the engine's margin unclear.
- **Ambiguous in the comparison**: a label that another *labeled* point is nearer to than
  its own reads as that point's. An unlabeled point has no label to be mistaken for: a
  label over it covers an obstacle, which the comparison measures as such. The suite's
  clarity keeps every data point, as the engine's rule does (ADR placement/unlabeled-points).
- **Points covered** by labels other than their own, whatever the avoidance settings, and
  labels nearer than the engine's spacing.
- **Clutter**: the edge density that labels and leaders add, which predicts how complex a
  picture looks and how clutter slows visual search (Mack & Oliva 2004; Rosenholtz, Li &
  Nakano 2007; Henderson, Chanceaux & Smith 2009; Chu et al. 2025). Never counted
  as better or worse, since more labels add clutter.
- **Leader disorder**: how much a leader differs from the three nearest in direction, length
  and the line its label stands on, which makes a picture look chaotic. It is local, so a
  fan that turns little by little counts as ordered. The engine lowers the same quantity
  (ADR placement/alignment); it shows how far that gets, not that readers agree. Rejected,
  as they do not tell calm pictures from chaotic ones: the entropy of all directions, and
  the share of leaders parallel to a neighbour or at a multiple of 45°.
- **Leaders**: one through another label's text is a conflict; one past another mark or
  across an empty corner of a box is not, since it still ends at its own point.
- **Measured as the engine does**: text boxes fit the ink, and turned and line labels are
  tested as drawn.

## Consequences
The regression suite and its comparison with an earlier run use these measures; the
comparison with other tools uses only those without an engine threshold (ADR
project/benchmark-scope). The clutter measure agrees with the edge density of the rendered
labels and leaders (r = 0.991), the number of labels much less (r = 0.601).

## References
- Chu, Qiu, Ling, Jiang, Laramee, Sedlmair, Chen (2025). What makes a visualization image
  complex? *IEEE Transactions on Visualization and Computer Graphics*.
  [doi:10.1109/TVCG.2025.3633827](https://doi.org/10.1109/TVCG.2025.3633827)
- Henderson, Chanceaux, Smith (2009). The influence of clutter on real-world scene search.
  *Journal of Vision* 9(1):32. [doi:10.1167/9.1.32](https://doi.org/10.1167/9.1.32)
- Mack, Oliva (2004). Computational estimation of visual complexity. Object, Perception,
  Attention, and Memory (OPAM) 2004.
- Rosenholtz, Li, Nakano (2007). Measuring visual clutter. *Journal of Vision* 7(2):17.
  [doi:10.1167/7.2.17](https://doi.org/10.1167/7.2.17)
