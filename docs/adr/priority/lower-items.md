# Lower items

A label that finds no other place may hide the marks of less important items, which then go
unlabeled; where a place beside its mark allows it, it stands neither beside such a mark nor
partly on it.

## Context
With `avoid.label.items` hard, every mark blocks every label. In dense regions this
inverts priority: a hub airport finds no position free of the small airports' marks around
it and is omitted, while they keep their labels. With soft `items`, labels cover marks
whose items are labeled elsewhere. And at a cost like any other, a label covers a mark where
that is merely cheaper than a leader: readers miss a point that had room to be seen.

## Decision
- **`avoid.label.lower_items`** and `avoid.leader.lower_items` set the policy for the marks
  of less important items; without them those marks follow `items` (spec §4.4).
- **The last resort**: with a weight, a label covers such a mark only where it finds no
  other place, not even on a leader. Among such places the weight decides. With `ignore` it
  covers freely. The dot of an area or a line is not drawn, so it costs its weight only: no
  country's name leaves the country for the middle of a river.
- **A covered mark stays unlabeled**, so it is never misattributed.
- **Hidden or clear**: with `placement.own_nearest`, a label beside its mark hides such a
  mark entirely or keeps clear of it, where one of its fixed positions can; a hub among
  denser marks keeps the place its priority gives it.
- **Defaults**: the engine sets no `lower_items`; the `map` preset, and the helpers
  whenever a priority is given, let labels and leaders cover such marks at a cost.

## Consequences
On the 1,000-airport map all 30 of the busiest airports keep their labels, against 16 with
every mark hard, and 93 of the 100 busiest. 86 marks are covered; at a cost like any other
it was 117, with 85 of the 100 busiest labeled. A less important point whose mark is
covered goes unlabeled even where it had room of its own.

## Alternatives
- **Only leaders over such marks**, labels hard, in the charts of the helpers: no point is
  ever hidden, and up to 150 points hardly a label is lost. But the 15 labels asked for in a
  cloud of 1,000 points then name only 8 of the 15 most important ones, without a word.
- **Hidden or clear for every item**: 8.7 % fewer labels on maps, and half of the most
  important labels on leaders.
