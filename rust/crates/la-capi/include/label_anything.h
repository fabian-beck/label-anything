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

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define LA_OK 0
#define LA_INVALID 1
#define LA_ERROR 2

/* Solve `problem` (JSON, problem.v1). If `rgba` is not NULL (and `width`, `height` > 0)
 * it is the raster background (row-major RGBA8, `width` x `height`, straight alpha): it
 * replaces the image of the problem's first obstacles.raster object, which supplies the
 * options (mode, class, scale, ...) and whose required `source` is then not read (any
 * string, e.g. "host"). Without such an object the pixels get the default options. The
 * pixels are copied during the call; no pointer to them is kept. The result JSON
 * (result.v1) is written to *result. */
int32_t la_place_json(const char *problem, const uint8_t *rgba, uint32_t width, uint32_t height, char **result);

/* Validate `problem`; writes the report JSON ({valid, errors, warnings}) to *report.
 * Returns LA_OK when valid, LA_INVALID otherwise (LA_ERROR, with the JSON array of one
 * error, only for a failure inside the library). */
int32_t la_validate_json(const char *problem, char **report);

/* Render the debug SVG overlay of a problem and a result. On LA_OK *svg holds the SVG;
 * otherwise the JSON array of errors, as from la_place_json (an invalid problem, an SVG
 * background that cannot be read). The overlay shows no raster background and needs no
 * pixels, but a problem without a `canvas` takes the size of its first raster: give a
 * `canvas` when you pass pixels to la_place_json. */
int32_t la_render_svg(const char *problem, const char *result, char **svg);

/* Library version, e.g. "0.1.0" (static string, do not free). */
const char *la_version(void);

/* Release a string returned by this library. Passing NULL is a no-op. */
void la_free(char *s);

#ifdef __cplusplus
}
#endif

#endif /* LABEL_ANYTHING_H */
