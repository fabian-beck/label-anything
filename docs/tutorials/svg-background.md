# Labels over an SVG chart

CSS selectors sort the elements of an SVG chart into **obstacle classes**, each with its
own weight. Labels may then cover points a little, the trend line less, and text and the
legend never.

The chart of the [outliers tutorial](outliers.md), this time as `scatter.svg`:

```xml
<svg width="800" height="600" ...>
  <rect id="background" .../>
  <text class="title" ...>Classes by size and coupling</text>
  <g class="grid"> <line .../> ... </g>
  <g class="axis"> <line .../> ... </g>
  <g class="ticks"> <text ...>0</text> ... </g>
  <path class="trend" .../>
  <g class="points"> <circle class="point" .../> ... </g>
  <g class="outliers"> <circle class="point outlier" id="o0" .../> ... </g>
  <g class="legend"> <rect .../> <circle .../> <text ...>class</text> ... </g>
</svg>
```

## Class rules

`obstacles.svg.classes` is a list of `{selector, class}` rules. For every drawn element,
the **first matching rule** decides its class. Elements that no rule matches are `ink`,
unless a last rule with the selector `*` says otherwise. The class `"ignore"` drops them.

```json
--8<-- "examples/tutorials/problems/svg-classes.json:1:22"
  "items": [ ... ]
}
```

* `#background` would otherwise be one obstacle covering everything.
* `.legend *` comes before `text`, so the legend's texts and its box are `legend`, which is
  hard.
* `.grid line` is ignored: labels and leaders may cross grid lines freely.

Selectors are a subset of CSS: types, classes, ids, attributes, and the descendant and
child combinators. Anything else is a validation error
([spec §4.5](gh:spec/spec.md#45-svg-backgrounds)).

## Marks taken from the SVG

The SVG draws the outliers, too. `svg_id` names the element that draws an item. With
`auto_mark_items: true`, that element becomes the item's **mark**, the shape its label
touches. It also leaves its obstacle class, so a label pays nothing for covering its own
point.

## The result

![The SVG chart with the outliers labeled](../assets/gallery/svg-background.svg)

All 20 labels are placed, and none covers a text or the legend.

## In Python

```python
--8<-- "examples/tutorials/python/svg_background.py:place"
```

A class in `avoid` that no rule produces, such as a misspelled one, gets a validation
warning (`unknown_class`). The [debug overlay](debugging.md#the-debug-overlay) shows what
each class covers.

## Without class rules

Without `classes`, the preset's rules apply. Those of `auto` and `scatter` suit SVG
exported from matplotlib, ggplot2, Vega or Plotly: text is `text`, circles and small
shapes are `points`, paths and lines are `lines` ([presets](../reference/presets.md)).
