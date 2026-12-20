# Leaders

When the space next to a feature is taken, a label can sit at a distance and point back
with a **leader**. Leaders never cross each other or pass through labels, and keep a
distance from other marks: a leader that grazes a dot seems to point at it.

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

    One segment from the mark to the nearest point of the label box (`port: "nearest"`).

    ![Straight leaders](../assets/gallery/leaders-straight.svg)

=== "angles"

    ```json
    --8<-- "examples/tutorials/problems/leaders-angles.json:5:5"
    ```

    Straight, but only in the listed directions (degrees, 0 = right, 90 = up).

    ![Leaders at multiples of 45°](../assets/gallery/leaders-angles.svg)

=== "orthogonal"

    ```json
    --8<-- "examples/tutorials/problems/leaders-orthogonal.json:5:5"
    ```

    Horizontal and vertical segments with at most one bend, preferring none. To labels in
    the margins, the leader runs along the side and then into the label.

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

    A quadratic Bézier curve.

    ![Curved leaders](../assets/gallery/leaders-curved.svg)

A red cross marks an omitted label: a leader from an inner asteroid would pass too close
to its neighbours. Curved leaders bend around them and lose none; orthogonal leaders lose
the most. With straight and elbow leaders, the labels on the right form a column of fan
labels ([candidates](../how-it-works/placement.md)). Each omitted placement says why
([reading the explanations](priority.md#reading-the-explanations)).

## Leader options

| Option | Default | |
|---|---|---|
| `style` | `"straight"` | `straight`, `angles`, `orthogonal`, `elbow`, `curved` |
| `angles` | multiples of 45° | allowed directions for `angles` and the first segment of `elbow` |
| `port` | `"nearest"` | where the leader meets the label: `nearest` point, `side-center`, or `baseline` (the end of an underline below the first text line, reported as `leader.underline`) |
| `attach` | `"auto"` | where it leaves the feature: the mark's `boundary`, its `center`, or an icon's `tip` (`auto`: tip for icons, else boundary) |
| `anchor_gap` | 1.5 px | gap between the mark and the leader's start |
| `min_length` / `max_length` | 6 px / 10 em | a shorter leader is dropped and its label counts as adjacent; no leader is longer, except to boundary labels |
| `clearance` | 0.4 em | distance from other items' marks and from other leaders (except where two leaders of neighbouring marks start) |
| `min_angle_between` | 10° | distant leaders starting within 1 em of each other diverge at least this much |
| `width` | 1 px | stroke width for the collision tests |

`placement` sets where distant labels may go: `min_distance`, `max_distance`, rings and
directions ([candidates](../how-it-works/placement.md)).

The defaults of `avoid.leader` set what leaders may cross
([avoidance](../how-it-works/avoidance.md)). Other leaders, labels and other items' marks
are hard. Everything else costs 0.2 per em of leader over it, ink 0.05.

## Stubs for labels in a crowd

In a dense scatterplot, a label right next to its point can still be read as a
neighbour's label. With `placement.stubs: "auto"`, such a label may stand a little off its
point. A **stub** joins them: a short straight leader at a right angle to the label's side.

```json
{ "placement": { "stubs": "auto" } }
```

Only labels that need a stub get one, and only where it is clear:

* **When.** A label is ambiguous when another item's mark comes closer than `stub_reach`
  (0.75 em) to where it touches its own mark. Labels of marks larger than their font size
  never are: a big bubble or a country reads as attached to its outline.
* **Where.** The label then stands `stub_length` (0.5 em) farther out in the same
  direction. The stub must be horizontal or vertical and meet the label's side at a right
  angle: beside, above or below the point, not diagonal to it.
* **Only if feasible.** No other point may be nearer to the label than its own. The stub
  keeps `leaders.clearance` from other points, and other labels keep the label spacing
  from it. Otherwise the label stays against its point.
* **Why it helps.** Without a stub, a label must be *clearly* nearer to its own point than
  to any other. With one, as near is enough, since the stub says whose it is.

A stub costs its length but not the fixed cost of a leader, so a free position without one
stays preferred. It ignores `min_length` and the leader style. The exact rules are in the
[specification](../reference/spec.md) and the [defaults](../reference/defaults.md).

On the [economies chart](../index.md) of the home page, Myanmar, Mozambique and Bhutan have
stubs. The result reports a stub as the label's `leader` with `"stub": true`, so a host can
draw it more lightly. `@label-anything/extras` gives its path the class `la-stub` as well
as `la-leader`.

## Boundary labels

Technical illustrations and some charts put the labels in the margins, connected by
leaders. The `boundary` model stacks them in a column along each chosen side. They stay as
close to their anchors' heights as possible (`align: "stack"`) or are evenly spread
(`"spread"`). Their order makes the leaders shortest, which also keeps straight leaders
from crossing.

```json
--8<-- "examples/tutorials/problems/leaders-boundary.json:1:5"
```

![Boundary labels on both sides](../assets/gallery/leaders-boundary.svg)

`placement.boundary` also sets the `gap` between stacked labels and the `margin` from the
canvas edge. The `illustration` preset combines boundary and distant labels with elbow
leaders ([presets](../reference/presets.md)). `boundary` can also be a step of the
degradation ladder ([candidates](../how-it-works/placement.md)).

## In Python

```python
--8<-- "examples/tutorials/python/leaders.py:styles"
```

```python
--8<-- "examples/tutorials/python/leaders.py:boundary"
```

Each placement's `leader` has the polyline from the feature to the label (`points`), its
`style` and the `port` on the label. Curved leaders also report the Bézier control points
(`curve`):

```python
--8<-- "examples/tutorials/python/leaders.py:read"
```
