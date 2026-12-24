package io.github.fabianbeck.labelanything;

/** Solver strategy (spec §10). */
public enum Strategy implements JsonName {
  /** Greedy plus local search (default). */
  AUTO,
  /** Greedy with the degradation ladder only (fastest). */
  GREEDY
}
