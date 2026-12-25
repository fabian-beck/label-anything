# C and Go

`liblabelanything` is the engine as a C library: JSON text in, JSON text out. Any language
that can call C can use it. This page shows C and Go (cgo). PHP and LuaJIT cannot read the
header; they take [its declarations](../reference/c-go.md#other-languages).

## Build

In a clone of the repository (Rust ≥ 1.88):

```sh
cargo build --release --manifest-path rust/Cargo.toml -p label-anything-capi
cc -std=c99 main.c -Irust/crates/la-capi/include \
    -Lrust/target/release -llabelanything -o main
LD_LIBRARY_PATH=rust/target/release ./main    # macOS: DYLD_LIBRARY_PATH
```

The library is in `rust/target/release`: `liblabelanything.so` (Linux), `.dylib` (macOS)
or `labelanything.dll` (Windows), and a static one.
[Linking](../reference/c-go.md#linking) says how a program finds it without
`LD_LIBRARY_PATH`.

## C

This is `main.c`:

```c
--8<-- "examples/tutorials/c/basics.c:program"
    return rc;
}
```

`la_place_json` returns `LA_OK` and the result, or an error code and a JSON array of the
errors. Free every string it returns with `la_free`.

## Go

The program is one file, [`main.go`](gh:examples/tutorials/go/basics/main.go), shown in three
parts. The `#cgo` lines point to the header and the library; `${SRCDIR}` is the directory
of the Go file.

```go
--8<-- "examples/tutorials/go/basics/main.go:cgo"
```

A small wrapper turns Go values into JSON and back:

```go
--8<-- "examples/tutorials/go/basics/main.go:wrapper"
```

```go
--8<-- "examples/tutorials/go/basics/main.go:use"
}
```

Build and run it (cgo needs a C compiler):

```sh
cd examples/tutorials/go
go build -o la-basics ./basics
LD_LIBRARY_PATH=../../../rust/target/release ./la-basics
```

## What comes back

The result has one placement per item, in input order. A placed label has a `box` in
canvas pixels (origin top left, y down) and, at a distance from its anchor, a `leader`.
An omitted label has a `reason` instead ([the result format](../reference/result.md)).

## Next

* [Tutorials](../tutorials/index.md), starting with
  [the outliers of a chart](../tutorials/outliers.md).
* [The C API](../reference/c-go.md): every function, linking, threads, raster pixels and
  your own Go module.
