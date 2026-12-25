# Presets

A preset sets options for one kind of graphic:

| `preset` | For |
|---|---|
| [`auto`](#auto) (default) | any picture, without configuration |
| [`scatter`](#scatter) | scatter plots with many unlabeled points, trend lines, axes |
| [`map`](#map) | cities and other points on a map |
| [`graph`](#graph) | node-link diagrams |
| [`illustration`](#illustration) | technical and anatomical drawings, labeled at the edges |
| `none` | the [defaults](defaults.md) alone |

The options that apply are the defaults, then those of the preset, then your own. Objects
are merged, lists and single values replaced. So `{"preset": "map", "avoid": {"label":
{"roads": "hard"}}}` keeps everything the preset sets and adds one class.

## auto

Labels go next to their marks, and only those without a place there go on leaders. In a
crowded picture, where more than 30% of the items have no such place even without other
labels, every label may go on a leader.

```json
{
  --8<-- "spec/presets/auto.json:5:9"
}
```

## scatter

Points and ink cost a label the same, because an image of a chart does not tell which of its
ink is points. Lines cost more: even a thin one strikes a whole name through. If pale areas keep
labels away, lower the weight of ink: `{"avoid": {"label": {"ink": 0.1}}}`.

```json
{
  --8<-- "spec/presets/scatter.json:5:13"
}
```

## map

Labels go next to their dots, top right first. Where the label of an important place finds no
other place, it may cover the dots of less important ones, which then stay unlabeled
(`lower_items`, [avoidance](avoidance.md#choosing-values)). To keep every dot visible, set
`{"avoid": {"label": {"lower_items": "hard"}}}`.

```json
{
  --8<-- "spec/presets/map.json:5:14"
}
```

## graph

Labels go inside large nodes, else beside them. Edges are soft obstacles (`lines`). The label
of an edge turns with it up to 45°; beside a steeper one it stays upright.

```json
{
  --8<-- "spec/presets/graph.json:5:18"
}
```

## illustration

Labels stand in columns at the left and right edges, or on leaders near their marks.

```json
{
  --8<-- "spec/presets/illustration.json:5:18"
}
```

## Classes of an SVG

An SVG without `classes` of its own is sorted by the rules of the preset. The first that
matches decides ([class rules](../tutorials/svg-background.md#class-rules)).

=== "auto, scatter"

    ```json
    [
      --8<-- "spec/presets/auto.json:12:20"
    ]
    ```

    Besides plain SVG, these rules know the output of matplotlib, which draws text as shapes
    in groups named `text_1`, `text_2` and so on.

=== "map"

    ```json
    [
      --8<-- "spec/presets/map.json:17:22"
    ]
    ```

=== "graph"

    ```json
    [
      --8<-- "spec/presets/graph.json:21:24"
    ]
    ```

=== "illustration"

    ```json
    [
      --8<-- "spec/presets/illustration.json:21:23"
    ]
    ```

=== "none"

    ```json
    [
      --8<-- "spec/presets/none.json:6:7"
    ]
    ```
