# Moving points

Points move in a running force-directed layout, under a node the user drags, or in
animated data. Solve every few frames with the previous result as `warm_start`, and the
labels move little. A d3-force layout, labeled every 4th tick:

```js
--8<-- "examples/tutorials/js/force.mjs:force"
```

Solved from scratch each time, the labels would jump much farther.
[Pan and zoom maps](interactive-maps.md#warm-starts) explains warm starts and pins.

Where so many points move that not all labels fit, as planes on a busy radar, add
`"pin": "yield"` to the warm start: fewer labels then jump from one side of their point to
another. In return, new labels wait until a place comes free
([pins](interactive-maps.md#a-pan-moves-no-label)). Where there is room for every label, they
are calmer without a pin.

With priorities, the JavaScript helpers and the `map` preset let an important label
[cover minor points](priority.md#important-labels-over-minor-marks) on its way. Where every
point must stay in view, set `avoid.label.lower_items` to `"hard"`.

## Smooth transitions

Each solve still moves some labels and adds or removes others, and drawn as they come,
these changes jump and blink. `LabelMotion` from `@label-anything/extras` draws the results
calmly: a label moves only once its new place has held for a moment, short moves glide,
long ones fade out and in, and a label that comes and goes does not blink. Between solves,
labels follow their points.

Give it every result, and draw what it returns on every frame:

```js
--8<-- "examples/tutorials/js/browser/force.mjs:force-motion"
```

It knows a label by the `id` of its item. Where points come and go, their index is not enough:
use a key of your data.

When the simulation ends, `settle` solves once more with a lower `weights.stability`, so
the few labels with a clearly better place move there. `motion.settle()` shows what is left
to change in one transition: without it, the delays that keep moving labels calm let the
changes trickle in after everything else has stopped. When that last solve takes long,
`motion.hold(true)` keeps labels from starting to change until it is there. Only `settle()`
or `hold(false)` ends that, also when the solve has failed.

An engine in a [worker](../reference/javascript.md#web-workers) leaves the page free to draw.
Let a `LatestRunner` start the solves: one at a time, always for the newest positions. A
result that comes late fits all the same, as its labels move along with their points.

The type declarations ([`motion.ts`](gh:bindings/js-extras/src/motion.ts)) document every
option of `LabelMotion`.

The Leaflet, MapLibre and sigma.js helpers do this themselves: after a move of the map or
the camera, all labels change in one transition, and after `setData`, for points that keep
moving, with the delays. Their option `transition` is the duration in ms; 0 draws each result
unchanged. For a user who prefers reduced motion, `LabelMotion` and the helpers change each
label at once, but with the same delays: the default is 1 ms.

Solve about ten times per second, not on every frame, and let `LabelMotion` draw the
frames in between ([keeping it fast](interactive-maps.md#keeping-it-fast)).
