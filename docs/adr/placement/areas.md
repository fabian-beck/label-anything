# Areas

The label of an area goes inside the polygon where it has room, at places spread over the
part it fits in, and may be turned along the polygon's main axis where an upright label
has less room.

## Context
If an area's label has candidates only at the polygon's pole of inaccessibility, one mark
or label there blocks them all. Candidates beside the pole put the name next to a point
that is not drawn. A slanted area narrower than its label gets no label inside.

## Decision
- **Room decides**: places are ranked by the room between the label box and the polygon's
  boundary, up to 1 em, then by nearness to the pole (spec §6.5).
- **Places all over the area**: the best place of a grid of samples and the best of each
  of the 3 × 3 cells of the part the label fits in. A mark or label in the way of one
  place leaves the others.
- **Not beside a point**: only a label that fits nowhere inside gets positions around a
  dot at the pole.
- **Turned labels**: a label may be turned along the polygon's main axis, by at most
  `placement.area_rotation` (45°; `0` keeps labels upright). Turning costs like a worse
  label shape, so an upright label with 1 em of room is never turned. The result reports
  the upright `box` and its `rotation`.

## Consequences
Area labels avoid marks and labels inside their area instead of leaving it, and slanted
areas are named along their length. On a map of 150 areas and 300 points, 95 instead of
73 areas have their label inside, for a solve of 28 ms instead of 25.

## Alternatives
- **Curved names along the area**: placement per glyph, which the result format does not
  have.
