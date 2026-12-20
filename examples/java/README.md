# Label Anything from Java

`Main.java` labels 40 towns on a raster background (passed to the native library by
pointer), with angled leaders and priority-driven omission, prints the result and writes
the debug overlay SVG. The guide: [Java](https://fabian-beck.github.io/label-anything/getting-started/java/).

Build the native library and the JAR first, as in
[the guide](https://fabian-beck.github.io/label-anything/getting-started/java/#install)
(with only JDK 17–21 at hand, compile the JNI path as described there and add
`-Dlabelanything.library.path=rust/target/release` below). Then run from the repository
root:

```sh
# FFM on Java 22+, JNI on Java 17-21
java --enable-native-access=ALL-UNNAMED \
     -cp bindings/java/target/label-anything-0.1.0.jar examples/java/Main.java overlay.svg

# Force the JNI path on Java 22+, or load the library from the build directory
java --enable-native-access=ALL-UNNAMED -Dlabelanything.backend=jni \
     -Dlabelanything.library.path=rust/target/release \
     -cp bindings/java/target/label-anything-0.1.0.jar examples/java/Main.java overlay.svg
```
