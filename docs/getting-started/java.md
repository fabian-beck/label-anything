# Java

`io.github.fabian-beck:label-anything` is the Java binding of the Rust engine, without
runtime dependencies. A builder writes the problem, the native library `liblabelanything`
solves it, and the result comes back as records. Java 22+ calls the library through the
Foreign Function & Memory API (FFM), Java 17–21 through JNI.

## Install

The JAR is not in Maven Central yet. Build it from a clone of the repository and install
it into your local Maven repository. Building needs JDK 22+ (for the FFM classes), Maven
3.9 and Rust ≥ 1.88; the JAR runs on Java 17+.

```sh
# liblabelanything with the C ABI (Java 22+) and the JNI entry points (Java 17–21)
cargo build --release --manifest-path rust/Cargo.toml -p label-anything-capi --features jni
# the JAR, with the library bundled: bindings/java/target/ and ~/.m2/repository
mvn -f bindings/java/pom.xml install
```

`install` also runs the tests; `-DskipTests` skips them. Your Maven projects can then
depend on the JAR:

```xml
<dependency>
  <groupId>io.github.fabian-beck</groupId>
  <artifactId>label-anything</artifactId>
  <version>0.1.0</version>
</dependency>
```

Start the JVM with `--enable-native-access=ALL-UNNAMED`, or Java 22+ warns. An executable
JAR can set `Enable-Native-Access: ALL-UNNAMED` in its manifest instead. The JAR bundles
`liblabelanything` for the platform it was built on and
[loads it](../reference/java.md#the-native-library) itself.

The JAR is the module `io.github.fabianbeck.labelanything`, for `requires` and `jlink`. On
the module path, start the JVM with
`--enable-native-access=io.github.fabianbeck.labelanything`.

??? note "Without JDK 22+"

    Compile only the JNI path (the base classes) with the JDK you have. That JAR uses JNI
    on every Java version and does not bundle the library: set `labelanything.library.path`
    to it.

    ```sh
    javac --release 17 -encoding UTF-8 -d bindings/java/target/jni-classes \
        $(find bindings/java/src/main/java -name '*.java')
    jar --create --file bindings/java/target/label-anything-0.1.0-jni.jar -C bindings/java/target/jni-classes .
    java -Dlabelanything.library.path=rust/target/release \
         -cp bindings/java/target/label-anything-0.1.0-jni.jar MyApp.java
    # Maven projects: install that JAR under the coordinates above
    mvn install:install-file -Dfile=bindings/java/target/label-anything-0.1.0-jni.jar \
        -DgroupId=io.github.fabian-beck -DartifactId=label-anything -Dversion=0.1.0 -Dpackaging=jar
    ```

## Place labels

The classes are in the package `io.github.fabianbeck.labelanything`. Every builder method
sets a field of the [problem](../reference/problem.md):

```java
--8<-- "examples/tutorials/java/GettingStarted.java:program"
  }
}
```

Save it as `GettingStarted.java`. Java runs a single source file directly:

```sh
java --enable-native-access=ALL-UNNAMED -cp bindings/java/target/label-anything-0.1.0.jar GettingStarted.java
```

## What comes back

`LabelAnything.place` returns a `LabelResult` with one `LabelPlacement` per item, in input
order. A placed label has a `box` and, at a distance from its anchor, a `leader`. An omitted
label has a `reason` and the labels in its way, `blockedBy`.

`renderSvg` draws the [debug overlay](../tutorials/debugging.md): what the solve saw and
chose.

## Draw the labels

The engine does not draw. With Java2D, measure each text in the font you draw it in, and
pass its size ([complete program](gh:examples/tutorials/java/Java2D.java)):

```java
--8<-- "examples/tutorials/java/Java2D.java:measure"
```

Then draw the leaders and the lines of the texts where the result puts them:

```java
--8<-- "examples/tutorials/java/Java2D.java:draw"
```

* The engine cannot wrap or shorten a text of a fixed size. To let it, leave out `size` and
  give it the file of the font (`Font.fromFile(path)`); draw with a font from the same file
  (`java.awt.Font.createFont`).
* A composite label, such as an icon with a name, has `parts()` instead of a `textLayout()`:
  each part has a `box()`, and a text its own `textLayout()`.
* A label with a `rotation()` is turned about the center of its box.
* `Label`, `Font`, `Point` and `Raster` are classes of `java.awt`, too. Import the ones you
  use by name.

## Next

* [Label your outliers in 5 lines](../tutorials/outliers.md), with a complete Java program
  that reads a CSV file and an image; then the other [tutorials](../tutorials/index.md).
* [The Java API](../reference/java.md): the builder, priorities, results, errors, raw
  JSON, raster pixels and the native library.
* [How it works](https://fabian-beck.github.io/label-anything/playground/explain.html):
  step through a real solve, decision by decision.
