# Errors and warnings

Validation reports each issue as `{pointer, code, message}`
([how to validate a problem](../tutorials/debugging.md#validation)). The codes are the same
in every language.

## Error codes

| Code | Meaning |
|---|---|
| `parse` | not valid JSON, or an SVG that is not well-formed XML |
| `type` | the wrong JSON type; also `NaN` and `Infinity` in JavaScript |
| `required` | a required property is missing; also `canvas` when `y_axis` is `"up"` |
| `unknown_property` | a property that does not exist here, often a typo: the message names the closest one |
| `enum`, `const` | not one of the allowed values |
| `range` | a number out of range, such as a width ≤ 0, or a fractional count |
| `length` | too few or too many elements, such as a polygon with 2 points |
| `pattern` | a string in the wrong form, such as a class name, `shrink:f` or an unsupported SVG selector |
| `unit` | an invalid [length](problem.md#lengths) |
| `exclusive` | exactly one of several options is needed, such as `svg.source` or `svg.path` |
| `unique` | a value twice in a list |
| `duplicate_id` | two items with the same id; without an `id`, it is the index |
| `unknown_ref` | `keep_with` names an id that does not exist |
| `expr_syntax`, `expr_unknown_identifier`, `expr_arity` | an [expression](expressions.md) with a syntax error, an unknown name or the wrong number of arguments |
| `unsupported` | something this package cannot do, such as decoding an image format |
| `invalid_value` | a value that makes no sense, such as a shape without extent; also the [errors while preparing](#errors-while-preparing) |
| `limit` | too large: a grid of more than 16 million cells, or an SVG with too many or too deeply nested elements |

## Warning codes

Warnings never stop a solve. The result repeats them in `warnings`.

| Code | Meaning |
|---|---|
| `unknown_class` | `avoid` names a class that no obstacle has |
| `unknown_attr` | a priority term or expression reads an attribute that no item has |
| `unknown_region` | an item names a [region](avoidance.md#regions) that does not exist; the one under its anchor counts |
| `missing_glyphs` | the font lacks characters of a label, so its box is an estimate: set [`font.file`](problem.md#label-defaults-and-fonts) or measure the text yourself |
| `ignored` | an option without effect here |
| `limit` | SVG content nested too deeply, left out |

## Errors while preparing

Some errors show only when the engine reads the backgrounds. They have the code
`invalid_value`, and the message names the cause:

| Source | Causes |
|---|---|
| images | `invalid_base64`, `invalid_data_url`, `unsupported_format`, `corrupt_image`, `invalid_dimensions`, `limit_exceeded`, `unsupported` (this package has no decoder for the format) |
| SVG | `parse`, `limit` |
| files | the error of the operating system, such as `No such file or directory` |
