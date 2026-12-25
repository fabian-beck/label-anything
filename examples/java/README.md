# Label Anything from Java

`Main.java` labels 40 towns on a raster background, with angled leaders and omission by
priority. It prints the result and writes the debug overlay as SVG. The API is introduced
in [Get started with Java](https://fabian-beck.github.io/label-anything/getting-started/java/).

[Build the JAR](https://fabian-beck.github.io/label-anything/getting-started/java/#install)
first, then run from the repository root:

```sh
java --enable-native-access=ALL-UNNAMED \
     -cp bindings/java/target/label-anything-0.1.0.jar examples/java/Main.java overlay.svg
```

This uses FFM on Java 22+ and JNI on Java 17–21. To use JNI on Java 22+, too, or to load the
native library from the build directory:

```sh
java --enable-native-access=ALL-UNNAMED -Dlabelanything.backend=jni \
     -Dlabelanything.library.path=rust/target/release \
     -cp bindings/java/target/label-anything-0.1.0.jar examples/java/Main.java overlay.svg
```
