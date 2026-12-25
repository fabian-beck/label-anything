# Debugging

Three things show what went wrong:

* **validation** reports the errors in a problem before the solve, all at once;
* the **result** explains every omitted label;
* the **debug overlay** draws what the engine saw and did.

## Validation

Every implementation validates a problem completely before solving it, and reports all
errors at once:

```json
{
  "valid": false,
  "errors": [
    { "pointer": "/defaults/padding", "code": "unit", "message": "invalid length \"3qq\": use a number (px) or <number>px|pt|em" },
    { "pointer": "/items/0/anchor/y", "code": "required", "message": "missing required property 'y'" }
  ],
  "warnings": [
    { "pointer": "/avoid/label/lnies", "code": "unknown_class", "message": "class 'lnies' is not produced by any obstacle source (did you mean 'lines'?)" }
  ]
}
```

`pointer` is a JSON Pointer (RFC 6901) into the problem. `code` is stable and the same in
every implementation ([all codes](../reference/errors.md)); `message` is for humans and
may change. Warnings never stop a solve.

Every language has a `validate` call that returns this report without solving, and
solving an invalid problem fails with the same errors:
[Python](../reference/python.md#errors), [JavaScript](../reference/javascript.md#validate-errors),
[Java](../reference/java.md), [C](../reference/c-go.md), the
[command line](../reference/cli.md).

Some errors show only when the engine reads the backgrounds, in a solve: a file that cannot
be read, an image that does not decode, an SVG selector outside the supported subset. They
come the same way, at the offending field and with the cause in the message
([causes](../reference/errors.md#errors-while-preparing)).

Malformed input should never crash the engine. An error of any other kind is an internal
error, and a bug: please [report it](https://github.com/fabian-beck/label-anything/issues).

## Why a label is missing

The placement of an omitted label has a `reason`, such as `no_feasible_candidate`
([result format](../reference/result.md#reasons)). For more, solve once with
`"output": {"include": ["explanations"]}` (Python `include="explanations"`, Java
`.include(Include.EXPLANATIONS)`).
The placement then also lists the hard classes `blocking` its candidates and the placed
labels it was `blocked_by`. The [priority tutorial](priority.md#reading-the-explanations)
reads them for an example. What to try depends on what blocks a label you need:

| `blocking` | try |
|---|---|
| `items` (an important item in a crowd of minor ones) | let it cover their marks: `avoid.label.lower_items` ([priority](priority.md#important-labels-over-minor-marks)); or a smaller `defaults.margin` |
| `items` (parts of a drawing on top of one another) | let leaders cross them: a weight in `avoid.leader.items` ([SVG](svg-background.md#marks-taken-from-the-svg)) |
| `labels`, `leaders` | raise its priority, or `required: true`; allow leaders (`placement.models` with `distant`, or the `boundary` model for margin labels) |
| `canvas_edge` | `canvas.padding: 0`, a larger canvas, or `canvas.allow_outside: true`; for an area or a line that the edge cuts, a label that fits in the part inside |
| an obstacle class (`ink`, `lines`, `text`, …) | make it soft: a weight instead of `"hard"` in `avoid.label` |
| `regions` | a larger `placement.max_distance`, so that a leader reaches open space such as the sea; or `placement.regions: "soft"`, which lets the label lie in a [neighbour](../reference/avoidance.md#what-regions-change) |
| nothing: the label fits nowhere inside its area or along its line | a shorter text in `alternatives`, a smaller font, or `placement.fallback: "point"`, which lets it stand outside |

To have all labels, whatever they cover, see
[When no label may be missing](priority.md#when-no-label-may-be-missing).

## The debug overlay

The debug overlay is an SVG of what the engine saw and did. Look at it first when a label
goes somewhere unexpected.

![Debug overlay of the classmap tutorial: one heatmap per class](../assets/figures/debug-overlay.svg)

This one is from the classmap example of [labels over an image](raster-backgrounds.md).
The water, parks and roads classes are heatmaps: one colour per class, its opacity the
cell's coverage. The boxes are the candidates considered: green where feasible on their
own, red where not. The placed labels are on top. Other obstacles are grey and the items'
marks blue. A red cross marks an omitted item; in a browser, hover it to see why, or hover
a label to see its cost.

Ask for it during the solve, or draw it afterwards from a problem and its result. Drawn
afterwards, it has no heatmaps, candidates or raster backgrounds. It needs no images then,
except that a problem without a `canvas` takes the size of its first one. An SVG background
that cannot be read is an error, as in a solve.

| | During the solve | Afterwards |
|---|---|---|
| Problem JSON | `"output": {"debug_svg": true}` → `result.debug_svg` | — |
| CLI | `label-anything place p.json -o r.json --debug-svg overlay.svg` | `label-anything render p.json r.json -o overlay.svg` (or `.png`) |
| Python | `la.place(..., debug_svg=True)`, then `res.to_svg("overlay.svg")` | `res.to_svg(path)`, `la.render_svg(problem, result)` |
| JavaScript | `output.debug_svg`, `result.debug_svg` | `renderDebugSvg(problem, result)` |
| Java | `.debugSvg(true)`, `result.debugSvg()` | `LabelAnything.renderSvg(problem, result)` |
| C | `output.debug_svg` in the problem | `la_render_svg(problem, result, &svg)` |

Each kind of content is an SVG group that a viewer can hide, such as `heatmap-<class>`,
`candidates` or `unplaced`. The group `stats` contains the run time, so leave it out when a
test compares two overlays. For the numbers behind a choice, set
`"output": {"include": ["cost_breakdown"]}` for each label's cost per term, or
`["candidates"]` for every candidate with its cost.
