# Columns

Crowds get their labels in a column beside them with fanning leaders, and boundary
labels form one aligned column per side. Fans are built before the local search and after
it, boundary columns after it.

## Context
Where anchors crowd, as at the ends of a line chart, the positions beside the marks run
out; hand-made charts put such labels in a column beside the crowd. The search cannot find
a column: a candidate is one label, and a column is a joint decision.

## Decision
- **Fans** (`placement.fan`, spec §6.8): an item left without a label seeds a crowd of
  the items near it, whose labels are stacked beside the crowd. A fan is applied only
  when it places more labels. Its leaders are up to 45° steep, steeper where they would be
  longer than `leaders.max_length`; where even that does not do, the least important labels
  stay out until the column is short enough.
- **Boundary columns** (spec §6.6): the labels on a canvas side are stacked again as one
  column aligned towards the picture, and items without a label join it in priority order.
- **One by one where the whole column does not fit**: with 30 labels, one leader that would
  pass too close to a mark was enough to refuse most columns. Their labels move onto the
  column's line where they can; ragged ends show more than uneven gaps.
- **Fans first**: a first pass of fans comes before the local search, which would look in
  vain for room there. With a warm start there is only the second one: the search first
  mends the columns there are, as a new column would move all its labels.
- A column keeps every hard rule and inverts no priority. The local search leaves a
  built column as it is and makes room around it.

## Consequences
Line charts gain most: the unemployment chart of the benchmark labeled all 14 line ends
instead of 10. A crowd surrounded by other marks gets no column, because its leaders would
cross them.

## Alternatives
- **Matching a fan's labels to its slots by total leader length**: it changed no picture;
  the anchors' vertical order is as good. Boundary columns, far from their anchors, need it.
- **Shrunk labels in a column at full size only** (with the ladder step `shrink`): line
  charts lose a label or two and the straight column; it is the second try.
- **Boundary columns before the search**: it pulls labels out of a column again; held in
  place, the column takes the room that other labels need.
- **Right-aligned boundary labels**: leaders to ragged label ends come too close to each
  other.
