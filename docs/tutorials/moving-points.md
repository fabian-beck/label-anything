# Moving points

Points move in a running force-directed layout, under a node the user drags, or in
animated data. Solve every few frames with the previous result as `warm_start`, and the
labels move little. A d3-force layout, labeled every 4th tick:

```js
--8<-- "examples/tutorials/js/force.mjs:force"
```

```text
30 frames; labels move 0.7 px per frame warm-started, 5.0 px from scratch
```

The regression suite measures this on larger sequences: a running force layout, a dragged
node, a camera path over 1,000 airports. There, warm starts more than halve the share of
labels that jump ([gallery](../gallery.md)). [Pan and zoom maps](interactive-maps.md#warm-starts)
explains warm starts and pins.

## Smooth transitions

Each solve still moves some labels and adds or removes others. A label that disappears
often returns a solve or two later. Drawn as they come, these changes jump and blink.
`LabelMotion` from `@label-anything/extras` draws the results calmly:

* A moved label stays put until its new place has held for a moment (`moveDelay`). Then it
  moves once, or at once if another label needs its room.
* A label that leaves the results stays a moment longer (`holdTime`).
* A new label appears only if it is still placed a moment later (`appearDelay`). So labels
  that come and go do not blink.
* Short moves glide (`duration`). Long ones (`jump`) fade out and in at the new place.
* Between solves, labels follow their points. Where two meet, the less important one makes
  way.

Give it every result, and draw what it returns on every frame:

```js
--8<-- "examples/tutorials/js/browser/force.mjs:force-motion"
```

When the simulation ends, `settle` solves once more with a lower `weights.stability`. The
few labels with a clearly better place then move there. `frame()` returns the placements
as drawn at that moment, with the opacities of fading labels. `renderLabels` draws them, or
any renderer can. The [README of the extras](gh:bindings/js-extras/README.md) lists every
option with its default.

The Leaflet, MapLibre and sigma.js helpers do this themselves. Their option `transition`
is the duration in ms; 0 draws each result unchanged. The
[playground](https://fabian-beck.github.io/label-anything/playground/) has these options in
its Motion section.

## Keeping it fast

Solve about ten times per second, not on every frame, and let `LabelMotion` draw the
frames in between. A short time budget and a worker help with large problems
([keeping it fast](interactive-maps.md#keeping-it-fast)).
