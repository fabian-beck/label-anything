# Errors and warnings

Validation reports each issue as `{pointer, code, message}`
([how to validate a problem](../tutorials/debugging.md#validation)). The codes are the same
in every language. A report lists the first 1,000 errors and the first 1,000 warnings; if there
are more, its last entry says so.

## Error codes

| Code | Meaning |
|---|---|
| `parse` | not valid JSON, or an SVG that is not well-formed XML |
| `type` | the wrong JSON type, such as 2.5 for a count; also `NaN` and `Infinity` in JavaScript |
| `required` | a required property is missing; also `canvas` when `y_axis` is `"up"` |
| `unknown_property` | a property that does not exist here, often a typo: the message names the closest one |
| `enum`, `const` | not one of the allowed values |
| `range` | a number out of range, such as a width ≤ 0 |
| `length` | too few or too many elements, such as a polygon with 2 points |
| `pattern` | a string in the wrong form, such as a class name, `shrink:f` or an unsupported SVG selector |
| `unit` | an invalid [length](problem.md#lengths) |
| `exclusive` | exactly one of several options is needed, such as `svg.source` or `svg.path` |
| `unique` | a value twice in a list |
| `duplicate_id` | two items with the same id; without an `id`, it is the index |
| `unknown_ref` | a `keep_with` list names an id that does not exist |
| `expr_syntax`, `expr_unknown_identifier`, `expr_arity` | an [expression](expressions.md) with a syntax error, an unknown name or the wrong number of arguments |
| `unsupported` | something this package cannot do, such as decoding an image format |
| `invalid_value` | a value that makes no sense, such as a shape without extent; also the [errors while preparing](#errors-while-preparing) |
| `limit` | too large: a text of more than 10,000 characters, a grid of more than 16 million cells (64 million for all classes together), a path whose curves need more than 2 million points, an SVG with too many or too deeply nested elements, or an image that the memory cannot hold |
| `internal` | a mistake in the engine, not in the problem: please [report it](https://github.com/fabian-beck/label-anything/issues). C, Java and the HTTP server give this code; the other packages throw an exception |

## Warning codes

Warnings never stop a solve. The result repeats them in `warnings`.

| Code | Meaning |
|---|---|
| `unknown_class` | `avoid` names a class that no obstacle has, such as `points` over an image, whose only class is `ink` |
| `unknown_attr` | a priority term, a tier, a coverage or an expression reads an attribute that no item has |
| `unknown_region` | an item names a [region](avoidance.md#regions) that does not exist; the one under its anchor counts |
| `missing_glyphs` | the font lacks characters of a label, so its box is an estimate: set [`font.file`](problem.md#label-defaults-and-fonts) or measure the text yourself |
| `unknown_font` | the engine does not have the font family, such as `Segoe UI`, so the boxes of its labels are estimates; the remedies are the same |
| `simple_shaping` | `@label-anything/core` measured texts in a script whose letters join or combine, such as Arabic, without a `measure` callback: their boxes may be too wide. The other packages measure them right |
| `mark_off_anchor` | the points of a polygon or path mark lie around the origin, not around its anchor: offsets from the anchor need [`relative: true`](../tutorials/shapes.md) |
| `ignored` | an option without effect here, or a part of an SVG that is skipped, such as a `<use>` of another file |
| `limit` | SVG content nested too deeply, left out; or more warnings than a report lists |

## Errors while preparing

Some errors show only when the engine reads the backgrounds: `place` reports them, `validate`
does not. They have the code `invalid_value`, and the message names the cause:

| Source | Causes |
|---|---|
| images | `invalid_base64`, `invalid_data_url`, `unsupported_format`, `corrupt_image`, `invalid_dimensions`, `limit_exceeded`, `unsupported` (this package has no decoder for the format) |
| SVG | `parse`, `limit` |
| files | the error of the operating system, such as `No such file or directory` |
