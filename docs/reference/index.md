# Reference

Exact definitions, for lookup. The quick starts are under [Get started](../getting-started/index.md).

## APIs

| Language | Page |
|---|---|
| Python | [`label_anything` and `label_anything_extras`](python.md): `la.place` and its keywords, the builder, results, callbacks, plotting helpers |
| JavaScript and TypeScript | [`@label-anything/core`, `wasm` and `extras`](javascript.md): options, types, WebAssembly, visualization libraries |
| Java | [`io.github.fabianbeck.labelanything`](java.md): the builder, results, the native library |
| C and Go | [`label_anything.h`](c-go.md): the functions, linking, threads, raster pixels |
| Command line and HTTP | [`label-anything`](cli.md): every command and option, the HTTP server |

Rust has its API on [its page](../getting-started/rust.md).

## Formats

The formats are the same in every language:

| Page | Source |
|---|---|
| [Problem format](problem.md): what goes in, section by section | |
| [Result format](result.md): what comes out | |
| [Errors and warnings](errors.md): every validation code | |
| [Defaults](defaults.md): every option, its default and validation rule | [`spec/defaults.md`](gh:spec/defaults.md) |
| [Presets](presets.md): `auto`, `scatter`, `map`, `graph`, `illustration`, `none` | [`spec/presets/`](gh:spec/presets) |
| [Expression language](expressions.md): grammar and semantics of `where`, `expr`, `by` | [`spec/expr.peg`](gh:spec/expr.peg) |
| [JSON Schemas](schemas.md): `problem.v1.json`, `result.v1.json` | [`spec/schema/`](gh:spec/schema) |
| [Specification](spec.md): the semantics every implementation follows | [`spec/spec.md`](gh:spec/spec.md) |

The pages with a source are built from that file, so they match the version you are
reading. The conformance suite ([`conformance/`](gh:conformance)) turns the specification
into test cases that every implementation passes.
