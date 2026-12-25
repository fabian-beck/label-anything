# Priority and omission

Most real labeling problems do not fit: forty city names in a small map, a thousand
classes in a scatter plot. Something must be left out, and you should decide what. A
**priority** orders the items, and the engine can **explain** every omitted label.

The examples label 40 cities in a 480 × 320 canvas at 14 px, where not all names fit:

![Crowded cities: the omitted ones are crossed](../assets/gallery/priority-cities.svg)

Red crosses mark the six cities left out. Each city has a population, a region and
possibly a capital flag. The Python code of this page starts with them, in
[`examples/tutorials/data`](gh:examples/tutorials/data):

```python
--8<-- "examples/tutorials/python/priority.py:data"
```

## Explicit priorities

The simplest priority is a number per item, `item.priority` in JSON. Higher is more
important. No label is left out because of less important ones: a label that is left out
would find no free place without them either.

```python
--8<-- "examples/tutorials/python/priority.py:explicit"
```

## Reading the explanations

Every omitted label has a `reason`. With `include="explanations"` (`"output": {"include": ["explanations"]}`
in JSON) it also lists what is in its way:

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

Linsted and Aufel give way to more important labels, listed in `blocked_by`. Aukel,
Talheim, Achheim and Munham have no place at all, however important: beside each, a label
would come too close to another city's mark. [Leaders](leaders.md) would label most of
them.
[Why a label is missing](debugging.md#why-a-label-is-missing) says what to
try for each kind of blocker.

## Priority terms

Instead of giving numbers, you can say what makes an item important: an attribute such as
the population, a built-in measure such as how far it lies from its neighbours, or an
[expression](../reference/expressions.md). Each such **term** is normalized over all items
and weighted, and an item's score is the sum.

=== "Python"

    ```python
    --8<-- "examples/tutorials/python/priority.py:terms"
    ```

=== "JSON"

    Each term names an `attr`, a `builtin` or an `expr`; `weight` is 1 unless given.

    ```json
    {
      "priority": {
        "terms": [
          { "expr": "log1p(attrs.pop)", "normalize": "minmax" },
          { "builtin": "outlierness", "weight": 0.5 },
          { "builtin": "label_size", "weight": -0.2 }
        ]
      }
    }
    ```

| built-in term | raw value (larger = more important) |
|---|---|
| `outlierness` | gap to the `k`-th nearest neighbour (default 5; 1: the nearest) among the items' marks and the `points` class |
| `label_size` | area of the label in em² (negative weight: prefer short labels) |
| `mark_size` | area of the mark in px² |
| `centrality` | −distance to the term's `focus`, a point in the coordinates of the anchors (default: the canvas center) |
| `degree` | `attrs.degree`, else the number of `obstacles.vector` polyline ends on the mark |
| `input_order` | earlier items first |

By default (`normalize: "rank"`), only the order of a term's values counts. With `"minmax"`
their sizes count too; an expression then keeps one huge value from outweighing all others:
`{"expr": "log1p(attrs.pop)", "normalize": "minmax"}`.

## Tiers and required items

A **tier** outranks every score: all items of tier 1 come before all items of tier 0.
Rules `{where, tier}` assign tiers by expression, and the first match wins.
`item.required: true` ranks above every tier.

```python
--8<-- "examples/tutorials/python/priority.py:tiers"
```

## Important labels over minor marks

By default, every mark keeps every other item's label away, so in a crowd the dots of
minor items can leave an important item no place. With `avoid.label.lower_items` set to a
weight, a label may cover the marks of less important items, which then stay unlabeled.
`avoid.leader.lower_items` lets leaders pass such marks. The `map` preset sets both.

```json
{"avoid": {"label": {"lower_items": 10}, "leader": {"lower_items": 2.5}}}
```

## Omission modes

The omission mode says what the priority order guarantees:

* `strict` (default): an omitted label would not fit even if only the labels of higher or
  equal priority were placed.
* `prefix`: the placed labels are the top of the priority order, without gaps.

```python
--8<-- "examples/tutorials/python/priority.py:modes"
```

```text
strict placed 25  inversions 0  placed_weighted 0.703
prefix placed  2  inversions 0  placed_weighted 0.147
```

`prefix` stops at Aukel, the third city in the order, which has no place.

## When no label may be missing

Where every label counts, give overlaps a price instead of forbidding them:

```python
--8<-- "examples/tutorials/python/priority.py:every"
```

All 40 cities have their label then. With `distant` among the models, a label weighs a
[leader](leaders.md) against an overlap, and covers another label or a mark only where both
its surroundings and a leader of 8 em offer nothing better. When labels pile up even so, the
picture is too small for them, and only a larger one or a smaller font helps.

## More ways to rank

=== "Coverage"

    "Label at least two cities per region, while there is room." `coverage` reserves the
    top `min_per_group` items of each group of `by`, an expression.

    ```python
    --8<-- "examples/tutorials/python/priority.py:coverage"
    ```

=== "All or none"

    Items with the same `keep_with` name are placed together or not at all: a value and
    its unit, or the two ends of a route. The set counts as its most important item.

    ```python
    --8<-- "examples/tutorials/python/priority.py:keep-with"
    ```

=== "Type size"

    `font_classes` sets the most important labels larger or bolder, as a map sets its
    capital larger than its villages. Each class takes the next stretch of the priority
    order, up to its `first`: a number of items or a share.

    ```python
    --8<-- "examples/tutorials/python/priority.py:font-classes"
    ```

=== "Limits"

    `max_labels` caps the number of labels, in priority order.

All of these are in the [complete program](gh:examples/tutorials/python/priority.py).
Every priority field, with its default, is in the [defaults](../reference/defaults.md).

## In JSON

The problem drawn at the top of this page:

```json
--8<-- "examples/tutorials/problems/priority-cities.json:1:13"
    ...
  ]
}
```
