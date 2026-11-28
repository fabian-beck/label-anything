# Lower items

A label may hide the marks of less important items, which then go unlabeled; where a place
beside its mark allows it, it stands neither beside such a mark nor partly on it. Maps and
the plotting helpers let labels cover such marks by default.

## Context
With `avoid.label.items` hard, every mark blocks every label. In dense regions this
inverts priority: a hub airport finds no position free of the small airports' marks
around it and is omitted, while they keep their labels. Soft `items` does not help:
labels then cover marks whose items are labeled elsewhere.

## Decision
- **`avoid.label.lower_items`** and `avoid.leader.lower_items` set the policy for the
  marks of items of lower key; without them those marks follow `items` (spec §4.4).
- **A covered mark stays unlabeled**: when the label policy is given and not hard, a
  label that covers a less important item's mark excludes every label of that item, so
  the mark is never misattributed.
- **Hidden or clear**: with `placement.own_nearest`, a label beside its mark hides such a
  mark entirely or keeps clear of it. The rule holds only for an item of which one of the
  8 fixed positions can meet it: a hub among denser marks keeps the place its priority
  gives it.
- **`prefix` omission**: a covered item does not end the prefix (spec §9.2).
- **Defaults**: the engine sets no `lower_items`. The `map` preset, and the Python and
  JavaScript helpers whenever a priority is given, set 10 for labels and 2.5 for leaders;
  the caller's own `avoid` wins.

## Consequences
On the 1,000-airport map, 28 of the 30 busiest airports keep their labels, against 16
with every mark hard. A less important point whose mark is covered goes unlabeled even
where it had room of its own. The hidden-or-clear rule costs 3.7 % of the
labels on the benchmark's map problems; the release gate's allow-list
(`bench/gates-allow.json`) names the configurations it moves.

## Alternatives
- **Hidden or clear for every item**: 8.7 % fewer labels on the map problems, and half
  of the most important labels on leaders.
