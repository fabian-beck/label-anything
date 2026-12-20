# How it works

One problem goes in, one result comes out:

```text
result = place(problem)        problem.v1.json  →  result.v1.json
report = validate(problem)     { valid, errors[], warnings[] }
```

The [problem](../reference/problem.md) lists the items to label, what to avoid and the
options. The [result](../reference/result.md) has one placement per item, and statistics.

## How a solve works

Every implementation runs the same steps:

1. **Validate** the whole problem, reporting every error at once ([debugging](debugging.md)).
2. **Merge the options**: the defaults, then the [preset](../reference/presets.md), then
   the problem's own.
3. **Prepare the obstacles.** Vector layers, SVG and raster backgrounds become classed
   geometry and coverage grids ([avoidance](avoidance.md)). The picture's regions become a
   region map ([regions](avoidance.md#regions)).
4. **Measure the labels** and build their variants: wrapped, alternative, truncated,
   shrunk.
5. **Generate candidates** for each item: adjacent, slider, internal, distant, boundary
   ([candidates](placement.md#candidate-models)).
6. **Choose** one candidate per item. A greedy pass goes in priority order, with the
   degradation ladder. Local search follows, then columns for crowds and repairs
   ([the solver](placement.md#the-solver)).
7. **Verify** every hard constraint independently. Then **report** the placements, the
   explanations and the statistics.

The [explainer](https://fabian-beck.github.io/label-anything/playground/explain.html)
replays these steps on a real solve, decision by decision. The
[debug overlay](debugging.md#the-debug-overlay) shows what a solve of yours saw and did.

## Read on

* [Avoidance and regions](avoidance.md): what labels and leaders may cover, and what it
  costs.
* [Candidates and the solver](placement.md): where a label may go, and how one place per
  label is chosen.
* [Debugging](debugging.md): validation, missing labels and the debug overlay.

The exact rules are in the [specification](../reference/spec.md). The reasons behind them
are in the [design records](gh:docs/adr/README.md) on GitHub.
