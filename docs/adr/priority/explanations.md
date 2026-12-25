# Explanations

Every omitted label has a `reason`; which classes and labels are in its way is worked out
only on request (`explanations` in `output.include`).

## Context
Labels are for the readers of a picture, who never see why one is missing. Its author wants
to know, now and then. A solve drops candidates that placed labels block without looking
further, so telling what exactly stands in the way takes work of its own: a few of those
candidates are generated and evaluated again, for every omitted label. Nothing that draws
labels reads the answer.

## Decision
- **By default** an omitted label reports its `reason`, from what the solve knows anyway. A
  candidate that a placed label blocked counts as blocked by it alone, although it may break
  a hard constraint as well, so `omitted_by_priority` also covers labels that would have no
  place without the others.
- **With `explanations` in `output.include`** the result adds `blocking` and `blocked_by`,
  and tells the two reasons apart (spec §9.3). The debug overlay shows them, so
  `output.debug_svg` implies them.

## Consequences
They never change the placement. Without them the cost of a solve no longer grows with the
number of omitted labels, which can be most of them in a crowd. Whoever wonders about a
missing label solves once more with them.
