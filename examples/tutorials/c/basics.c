/* Getting started with C (docs/getting-started/c-go.md, docs/reference/c-go.md): place, validate, options,
 * raster pixels and the debug overlay through the C ABI (label_anything.h).
 *
 *   cc -std=c99 examples/tutorials/c/basics.c -Irust/crates/la-capi/include \
 *      rust/target/release/liblabelanything.a -lm -lpthread -ldl -o basics
 *   ./basics
 */
#include <string.h>

#define CHECK(cond) do { if (!(cond)) { fprintf(stderr, "check failed: %s\n", #cond); return 1; } } while (0)

/* --8<-- [start:program] */
#include <stdio.h>
#include "label_anything.h"

int main(void) {
    const char *problem =
        "{\"canvas\": {\"width\": 400, \"height\": 300}, \"items\": ["
        "{\"id\": \"a\","
        " \"anchor\": {\"type\": \"point\", \"x\": 120, \"y\": 80},"
        " \"label\": {\"type\": \"text\", \"text\": \"Alpha\"}},"
        "{\"id\": \"b\","
        " \"anchor\": {\"type\": \"point\", \"x\": 126, \"y\": 84},"
        " \"label\": {\"type\": \"text\", \"text\": \"Beta\"}}]}";
    char *result = NULL;
    int rc = la_place_json(problem, NULL, &result);
    if (rc == LA_OK) {
        printf("%s\n", result);
    } else {
        fprintf(stderr, "rc=%d: %s\n", rc, result);    /* the errors */
    }
    la_free(result);
    /* --8<-- [end:program] */
    CHECK(rc == LA_OK);

    /* --8<-- [start:options] */
    la_options options = LA_OPTIONS_INIT;
    options.flags = LA_NO_FILES;    /* a problem that needs a file is invalid */
    options.timeout_ms = 2000;
    rc = la_place_json(problem, &options, &result);
    /* --8<-- [end:options] */
    CHECK(rc == LA_OK && strstr(result, "\"hard_violations\":0") != NULL);
    CHECK(strcmp(la_version(), LA_VERSION) == 0);

    /* --8<-- [start:render] */
    char *svg = NULL;
    if (la_render_svg(problem, result, NULL, &svg) == LA_OK) {
        puts(svg);
    }
    la_free(svg);
    la_free(result);
    /* --8<-- [end:render] */

    /* --8<-- [start:validate] */
    char *report = NULL;
    rc = la_validate_json(
        "{\"items\": [{\"anchor\": {\"type\": \"point\", \"x\": 1}}]}", &report);
    printf("rc=%d %s\n", rc, report);    /* rc=1 {"valid":false,"errors":[...]} */
    la_free(report);
    /* --8<-- [end:validate] */
    CHECK(rc == LA_INVALID);

    /* --8<-- [start:pixels] */
    enum { W = 400, H = 300 };
    static uint8_t rgba[W * H * 4];
    for (int i = 0; i < W * H; i++) {    /* a dark vertical band */
        uint8_t v = (i % W >= 180 && i % W < 220) ? 30 : 250;
        rgba[4 * i] = rgba[4 * i + 1] = rgba[4 * i + 2] = v;
        rgba[4 * i + 3] = 255;
    }
    const char *over_pixels =
        "{\"obstacles\": {\"raster\": {\"source\": \"host\", \"mode\": \"ink\"}},"
        " \"avoid\": {\"label\": {\"ink\": \"hard\"}}, \"items\": [{\"id\": \"p\","
        " \"anchor\": {\"type\": \"point\", \"x\": 200, \"y\": 150},"
        " \"label\": {\"type\": \"text\", \"text\": \"Next to the band\"}}]}";
    la_options background = LA_OPTIONS_INIT;
    background.pixels = rgba;
    background.pixels_size = sizeof rgba;
    background.width = W;
    background.height = H;
    rc = la_place_json(over_pixels, &background, &result);
    /* --8<-- [end:pixels] */
    CHECK(rc == LA_OK && strstr(result, "\"placed\":true") != NULL);
    printf("%s\nlabel-anything %s: ok\n", result, la_version());
    la_free(result);
    return 0;
}
