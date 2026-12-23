package io.github.fabianbeck.labelanything;

/** Truncation of wrapped text that exceeds its line limit. */
public enum Truncate implements JsonName {
  /** No truncation (default). */
  NONE,
  /** Ellipsis at the end. */
  END,
  /** Ellipsis in the middle. */
  MIDDLE
}
