# Validation

The JSON Schema is the single source of truth; both implementations validate problems with
hand-written code that a reference validator cross-checks in CI.

## Context
Every implementation offers `validate(problem)` with structured errors and JSON pointers.
A JSON Schema engine at runtime is large, gives generic messages and cannot check what the
schema cannot express, and type generators produce awkward types for this schema.

## Decision
- **Validation is hand-written** in Rust and TypeScript, with no schema engine at runtime.
  It also checks what the schema cannot: duplicate ids, unknown `keep_with` references,
  expression syntax and, as a warning, unknown classes.
- **Errors** are `{pointer, code, message}`; the codes are shared and listed in
  [`docs/reference/errors.md`](../../reference/errors.md).
- **Types**: Rust uses hand-written serde types with `deny_unknown_fields`. TypeScript's
  public types are hand-written too, and a type-level test asserts that they are
  assignable to the types generated from the schema, so they cannot drift.
- **Counts have an upper limit** in the schema (lines of a wrapped label, slider
  positions, distant rings and directions): a problem of a hundred bytes must not be able
  to ask for a billion candidates. A larger value is a `range` error.
- **Cross-check**: CI validates every conformance problem with a reference validator
  (Python `jsonschema`) and checks that both hand-written validators agree on what is
  valid.

## Consequences
Bundles stay small, messages are precise, and the validators need no `eval`, so they run
under a content security policy. A new option means a schema entry, a row in
`spec/defaults.md`, both validators and a conformance case.
