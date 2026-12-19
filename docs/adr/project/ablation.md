# Ablation

A feature stays only while switching it off costs something that can be measured: four
that cost nothing were removed, and free-space seeds are made only where they act.

## Context
The engine grew by additions, and none was ever removed. Every feature costs an option in
the format, code in two implementations that must agree bit for bit, and time in every
solve. An ablation of November 2026 switched each feature off in turn on 115 problems and
then held each one it would remove against the purpose it was built for
([ablation page](../../project/ablation.md)).

## Decision
- **The bar**: a feature stays when its absence costs labels, clarity, validity or
  stability clearly, overall or on the kind of picture it was made for. It goes when
  nothing moves beyond noise, about 0.2 % of the usable labels.
- **Removed** from the format and both implementations, without aliases: the exact search,
  the `soft_overlap` ladder step with `avoid.relaxable`, the buffer ring
  (`defaults.buffer`, `avoid.buffer`) and `canvas.device_pixel_ratio`.
- **Automatic**: free-space seeds (`placement.free_space_seeds: "auto"`) are made only
  with a region map, where they are the open water next to an area
  (ADR obstacles/regions); `true` and `false` override the rule.
- `solver.strategy: "auto"` and `"local"` both mean the greedy pass and the local search.

## Consequences
The format has five options and a ladder step fewer, each core is some 500 lines shorter,
and solves take about 15 % less time for the same number of usable labels. A problem that
sets a removed option is rejected. A label over a hard class as the last resort is gone;
a weight instead of `hard` is the nearest thing.

## Alternatives
- **Judging by the benchmark alone**: it removed the seeds, whose effect on a region map
  the benchmark does not measure. A feature's own purpose is part of the test.
- **Keeping removed options as accepted no-ops**: old files would say something the engine
  no longer does.
