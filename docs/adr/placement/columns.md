# Columns

Crowds get their labels in a column beside them with fanning leaders, and boundary labels
form one aligned column per side. Both are built after the search.

## Context
Where anchors crowd, as at the ends of a line chart, the positions beside the marks run
out. Hand-made charts put such labels in a column beside the crowd, with one leader each.
The search cannot find a column: a candidate is one label, and a column is a joint
decision, in which one label's slot depends on the others.

## Decision
- **Fans** (`placement.fan`, default `auto`): after the search, an item left without a
  label seeds a crowd of the items near it. Their labels are stacked beside the crowd, on
  a side the seed's `position_order` allows. The fan is applied only when it places more
  labels.
- **Boundary columns**: the labels on a canvas side align on one line facing the picture.
  After the search they are stacked again as one column, and items without a label join
  it one at a time, in priority order.
- **Rules**: a column keeps every hard rule and the label budgets and inverts no priority.
  With `prefix` omission no column adds a label, and the `angles` leader style has no
  fans (spec §6.6, §6.8).
- **Full size**: a label that the ladder shrank to fit beside its mark stands in the
  column at full size, unless only the shrunk size fits there.

## Consequences
Line charts gain most: when fans were added, the unemployment chart of the benchmark
labeled all 14 line ends instead of 10. A crowd surrounded by other marks gets no column,
because its leaders would cross them.

## Alternatives
- **Right-aligned boundary labels**: leaders to ragged label ends come too close to each
  other.
