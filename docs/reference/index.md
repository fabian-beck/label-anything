# Reference

## APIs

| Language | Contents |
|---|---|
| [Python](python.md) | `la.place` and its keywords, the problem builder, results, callbacks, plotting helpers |
| [JavaScript and TypeScript](javascript.md) | functions and options, WebAssembly, helpers for visualization libraries |
| [Java](java.md) | the problem builder, results, the native library |
| [C and Go](c-go.md) | functions, linking, threads, raster pixels |
| [Command line and HTTP](cli.md) | commands, options, the HTTP server |

For Rust, see [Get started](../getting-started/rust.md).

## Options

* [Avoidance and regions](avoidance.md): what labels and leaders may cover, and the regions
  of a picture.
* [Candidates and the solver](placement.md): where a label may go, and how the engine
  chooses a place.
* [Defaults](defaults.md): every option with its default and the values it accepts.
* [Presets](presets.md): options for charts, maps, graphs and illustrations.

## Formats

These are the same in every language:

* [Problem format](problem.md): what goes in.
* [Result format](result.md): what comes out.
* [Errors and warnings](errors.md): the codes of validation.
* [Expression language](expressions.md): computed priorities, tiers and groups.
* [JSON Schemas](schemas.md): the formats for editors and validators.

The [specification](gh:spec/spec.md) on GitHub has the exact rules that every engine follows.
