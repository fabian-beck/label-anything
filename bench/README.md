# Label Anything — comparison and regression suite

`bench/` holds two things that share an evaluator, a renderer and the tool adapters:

* **The comparison** ([`compare/`](compare/README.md)): Label Anything next to eight widely
  used labeling tools, on problems that all of them can solve. The documentation's
  Comparison page shows it and explains its method.
* **The regression suite** (everything else, this README): twelve scenarios built from
  openly licensed data, an implementation-independent evaluator, one renderer for every
  implementation, and a runner that checks the release gates, the parity of the
  implementations and the performance targets. It tests Label Anything against its own
  previous releases. The documentation's Gallery page shows a run.

Everything here depends only on `spec/` and its JSON formats, never on an engine
implementation. Each module's docstring documents it; this README says how to run things
and where to look.

```
bench/
  common/          shared library: data sources, text measurement, geometry, scenes, truth
  scenarios/NN-*/  fetch.py, build.py, README.md, LICENSE.md
  eval/            the evaluator (python -m bench.eval)
  solvers/         the reference solvers naive and greedy
  baselines/       adapters of other labeling tools (README.md)
  compare/         the comparison (README.md)
  perf/            the performance targets (python -m bench.perf)
  run.py           the runner -> bench-report/
  render.py        problem + result -> SVG / PNG
  picture.py       problem + result -> the Gallery's pictures
  report.py, page.py, gallery.py   the run on the documentation's Gallery page
  gates.py         the release gates; gates-allow.json = accepted regressions
  Dockerfile       one image with every toolchain
```

## Quick start

```sh
python3 -m venv bench/.venv && bench/.venv/bin/pip install -r bench/requirements.txt
bench/.venv/bin/python -m bench.scenarios fetch          # download + verify SHA-256 (≈ 85 MB)
bench/.venv/bin/python -m bench.scenarios build          # write bench/out/problems/ (a few minutes)
bench/.venv/bin/python bench/validate_problems.py       # JSON Schema 2020-12 + size budgets
bench/.venv/bin/python bench/run.py --suite quick       # naive + greedy -> bench-report/
mkdocs serve                                             # the run on the documentation's Gallery page
bench/.venv/bin/python -m pytest bench/eval/tests bench/tests   # tests
# the comparison with other labeling tools: bench/compare/README.md
```

Run from the repository root with Python 3.13; scenario 01 also needs a JDK ≥ 11 (`java` on
PATH). One scenario: `python -m bench.scenarios build 05`. The first build takes a few
minutes; its slowest step, the Cora layout of scenario 07, is cached in `bench/data/`.

**Engine runs.** Build the Rust CLI, and the TypeScript CLI with the WebAssembly build:

```sh
cargo build --release --manifest-path rust/Cargo.toml -p label-anything-cli
npm ci && npm run build && npm run build:wasm -w @label-anything/wasm
bench/.venv/bin/python bench/run.py --suite quick --engine rust/target/release/label-anything \
    --ts --wasm --references --gallery --perf
```

`--engine PATH` adds the Rust CLI as the solver `rust`, `--ts` and `--wasm` add the TypeScript
engine and the WebAssembly build, and `--references` adds the reference solvers.
`label-anything bench [--suite quick|full] [--references] [--gallery] [--perf] [--gate]
[--previous P] [-- ARGS]` runs `bench/run.py` with the binary itself as `rust`, using
`bench/.venv`'s interpreter when present (or `$LA_BENCH_PYTHON`).

**One result.** `python -m bench.eval problem.json result.json` prints its metrics, and
`python bench/render.py problem.json result.json -o out.svg --png out.png --violations` draws
it. Their docstrings list the other options.

## Output layout

```
bench/out/problems/<scenario>/<config>.json          problem
bench/out/problems/<scenario>/<config>.truth.json    exact geometry of every obstacle class (bench/common/truth.py)
bench/out/problems/<scenario>/<config>.bg.svg|.png   background for rendering
bench/out/problems/<scenario>/scenario.json          manifest: configs, quick flag, sources
bench/out/problems/11-stability/<seq>/f000….json + sequence.json
bench/out/perf/                                      the performance-target problems
bench-report/results.json, page.json                 the run, and its fragments of the Gallery page
bench-report/results/, metrics/, img/, overlay/      per solver
bench-report/gallery/                                vector drawings and captions (--gallery)
```

`bench/data/` (the fetched data) and `bench/out/` are gitignored; both are reproducible.

## Scenarios

| # | scenario | data | configs (quick) |
|---|---|---|---|
| [01](scenarios/01-software-metrics/README.md) | software metrics outliers | React Native 0.63.5 Java sources | 4 (`cbo-rfc-10-none`) |
| [02](scenarios/02-volcano/README.md) | volcano plot | Galaxy and nf-core differential-expression tables | 4 (`top20-vector`) |
| [03](scenarios/03-gapminder/README.md) | Gapminder bubbles | vega-datasets | 3 (`y2005-vector`) |
| [05](scenarios/05-airports/README.md) | airports on an SVG world map | OpenFlights, Natural Earth | 4 (`world-iata-300-none`) |
| [06](scenarios/06-city-pois/README.md) | city POIs and street names on a raster map | OpenStreetMap (Monaco) | 4 (`monaco-ink`) |
| [07](scenarios/07-node-link/README.md) | node-link diagrams | vega-datasets, Cora | 6 (`lesmis-circles`, `lesmis-edges`) |
| [08](scenarios/08-illustration/README.md) | technical / anatomical illustration | scikit-image sample photos | 3 (`astronaut-boundary`) |
| [09](scenarios/09-line-end-labels/README.md) | line chart end labels | vega-datasets | 3 (`unemployment-14-vector`) |
| [10](scenarios/10-stress/README.md) | stress / scale (**synthetic**) | scenario 05, jittered copies | 7 sizes (`n00200`) |
| [11](scenarios/11-stability/README.md) | interactive stability (sequences) | scenarios 05 and 07 | 4 sequences (3 quick) |
| [12](scenarios/12-priority/README.md) | priority and omission | scenarios 01 and 05 | 20 (`metrics-attr-strict`) |
| [13](scenarios/13-gallery/README.md) | pictures of the documentation's Gallery | scenarios 01 to 09 | 15 and 3 sequences (none quick; `--gallery`) |

Every problem stays under 5 MB, the quick suite under 20 MB (`validate_problems.py`).

**Adding a scenario.** A scenario is a directory `scenarios/NN-name/`: `fetch.py` downloads its
sources, which `bench/common/sources.py` pins with their SHA-256; `build.py` writes the
problems, truths, backgrounds and `scenario.json`; `README.md` says what it tests, why, where
the data comes from and what was substituted; `LICENSE.md` gives the data's licenses. A new
source also needs a row in the table below. SVG elements that must not interact with labels
go to the class `background` with `avoid.label/leader.background = "ignore"`.

## Data sources and licenses

All downloads are pinned (commit-hash raw GitHub URLs, exact package versions) and
verified by SHA-256; `bench/common/sources.py` holds the URLs and checksums (the scikit-image
sdist's also matches PyPI's published digest). Nothing is committed.

| source id | pinned location | license | attribution |
|---|---|---|---|
| `react-native-0.63.5` | npm `react-native-0.63.5.tgz` | MIT | React Native, © Facebook, Inc. and its affiliates |
| `galaxy-volcano-input` | `galaxyproject/tools-iuc@3b052d86` `tools/volcanoplot/test-data/input.tab` | MIT | Galaxy IUC; "Getting Genetics Done" (S. Turner) |
| `nfcore-srp254919-deseq2`, `-genemeta` | `nf-core/test-datasets@618f1541` `data/genomics/mus_musculus/rnaseq_expression/` | MIT (SRA data unrestricted) | nf-core; SRA study SRP254919 |
| `vega-datasets-3.2.1` | npm `vega-datasets-3.2.1.tgz` | BSD-3-Clause package; gapminder CC BY 4.0, BLS data public domain | vega-datasets; Gapminder Foundation; U.S. BLS; D. E. Knuth (SGB) |
| `openflights-airports`, `-routes` | `jpatokal/openflights@56a3cce4` `data/` | ODbL 1.0 / DbCL 1.0 | "Contains information from OpenFlights.org (ODbL)" |
| `ne-50m-countries`, `-disputed`, `-rivers` | `nvkelso/natural-earth-vector@ca96624a` `geojson/`: `ne_50m_admin_0_countries`, `ne_50m_admin_0_breakaway_disputed_areas`, `ne_50m_rivers_lake_centerlines` (`.geojson`) | public domain | "Made with Natural Earth" |
| `osm-monaco` | `onthegomap/planetiler@7a5e0c59` `planetiler-core/src/test/resources/monaco-latest.osm.pbf` | ODbL 1.0 | "© OpenStreetMap contributors" |
| `cora-cites`, `cora-content` | `tkipf/pygcn@1600b5b7` `data/cora/` | repository MIT; data: research use, no explicit license (not redistributed) | McCallum et al. 2000; Sen et al. 2008 |
| `bls-employment-us`, `bls-cpi-us` (comparison only) | `datasets/employment-us@7fe6d364` `data/aat1.csv`, `datasets/cpi-us@a3be3924` `data/cpiai.csv` | US public domain; ODC PDDL 1.0 | U.S. Bureau of Labor Statistics (CPS table A-1, CPI-U) |
| `scikit-image-0.26.0-sdist` | PyPI `scikit_image-0.26.0.tar.gz` | BSD-3-Clause; images: NASA/SpaceX public domain, retina CC0 | NASA; SpaceX; M. Häggström |

Benchmark tooling dependencies (`requirements.txt`, transitive ones included) are BSD-3-Clause,
BSD-2-Clause, MIT, MIT-CMU or Apache-2.0 OR BSD-2-Clause.

## Evaluator metrics

`bench/eval/` (`evaluate(problem, result, truth)`, CLI `python -m bench.eval`) derives every
metric again from the problem, the result and the truth, in canvas px; it never trusts the
result's own `stats`. Tolerance **t = 0.5 px**: a box violates something only if the box shrunk
by t on every side still intersects it (label–label: overlap > t in both axes). A turned label
is tested as the box it is drawn as (`metrics.Placed`). Hard, soft and ignore come from the
effective options (defaults.md ← preset ← problem). The table names every metric; the module
or function named defines it exactly.

| group | metrics | what they count |
|---|---|---|
| placement | `placed_rate`, `placed_weighted`, `required_placed` | placed / items; Σ_placed g(rank) / Σ_all g(rank), g(r) = 1/log2(r + 2); every `required` item placed |
| hard | `hard.total`, `hard.<kind>`, `hard.conflicts`, `hard.spacing` | violations of hard constraints, by kind and split into conflicts and spacing rules (below) |
| usable labels | `usable.{count,rate,weighted,prefix,in_conflict}` | the labels a host keeps by dropping conflicts in priority order (`metrics._usable`); compares tools that never omit a label with tools that do |
| | `outcome.{readable,ambiguous,conflict,omitted}` | every item's label in exactly one class: readable, ambiguous (nearer to another labeled point than to its own; an unlabeled point makes no label ambiguous), lost to a conflict, or omitted (`metrics.evaluate`); the comparison's measures |
| spread | `spread.{regions,labeled,region_coverage}` | the share of populated cells of 8 em that hold a label (`metrics._region_coverage`) |
| soft coverage | `coverage.<class>.{mean,max,touching}`, `.{area,covered_area}` | covered px² / label px² per placed label (`classes.py`); with `obstacle_cover=True`, how much of a class lies under the labels (`metrics._obstacle_cover`) |
| leaders | `crossings`, `label_intersections`, `length_mean_em`, `length_max_em`, `bends_mean`, `rate`, `stubs`, `stub_rate` | crossing pairs, leaders through another label's text, length / font size, bends, stubs |
| visual | `leader_length.*`, `near_crossings.*`, `leader_marks.*`, `labels_over.*`, `contrast.*` | clutter a reader sees although no hard constraint is violated (`visual.py`) |
| ambiguity | `ambiguity.rate` | labels whose nearest item shape is not their own |
| association | `clarity.*`, `points.*`, `spacing.*` | how clearly a label says whose it is, the data points labels cover, labels too close to each other (`association.py`) |
| clutter | `clutter.*` | the edge density the labels add (`clutter.py`); informational, not gated |
| shape fidelity | `adjacent_gap_*`, `adjacent_touch_rate`, `internal_eligible`, `internal_rate` | gap between an adjacent label and its own shape minus `placement.offset`; share of the items whose shape can hold their label that get an internal one |
| lines | `lines.*` (null without line anchors) | labels of line anchors along their line, their distance from its middle and angle error (`metrics._line_labels`) |
| position | `position.rank_mean`, `hist` | the side of adjacent labels as a rank in the `perceptual` order |
| priority | `inversions`, `removal_untestable` | omitted items with a free fixed position given only the more important labels: the removal test (`metrics._removal_test`) |
| | `prefix_length`, `prefix_rate`, `ndcg_at_k`, `coverage.satisfaction`, `rank_source`, `reported_inversions` | the placed prefix of the priority order, NDCG with k = placed, satisfied groups of `priority.coverage.by`, where the ranks came from |
| text | `wrapped`, `alternative`, `truncated`, `shrunk` | shares of placed text labels degraded each way |
| runtime, memory | `runtime_ms`, `wall_ms`, `iterations`, `time_guard_hit`, `peak_rss_mb` | from `stats` and the runner |
| checks | `result_check` | schema errors, unknown/missing/duplicate ids, placed without box |
| stability | `displacement_*`, `flip_rate`, `added_total`, `removed_total`, `nesting_*` | between consecutive frames of a sequence (`stability.py`) |

**Hard violations.** *Conflicts* are the geometric overlaps every labeler must avoid:
`label_label`, `label_item` (another item's mark), `label_lower` (the mark of a less important
item under `avoid.label.lower_items`), `own_mark`, `internal_outside`, `class:<k>` (a hard class;
raster classes by the spec §4.6 mask), `canvas_edge`, `leader_leader` (crossing),
`leader_label` (a leader through another label's text), `leader_class:<k>`, `leader_canvas`, and
`leader_own_label` where the leader runs through its own label's text. *Spacing* violations
break the engine's spacing rules: `leader_near` (closer than `leaders.clearance`),
`leader_angle` (`leaders.min_angle_between`), `leader_item` (a leader near another item's
mark) and `leader_own_label` where the leader enters its own label's box but not its text.
`metrics.evaluate` has the exemptions.

**Reference priority.** When a result does not report `priority` for every placement, the
evaluator computes the priority order from the problem (`bench/eval/priority.py`); built-in
terms such as outlierness are approximated (`BUILTIN_APPROX`).

**Re-implementations.** Text measurement (spec §5.2–5.3, `bench/common/text.py`) and the
expression language (`spec/expr.peg`, `bench/eval/expr.py`) are re-implemented here and held to
the repository's conformance cases (`bench/tests/test_conformance.py`).

## Renderer

`bench/render.py` draws every solver's result the same way, with Noto Sans from `fonts/`
(PNG through Pillow; no LGPL rasterizer). With `--violations` it marks what the evaluator
counts (`evaluate(..., marks=True)`): conflicts in red, ambiguous labels in orange, covered
points as a teal ring, labels too close in violet (legend: `render.VIOLATIONS`). An item whose
`attrs.color` is a `#rrggbb` string is drawn in that colour; the engine ignores the attribute.

## Runner

`bench/run.py` (its docstring and `--help` list every option) solves every problem of the
scenario manifests with every solver, checks that repeated runs give identical placements,
evaluates and renders the last result, and writes `bench-report/`. Without `--gate` the exit
code is 1 when any solver failed on any problem ("n/a" is not a failure).

* Solvers named `rust`, `wasm` or `ts` (optionally `-suffix`) are the Label Anything
  implementations: they get the performance targets, the parity table and the release gates.
  `--levels` adds `rust-low` and `rust-high`, the engine at the other
  `placement.aggressiveness` levels.
* An adapter of `bench/baselines` can be named as a solver (`--solver ggrepel`) to look at one
  tool on the suite's problems; [`baselines/README.md`](baselines/README.md) says how it handles
  soft classes (`--baseline-soft`).
* Timing: the engines run `--runs` times (default 7), the others `--baseline-runs` times
  (default 1); the runtime is the median and p95 of the wall time and of `stats.runtime_ms`.
  The engines are timed in steady state, after `--warmup` solves (default 3) in the same
  process; their wall time is that of a fresh process solving once.
* Sequences (scenario 11) are solved frame by frame, each frame warm-started from the
  previous result with every box shifted by its anchor's movement.

## Reference solvers

`naive` (every label top-right of its shape, no collision handling) and `greedy` (the first
free fixed position, in priority order; no leaders, no degradation) make the pipeline
testable without the engine and serve as reference rows. Their docstrings in
`bench/solvers/` define them.

## Performance targets

`bench/perf/` turns Label Anything's performance targets into deterministic problems
(`bench/perf/generate.py`) and measures the engine's own time (median of the runs, one
thread):

| problem | what | Rust | WASM | TS |
|---|---|---|---|---|
| `scatter-200` | 200 labels + 10k obstacle points, 800×600, preset scatter, greedy | ≤ 15 ms | ≤ 30 ms | ≤ 60 ms |
| `scatter-2000` | 2,000 labels + 100k obstacle points, 1920×1080, greedy | ≤ 120 ms | ≤ 250 ms | ≤ 600 ms |
| `raster-2048` | 2048² synthetic raster background, ink mode: `stats.phases_ms.prepare` | ≤ 25 ms | ≤ 60 ms | ≤ 150 ms |

```sh
bench/.venv/bin/python -m bench.perf --engine rust/target/release/label-anything --ts --wasm --runs 7
bench/.venv/bin/python -m bench.perf generate bench/out/perf      # the problems only
```

The targets are set for a 2023 laptop; the gate checks them as measured, on whatever machine
runs the benchmark. A run with `--perf` shows its times on its Gallery page (*Performance
targets*) and keeps them in `results.json` (`perf`). Compare times from the same machine only.

## The Gallery page

The documentation's Gallery page ([`docs/gallery.md`](../docs/gallery.md)) shows the
pictures of a run, each with its title (the slot `showcase`). `bench/page.py` turns the run into
`bench-report/page.json`, and the site's hook fills the page with it when the site is built
with a run directory (`bench-report/`, or the one `LA_BENCH_REPORT` names): `mkdocs serve`
shows your run. `python -m bench.report bench-report/results.json [--previous
OLD/results.json] [--gate]` rebuilds the analyses and `page.json` without solving again;
`python -m bench.gallery --run bench-report` rebuilds the gallery, whose figures and captions
`bench/gallery.py` lists.

Reading a run: Label Anything rows must show 0 hard violations (`naive` ignores collisions).
A non-zero parity delta between `rust`, `wasm` and `ts` is a bug or an ADR-documented
difference.

## Release gates

`--gate` (or `python -m bench.gates results.json [--previous OLD/results.json]` on an existing
run) fails unless, for the Label Anything solvers,

1. every problem was solved with **0 hard violations**,
2. **no metric regressed by more than 2 %** against `--previous` (skipped, not failed, without
   it; runtimes excluded), and
3. the **performance targets** were measured and met.

An accepted regression is a trade-off for a better result elsewhere. It is an entry of
`bench/gates-allow.json` that names the decision record `docs/adr/<adr>.md` explaining it; an
entry whose record does not exist is ignored. `bench/gates.py` documents the format.

**Before tagging a release**, build the engines (*Engine runs* above), run the full suite with
every implementation and the reference solvers against the results of the previous release,
and keep this run's `bench-report/results.json` with the release: it is the `--previous` of
the next one.

```sh
bench/.venv/bin/python bench/run.py --suite full --runs 7 \
    --engine rust/target/release/label-anything --ts --wasm \
    --references --gate --previous path/to/previous-release/results.json
```

The site run of each tag (CI job `benchmark`) checks the gates on the quick suite; this full
run is the release run.

## Docker and CI

`bench/Dockerfile` builds one image with every toolchain at its pinned version (the file's
header lists them):

```sh
docker build -f bench/Dockerfile -t label-anything-bench .
docker run --rm -v la-bench-data:/la/bench/data -v la-bench-out:/la/bench/out \
    -v "$PWD/bench-report:/la/bench-report" label-anything-bench                    # comparison + quick suite
docker run --rm -v la-bench-data:/la/bench/data -v la-bench-out:/la/bench/out \
    -v "$PWD/bench-report:/la/bench-report" label-anything-bench --suite full --runs 7 --gate
```

The entrypoint (`bench/docker-run.sh`) fetches the data, builds the problems, runs the
comparison and then the quick suite, with the given arguments added.

In CI, the `bench` job runs the quick suite on pull requests and pushes to main, and the full
suite on tags. The site run (`.github/workflows/site-run.yml`) makes what the documentation
site shows: the comparison, then the quick suite and the gallery's problems with the
performance targets. On a release tag, CI's `benchmark` job runs everything again and checks
the release gates. For the site of main, the Pages workflow runs again only what changed:
another tool only on a problem whose key changed
([`compare/README.md`](compare/README.md#only-what-changed-is-solved-again)), the suite only
when `rust/`, `spec/`, `fonts/` or `bench/` outside the comparison and the adapters changed.

## Determinism and reproducibility

Fixed seeds everywhere (jitter, permutations, layouts); JSON is written with sorted keys and
floats rounded to 3 decimals; PNGs are encoded without metadata. Rebuilding a scenario from
the same inputs gives byte-identical problem, truth and background files.
