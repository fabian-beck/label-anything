package io.github.fabianbeck.labelanything;

/** Extras of the result JSON (see {@link LabelProblem.Builder#include}). */
public enum Include implements JsonName {
  /** The cost per term of every placed label. */
  COST_BREAKDOWN,
  /** Every generated candidate (large). */
  CANDIDATES,
  /** The resolved geometry of every item in canvas px. */
  ITEM_SHAPE,
  /** What is in the way of omitted labels: {@link LabelPlacement#blocking()}, {@link LabelPlacement#blockedBy()}. */
  EXPLANATIONS
}
