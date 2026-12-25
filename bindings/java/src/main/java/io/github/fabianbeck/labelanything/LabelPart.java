package io.github.fabianbeck.labelanything;

import java.util.Map;

/**
 * A part of a placed {@linkplain Label#composite composite label} (result {@code parts}).
 *
 * @param type what the part is
 * @param box where it is; in a turned label ({@link LabelPlacement#rotation()}) before the
 *     label is turned
 * @param textLayout the lines of a text and its font (null for an icon or a box)
 */
public record LabelPart(Type type, Box box, LabelText textLayout) {
  /** The kinds of parts. */
  public enum Type implements JsonName {
    /** A text ({@link Label#text}). */
    TEXT,
    /** An icon ({@link Label#icon}). */
    ICON,
    /** A box ({@link Label#box}). */
    BOX
  }

  static LabelPart fromJson(Object o) {
    Map<String, Object> m = Parse.map(o);
    return new LabelPart(
        JsonName.parse(Type.class, m.get("type")),
        Box.fromJson(m.get("box")),
        LabelText.fromJson(m.get("text")));
  }
}
