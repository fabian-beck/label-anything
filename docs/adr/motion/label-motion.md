# Label motion

The JavaScript helpers animate between solves: labels glide and fade, wait until a change
holds, and make way where they meet, while the engine's results stay as they are.

## Context
Warm starts keep most labels in place, yet every solve still moves or drops a few, and
half of those come back within one or two solves. The engine cannot avoid this without
breaking strict priority. Drawn solve by solve, it shows as jumps and blinking.

## Decision
`LabelMotion` (`@label-anything/extras`) filters the results in time:

- **Glide and fade**: a label's offset from its anchor follows a critically damped spring,
  and labels fade in and out over `duration` (300 ms; 0 draws every result as it comes).
- **Changes wait**: a moved label stays until its new place has held (`moveDelay`,
  500 ms), a leaving label lingers (`holdTime`, 500 ms) and a new one waits
  (`appearDelay`, 250 ms), so a label that is back within that time never blinks.
- **Make way**: of two labels that meet between solves, the less important one moves on,
  fades or waits.
- **Long moves fade** instead of sweeping across the drawing (`jump`, 2 label heights).
- The Leaflet, MapLibre and sigma.js helpers use it by default.

## Consequences
In the playground's moving scenes, label motion fell by a quarter to four fifths and
overlapping labels by 40–80 %. The drawing lags the solver by up to the delays: a label
may rest on a point for half a second after the solver moved it away.

## Alternatives
- **Holding labels in the engine**: breaks strict priority or overlaps labels.
- **Tweens restarted at every solve**: the motion stops at each retarget, which stutters
  when solves come faster than the transition.
- **Gliding every move**: two to three times the motion and the overlaps.
