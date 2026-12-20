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
| `ink`, `text` | what SVG and raster backgrounds draw; `text` is SVG text |
| any other name | your own classes, from vector layers, SVG class rules, raster sources and class maps |

Class names are identifiers (`[A-Za-z_][A-Za-z0-9_.:-]*`). A class in `avoid` that no
source produces is probably a typo, and gets the warning `unknown_class`.

## How much covering costs

Each class gets one of three values:

* **`"hard"`**: a candidate that touches the class is discarded. The test is exact against
  vector geometry: vector layers, SVG, marks, labels and leaders. Against raster classes it
  is conservative: a label touches the class if it overlaps a grid cell with any coverage.
* **A weight `w ≥ 0`**: a cost per covered amount, measured in the label's font size. A
  label pays `w` × covered area / em², a leader `w` × covered length / em. Hiding one em²
  of a class of weight 1 costs as much as one leader. A thin line costs the same across a
  long label as across a short one ([costs](placement.md#costs)).
* **`"ignore"`**: no interaction.

The key `"*"` sets every class the map does not list. A label inside its own mark covers
only that mark, which hides what lies beneath. So it pays no soft class costs.

## Labels and leaders

`avoid.label` applies to label boxes, `avoid.leader` to leaders:

| Map | Default |
|---|---|
| `avoid.label` | hard: `labels`, `items`, `text`, `canvas_edge`, `own_mark` · `ink`: 0.1 · `*`: 1.0 |
| `avoid.leader` | hard: `leaders`, `labels`, `items` · `ink`: 0.05 · `*`: 0.2 |

Hard classes also keep labels apart. Hard `labels` keep the label spacing
(`defaults.spacing`) between labels. Hard `items` keep the label margin (`defaults.margin`)
from other items' marks.

For leaders, `leaders` means crossings and leaders closer than `leaders.clearance`,
`labels` leaders through labels, and `items` leaders within `leaders.clearance` of other
marks.

**Own mark.** `avoid.label.own_mark` sets how a label treats its own mark. `"hard"`, the
default, never covers it. `"partial:0.3"` covers at most 30 % of it, and `"ignore"` does
not care. Internal labels sit inside their mark by design and are exempt.

## Nearer its own mark

A reader takes a label for the label of the nearest point. So with
`placement.own_nearest` (default `true`), a label next to its mark is never nearer to
another item's mark than to its own. This holds for adjacent and slider labels, also with a
[stub](../tutorials/leaders.md).

* Without a stub, the label must be *clearly* nearer: by its margin, or by the distance
  between the two marks if they are closer than that.
* A label below two touching points therefore takes the side away from the other point, a
  stub or a leader. Otherwise it is left out.
* A mark beside the middle of one of the label's sides stands where that mark's own label
  would go. If it lies more squarely beside the label than the label's own mark, the label
  keeps up to `defaults.side_margin` farther from it.
* Internal labels and labels on leaders are exempt.

The rule also covers the unlabeled points of a chart: the discs of vector layers and the SVG
shapes in class `points`. A label is never nearer to one of them than to its own mark,
unless it hides the point entirely. Hiding it costs the point's class weight. Where no
place beside the mark keeps clear, as in a beeswarm whose dots touch, the label takes a
leader.

The rule does not hold for an item inside a dense field of points, where more than 64
points lie around its mark and more than one per em² as far as its leaders reach. Where the
labeled marks look unlike the other points, `placement.own_nearest: "items"` keeps the
rule to items' marks. The exact rules are in [spec §4.4](../reference/spec.md#44-classes).

## Marks of less important items

`avoid.label.lower_items` sets how a label treats the marks of items with a *lower*
priority. It defaults to the value of `items`. The `map` preset sets it to 10, and so do
the plotting helpers when given a priority. A weight lets important labels claim the space
of the minor marks around them ([priority](../tutorials/priority.md)).

* A covered mark is never mislabeled: its item is omitted (`omitted_by_priority`).
* A label next to its mark hides such a mark entirely or keeps clear of it. Beside a minor
  mark, or partly on it, the label could be read as that mark's.
* Among minor marks so dense that no fixed position can do either, this does not hold for
  that item.

`avoid.leader.lower_items` does the same for leaders.

## Presets and your values

The maps merge **key by key**: the defaults, then the [preset](../reference/presets.md),
then yours. So `{"avoid": {"label": {"ink": 2}}}` changes only `ink`. Each preset sets
weights for the classes of its kind of graphic, such as `points` and `lines` for `scatter`,
or `text` as hard for `map`.

## Choosing values

* Make a class **hard** when covering it is wrong, not just ugly: other labels, map text,
  a legend, data the reader must see. Hard classes leave less room, so more labels need
  leaders or are left out.
* Use **weights** for what labels may cover when that helps: dense unlabeled points, grid
  lines, background shading. Typical weights are 0.1 to 2 per em². The other cost terms
  (position, distance, leaders) are of order 1.
* Ink is everywhere in images and maps, so its weights are small. The exception is a
  picture labeled from its margins: the `illustration` preset charges an em² of covered
  picture like a leader.
* **Ignore** what does not affect legibility: plot backgrounds, area fills under labels,
  faint grid lines.
* Leaders are thin and may cross much that labels must not. Give them lower weights than
  labels, as the defaults do ([leaders](../tutorials/leaders.md)).

## Regions

A label reads as naming the region it lies in: a country's name inside the country, a
bar's value on the bar. **Regions** tell the engine which parts of the picture these are:
the countries of a map, the bars of a chart, the compartments of a diagram. Each label then
stays inside its own region or in **open space**, such as the sea or the plot's
background. Its leaders cross few borders.

Regions are not obstacles. A label may lie anywhere in its own region, and the picture's
fills can stay `ignore`. Do not confuse them with `canvas.region`, the rectangle labels
must stay in.

```json
{
  "obstacles": {
    "svg": {
      "path": "europe-map.svg",
      "classes": [{ "selector": ".seas text", "class": "seas" }, { "selector": "*", "class": "ignore" }],
      "regions": ".land path"
    }
  }
}
```

Here every country of the map (`<g class="land"><path id="FRA" …/>…</g>`) is a region.
The sea, which no rule matches, is open space. The [map of Europe](../gallery.md) is this
problem: each country's name stays at home or goes out on a leader into the sea.

### Where regions come from

* **SVG sources**: `regions` is a selector or a list of rules `{selector, region}`. With a
  selector, every matching element is a region of its own, named by its `id`. With rules,
  the first matching rule decides. Only drawn fills count, not strokes or text. A fill
  belongs to the nearest element that a rule matches, itself or an ancestor. So
  `"g.country"` makes one country of all the paths in its group.
* **Vector layers**: `region` puts the layer's polygons, rects, circles and shapes on the
  region map. A layer with a `region` and no `class` adds no obstacles.

`region` says what the geometry is:

| `region` | |
|---|---|
| `"each"` (default of SVG rules) | every element (in a vector layer: every polygon, rect, circle, shape) is a region of its own |
| `"open"` | open space: clears the regions below it, such as a lake inside a country |
| `"none"` | not a region: a rule that keeps later rules from matching |
| any other name | that region: all geometry with the same name, in every source, is one region |

```json
{
  "obstacles": {
    "svg": {
      "path": "map.svg",
      "regions": [
        { "selector": ".lake", "region": "open" },
        { "selector": ".land path" }
      ]
    },
    "vector": [
      { "region": "island", "polygons": [[[600, 40], [700, 40], [700, 120], [600, 120]]] }
    ]
  }
}
```

Later sources lie on top of earlier ones: SVG sources first, then vector layers, in order.

### Home

Each item has a **home** region:

1. the region named by `item.region`;
2. else the region under the item's reference point: a point's anchor, an area's pole;
3. for a dot in open space, such as a coastal city: the region with most cells next to its
   mark.

A name that no region has gets the warning `unknown_region`.

### What regions change

| | | Default |
|---|---|---|
| `weights.straddle` | a label across region borders, per em² of its box (the box's area when half in one region and half in another) | 0.5 |
| `weights.foreign` | a label's area in regions other than its home and open space, per em² | 0.5 |
| `weights.leader_borders` | each region border a leader crosses | 1.0 |
| `placement.max_foreign` | the largest share of a label that may lie in other regions, for labels that name a region by where they lie: an area item's label (internal ones aside), or any label on a leader | 0.25 |

`max_foreign` is a hard rule. A country's name lies at home or in open space, with at most
a quarter of it in other countries. Without such a place, it gets smaller, goes on a leader
into the sea, or is left out. Its explanation then lists `regions` among the hard classes
that rejected its candidates. Point labels without a leader keep only the cost: a capital
near a border has its name next to its dot, wherever that is. Set `max_foreign` to 1 to
leave everything to the weights.

Distant labels look for free space in open space too. On a region map, the free-space
seeds (`placement.free_space_seeds`) add the places farthest from every region to an
item's distant positions. A name on a leader then goes to the sea rather than onto the next
country. `false` turns them off.

The engine samples regions on the obstacle grid (`solver.grid_cell`). That is exact to the
cell, and takes constant time for a label away from borders. The definitions are in
[spec §4.8](../reference/spec.md#48-regions).

Design records: ADR placement/margin, ADR placement/unlabeled-points,
ADR priority/lower-items, ADR placement/costs, ADR obstacles/regions.
