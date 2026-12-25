# Java

The API of `io.github.fabianbeck.labelanything`. To install it and make a first call, see
[Get started](../getting-started/java.md).

## The builder

`LabelProblem.builder()` has methods for the fields of the [problem](problem.md)
([example](../getting-started/java.md#place-labels)). Lengths are numbers in px, or strings
with a unit such as `"0.5em"`.

| Methods | Field |
|---|---|
| `canvas(w, h)`, `canvasPadding`, `allowOutside`, `overscan`, `region`, `canvasBackground` | `canvas` |
| `yAxisUp()`, `transform(a, b, c, d, e, f)`, `preset` | `y_axis`, `transform`, `preset` |
| `font`, `fontSize`, `labelPadding`, `margin`, `defaultMark`, `wrap`, `align` | `defaults` |
| `textShaping` | `text.shaping` |
| `item(id, x, y, label)`, `area(id, polygon, label)`, `line(id, points, label)`, `item(Item)`, `items(…)` | `items` |
| `backgroundRaster(path, mode)`, `backgroundSvg(path)` or its markup, `backgroundPixels(…)`, `background(Raster or Svg)`, `vector(VectorLayer)` | `obstacles` |
| `avoid(Avoid.label().hard("rivers").weight("ink", 0.5), Avoid.leader()…)` | `avoid` |
| `placement`, such as `Placement.models(Model.ADJACENT).offset(3)` | `placement` |
| `leaders`, such as `Leaders.angles(0, 90, 180, 270).anchorGap(2)` | `leaders` |
| `priority`, `tier(where, tier)`, `omission`, `coverage(by, n)`, `ties`, `maxLabels`, `fontClasses` | `priority` |
| `timeBudgetMs`, `effort`, `gridCell` | `solver` |
| `degrade(Degrade.WRAP, Degrade.shrink(0.85), …)`, `minFontSize` | `degrade`, `degrade_options` |
| `weights`, such as `Weights.defaults().position(1)` | `weights` |
| `warmStart(result)`, `warmStart(result, true)` to pin its labels | `warm_start` |
| `include(Include.EXPLANATIONS)`, `debugSvg(true)` | `output` |
| `option("placement.offset", 3)` | any field, by its path |

The objects they take are immutable: each call returns a new one.

| Object | Made with |
|---|---|
| `Item` | `point(id, x, y)`, `area(id, polygon)`, `line(id, points)`; then `label`, `mark`, `attr`, `priority`, `tier`, `required`, `group`, `keepWith`, `region`, `svgId`, `placement` |
| `Label` | `text("…")` with `alternatives`, `wrap`, `font`, `align`; `icon(w, h)`, `box(w, h)`; `composite(parts…)` with `row()` or `column()` |
| `Mark` | `circle(r)`, `ellipse(rx, ry)`, `rect(w, h)`, `polygon(points)`, `path(d)`, `icon(w, h)`, `fromSvg(id)` |

`problem.toJson()` is the JSON for the engine. `problem.toPortableJson()` also contains the
pixels of a background, for use elsewhere, for example on the command line.

### Priority

The terms of a [priority](../tutorials/priority.md#priority-terms) are `attr`, `expr`,
`outlierness`, `labelSize`, `markSize`, `centrality`, `degree` and `inputOrder`. They combine
to a weighted sum:

```java
Priority.expr("log1p(attrs.pop)").normalize(Priority.Normalize.MINMAX)
    .plus(Priority.outlierness(5).times(0.5))
```

`Priority.callback(item -> …)` computes the score in Java instead. It is called for every
item without a `priority` of its own.

## Results

`LabelAnything.place` returns a `LabelResult`
([example](../getting-started/java.md#what-comes-back)) with `placements()`, one
`LabelPlacement` per item in input order, and `placement(id)`, `placed()`,
`omissionOrder()`, `stats()`, `warnings()`, `debugSvg()` and `json()`, the result as text.
`LabelResult.parse(json)` reads a result from elsewhere.

A `LabelPlacement` has the main fields of the [result format](result.md#placements), such as
`placed()`, `box()`, `leader()`, `lines()` and `reason()`; `raw()` is the whole JSON object.

## Errors

An invalid problem throws a `LabelAnythingException` with one `Issue` per error
([codes](errors.md)):

```java
--8<-- "examples/tutorials/java/GettingStarted.java:errors"
```

Its `code()` is `INVALID`. Other failures, such as a missing library, have the code `ERROR`.

## Problems as JSON

A problem in the [problem format](problem.md) goes in as text:

```java
--8<-- "examples/tutorials/java/GettingStarted.java:raw"
```

`LabelAnything.renderSvg(problem, result)` draws the
[debug overlay](../tutorials/debugging.md#the-debug-overlay). All methods of `LabelAnything`
are thread-safe.

## Raster pixels

`backgroundPixels(width, height, buffer, mode)` passes pixels to the native library without
encoding them: RGBA, 4 bytes per pixel, row by row, alpha not premultiplied. Do not change the
buffer during a solve. `Raster.argb(width, height, pixels)` takes the `int` pixels of a
`BufferedImage`.

```java
--8<-- "examples/tutorials/java/GettingStarted.java:pixels"
```

With JSON text, use `LabelAnything.place(json, Raster.pixels(…))`. The options are those of
the first entry in `obstacles.raster`.

## The native library

`liblabelanything` is loaded from the first of:

1. the file or directory in the system property `labelanything.library.path`;
2. the directories of `java.library.path`;
3. the JAR, as `native/{os}-{arch}/{file}`, for example
   `native/linux-x86_64/liblabelanything.so`. `{os}` is `linux`, `macos` or `windows`,
   `{arch}` is `x86_64` or `aarch64`, and `{file}` ends in `.so`, in `.dylib`, or is
   `labelanything.dll`. It is extracted to `labelanything.library.tmpdir`, by default
   `java.io.tmpdir`.

Java 22+ calls it through the foreign function API (FFM), older versions through JNI. The
system property `labelanything.backend` (`ffm` or `jni`) sets this.

## Limitations

* There is no callback for measuring text. Measure it in Java and pass
  `Label.text(…).size(w, h).lines(…)`.
* A solve cannot be cancelled. `timeBudgetMs` limits its time.
* Relative file paths in JSON text start at the working directory of the process.
