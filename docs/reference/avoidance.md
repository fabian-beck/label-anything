# Avoidance and regions

Everything a label or a leader could cover belongs to an **obstacle class**. `avoid` sets,
for each class, how strongly labels and leaders avoid it:

```json
{
  "obstacles": {
    "vector": [
      { "class": "outliers", "points": [[120, 80], [410, 95]], "r": 4 },
      { "class": "points", "points": [[200, 150], [210, 160]], "r": 2 }
    ]
  },
  "avoid": {
    "label": { "outliers": "hard", "points": 0.3 },
    "leader": { "outliers": "hard" }
  }
}
```

Here nothing may cover an outlier, and a label pays a little for covering another point.

## Obstacle classes

| Class | Contents |
|---|---|
| `items` | the marks of all items; areas and lines are not in it |
| `labels`, `leaders` | the labels and leaders already placed |
| `canvas_edge` | everything outside the canvas or `canvas.region`, and the `canvas.padding` |
| `points` | the unlabeled points you give, and the marks of items with a [blank label](problem.md#text) |
| `ink`, `text` | what SVG and images show; `text` is the text of an SVG, and all of an image is `ink` |
| any other name | your own classes, from vector layers, SVG rules and images |

## Values

* **`"hard"`**: must not be covered. For shapes and SVG the test is exact. For images it
  uses a fine grid: a label may not touch a cell with any of the class in it.
* **A number**: the cost of covering the class, per em² for labels and per em of length for
  leaders, where 1 em is the label's font size. Covering 1 em² of a class of weight 1 costs
  as much as having a leader ([costs](placement.md#costs)).
* **`"ignore"`**: no effect.

`"*"` stands for all classes that are not listed. The [defaults](defaults.md#avoidance), the
[preset](presets.md) and your values are merged class by class: `{"avoid": {"label":
{"ink": 2}}}` changes only `ink`.

By default, a label may not cover other labels, the marks of items or the text of an SVG,
nor leave the canvas. A leader may not cross leaders, labels or marks. All other classes
have a cost, `ink` the lowest.

Labels also keep a distance from each other and from other items' marks
([`defaults.margin`](problem.md#label-defaults-and-fonts)), and leaders keep 0.4 em from
marks and other leaders. A leader counts as 1 px wide however you draw it, so a thicker one
can touch an obstacle at its side.

## Choosing values

* **Hard** is for what readers must see: other labels, text, a legend, highlighted data.
  Each hard class takes space away, so more labels need leaders or are omitted.
* **A weight** is for what labels may cover if that helps, such as dense unlabeled points or
  lines. Typical weights are 0.1 to 2. Ink is everywhere in an image, so its weight is
  small.
* **Ignore** is for what does not make text harder to read: the background of a plot, pale
  areas, faint grid lines.
* Give leaders lower weights than labels: they are thin and hide little.
* `lower_items` is not a class but stands for the marks of less important items. With a
  weight, an important label may cover them where it finds no other place
  ([example](../tutorials/priority.md#important-labels-over-minor-marks)); with `"ignore"`,
  anywhere.
* `own_mark` in `avoid.label` says whether a label may cover its
  [own mark](../tutorials/shapes.md#covering-ones-own-mark).

## Closer to its own mark

Readers take a label to belong to the nearest mark. A label beside its mark is therefore
never closer to another item's mark than to its own, nor to an unlabeled point, unless it
hides that point. An item without such a place gets a
[stub](../tutorials/leaders.md#stubs-for-labels-in-a-crowd) or a leader, or is omitted.

With a weight for `lower_items`, as in the `map` preset, an important item among less important
ones may still get a label that covers or touches their marks. If every mark has to be seen, as
on a printed map, set `avoid.label.lower_items` to `"hard"`.

`placement.own_nearest: "items"` applies this to the marks of items only, for charts whose
labeled marks look different from the other points. `false` turns it off. In a very dense
field of points, unlabeled points do not count.

## Regions

A name inside a country seems to name that country, and a number on a bar the value of that
bar. **Regions** tell the engine about such parts of a picture. A label then stays in its
own region or in **open space**, such as the sea or the background of a chart, and its
leader crosses few borders.

```json
{
  "obstacles": {
    "svg": { "path": "europe-map.svg", "regions": ".land path" }
  }
}
```

Here each `path` in the group `land` is a region, a country, and the sea is open space. On
the [map of Europe](../gallery.md), a name that does not fit into its country goes on a
leader into the sea. Shapes of vector layers can be regions, too
([problem format](problem.md#regions)).

An item belongs to the region under its anchor, or to the one named in `item.region`. A dot
in open space, such as a town on the coast, belongs to the region next to it. Then:

* A label costs more if it lies across a border or in another region, and a leader costs
  more for every border it crosses.
* A label on a leader may have at most a quarter of its box in other regions, and so may the
  label of an area that lies outside the area. Beside its area, such a label must also be
  nearer to it than to any other region. Otherwise it would seem to name the wrong one.

The label of a point beside its mark has only the costs: the name of a capital near the
border stays next to its dot.

The label of an area beside it keeps this rule without a region map, too: the other areas
that your items label then count as regions.

`placement.regions` is `"strict"` (default, both rules), `"soft"` (only the costs) or
`"off"`. If no name may cross a border, add the borders as lines
([maps of countries](../tutorials/shapes.md#maps-of-countries)). Regions are not obstacles, and
they have nothing to do with `canvas.region`, the rectangle that labels must stay in.
