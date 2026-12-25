package io.github.fabianbeck.labelanything;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertSame;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.SequenceInputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.function.Function;
import java.util.stream.Stream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.DisabledOnOs;
import org.junit.jupiter.api.condition.OS;
import org.junit.jupiter.api.io.TempDir;

/** Resolution order of the native library (no library is loaded). */
class NativeLibraryTest {
  @TempDir Path tmp;

  private Path fakeLibrary(String dir) throws IOException {
    Path d = Files.createDirectories(tmp.resolve(dir));
    return Files.writeString(d.resolve(NativeLibrary.fileName()), "not really a library");
  }

  @Test
  void systemPropertyFileOrDirectoryWins() throws IOException {
    Path lib = fakeLibrary("prop");
    Path other = fakeLibrary("jlp");
    assertEquals(lib, NativeLibrary.resolve(lib.toString(), other.getParent().toString(),
        r -> { throw new AssertionError("bundled must not be used"); }));
    assertEquals(lib, NativeLibrary.resolve(lib.getParent().toString(), null, r -> null));
    LabelAnythingException e = assertThrows(LabelAnythingException.class,
        () -> NativeLibrary.resolve(tmp.resolve("missing").toString(), null, r -> null));
    assertTrue(e.getMessage().contains("labelanything.library.path"), e.getMessage());
  }

  @Test
  void thenBundledResource() throws IOException {
    Path extracted = fakeLibrary("extracted");
    Path installed = fakeLibrary("jlp"); // by another program, perhaps in another version
    List<String> asked = new ArrayList<>();
    assertEquals(extracted, NativeLibrary.resolve("", installed.getParent().toString(), r -> {
      asked.add(r);
      return extracted;
    }));
    assertEquals(List.of("native/" + NativeLibrary.platform() + "/" + NativeLibrary.fileName()),
        asked);
  }

  @Test
  void thenJavaLibraryPath() throws IOException {
    Path lib = fakeLibrary("b");
    String jlp = tmp.resolve("a") + File.pathSeparator + lib.getParent() + File.pathSeparator;
    assertEquals(lib, NativeLibrary.resolve(null, jlp, r -> null));
    LabelAnythingException none = assertThrows(LabelAnythingException.class,
        () -> NativeLibrary.resolve(null, null, r -> null));
    assertTrue(none.getMessage().contains("cargo build"), none.getMessage());

    LabelAnythingException noDisk = new LabelAnythingException("cannot copy", null);
    Function<String, Path> readOnly = r -> { throw noDisk; };
    assertEquals(lib, NativeLibrary.resolve(null, jlp, readOnly));
    assertSame(noDisk, assertThrows(LabelAnythingException.class,
        () -> NativeLibrary.resolve(null, "", readOnly)));
  }

  @Test
  void aLibraryOfAnotherVersionIsRefused() {
    Path library = tmp.resolve(NativeLibrary.fileName());
    NativeLibrary.requireVersion(library, NativeLibrary.VERSION);
    LabelAnythingException e = assertThrows(LabelAnythingException.class,
        () -> NativeLibrary.requireVersion(library, "0.0.9"));
    for (String part : List.of(library.toString(), "0.0.9", NativeLibrary.VERSION)) {
      assertTrue(e.getMessage().contains(part), e.getMessage());
    }
  }

  @Test
  void platformNames() {
    assertEquals("linux-x86_64", NativeLibrary.platform("Linux", "amd64"));
    assertEquals("linux-aarch64", NativeLibrary.platform("Linux", "aarch64"));
    assertEquals("macos-aarch64", NativeLibrary.platform("Mac OS X", "aarch64"));
    assertEquals("macos-x86_64", NativeLibrary.platform("Mac OS X", "x86_64"));
    assertEquals("windows-x86_64", NativeLibrary.platform("Windows 11", "amd64"));
  }

  @Test
  void bundledExtractionReturnsNullWithoutResource() {
    assertEquals(null, NativeLibrary.extractBundled("native/no-such-platform/libnothing.so"));
  }

  @Test
  void aFailedCopyLeavesNothingBehind() throws IOException {
    InputStream fullDisk = new SequenceInputStream(new ByteArrayInputStream(new byte[100_000]),
        new InputStream() {
          @Override
          public int read() throws IOException {
            throw new IOException("No space left on device");
          }
        });
    assertThrows(IOException.class, () -> NativeLibrary.copy(fullDisk, tmp));
    try (Stream<Path> left = Files.list(tmp)) {
      assertEquals(List.of(), left.toList());
    }
  }

  @Test
  void aMissingTemporaryDirectoryIsCreated() throws IOException {
    Path dir = tmp.resolve("a/b");
    assertTrue(NativeLibrary.copy(InputStream.nullInputStream(), dir).startsWith(dir));
  }

  @Test
  @DisabledOnOs(OS.WINDOWS) // a link needs special rights there
  void theTemporaryDirectoryCanBeALink() throws IOException {
    Path link = Files.createSymbolicLink(tmp.resolve("link"), Files.createDirectory(tmp.resolve("d")));
    assertTrue(NativeLibrary.copy(InputStream.nullInputStream(), link).startsWith(link));
  }

  @Test
  void messagesNameTheRemedy() throws IOException {
    Path library = fakeLibrary("lib");
    System.setProperty(NativeLibrary.TMPDIR_PROPERTY, library.toString()); // a file
    try {
      LabelAnythingException e = assertThrows(LabelAnythingException.class,
          () -> NativeLibrary.copyOf(library));
      assertTrue(e.getMessage().contains("-D" + NativeLibrary.TMPDIR_PROPERTY), e.getMessage());
    } finally {
      System.clearProperty(NativeLibrary.TMPDIR_PROPERTY);
    }
    // the class files of Java 22 are out of sight, as in a JAR without Multi-Release
    LabelAnythingException noFfm = assertThrows(LabelAnythingException.class, Backends::ffm);
    assertTrue(noFfm.getMessage().contains("`Multi-Release: true`"), noFfm.getMessage());
  }
}
