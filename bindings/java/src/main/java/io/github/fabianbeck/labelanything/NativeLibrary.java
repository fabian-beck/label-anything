package io.github.fabianbeck.labelanything;

import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.Locale;
import java.util.function.Function;

/**
 * Finds {@code liblabelanything} (built with the cargo feature {@code jni}, so that one
 * file serves both the FFM and the JNI path), in this order:
 *
 * <ol>
 *   <li>the system property {@code labelanything.library.path}: the library file, or a
 *       directory containing it;
 *   <li>the resource {@code native/{os}-{arch}/{file}} bundled in the JAR, extracted to a
 *       temporary file (directory: {@code labelanything.library.tmpdir}, else {@code
 *       java.io.tmpdir});
 *   <li>the directories of {@code java.library.path}, where the JAR has no library for this
 *       platform or cannot extract it. They come last: a library that another program
 *       installed there may have another version.
 * </ol>
 *
 * <p>{@code os} is {@code linux}, {@code macos} or {@code windows}; {@code arch} is {@code
 * x86_64} or {@code aarch64}; {@code file} is {@code System.mapLibraryName("labelanything")}.
 */
final class NativeLibrary {
  /** The version of this JAR, and of the library it works with. */
  static final String VERSION = "0.1.0";

  static final String PATH_PROPERTY = "labelanything.library.path";
  static final String TMPDIR_PROPERTY = "labelanything.library.tmpdir";
  static final String NAME = "labelanything";

  private static Path resolved;

  private NativeLibrary() {}

  /** The library file (resolved once per JVM). */
  static synchronized Path path() {
    if (resolved == null) {
      resolved = resolve(System.getProperty(PATH_PROPERTY),
          System.getProperty("java.library.path"), NativeLibrary::extractBundled);
    }
    return resolved;
  }

  /** {@code liblabelanything.so}, {@code liblabelanything.dylib} or {@code labelanything.dll}. */
  static String fileName() {
    return System.mapLibraryName(NAME);
  }

  /** {@code {os}-{arch}} of the running JVM, e.g. {@code linux-x86_64}. */
  static String platform() {
    return platform(System.getProperty("os.name", ""), System.getProperty("os.arch", ""));
  }

  static String platform(String osName, String osArch) {
    String n = osName.toLowerCase(Locale.ROOT);
    String os = n.startsWith("linux") ? "linux"
        : n.startsWith("mac") || n.startsWith("darwin") ? "macos"
        : n.startsWith("windows") ? "windows"
        : n.replaceAll("[^a-z0-9]", "");
    String a = osArch.toLowerCase(Locale.ROOT);
    String arch = switch (a) {
      case "amd64", "x86_64", "x86-64", "x64" -> "x86_64";
      case "aarch64", "arm64" -> "aarch64";
      default -> a.replaceAll("[^a-z0-9_]", "");
    };
    return os + "-" + arch;
  }

  /** The bundled resource name for this platform. */
  static String resourceName() {
    return "native/" + platform() + "/" + fileName();
  }

  /**
   * Resolution order (see the class comment). {@code bundled} receives the resource name
   * and returns the extracted file, or null when the JAR has none for this platform.
   */
  static Path resolve(String property, String javaLibraryPath, Function<String, Path> bundled) {
    if (property != null && !property.isBlank()) {
      Path p = Paths.get(property.trim());
      Path file = Files.isDirectory(p) ? p.resolve(fileName()) : p;
      if (Files.isRegularFile(file)) {
        return file.toAbsolutePath();
      }
      throw new LabelAnythingException(
          "-D" + PATH_PROPERTY + "=" + property + ": no " + fileName() + " there", null);
    }
    String resource = resourceName();
    LabelAnythingException failure;
    try {
      Path extracted = bundled.apply(resource);
      if (extracted != null) {
        return extracted;
      }
      failure = new LabelAnythingException("native library " + fileName() + " not found (tried -D"
          + PATH_PROPERTY + ", resource " + resource + ", java.library.path); build it with `cargo"
          + " build --release -p label-anything-capi --features jni` and pass -D" + PATH_PROPERTY
          + "=rust/target/release", null);
    } catch (LabelAnythingException e) {
      failure = e;
    }
    for (String dir : (javaLibraryPath == null ? "" : javaLibraryPath).split(File.pathSeparator)) {
      File file = new File(dir, fileName()); // no exception for what is not a path
      if (!dir.isBlank() && file.isFile()) {
        return file.toPath().toAbsolutePath();
      }
    }
    throw failure;
  }

  /** Fails for a library of another version than this JAR: it may read and write other JSON. */
  static void requireVersion(Path library, String version) {
    if (!VERSION.equals(version)) {
      throw new LabelAnythingException("cannot use " + library + ": it is version " + version
          + ", and this JAR needs its own version, " + VERSION, null);
    }
  }

  /** Extract the bundled library to a temporary file (null if the JAR has none). */
  static Path extractBundled(String resource) {
    ClassLoader cl = NativeLibrary.class.getClassLoader();
    Path dir = tmpdir();
    try (InputStream in = cl == null
        ? ClassLoader.getSystemResourceAsStream(resource)
        : cl.getResourceAsStream(resource)) {
      return in == null ? null : copy(in, dir);
    } catch (IOException e) {
      throw new LabelAnythingException("cannot copy " + resource + " to " + dir + ": " + e
          + "; set -D" + TMPDIR_PROPERTY + " to a writable directory, or -D" + PATH_PROPERTY
          + " to the library itself", e);
    }
  }

  /** A temporary copy of a library that another class loader has loaded for JNI. */
  static Path copyOf(Path library) {
    Path dir = tmpdir();
    try (InputStream in = Files.newInputStream(library)) {
      return copy(in, dir);
    } catch (IOException e) {
      throw new LabelAnythingException(library + " is in use by another class loader and cannot be"
          + " copied to " + dir + ": " + e + "; set -D" + TMPDIR_PROPERTY + " to a writable"
          + " directory, or share one class loader for the JAR", e);
    }
  }

  private static Path tmpdir() {
    String own = System.getProperty(TMPDIR_PROPERTY);
    return Paths.get(own != null && !own.isBlank() ? own : System.getProperty("java.io.tmpdir"));
  }

  /** The library in a new directory below {@code dir}, both deleted when the JVM exits. */
  static Path copy(InputStream in, Path dir) throws IOException {
    if (!Files.isDirectory(dir)) { // Java 17 cannot "create" a link to a directory
      Files.createDirectories(dir);
    }
    Path sub = Files.createTempDirectory(dir, "labelanything-");
    Path file = sub.resolve(fileName());
    try {
      Files.copy(in, file);
    } catch (IOException e) {
      Files.deleteIfExists(file);
      Files.delete(sub);
      throw e;
    }
    sub.toFile().deleteOnExit(); // registered first: deleted last, after the file
    file.toFile().deleteOnExit();
    return file.toAbsolutePath();
  }
}
