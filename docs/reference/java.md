# Java

The API of `io.github.fabianbeck.labelanything`. To install it and make a first call, see
[Get started: Java](../getting-started/java.md). The examples of this page continue its
program, which has the imports.

## The builder

Every builder method sets a field of the [problem](problem.md). Option objects (`Label`,
`Mark`, `Leaders`, `Avoid`, …) are immutable: each call returns a new object. Lengths are
a number (px) or a string with a unit (`"0.5em"`, `"3px"`, `"2pt"`). The
[quick start](../getting-started/java.md#place-labels) shows a builder.

| Builder | Problem field |
|---|---|
| `canvas(w, h)`, `canvasPadding`, `allowOutside`, `overscan`, `region`, `canvasBackground`, `yAxisUp()`, `transform(a..f)`, `preset(Preset)` | `canvas`, `y_axis`, `transform`, `preset` |
| `fontSize`, `font(Font.of("default").size(14).bold().lineHeight(1.3))`, `labelPadding`, `margin`, `defaultMark(Mark)`, `wrap(Wrap)`, `align(Label.Align)`, `textShaping` | `defaults`, `text.shaping` |
| `item(id, x, y, label)`, `item(id, x, y, label, it -> it.mark(..).attr(..))`, `item(Item.point(..)...)`, `area(id, polygon, label)`, `line(id, points, label)`, `items(...)` | `items` |
| `backgroundRaster(Path or byte[], RasterMode)`, `backgroundPixels(w, h, ByteBuffer or byte[], mode)`, `backgroundSvg(String or Path)`, `background(Raster... or Svg...)`, `vector(VectorLayer)` | `obstacles` |
| `avoid(Avoid.label().hard(..).weight(..), Avoid.leader()...)` | `avoid` (merged key by key) |
| `leaders(Leaders.straight()/angles(..)/orthogonal()/elbow(..)/curved().port(..).anchorGap(..))` | `leaders` |
| `placement(Placement.models(Model...).maxDistance("10em").boundarySides(..))`, `Placement.defaults().aggressiveness(Placement.Aggressiveness.LOW)` | `placement` |
| `priority(Priority)`, `tier(where, tier)`, `omission(Omission)`, `coverage(by, n)`, `ties`, `maxLabels`, `fontClasses(FontClass...)` | `priority` |
| `timeBudgetMs`, `effort(Effort)`, `gridCell` | `solver` |
| `degrade(Degrade.ALTERNATIVES, Degrade.shrink(0.85), ...)`, `minFontSize` | `degrade`, `degrade_options` |
| `weights(Weights.defaults().position(1))`, `warmStart(previousResult)`, `warmStart(previousResult, true)` (pinned; after a zoom `option("warm_start.pin", "yield")`) | `weights`, `warm_start`, `warm_start.pin` |
| `debugSvg`, `include(Include...)` | `output` |
| `option("placement.offset", 3)` | any field, by its dotted path |

**Items** are `Item.point(id, x, y)`, `Item.area(id, polygon)` or `Item.line(id, points)`
(with `width`). Each takes:

* a `label`;
* a `mark`: `Mark.circle/ellipse/rect/polygon/path/icon/fromSvg`;
* `attr`/`attrs`, `priority`, `tier`, `required`, `group`, `keepWith(set)`,
  `keepWithItems(ids...)`, `svgId` and `placement`.

**Labels** are:

* `Label.text(..)`, with `alternatives`, `wrap`, `font`, `fontSize`, `padding`,
  `align`, and `size`/`lines` for text you measured;
* `Label.icon(w, h)`;
* `Label.box(w, h)`, with `rect()`, `circle()`, `rounded(r)`, `polygon(..)`;
* `Label.composite(parts...)`, with `row()`, `column()`, `gap`, `align`.

`problem.toJson()` is the JSON sent to the engine. `problem.toPortableJson()` embeds raw
pixels as well, for use elsewhere, e.g. with `label-anything place`.

### Priority

`Priority` is a weighted sum of terms that the engine evaluates
([priority](../tutorials/priority.md)):

* the terms: `attr(name)`, `expr("attrs.cbo * 2")`, `outlierness(k)`, `labelSize()`,
  `markSize()`, `centrality()` or `centrality(x, y)`, `degree()` and `inputOrder()`;
* per term: `normalize(..)`, `weight(w)` and `k(n)`;
* terms combine with `plus`, `minus` and `times`.

```java
Priority.expr("log1p(attrs.cbo)").normalize(Priority.Normalize.MINMAX).times(0.5)
    .plus(Priority.outlierness(5)).minus(Priority.labelSize().times(0.2))
```

`Priority.callback(item -> ...)` computes the score in Java instead. It runs once per item
when the problem is built. It sets `priority` on every item that has none.

## Results

`LabelAnything.place` returns a `LabelResult` record with one `LabelPlacement` per item, in
input order, `omissionOrder()` and `stats()`. The
[quick start](../getting-started/java.md#place-labels) shows them in use. `placement(id)`
finds the label of one item, and `byId()` gives a map of them all.

A `LabelPlacement` has these fields of the [result format](result.md): `id`, `placed`,
`box`, `anchor`, `anchorSide`, `model`, `leader` (with its polyline `points()`), `lines`,
`priority`, `degradeSteps`; for omitted items `reason` and, with `include(Include.EXPLANATIONS)`,
`blocking` and `blockedBy`; for group labels `members` and `fanLeaders`. `rotation()` gives
the turn of a label along an area or a line, and `raw()` the whole JSON object.

To [draw](../getting-started/java.md#draw-the-labels) a text label, `textLayout()` has its lines
with their offsets in the box (`xOffsets`, `baselineOffsets`), their alignment and the font's
size, family, weight and style. `parts()` lists the parts of a composite label, each with a `type`,
a `box` and, for a text, its `textLayout`.

`LabelResult` also has `warnings()`, `debugSvg()` and `json()`, the result text.
`LabelResult.parse(json)` reads a result written elsewhere, e.g. by the CLI.

Later releases may add constants to the enums and components to the records. Keep a `default`
branch in a `switch`, and leave the constructors of the records to `parse`. A value that the
JAR does not know is `null`; `raw()` has its name.

## Errors

An invalid problem throws `LabelAnythingException` with `code()` `INVALID`. It holds one
`Issue(pointer, code, message)` per error ([codes](errors.md)). Other failures, such as a
missing library or an internal error, have `code()` `ERROR`. A value that no problem can have,
such as NaN or a raster size larger than its buffer, throws `IllegalArgumentException` where
you set it.

```java
--8<-- "examples/tutorials/java/GettingStarted.java:errors"
```

## Raw JSON

A problem from elsewhere goes in as JSON text:

```java
--8<-- "examples/tutorials/java/GettingStarted.java:raw"
```

More entry points:

* `place(String json, Raster pixels)`: JSON text plus pixels by pointer, with the options
  of the JSON's first raster entry;
* `renderSvg(problem, result)`: the debug overlay;
* `version()` and `backend()` (`"ffm"` or `"jni"`).

All methods are thread-safe. Solves run in parallel on the calling threads.

## Raster pixels by pointer {#raster-pixels-without-copies}

`backgroundPixels(width, height, buffer, mode)` passes row-major RGBA8 pixels (straight
alpha) to the native library by pointer, without PNG or base64 encoding. So do
`Raster.pixels(..)` and `Raster.argb(..)`. Only the problem's first raster goes by pointer;
further pixel rasters are embedded as base64. Do not modify the buffer during a solve. Later
only `toPortableJson()` reads it.

```java
--8<-- "examples/tutorials/java/GettingStarted.java:pixels"
```

## The native library

`liblabelanything` is loaded from the first of:

1. the system property `labelanything.library.path` (the file or its directory);
2. the JAR resource `native/{os}-{arch}/{file}`, extracted to a temporary directory
   (`labelanything.library.tmpdir`, else `java.io.tmpdir`). `{os}` is `linux`, `macos` or
   `windows`, `{arch}` `x86_64` or `aarch64`. `{file}` is `liblabelanything.so`,
   `liblabelanything.dylib` or `labelanything.dll`;
3. the directories of `java.library.path`, where the JAR has no library for the platform or
   cannot extract it.

A library of another version than the JAR is refused.

`-Dlabelanything.backend=ffm`, `jni` or `auto` selects how Java calls it. `auto`, the
default, uses FFM on Java 22+ and JNI otherwise.

* **Containers**: the temporary directory must be writable and must not be mounted `noexec`.
  Where there is none, unpack the library into the image and set `labelanything.library.path`.
  On Linux the library needs glibc (2.34 or newer if it was built on a current system). It
  does not load on Alpine, which has musl.
* **Application servers**: put the JAR into the class loader that the applications share (the
  `lib` directory of Tomcat), not into each WAR file. Every class loader with a JAR of its own
  loads the library once more, and an application that is redeployed leaves its library and
  worker threads behind until the JVM exits.
* **Fat JARs**: the manifest needs `Multi-Release: true`, or Java 22+ uses JNI as well. JNI does
  not find the library's functions when the package is renamed (shaded). FFM does.

## Limitations

* No callbacks for text measurement or costs. Measure text in Java and pass
  `Label.text(..).size(w, h).lines(..)`.
* Relative file paths in JSON text (`obstacles.raster.source`, `obstacles.svg.path`,
  `font.file`) resolve against the process's working directory. The builder sends absolute
  paths.
* A solve cannot be cancelled: interrupting its thread has no effect. The
  [time budget](placement.md#the-time-budget-is-a-budget-of-steps) bounds the search for
  places, but not the preparation, such as measuring the texts of a large problem.
