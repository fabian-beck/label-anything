# Errors and warnings

The codes of validation issues. Each issue is `{pointer, code, message}`, and the `code` is
the same in every implementation. [Debugging](../tutorials/debugging.md) shows how to
validate a problem and read its issues. A report lists the first 1,000 errors and the first
1,000 warnings; where there are more, its last entry says so (code `limit`, pointer `""`).

## Error codes

| Code | Meaning |
|---|---|
| `parse` | not valid JSON (or, for an SVG background, not well-formed XML) |
| `type` | wrong JSON type, such as 2.5 for a count; also `NaN` and `Infinity` in a JavaScript object, which JSON cannot represent |
| `required` | a required property is missing; also `canvas` when `y_axis` is `"up"` |
| `unknown_property` | a property that is not allowed here; often a typo, and the message names the closest property, e.g. `(did you mean 'width'?)` |
| `enum`, `const` | a value outside the allowed set; a `version` other than `"1"` |
| `range` | a number out of range, e.g. a width ≤ 0, a weight < 0 |
| `length` | an array or string too short or too long, e.g. a polygon with 2 points |
| `pattern` | a string in the wrong form: class names, `shrink:f`, `partial:f`, SVG selectors outside the supported subset |
| `unit` | an invalid [length](problem.md#lengths) string |
| `exclusive` | mutually exclusive alternatives, or none of them (`svg.source` and `svg.path`) |
| `unique` | duplicate entries where they must be unique |
| `duplicate_id` | two items with the same id, explicit or implicit |
| `unknown_ref` | a `keep_with` list names an unknown item id |
| `expr_syntax`, `expr_unknown_identifier`, `expr_arity` | an [expression](expressions.md) that does not parse |
| `unsupported` | a feature this build or environment lacks, such as a decoder for an image format |
| `invalid_value` | semantically invalid: non-finite numbers, degenerate shapes, and the [errors while preparing](#errors-while-preparing) |
| `limit` | a size limit: texts over 10,000 characters, grids over 16 million cells (with more than 4 obstacle classes, over 64 million together), paths whose curves need over 2 million points, SVGs nested too deeply or with too many elements, raster pixels too large for the memory |
| `internal` | a bug in the engine, not an error in the problem: please [report it](https://github.com/fabian-beck/label-anything/issues). From C, Java and the HTTP server; the other packages throw an exception |

## Warning codes

Warnings never stop a solve. The result repeats them in `result.warnings`.

| Code | Meaning |
|---|---|
| `unknown_class` | an `avoid` key that is neither produced by an obstacle source nor a reserved class, or a reserved one that the backgrounds cannot have, such as `points` over an image (in the result only) |
| `unknown_attr` | a priority term, a tier or a coverage on an attribute that no item has: the term is 0 for every item, so it ranks nothing. In an expression, such an attribute is `null` for every item |
| `unknown_region` | an item's `region` that no [region](avoidance.md#regions) has: its home is the region under its anchor |
| `unknown_font` | a font family the engine does not have, such as `Segoe UI`: its texts are measured with the bundled font, and their boxes are estimates. Set [`font.file`](problem.md#label-defaults-and-fonts), pass a `measure` callback, or give the texts' measured `width` and `height` |
| `missing_glyphs` | labels with characters their font has no glyph for, such as Japanese in the bundled font: their boxes are estimates. Set [`font.file`](problem.md#label-defaults-and-fonts) or measure the text in the host |
| `simple_shaping` | labels in scripts whose letters join or combine, such as Arabic, solved with `@label-anything/core` without a `measure` callback: their boxes may be too wide. The other packages measure such texts right |
| `mark_off_anchor` | a polygon or path mark around the origin instead of its anchor: its points are absolute, and offsets from the anchor need [`relative: true`](../tutorials/shapes.md) |
| `ignored` | an option without effect in its context, such as `wrap` in a part of a composite, or SVG content that is skipped, such as a `<use>` of another file |
| `limit` | SVG content too deep to render, skipped; or more warnings than the report lists |

## Errors while preparing

Some errors show only when the engine reads the backgrounds: `place` reports them,
`validate` does not. An SVG selector outside the supported subset has code `pattern`. The
others have code `invalid_value` at the offending field, and the message names the cause:

| Source | Causes |
|---|---|
| raster images | `invalid_base64`, `invalid_data_url`, `unsupported_format`, `corrupt_image`, `invalid_dimensions`, `limit_exceeded`, `unsupported` (no decoder in this build) |
| SVG | `parse`, `limit` |
| files | the operating system's error, e.g. `No such file or directory` |

