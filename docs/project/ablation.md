# Ablation study

What each feature of the engine is worth. Every feature was switched off in turn (or on,
where it is off by default), the benchmark and the sample problems were solved again, and
the benchmark's evaluator scored the results. Four features added nothing and were removed,
a fifth now switches itself on only where a second check found it at work, and the others
stay, each with the number that justifies it (ADR project/ablation).

The study ran on 28 November 2026 at commit `a4e0e1b`, before the removals.
[`bench/ablation.py`](gh:bench/ablation.py) repeats it for the features that remain.

## Method

**Variants.** A variant is the engine with one feature off, written as a patch of the
problem's options: `weights.lookahead: 0`, a ladder without `wrap`, `placement.fan: "off"`.
Passes that no option controls (the priority repair, the boundary passes, the explanations
of omitted labels) were measured with a build of the engine that could skip them.

**Problems.** 115 in all: the 64 problems of the full benchmark suite with at most 5,000
items, its 4 sequences (162 frames, solved with warm starts), and 47 sample problems of the
conformance suite, the tutorials and the showcase, which exercise what the benchmark
scenarios lack: regions, windows, turned area labels, font classes, every leader style and
raster mode. Together they have 58,580 items, of which the engine as it was places 13,739
labels, 13,736 of them usable.

**One yardstick.** Every result is evaluated against the *unpatched* problem. A variant
without the label margin is still charged for labels that stand too close, and one that
lets leaders cross for the crossings.

**Measures.** *Usable labels*: the change of their sum over the problems, and on how many
problems a variant has more or fewer. *Unclear*, *covered*, *too close* and *leaders*: the
change of the rate of unclear labels, covered points, labels closer than 0.4 em and labels
with a leader, in percentage points, averaged over the problems. *Inversions*: priority
inversions, summed. For a cost term also the measure it is there to move (the position
rank, the leader length, the labels across a contrast border). *Time*: the processor time
of the solves on the 64 benchmark problems, one thread, relative to the engine as it was.
Quality is measured without a clock, so it is the same on every machine.

**The bar.** A feature stays when switching it off costs labels, clarity, validity or
stability clearly, on the whole or in the situations it was made for. It is removed when
nothing moves beyond noise, on any problem group, including its own target measure. Noise
is what a reshuffling of ties does: variants that only change which of two equal positions
is taken (a stronger pruning factor, one of two greedy terms that stand in for each other)
move the usable labels by up to about 25 (0.2 %), better on some problems and worse on
about as many.

## Verdicts

| Feature | Without it | Verdict |
|---|---|---|
| Exact search (`solver.strategy: "exact"`, and `auto` with a budget ≥ 500 ms) | 10 of 115 results change, no label more, 2.5 times the solve time (5.5 times on the sequences) | **removed** |
| Free-space seeds (`placement.free_space_seeds`) and the distance transform | +12 labels (11 problems better, 9 worse), no measure moves, 7 % less time; on a region map they put names into open water ([second check](#second-check)) | **automatic**: with a region map only |
| Ladder step `soft_overlap`, `avoid.relaxable`, `degrade_options.soft_overlap_weight` | at `high`, used on 1 of 111 problems, for 12 labels that had a clear position: one conflict more, no label more; with a relaxable class set hard, 8 % more labels, all over that class ([second check](#second-check)) | **removed** |
| Buffer ring (`defaults.buffer`, `avoid.buffer`) | −10 labels (2 problems better, 7 worse), ambiguity +0.02 points, 4 near-crossings of leaders fewer, time unchanged | **removed** |
| `canvas.device_pixel_ratio` | read by no implementation | **removed** |
| Degradation ladder | −11.7 % usable labels, +509 inversions | kept |
| Distant labels | −13.0 % | kept |
| Slider positions | −5.1 %; with 2 samples per quadrant instead of 4: −0.4 % | kept |
| Local search | −0.9 %, on 32 problems fewer labels and on 1 more; where the greedy pass places everything, 0.6 points fewer leaders | kept |
| Lookahead and starvation terms of the greedy pass | −0.9 % together; each alone is within noise, they stand in for each other | kept |
| Priority repair | −0.7 %, 13 problems worse, none better, +10 inversions | kept |
| Fan columns (`placement.fan: "auto"`) | −0.4 %, 17 problems worse, none better, time unchanged | kept, automatic |
| Distant labels only when crowded (preset `auto`) | with distant labels from the start: 3.2 points more leaders, +139 inversions, −0.2 % labels | kept, automatic |
| Label margin | +2.0 % labels, but 8.2 points more unclear labels | kept |
| Label spacing | +4.2 % labels, but 23 points more labels too close | kept |
| Own mark nearest (`placement.own_nearest`) | +4.9 % labels, but 11 points more unclear labels; without the rule for unlabeled points alone: 5 points more | kept |
| Side margin (`defaults.side_margin`) | +0.25 % labels, 0.5 points more weakly attributed labels, 1.4 points fewer leaders | kept, small |
| Leader clearance | −1.6 % labels, 835 conflicts of leaders with marks | kept |
| Least angle between leaders | 20 pairs of nearly parallel leaders appear | kept |
| Soft classes (`avoid.*` weights) | 4.9 points more unclear labels, twice the covered background | kept |
| Position, leader length, ambiguity, contrast, stability, bends terms | each moves its own measure (below) | kept |
| Wrap step | 395 labels wrap; without it 89 more take a leader and as many labels are placed | kept |
| Pruning (`placement.prune_factor`) | +0.7 % labels, 0.2 points more unclear and 0.3 more covered, 3 % more time | kept |
| Boundary passes | 11 of 40 line-end labels of the benchmark's boundary problem | kept |
| Explanations of omitted labels | no placement depends on them; 7 to 26 % of the time on problems of 1,000 items and more | kept, open |
| `alternatives`, `evict_lower`, internal labels, turned area labels, regions | few problems use them; where they act they do what they say | kept, not judged by score |

## Results

The reference places 13,736 usable labels. "Results changed" counts the problems and
sequences on which any measure moved.

### Search

| Variant | Results changed | Usable labels | Better / worse | Unclear | Covered | Leaders | Inversions | Time |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| no local search | 66 | −121 (−0.88 %) | 1 / 32 | −0.01 | −0.04 | +0.83 | +25 | ×1.02 |
| a tenth of its moves | 56 | −84 (−0.61 %) | 1 / 25 | +0.02 | −0.02 | +0.54 | +20 | |
| three tenths of its moves | 52 | −68 (−0.50 %) | 0 / 21 | 0 | −0.01 | +0.31 | +10 | |
| ten times its moves | 51 | +86 (+0.63 %) | 18 / 0 | −0.01 | +0.03 | −0.35 | −30 | |
| exact search after it | 10 | −1 (−0.01 %) | 0 / 1 | 0 | −0.03 | −0.14 | 0 | ×2.5 (clock) |
| no ladder | 46 | −1,604 (−11.68 %) | 1 / 37 | +1.93 | −0.25 | −5.51 | +509 | |
| no lookahead | 61 | −24 (−0.17 %) | 12 / 15 | −0.02 | +0.03 | +0.18 | −15 | |
| no starvation term | 46 | −54 (−0.39 %) | 11 / 15 | −0.11 | +0.01 | +0.31 | −3 | |
| neither | 69 | −126 (−0.92 %) | 9 / 24 | −0.16 | −0.09 | +0.67 | −19 | ×0.96 |
| no pruning | 35 | +90 (+0.66 %) | 14 / 5 | +0.22 | +0.33 | −0.26 | +20 | ×1.03 |
| pruning at factor 2 | 34 | −23 (−0.17 %) | 6 / 8 | −0.21 | −0.12 | +0.22 | +2 | |
| no priority repair | 20 | −98 (−0.71 %) | 0 / 13 | −0.07 | −0.08 | +0.15 | +10 | |
| no boundary passes | 7 | −11 (−0.08 %) | 0 / 1 | 0 | +0.01 | −0.12 | 0 | |
| omitted labels not explained | 0 | 0 | 0 / 0 | 0 | 0 | 0 | 0 | ×0.95; large problems ×0.74 to ×0.93 |

The local search gains labels where the greedy pass omits some: +121 on those 64 problems,
none on the 47 where everything is placed, where it replaces a leader by a position next to
the mark now and then (0.6 points fewer leaders, 2.6 % less cost). Its yield keeps growing
with the budget: a tenth of the moves keeps a third of the gain, ten times the moves add
another 0.6 %. On the sequences it places 0.5 points more labels and flips 3 points more
labels to another side between frames.

### Ladder and aggressiveness

| Variant | Results changed | Usable labels | Better / worse | Unclear | Leaders | Inversions |
|---|---:|---:|---:|---:|---:|---:|
| without `alternatives` | 3 | −1 | 0 / 1 | −0.01 | 0 | 0 |
| without `wrap` | 20 | +3 (+0.02 %) | 5 / 8 | −0.01 | −0.02 | +1 |
| without `distant` | 35 | −1,602 (−11.66 %) | 1 / 30 | +1.96 | −5.44 | +500 |
| without `evict_lower` | 1 | 0 | 0 / 0 | 0 | 0 | 0 |
| `high` | 65 | +687 (+5.00 %) | 42 / 2 | −0.23 | +0.46 | −141 |
| `high` without `shrink` | 62 | −11 (−0.08 %) | 21 / 12 | −0.11 | −0.17 | −32 |
| `high` without `soft_overlap` | 65 | +688 (+5.01 %) | 42 / 2 | −0.23 | +1.00 | −141 |
| `low` | 86 | −2,596 (−18.90 %) | 1 / 54 | +2.95 | −6.02 | +635 |

What `high` adds over `medium` is the smaller type: 974 labels shrink. `evict_lower` only
acts when a less important label was placed first, which the greedy order rules out except
for `keep_with` sets and warm starts; it changes one sequence.

### Candidates

| Variant | Results changed | Usable labels | Better / worse | Unclear | Leaders | Inversions | Time |
|---|---:|---:|---:|---:|---:|---:|---:|
| no slider positions | 79 | −702 (−5.11 %) | 8 / 42 | −0.41 | +4.03 | +57 | |
| 2 slider samples per quadrant | 74 | −54 (−0.39 %) | 11 / 29 | −0.06 | +0.76 | −112 | large problems ×0.79 |
| 4 fixed positions only | 93 | −982 (−7.15 %) | 5 / 51 | −0.74 | +8.26 | +91 | |
| no distant labels | 78 | −1,785 (−13.00 %) | 2 / 64 | +2.18 | −17.55 | +505 | |
| distant labels from the start (preset `auto`) | 36 of 61 | −31 (−0.23 %) | 19 / 7 | −1.58 | +3.21 | +139 | |
| no free-space seeds | 33 | +12 (+0.09 %) | 11 / 9 | +0.01 | −0.04 | +6 | ×0.93 |
| 12 distant candidates kept instead of 24 | 12 | 0 | 0 / 0 | 0 | +0.24 | 0 | large problems ×0.93 |
| 2 distant rings instead of 4 | 68 | −134 (−0.98 %) | 7 / 19 | +0.02 | +0.24 | +5 | |
| 8 distant directions instead of 16 | 63 | −254 (−1.85 %) | 7 / 36 | +0.07 | −0.84 | −14 | |
| no internal labels | 12 | +2 | 3 / 1 | 0 | +0.03 | +1 | |
| area labels always horizontal | 3 | +2 | 2 / 0 | 0 | 0 | 0 | |
| no fan columns | 19 | −60 (−0.44 %) | 0 / 17 | +0.04 | −0.41 | 0 | ×0.99 |
| stubs on | 72 | +113 (+0.82 %) | 18 / 8 | −0.60 | +2.74 | −81 | ×1.35 |
| no limit on a label's share in other regions | 2 | +5 | 1 / 0 | 0 | −0.02 | −3 | |

On the 24 problems of 1,000 items and more, the third and fourth slider sample take a
fifth of the time and place 1 % of the labels: with 2 samples, 14 of those problems lose 89
labels in all and one, with prefix omission, gains 78, and 2 points more of the labels need
a leader.

### Spacing rules

| Variant | Results changed | Usable labels | Better / worse | Unclear | Too close | Leaders | Time |
|---|---:|---:|---:|---:|---:|---:|---:|
| no margin to other marks | 78 | +269 (+1.96 %) | 39 / 11 | +8.19 | −0.82 | −4.64 | |
| labels may touch | 78 | +571 (+4.16 %) | 40 / 3 | +0.11 | +23.18 | −0.78 | |
| no side margin | 54 | +34 (+0.25 %) | 20 / 9 | +0.06 | 0 | −1.44 | ×1.00 |
| own mark nearest for items only | 33 | +9 (+0.07 %) | 8 / 3 | +5.07 | −0.03 | −1.18 | ×1.02 |
| no own-mark-nearest rule | 77 | +671 (+4.88 %) | 37 / 9 | +11.07 | 0 | −6.34 | |
| no leader clearance | 61 | −221 (−1.61 %) | 11 / 34 | −0.34 | −0.02 | +1.10 | |
| no least angle between leaders | 24 | +12 (+0.09 %) | 7 / 5 | −0.01 | 0 | +0.09 | ×1.04 |
| no buffer ring | 28 | −10 (−0.07 %) | 2 / 7 | 0 | +0.01 | −0.01 | ×0.99 |

Each rule that stays buys the clarity it was written for with labels: the margin and the
own-mark rule keep 8 and 11 points of the labels from being unclear, the spacing keeps
23 points of them from standing too close. The side margin moves little: half a point
fewer weakly attributed labels (another point within 0.5 em) for a quarter of a percent of
the labels. The buffer ring moved nothing: on the benchmark problems the ambiguity rate
was 11.80 % with it and 11.82 % without, and leaders came near each other 26 times with it
and 22 times without.
The margin, the spacing and the leader clearance, all hard rules and all added after the
ring, leave it nothing to do.

### Cost terms

| Term set to 0 | Results changed | Usable labels | Its own measure, with → without |
|---|---:|---:|---|
| `position` | 103 | +72 (+0.52 %) | mean position rank 2.49 → 3.77 |
| `distance` | 23 | +4 | area labels only; adjacent labels are all at the offset |
| `leader_length` | 73 | −46 (−0.33 %) | 90th percentile of leader length 4.6 → 5.4 em |
| `bends` | 4 | 0 | bends per leader 1.00 → 1.08 on the two problems with bent leaders |
| `shape` | 10 | +1 | prefers the unwrapped variant |
| `edge` | 29 | 0 | distance to the canvas edge (not measured by the evaluator) |
| `ambiguity` | 68 | −39 (−0.28 %) | ambiguous labels 8.2 → 8.6 % |
| `contrast` | 15 | +5 | labels across a contrast border ×10 on the raster problems |
| `straddle`, `foreign`, `leader_borders` | 2–3 | −2 … +1 | the two region maps of the problem set |
| `stability` | 4 | 0 | on the sequences, labels move 0.31 em more per frame and 237 more appear or vanish |
| every soft class weight | 64 | +24 (+0.17 %) | soft background covered 3.8 → 8.3 % of the label area, unclear +4.9 |

### Leader crossings

Leader crossings are hard by default. Made soft (`avoid.leader.leaders: 5`), the results
have 350 conflicts and 38 usable labels fewer: a crossing costs a label.
The uncrossing repair is worth having then: without it there are 444 conflicts and 110
labels fewer. Both stay, for hosts that prefer a crossing to an omitted label.

## Second check

The benchmark judges by its measures and its problems. Each removed feature was therefore
held against what its record says it is for, with the engine as it was, the feature on
and off, under the settings where it should matter most, and with measures the evaluator
lacks: the marks and the leaders of other labels within the ring of 0.3 em around a label,
the room around distant labels, the region terms of the cost, the labels placed as well as
the usable ones, renderings of the results that differ, and the sequences solved without a
clock.

**Exact search.** At a budget of 1,000 ms, where `auto` used to run it, on the 67 problems
of at most 400 items that it reached: 4 results differ, the total cost is 0.4 % lower, and
one problem has a label fewer. Nothing lost.

**Buffer ring.** What it was meant to keep out of the ring it did not keep out: 5,427
marks in the ring of a label with it and 5,376 without, 1,287 leaders passing that close
to another label with it and 1,275 without. With the margin, the spacing, the own-mark rule
and the leader clearance all switched off, so that the ring is the only guard, the counts
are 8,177 and 8,162. At four times its weights, 2 % fewer marks in the ring for 11 labels.
Nothing lost.

**Free-space seeds.** One thing was lost, and is back. On a region map the distance
transform counts every region as occupied, so the seeds lie in open water, farther from an
area than the rings reach. On the Europe map of the showcase the name of Morocco stood in
the strait on a leader; without seeds it lay across the border to Algeria. Over 32 variants
of that map (eight type sizes, two levels, with and without the cities) the labels lay
across borders 3.7 % less with seeds (the `straddle` term), 16 names had a position clear
of every region that they lost without, and 4 more labels were placed. The benchmark has
no measure of where a label lies on a region map and two such problems. Elsewhere the
seeds stay neutral: with every soft class made hard, 18 labels of 12,426 fewer without
them (9 problems better, 12 worse), and one tutorial figure loses a label that a seed had
placed. So `placement.free_space_seeds` is `"auto"`: seeds with a region map, none
without, where they cost 7 % of the time; `true` and `false` override it.

**`soft_overlap`.** It did what it was for where the benchmark did not look. With
`points`, `ink` or `lines` set hard and the level `high`, it placed 14,545 labels where
the ladder without it places 13,482, 8 % more, and labels reached 94 % of the populated
parts of the pictures instead of 89 %. All of the gain lies over the class the problem
calls hard, and about 570 labels that had a clear position moved onto it as well, because
the local search took a relaxed position for a usable one: 431 usable labels fewer. No
default or preset sets one of the three classes hard, and one problem of 111 does. It
stays removed. What is no longer available is a label over a hard class *as the last
resort*: the class at a weight of 10 instead of `hard` places 14,421 labels, but 2,199 of
them over the class where `soft_overlap` had 1,672, since a cost applies from the first
position on and not after every other means.

**Stability and the other measures.** Without a clock, labels of the two zoom sequences
move 2 % more per frame than before (0.332 and 0.394 em against 0.327 and 0.387), sides
flip half a point more often, and the placed labels differ by 0.2 points at most; the two
graph sequences are within that. Over the 111 problems, none of the 30 measures the
evaluator reports moved by more than a tenth of a point on average.

## After the changes

The engine as it is now against the engine as it was, on the same 115 problems: 37
results change; 13,741 usable labels instead of 13,736, on 10 problems more and on 8
fewer; no conflict more; unclear labels +0.02 points, leaders −0.05 points, 8 inversions
more; on the sequences 0.1 points fewer labels placed and 89 fewer labels that appear or
vanish. The benchmark problems take 13 to 17 % less processor time (two runs). Of the two
variants for the seeds, switching them off changes the Europe map alone, and switching
them on everywhere changes 33 results for 14 labels fewer (9 problems better, 11 worse)
and 8 % more time.

## What switches itself on and off

The features that are right for some pictures only decide that from the problem. Each has
an option that overrides it.

| Feature | Active when | Override | Measured |
|---|---|---|---|
| Free-space seeds | the problem has a region map: the seeds are the open space next to an area | `placement.free_space_seeds`: `true`, `false` | on the region map 3.7 % less of the labels across borders; without one, 7 % of the time for nothing |
| Distant labels with leaders, preset `auto` | more than 30 % of the items have no free position next to their mark; single items get one from the ladder's `distant` step | `placement.models`, `degrade` | from the start: 3.2 points more leaders, +139 inversions |
| Fan columns | a crowd is left without labels and the column places more of them | `placement.fan`: `off`, `always` | −0.4 % labels without, never better |
| Wrapping | a label finds no free position on one line and has a place to break | `degrade` without `wrap`, `label.wrap` | 395 labels wrap, 89 of them would take a leader |
| Rule for unlabeled points | the problem draws points labels do not ignore | `placement.own_nearest`: `"items"`, `false` | 5 points more unclear labels without |
| Internal labels, turned area labels | the shape has room for the label, the area more room along its axis | `placement.internal`, `placement.area_rotation` | |
| Contrast, region and stability terms | the problem has a raster, regions, a warm start | `weights.*` | see *Cost terms* |
| `evict_lower`, priority repair | a less important label holds a position (sets, warm starts, moves of the search) | `degrade`, `priority.omission` | −0.7 % labels without the repair |
| Local search | always, except with pinned labels | `solver.strategy: "greedy"`, `solver.max_iterations` | −0.9 % labels without |
| Smaller type | never by default | `placement.aggressiveness: "high"`, a `shrink:f` step | +5.0 % labels |
| Stubs | never by default; with `auto`, for labels another mark comes close to | `placement.stubs` | +0.8 % labels, 0.6 points fewer unclear, 35 % more time |

Further rules of this kind were tried. *A local-search budget that follows the problem*:
skipping the search when the greedy pass leaves no label improvable applies to 1 of 115
problems, and a budget per improvable label never binds, since nearly every label has a
cheaper candidate that others block. *No local search for easy problems*: where everything
is placed the search takes a third of the time, but those problems take 5 ms at the median,
and it removes leaders there. *Fewer slider samples for large problems*: a fifth of the
time for 1 % of the labels, a trade and not a case the samples do not fit. None was
adopted.

One is left open. *Explanations of omitted labels* (`reason`, `blocking`, `blocked_by`)
change no placement, and on the 24 problems of 1,000 items and more, where 30 to 100 % of
the labels are omitted, they took 7 % of the processor time in one pass and 26 % in
another. Leaving them out for such problems, with an option to ask for them, needs a
decision about the result format first: what an omitted label reports when it is not
explained.

With the exact search gone, `solver.strategy: "auto"` no longer changes what it does with
the time budget: `auto` and `local` are the greedy pass and the local search, `greedy`
the greedy pass alone.

## Not judged

What a user asks for by name cannot be scored by switching it off: the leader styles, the
raster modes, the priority terms and omission modes, budgets, font classes, composite
labels, the boundary model, windows and pinned labels. Each is used by at least one
problem of the benchmark, the conformance suite or the tutorials, and none repeats
another. They stay.

Two observations are left as they are. Stubs are off by default, and on they make a
quarter of the weakly attributed labels clear (6.9 of 25.8 points) and place 0.8 % more
labels,
for 35 % more time and 2.7 points more labels with a leader; whether a chart should show
them is a matter of style. And these options are set by no problem of the benchmark, the
conformance suite, the tutorials or the showcase, though each works as described:
`placement.k_distant`, `distant_rings`, `distant_directions`, `min_distance`,
`slider_per_quadrant`, `prune_factor`, `inner_padding`, `internal_circle_ratio`,
`stub_length`, `stub_reach`, `leaders.attach`, `leaders.width`,
`leaders.min_angle_between`, `priority.band`, `priority.focus`,
`priority.budget.max_ink_fraction`, `solver.grid_cell`, `degrade_options.wrap_max_lines`,
`text.shaping` and most of `weights`. The measurements above say what half of them are
worth (fewer rings or directions cost labels, fewer kept candidates do not); they are the
first to look at when the format is trimmed again.

## Limits

The evaluator measures what it measures: a term that keeps labels off the canvas edge has
no number here, and neither had the place of a label on a region map, which the first
round therefore got wrong. The problem set is the benchmark's, with dense maps and scatterplots
weighing most; a feature for a kind of picture it lacks is judged on a handful of sample
problems. Each feature was switched off alone, and the pair that was also switched off
together (lookahead and starvation) shows that two features can stand in for each other.
The sequences are solved with a clock, as a host solves them, so their numbers vary a
little between runs.

## Running it

```sh
cargo build --release --manifest-path rust/Cargo.toml -p label-anything-cli
bench/.venv/bin/python -m bench.scenarios fetch && bench/.venv/bin/python -m bench.scenarios build
bench/.venv/bin/python -m bench.ablation run --engine rust/target/release/label-anything \
    --suite full --extra                                  # every variant, about 90 minutes on 4 cores
bench/.venv/bin/python -m bench.ablation run --engine rust/target/release/label-anything \
    --suite quick --extra --variant no-fan --variant no-seeds
bench/.venv/bin/python -m bench.ablation report          # bench-report/ablation/summary.md
bench/.venv/bin/python -m bench.ablation list            # the variants
```

A new feature gets a variant in `bench/ablation.py` with the option that switches it off,
and a row here.
