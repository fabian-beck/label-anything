# Lower items

A label may hide the marks of less important items, which then go unlabeled; where a place
beside its mark allows it, it stands neither beside such a mark nor partly on it.

## Context
With `avoid.label.items` hard, every mark blocks every label. In dense regions this
inverts priority: a hub airport finds no position free of the small airports' marks around
it and is omitted, while they keep their labels. With soft `items`, labels cover marks
whose items are labeled elsewhere.

## Decision
- **`avoid.label.lower_items`** and `avoid.leader.lower_items` set the policy for the marks
  of less important items; without them those marks follow `items` (spec §4.4).
- **A covered mark stays unlabeled**, so it is never misattributed.
- **Hidden or clear**: with `placement.own_nearest`, a label beside its mark hides such a
  mark entirely or keeps clear of it, where one of its fixed positions can; a hub among
  denser marks keeps the place its priority gives it.
- **Defaults**: the engine sets no `lower_items`; the `map` preset, and the helpers
  whenever a priority is given, let labels and leaders cover such marks at a cost.

## Consequences
On the 1,000-airport map, 28 of the 30 busiest airports keep their labels, against 16 with
every mark hard. A less important point whose mark is covered goes unlabeled even where it
had room of its own.

## Alternatives
- **Hidden or clear for every item**: 8.7 % fewer labels on maps, and half of the most
  important labels on leaders.
