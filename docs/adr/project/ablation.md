# Ablation

A feature of the engine stays only while switching it off costs something that can be
measured: four that cost nothing were removed, and free-space seeds are made only where
they act.

## Context
The engine grew by additions: each decision record adds a rule, a pass or an option, and
none removes one. Every feature costs an option in the format, the schema, two validators,
the bindings and the documentation, code in two implementations that must agree bit for
bit, and time in every solve. Whether an earlier addition still earned its place after the
later ones was not known.

An ablation of 28 November 2026 switched every feature off in turn, as 66 variants over
115 problems (the benchmark and the sample problems), each result scored against the
unpatched problem. A second round held every feature it would remove against the purpose
its record states, with measures of that purpose the benchmark lacks. The numbers are on
the [ablation page](../../project/ablation.md).

## Decision
- **The bar.** A feature stays when its absence costs labels, clarity, validity or
  stability clearly, on the whole or on the kind of picture it was made for, or when it
  moves the measure it exists for. It goes when nothing moves beyond the noise of
  reshuffled ties, about 0.2 % of the usable labels, its own purpose included.
- **Removed, from the format and both implementations, without aliases:**
    - the *exact search* (`solver.strategy: "exact"`, and `auto` with a budget of 500 ms
      or more): 10 of 115 results changed, no label more, 2.5 times the time;
    - the *`soft_overlap` step* with `avoid.relaxable` and
      `degrade_options.soft_overlap_weight`: where a problem sets `points`, `ink` or
      `lines` hard it placed 8 % more labels at `high`, all over that class, and moved
      labels with a clear position onto it as well; elsewhere it did nothing. With it went
      the second kind of feasibility that every candidate, move and repair carried;
    - the *buffer ring* (`defaults.buffer`, `avoid.buffer`): as many marks lay in the
      ring with it as without. The margin, the spacing and the leader clearance, hard rules added after
      it (ADR placement/margin, ADR placement/leaders), do what it only discouraged;
    - *`canvas.device_pixel_ratio`*, which no implementation read.
- **Free-space seeds are automatic** (`placement.free_space_seeds: "auto"`): made when the
  problem has a region map, where the distance transform counts the regions as occupied
  and the seeds are the open water next to an area (ADR obstacles/regions). On the Europe
  map they put names such as Morocco's into the sea, and labels lie across borders 3.7 %
  less. Without a region map they changed results for no gain and 7 % more time,
  so none are made there; `true` and `false` override the rule.
- **`solver.strategy: "auto"`** is the greedy pass and the local search, whatever the
  budget; `local` asks for the same, `greedy` for the greedy pass alone.

## Consequences
The format has five options and one ladder step fewer, each core is some 500 lines
shorter, and a candidate is feasible or it is not. Results change where a removed feature
acted: 37 of the 115, for 13,741 usable labels instead of 13,736, no conflict more, and
about 15 % less processor time on the benchmark problems. A problem that sets a removed
option is rejected by the validator. A label over a hard class as the last resort is no
longer available; a weight instead of `hard` is the nearest thing.

The first round judged by the benchmark's measures alone and removed the seeds, whose
effect on a region map it cannot see. A feature's own purpose is part of the test.

## Alternatives
- **Keeping the options as accepted no-ops**: old problem files would validate, and say
  something the engine no longer does.
- **A local-search budget that follows the problem**: it applies to 1 of 115 problems.
- **No explanations of omitted labels on large problems**: they change no placement and
  took 7 to 26 % of the time there. Not decided: the result would have to say what an
  unexplained label reports.
- **Keeping the scripts of the study in the repository**: they depend on options that no
  longer exist. The ablation page keeps the numbers.
