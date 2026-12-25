# Command line and HTTP

`label-anything` is the command-line interface of the Rust engine. It validates problems,
places labels, draws results and answers HTTP requests. Any language that runs processes
or speaks HTTP can use it.

## Install

From the root of a clone of the repository (Rust ≥ 1.88):

```sh
cargo install --path rust/crates/la-cli      # or: cargo build --release --manifest-path rust/Cargo.toml -p label-anything-cli
```

`cargo install` puts `label-anything` on your `PATH`, as the examples below assume.
`cargo build` leaves it in `rust/target/release/label-anything`.

## Place, render, validate

The examples run in [`examples/tutorials/data`](gh:examples/tutorials/data), next to their
input files.

```sh
--8<-- "examples/tutorials/cli/basics.sh:place"
```

* `validate` prints the errors of an invalid problem and exits with 1.
* `place` solves the problem and writes the result. `--debug-svg` also writes the
  [debug overlay](../tutorials/debugging.md).
* `render` draws the overlay of a result, here as a PNG.

`-` means stdin or stdout:

```sh
--8<-- "examples/tutorials/cli/basics.sh:pipes"
```

## HTTP server

`label-anything serve` answers `POST /place` and `POST /validate` with a problem as the
request body. It listens on 127.0.0.1:7077; `--port` and `--host` change that. A problem
that names files (backgrounds, fonts) needs `--allow-files`.

```sh
--8<-- "examples/tutorials/cli/serve.sh:serve"
```

## Next

* [Label your outliers in 5 lines](../tutorials/outliers.md): the CLI builds a problem
  straight from a CSV file.
* [The command line](../reference/cli.md): every option, CSV input, exit codes, the HTTP
  server, and `label-anything-ts` on the TypeScript engine.
* [How it works](https://fabian-beck.github.io/label-anything/playground/explain.html):
  step through a real solve, decision by decision.
