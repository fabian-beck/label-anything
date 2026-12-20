<h1>
  <a href="https://fabian-beck.github.io/label-anything/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/assets/logo-lockup-dark.svg">
      <img src="docs/assets/logo-lockup.svg" alt="Label Anything" width="360">
    </picture>
  </a>
</h1>

**Website: [fabian-beck.github.io/label-anything](https://fabian-beck.github.io/label-anything/)** ·
[Playground](https://fabian-beck.github.io/label-anything/playground/) ·
[How it works](https://fabian-beck.github.io/label-anything/playground/explain.html) ·
[Getting started](https://fabian-beck.github.io/label-anything/getting-started/) ·
[Tutorials](https://fabian-beck.github.io/label-anything/tutorials/)

> [!WARNING]
> **Experimental, developed by AI.** Label Anything is still experimental and under active
> development, not production-ready software. It is written mostly by an AI coding assistant
> (Claude Code) with limited human oversight, code and documentation alike: expect mistakes,
> and check the results that matter to you. The problem format, the APIs of the language
> bindings and the placements themselves can change without deprecation. Try it and report
> what you find.

**Label placement for charts, maps and diagrams, from any language.** Label Anything
decides where labels go: it places text, icons, or anything with a size next to selected
points, lines and areas of scatterplots, maps, node-link diagrams and illustrations. It avoids
whatever you say should not be covered, draws leader lines when labels must sit at a
distance, and never lets leaders cross.

The *anything* is the host and the label: one engine and one problem format for any
chart, map or diagram, any label with a size and every language, where adjustText
(matplotlib), ggrepel (ggplot2) or vega-label (Vega) each serve one plotting library.
Labels go to points and areas of any shape and along lines such as the edges of a graph,
roads or rivers. Label Anything places labels in graphics: it is not a tool for
labeling data, and it is unrelated to the few-shot segmentation model of the same name
(De Marinis et al., ECAI 2025).

**Try it in your browser:** the [playground](https://fabian-beck.github.io/label-anything/playground/)
runs the engine live — a world map, a network, charts, moving objects and photographs, with
every option in reach — and [How it works](https://fabian-beck.github.io/label-anything/playground/explain.html)
steps through a real solve: candidates and their costs, the greedy pass, local search.

* **One problem in, one result out.** Anchors, labels, fonts, an optional background
  (nothing, vector shapes, SVG, or a raster image) and an avoidance policy go in; a list
  of placed labels and leaders comes out. The format is a versioned JSON schema
  (`spec/schema/`), so it works from any language.
* **Graded collision policy.** "Never cover outliers; covering other points costs a
  little; never cross a leader" is one line of configuration.
* **Labels stay where they belong.** Say which parts of the picture are regions (the
  countries of a map, the bars of a chart) and each label stays inside its own or in open
  space: a country's name in that country or out on a leader into the sea, never in a
  neighbouring country.
* **You decide how hard it tries.** One option, `placement.aggressiveness`, trades labels
  for calm: `high` packs labels closer and searches leaders more finely, `medium` (the
  default) uses leaders and fan columns, `low` keeps labels next to their marks, with room
  around them. No level changes the type size.
* **You decide what is omitted.** When not everything fits, a priority function (data
  attributes, outlierness, tiers, per-category coverage, or a callback) decides which
  labels are dropped and in which order — and the result explains every omission. Font
  classes set the most important labels larger or bold.
* **Shape-aware.** Labeled items can be circles, ellipses, (rounded, rotated)
  rectangles, polygons, paths or pins; labels touch the true shape, large shapes get
  internal labels, small ones external labels or leaders.
* **Lines too.** The label of an edge or a street goes along its line, turned to its
  direction, above or below it or on a line as wide as its type, clear of the line's corners.
* **Deterministic, everywhere.** A Rust core (native, WASM, Python, C ABI, Java) and a
  pure TypeScript implementation pass the same conformance suite and give the same
  placements. Hundreds of labels take milliseconds, thousands a few hundred milliseconds.

Design decisions are recorded in `docs/adr/`, the real-world benchmark is in `bench/`.

## Five lines

```python
import label_anything as la
res = la.place(anchors=[(120, 80), (130, 85), (400, 300)], labels=["Alpha", "Beta", "Gamma"],
               canvas=(800, 600))
for p in res.placements:
    print(p.id, p.box, p.leader)
```

```ts
import { place } from "@label-anything/core";
const res = place({
  canvas: { width: 800, height: 600 },
  items: points.map((p) => ({ id: p.id, anchor: { type: "point", x: p.x, y: p.y },
                              label: { type: "text", text: p.name } })),
});
```

```sh
label-anything place problem.json -o result.json --debug-svg overlay.svg
```

## Packages

| Language | Package | What it is |
|---|---|---|
| Rust | `label-anything` (crate) | the engine; data-parallel phases on all cores |
| CLI | `label-anything` (`rust/crates/la-cli`) | `place`, `validate`, `render`, `bench`, `serve` (HTTP) |
| Python ≥ 3.9 | `label-anything` (PyPI; `rust/crates/la-py`) | the Rust engine; extras for matplotlib, Plotly, seaborn (`bindings/python-extras`) |
| JavaScript / TypeScript | `@label-anything/core` | the engine in pure TypeScript, bit-identical to Rust |
| JavaScript (WebAssembly) | `@label-anything/wasm` | the Rust engine compiled to WebAssembly, same API as `core` |
| JavaScript helpers | `@label-anything/extras` | d3, Observable Plot, Vega, Leaflet, MapLibre, Cytoscape, sigma, Web Workers |
| Java ≥ 17 | `io.github.fabian-beck:label-anything` | the Rust engine through FFM (JDK 22+) or JNI |
| C, Go, … | `label_anything.h` (`rust/crates/la-capi`) | C ABI; `examples/c`, `examples/go` |

The packages are not published to the registries yet; build them from this repository
(see the getting-started pages).

## Documentation

The documentation site is **<https://fabian-beck.github.io/label-anything/>** (built from
`docs/` with MkDocs; every code example on it is a program in `examples/tutorials/` that
CI runs):

* [Getting started](https://fabian-beck.github.io/label-anything/getting-started/) —
  Python (incl. matplotlib, Plotly, seaborn), JavaScript/TypeScript and WebAssembly,
  Java, Rust, C and Go, the CLI and the HTTP server;
* [Tutorials](https://fabian-beck.github.io/label-anything/tutorials/) — outliers in five
  lines, SVG and raster backgrounds, leaders, priority and omission, shapes, interactive
  maps, node-link diagrams;
* [Concepts](https://fabian-beck.github.io/label-anything/concepts/) — the problem and
  result formats, avoidance, candidates and the degradation ladder, presets, the solver;
* [Reference](https://fabian-beck.github.io/label-anything/reference/) — specification,
  defaults, presets, expressions, JSON Schemas, the API of each language;
* [Comparison with other tools](https://fabian-beck.github.io/label-anything/project/comparison/),
  [test suite](https://fabian-beck.github.io/label-anything/project/test-suite/) and
  [architecture decisions](https://fabian-beck.github.io/label-anything/project/decisions/).

## Defaults

Every option has a default: the table is [`spec/defaults.md`](spec/defaults.md), and the
presets (`auto`, `scatter`, `map`, `graph`, `illustration`, `none`) are in `spec/presets/`.

## Comparison with other tools

`bench/compare` compares Label Anything with eight widely used labeling tools — ggrepel,
adjustText, textalloc, vega-label, the label layouts of ECharts and d3fc, and the labeling
engines of QGIS and MapLibre GL JS — on thirteen
problems from open data (scatterplots, a bubble chart, a beeswarm, a line chart, a map of
films, airport maps, two networks): the problem all of them solve, every tool at its defaults and Label
Anything at `placement.aggressiveness: high`, scored by one evaluator and drawn by one
renderer. The documentation's
[Comparison page](https://fabian-beck.github.io/label-anything/project/comparison/) shows the
run of each release: every problem as every tool labels it, with its numbers, and where
another tool does better. `python -m bench.compare run --engine PATH` runs it
(`bench/compare/README.md`).

The rest of `bench/` is the regression suite that checks Label Anything itself before a
release: eleven scenarios with labels for points, lines and areas, an
implementation-independent evaluator, release gates, the parity of the implementations
and performance targets (`label-anything bench --references --gallery --perf`,
`bench/README.md`; the documentation's
[Test suite page](https://fabian-beck.github.io/label-anything/project/test-suite/)).

## License

MIT (see `LICENSE`). The bundled font is under the SIL Open Font License 1.1 (see
`NOTICE` and `fonts/OFL.txt`). Please cite the methods Label Anything builds on
(`CITATION.cff`).
