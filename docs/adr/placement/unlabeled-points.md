# Unlabeled points

A label beside its mark is never nearer to an unlabeled point than to its own mark, by the
margin of the own-mark rule where a place beside the mark allows it, unless it hides the
point entirely; where no place beside the mark is nearer to it, the label takes a leader.
`placement.own_nearest: "items"` keeps the rule to items' marks.

## Context
The own-mark rule (ADR placement/margin) keeps a label clearly nearer to its own mark than
to the mark of any other item. The unlabeled points of a chart, given as obstacles, did
not count: covering them cost a weight, standing next to them nothing. A label beside an
outlier at the edge of a cloud of points seemed to name a neighbour. In a beeswarm, whose
dots touch, no place beside a dot is even nearer to it than to its neighbours.

## Decision
- **The rule**: a label beside its mark is infeasible when an unlabeled point comes nearer
  to its box than its own mark plus the margin (spec §4.4). Internal labels and labels on
  distant leaders are exempt.
- **Unlabeled points** are the discs of vector layers and the shapes of class `points` of
  an SVG background.
- **Hide or keep clear**: a point entirely inside the label box is hidden and does not
  compete; hiding it costs its class's weight.
- **As far as it can be met**: the rule holds in full for an item when one of its fixed
  positions keeps clear of the unlabeled points by the margin. When none does, its slider
  positions count too: the rule holds in full when one of them keeps clear, and without
  the margin otherwise.
- **A leader where no place beside the mark will do**: the rule without the margin holds
  even where no place beside the mark is nearer to it than to every point. The label then
  takes a leader, which says whose it is, rather than stand beside a neighbour's point.
- **Not in a dense field**: with more than 64 unlabeled points around the mark, no fixed
  position clear of them and more than one point per em² within the reach of its leaders,
  the item's labels follow the rule for items' marks only: a leader would end among as many
  points. The points of that reach are counted on a grid of 8 × 8 grid cells, made once.
- **`placement.own_nearest: "items"`** keeps the rule to items' marks, for charts whose
  labeled marks look unlike the other points.

## Consequences
Over the benchmark, the labels that are unclear because of an unlabeled point drop from
795 to 249, for 36 of 16,036 labels lost and more labels on leaders. Meeting the rule as
far as a place allows, not only where a fixed position keeps the margin, takes the labels
of the regression suite that are nearer to another point than to their own from 1,919 to
1,831, for 5 labels lost in the three charts it changes; on the benchmark's world map of
airports, 91 of 100 labels are readable where 51 were. Taking a leader where no place beside
the mark is nearer to it leaves no label of the benchmark beside a neighbour's point (23
before): on its beeswarm 36 of 40 labels are readable where 18 were, on the world map of
airports 96 where 91 were. In the three charts of the regression suite it changes,
the labels nearer to another point than to their own drop from 37 to 13, for 7 of 460
labels lost. Leaders of at most 4 em do not reach out of the middle of a band of dots: 14
of the beeswarm's labels on leaders stand within the margin of another dot. Counting the
points of a dense field costs about 2 µs per item (3 % of the solve of 2,000 labels among
10,000 points); elsewhere the solve time does not change. Telling a dense field by the reach
of the leaders as well keeps the rule for the long titles of the comparison's map of films,
whose points lie in clusters with space between them: at the default level all 70 labels
are readable where 61 were, and none stands beside another film. Among points spread evenly, 2.5 to 7.4 per em²
within a leader's reach in the performance targets, nothing changes; there, keeping the rule
costs labels from about 1.5 points per em², and the charts and maps of the regression suite
and the comparison have at most one per em². In the regression suite only the world map of 300
airports changes: at each level 2 or 3 fewer of its labels are nearer to another point than
to their own, with 1 and 2 more placed at `medium` and `high` and 2 fewer at `low`. The
count grid leaves the solve time as it was, also among 100,000 points.

## Alternatives
- **The rule for every item**: in dense fields every label moved onto a leader, among the
  same points.
- **A soft cost**: half of the unclear labels stayed.
- **All or nothing by the 8 fixed positions**: in a bubble chart or a map of airports no
  fixed position keeps the margin for many items, whose labels then stood on a neighbour
  although a slider position was clear.
- **Slider positions in every field**: making and testing them for every item of a dense
  field took a sixth more solve time there, for no label it changed.
- **The rule without the margin in dense fields too**: among 10,000 points, 50 of 200
  labels were lost and the others moved onto leaders.
- **A dense field by the 64 points around the mark alone**: the box of a long label reaches
  over more than 64 points of a cluster that has room for a leader beside it; 9 of the 70
  labels of the map of films stood beside another film's point.
- **The points of the leaders' reach counted one by one**: a tenth more solve time among
  10,000 and 100,000 points spread evenly.
- **No rule where no place beside the mark is nearer to it**: a place beside the mark
  costs less than a leader, so 17 of the beeswarm's 40 labels stood beside a neighbour's
  dot.
- **Labels on those leaders clear of the points too**: 4 of the beeswarm's labels and 2
  of the world airports' were lost, for 18 fewer on a leader near another dot.
