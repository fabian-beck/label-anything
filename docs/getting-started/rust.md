# Rust

The crate `label-anything` is the engine itself. It takes a [problem](../reference/problem.md)
as a `serde_json::Value` and returns the [result](../reference/result.md) as one.

## Install

The crate is not on crates.io yet. Depend on a clone of the repository (Rust ≥ 1.88):

```toml
[dependencies]
label-anything = { path = "../label-anything/rust/crates/label-anything" }
serde_json = "1"
```

Once it is published, `label-anything = "0.1.0"` will do. Its features, all on by default
but `woff2`:

| Feature | What it adds |
|---|---|
| `parallel` | solves on all cores; the result does not depend on their number |
| `decode` | reads PNG, JPEG and WebP backgrounds; raw pixels work without it |
| `woff2` | reads WOFF2 font files; TrueType and OpenType work without it |

## Place labels

This is `src/main.rs`:

```rust
--8<-- "rust/crates/label-anything/examples/getting_started.rs:place"
}
```

The result has one placement per item, in input order. `place_json` does the same from
JSON text to JSON text.

The other examples of this page continue `main`. The clone has them all in one program:

```sh
cargo run --manifest-path rust/Cargo.toml \
    -p label-anything --example getting_started
```

## Invalid problems

An invalid problem is a `PlaceError` that lists every error: the JSON pointer of the
value, a [code](../reference/errors.md) and a message. `validate` returns the same list,
with warnings, without solving.

```rust
--8<-- "rust/crates/label-anything/examples/getting_started.rs:invalid"
```

## Files and other services

`place` reads the files a problem names (backgrounds, fonts) relative to the working
directory. `place_with` takes an environment, here one with another base directory. For
problems from an untrusted source, `NativeEnv::without_files` reads no files. `render_svg`
draws the [debug overlay](../tutorials/debugging.md).

```rust
--8<-- "rust/crates/label-anything/examples/getting_started.rs:render"
```

The trait `Env` is everything the engine asks of its host: files, the clock, text
measurement, a priority and a cost per candidate, progress and cancellation. Every method
has a default. For `extra_cost`, `has_cost_callback` has to return `true`. This environment
measures text as the host will draw it:

```rust
--8<-- "rust/crates/label-anything/examples/getting_started.rs:env"
```

## Next

* [Tutorials](../tutorials/index.md): typical tasks as JSON problems.
