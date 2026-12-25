# Priority and omission

When not all labels fit, some are left out. **Priorities** decide which, and the engine
can **explain** every omitted label.

The examples label 40 cities on a 480 × 320 canvas at 14 px. Red crosses mark the six
cities left out:

![Crowded cities: the omitted ones are crossed](../assets/gallery/priority-cities.svg)

Each city has a population, a region and possibly a capital flag. `degrade` leaves out what
does not fit rather than wrap or shrink it or put it on a leader:

```python
--8<-- "examples/tutorials/python/priority.py:data"
```

## Explicit priorities

The simplest priority is a number per item, `item.priority` in JSON. Higher is more
important, and no label is left out because of a less important one.

```python
--8<-- "examples/tutorials/python/priority.py:explicit"
```

## Reading the explanations

Every omitted label has a `reason`. With `include="explanations"`
(`"output": {"include": ["explanations"]}` in JSON) it also lists what is in its way:

```python
--8<-- "examples/tutorials/python/priority.py:explain"
```

```text
Aukel no_feasible_candidate ('items',)
Linsted omitted_by_priority ('items', 'labels') Kelsted Dorsted Berau Roslin
Aufel omitted_by_priority ('items', 'labels') Kelau Dorsted Heimlin
Talheim no_feasible_candidate ('items',)
Achheim no_feasible_candidate ('items',)
Munham no_feasible_candidate ('items',)
```

Linsted and Aufel give way to more important labels, listed in `blocked_by`. The other
four have no place at all, however important: beside each, a label would come too close to
another city's mark. With `"distant"` in `models`, three of them get a label on a
[leader](leaders.md). [Why a label is missing](debugging.md#why-a-label-is-missing) says
what to try for each kind of blocker.

## Priority terms

Instead of giving numbers, you can say what makes an item important: an attribute such as
the population, a built-in measure such as the gap to its neighbors, or an
[expression](../reference/expressions.md). Each such **term** is normalized over all items
and weighted, and an item's score is the sum.

=== "Python"

    ```python
    --8<-- "examples/tutorials/python/priority.py:terms"
    ```

=== "JSON"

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

| Built-in term | Value (larger = more important) |
|---|---|
| `outlierness` | gap to the `k`-th nearest neighbor (default 5) among the items' marks and the `points` class |
| `label_size` | area of the label in em² (a negative weight prefers short labels) |
| `mark_size` | area of the mark in px² |
| `centrality` | nearness to the term's `focus`, a point in the coordinates of the anchors (default: the canvas center) |
| `degree` | `attrs.degree`, else the number of `obstacles.vector` polyline ends on the mark |
| `input_order` | earlier items first |

By default (`normalize: "rank"`), only the order of a term's values counts. With `"minmax"`
their sizes count, too. The logarithm above then keeps one huge city from outweighing all
others.

## Tiers and required items

A **tier** outranks every score: all items of tier 1 come before all items of tier 0.
Rules `{where, tier}` assign tiers by expression, and the first match wins. An item with
`required: true` ranks above every tier.

```python
--8<-- "examples/tutorials/python/priority.py:tiers"
```

## Important labels over minor marks

By default, a label keeps clear of the marks of all other items, so in a crowd the dots of
minor items can leave an important one no place. With `avoid.label.lower_items` set to a
weight, a label that finds no other place, not even on a leader, may cover the marks of less
important items, which then stay unlabeled. `avoid.leader.lower_items` lets leaders pass such
marks. The `map` preset sets both.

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
strict 34
prefix 2
```

`prefix` stops before Aukel, the third city in the order, which has no place.

## When no label may be missing

If every label counts, give overlaps a price instead of forbidding them:

```python
--8<-- "examples/tutorials/python/priority.py:every"
```

All 40 cities then have their label. One covers another label or a mark only if both the places
beside its point and a [leader](leaders.md) of up to 8 em cost more. If labels still pile up, the
picture is too small for them: make it larger, or the font smaller.

## More ways to rank

=== "Coverage"

    `coverage` reserves the top `min_per_group` items of each group of `by`, an
    expression. Here, every region gets at least two labels while there is room.

    ```python
    --8<-- "examples/tutorials/python/priority.py:coverage"
    ```

=== "All or none"

    Items with the same `keep_with` name are placed together or not at all, such as a
    value and its unit, or the two ends of a route. The set counts as its most important item.

    ```python
    --8<-- "examples/tutorials/python/priority.py:keep-with"
    ```

=== "Type size"

    `font_classes` sets the most important labels larger or bolder, as maps do with
    capitals. Each class takes the next stretch of the priority order, up to its `first`:
    a number of items or a share.

    ```python
    --8<-- "examples/tutorials/python/priority.py:font-classes"
    ```

=== "Limits"

    `max_labels` caps the number of labels, in priority order.

The [defaults](../reference/defaults.md) list every priority field. All examples of this page
are in [one program](gh:examples/tutorials/python/priority.py).

## In JSON

The problem drawn at the top of this page:

```json
--8<-- "examples/tutorials/problems/priority-cities.json:1:15"
    ...
  ]
}
```
