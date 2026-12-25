# Avoidance and regions

Everything a label or a leader could cover belongs to an **obstacle class**. The `avoid`
option sets, per class, how much covering it matters. Labels and leaders each have their
own setting:

```json
{
  "obstacles": {
    "vector": [
      { "class": "outliers", "points": [[120, 80], [410, 95]], "r": 4 },
      { "class": "points", "points": [[200, 150], [210, 160], [190, 155]], "r": 2 }
    ]
  },
  "avoid": {
    "label": { "outliers": "hard", "points": 0.3 },
    "leader": { "outliers": "hard", "leaders": "hard" }
  }
}
```

This reads: "Never cover an outlier. Covering other points costs a little. Never cross a
leader."

## Obstacle classes

| Class | Contents |
|---|---|
| `items` | the marks of all items, in their true shapes; area and line anchors add only their dot |
| `labels`, `leaders` | the labels and leaders placed so far |
| `canvas_edge` | everything outside the label area: the canvas or `canvas.region`, minus `canvas.padding` |
| `points` | the marks of items with a [blank label](problem.md#text), and the unlabeled points you give |
| `ink`, `text` | what SVG and raster backgrounds draw; `text` is SVG text |
| any other name | your own classes, from vector layers, SVG class rules, raster sources and class maps |

A class in `avoid` that no source produces is probably a typo, and gets the warning
`unknown_class`. So does `points` or `text` over an image alone: whatever an image shows is
`ink`.

## How much covering costs

Each class gets one of three values:

* **`"hard"`**: a candidate that touches the class is discarded. Against vector geometry
  the test is exact. Against an image it is conservative: any covered grid cell counts.
* **A weight `w ≥ 0`**: a cost per amount covered, measured in the label's font size: `w`
  per em² of a label, `w` per em of a leader. Hiding one em² of a class of weight 1 costs
  as much as one leader ([costs](placement.md#costs)).
* **`"ignore"`**: no interaction.

The key `"*"` sets every class the map does not list. The maps merge key by key: the
defaults, then the [preset](presets.md), then yours. So
`{"avoid": {"label": {"ink": 2}}}` changes only `ink`. Each preset sets weights for the
classes of its kind of graphic, such as `points` and `lines` for `scatter`.

By [default](defaults.md), a label may not cover another label, an item's
mark or SVG text, nor leave the label area. Ink costs it 0.1 per em², everything else 1.
A leader may not cross another leader, a label or a mark. Ink costs it 0.05 per em,
everything else 0.2. Hard classes also keep their distance: labels keep the margin
(`defaults.margin`) from other items' marks and twice that from each other, and leaders keep
0.4 em from both marks and leaders. A label never covers its own mark unless
`avoid.label.own_mark` allows it ([shapes](../tutorials/shapes.md#covering-ones-own-mark)).

## Choosing values

* Make a class **hard** when covering it is wrong, not just ugly: other labels, map text,
  a legend, data the reader must see. Hard classes leave less room, so more labels need
  leaders or are omitted.
* Use **weights** for what labels may cover when that helps: dense unlabeled points, grid
  lines, background shading. Typical weights are 0.1 to 2 per em²; the other costs, such
  as a leader or a worse position, are of order 1. Ink is everywhere in images and maps,
  so its weights are small.
* **Ignore** what does not affect legibility: plot backgrounds, area fills under labels,
  faint grid lines.
* Leaders are thin and may cross much that labels must not. Give them lower weights than
  labels, as the defaults do ([leaders](../tutorials/leaders.md)).
* In a crowd, the marks of minor items can leave an important item no place. Give
  `avoid.label.lower_items` a weight, as the `map` preset does, and a label may cover the
  marks of less important items. Those items are then omitted, never mislabeled
  ([priority](../tutorials/priority.md#important-labels-over-minor-marks)).

## Nearer its own mark

A reader takes a label for the label of the nearest point. So a label next to its mark is
never nearer to another item's mark than to its own. The same holds for the unlabeled
points of a chart, the discs of vector layers and the SVG shapes in class `points`, unless
the label hides the point entirely; a point beside the shorter line of a wrapped label
stays in view. Where no place beside the mark keeps clear, as among touching dots, the
label gets a [stub](../tutorials/leaders.md#stubs-for-labels-in-a-crowd) or a leader, or is
omitted. Labels inside their mark and labels on leaders are exempt. So is an important item
among the marks of less important ones that its label may cover, when no place beside it
keeps clear of them. For a printed map that shows every dot, set
`avoid.label.lower_items: "hard"`.

`placement.own_nearest` (default `true`) sets the rule. `"items"` keeps it to items'
marks, for charts whose labeled marks look unlike the other points; `false` turns it off.
In a very dense field of points it does not apply ([spec §4.4](gh:spec/spec.md#44-classes)).

## Regions

A label reads as naming the region it lies in: a country's name inside the country, a
bar's value on the bar. **Regions** tell the engine which parts of the picture these are:
the countries of a map, the bars of a chart, the compartments of a diagram. Each label then
stays inside its own region or in **open space**, such as the sea or the plot's
background, and its leaders cross few borders.

```json
{
  "obstacles": {
    "svg": { "path": "europe-map.svg", "regions": ".land path" }
  }
}
```

Here every country of the map (`<g class="land"><path id="FRA" …/>…</g>`) is a region.
The sea, which the selector does not match, is open space. On the
[map of Europe](../gallery.md), each country's name stays at home or goes out on a leader
into the sea.

Regions are not obstacles: a label may lie anywhere in its own region, and the picture's
fills can stay `ignore`. Nor are they `canvas.region`, the rectangle labels must stay in.

### Where regions come from

An SVG source's `regions` is a selector: every element it matches is a region of its own.
A list of rules says more, such as
`[{"selector": ".lake", "region": "open"}, {"selector": ".land path"}]`: a lake is open
space inside a country. A vector layer's `region` puts its geometry on the region map
([all values](problem.md#regions)).

### What regions change

Each item has a **home** region: the one named by `item.region`, else the one under its
anchor, or for an area under its pole. A dot in open space, such as a coastal city,
belongs to the region beside it.

A label costs more where it straddles a region border or lies outside its home and open
space. A leader costs more for each border it crosses.

One rule is hard. A label on a leader, or an area's label outside the area, names a
region by where it lies. So at most a quarter of it may lie in other regions. A country's
name lies at home or in open space; without such a place, it goes on a leader into the sea
or is omitted. A point's label without a leader pays only the costs: a capital near a border
has its name next to its dot. `placement.regions` sets how much of this holds: `"strict"`
(default) all of it, `"soft"` only the costs, so that a name without a better place may lie
in a neighbour, `"off"` nothing. When no name may cross a border, add the borders as lines
([maps of countries](../tutorials/shapes.md#maps-of-countries)).

The exact rules are in [spec §4.8](gh:spec/spec.md#48-regions).
