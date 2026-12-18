---
description: The regression suite of Label Anything — every feature on problems from open data, checked before each release, with a gallery of the results, the release gates, the parity of the implementations and the performance targets.
hide:
  - navigation
---

# Test suite

The regression suite ([`bench/`](gh:bench/README.md)) checks Label Anything itself before
every release, on problems built from open data: maps, charts, photographs and networks,
with labels for points, lines and areas. It is not a comparison with other tools; that is
the [comparison](comparison.md), on the smaller problem every tool solves.

<!-- la:suite run -->

## Gallery

<!-- la:suite gallery -->

## What is checked

The problems come from eleven scenarios:

| # | Scenario | Data |
|---|---|---|
| 01 | software metrics outliers | React Native's Java classes, CK-style metrics |
| 02 | volcano plot | differential expression tables (Galaxy, nf-core) |
| 03 | Gapminder bubbles | vega-datasets gapminder |
| 05 | airports on an SVG world map | OpenFlights, Natural Earth |
| 06 | city POIs on raster tiles | OpenStreetMap (Monaco) |
| 07 | node-link | Les Misérables, Cora, Flare |
| 08 | technical / anatomical illustration | scikit-image sample photos |
| 09 | line chart end labels | vega-datasets |
| 10 | stress | airports at 10× density, up to 20,000 anchors |
| 11 | stability | a zoom-and-pan camera path over the airports, moving nodes |
| 12 | priority | metrics and airports with attribute, outlier and coverage priorities |

The evaluator re-checks every result with exact geometry
([`bench/README.md`](gh:bench/README.md#evaluator-metrics) defines every metric). A
release needs:

* **0 hard violations** in every result: no overlapping labels, covered marks, crossing
  leaders, labels outside the canvas or over obstacles that must stay visible.
* **No regression** of a metric above 2 % against the previous release, unless an
  architecture decision accepts it.
* **The same placements** from the Rust, WebAssembly and TypeScript implementations.
* **The performance targets** met ([release gates](gh:bench/README.md#release-gates)).

`naive` (every label at the top right) and `greedy` (the first free of eight positions)
run as reference rows: they show that the evaluator tells a bad result from a good one.

<!-- la:suite details -->

## Running it

```sh
python3 -m venv bench/.venv && bench/.venv/bin/pip install -r bench/requirements.txt
bench/.venv/bin/python -m bench.scenarios fetch        # download and verify the data
bench/.venv/bin/python -m bench.scenarios build        # build the problems
rust/target/release/label-anything bench --suite quick --references --gallery --perf
mkdocs serve                                           # this page, with your run
```

A run writes `bench-report/`: every result and metric (`results.json`) and what this page
shows of it (`page.json`, with the drawings of `--gallery`). CI runs the quick suite on
every pull request and the full suite on release tags.
