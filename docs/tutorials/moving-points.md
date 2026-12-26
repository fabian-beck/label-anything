# Moving points

Points move while a force-directed layout runs, while the user drags a node, or in
animated data. Solve every few frames with the previous result as `warm_start`, and the
labels stay beside their points. A d3-force layout, labeled every 4th tick:

```js
--8<-- "examples/tutorials/js/force.mjs:force"
```

In this example, a label moves 0.7 px per solve on average, relative to its node. Without
the warm start, it moves 4.4 px.

Where so many points move that not all labels fit, as planes on a busy radar, add
`"pin": "yield"` to the warm start ([pins](interactive-maps.md#pins)). Fewer labels then jump
from one side of their point to the other, but new ones wait until a place comes free. Where
every label fits, they are calmer without a pin.

With the `map` preset or the helpers, an important label without another place may [cover minor
points](priority.md#important-labels-over-minor-marks). To keep every point in view, set
`avoid.label.lower_items` to `"hard"`.

## Smooth transitions

Each solve still moves some labels and adds or removes others. `LabelMotion` from
`@label-anything/extras` turns these jumps into transitions: short moves glide, long ones
fade out and in, and a label moves only once its new place has held for a moment, so
that it does not blink. Between solves, labels follow their points.

Give it every result, and draw what it returns on every frame:

```js
--8<-- "examples/tutorials/js/browser/force.mjs:force-motion"
```

`LabelMotion` knows a label by the `id` of its item. If points come and go, use a key of your
data, not the index.

When the simulation ends, `settle` solves once more with a lower `weights.stability`, so
that labels with a clearly better place move there. `motion.settle()` then shows all
remaining changes in one transition. If that last solve takes long, `motion.hold(true)`
keeps labels from starting to change before it is done; `settle()` or `hold(false)` ends that,
also if the solve fails.

With an engine in a [worker](../reference/javascript.md#web-workers), let a `LatestRunner` start
the solves: one at a time, always for the newest positions. A late result still fits, because
its labels move along with their points. The type declarations
([`motion.ts`](gh:bindings/js-extras/src/motion.ts)) document every option.

The Leaflet, MapLibre and sigma.js helpers do this themselves. Their option `transition`
is the duration in ms; 0 draws each result unchanged. For users who prefer reduced motion, a
label changes at once.

[Keeping it fast](interactive-maps.md#keeping-it-fast) has tips for many points.
