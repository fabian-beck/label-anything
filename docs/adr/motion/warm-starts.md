# Warm starts

Given the previous result as `warm_start`, labels keep their place while it is free,
follow their anchors, are nudged rather than moved, and prefer near places when they must
move.

## Context
Interactive hosts solve again on every pan, zoom or layout tick, and labels should not
jump. A cost on displacement is not enough: the old box may not be among the new
candidates, its anchor has moved, and a tight fit breaks at the next sub-pixel move.

## Decision
With `weights.stability` > 0 (spec §6.7, §10.1):
- **The old box is a candidate**, moved with its anchor, and items whose old box is still
  free take it first. A shrunk or wrapped label tries its full size first, so labels grow
  back.
- **With its leader**: the bow of a curve, a port in the middle of a side or the short
  leader in a fan cannot be told from the box, and a leader drawn anew may be in the way.
- **A column stays in its margin**: a boundary label moves along it only. Moved with their
  anchors, the columns would drift into the picture while it is panned.
- **Nudges**: an old box beside its mark that is no longer free is tried moved a little
  along the mark.
- **Staying needs half the margin** (ADR placement/margin), and a new place all of it.
- **Near moves**: the stability cost grows with the distance, so a label that must move
  prefers a near place.

## Consequences
On pan and zoom over 1,000 airports, warm starts cut the mean displacement from 9.6 px to
4.2 px. Labels keep places a fresh solve would improve, so a host should solve once more
with a lower `weights.stability` when the motion stops. What still moves, the display
smooths (ADR motion/label-motion).

## Alternatives
- **A higher `weights.stability`**: every small move costs more, and labels that once
  needed a leader keep it.
