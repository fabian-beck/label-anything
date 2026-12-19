# Priority key

Priority is a key `(required, tier, reserved, band(score))`; the greedy pass places one
band after another, each with its own ladder, so strict priority holds by construction.

## Context
Strict omission promises that no item is without a label that could have one if only
more important labels existed (spec §9.2). The ladder gives an item that finds no place
smaller or farther labels. Run after every item had its first try, it would find the room
taken by less important labels.

## Decision
- **The key** is `(required, tier, reserved, band(score))`, compared in that order (spec
  §9.1). The tie rule only orders processing. Without priorities every item has the same
  key, and the solver is free to maximize the number of labels.
- **Coverage** (`priority.coverage`) sets `reserved` between tier and score, so a
  reserved item outranks the other items of its tier. Otherwise "never leave a category
  unlabeled while space exists" could not be guaranteed.
- **The greedy pass runs band by band** (spec §10.1): the undegraded labels of a band
  first, most constrained item first, then the ladder for the band's leftovers. No label
  of lower key exists yet while a band runs, so strictness holds without eviction; the
  ladder step `evict_lower` matters for the local search, warm starts and `keep_with`
  roll-backs.
- **`weighted` omission** maximizes the summed scores per tier, with a small bonus per
  label, so more labels win among equal sums.

## Consequences
`stats.priority_inversions` is 0 in strict and prefix mode by the way the greedy pass
runs. The local search and the passes after it keep it so (ADR priority/repair), and the
verification checks it again.
