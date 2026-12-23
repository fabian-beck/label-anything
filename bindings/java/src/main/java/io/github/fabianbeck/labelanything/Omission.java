package io.github.fabianbeck.labelanything;

/** Omission semantics when not every label fits (spec §9.2). */
public enum Omission implements JsonName {
  /** An omitted label has no feasible position given the placed labels of higher or equal priority (default). */
  STRICT,
  /** The placed set is a prefix of the priority order. */
  PREFIX,
  /** Maximize the summed priority, tiers strict. */
  WEIGHTED
}
