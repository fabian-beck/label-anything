# Leaders

Leaders keep 0.4 em from other items' marks and from each other, keep out of the text of other
labels, diverge where they start together, stay on the sides an item's position order allows,
and bend at most once.

## Context
Leaders that pass within a pixel or two of each other read as a crossing, and a leader
that runs through another data point seems to point at it. Priority comes before cost, so
a soft cost never prevents a placement: what must not happen has to be a hard rule. A leader
across a corner of another label's box that its text leaves empty is as clear as one beside
the box.

## Decision
- **Clearance from marks** (`avoid.leader.items` hard): every segment stays
  `leaders.clearance` (0.4 em) from the marks of other items (spec §7).
- **Touching marks**: a mark that touches the leader's own mark, within the clearance of
  the leader's start, must only not be crossed. Where marks touch, no leader could start
  clear of both.
- **Through other labels** (`avoid.leader.labels` hard): a leader keeps out of the text of
  other labels, the convex hull of the cells of its glyphs (spec §7), not their whole box. It
  may cross a corner the text leaves empty: above lowercase letters after a capital, beside a
  short last line. Labels without such an outline (icons, boxes, composite and turned labels,
  text the host measures) keep their box.
- **Spacing between leaders** (`avoid.leader.leaders` hard): two leaders conflict when
  they cross or when a vertex of one comes within the clearance of the other.
- **Diverging starts**: leaders of distant labels that start within one font size of each
  other differ in direction by `leaders.min_angle_between` (10°).
- **Position order**: when an item lists fewer than the 8 positions, its distant labels
  keep within 22.5° of the listed directions. End labels of a line chart restricted to
  `right` never go left across the lines.
- **One bend**: orthogonal leaders to boundary and fan labels are `po`, the shape
  [Barth et al. (2019)](https://doi.org/10.1177/1473871618799500) recommend, never the twice-bent `opo`.

## Consequences
On the benchmark, near crossings fell from 1,424 to 1 and leaders touching other marks
from 25,505 to 0. Labels that needed a leader through a crowd are omitted and reported. On the
eleven problems of the comparison, the text outline keeps 13 more readable labels (634
instead of 621; 65 omitted instead of 78), with 8 leaders across an empty corner and none
through text.

## Alternatives
- **A leader–mark rule that the ladder may relax**: 0.9 % more labels, but 11,170 touches
  and 40 near crossings came back.
- **Leaders through other marks** (`avoid.leader.items` soft): 14 more readable labels on the
  comparison, but 24 leaders pass other marks, mostly dots near the leader's end, which it
  then seems to point at. Keeping only the first em of a leader clear of marks gained 1 label.
- **Leaders through other labels at a cost** (`avoid.leader.labels` soft): 9 more readable
  labels on the comparison, but 19 leaders through the text of another label.
