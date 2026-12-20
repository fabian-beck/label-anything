# Priority and omission

Most real labeling problems do not fit: forty city names in a small map, a thousand
classes in a scatter plot. Something must be left out, and you should decide what. A
**priority** orders the items, and every omitted label comes with an **explanation**.

The examples label 40 cities in a 480 × 320 canvas at 14 px, where not all names fit:

![Crowded cities: the omitted ones are crossed](../assets/gallery/priority-cities.svg)

Red crosses mark the six cities left out. Each city has a population, a region and
possibly a capital flag:

```python
--8<-- "examples/tutorials/python/priority.py:data"
```

## Explicit priorities

The simplest priority is a number per item, `item.priority` in JSON. Higher is more
important.

```python
--8<-- "examples/tutorials/python/priority.py:explicit"
```

With the default omission mode, `strict`, a less important label never takes the place of
a more important one.

## Reading the explanations

```python
--8<-- "examples/tutorials/python/priority.py:explain"
```

```text
Aukel no_feasible_candidate ('items',) () {'tier': 0, 'score': 436375.0, 'rank': 2}
Linsted omitted_by_priority ('items', 'labels') ('Kelsted', 'Dorsted', 'Berau', 'Roslin') {'tier': 0, 'score': 9409.0, 'rank': 35}
Aufel omitted_by_priority ('items', 'labels') ('Kelau', 'Dorsted', 'Heimlin') {'tier': 0, 'score': 29356.0, 'rank': 26}
Talheim no_feasible_candidate ('items',) () {'tier': 0, 'score': 36245.0, 'rank': 22}
Achheim no_feasible_candidate ('items',) () {'tier': 0, 'score': 11523.0, 'rank': 31}
Munham no_feasible_candidate ('items',) () {'tier': 0, 'score': 50147.0, 'rank': 18}
['Linsted', 'Achheim', 'Aufel', 'Talheim', 'Munham', 'Aukel']
0
```

Linsted and Aufel give way to more important labels. Aukel, Talheim, Achheim and Munham
have no place at all, however important: beside each, a label would come too close to
another city's mark to be clearly their own ([avoidance](../how-it-works/avoidance.md)). A
leader (the `distant` model) or a stub (`placement.stubs`) would label them.

Each omitted label reports its `reason`, the hard classes `blocking` its candidates, the
placed labels `blocked_by`, and its place in the priority order. The
[result format](../reference/result.md#placements) lists every reason, and
[why a label is missing](../how-it-works/debugging.md#why-a-label-is-missing) says what to
try for each kind of blocker.

## Priority terms

Instead of giving numbers, you can say what makes an item important: an attribute such as
the population, a built-in measure such as how far it lies from its neighbours, or an
[expression](../reference/expressions.md). Each such **term** is normalized over all items
and weighted, and an item's score is the sum. By default the normalization keeps only the
order of the values (`rank`). A transform such as `log1p` or `sqrt` therefore matters only
with `normalize: "minmax"` or `"none"`.

```python
--8<-- "examples/tutorials/python/priority.py:terms"
```

| built-in term | raw value (larger = more important) |
|---|---|
| `outlierness` | gap to the `k`-th nearest neighbour (default 5) among the items' marks and the `points` class |
| `isolation` | gap to the nearest neighbour |
| `crowding` | −isolation |
| `label_size` | area of the label in em² (negative weight: prefer short labels) |
| `mark_size` | area of the mark in px² |
| `centrality` | −distance to `priority.focus` (default: the canvas center) |
| `degree` | `attrs.degree`, else the number of `obstacles.vector` polyline ends on the mark |
| `input_order` | earlier items first |

## Tiers and required items

A **tier** outranks every score: all items of tier 1 come before all items of tier 0.
Rules `{where, tier}` assign tiers by expression, and the first match wins. `item.tier`
sets one directly. `item.required: true` ranks above every tier.

```python
--8<-- "examples/tutorials/python/priority.py:tiers"
```

## A priority function

In Python, JavaScript (`PlaceOptions.priority`) and Java (`Priority.callback`), a function
can compute each item's priority. It returns a score or `(tier, score)` and runs once per
item before the solve.

```python
--8<-- "examples/tutorials/python/priority.py:callable"
```

## Type size by importance

`font_classes` gives the most important labels larger or bolder text, as a map sets its
capital larger than its villages. Each class takes the next stretch of the priority order,
up to its `first`: a number of items, or a share like `"25%"`. The last class may take the
rest.

```python
--8<-- "examples/tutorials/python/priority.py:font-classes"
```

The scale applies to the text and to lengths in em, such as the offset and the padding.
Lengths in px, icons and boxes keep their size. Each placement reports its class
(`priority.font_class`) and the size and weight to draw (`text.font_size`,
`text.font_weight`).

## Important labels over minor marks

By default, every mark keeps every other item's label away. In a crowd, the dots of minor
items can then leave an important item no place. With `avoid.label.lower_items` set to a
weight, a label may cover the marks of less important items, which then stay unlabeled.
`avoid.leader.lower_items` lets leaders pass such marks.

```json
{"avoid": {"label": {"lower_items": 10}, "leader": {"lower_items": 2.5}}}
```

On a world map of the 1,000 busiest airports, this brings back ATL, ORD, LHR, CDG and FRA,
which smaller airports' dots had blocked. The `map` preset sets these values, as do the
plotting and map helpers when you give them a priority. `"lower_items": "hard"` keeps every
mark clear again.

## Omission modes

The omission mode says what the priority order guarantees:

* `strict` (default): an omitted label would not fit even if only the labels of higher or
  equal priority were placed. Within that, as many labels as possible.
* `prefix`: the placed labels are a prefix of the priority order. Exceptions are members of
  a group label and items whose mark a more important label covers.
* `weighted`: maximize the sum of the non-negative scores, tiers strictly first. Inversions
  are allowed and reported.

```python
--8<-- "examples/tutorials/python/priority.py:modes"
```

```text
strict   placed 25  inversions 0  placed_weighted 0.701
prefix   placed  2  inversions 0  placed_weighted 0.147
weighted placed 25  inversions 0  placed_weighted 0.700
```

`prefix` stops at Aukel, the third city in the order, which has no place. The two cities
before it keep their labels, and every one after it goes without.

## More ways to rank

=== "Coverage"

    "Label at least two cities per region, while there is room." `coverage` reserves the
    top `min_per_group` items of each group of `by`, an expression. They then rank above
    all other items of their tier.

    ```python
    --8<-- "examples/tutorials/python/priority.py:coverage"
    ```

=== "All or none"

    Items with the same `keep_with` name, or a list of item ids, are placed together or not
    at all. Think of a value and its unit, or the two ends of a route.

    ```python
    --8<-- "examples/tutorials/python/priority.py:keep-with"
    ```

=== "Expressions"

    Terms (`expr`), tier rules (`where`) and coverage (`by`) use a small, safe expression
    language over the item. It knows `attrs`, `id`, `index`, `text`, `priority`, `tier`,
    `x` and `y`, arithmetic, comparisons, `in [...]`, and functions such as `log`, `len`,
    `startsWith` and `coalesce`. In terms, booleans count as 1 or 0
    ([reference](../reference/expressions.md)).

    ```python
    --8<-- "examples/tutorials/python/priority.py:expr"
    ```

=== "Limits and ties"

    * `max_labels` caps the number of labels, in priority order.
    * `max_ink_fraction` caps the share of the canvas the labels cover.
    * `band` treats scores closer than `band` as equal.
    * `ties` breaks ties between equal keys: `input_order`, `id`, `anchor_x` or `random`.

Every priority field, with its default, is in the [problem format](../reference/problem.md)
and the [defaults](../reference/defaults.md).

## In JSON

```json
--8<-- "examples/tutorials/problems/priority-cities.json:1:13"
    ...
  ]
}
```

The same in Python, as drawn at the top of this page:

```python
--8<-- "examples/tutorials/python/priority.py:full"
```
