# Architecture decisions

Why the engine and the project around it are the way they are. Each record covers one
topic and is kept current: the decision, the problem it solves, what it costs and what was
tried instead. [project/decision-records](project/decision-records.md) describes how they
are written.

The list below is generated: after adding, renaming or retitling a record, run
`python3 docs/_hooks/la_docs.py --adr-index`. The documentation build fails while it is out
of date.

<!-- la:adr-index -->
## Architecture

* [Layers](architecture/layers.md) — The modules of the core form layers: a module uses only modules below it, in both implementations.
* [Packages](architecture/packages.md) — The engine is a set of small Rust crates mirrored by dependency-free TypeScript packages; the core does no I/O, and everything heavy is an optional feature.
* [Validation](architecture/validation.md) — The JSON Schema is the single source of truth; both implementations validate problems with hand-written code that a reference validator cross-checks in CI.

## Text

* [Text measurement](text/measurement.md) — A bundled font and a simple shaper that adds integers give bit-identical text widths in Rust and TypeScript; prepared texts make the width of any line constant-time, and label boxes fit the ink of their text.

## Obstacles

* [Coverage grids](obstacles/coverage-grids.md) — Soft costs read obstacle coverage from one grid per class with a summed-area table ([Crow 1984](https://doi.org/10.1145/800031.808600)): constant time per rectangle, exact for the rasterized coverage, and continuous as a label moves.
* [Hard constraints](obstacles/hard-constraints.md) — Hard constraints are tested on exact geometry, never on a grid alone, and a final pass verifies the whole placement.
* [Regions](obstacles/regions.md) — A problem may name the regions of its picture — the countries of a map, the bars of a chart — and each label then keeps to its item's region or to open space: three cost terms and one hard rule.
* [SVG backgrounds](obstacles/svg.md) — SVG backgrounds are read by the project's own parser, mirrored line by line in Rust and TypeScript, rather than by usvg or roxmltree.

## Placement

* [Aggressiveness](placement/aggressiveness.md) — How hard the engine tries to place every label is one option with three levels, `low`, `medium` (the default) and `high`. A level sets the defaults of the ladder, the reach of distant labels, fan columns, the search for leader directions and the label margin; never the type size.
* [Areas](placement/areas.md) — The label of an area goes inside the polygon where it has room, at places spread over the part it fits in, and may be turned along the polygon's main axis where an upright label has less room.
* [Columns](placement/columns.md) — Crowds get their labels in a column beside them with fanning leaders, and boundary labels form one aligned column per side. Both are built after the search.
* [Coverage costs](placement/costs.md) — Coverage costs count what a label hides in em², so a weight is the price of hiding one em² of a class, whatever the label's size.
* [Degradation ladder](placement/ladder.md) — An item that finds no free position tries worse options step by step. The default ladder has no margin labels, no step relaxes a hard rule, and candidates that could never be used are dropped as they are generated.
* [Leader search](placement/leader-search.md) — An item that finds no free place for a label on a leader searches further: on rings beyond `placement.max_distance` (the ladder's `distant:f` step, `distant:2` in the default ladders), and, optionally, in the directions between those it tried (`placement.distant_refine`, off by default). Only the items that need it pay for it.
* [Leaders](placement/leaders.md) — Leaders keep 0.4 em from other items' marks and from each other, keep out of the text of other labels, diverge where they start together, stay on the sides an item's position order allows, and bend at most once.
* [Lines](placement/lines.md) — The label of a line — an edge of a node-link diagram, a street, a river — is a straight box along a stretch of the line, on it or beside it, turned to the stretch's direction.
* [Margin](placement/margin.md) — A label touches its own mark, keeps a margin of 0.2 em from other items' marks and twice that from other labels, and is clearly nearer to its own mark than to any other.
* [Unlabeled points](placement/unlabeled-points.md) — A label beside its mark is never nearer to an unlabeled point than to its own mark, by the margin of the own-mark rule where a place beside the mark allows it, unless it hides the point entirely; where no place beside the mark is nearer to it, the label takes a leader. `placement.own_nearest: "items"` keeps the rule to items' marks.

## Priority

* [Lower items](priority/lower-items.md) — A label may hide the marks of less important items, which then go unlabeled; where a place beside its mark allows it, it stands neither beside such a mark nor partly on it. Maps and the plotting helpers let labels cover such marks by default.
* [Priority key](priority/key.md) — Priority is a key `(required, tier, reserved, band(score))`; the greedy pass places one band after another, each with its own ladder, so strict priority holds by construction.
* [Priority repair](priority/repair.md) — When strict omission leaves an item without a label, the repair tries the positions that pruning dropped, and may move one more important label aside to make room, removing at most one less important label.

## Solver

* [Determinism](solver/determinism.md) — The same problem and seed give the same result on every machine, run and thread count, and the Rust and TypeScript cores make the same decisions.
* [Search](solver/search.md) — After the greedy pass, a simulated-annealing local search improves the layout; there is no exact search.
* [Time budget](solver/time-budget.md) — A solve is bounded by an iteration budget rather than the clock, so its result never depends on machine speed; wall-clock guards and cancellation only cut runaway or unwanted solves short, and still return a valid result.

## Motion

* [Label motion](motion/label-motion.md) — The JavaScript helpers animate between solves: labels glide and fade, wait until a change holds, and make way where they meet, while the engine's results stay as they are.
* [Pinned labels](motion/pinned-labels.md) — With `warm_start.pin` every label keeps its box exactly, whatever its priority, and the solve only adds labels around them: while a view is only panned, no label moves. After a zoom, with `pin: "yield"`, the labels that sit at their items stay there, and give way only to more important ones.
* [Warm starts](motion/warm-starts.md) — Given the previous result as `warm_start`, labels keep their place while it is free, follow their anchors, are nudged rather than moved, and prefer near places when they must move.
* [Windows](motion/windows.md) — With `canvas.overscan` the canvas is a window on a larger drawing: labels are placed as if the drawing went on beyond its edges, so a label at the border of a view that pans and zooms keeps its place and is cut there.

## Project

* [Ablation](project/ablation.md) — A feature stays only while switching it off costs something that can be measured: four that cost nothing were removed, and free-space seeds are made only where they act.
* [Benchmark measures](project/benchmark-measures.md) — The evaluator measures for every solver whose a label is, what it hides, how close labels stand and how much clutter they add, with the engine's defaults as thresholds, and measures text as the engine does.
* [Comparison and test suite](project/benchmark-scope.md) — The comparison with other labeling tools is a small set of problems of its own, on the problem every tool solves and at every tool's defaults; the suite that tests Label Anything's features and guards its releases is separate and compares it with no other tool.
* [Decision records](project/decision-records.md) — Major decisions are recorded as short, named records, one per topic and kept current.
* [Solve traces](project/solve-traces.md) — The TypeScript core can record every decision of a solve, which the explainer replays to show how the real algorithm works.
<!-- /la:adr-index -->
