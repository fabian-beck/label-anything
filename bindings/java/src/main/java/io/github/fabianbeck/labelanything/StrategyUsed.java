package io.github.fabianbeck.labelanything;

/** The passes that a solve ran (result {@code stats.strategy_used}). */
public enum StrategyUsed implements JsonName {
  /** The greedy pass without the local search. */
  GREEDY,
  /** The greedy pass and the local search. */
  LOCAL;

  /** The constant spelled {@code json} in JSON ({@code null} if unknown). */
  public static StrategyUsed fromJson(String json) {
    return JsonName.parse(StrategyUsed.class, json);
  }
}
