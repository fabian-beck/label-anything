# Label motion

The JavaScript helpers animate between solves: labels glide and fade, wait until a change
holds, and make way where they meet, while the engine's results stay as they are.

## Context
Warm starts keep most labels in place, yet every solve still moves or drops a few, and
half of those come back within one or two solves. The engine cannot avoid this without
breaking strict priority. Drawn solve by solve, it shows as jumps and blinking.

## Decision
`LabelMotion` (`@label-anything/extras`), used by the map helpers by default, filters the
results in time:
- **Glide and fade**: a label's offset from its anchor follows a critically damped spring,
  and labels fade in and out; long moves fade instead of sweeping across the drawing.
- **Columns stay, on a map they follow**: while points move by themselves, the labels of a
  fan stay in their column and only the leaders follow. A map that is dragged takes its
  fans along (`fans: "follow"`, which the map helpers set); boundary labels always stay.
- **Changes wait**: a moved, leaving or new label waits a fraction of a second, so a label
  that is back within that time never blinks.
- **Make way**: of two labels that meet between solves, the less important one moves on,
  fades or waits.
- **At rest, once**: when the drawing stops, `hold` keeps labels from starting to change until
  the last solve is there, and `settle` shows it in one transition without the delays. No
  later result can undo it, and changes that trickle in after everything else has stopped
  draw the eye. The playground and the map helpers do so once nothing has moved for a
  moment: a camera moved frame by frame ends a movement with every frame. New data keep the
  delays, as they may be points that move.

## Consequences
In the playground's moving scenes, label motion fell by a quarter to four fifths and
overlapping labels by 40–80 %. The drawing lags the solver by up to the delays: a label may
rest on a point for half a second after the solver moved it away.

## Alternatives
- **Holding labels in the engine**: breaks strict priority or overlaps labels.
- **Tweens restarted at every solve**: the motion stutters when solves come faster than
  the transition.
- **The delays at rest too**: labels changed in up to four stages, for up to three seconds
  after a zoom or a layout had ended.
- **Gliding every move**: two to three times the motion and the overlaps.
