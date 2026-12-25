# Debugging

Three things show what went wrong:

* **validation** reports every error in a problem before the solve;
* the **result** explains every omitted label;
* the **debug overlay** draws what the engine saw and did.

## Validation

The engine checks the whole problem before solving it and reports all errors at once:

```json
{
  "valid": false,
  "errors": [
    { "pointer": "/canvas/height", "code": "type",
      "message": "expected number, got string" },
    { "pointer": "/items/0/anchor/y", "code": "required",
      "message": "missing required property 'y'" }
  ],
  "warnings": [
    { "pointer": "/avoid/label/lnies", "code": "unknown_class",
      "message": "class 'lnies' is not produced by any obstacle source (did you mean 'lines'?)" }
  ]
}
```

`pointer` is the place in the problem, a JSON Pointer (RFC 6901). `code` is the same
in every language ([all codes](../reference/errors.md)), so check it in programs; `message`
is for humans. Warnings never stop a solve.

Every language has a `validate` call that returns this report without solving, and
solving an invalid problem fails with the same errors:
[Python](../reference/python.md#errors), [JavaScript](../reference/javascript.md#validate-errors),
[Java](../reference/java.md), [C](../reference/c-go.md),
[command line](../reference/cli.md).

Some errors show only when the engine reads the backgrounds, such as a missing file or an
image that does not decode. They have the code `invalid_value` and the cause in the message
([causes](../reference/errors.md#errors-while-preparing)).

Malformed input should never crash the engine. If it does, or if you get an internal
error, please [report it](https://github.com/fabian-beck/label-anything/issues).

## Why a label is missing

The placement of an omitted label has a `reason`, such as `no_feasible_candidate`
([all reasons](../reference/result.md#reasons)). For more, solve once with
`"output": {"include": ["explanations"]}` (Python `include="explanations"`, Java
`.include(Include.EXPLANATIONS)`). The placement then also lists what is `blocking` the
label, and the placed labels it was `blocked_by`
([an example](priority.md#reading-the-explanations)). What to try depends on it:

| `blocking` | Try |
|---|---|
| `items`: the marks of other items | allow leaders (`distant` in `placement.models`), let the label cover less important marks (`avoid.label.lower_items`, [example](priority.md#important-labels-over-minor-marks)), or a smaller `defaults.margin` |
| `items`: parts of a drawing that lie on top of one another | a weight in `avoid.leader.items`, so that leaders may cross them |
| `labels`, `leaders` | a higher priority or `required: true`; leaders, or labels in the margins (`boundary` in `placement.models`) |
| `canvas_edge` | `canvas.padding: 0`, a larger canvas, or `canvas.allow_outside: true`; for an area or a line that the edge cuts, a smaller label |
| an obstacle class (`ink`, `lines`, `text`, …) | a weight instead of `"hard"` in `avoid.label` |
| `regions` | a larger `placement.max_distance`, so that a leader reaches open space such as the sea, or `placement.regions: "soft"` |
| nothing: the label does not fit into its area or along its line | a shorter text in `alternatives`, a smaller font, or `placement.fallback: "point"`, which lets it stand outside |

If every label has to be there, whatever it covers, see
[When no label may be missing](priority.md#when-no-label-may-be-missing).

## The debug overlay

Look at the debug overlay first when a label goes somewhere unexpected. It is an SVG, here
of the classmap example in [labels over an image](raster-backgrounds.md#classmap):

![Debug overlay of the classmap example: one heatmap per class](../assets/figures/debug-overlay.svg)

* **Heatmaps** show the obstacle classes from the background, here water, parks and roads:
  one color per class, more opaque where the class covers more of a cell.
* **Boxes** are the positions considered: green where the label could go, red where not.
* **Labels** are on top, the items' marks are blue and other obstacles gray.
* **A red cross** marks an omitted item. In a browser, hover over it to see the reason, or
  over a label to see its cost.

Ask for the overlay during the solve, or draw it afterwards from a problem and its result,
then without heatmaps, boxes and raster backgrounds:

| With | During the solve | Afterwards |
|---|---|---|
| Problem JSON | `"output": {"debug_svg": true}` → `result.debug_svg` | — |
| CLI | `label-anything place p.json -o r.json --debug-svg overlay.svg` | `label-anything render p.json r.json -o overlay.svg` (or `.png`) |
| Python | `la.place(..., debug_svg=True)`, then `res.to_svg("overlay.svg")` | `res.to_svg(path)`, `la.render_svg(problem, result)` |
| JavaScript | `output.debug_svg`, `result.debug_svg` | `renderDebugSvg(problem, result)` |
| Java | `.debugSvg(true)`, `result.debugSvg()` | `LabelAnything.renderSvg(problem, result)` |
| C | `output.debug_svg` in the problem | `la_render_svg(problem, result, NULL, &svg)` |

Each kind of content is an SVG group that a viewer can hide, such as `heatmap-<class>`,
`candidates` or `unplaced`. The group `stats` has the run time in it: leave it out if a test
compares two overlays.

For the numbers behind a choice, set `"output": {"include": ["cost_breakdown"]}` for each
label's cost per term, or `["candidates"]` for every position with its cost.
