package io.github.fabianbeck.labelanything;

/** Tie-breaking rule of the priority order (spec §9.1). */
public enum Ties implements JsonName {
  /** Lower input index first (default). */
  INPUT_ORDER,
  /** Code-point order of ids. */
  ID,
  /** Smaller anchor x first. */
  ANCHOR_X,
  /** At random (seeded with solver.seed, so always the same). */
  RANDOM
}
