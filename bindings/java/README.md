# Label Anything for Java

> **Experimental:** Label Anything is under active development. The problem format, the
> APIs and the placements can change without deprecation.

The Java package of [Label Anything](https://fabian-beck.github.io/label-anything/), a
label placement engine for charts, maps and diagrams:
`io.github.fabian-beck:label-anything`. One JAR for Java 17 and later, without runtime
dependencies.

```java
var problem = LabelProblem.builder()
    .canvas(800, 600).fontSize(12)
    .item("A", 120, 80, Label.text("Alpha"))
    .avoid(Avoid.label().hard("labels").weight("ink", 0.5))
    .leaders(Leaders.angles(0, 45, 90, 135, 180, 225, 270, 315))
    .build();
LabelResult r = LabelAnything.place(problem);
```

How to use it: [Get started with Java](https://fabian-beck.github.io/label-anything/getting-started/java/).
All classes and options: [reference](https://fabian-beck.github.io/label-anything/reference/java/).

## Building from source

This needs JDK 22+, Maven 3.9 and Rust ≥ 1.88. From the repository root:

```sh
cargo build --release --manifest-path rust/Cargo.toml \
    -p label-anything-capi -p label-anything-cli --features label-anything-capi/jni
mvn -f bindings/java/pom.xml verify     # builds and tests
mvn -f bindings/java/pom.xml install    # the same, and installs into ~/.m2
```

`-DskipITs` or `-DskipTests` skips tests; `-Dlabelanything.jni.jvm=<jdk17>/bin/java` runs
the JNI tests on Java 17.

How the JAR bundles and loads the native library: [The native
library](https://fabian-beck.github.io/label-anything/reference/java/#the-native-library).

MIT License. The native library in the JAR embeds the metrics of a subset of Noto Sans,
Copyright 2022 The Noto Project Authors, under the SIL Open Font License 1.1 (`OFL.txt`).
