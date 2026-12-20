# Labels over an SVG chart

An SVG chart is more than pixels: each element has a type, a class and an id. Label
Anything turns every drawn element into obstacle geometry. CSS selectors sort it into
**obstacle classes**, and each class gets its own weight. Points may be covered a little,
the trend line less, text and the legend never.

The chart of the [outliers tutorial](outliers.md), this time as `scatter.svg`:

```xml
--8<-- "examples/tutorials/data/scatter.svg:1:4"
    ...
--8<-- "examples/tutorials/data/scatter.svg:55:57"
    ...
--8<-- "examples/tutorials/data/scatter.svg:338:339"
    ...
--8<-- "examples/tutorials/data/scatter.svg:360:365"
```

## Class rules

`obstacles.svg.classes` is a list of `{selector, class}` rules. For every drawn element,
the **first matching rule** decides its class. Elements that no rule matches get
`default_class` (`"ink"`). The class `"ignore"` drops them.

```json
--8<-- "examples/tutorials/problems/svg-classes.json:1:21"
  "items": [ ... ]
}
```

* `#background` would otherwise be one obstacle covering everything.
* `.legend *` comes before `text`, so the legend's texts are `legend`, not `text`. The
  legend's `<rect>` matches too: labels avoid the whole legend box.
* `.grid line` is ignored: labels and leaders may cross grid lines freely.
* `.axis line` is `axes`, which the `scatter` preset makes hard for labels.
* Tick labels, the title and the axis title are `text`, hard by default.
* `circle.point` matches every dot, the outliers included.

Fills become polygons, strokes capsules and text boxes. Selectors are a CSS subset:

* type, `.class`, `#id` and `*`;
* `[attr]`, `[attr=value]`, `[attr^=value]`, `[attr$=value]` and `[attr*=value]`;
* descendant (space) and child (`>`) combinators, and comma lists;
* `:small` (a bounding box of at most 16 px each way), `:background` (covering at least
  90 % of the canvas), `:filled` and `:unfilled`.

Anything else is a validation error (`pattern`). The full rules are in
[spec §4.5](../reference/spec.md#45-svg-backgrounds): viewports, `<use>`, styles, and what
is not modelled (clipping, masks, filters, markers, dashes).

## Marks taken from the SVG

The outliers are drawn in the SVG too. `svg_id` names the element that draws an item.
With `auto_mark_items: true`, that element becomes the item's **mark**: the shape its
label touches and other labels avoid. It also leaves its obstacle class, so a label pays
nothing for covering its own point. Without `auto_mark_items`, a mark names its element
itself: `{"shape": "from_svg", "svg_id": "o3"}` or
`{"shape": "from_svg", "selector": "circle#o3"}`.

## The result

![The SVG chart with the outliers labeled](../assets/gallery/svg-background.svg)

The SVG's geometry is drawn in grey: dots, lines and the boxes of the texts. All 20 labels
are placed, clear of every text and the legend.

## In Python

```python
--8<-- "examples/tutorials/python/svg_background.py:place"
```

## Checking what the rules matched

A typo in a class name is easy to make and hard to notice: the class never occurs. So
validation warns (`unknown_class`) about every class in `avoid` that no source produces:

```python
--8<-- "examples/tutorials/python/svg_background.py:warnings"
```

To see what each class covers, solve with `debug_svg=True` (CLI: `--debug-svg`). The
overlay has one heatmap layer per class (`heatmap-points`, `heatmap-text`, …).
`stats.grid.classes` lists the classes that occur.

```python
--8<-- "examples/tutorials/python/svg_background.py:debug"
```

## Without class rules

Without `classes`, the preset's rules apply. The `auto` and `scatter` presets sort
elements like this:

* `:background` is ignored;
* text goes into `text`, hard by default;
* circles, ellipses and small shapes go into `points`;
* paths and lines go into `lines`;
* everything else goes into `ink`.

These rules suit SVG exported from matplotlib, ggplot2, Vega or Plotly
([presets](../reference/presets.md)).
