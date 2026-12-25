/*
 * Label Anything — C ABI (label placement engine).
 * MIT License. https://github.com/fabian-beck/label-anything
 *
 * All strings are UTF-8 and NUL-terminated. Every string returned through an out
 * parameter is owned by the library and must be released with la_free(). An out
 * parameter may be NULL: nothing is written then.
 *
 * Return codes: LA_OK (0) success; LA_INVALID (1) the problem is invalid — *result holds a
 * JSON array of {pointer, code, message}; LA_ERROR (2) other failure — *result holds a
 * JSON array with one error object.
 *
 * Threads: every function may be called from several threads at once. Calls share no
 * mutable state, and a returned string may be released on any thread.
 */
#ifndef LABEL_ANYTHING_H
#define LABEL_ANYTHING_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define LA_OK 0
#define LA_INVALID 1
#define LA_ERROR 2

/* The version of this header; la_version() returns that of the library. */
#define LA_VERSION "0.1.0"

/* Flags of la_options. */
#define LA_NO_FILES 1 /* read no files: a problem that needs one is invalid */
#define LA_NO_CLOCK 2 /* no time guard, which a slow machine can hit; the runtimes in the result are 0 */
#define LA_BGRA 4     /* the pixels are BGRA, not RGBA */

/* Options. `la_options options = LA_OPTIONS_INIT;` turns all of them off. The library reads
 * them, the pixels and *cancel only during a call. */
typedef struct la_options {
    size_t size;           /* sizeof(la_options) */
    const uint8_t *pixels; /* a raster background: rows from the top, 4 bytes per pixel, straight alpha */
    size_t pixels_size;    /* the bytes at `pixels` */
    uint32_t width;        /* of the background, in pixels */
    uint32_t height;
    size_t stride;         /* the bytes from one row to the next, or 0 for 4 * width */
    uint32_t flags;        /* LA_NO_FILES | LA_NO_CLOCK | LA_BGRA */
    uint32_t timeout_ms;   /* stop the solve after this time, or 0 */
    const int32_t *cancel; /* stop the solve once another thread sets this to 1, or NULL */
} la_options;
#define LA_OPTIONS_INIT {sizeof(la_options), NULL, 0, 0, 0, 0, 0, 0, NULL}

/* Solve `problem` (JSON, problem.v1) and write the result (JSON, result.v1) to *result.
 * `options` may be NULL.
 *
 * Pixels replace the image of the problem's first obstacles.raster object, which supplies
 * the options (mode, class, scale, ...) and whose required `source` is then not read (any
 * string, e.g. "host"). Without such an object the pixels get the default options.
 *
 * A stopped solve returns LA_OK and a valid result, with `stats.cancelled` and perhaps fewer
 * labels. It does not stop at once: the engine looks at *cancel and the clock between its
 * steps, and not while it reads the problem and the background. */
int32_t la_place_json(const char *problem, const la_options *options, char **result);

/* Validate `problem`; writes the report JSON ({valid, errors, warnings}) to *report.
 * Returns LA_OK when valid, LA_INVALID otherwise (LA_ERROR, with the JSON array of one
 * error, only for a failure inside the library). */
int32_t la_validate_json(const char *problem, char **report);

/* Render the debug SVG overlay of a problem and a result. On LA_OK *svg holds the SVG;
 * otherwise the JSON array of errors, as from la_place_json (an invalid problem, an SVG
 * background that cannot be read). Pass the `options` of the solve, or NULL: LA_NO_FILES
 * counts here, too, and pixels are the size of a problem without a `canvas`. The overlay
 * shows no raster background. */
int32_t la_render_svg(const char *problem, const char *result, const la_options *options, char **svg);

/* Library version, e.g. "0.1.0" (static string, do not free). */
const char *la_version(void);

/* Release a string returned by this library. Passing NULL is a no-op. */
void la_free(char *s);

#ifdef __cplusplus
}
#endif

#endif /* LABEL_ANYTHING_H */
