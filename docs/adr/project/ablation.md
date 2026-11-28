# Ablation

A feature of the engine stays only while switching it off costs something that can be
measured; four that cost nothing were removed, a fifth is active only where it acts, and
`bench/ablation.py` repeats the test.

## Context
The engine grew by additions: each decision record adds a rule, a pass or an option, and
none removes one. Whether an earlier addition still earns its place after the later ones
was not known. Every feature costs: an option in the format, the schema, two validators,
the bindings and the documentation; code in two implementations that must agree bit for
bit; time in every solve. The benchmark scores a result, and it can score one feature the
same way.

An ablation of 28 November 2026 switched every feature off in turn, or on where it is off
by default, as 66 variants over 115 problems: the benchmark's 64 problems of up to 5,000
items and 4 sequences, and 47 sample problems of the conformance suite, the tutorials and
the showcase. Each result was scored against the unpatched problem, so that a variant
without a rule is still charged for what the rule prevents. The numbers are on the
[ablation page](../../project/ablation.md).

## Decision
- **The bar.** A feature stays when its absence costs labels, clarity, validity or
  stability clearly, on the whole or on the kind of picture it was made for, or when it
  moves the measure it exists for. It goes when nothing moves beyond the noise of
  reshuffled ties (about 0.2 % of the usable labels, better on some problems and worse on
  as many), its own measure included. A small gain at a large cost in time counts as none.
- **Removed, from the format and both implementations, without aliases:**
    - the *exact search* (`solver.strategy: "exact"`, and `auto` with a budget of 500 ms or
      more): 10 of 115 results changed, no label more, 2.5 times the time. The local
      search already ends where a branch and bound over 24 candidates per item ends;
    - the *`soft_overlap` step* with `avoid.relaxable` and
      `degrade_options.soft_overlap_weight`: at `high` it acted on 1 of 111 problems,
      where it put 12 labels over a hard class that had clear positions. With it went the
      second kind of feasibility that every candidate, move and repair carried. Where a
      problem sets `points`, `ink` or `lines` hard it had placed 8 % more labels at `high`,
      all of them over that class, and moved some 570 labels with a clear position onto it
      as well; a label over a hard class as the last resort is no longer available, and a
      weight instead of `hard` is the nearest thing;
    - the *buffer ring* (`defaults.buffer`, `avoid.buffer`): 10 labels of 13,736, the
      ambiguity rate unchanged at 11.8 %, leaders near each other 26 times with it and 22
      without. The label margin, the label spacing and the leader clearance, hard rules
      added after it (ADR placement/margin, ADR placement/leaders), keep what the ring
      only discouraged;
    - *`canvas.device_pixel_ratio`*, which no implementation read.
- **Checked a second time against its purpose.** The benchmark has no measure for what
  some features are for. Each removed feature was held against the purpose its record
  states, on and off in the engine as it was, with measures of that purpose. The exact
  search and the buffer ring did not do what they were for (the ring kept 1 % of the marks
  out of itself). The seeds did one thing nothing else does and had been removed with the
  rest: see the next point.
- **Free-space seeds are automatic** (`placement.free_space_seeds: "auto"`): made when the
  problem has a region map, where the distance transform counts the regions as occupied
  and the seeds are the open water next to an area. On the Europe map they keep 3.7 % of
  the `straddle` cost away and put names such as Morocco's into the sea on a leader.
  Without a region map they changed 33 of 115 results for 14 labels fewer and 8 % more
  time, so none are made there; `true` and `false` override the rule.
- **Kept because measured**: the ladder and distant labels (−12 and −13 % of the usable
  labels without), slider positions (−5 %), the local search, the greedy lookahead and
  starvation terms and the priority repair (−0.7 to −0.9 % each), fan columns (−0.4 %,
  never better without), the margin, the spacing, the own-mark rule and the rule for
  unlabeled points (5 to 23 points of unclear or crowded labels), the leader clearance and
  the least angle between leaders, the soft classes, and the cost terms, each by its own
  measure.
- **Automatic where a feature fits some pictures only.** Distant labels of the `auto`
  preset when the plot is crowded, fan columns when a crowd is left without labels,
  wrapping when one line finds no room, the rule for unlabeled points when the problem
  draws any: each decides from the problem, and each has an option that overrides it. The
  ablation confirmed these rules and found no further one.
- **`solver.strategy: "auto"`** is the greedy pass and the local search, whatever the
  budget; `local` asks for the same, `greedy` for the greedy pass alone.
- **The test stays.** `python -m bench.ablation` holds the variants as patches of the
  problem's options. A new feature gets a variant, and its record the number.

## Consequences
The format has five options and one ladder step fewer, the Rust core about 500 lines fewer and the TypeScript core about 450,
and a candidate is feasible or it is not. Results change where a removed feature acted:
distant labels that stood on a seed without a region map, problems solved with a budget of 500 ms or more,
`high` over a hard class that was relaxable, and ties that the ring's cost used to break.
Measured after the removals on the same 115 problems: 37 results changed, 13,741 usable
labels instead of 13,736 (10 problems better, 8 worse), no conflict more, 8 inversions
more, and 13 to 17 % less processor time on the benchmark problems. A problem that sets a
removed option is rejected by
the validator with `unknown_property`, as any unknown key is.

The ablation judges by the benchmark's measures and problems, and its first round removed
the seeds on that ground alone; a feature's own purpose is now part of the test. A term whose effect the
evaluator does not measure (`weights.edge`) and capabilities a user asks for by name
(leader styles, raster modes, priority modes) were not judged and stay. Features were
switched off one at a time; lookahead and starvation, switched off together as well, show
that two can stand in for each other, so a pair of neutral features is not proven neutral.

## Alternatives
- **Keeping the options as accepted no-ops**: old problem files would validate, and say
  something the engine no longer does. The format may change without deprecation while the
  version is 0.x.
- **A local-search budget that follows the problem**: no search when the greedy pass
  leaves nothing improvable applies to 1 of 115 problems; a budget per improvable label
  never binds, since almost every label has a cheaper candidate that others block; and
  the problems where the search gains no label take 5 ms at the median.
- **No local search at all**: 121 labels fewer, on 32 problems worse and on 1 better, and
  more leaders where everything is placed.
- **No explanations of omitted labels on large problems**: they change no placement and
  took 7 to 26 % of the processor time on the 24 problems of 1,000 items and more. Not
  decided: the result format would have to say what an omitted label reports when it is
  not explained.
- **Two slider samples per quadrant on large problems**: a fifth of the time for 1 % of
  the labels and 2 points more leaders; a trade, not a case the samples do not fit.
- **Stubs on by default**: 0.8 % more labels and a quarter fewer weakly attributed ones,
  for 35 % more time and a leader on 2.7 points more of the labels; a matter of style,
  left to the host (ADR placement/stubs).
- **Removing the options that no problem in the repository sets** (`k_distant`,
  `distant_rings`, `prune_factor` and some twenty more): they are tuning constants that
  work as described, and the ablation says what several are worth. The ablation page lists
  them for the next trimming of the format.
