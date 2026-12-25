# JSON Schemas

The formats as JSON Schemas (draft 2020-12):

* [`problem.v1.json`](../schema/problem.v1.json) for [problems](problem.md)
* [`result.v1.json`](../schema/result.v1.json) for [results](result.md)

With `"$schema": "https://fabian-beck.github.io/label-anything/schema/problem.v1.json"` in a
problem file, many editors check the file and complete its keys as you type.

The engines check more than a schema can: duplicate ids, unknown references, expressions and
class names ([errors and warnings](errors.md)).

In TypeScript, the types `LabelProblem` and `LabelResult` of `@label-anything/core` are made
from these schemas.
