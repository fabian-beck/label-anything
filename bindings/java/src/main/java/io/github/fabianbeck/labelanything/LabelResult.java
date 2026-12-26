package io.github.fabianbeck.labelanything;

import io.github.fabianbeck.labelanything.json.Json;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;

/**
 * The result of a solve (result.v1).
 *
 * @param placements one entry per item, in input order
 * @param omissionOrder omitted ids from the lowest priority upward ({@code stats.omission_order})
 * @param stats statistics (typed, plus {@link Stats#raw()})
 * @param warnings validation warnings (unknown classes, ignored options)
 * @param debugSvg the debug overlay when {@code output.debug_svg} was requested, else null
 * @param json the result JSON text as returned by the engine
 */
public record LabelResult(
    List<LabelPlacement> placements,
    List<String> omissionOrder,
    Stats stats,
    List<Issue> warnings,
    String debugSvg,
    String json) {
  public LabelResult {
    placements = List.copyOf(placements);
    omissionOrder = List.copyOf(omissionOrder);
    warnings = List.copyOf(warnings);
  }

  /**
   * Parse a result JSON text (e.g. written by the CLI).
   *
   * @throws IllegalArgumentException if the text is not JSON or not a result of version 1
   */
  public static LabelResult parse(String json) {
    Map<String, Object> root = Parse.map(Json.freeze(Json.parseObject(json)));
    if (!"1".equals(root.get("version"))) {
      throw new IllegalArgumentException(
          "the version of a result must be \"1\", not " + Json.write(root.get("version")));
    }
    List<LabelPlacement> placements = new ArrayList<>();
    for (Object p : Parse.list(root.get("placements"))) {
      placements.add(LabelPlacement.fromJson(p));
    }
    Stats stats = Stats.fromJson(root.get("stats"));
    return new LabelResult(
        placements,
        stats.omissionOrder(),
        stats,
        Issue.listFromJson(root.get("warnings")),
        Parse.str(root.get("debug_svg")),
        json);
  }

  /** The placement of an item, looked up in the list; for many lookups, use {@link #byId()}. */
  public Optional<LabelPlacement> placement(String id) {
    for (LabelPlacement p : placements) {
      if (p.id() != null && p.id().equals(id)) {
        return Optional.of(p);
      }
    }
    return Optional.empty();
  }

  /** A new map from the item ids to the placements, in input order. */
  public Map<String, LabelPlacement> byId() {
    Map<String, LabelPlacement> out = new LinkedHashMap<>();
    for (LabelPlacement p : placements) {
      out.putIfAbsent(p.id(), p);
    }
    return Collections.unmodifiableMap(out);
  }

  /** The placed labels only. */
  public List<LabelPlacement> placed() {
    return placements.stream().filter(LabelPlacement::placed).toList();
  }

  @Override
  public String toString() {
    return "LabelResult[placed=" + stats.placed() + "/" + stats.total()
        + ", hardViolations=" + stats.hardViolations() + "]";
  }
}
