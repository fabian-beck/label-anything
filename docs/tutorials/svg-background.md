# Labels over an SVG chart

An SVG chart is more than pixels: each element has a type, a class and an id. CSS
selectors sort its elements into **obstacle classes**, and each class gets its own weight.
Points may be covered a little, the trend line less, text and the legend never.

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
the **first matching rule** decides its class. Elements that no rule matches are `ink`,
unless a last rule with the selector `*` says otherwise. The class `"ignore"` drops them.

```json
--8<-- "examples/tutorials/problems/svg-classes.json:1:21"
  "items": [ ... ]
}
```

* `#background` would otherwise be one obstacle covering everything.
* `.legend *` comes before `text`, so the legend's texts and its box are `legend`, which is
  hard.
* `.grid line` is ignored: labels and leaders may cross grid lines freely.

Selectors are a subset of CSS: types, classes, ids, attributes, descendants, children and a
few more ([all of them](../reference/problem.md#svg-selectors)). Any other selector is an
error.

## Marks taken from the SVG

The outliers are drawn in the SVG too. `svg_id` names the element that draws an item. With
`auto_mark_items: true`, that element becomes the item's **mark**: the shape its label
touches. It also leaves its obstacle class, so a label pays nothing for covering its own
point.

The mark is the outline of what the element draws: its fill, or its lines as wide as they
are drawn, and all shapes of a group together. An id that the file does not have, or an
element that draws nothing, leaves a point and an `ignored` warning.

In a drawing whose parts lie on top of one another, such as the layers of an eye, leaders
may not cross the parts around an inner one, and it gets no label. Two options help:

```json
{ "avoid": { "leader": { "items": 0.2 } }, "leaders": { "attach": "center" } }
```

The weight lets leaders cross other marks. `attach` ends each leader at its anchor, a
visible spot of the part that you choose, not at an outline that other parts may cover.

## What the engine reads

Shapes, text, images and `<use>`, with their transforms and styles from attributes, `style`
and `<style>` sheets, custom properties (`var()`) included. Vertical text, text on a path
and `transform-box` give an `ignored` warning; look at them in the
[debug overlay](debugging.md#the-debug-overlay). Clipping, masks, filters, markers, dashes
and scripts have no effect: export the SVG of a page after its scripts have drawn it. Texts
are measured in the bundled font, unless they give their length (`textLength`).

## The result

![The SVG chart with the outliers labeled](../assets/gallery/svg-background.svg)

All 20 labels are placed, clear of every text and the legend.

## In Python

The input files are in [`examples/tutorials/data`](gh:examples/tutorials/data).

```python
--8<-- "examples/tutorials/python/svg_background.py:place"
```

A class in `avoid` that no rule produces, after a typo for instance, gets a validation
warning (`unknown_class`). The [debug overlay](debugging.md#the-debug-overlay)
shows what each class covers.

## Without class rules

Without `classes`, the preset's rules apply. Those of `auto` and `scatter` suit SVG
exported from matplotlib, ggplot2, Vega or Plotly: text is `text`, circles and small
shapes are `points`, paths and lines are `lines` ([presets](../reference/presets.md)). A
filled shape as large as the picture is its background, and ignored.
