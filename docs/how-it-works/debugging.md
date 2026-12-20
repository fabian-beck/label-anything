# Debugging

Three things show what went wrong:

* **validation** reports every error in a problem before the solve;
* the **result** explains every omitted label;
* the **debug overlay** draws what the engine saw and did.

## Validation

Every implementation validates a problem completely before solving it. It reports **all**
errors at once, each as an issue:

```json
{
  "valid": false,
  "errors": [
    { "pointer": "/items/0/anchor/y", "code": "required", "message": "missing required property 'y'" },
    { "pointer": "/defaults/padding", "code": "unit", "message": "invalid length \"3qq\": use a number (px) or <number>px|pt|em" }
  ],
  "warnings": [
    { "pointer": "/avoid/label/lnies", "code": "unknown_class", "message": "class 'lnies' is not produced by any obstacle source" }
  ]
}
```

* `pointer` is a JSON Pointer (RFC 6901) into the problem.
* `code` is stable and the same in every implementation ([all codes](../reference/errors.md)).
* `message` is for humans and may change.

Every language has a `validate` call that returns this report without solving, and
solving an invalid problem fails with the same errors. The API pages show both:
[Python](../reference/python.md#errors), [JavaScript](../reference/javascript.md#validate-errors),
[Java](../reference/java.md), [C](../reference/c-go.md) and the
[command line](../reference/cli.md).

Warnings never stop a solve. The result repeats them in `result.warnings`.

### Errors while preparing

Some problems show only when the engine reads the backgrounds: a file that cannot be read,
an image that does not decode, an SVG that is not well-formed. They are reported like
validation errors, with code `invalid_value` at the offending field. The message names the
cause ([causes](../reference/errors.md#errors-while-preparing)):

```text
label-anything: /obstacles/raster/source invalid_value: not a PNG, JPEG or WebP image (unsupported_format)
label-anything: /obstacles/svg/path invalid_value: cannot read missing.svg: No such file or directory (os error 2)
```

The CLI exits with code 2 for these, and with 1 for a problem that fails validation.

### Internal errors

Malformed input should never crash the engine. An internal error is a bug: please
[report it](https://github.com/fabian-beck/label-anything/issues). It surfaces as:

* `LA_ERROR` in C;
* `code()` `ERROR` in Java;
* an `Error` starting with `label-anything: internal error` in the WebAssembly package;
* exit code 2 in the CLI.

## Why a label is missing

The placement of an omitted label says why ([result format](../reference/result.md#placements)):

* `reason`: why it was omitted, such as `no_feasible_candidate`;
* `blocking`: the hard classes that rejected its candidates;
* `blocked_by`: the placed labels in its way.

`stats.omission_order` lists the omitted labels, lowest priority first. The
[priority tutorial](../tutorials/priority.md#reading-the-explanations) reads them for an
example. What to try depends on what blocks a label you need:

| `blocking` | try |
|---|---|
| `items` (an important item in a crowd of minor ones) | let it cover their marks: `avoid.label.lower_items` ([priority](../tutorials/priority.md#important-labels-over-minor-marks)); or a smaller `defaults.margin` |
| `labels`, `leaders` | raise its priority, or `required: true`; allow leaders (`placement.models` with `distant`, or the `boundary` model for margin labels) |
| `canvas_edge` | `canvas.padding: 0`, a larger canvas, or `canvas.allow_outside: true` |
| an obstacle class (`ink`, `lines`, `text`, …) | make it soft: a weight instead of `"hard"` in `avoid.label` |

## The debug overlay

The debug overlay is an SVG of what the engine saw and did. Look at it first when a label
goes somewhere unexpected.

![Debug overlay of the classmap tutorial: one heatmap per class](../assets/figures/debug-overlay.svg)

This one is from the classmap example of [labels over an image](../tutorials/raster-backgrounds.md).
The water, parks and roads classes are heatmaps: one colour per class, its opacity the
cell's coverage. The boxes are the candidates considered: green where feasible on their
own, red where not. The placed labels are on top.

### Getting it

| | During the solve, with heatmaps and candidates | Afterwards, from a problem and a result |
|---|---|---|
| Problem JSON | `"output": {"debug_svg": true}` → `result.debug_svg` | — |
| CLI | `label-anything place p.json -o r.json --debug-svg overlay.svg` | `label-anything render p.json r.json -o overlay.svg` (or `.png`) |
| Python | `la.place(..., debug_svg=True)`, then `res.to_svg("overlay.svg")` | `res.to_svg(path)`, `la.render_svg(problem, result)` |
| JavaScript | `output.debug_svg`, `result.debug_svg` | `renderDebugSvg(problem, result)` |
| Java | `.debugSvg(true)`, `result.debugSvg()` | `LabelAnything.renderSvg(problem, result)` |
| C | `output.debug_svg` in the problem | `la_render_svg(problem, result, &svg)` |

An overlay rendered afterwards also lacks the raster backgrounds.

### Layers

The overlay has one SVG group per layer, which a viewer or a script can toggle:

| Group id | Content |
|---|---|
| `background`, `label-area` | white background; the label area (canvas or region minus padding), dashed |
| `heatmap-<class>` | the coverage grid of one obstacle class (during the solve only) |
| `obstacles` | vector and SVG obstacle geometry in grey (title: its class) |
| `candidates` | candidate boxes (during the solve only) |
| `items` | item marks in blue, area anchors lighter, line anchors as their line |
| `leaders` | leaders, underlines and their start points |
| `labels` | label boxes and their text (title: id, side, cost, rank) |
| `unplaced` | a red cross per omitted item (title: reason, blocking classes, blocked by) |
| `stats` | placed / total, hard violations, crossings, inversions, runtime |

In a browser, hover a label box or a cross to see its title. For the numbers behind a
choice, add `"output": {"cost_breakdown": true}` for each label's cost per term. Add
`"candidates": true` for every candidate with its cost.
