package io.github.fabianbeck.labelanything;

import java.util.Arrays;
import java.util.Map;

/**
 * Candidate generation options (spec §6): which models are tried and how.
 *
 * <pre>{@code
 * Placement.models(Model.ADJACENT, Model.SLIDER, Model.DISTANT).maxDistance("10em")
 * Placement.models(Model.BOUNDARY).boundarySides(Placement.Side.LEFT, Placement.Side.RIGHT)
 * }</pre>
 *
 * <p>Per item ({@link Item.Builder#placement}) only the models, offset, internal policy and
 * position order apply.
 */
public final class Placement extends Spec {
  private Placement(Map<String, Object> json) {
    super(json);
  }

  /** The eight adjacent positions. */
  public enum Position implements JsonName {
    TOP,
    RIGHT,
    BOTTOM,
    LEFT,
    TOP_RIGHT,
    BOTTOM_RIGHT,
    TOP_LEFT,
    BOTTOM_LEFT;

    @Override
    public String jsonName() {
      return JsonName.hyphen(this);
    }
  }

  /** Named position orders. */
  public enum PositionOrder implements JsonName {
    /** Top, right, bottom, left, then the diagonals (default). */
    PERCEPTUAL,
    /** Imhof: top-right, top-left, bottom-right, bottom-left, right, left, top, bottom. */
    CARTOGRAPHIC;

    @Override
    public String jsonName() {
      return JsonName.lower(this);
    }
  }

  /** Internal label policy. */
  public enum Internal implements JsonName {
    /** Prefer for rect/ellipse/polygon/path marks and areas, allow for large circles. */
    AUTO,
    PREFER,
    ALLOW,
    NEVER;

    @Override
    public String jsonName() {
      return JsonName.lower(this);
    }
  }

  /** Canvas sides of the boundary model. */
  public enum Side implements JsonName {
    LEFT,
    RIGHT,
    TOP,
    BOTTOM;

    @Override
    public String jsonName() {
      return JsonName.lower(this);
    }
  }

  /** Arrangement of boundary labels. */
  public enum BoundaryAlign implements JsonName {
    /** As close to the anchors as possible (default). */
    STACK,
    /** Evenly distributed. */
    SPREAD;

    @Override
    public String jsonName() {
      return JsonName.lower(this);
    }
  }

  /**
   * How hard the engine tries to place every label (spec §2.4): each level sets the defaults
   * of the degradation ladder ({@link Degrade#defaults(Aggressiveness)}), the reach of distant
   * labels, fan labels, the refinement of distant labels and the label margin; no level changes
   * the type size.
   */
  public enum Aggressiveness implements JsonName {
    /**
     * A label next to its mark, or on a short leader where the models ask for distant labels
     * (within 2.5 em), with more room around it (margin 0.3 em); no fans.
     */
    LOW,
    /**
     * Labels keep their type size; distant labels within 4 em, up to 8 em where none is free
     * nearer (default).
     */
    MEDIUM,
    /**
     * As {@link #MEDIUM}, with less room around each label (margin 0.1 em) and a finer search
     * for leaders; labels keep their type size.
     */
    HIGH;

    @Override
    public String jsonName() {
      return JsonName.lower(this);
    }
  }

  /** When crowds of items get fan labels (spec §6.8). */
  public enum Fan implements JsonName {
    /** Crowds with items left without a label, when the column places more labels (default). */
    AUTO,
    /** Every crowd of two or more items. */
    ALWAYS,
    OFF;

    @Override
    public String jsonName() {
      return JsonName.lower(this);
    }
  }

  /** When labels next to their mark among other marks get stubs (spec §6.9). */
  public enum Stubs implements JsonName {
    /** None (default). */
    OFF,
    /**
     * A label that another item's mark comes near stands a little farther out where that is
     * feasible, joined to its mark by a short leader at a right angle to its side.
     */
    AUTO;

    @Override
    public String jsonName() {
      return JsonName.lower(this);
    }
  }

  /** No settings (defaults: adjacent, slider, distant). */
  public static Placement defaults() {
    return new Placement(Map.of());
  }

  /** The candidate models to use. */
  public static Placement models(Model... models) {
    return new Placement(obj("models", Arrays.asList(models)));
  }

  private Placement with(String key, Object value) {
    return new Placement(Spec.with(json, key, value));
  }

  @SuppressWarnings("unchecked")
  private Placement boundary(String key, Object value) {
    Object o = json.get("boundary");
    Map<String, Object> b = o instanceof Map ? (Map<String, Object>) o : Map.of();
    return with("boundary", Spec.with(b, key, value));
  }

  /** How hard to try to place every label (default {@link Aggressiveness#MEDIUM}). */
  public Placement aggressiveness(Aggressiveness level) {
    return with("aggressiveness", level);
  }

  /** A named position order. */
  public Placement positionOrder(PositionOrder order) {
    return with("position_order", order);
  }

  /** An explicit position order; unlisted positions are not generated. */
  public Placement positions(Position... positions) {
    return with("position_order", Arrays.asList(positions));
  }

  /** Gap between the mark and an adjacent label in px (default 2). */
  public Placement offset(double px) {
    return with("offset", len(px));
  }

  /** Gap between the mark and an adjacent label. */
  public Placement offset(String length) {
    return with("offset", len(length));
  }

  /**
   * Largest anchor–label distance of distant labels in px (default 4 em; 2.5 em with {@link
   * Aggressiveness#LOW}); the ladder's {@code distant:f} steps go up to f times as far.
   */
  public Placement maxDistance(double px) {
    return with("max_distance", len(px));
  }

  /** Largest anchor–label distance of distant labels ({@code "10em"}). */
  public Placement maxDistance(String length) {
    return with("max_distance", len(length));
  }

  /** Innermost ring of distant candidates in px (default 1.5 em). */
  public Placement minDistance(double px) {
    return with("min_distance", len(px));
  }

  /** Innermost ring of distant candidates. */
  public Placement minDistance(String length) {
    return with("min_distance", len(length));
  }

  /** Slider samples between two fixed positions (default 4). */
  public Placement sliderPerQuadrant(int n) {
    return with("slider_per_quadrant", n);
  }

  /** Distant candidates kept per item variant (default 24). */
  public Placement kDistant(int n) {
    return with("k_distant", n);
  }

  /** Rings of distant candidates (default 4). */
  public Placement distantRings(int n) {
    return with("distant_rings", n);
  }

  /** Directions per ring for straight leaders (default 16). */
  public Placement distantDirections(int n) {
    return with("distant_directions", n);
  }

  /**
   * Passes of a finer search for an item that the ladder's distant step leaves without a
   * place: each tries the leader directions between those tried so far (straight and curved
   * leaders; spec §6.4). Default 0: none.
   */
  public Placement distantRefine(int passes) {
    return with("distant_refine", passes);
  }

  /**
   * Free-space seeds (spec §4.7): distant candidates at the places farthest from what labels
   * may not cover, always ({@code true}) or never. Default: {@link #freeSpaceSeedsAuto()}.
   */
  public Placement freeSpaceSeeds(boolean enabled) {
    return with("free_space_seeds", enabled);
  }

  /**
   * Free-space seeds only on a region map, where they lie in open space
   * ({@code free_space_seeds: "auto"}, the default).
   */
  public Placement freeSpaceSeedsAuto() {
    return with("free_space_seeds", "auto");
  }

  /** Internal label policy. */
  public Placement internal(Internal policy) {
    return with("internal", policy);
  }

  /** Clearance of internal labels from the shape boundary in px (default 0.2 em). */
  public Placement innerPadding(double px) {
    return with("inner_padding", len(px));
  }

  /** Clearance of internal labels from the shape boundary. */
  public Placement innerPadding(String length) {
    return with("inner_padding", len(length));
  }

  /** Circles get internal candidates when r &ge; ratio × label height (default 1.5). */
  public Placement internalCircleRatio(double ratio) {
    return with("internal_circle_ratio", ratio);
  }

  /**
   * On a region map (spec §4.8), the largest share of an area's label (internal ones aside)
   * or a leader's label that may lie in other items' regions (default 0.25; 1: no limit).
   */
  public Placement maxForeign(double share) {
    return with("max_foreign", share);
  }

  /**
   * The label of an area anchor may be turned along the area's main axis by this many degrees at
   * most (0–90, default 45; 0: always upright). See {@link LabelPlacement#rotation()}.
   */
  public Placement areaRotation(double degrees) {
    return with("area_rotation", degrees);
  }

  /**
   * What becomes of an area anchor whose label fits nowhere inside: {@code true} (the default)
   * labels it beside a point in the area or on a leader, {@code false} leaves it without a
   * label ({@code placement.area_fallback}: {@code point} / {@code none}).
   */
  public Placement areaFallback(boolean point) {
    return with("area_fallback", point ? "point" : "none");
  }

  /**
   * The label of a line anchor is turned along the line where the line is at most this many
   * degrees from the horizontal, and upright elsewhere (0–90, default 90; 0: always upright).
   * See {@link LabelPlacement#rotation()}.
   */
  public Placement lineRotation(double degrees) {
    return with("line_rotation", degrees);
  }

  /**
   * What becomes of a line anchor whose label has no place along the line: {@code true} (the
   * default) labels it beside a point halfway along the line or on a leader, {@code false}
   * leaves it without a label ({@code placement.line_fallback}: {@code point} / {@code none}).
   */
  public Placement lineFallback(boolean point) {
    return with("line_fallback", point ? "point" : "none");
  }

  /** Drop candidates costing more than factor × the item's best + 1 (default 4). */
  public Placement pruneFactor(double factor) {
    return with("prune_factor", factor);
  }

  /** Canvas sides used by the boundary model (default right, left). */
  public Placement boundarySides(Side... sides) {
    return boundary("sides", Arrays.asList(sides));
  }

  /** Arrangement of boundary labels. */
  public Placement boundaryAlign(BoundaryAlign align) {
    return boundary("align", align);
  }

  /** Gap between stacked boundary labels in px (default 2). */
  public Placement boundaryGap(double px) {
    return boundary("gap", len(px));
  }

  /** Distance of boundary labels from the canvas (region) edge in px (default 4). */
  public Placement boundaryMargin(double px) {
    return boundary("margin", len(px));
  }

  /**
   * Fan labels: a crowd's labels stacked in a column beside it with fanning leaders
   * (default {@link Fan#AUTO}; {@link Fan#OFF} with {@link Aggressiveness#LOW}).
   */
  public Placement fan(Fan mode) {
    return with("fan", mode);
  }

  /**
   * Whether a label next to its mark is never nearer to another item's mark, nor to an
   * unlabeled point it does not hide, than to its own (spec §4.4, default true).
   */
  public Placement ownNearest(boolean enabled) {
    return with("own_nearest", enabled);
  }

  /**
   * A label next to its mark is never nearer to another item's mark than to its own, but may be
   * nearer to an unlabeled point ({@code own_nearest: "items"}, spec §4.4): for charts that draw
   * the labeled marks unlike the other points.
   */
  public Placement ownNearestItemsOnly() {
    return with("own_nearest", "items");
  }

  /**
   * Stubs: a label next to its mark that another item's mark comes near stands farther out
   * where that is feasible, joined to its mark by a short leader at a right angle to its side
   * (default {@link Stubs#OFF}).
   */
  public Placement stubs(Stubs mode) {
    return with("stubs", mode);
  }

  /** How much farther out a label with a stub stands, in px (default 0.5 em). */
  public Placement stubLength(double px) {
    return with("stub_length", len(px));
  }

  /** How much farther out a label with a stub stands, e.g. {@code "0.5em"}. */
  public Placement stubLength(String length) {
    return with("stub_length", len(length));
  }

  /** How near another mark makes a label ambiguous, in px (default 0.75 em). */
  public Placement stubReach(double px) {
    return with("stub_reach", len(px));
  }

  /** How near another mark makes a label ambiguous, e.g. {@code "0.75em"}. */
  public Placement stubReach(String length) {
    return with("stub_reach", len(length));
  }
}
