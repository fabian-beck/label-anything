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

## Options

| Page | What it explains |
|---|---|
| [Avoidance and regions](avoidance.md) | `avoid`: what labels and leaders may cover, and the regions of a picture |
| [Candidates and the solver](placement.md) | `placement`, `weights`, `degrade`, `solver`: where a label may go and how one place is chosen |

## Formats

The formats are the same in every language:

* [Problem format](problem.md): what goes in, section by section
* [Result format](result.md): what comes out
* [Errors and warnings](errors.md): every validation code
* [Defaults](defaults.md): every option, its default and validation rule
* [Presets](presets.md): `auto`, `scatter`, `map`, `graph`, `illustration`, `none`
* [Expression language](expressions.md): grammar and semantics of `where`, `expr`, `by`
* [JSON Schemas](schemas.md): `problem.v1.json`, `result.v1.json`

The exact rules every implementation follows are in the
[specification](gh:spec/spec.md), on GitHub.
