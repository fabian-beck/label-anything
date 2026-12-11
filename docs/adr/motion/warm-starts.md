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

- **The old box is a candidate**, and items whose old box is still free take it first.
- **Boxes follow anchors**: a warm-start entry is moved by its anchor's movement, so the
  previous result can be passed as it is.
- **Degraded labels keep their box**: the old box of a shrunk or wrapped label is tried
  before the ladder runs, after the full size, so labels grow back.
- **Nudges**: an old box beside its mark that is no longer free is tried moved along the
  mark by 0.05 to 0.8 em.
- **Kept leaders**: a bent leader stays with its box while it still starts at the mark.
- **Staying needs half the margin** (ADR placement/margin): a label leaves only when its
  neighbours come closer than half the margin, but takes a new place only with all of it.
- **Near moves**: the stability cost grows with the distance up to 5 em (spec §8), so a
  label that must move prefers a near place.

## Consequences
On pan and zoom over 1,000 airports, warm starts cut the mean displacement from 9.1 px
(cold) to 3.0 px and side flips from 32 % to 12 %. Labels keep places a fresh solve would
improve, so a host should solve once more with a lower `weights.stability` when the
motion stops. What still moves, the display smooths (ADR motion/label-motion).

## Alternatives
- **A higher `weights.stability`**: fewer jumps, but every small move costs more, and
  labels that once needed a leader keep it.
