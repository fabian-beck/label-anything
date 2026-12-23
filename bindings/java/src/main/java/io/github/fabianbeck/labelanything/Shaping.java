package io.github.fabianbeck.labelanything;

/** Text shaping mode. */
public enum Shaping implements JsonName {
  /** Simple unless the text needs complex shaping (default). */
  AUTO,
  /** cmap + hmtx + pair kerning, identical in every implementation. */
  SIMPLE,
  /** HarfBuzz-compatible shaping. */
  FULL
}
