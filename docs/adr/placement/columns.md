# Columns

Crowds get their labels in a column beside them with fanning leaders, and boundary labels
form one aligned column per side. Both are built after the search.

## Context
Where anchors crowd, as at the ends of a line chart, the positions beside the marks run
out; hand-made charts put such labels in a column beside the crowd. The search cannot find
a column: a candidate is one label, and a column is a joint decision.

## Decision
- **Fans** (`placement.fan`, spec §6.8): after the search, an item left without a label
  seeds a crowd of the items near it, whose labels are stacked beside the crowd. A fan is
  applied only when it places more labels.
- **Boundary columns** (spec §6.6): the labels on a canvas side are stacked again as one
  column aligned towards the picture, and items without a label join it in priority order.
- A column keeps every hard rule and inverts no priority.

## Consequences
Line charts gain most: the unemployment chart of the benchmark labeled all 14 line ends
instead of 10. A crowd surrounded by other marks gets no column, because its leaders would
cross them.

## Alternatives
- **Right-aligned boundary labels**: leaders to ragged label ends come too close to each
  other.
