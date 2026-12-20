# The comparison: Label Anything and other labeling tools

`bench/compare` runs the comparison that the documentation's
[Comparison page](../../docs/comparison.md) shows and explains: Label Anything next to eight
widely used labeling tools, on problems all of them can solve. This README says how to run it
and where each part of the method is implemented. The rest of `bench/` is the regression suite
([`bench/README.md`](../README.md)).

```sh
python3 -m venv bench/.venv
bench/.venv/bin/pip install -r bench/requirements.txt
cargo build --release --manifest-path rust/Cargo.toml -p label-anything-cli
npm ci && npm run build                         # TypeScript CLI
# the other tools: bench/baselines/README.md, "Installation and use"
bench/.venv/bin/python -m bench.scenarios fetch # the data, checked against its SHA-256
bench/.venv/bin/python -m bench.compare build   # the problems -> bench/out/compare/
bench/.venv/bin/python -m bench.compare run --engine rust/target/release/label-anything
bench/.venv/bin/python -m bench.compare page    # page.json again, from results.json
```

`run` options: `--runs N` (timed solves, default 5), `--only METHOD` and `--problem NAME`
(repeatable; `--only rust --only ts` compares just the two implementations),
`--require-tools` (fail when a toolchain is missing instead of leaving the tool out),
`--out DIR` (default `bench-report/compare`), `--cache DIR` and `--fresh` (below). The methods
are `rust` and `ts` (Label Anything), `rust-low` and `rust-high` (the Rust engine at the other
aggressiveness levels), `ggrepel`, `adjusttext`, `textalloc`, `vega-label`, `echarts`, `d3fc`,
`qgis` and `maplibre`, and `ggrepel-ignore`, `adjusttext-ignore`, `textalloc-ignore`,
`vega-label-ignore`, `qgis-ignore` and `maplibre-ignore` (the tools that can avoid obstacles,
not told them: [The methods](#the-methods)); `--only TOOL` selects both methods of a tool.

## Only what changed is solved again

With `--cache DIR`, a run keeps each method's result and times on each problem in DIR and
solves a method on a problem again only when the problem, the tool or the protocol changed. Label
Anything is solved in every run, and every result is scored and drawn again, so a change of the
evaluator reaches every row. [`cache.py`](cache.py) defines the key. `--fresh` solves every
pair again.

```sh
bench/.venv/bin/python -m bench.compare plan --cache bench/cache/compare   # the tools with something to solve
bench/.venv/bin/python -m bench.compare run --engine rust/target/release/label-anything --cache bench/cache/compare
```

`plan` takes the arguments of `run` and prints the tools that the run would solve something
for, so that CI installs only their toolchains. The site of main is built this way
(`.github/workflows/site-run.yml`, called by the Pages workflow), with the cache kept between
workflow runs; a release solves everything again (`--fresh`), so that its page compares
results and times of one run.

## The problems

[`problems.py`](problems.py) builds the problems from the regression suite's data; its module
and function docstrings describe them. The Comparison page shows each one.

The problems come in this order, here and on the page: by group, and in each group from a few
labels among few points to many labels in a crowd. The charts start with the scatterplots, by
how crowded the labeled points are, and end with the charts whose labels go with lines.

| Group | Problem | Data |
|---|---|---|
| charts | `gapminder-2005` | vega-datasets |
| charts | `income-beeswarm` | vega-datasets |
| charts | `metrics-30`, `metrics-100` | React Native 0.63.5 |
| charts | `volcano-50` | test data of Galaxy's volcano plot tool |
| charts | `movies-umap-50` | vega-datasets |
| charts | `life-expectancy-62` | vega-datasets |
| charts | `phillips-curve` | U.S. Bureau of Labor Statistics |
| maps | `airports-world-100`, `airports-europe-100` | OpenFlights, Natural Earth |
| graphs | `lesmis`, `flare-imports` | vega-datasets |

The sources and licenses are listed with those of the regression suite
([`bench/README.md`](../README.md#data-sources-and-licenses)).

## The methods

[`bench/baselines/README.md`](../baselines/README.md) describes the adapter of each tool.
`rust-low` and `rust-high` run the CLI with `--aggressiveness LEVEL --degrade` and that level's
ladder without the steps that change the text (`problems.ladder`).

A tool that can avoid obstacles knows them only as forbidden areas, so it is two methods
(`OBSTACLE_TOOLS` in [`run.py`](run.py)), each solved, timed, scored and shown on its own:
`<tool>` is told the unlabeled points and edges as obstacles (`soft`: `hard`) and
`<tool>-ignore` is not told them (`ignore`). Neither is chosen for the tool. ECharts and d3fc
compare labels only with each other and run once.

## The measures and the time

`measures()` in [`run.py`](run.py) picks the page's measures from what the suite's evaluator
computes: the evaluator's `outcome` and, for obstacles covered,
`coverage.<class>.{area,covered_area}` ([`bench/README.md`](../README.md#evaluator-metrics)).

Every method runs on one thread (`THREADS` in `run.py`). A method's time on a problem is the
median of `--runs` timed solves, with one untimed warm-up in each process: Rust and TypeScript
in a fresh CLI process with `--warmup 1`, the Python tools as repeated calls in the runner's
process, the Node.js, R and PyQGIS tools repeated by the adapter's script. What each tool's own
call covers: [`bench/baselines/README.md`](../baselines/README.md#timing).

## Output

```
bench/out/compare/<group>/<problem>.json, .truth.json, .bg.svg, .bg.png, scenario.json
bench-report/compare/results.json     the run: methods, problems, measures and times per result
bench-report/compare/page.json        the Comparison page's fragments (bench/compare/page.py)
bench-report/compare/results/<method>/<group>/<problem>.json     the placements
bench-report/compare/metrics/<method>/<group>/<problem>.json     every metric of the evaluator
bench-report/compare/img/<method>/<group>__<problem>.svg         the drawing
```

A drawing marks what the measures count, each label as its outcome counts it (`run.shown`):
in red the labels lost to a conflict, with the overlaps, crossings and marks they are lost
for (the more important of two colliding labels stays readable and is not outlined); in
orange the ambiguous labels (a label that lies over a mark as well counts, and is marked, as
in conflict); the × of a point without a label; and the rings of covered obstacles. Each of
these is a group that the drawing's address can leave out: `<problem>.svg#hide-ac` is the
drawing without the ambiguous labels and the conflicts marked (`ISSUES` in
[`render.py`](../render.py), the letters in alphabetical order). The page's switches set this
address.

The documentation site built with a run directory (`bench-report/`, or `LA_BENCH_REPORT`)
shows `compare/page.json` on its Comparison page. Each problem shows Label Anything's drawing
at its defaults and the table of every method; the other drawings are folded below it.
