# C and Go

The C ABI of `liblabelanything`, and its use from Go. To build it and make a first call,
see [Get started: C and Go](../getting-started/c-go.md). The examples of this page continue its
programs.

## Functions

| Function | |
|---|---|
| `la_place_json(problem, rgba, width, height, &result)` | solves; `rgba` may be `NULL`. `*result` is the result JSON, or a JSON array of `{pointer, code, message}` |
| `la_validate_json(problem, &report)` | validates: `{valid, errors, warnings}` |
| `la_render_svg(problem, result, &svg)` | draws the [debug overlay](../tutorials/debugging.md); `*svg` is the SVG, or the errors as above. After a solve with `rgba` the problem needs a `canvas` |
| `la_version()` | a static string, e.g. `"0.1.0"` |
| `la_free(s)` | releases a string returned through an out parameter, exactly once (`NULL` is a no-op) |

| Return code | |
|---|---|
| `LA_OK` (0) | success |
| `LA_INVALID` (1) | the problem is invalid |
| `LA_ERROR` (2) | any other failure |

Relative file paths in the JSON (`obstacles.svg.path`, a raster `source`, a font `file`)
resolve against the process's working directory. The library reads every file that a
problem names: [check a problem from a stranger](gh:SECURITY.md#what-a-host-has-to-do)
before you solve it.

The overlay of a problem and its result, before `la_free(result)`:

```c
--8<-- "examples/tutorials/c/basics.c:render"
```

The errors of an invalid problem:

```c
--8<-- "examples/tutorials/c/basics.c:validate"
```

## Linking

`-llabelanything` links the shared library, which the loader must find at startup. Use
`LD_LIBRARY_PATH`, or set a run path at link time: `-Wl,-rpath,$PWD/rust/target/release`.

To link the static library instead, name the archive and the system libraries it needs
(Linux):

```sh
cc -std=c99 main.c -Irust/crates/la-capi/include rust/target/release/liblabelanything.a \
   -lm -lpthread -ldl -o main
# the system libraries for another platform:
cargo rustc --release --manifest-path rust/Cargo.toml -p label-anything-capi \
      --crate-type staticlib -- --print native-static-libs
```

Next to another Rust static library, linking can fail with `multiple definition of …`: it
does when that library was built with link-time optimization. Link the shared library then.

## Threads

All functions can be called from several threads at once, without locking. A returned
string may be released on any thread. Each solve runs its data-parallel phases on a worker
pool; `RAYON_NUM_THREADS` sets its size. Results do not depend on it, unless the
wall-clock guard stops a solve (`stats.time_guard_hit`).

A process forked after a solve has no such pool: it solves on the calling thread, with the
same results. So does a process that cannot start threads. Do not fork while another thread
runs one of the process's first solves, or the child can wait for ever.

Call the library in the default floating-point environment: rounding to nearest, without
traps. Another rounding mode changes the results, those of later solves too, and a trap can
end the process.

## Raster pixels

Raster pixels (`width × height × 4` bytes) replace the image of the problem's first
`obstacles.raster` entry. That entry's options (`mode`, `scale`, `class`, …) still apply.

* The entry needs a `source` to be valid. With pixels passed, the source is not read. With
  `rgba` `NULL`, it is read as a file path.
* Without such an entry, the pixels get the default options.
* Without a `canvas`, the canvas is the image size.

```c
--8<-- "examples/tutorials/c/basics.c:pixels"
```

From Go, pass a `[]byte` as `(*C.uint8_t)(unsafe.Pointer(&pix[0]))`. C may read Go memory
that contains no Go pointers, for the duration of the call.

## Go

With the wrapper of the [quick start](../getting-started/c-go.md#go), an invalid problem
is an `*Error` with the code `LA_INVALID` and every error:

```go
--8<-- "examples/tutorials/go/basics/main.go:invalid"
```

In your own module, shorten the `#cgo` lines to `#cgo LDFLAGS: -llabelanything`. Then pass
the paths through the environment, or write absolute paths into those lines:

```sh
LA=$HOME/label-anything                  # the repository, with the library built
export CGO_CFLAGS="-I$LA/rust/crates/la-capi/include"
export CGO_LDFLAGS="-L$LA/rust/target/release"
go build -o myapp .
LD_LIBRARY_PATH=$LA/rust/target/release ./myapp
```

## Other languages

PHP's `FFI::cdef` and LuaJIT's `ffi.cdef` take C declarations, but neither preprocessor
lines nor the `extern "C"` of the header. Pass them these instead:

```c
int32_t la_place_json(const char *problem, const uint8_t *rgba, uint32_t width, uint32_t height, char **result);
int32_t la_validate_json(const char *problem, char **report);
int32_t la_render_svg(const char *problem, const char *result, char **svg);
void la_free(char *s);
```

## The header

??? abstract "The header `label_anything.h`"

    ```c
    --8<-- "rust/crates/la-capi/include/label_anything.h"
    ```
