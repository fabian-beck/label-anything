package io.github.fabianbeck.labelanything;

import java.util.List;
import java.util.Map;

/**
 * A text as it was laid out (result {@code text}): what it takes to draw it. Line {@code i}
 * starts at {@code box.x() + xOffsets().get(i)}, with its baseline at {@code box.y() +
 * baselineOffsets().get(i)}, in the box of its {@linkplain LabelPlacement#box() label} or
 * {@linkplain LabelPart#box() part}.
 *
 * @param lines the lines, wrapped and shortened as placed
 * @param xOffsets the start of each line from the left of the box. They align the lines the
 *     engine measured; the lines of a text with a {@linkplain Label.Text#size given size} all
 *     start at the padding
 * @param baselineOffsets the baseline of each line from the top of the box
 * @param align how the lines align in the box
 * @param fontSize the font size in px, smaller than asked for in a shrunk label
 * @param fontFamily the font family as the problem names it, perhaps a list ({@code default}: the
 *     bundled Noto Sans)
 * @param fontWeight the font weight (400: regular, 700: bold)
 * @param italic whether the text is italic
 */
public record LabelText(
    List<String> lines,
    List<Double> xOffsets,
    List<Double> baselineOffsets,
    Label.Align align,
    double fontSize,
    String fontFamily,
    int fontWeight,
    boolean italic) {
  public LabelText {
    lines = List.copyOf(lines);
    xOffsets = List.copyOf(xOffsets);
    baselineOffsets = List.copyOf(baselineOffsets);
  }

  static LabelText fromJson(Object o) {
    Map<String, Object> m = Parse.map(o);
    if (m.isEmpty()) {
      return null;
    }
    return new LabelText(
        Parse.strings(m.get("lines")),
        Parse.doubles(m.get("x_offsets")),
        Parse.doubles(m.get("baseline_offsets")),
        JsonName.parse(Label.Align.class, m.get("align")),
        Parse.dbl(m.get("font_size"), Double.NaN),
        Parse.str(m.get("font_family")),
        Parse.integer(m.get("font_weight"), 400),
        "italic".equals(m.get("font_style")));
  }
}
