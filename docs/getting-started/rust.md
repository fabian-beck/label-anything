# Rust

The crate `label-anything` is the engine itself; the other packages are bindings to it. It
takes a problem as a `serde_json::Value` or as JSON text, and returns the result the same
way, in the [problem](../reference/problem.md) and [result](../reference/result.md) formats
of every other language.

## Install

The crate is not on crates.io yet. Depend on a clone of the repository (Rust ≥ 1.88):

```toml
[dependencies]
label-anything = { path = "../label-anything/rust/crates/label-anything" }
serde_json = "1"
```

Once it is published, `label-anything = "0.1.0"` will do.

| Feature | Default | |
|---|---|---|
| `parallel` | on | data-parallel phases on all cores (rayon); results do not depend on the number of threads |
| `decode` | on | PNG, JPEG and WebP raster backgrounds; raw RGBA works without it |
| `woff2` | off | WOFF2 fonts in `font.file`; TrueType and OpenType always work |

## Place labels

This is `src/main.rs`:

```rust
--8<-- "rust/crates/label-anything/examples/getting_started.rs:place"
}
```

`place` validates the problem and solves it. The result has one placement per item, in
input order. `place_json(&str)` does the same on JSON text and returns JSON text; its error
is a JSON array of the errors.

The other examples of this page continue `main`. The clone has them all in one program,
[`examples/getting_started.rs`](gh:rust/crates/label-anything/examples/getting_started.rs):

```sh
cargo run --manifest-path rust/Cargo.toml -p label-anything --example getting_started
```

## Invalid problems

An invalid problem is a `PlaceError` with every error: the JSON pointer of the value, a
[code](../reference/errors.md) and a message. `PlaceError` implements `std::error::Error`,
so `?` works. `validate` returns the same errors without solving, and the warnings.

```rust
--8<-- "rust/crates/label-anything/examples/getting_started.rs:invalid"
```

## Files, the debug overlay and your own environment

`place` reads the files a problem names (backgrounds, fonts) relative to the working
directory. `place_with` takes the environment of the solve instead:
`NativeEnv::with_base_dir` resolves relative paths against another directory, and
`NativeEnv::without_files` reads no files, for problems from an untrusted source.
`render_svg` draws the [debug overlay](../tutorials/debugging.md).

```rust
--8<-- "rust/crates/label-anything/examples/getting_started.rs:render"
```

The trait `Env` is everything the engine asks its host: files, the clock, text
measurement, priorities, extra costs, progress and cancellation. Every method has a
default, so an environment implements only what it changes. For `extra_cost`,
`has_cost_callback` has to return `true`: candidates are then evaluated one after the other
on the calling thread. Here text is measured as the host will draw it:

```rust
--8<-- "rust/crates/label-anything/examples/getting_started.rs:env"
```

## Next

* [Label your outliers in 5 lines](../tutorials/outliers.md), then the other
  [tutorials](../tutorials/index.md).
* [How it works](https://fabian-beck.github.io/label-anything/playground/explain.html):
  step through a real solve, decision by decision.
