# Leaders

When the space next to a feature is taken, a label can sit at a distance and point back
with a **leader**. Leaders never cross each other or the text of other labels, and keep
clear of other marks. The engine counts a leader as 1 px wide, however you draw it: one
drawn 3 px wide can touch an obstacle that `avoid.leader` keeps it off by 1 px.

All examples label the same dense cluster of twelve asteroids among 60 unlabeled dots
(`points`, soft obstacles). Only the `leaders` line differs between the problems:

```json
--8<-- "examples/tutorials/problems/leaders-straight.json:1:6"
      ...
```

`placement.models` lets labels sit next to the mark (`adjacent`) or away from it on a
leader (`distant`), at most `max_distance` away.

## The five styles

=== "straight"

    ```json
    --8<-- "examples/tutorials/problems/leaders-straight.json:5:5"
    ```

    One segment from the mark to the nearest point of the label (`port: "nearest"`).

    ![Straight leaders](../assets/gallery/leaders-straight.svg)

=== "angles"

    ```json
    --8<-- "examples/tutorials/problems/leaders-angles.json:5:5"
    ```

    Straight, but only in the listed directions (degrees, 0 = right, 90 = up): `[30, 60]`
    leads up to the right and nowhere else. Only the leaders of
    [boundary labels](#boundary-labels) take any direction.

    ![Leaders at multiples of 45°](../assets/gallery/leaders-angles.svg)

=== "orthogonal"

    ```json
    --8<-- "examples/tutorials/problems/leaders-orthogonal.json:5:5"
    ```

    Horizontal and vertical segments with at most one bend, preferring none.

    ![Orthogonal leaders](../assets/gallery/leaders-orthogonal.svg)

=== "elbow"

    ```json
    --8<-- "examples/tutorials/problems/leaders-elbow.json:5:5"
    ```

    A first segment at one of the `angles`, then horizontal into the middle of the
    label's side (`port: "side-center"`). This is the classic callout of illustrations.

    ![Elbow leaders](../assets/gallery/leaders-elbow.svg)

=== "curved"

    ```json
    --8<-- "examples/tutorials/problems/leaders-curved.json:5:5"
    ```

    A straight line where one passes, else a quadratic Bézier curve. Here every line
    passes.

    ![Curved leaders](../assets/gallery/leaders-curved.svg)

A red cross marks an omitted label: a leader from an inner asteroid would pass too close
to its neighbours. Straight and curved leaders, free in their direction, lose none.

Every leader option, with its default, is in the [defaults](../reference/defaults.md)
(`leaders.*`). What leaders may cross is set by `avoid.leader`
([avoidance](../reference/avoidance.md)).

## Stubs for labels in a crowd

In a dense scatterplot, a label right next to its point can still be read as a
neighbour's label. With `placement.stubs: "auto"`, such a label may stand a little off its
point. A **stub** joins them: a short straight leader at a right angle to the label's side.

```json
{ "placement": { "stubs": "auto" } }
```

Only labels with another mark close by get a stub, and only where it fits. On the
[economies chart](../index.md) of the home page, Myanmar, Mozambique and Uganda have stubs.
The result reports a stub as the label's `leader` with `"stub": true`, so you can draw it
more lightly. `@label-anything/extras` gives its path the class `la-stub`.

## Boundary labels

Technical illustrations and some charts put the labels in the margins. The `boundary`
model stacks them in a column along each chosen side, as close to their points' heights
as possible (`align: "stack"`) or evenly spread (`"spread"`). Their order keeps the leaders
shortest. In a crowded picture a leader may find no way to its place in the column. The
labels then stay near their points' heights, and still line up where they can.

```json
--8<-- "examples/tutorials/problems/leaders-boundary.json:1:5"
```

![Boundary labels on both sides](../assets/gallery/leaders-boundary.svg)

The `illustration` preset combines boundary and distant labels with elbow leaders
([presets](../reference/presets.md)). An elbow leader to the margin bends at the one of the
`angles` that is nearest to its direction. It is straight where none of them fits, so list
the directions to every side: `[30, 150, 210, 330]`, not only `[30]`.

## In Python

This program runs in [`examples/tutorials/data`](gh:examples/tutorials/data):

```python
--8<-- "examples/tutorials/python/leaders.py:styles"
```

Each placement's `leader` has the polyline from the feature to the label (`points`), its
`style` and the `port` on the label. Curved leaders also report the Bézier control points
(`curve`):

```python
--8<-- "examples/tutorials/python/leaders.py:read"
```
