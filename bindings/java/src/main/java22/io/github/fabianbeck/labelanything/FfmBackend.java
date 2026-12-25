package io.github.fabianbeck.labelanything;

import static java.lang.foreign.ValueLayout.ADDRESS;
import static java.lang.foreign.ValueLayout.JAVA_BYTE;
import static java.lang.foreign.ValueLayout.JAVA_INT;
import static java.lang.foreign.ValueLayout.JAVA_LONG;

import java.lang.foreign.Arena;
import java.lang.foreign.FunctionDescriptor;
import java.lang.foreign.Linker;
import java.lang.foreign.MemoryLayout;
import java.lang.foreign.MemoryLayout.PathElement;
import java.lang.foreign.MemorySegment;
import java.lang.foreign.StructLayout;
import java.lang.foreign.SymbolLookup;
import java.lang.invoke.MethodHandle;
import java.lang.ref.Reference;
import java.nio.file.Path;

/**
 * The FFM path (Java 22+): the C ABI of {@code liblabelanything} ({@code
 * label_anything.h}) called through {@link Linker#nativeLinker()}. Pixels in a direct
 * buffer are passed to {@code la_place_json} in place; pixels in a heap array are copied
 * once into native memory.
 */
@SuppressWarnings("restricted") // the purpose of this class
final class FfmBackend implements NativeBackend {
  /** {@code la_options}. */
  private static final StructLayout OPTIONS = MemoryLayout.structLayout(
      JAVA_LONG.withName("size"), ADDRESS.withName("pixels"), JAVA_LONG.withName("pixels_size"),
      JAVA_INT.withName("width"), JAVA_INT.withName("height"), JAVA_LONG.withName("stride"),
      JAVA_INT.withName("flags"), JAVA_INT.withName("timeout_ms"), ADDRESS.withName("cancel"));

  private final MethodHandle placeJson;
  private final MethodHandle validateJson;
  private final MethodHandle renderSvg;
  private final MethodHandle version;
  private final MethodHandle free;

  FfmBackend(Path library) {
    Linker linker = Linker.nativeLinker();
    SymbolLookup lib = SymbolLookup.libraryLookup(library, Arena.global());
    // const char* la_version(void)
    version = linker.downcallHandle(find(lib, "la_version"), FunctionDescriptor.of(ADDRESS));
    NativeLibrary.requireVersion(library, version());
    // int32_t la_place_json(const char*, const la_options*, char**)
    placeJson = linker.downcallHandle(find(lib, "la_place_json"),
        FunctionDescriptor.of(JAVA_INT, ADDRESS, ADDRESS, ADDRESS));
    // int32_t la_validate_json(const char*, char**)
    validateJson = linker.downcallHandle(find(lib, "la_validate_json"),
        FunctionDescriptor.of(JAVA_INT, ADDRESS, ADDRESS));
    // int32_t la_render_svg(const char*, const char*, const la_options*, char**)
    renderSvg = linker.downcallHandle(find(lib, "la_render_svg"),
        FunctionDescriptor.of(JAVA_INT, ADDRESS, ADDRESS, ADDRESS, ADDRESS));
    // void la_free(char*)
    free = linker.downcallHandle(find(lib, "la_free"), FunctionDescriptor.ofVoid(ADDRESS));
  }

  private static MemorySegment find(SymbolLookup lib, String name) {
    return lib.find(name).orElseThrow(
        () -> new LabelAnythingException("symbol " + name + " missing in the native library", null));
  }

  @Override
  public String name() {
    return "ffm";
  }

  @Override
  public String version() {
    try {
      MemorySegment s = (MemorySegment) version.invokeExact();
      return s.reinterpret(Long.MAX_VALUE).getString(0);
    } catch (Throwable t) {
      throw rethrow(t);
    }
  }

  /** Read and free a string returned through a {@code char**}. */
  private String take(MemorySegment out) throws Throwable {
    MemorySegment s = out.get(ADDRESS, 0);
    if (s.equals(MemorySegment.NULL)) {
      return "";
    }
    try {
      return s.reinterpret(Long.MAX_VALUE).getString(0);
    } finally {
      free.invokeExact(s);
    }
  }

  /**
   * The text as a C string. A NUL would end it early; in its place goes another control character,
   * which is as wrong in JSON.
   */
  private static MemorySegment text(Arena arena, String json) {
    return arena.allocateFrom(json.replace('\0', '\1'));
  }

  /** The options for a solve over these pixels; the other options stay 0. */
  private static MemorySegment options(Arena arena, Pixels px) {
    if (px == null) {
      return MemorySegment.NULL;
    }
    MemorySegment rgba;
    if (px.direct != null) {
      rgba = MemorySegment.ofBuffer(px.direct); // the buffer's own memory, not copied here
    } else {
      rgba = arena.allocate(px.length());
      MemorySegment.copy(px.array, px.offset, rgba, JAVA_BYTE, 0, px.length());
    }
    MemorySegment options = arena.allocate(OPTIONS);
    options.set(JAVA_LONG, offset("size"), OPTIONS.byteSize());
    options.set(ADDRESS, offset("pixels"), rgba);
    options.set(JAVA_LONG, offset("pixels_size"), rgba.byteSize());
    options.set(JAVA_INT, offset("width"), px.width);
    options.set(JAVA_INT, offset("height"), px.height);
    return options;
  }

  private static long offset(String option) {
    return OPTIONS.byteOffset(PathElement.groupElement(option));
  }

  @Override
  public Reply place(String problem, Pixels px) {
    try (Arena arena = Arena.ofConfined()) {
      MemorySegment out = arena.allocate(ADDRESS);
      int code = (int) placeJson.invokeExact(text(arena, problem), options(arena, px), out);
      return new Reply(code, take(out));
    } catch (Throwable t) {
      throw rethrow(t);
    } finally {
      Reference.reachabilityFence(px); // the library reads the memory of a direct buffer
    }
  }

  @Override
  public Reply validate(String problem) {
    try (Arena arena = Arena.ofConfined()) {
      MemorySegment out = arena.allocate(ADDRESS);
      int code = (int) validateJson.invokeExact(text(arena, problem), out);
      return new Reply(code, take(out));
    } catch (Throwable t) {
      throw rethrow(t);
    }
  }

  @Override
  public Reply renderSvg(String problem, String result) {
    try (Arena arena = Arena.ofConfined()) {
      MemorySegment out = arena.allocate(ADDRESS);
      int code = (int) renderSvg.invokeExact(
          text(arena, problem), text(arena, result), MemorySegment.NULL, out);
      return new Reply(code, take(out));
    } catch (Throwable t) {
      throw rethrow(t);
    }
  }

  private static RuntimeException rethrow(Throwable t) {
    if (t instanceof RuntimeException r) {
      return r;
    }
    if (t instanceof Error e) {
      throw e;
    }
    return new LabelAnythingException("native call failed: " + t, t);
  }
}
