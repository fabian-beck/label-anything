# Java

`io.github.fabian-beck:label-anything` runs on Java 17 and later and has no dependencies.
A builder describes the problem, the bundled native library solves it, and the result
comes back as records.

## Install

The JAR is not in Maven Central yet. Build it in a clone of the repository, with JDK 22+,
Maven 3.9 and Rust ≥ 1.88:

```sh
# the native library
cargo build --release --manifest-path rust/Cargo.toml \
    -p label-anything-capi --features jni
# the JAR with the library inside, installed into ~/.m2/repository
mvn -f bindings/java/pom.xml install -DskipTests
```

Your Maven projects can then depend on it:

```xml
<dependency>
  <groupId>io.github.fabian-beck</groupId>
  <artifactId>label-anything</artifactId>
  <version>0.1.0</version>
</dependency>
```

Start the JVM with `--enable-native-access=ALL-UNNAMED`; Java 22+ prints a warning
otherwise. The JAR holds the native library of the platform it was built on
([other platforms](../reference/java.md#the-native-library)).

??? note "Without JDK 22+"

    With an older JDK (17 or later), build the native library as above, compile a JAR
    without it, and set `labelanything.library.path` to its directory:

    ```sh
    cd bindings/java
    javac --release 17 -d target/jni-classes $(find src/main/java -name '*.java')
    jar --create --file target/label-anything-0.1.0-jni.jar -C target/jni-classes .
    java -cp target/label-anything-0.1.0-jni.jar \
        -Dlabelanything.library.path=../../rust/target/release MyApp.java
    ```

    To use it in a Maven project, install it under the coordinates above:

    ```sh
    mvn install:install-file -Dfile=target/label-anything-0.1.0-jni.jar \
        -DgroupId=io.github.fabian-beck -DartifactId=label-anything \
        -Dversion=0.1.0 -Dpackaging=jar
    ```

## Place labels

Every method of the builder sets a field of the [problem](../reference/problem.md):

```java
--8<-- "examples/tutorials/java/GettingStarted.java:builder"
```

## What comes back

A `LabelResult` has one `LabelPlacement` per item, in input order. A placed label has a
`box` and, at a distance from its anchor, a `leader`. An omitted label has a `reason`.

```java
--8<-- "examples/tutorials/java/GettingStarted.java:results"
```

## Next

* [Tutorials](../tutorials/index.md), starting with
  [the outliers of a chart](../tutorials/outliers.md), a complete Java program.
* [The Java API](../reference/java.md): the builder, priorities, results, errors, raw
  JSON, raster pixels and the native library.
