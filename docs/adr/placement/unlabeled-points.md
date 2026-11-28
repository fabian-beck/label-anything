# Unlabeled points

A label beside its mark is never nearer to an unlabeled point than to its own mark, by the
margin of the own-mark rule, unless it hides the point entirely.
`placement.own_nearest: "items"` keeps the rule to items' marks.

## Context
The own-mark rule (ADR placement/margin) keeps a label clearly nearer to its own mark than
to the mark of any other item. The unlabeled points of a chart, given as obstacles, did
not count: covering them cost a weight, standing next to them nothing. A label beside an
outlier at the edge of a cloud of points seemed to name a neighbour.

## Decision
- **The rule**: a label beside its mark is infeasible when an unlabeled point comes nearer
  to its box than its own mark plus the margin (spec §4.4). Internal labels and labels on
  distant leaders are exempt.
- **Unlabeled points** are the discs of vector layers and the shapes of class `points` of
  an SVG background.
- **Hide or keep clear**: a point entirely inside the label box is hidden and does not
  compete; hiding it costs its class's weight.
- **Only where it can be met**: the rule holds for an item when one of its 8 fixed
  positions keeps clear of the unlabeled points. In a field of points too dense for that,
  the item's labels follow the rule for items' marks only.
- **`placement.own_nearest: "items"`** keeps the rule to items' marks, for charts whose
  labeled marks look unlike the other points.

## Consequences
Over the benchmark, the labels that are unclear because of an unlabeled point drop from
795 to 249, for 36 of 16,036 labels lost and more labels on leaders.

## Alternatives
- **The rule for every item**: in dense fields every label moved onto a leader, among the
  same points.
- **A soft cost**: half of the unclear labels stayed.
