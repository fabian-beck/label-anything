/* Label Anything from C: place two labels and print the result. Options, raster pixels and
 * the debug overlay: examples/tutorials/c/basics.c; linking and threads:
 * docs/reference/c-go.md.
 *
 *   cargo build --release -p label-anything-capi --manifest-path rust/Cargo.toml
 *   cc examples/c/main.c -Irust/crates/la-capi/include \
 *      rust/target/release/liblabelanything.a -lm -lpthread -ldl -o /tmp/la-c
 *   /tmp/la-c
 */
#include <stdio.h>
#include <stdlib.h>
#include "label_anything.h"

int main(void) {
    const char *problem =
        "{\"canvas\":{\"width\":400,\"height\":300},\"items\":["
        "{\"id\":\"a\",\"anchor\":{\"type\":\"point\",\"x\":120,\"y\":80},\"label\":{\"type\":\"text\",\"text\":\"Alpha\"}},"
        "{\"id\":\"b\",\"anchor\":{\"type\":\"point\",\"x\":126,\"y\":84},\"label\":{\"type\":\"text\",\"text\":\"Beta\"}}]}";
    char *result = NULL;
    int rc = la_place_json(problem, NULL, &result);
    printf("label-anything %s, rc=%d\n%s\n", la_version(), rc, result);
    la_free(result);
    if (rc != LA_OK) {
        return 1;
    }
    char *report = NULL;
    rc = la_validate_json("{\"items\":[{\"anchor\":{\"type\":\"point\",\"x\":1}}]}", &report);
    printf("validate rc=%d %s\n", rc, report);
    la_free(report);
    return rc == LA_INVALID ? 0 : 1; /* the problem above lacks y and a label */
}
