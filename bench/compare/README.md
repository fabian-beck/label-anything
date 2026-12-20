# The comparison: Label Anything and other labeling tools

`bench/compare` runs the comparison that the documentation's
[Comparison page](../../docs/comparison.md) shows: Label Anything next to eight widely used
labeling tools, on problems all of them can solve. The page explains the method — the
problems, the settings of each tool, the measures and the time. This README says how to run
the comparison and where each part of the method is implemented. The rest of `bench/` is the
regression suite ([`bench/README.md`](../README.md)).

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
(repeatable; `--only rust --only ts` compares just the two implementations on the same
inputs), `--require-tools` (fail when a toolchain is missing instead of leaving the tool out),
`--out DIR` (default `bench-report/compare`), `--cache DIR` and `--fresh` (below). The methods
are `rust` and `ts` (Label Anything in Rust and in TypeScript on Node.js), `rust-low` and
`rust-high` (the Rust engine at the other aggressiveness levels), `ggrepel`, `adjusttext`,
`textalloc`, `vega-label`, `echarts`, `d3fc`, `qgis` and `maplibre`.

## Only what changed is solved again

The other tools take minutes (adjustText alone about ten), and their result on a problem
changes only when the problem, the tool or the way it is solved and timed changes. With
`--cache DIR`, a run keeps each tool's result and times on each problem in DIR and solves a
tool on a problem again only when the key of the pair changed ([`cache.py`](cache.py)).
Label Anything is solved in every run. The key hashes:

* the problem file the tool is handed (the build writes the same bytes for the same problem);
* the tool: what pins it (its lines of `bench/baselines/requirements.txt`, its packages in
  `bench/baselines/package-lock.json` with their dependencies, or its install script),
  `bench/requirements.txt`, its adapter with every file of `bench/` the adapter imports
  (the evaluator's scoring is not among them) and the script it runs;
* the protocol: `--runs` and the code that solves and times.

The scores are not in the key: every run scores and draws every result again, so a change of
the evaluator reaches every row without solving anything. The choice between a tool's two
obstacle trials (*The methods*, below) is made again from the stored results of both; a pair
whose choice changes is solved again. A row taken over from an earlier run carries that run
(`measured`: date, commit, machine), and the page says how many rows were taken over.
`--fresh` solves every pair again and writes its entry anew.

```sh
bench/.venv/bin/python -m bench.compare plan --cache bench/cache/compare   # the tools with something to solve
bench/.venv/bin/python -m bench.compare run --engine rust/target/release/label-anything --cache bench/cache/compare
```

`plan` takes the arguments of `run` and prints the tools that the run would solve something
for (what each reuses and solves, and why, on stderr), so that CI installs only their
toolchains. The site of main is built this way (`.github/workflows/site-run.yml`, called by the
Pages workflow), with the cache kept between workflow runs; a release solves everything again
(`--fresh`), so that its page compares results and times of one run.

## The problems

The Comparison page says what a problem is and what is left out (*One problem for every
tool*), and shows each one.
[`problems.py`](problems.py) builds them from the regression suite's data. It gives
every problem the two settings that keep the task the same for every tool:
`placement.internal: "never"` and the default degradation ladder without the steps that change
the text (`problems.ladder`). The unlabeled data points are the class `points`; the edges of
the graphs, the lines of the line chart and the path of the connected scatterplot are the
class `lines`.

| Group | Problem | Data |
|---|---|---|
| charts | `metrics-30`, `metrics-100` | React Native 0.63.5 |
| charts | `volcano-20`, `volcano-50` | test data of Galaxy's volcano plot tool |
| charts | `gapminder-2005` | vega-datasets |
| charts | `income-beeswarm` | vega-datasets |
| charts | `life-expectancy-62` | vega-datasets |
| charts | `phillips-curve` | U.S. Bureau of Labor Statistics |
| charts | `movies-umap-20`, `movies-umap-50` | vega-datasets |
| maps | `airports-world-100`, `airports-europe-100` | OpenFlights, Natural Earth |
| graphs | `lesmis`, `flare-imports` | vega-datasets |

`phillips-curve` is a connected scatterplot: the US unemployment rate against inflation
(the change of the annual mean of the consumer price index), one point per year, joined in
the order of the years, every year named. No other problem has labeled points in a
sequence: the path runs through every point and crosses itself 89 times, and the points
nearest a year are often not the years before and after it, so that a label beside the
wrong point names the wrong year. It is drawn at 680 × 500 px, as wide as an article's
column of text, where such charts appear; the priority is a year's distance from its
neighbours, as for `metrics`.

The sources and licenses are listed with those of the regression suite
([`bench/README.md`](../README.md#data-sources-and-licenses)).

## The methods

[`bench/baselines/README.md`](../baselines/README.md) describes the adapter of each tool with
its parameters. `rust-low` and `rust-high` run the CLI with `--aggressiveness LEVEL --degrade`
and that level's ladder without the steps that change the text (`problems.ladder`), since the
problems carry the default's.

A tool that avoids obstacles solves every problem twice, with the unlabeled points and edges
as obstacles (`soft`: `hard`) and without them (`ignore`). `soft_score` in [`run.py`](run.py)
picks the trial as the Comparison page says (*Settings*).

## The measures and the time

`measures()` in [`run.py`](run.py) picks the page's measures from what the suite's evaluator
(`bench/eval`) computes from the result as the method returns it. The four shares (readable,
ambiguous, in conflict, not labeled) are the evaluator's `outcome`; obstacles covered comes
from `coverage.<class>.{area,covered_area}` (`evaluate(..., obstacle_cover=True)`) of the
classes that are not hard ([`bench/README.md`](../README.md#evaluator-metrics) defines both).

`python -m bench.compare` sets `RAYON_NUM_THREADS`, `OMP_NUM_THREADS` and the like to 1
(`THREADS` in `run.py`). A method's time on a problem is the median of exactly `--runs` timed
solves, with one untimed warm-up in each process:

* Rust and TypeScript: each timed solve runs in a fresh CLI process with `--warmup 1`.
  The engine reports the time of the following solve, including text measurement.
* Python tools (adjustText, textalloc): repeated calls in the runner's process.
* Node.js, R and PyQGIS tools (vega-label, d3fc, ECharts, MapLibre GL JS, ggrepel, QGIS): the
  adapter's script repeats the solve within one process and reports every time.

What each tool's own call covers: [`bench/baselines/README.md`](../baselines/README.md#timing).

## Output

```
bench/out/compare/<group>/<problem>.json, .truth.json, .bg.svg, .bg.png, scenario.json
bench-report/compare/results.json     the run: methods, problems, measures and times per result
bench-report/compare/page.json        the Comparison page's fragments (bench/compare/page.py)
bench-report/compare/results/<method>/<group>/<problem>.json     the placements
bench-report/compare/metrics/<method>/<group>/<problem>.json     every metric of the evaluator
bench-report/compare/img/<method>/<group>__<problem>.svg         the drawing
```

The documentation site built with a run directory (`bench-report/`, or `LA_BENCH_REPORT`)
shows `compare/page.json` on its Comparison page.
