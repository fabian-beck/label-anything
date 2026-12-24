package io.github.fabianbeck.labelanything;

/** How long the engine searches for good places (spec §10). */
public enum Effort implements JsonName {
  /** Each label takes the best place free at its turn: no local search (fastest). */
  LOW,
  /** With the local search (default). */
  MEDIUM,
  /** Also twice as many leader directions. */
  HIGH
}
