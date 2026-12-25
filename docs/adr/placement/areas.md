# Areas

The label of an area goes inside the polygon where it has room, at places spread over the
part it fits in, and may be turned along the polygon's main axis where an upright label
has less room.

## Context
If an area's label has candidates only at the polygon's pole of inaccessibility, one mark
or label there blocks them all. Candidates beside the pole put the name next to a point
that is not drawn. A slanted area narrower than its label gets no label inside.

## Decision
- **Room decides**: places are ranked by the room between the label and the polygon's
  boundary, up to 1 em, then by nearness to the pole (spec §6.5).
- **Places all over the area**, so that a mark or label in the way of one leaves others.
- **Places in the picture**: where the canvas or a region cuts an area, they are those of the
  part inside, however far outside the middle of the whole lies (spec §2.3, §6.5; in a
  window: ADR motion/windows).
- **Narrow places count**: a label that fits at no point of the sampling grid is searched
  for between them, down to a pixel, since a name outside an area that has room for it reads
  as a mistake. Only the parts of the grid where it may still fit are searched on, which
  costs little.
- **Not beside a point**: only a label that fits nowhere inside gets positions around a dot
  at the pole, or none at all (`placement.fallback: none`), where a name outside its
  area would be read as another's.
- **Turned labels**, along the main axis by up to `placement.rotation` (45°). Turning
  costs like a worse label shape, so an upright label with 1 em of room is never turned.

## Consequences
Area labels avoid marks and labels inside their area instead of leaving it, and slanted
areas are named along their length: on a map of 150 areas and 300 points, 95 instead of 73
areas have their label inside.

## Alternatives
- **Curved names along the area**: placement per glyph, which the result format does not
  have.
