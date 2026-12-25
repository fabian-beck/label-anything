# C and Go

The functions of `liblabelanything` and their use from Go. To build it and make a first call,
see [Get started](../getting-started/c-go.md).

## Functions {#the-header}

The header is
[`label_anything.h`](gh:rust/crates/la-capi/include/label_anything.h). All strings are UTF-8.

| Function | Use |
|---|---|
| `la_place_json(problem, rgba, width, height, &result)` | solves a problem. `rgba` is `NULL`, or the [pixels](#raster-pixels) of a background. |
| `la_validate_json(problem, &report)` | checks a problem and returns `{valid, errors, warnings}` |
| `la_render_svg(problem, result, &svg)` | draws the [debug overlay](../tutorials/debugging.md#the-debug-overlay). After a solve with `rgba`, the problem needs a `canvas`. |
| `la_version()` | returns the version, such as `"0.1.0"` |
| `la_free(s)` | frees a string that a function wrote to its last argument |

The first three return a code:

| Code | Meaning |
|---|---|
| `LA_OK` (0) | success |
| `LA_INVALID` (1) | the problem is invalid; the output is a JSON array of `{pointer, code, message}` ([codes](errors.md)), or the report |
| `LA_ERROR` (2) | another failure; the output is an array with one such object |

```c
--8<-- "examples/tutorials/c/basics.c:validate"
```

```c
--8<-- "examples/tutorials/c/basics.c:render"
```

Relative file paths in a problem start at the working directory of the process. The library
reads every file that a problem names, so
[check the problems of strangers](gh:SECURITY.md#what-a-host-has-to-do) before you solve them.

## Linking

`-llabelanything` links the shared library, which the program must find when it starts: set
`LD_LIBRARY_PATH`, or its path when you link, `-Wl,-rpath,$PWD/rust/target/release`.

For the static library, name the archive and the system libraries it needs, here for Linux:

```sh
cc -std=c99 main.c -Irust/crates/la-capi/include \
    rust/target/release/liblabelanything.a -lm -lpthread -ldl -o main
```

This lists the system libraries for another platform:

```sh
cargo rustc --release --manifest-path rust/Cargo.toml -p label-anything-capi \
    --crate-type staticlib -- --print native-static-libs
```

If linking fails with `multiple definition of …` next to another static library written in
Rust, link the shared library.

## Threads

All functions may be called from several threads at once, and any thread may free a string.
A solve uses several threads itself; `RAYON_NUM_THREADS` sets how many. The result does not
depend on it. A process forked after a solve uses one thread. Do not fork while another
thread runs the first solve: the child could wait forever.

Call the library in the default floating-point environment, with rounding to nearest and
without traps. Another rounding mode changes the results, and a trap can end the process.

## Raster pixels

Pixels are RGBA, 4 bytes per pixel, row by row, alpha not premultiplied. They are only read
during the call. They replace the image of the first entry in `obstacles.raster`. Its other
options, such as `mode`, still apply; its `source` is required but not read. Without such an
entry, the default options apply. Without a `canvas`, the canvas has the size of the image.

```c
--8<-- "examples/tutorials/c/basics.c:pixels"
```

In Go, pass a `[]byte` as `(*C.uint8_t)(unsafe.Pointer(&pix[0]))`.

## Go

With the wrapper of [Get started](../getting-started/c-go.md#go), an invalid problem gives an
`*Error` with every error:

```go
--8<-- "examples/tutorials/go/basics/main.go:invalid"
```

In a module of your own, shorten the `#cgo` lines to `#cgo LDFLAGS: -llabelanything` and pass
the paths in the environment:

```sh
LA=$HOME/label-anything    # the repository, with the library built
export CGO_CFLAGS="-I$LA/rust/crates/la-capi/include"
export CGO_LDFLAGS="-L$LA/rust/target/release"
go build -o myapp .
LD_LIBRARY_PATH=$LA/rust/target/release ./myapp
```

## Other languages

PHP's `FFI::cdef` and LuaJIT's `ffi.cdef` read neither the preprocessor lines nor the
`extern "C"` of the header. Pass them the declarations:

```c
int32_t la_place_json(const char *problem, const uint8_t *rgba,
                      uint32_t width, uint32_t height, char **result);
int32_t la_validate_json(const char *problem, char **report);
int32_t la_render_svg(const char *problem, const char *result, char **svg);
void la_free(char *s);
```
