# label-anything-capi

> **Experimental:** Label Anything is under active development. The problem format, the
> APIs and the placements can change without deprecation.

The C library of [Label Anything](https://fabian-beck.github.io/label-anything/), a
label placement engine for charts, maps and diagrams. A call takes the problem as JSON
text, optionally with a background image as raw RGBA pixels, and returns the result as
JSON text.

```c
#include "label_anything.h"

char *result = NULL;
int32_t rc = la_place_json(problem_json, NULL, 0, 0, &result); /* LA_OK, LA_INVALID, LA_ERROR */
puts(result);    /* the result, or a JSON array of errors */
la_free(result);
```

This builds the shared and the static library; the header is `include/label_anything.h`:

```sh
# target/release/liblabelanything.{so,dylib,a}, labelanything.dll on Windows
cargo build --release -p label-anything-capi
```

How to use it: [Get started with C and Go](https://fabian-beck.github.io/label-anything/getting-started/c-go/).
All functions: [reference](https://fabian-beck.github.io/label-anything/reference/c-go/).
The feature `jni` adds the entry points of the Java package.

MIT License. The library embeds the metrics of a subset of Noto Sans (SIL Open Font License
1.1) through `label-anything-text`.
