# C and Go

The functions of `liblabelanything` and their use from Go. To build it and make a first call,
see [Get started](../getting-started/c-go.md).

## Functions {#the-header}

The header is
[`label_anything.h`](gh:rust/crates/la-capi/include/label_anything.h). All strings are UTF-8.

| Function | Use |
|---|---|
| `la_place_json(problem, options, &result)` | solves a problem. `options` is `NULL`, or [these](#options). |
| `la_validate_json(problem, &report)` | checks a problem and returns `{valid, errors, warnings}` |
| `la_render_svg(problem, result, options, &svg)` | draws the [debug overlay](../tutorials/debugging.md#the-debug-overlay); `options` are those of the solve |
| `la_version()` | returns the version, such as `"0.1.0"`; the version of the header is `LA_VERSION` |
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

## Options

`LA_OPTIONS_INIT` sets `size`, which the library checks, and turns everything else off:

```c
--8<-- "examples/tutorials/c/basics.c:options"
```

| Option | Use |
|---|---|
| `LA_NO_FILES` in `flags` | reads no files; a problem that needs one is invalid. Set it for [problems of strangers](gh:SECURITY.md#what-a-host-has-to-do). Without it, relative paths start at the working directory of the process. |
| `LA_NO_CLOCK` in `flags` | solves without the [time limits](placement.md#the-time-budget) of the engine, so that the result does not depend on how busy the machine is |
| `timeout_ms` | ends the solve after this time |
| `cancel` | points to an `int32_t` that another thread sets to 1 to end the solve. Write it atomically, such as with `atomic_store` or `std::atomic<int32_t>`. |
| `pixels`, `pixels_size`, `width`, `height`, `stride`, and `LA_BGRA` in `flags` | the [pixels](#raster-pixels) of a background |

A solve that ends early returns `LA_OK` and a valid result with `stats.cancelled`, perhaps
with fewer labels. It does not end at once: the engine looks at the clock and at `cancel`
between its steps, but not while it reads the problem and its backgrounds. A large problem can
take much longer than a short `timeout_ms`.

## Linking

The static library makes the program independent of other files. `-lm -lpthread -ldl` are the
system libraries it needs on Linux; this lists them for another platform:

```sh
cargo rustc --release --manifest-path rust/Cargo.toml -p label-anything-capi \
    --crate-type staticlib -- --print native-static-libs
```

If linking fails with `multiple definition of …` next to another static library written in
Rust, link the shared library. It is `liblabelanything.so` (Linux), `liblabelanything.dylib`
(macOS) or `labelanything.dll` (Windows), and the program must find it when it starts. On
Linux, the program looks for a name with the version, so that it cannot load a version that it
was not built for:

```sh
cc -std=c99 main.c -Irust/crates/la-capi/include \
    -Lrust/target/release -llabelanything -o main
ln -s liblabelanything.so rust/target/release/liblabelanything.so.0.1.0    # Linux
LD_LIBRARY_PATH=rust/target/release ./main    # macOS: DYLD_LIBRARY_PATH
```

`-Wl,-rpath,$PWD/rust/target/release` when you link makes `LD_LIBRARY_PATH` unnecessary.

## Threads

All functions may be called from several threads at once, and any thread may free a string.
A solve uses several threads itself; `RAYON_NUM_THREADS` sets how many. The result does not
depend on it. A process forked after a solve uses one thread. Do not fork while another
thread runs the first solve: the child could wait forever.

Call the library in the default floating-point environment, with rounding to nearest and
without traps. Another rounding mode changes the results, and a trap can end the process.

## Raster pixels

Pixels are RGBA, or BGRA with `LA_BGRA`: 4 bytes per pixel, row by row from the top, alpha not
premultiplied. If the rows have gaps between them, `stride` is the number of bytes from one row
to the next. The pixels are only read during the call. They replace the image of the first
entry in `obstacles.raster`. Its other options, such as `mode`, still apply; its `source` is
required but not read. Without such an entry, the default options apply. Without a `canvas`,
the canvas has the size of the image.

```c
--8<-- "examples/tutorials/c/basics.c:pixels"
```

Go memory that a C struct points to has to be pinned. For an `image.NRGBA`:

```go
--8<-- "examples/tutorials/go/basics/main.go:pixels"
```

## Go

With the wrapper of [Get started](../getting-started/c-go.md#go), an invalid problem gives an
`*Error` with every error:

```go
--8<-- "examples/tutorials/go/basics/main.go:invalid"
```

In a module of your own, leave out the `#cgo` lines and pass the paths in the environment:

```sh
LA=$HOME/label-anything    # the repository, with the library built
export CGO_CFLAGS="-I$LA/rust/crates/la-capi/include"
export CGO_LDFLAGS="$LA/rust/target/release/liblabelanything.a -lm -lpthread -ldl"
go build -o myapp .
```

## Other languages

PHP's `FFI::cdef` and LuaJIT's `ffi.cdef` read neither the preprocessor lines nor the
`extern "C"` of the header. Pass them the declarations:

```c
typedef struct la_options {
    size_t size;
    const uint8_t *pixels;
    size_t pixels_size;
    uint32_t width;
    uint32_t height;
    size_t stride;
    uint32_t flags;
    uint32_t timeout_ms;
    const int32_t *cancel;
} la_options;
int32_t la_place_json(const char *problem, const la_options *options, char **result);
int32_t la_validate_json(const char *problem, char **report);
int32_t la_render_svg(const char *problem, const char *result, const la_options *options, char **svg);
void la_free(char *s);
```

Set `size` to the size of the struct, such as `FFI::sizeof($options)`. The flags are 1
(`LA_NO_FILES`), 2 (`LA_NO_CLOCK`) and 4 (`LA_BGRA`).
