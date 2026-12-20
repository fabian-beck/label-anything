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
3. **Prepare the obstacles**: everything labels should keep off, sorted into classes,
   from vector layers, SVG and images ([avoidance and regions](avoidance.md)).
4. **Generate candidates**: measure each label and list the places it could take, each
   with a cost ([candidates](placement.md)).
5. **Choose** one candidate per item, the most important first, and verify every hard
   constraint ([the solver](placement.md#the-solver)). Then **report** the placements,
   why any label is missing, and the statistics.

The [explainer](https://fabian-beck.github.io/label-anything/playground/explain.html)
replays these steps on a real solve, decision by decision. The
[debug overlay](debugging.md#the-debug-overlay) shows what a solve of yours saw and did.

The exact rules are in the [specification](gh:spec/spec.md), the reasons behind them in
the [design records](gh:docs/adr/README.md), both on GitHub.
