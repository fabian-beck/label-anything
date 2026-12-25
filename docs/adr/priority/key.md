# Priority key

Priority is a key `(required, tier, reserved, score)`; the greedy pass places the items of one
key after those of the higher keys, each with its own ladder, so strict priority holds by construction.

## Context
Strict omission promises that no item is without a label that could have one if only more
important labels existed (spec §9.2). If the ladder ran only after every item had its first
try, it would find the room taken by less important labels.

## Decision
- **The key** is compared in the order `required`, `tier`, `reserved`, `score` (spec
  §9.1). Without priorities every item has the same key, and the solver is free to
  maximize the number of labels. A group's label and a `keep_with` set count as their most
  important member.
- **Coverage** (`priority.coverage`) sets `reserved`, so that no category is left
  unlabeled while space exists.
- **The greedy pass runs band by band** (spec §10.1), a band being the items of one key, each with its ladder before the
  next: no less important label exists yet, so strictness holds without eviction.

## Consequences
`stats.priority_inversions` is 0 in strict and prefix mode by construction; the passes
after the greedy one keep it so (ADR priority/repair), and the verification checks it.
