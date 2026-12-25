# Validation

The JSON Schema is the single source of truth; both implementations validate problems with
hand-written code that a reference validator cross-checks in CI.

## Context
Every implementation offers `validate(problem)` with structured errors and JSON pointers.
A JSON Schema engine at runtime is large, gives generic messages and cannot check what the
schema cannot express. Hosts in other languages generate their types from the schema.

## Decision
- **Hand-written validation** in Rust and TypeScript, with no schema engine at runtime. It
  also checks what the schema cannot, such as duplicate ids and expression syntax.
- **Errors** are `{pointer, code, message}` with shared codes
  ([`docs/reference/errors.md`](../../reference/errors.md)).
- **Hand-written types**: serde types with `deny_unknown_fields` in Rust; in TypeScript a
  type-level test keeps the public types assignable to those generated from the schema.
- **Alternatives are `oneOf` lists of named definitions**, each with a constant `type` or
  `shape` (the kinds of anchor, mark and label). Generators make a tagged union of it; of a
  condition (`if`/`then`) they make a type that drops the fields. A value whose `type` or
  `shape` is missing or unknown gives that one error, not those of every alternative.
- **Counts have an upper limit** in the schema, so that a problem of a hundred bytes cannot
  ask for a billion candidates.
- **A report lists at most 1,000 errors and 1,000 warnings**, the first ones in the order of
  the document, and validation stops there. Each wrong element of a list is an error of its
  own, so a full report would be many times larger than the problem, and a few malformed
  requests would fill the memory of a server.
- **Cross-check**: CI validates every conformance problem with a reference validator
  (Python `jsonschema`) and checks that both hand-written validators agree with it.

## Consequences
Bundles stay small, messages are precise, and the validators need no `eval`, so they run
under a content security policy. A new option means a schema entry, a row in
`spec/defaults.md`, both validators and a conformance case.
