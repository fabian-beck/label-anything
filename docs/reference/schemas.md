# JSON Schemas

The formats as JSON Schemas (draft 2020-12):

* [`problem.v1.json`](../schema/problem.v1.json) for [problems](problem.md)
* [`result.v1.json`](../schema/result.v1.json) for [results](result.md)

With `"$schema": "https://fabian-beck.github.io/label-anything/schema/problem.v1.json"` in a
problem file, many editors check the file and complete its keys as you type.

The engines check more than a schema can: duplicate ids, unknown references, expressions and
class names ([errors and warnings](errors.md)).

In TypeScript, the types `LabelProblem` and `LabelResult` of `@label-anything/core` are made
from these schemas. For other languages, use a generator: every kind of anchor, mark and label is a
definition of its own (`pointAnchor`, `rectMark`, `textLabel`).

## Versions and stored files

Both formats have the version `"1"`; a problem without a `version` has it, too. Every reader
refuses another version. The formats are as experimental as the rest: a release can change
them.

* An engine refuses a problem with a field that it does not know. A result can have fields
  that you do not know: ignore them, and read an unknown `reason` or `model` as "something
  else".
* To check a stored result, take the schema of the release that wrote it
  (`stats.implementation`).
* To draw a stored result, store the canvas size with it, and do not solve again: another
  release may place the labels differently.
