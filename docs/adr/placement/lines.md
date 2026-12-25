# Lines

The label of a line — an edge of a node-link diagram, a street, a river — is a straight
box along a stretch of the line, on it or beside it, turned to the stretch's direction.

## Context
Without a line anchor, a host passed the line's midpoint as a point and got a horizontal
label beside a dot that is not drawn, as often across the line as along it.

## Decision
The geometry, positions and costs are in spec §6.5a.
- **A third anchor type**, `line`, whose reference point and mark is a dot halfway along
  it.
- **Up to nine places** along the line, or along its longest piece in the picture where it
  runs out of it, enough to step past a crossing edge or a mark, where the line stays
  within the label's height from one end of the label to the other. How long the line is on
  this way counts only beyond twice the label's width: every river winds, and its course can
  still be straight.
- **Above, below or on the line**, by `position_order` and `placement.internal`.
- **Turned along the line**, reading left to right, and upwards on stretches steeper than
  80°, away from the verticals a drawing is full of; upright beyond
  `placement.rotation`. The angle is never clamped: a label neither upright nor along
  its line reads as a mistake. The `graph` preset turns labels by at most 45°: beside a steep
  edge there is room for a short word upright, which reads better.
- **The label belongs to its line**, as an area's to its area (ADR placement/areas): no
  gap to a mark and no own-mark rule.
- **Not along another line**: a label that another line runs along, as near as its own,
  names neither and is infeasible. A line that only crosses it does not forbid it: in a
  dense graph every place of an edge label is crossed. Nor does a line whose label has the
  same text: map data has a street in pieces, or once per direction.
- **The line is not an obstacle**, as an area is not; hosts list it under `obstacles` where
  other labels should keep off it. A label along its own line is not charged for what lies
  under the stroke: on the line, it covers it on purpose, and beside it, only the boxes that
  a turned label is measured by reach over it. The charge pushed names off the very streets
  that carry them, and onto leaders.
- **Fallback** (`placement.fallback`): by default a label without a place along its
  line stands beside the dot or on a leader; with `none`, which the map helpers set, it is
  omitted, since a street's name beside a point of the street reads as a stray label.

## Consequences
Edges and streets are labeled as maps and diagrams label them, in the result format that
turned labels already had. Line labels take no part in fan and boundary columns, and other
labels keep off the dot of a labeled line although nothing is drawn there. An area without a
dot keeps nobody off (ADR placement/areas): it still shows where its label belongs, which a
point on a long line does not.

## Alternatives
- **Options of their own** for the rotation and fallback of areas and of lines: they say the
  same of two kinds of anchors. One option each, `null` for 45° and 90°, and per item where a
  problem has both.
- **Text on a path**, glyph by glyph: no host could draw it from a box and an angle.
- **The line as the item's mark**: every labeled line would be a hard obstacle, so no node
  label could cross a labeled edge.
- **Forbidding every other line near the label**: a quarter of the edge labels of the
  benchmark graph went onto leaders.
- **Cutting the line to the window** of a view (ADR motion/windows): its reference point,
  and with it a warm start's box, would move with every pan.
