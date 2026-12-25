# Unlabeled points

A label beside its mark is never nearer to an unlabeled point than to its own mark, unless
it hides the point entirely; where no place beside the mark allows that, the label takes a
leader. `placement.own_nearest: "items"` keeps the rule to items' marks.

## Context
The own-mark rule (ADR placement/margin) did not count the unlabeled points of a chart: a
label beside an outlier at the edge of a cloud seemed to name a neighbour.

## Decision
The rule and its limits are in spec §4.4.
- **The rule**: a label beside its mark is no nearer to an unlabeled point than to its own
  mark plus the margin, unless it hides the point entirely. Internal labels and labels on
  distant leaders are exempt.
- **As far as it can be met**: without the margin where no place beside the mark keeps it;
  on a leader, which says whose the label is, where no place beside the mark is nearer to
  it at all.
- **Not in a dense field**, with more than one point per em² within the reach of the
  item's leaders: a leader would end among as many points, so the item follows the rule
  for items' marks only.
- **Items with a blank label** are unlabeled points (spec §5.1): a host passes all its
  points with a text for those that matter, and a missing name leaves no empty box behind.

## Consequences
Over the benchmark, the labels made unclear by an unlabeled point drop from 795 to 249,
and none stands beside a neighbour's point; the price is more labels on leaders and a few
lost. Leaders of at most 4 em do not reach out of the middle of a band of dots, so some
labels on leaders still stand near another dot.

## Alternatives
- **The rule in dense fields too**: every label there moved onto a leader among the same
  points, or was lost.
- **A soft cost**: half of the unclear labels stayed.
- **No rule where no place beside the mark is nearer to it**: a place beside the mark costs
  less than a leader, so in a beeswarm 17 of 40 labels stood beside a neighbour's dot.
