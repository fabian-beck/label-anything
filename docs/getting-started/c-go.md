# C and Go

`liblabelanything` exposes the Rust engine through a small C ABI: JSON text in, JSON text
out, and raster pixels by pointer. Any language with a C foreign function interface can
use it. This page shows C and Go (cgo); PHP and LuaJIT cannot read the header and take
[its declarations](../reference/c-go.md#other-languages).

## Build

From the root of a clone of the repository (Rust ≥ 1.88):

```sh
cargo build --release --manifest-path rust/Cargo.toml -p label-anything-capi
# rust/target/release/liblabelanything.{so,dylib} (and .a), labelanything.dll on Windows
cc -std=c99 main.c -Irust/crates/la-capi/include -Lrust/target/release -llabelanything -o main
LD_LIBRARY_PATH=rust/target/release ./main      # macOS: DYLD_LIBRARY_PATH
```

The loader must find the shared library at startup, here through `LD_LIBRARY_PATH`.
[Linking](../reference/c-go.md#linking) covers run paths and the static library.

## C

This is `main.c`:

```c
--8<-- "examples/tutorials/c/basics.c:program"
    return rc;
}
```

`la_place_json` returns `LA_OK` and the result JSON, or an error code and a JSON array of
the errors. Release every string it returns with `la_free`, exactly once.

## Go

This program is one file, [`main.go`](gh:examples/tutorials/go/basics/main.go), shown in three
parts. The `#cgo` lines point to the header and the library in this repository; `${SRCDIR}` is
the Go file's directory.

```go
--8<-- "examples/tutorials/go/basics/main.go:cgo"
```

A small typed wrapper:

```go
--8<-- "examples/tutorials/go/basics/main.go:wrapper"
```

An omitted label has `placed: false`, a `reason` and no `box`:

```go
--8<-- "examples/tutorials/go/basics/main.go:use"
}
```

Build and run (cgo needs a C compiler):

```sh
cd examples/tutorials/go
go build -o la-basics ./basics
LD_LIBRARY_PATH=../../../rust/target/release ./la-basics      # macOS: DYLD_LIBRARY_PATH
```

## What comes back

The result has one placement per item, in input order. A placed label has a `box` (canvas
pixels, origin top left, y down) and, at a distance from its anchor, a `leader`
([the result format](../reference/result.md)).

## Next

* [Label your outliers in 5 lines](../tutorials/outliers.md), then the other
  [tutorials](../tutorials/index.md).
* [The C API](../reference/c-go.md): every function, linking, threads, raster pixels,
  your own Go module and the header.
* [How it works](https://fabian-beck.github.io/label-anything/playground/explain.html):
  step through a real solve, decision by decision.
