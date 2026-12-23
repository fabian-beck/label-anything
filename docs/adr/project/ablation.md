# Ablation

A feature stays only while switching it off costs something that can be measured: those
that cost nothing were removed, and free-space seeds are made only where they act.

## Context
Every feature costs an option in the format, code in two implementations that must agree
bit for bit, and time in every solve, yet the engine had grown by additions only.
Switching each feature off in turn shows which ones still earn that cost.

## Decision
- **The bar**: a feature stays when its absence clearly costs labels, clarity, validity or
  stability, overall or on the kind of picture it was made for. It goes when nothing moves
  beyond noise, about 0.2 % of the usable labels.
- **Removed** from the format and both implementations, without aliases: the exact search
  (ADR solver/search), the `soft_overlap` ladder step with `avoid.relaxable`, the buffer
  ring (`defaults.buffer`, `avoid.buffer`), `canvas.device_pixel_ratio`, the `evict_lower`
  ladder step (items are placed in priority order, and the priority repair does the rest)
  and `placement.k_distant` (pruning by cost already drops the distant places it cut).
- **Averages hide pictures**: a feature is also judged by the picture it loses most on, and
  by which items lose their labels. Removing a label for a more important one (ADR
  solver/search) moves the number of labels by less than the noise, but without it more
  important items stay unlabeled on a quarter of the pictures.
- **Free-space seeds** are made only on a region map, where they lie in open space next to
  an area (ADR obstacles/regions).

## Consequences
Solves take about 15 % less time for the same number of usable labels. A problem that sets
a removed option is rejected. A label over a hard class as the last resort is gone; a
weight instead of `hard` is the nearest thing.

## Alternatives
- **Judging by the benchmark alone**: it would have removed the seeds, whose effect on a
  region map the benchmark does not measure.
- **Keeping removed options as accepted no-ops**: old files would say something the engine
  no longer does.
