# Leaders

Leaders keep 0.4 em from other items' marks and from each other, keep out of the text of
other labels, diverge where they start together, stay on the sides an item's position
order allows, bend at most once, and run horizontal, vertical or diagonal where they can.

## Context
Leaders that pass within a pixel or two of each other read as a crossing, and a leader
through another data point seems to point at it. Priority comes before cost, so what must
not happen has to be a hard rule.

Leaders that keep all these rules can still look chaotic: with 16 directions to choose from,
each label took its cheapest one, and neighbouring leaders agreed in direction hardly more
often than random ones. Pictures without leaders, with leaders in one or two directions, or
with a column's fan look calm, however many sides the labels stand on.

## Decision
Hard rules (spec §7):
- **Clearance**: `leaders.clearance` (0.4 em) from other items' marks and from other
  leaders, which they do not cross. A mark touching the leader's own must only not be
  crossed, since no leader could start clear of both.
- **Out of other labels' text**, the outline of its glyphs rather than its box: a leader
  across a corner the text leaves empty reads as clearly as one beside the box.
- **Diverging starts**: leaders that start close together differ in direction by
  `leaders.min_angle_between`.
- **Position order**: an item that lists fewer than the 8 positions keeps its leaders near
  the listed directions.
- **One bend**: orthogonal leaders to boundary and fan labels are `po`, as
  [Barth et al. (2019)](https://doi.org/10.1177/1473871618799500) recommend, never `opo`.

A preference (spec §6.4):
- **Few directions**: a straight leader off the multiples of 45° ranks far behind the
  others, and so does a bow of the style `curved`. It is a fixed preference, not a comparison with the neighbours: leaders that keep
  to the same four directions run parallel without looking at each other.

## Consequences
On the benchmark, near crossings fell from 1,424 to 1 and leaders touching other marks
from 25,505 to 0. Labels that needed a leader through a crowd are omitted and reported.
The preference halves the leaders in other directions; on the comparison's pictures, stray
leaders (ADR project/benchmark-measures) fall from 52 % to 34 %. As many labels are placed
(at `placement.aggressiveness` `high` 0.4 % fewer), but slightly more of them stand nearer
to another item's mark than to their own (9.2 %, before 8.5 %). With `prefix` omission,
which ends at the first item without a place, single pictures change much, in both
directions: a map of Europe went from 247 to 192 labels, a beeswarm from 27 to 40.

## Alternatives
- **Rules that the ladder may relax**: 0.9 % more labels, but the touches and near
  crossings came back.
- **Only 8 directions**, or the others only for labels without a place: 0.3 to 2.5 % fewer
  labels, as a leader can no longer turn a little to make room for another label.
- **Only diagonals**: calmer still, but 7.5 % fewer labels. As a further preference among the
  four directions, no visible gain.
- **Leaders through other marks or labels at a cost**: a few more readable labels, but
  leaders that seem to point at the dots they pass, or run through text.
