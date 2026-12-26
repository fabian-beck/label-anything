# Changelog

What changed for people who use Label Anything: the formats, the options, the placements
and the APIs. One version covers every package. The reasons behind a change are in the
[decision records](docs/adr/README.md).

Label Anything is experimental: any release can change the formats, the APIs and the
placements without deprecation.

## Unreleased

The first release, 0.1.0. Nothing is published to a package registry yet.

### The engine

- One problem format and one result format in JSON, with versioned schemas (`problem.v1`,
  `result.v1`). The validator reports every error with its place in the problem and a code,
  and the result warns of what is probably a mistake.
- Labels for points, for areas of any shape, and for lines such as streets, rivers and the
  edges of a network. A label stands beside its mark, inside its area or along its line. The
  name of an area it does not fit into goes over the edge or beside the outline, where it does
  not seem to name another area, and the result says where a dot is needed (`dot`). A region
  around smaller ones, as a country around its provinces, is pointed at in the part they
  leave of it.
- Leaders for labels that find no room there: straight, angled, orthogonal, elbowed or
  curved. They do not cross. The labels of a crowd can fan out in a column, and labels can
  stand in columns in the margins.
- Avoidance by class: marks, other labels, text, the edge of the canvas, and a background
  of shapes, an SVG or an image. Each class is forbidden or has a cost.
- Regions, such as the countries of a map or the bars of a chart: a label stays in its own
  region or in open space.
- Priorities from numbers, expressions, outlierness, tiers or coverage per category. They
  decide which labels are omitted when space runs out, and which are larger or bold. The
  result gives the reason for every omitted label.
- A degradation ladder for labels that do not fit: shorter texts, more lines, leaders, a
  smaller font, omission.
- The presets `auto`, `scatter`, `map`, `graph`, `illustration` and `none`, and one option
  for how hard the engine tries to place every label (`placement.aggressiveness`).
- Warm starts for views that move, so that labels stay in place from solve to solve. On a
  map that is panned and zoomed, they can be pinned (`warm_start.pin`) and cut at the
  border of the view (`canvas.overscan`).
- A deterministic solver. Its time budget counts steps, not seconds, so the result does not
  depend on the speed of the machine.
- Text measurement with a bundled Noto Sans, with your own fonts, or through a callback.
- A debug overlay as SVG or PNG.

### Packages

- Python ≥ 3.9: `label-anything`, and `label-anything-extras` with helpers for matplotlib,
  Plotly and seaborn.
- JavaScript and TypeScript: `@label-anything/core` (the engine in TypeScript),
  `@label-anything/wasm` (the Rust engine as WebAssembly, with the same placements),
  `@label-anything/cli`, and `@label-anything/extras` with helpers for D3, Observable Plot,
  Vega, Leaflet, MapLibre, Cytoscape, sigma and Web Workers.
- Java ≥ 17: `io.github.fabian-beck:label-anything`.
- Rust: `label-anything`, and its parts as crates of their own.
- C: `liblabelanything` with `label_anything.h`, and examples in C and Go.
- Command line: `label-anything` with `place`, `render`, `validate` and `serve` (HTTP).

### Options that are gone

Problems written for an earlier state of the repository may set options that no longer
exist. Such a problem is rejected. In the JavaScript helpers, `canvasPadding` replaces
`padding`; in C, `la_place_json` takes the pixels in a `la_options`.

<details>
<summary>What to write instead</summary>

| Before | Now |
|---|---|
| `defaults.side_margin` | `defaults.margin`; the margin at the side of a mark is 2.5 times as large |
| `defaults.spacing`, `placement.boundary.gap` | `defaults.margin`; labels keep twice the margin from each other |
| `defaults.truncate`, `truncate` of a label | `truncate` in `defaults.wrap` or in the label's `wrap` |
| `degrade_options.min_scale` | `degrade_options.min_font_size`, such as `"0.7em"` for 0.7 |
| `degrade_options.wrap_max_lines` | `"wrap": {"max_lines": 2, "balance": false}` on labels without a `wrap` of their own |
| `leaders.attach: "tip"` | `"center"`; `"auto"` attaches to the tip of icons |
| `leaders.clearance`, `leaders.min_angle_between`, `leaders.width` | nothing; they are always 0.4 em, 10° and 1 px, the former defaults |
| `obstacles.svg.default_class` | a last rule with the selector `*` in `obstacles.svg.classes` |
| `output.candidates`, `output.cost_breakdown`, `output.item_shape` | `output.include`, such as `["cost_breakdown", "item_shape"]` |
| `placement.area_fallback`, `placement.line_fallback` | `placement.fallback`, for all items or per item |
| `placement.area_rotation`, `placement.line_rotation` | `placement.rotation`, for all items or per item |
| `placement.distant_directions`, `placement.distant_refine`, `placement.distant_rings`, `placement.slider_per_quadrant` | `solver.effort`; `placement.aggressiveness: "high"` for a finer search |
| `placement.internal_circle_ratio` | `"placement": {"internal": "allow"}` or `"never"` on the item |
| `placement.max_foreign`, `weights.foreign`, `weights.leader_borders`, `weights.straddle` | `placement.regions`: `"soft"` for `max_foreign: 1`, `"off"` for the three weights at 0 |
| `priority.band` | a rounded priority, or `priority.tiers` |
| `priority.budget.max_ink_fraction` | `priority.budget.max_labels` |
| `priority.focus` | `focus` of the term, as in `{"builtin": "centrality", "focus": [x, y]}` |
| `priority.omission: "weighted"` | `"strict"`, with the same results |
| `priority.terms[].transform` | an expression, such as `{"expr": "log1p(attrs.pop)"}` |
| the terms `crowding` and `isolation` | `outlierness` with `"k": 1`; for `crowding`, with a negative weight |
| `priority.ties: "random"`, `solver.seed` | shuffled items, or a random number as their priority |
| `solver.max_iterations` | `solver.time_budget_ms`; 1 ms is 10,000 steps, 4,000 in the TypeScript engine |
| `solver.strategy` | `solver.effort`: `"low"` for `"greedy"`, `"medium"` (the default) for `"auto"` and `"local"` |
| `weights.leader_length` | `weights.leader`, a quarter of which is the cost per em of length |

</details>
