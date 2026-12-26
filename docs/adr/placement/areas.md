# Areas

The label of an area goes inside the polygon where it has room, at places spread over the
part it fits in, and may be turned along the polygon's main axis where an upright label
has less room. Outside, it stays at the area; only an area too small to see gets a dot.

## Context
If an area's label has candidates only at the polygon's pole of inaccessibility, one mark
or label there blocks them all. A slanted area narrower than its label gets no label inside.

A label that does not fit inside went beside a dot at the pole, as if the area were a point.
On a map the dot reads as a city, and without it the name reads as that of the region it
happens to lie in: on views of a world map, that was another country for half of the names
beside a dot.

## Decision
- **Room decides**: places are ranked by the room between the label and the polygon's
  boundary, up to 1 em, then by nearness to the pole (spec §6.5).
- **Places all over the area**, so that a mark or label in the way of one leaves others.
- **An area is its own mark**. It has a dot only where the dot would cover it (2 px from the
  pole to the outline), as the area itself then does not show, or where the host sets
  `anchor.dot`. The result says when to draw it (`dot`).
- **Outside, the label stays at the area** (spec §6.5): over its edge, with at least a
  quarter of the label in it, beside its outline, or on a leader that ends in the area.
  With `placement.fallback: none` it is omitted.
- **It must read as its area's** (spec §4.8): no other region may be nearer to the label.
  Without a region map the other area items count as regions, so the names of a map keep to
  their countries although nobody described the regions.
- **A dot that is not drawn takes no room**: other labels may cover the pole.
- **Places in the picture**: where the canvas or a region cuts an area, they are those of the
  part inside, however far outside the middle of the whole lies (spec §2.3, §6.5; in a
  window: ADR motion/windows).
- **Narrow places count**: a label that fits at no point of the sampling grid is searched
  for between them, down to a pixel, since a name outside an area that has room for it reads
  as a mistake. Only the parts of the grid where it may still fit are searched on, which
  costs little.
- **Turned labels**, along the main axis by up to `placement.rotation` (45°). Turning
  costs like a worse label shape, so an upright label with 1 em of room is never turned.
- **The own part**: an area whose pole lies in a smaller area is pointed at in what the
  smaller areas leave of it, where a dot has room. Its label goes there too when it is no
  higher than that part. Not where the canvas edge or a window cuts that place off: the
  dot or the end of the leader would be out of sight. A label without a leader and a dot
  goes with the polygon on a warm start, not with the own part, which moves when the
  smaller areas do.

## Consequences
Area labels avoid marks and labels inside their area instead of leaving it, and slanted
areas are named along their length: on a map of 150 areas and 300 points, 95 instead of 73
areas have their label inside.

On eight views of the playground's world map, 13 instead of 114 names beside their country
seem to name another one, and 3 instead of 20 with a region map, with a few more names
placed. More of them have a leader, 118 instead of 41 without a region map. The places
around an outline take time: a solve of these views takes about a third longer.

The leaders to a region and to one inside it end in different places: in a section of
the Earth, the leaders to crust, mantle and outer core ended in the inner core. The name
of a land that its provinces cover but for a strip stays in the middle; only its leader
goes to the strip.

## Alternatives
- **A dot at every area whose label lies outside**: it says which area is meant, but on a
  map it is a city, and the reader sees two marks for one thing.
- **Places along the whole outline** instead of above, below, left and right of it: many more
  candidates for labels that look the same.
- **An option for the size below which an area gets a dot**: a host that wants dots sets
  `anchor.dot`, for each area alone.
- **Curved names along the area**: placement per glyph, which the result format does not
  have.
- **Smaller areas as obstacles of the larger one's label**: the label keeps off them, and
  its leader still ends in one.
- **Holes given with the anchor**: the caller cuts every region out of the ones around it.
