# Leaders

Leaders keep 0.4 em from other items' marks and from each other, keep out of the text of
other labels, diverge where they start together, stay on the sides an item's position
order allows, and bend at most once.

## Context
Leaders that pass within a pixel or two of each other read as a crossing, and a leader
through another data point seems to point at it. Priority comes before cost, so what must
not happen has to be a hard rule.

## Decision
Hard rules (spec §7):
- **Clearance**: 0.4 em, whatever the label margin, from other items' marks and from other
  leaders, which they do not cross. A mark touching the leader's own must only not be
  crossed, since no leader could start clear of both; in a column, so must marks and starts
  up to √2 clearances away, since its leaders are up to 45° steep and would pass them at
  less than one.
- **Out of other labels' text**, the outline of its glyphs rather than its box: a leader
  across a corner the text leaves empty reads as clearly as one beside the box. It stays
  0.05 em clear of the glyphs, enough for a line 1 px wide not to touch them.
- **Diverging starts**: leaders that start close together differ in direction by
  at least 10°.
- **Position order**: an item that lists fewer than the 8 positions keeps its leaders near
  the listed directions.
- **One bend**: orthogonal leaders to boundary and fan labels run along the side and then
  straight into the label (`po`). A second bend (`opo`) would make them harder to follow.

## Consequences
On the benchmark, near crossings fell from 1,424 to 1 and leaders touching other marks
from 25,505 to 0. Labels that needed a leader through a crowd are omitted and reported.

## Alternatives
- **More space between leaders and letters**: the whole padding (0.15 em) costs 0.6 % of
  the labels of the regression suite, 0.05 em costs 0.2 %.
- **Rules that the ladder may relax**: 0.9 % more labels, but the touches and near
  crossings came back.
- **Leaders through other marks or labels at a cost**: a few more readable labels, but
  leaders that seem to point at the dots they pass, or run through text.
