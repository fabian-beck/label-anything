# JSON Schemas

The problem and result formats are JSON Schemas (draft 2020-12), published with this
site:

* [`schema/problem.v1.json`](../schema/problem.v1.json) — `$id`
  `https://label-anything.dev/schema/problem.v1.json`
* [`schema/result.v1.json`](../schema/result.v1.json) — `$id`
  `https://label-anything.dev/schema/result.v1.json`

Add `"$schema": "<url of problem.v1.json>"` to a problem file for completion and checks in
editors that support JSON Schema. The engines also check what a schema cannot: duplicate
ids, unknown `keep_with` references, expression syntax, unknown classes
([errors and warnings](errors.md)).

The TypeScript types `LabelProblem` and `LabelResult` of `@label-anything/core` are
generated from these schemas, so a problem written as a TypeScript object literal is
checked at compile time. Generators of other languages read them as well: each kind of
anchor, mark and label is a definition of its own (`pointAnchor`, `rectMark`, `textLabel`).

## How the formats grow

Both formats have the version `"1"`; a problem without a `version` has it, too. Within a
version, later releases may add

* fields to problems and results;
* values of a result's `reason`, `model`, `anchor_side`, `style`, `strategy_used` and of the
  [codes](errors.md) of errors and warnings.

So ignore the fields of a result that you do not know, and treat an unknown value as
"something else". No field changes its type or its meaning: that needs version `"2"`, which
the readers of version 1 refuse. An older engine refuses a problem with a field that it does
not know.

To check a stored result, take the schema of the release that wrote it
(`stats.implementation`). To draw it again, keep the canvas size with it, and draw from the
result: another release may place the labels of the same problem differently.

## problem.v1.json

??? abstract "problem.v1.json"

    ```json
    --8<-- "spec/schema/problem.v1.json"
    ```

## result.v1.json

??? abstract "result.v1.json"

    ```json
    --8<-- "spec/schema/result.v1.json"
    ```
