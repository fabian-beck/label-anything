# Command line and HTTP

`label-anything` validates problems, places labels and draws results on the command line
or over HTTP.

## Install

In a clone of the repository (Rust ≥ 1.88):

```sh
cargo install --path rust/crates/la-cli
```

This puts `label-anything` on your `PATH`.

## Place, render, validate

The examples run in [`examples/tutorials/data`](gh:examples/tutorials/data):

```sh
--8<-- "examples/tutorials/cli/basics.sh:place"
```

* `validate` prints the errors of an invalid problem and exits with code 1.
* `place` solves the problem and writes the result.
* `render` draws the [debug overlay](../tutorials/debugging.md) of a result, as SVG or
  PNG.

`-` stands for stdin or stdout:

```sh
--8<-- "examples/tutorials/cli/basics.sh:pipes"
```

## HTTP server

`label-anything serve` answers `POST /place` and `POST /validate`, with the problem as the
request body, on port 7077 of your machine. `--port` and `--host` change that. Problems
that name files (backgrounds, fonts) need `--allow-files`.

```sh
--8<-- "examples/tutorials/cli/serve.sh:serve"
```

## Next

* [Tutorials](../tutorials/index.md), starting with
  [the outliers of a chart](../tutorials/outliers.md), straight from a CSV file.
* [The command line](../reference/cli.md): every option, CSV input, exit codes, the HTTP
  server, and the same commands in Node.
