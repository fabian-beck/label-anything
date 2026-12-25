/*
 * Draw the labels of a map with Java2D (docs/getting-started/java.md). Run in a copy of
 * examples/tutorials/data:
 *
 *   java --enable-native-access=ALL-UNNAMED -cp label-anything-0.1.0.jar ../java/Java2D.java
 */
import io.github.fabianbeck.labelanything.Label;
import io.github.fabianbeck.labelanything.LabelAnything;
import io.github.fabianbeck.labelanything.LabelPlacement;
import io.github.fabianbeck.labelanything.LabelProblem;
import io.github.fabianbeck.labelanything.LabelResult;
import io.github.fabianbeck.labelanything.LabelText;
import io.github.fabianbeck.labelanything.Leaders;
import io.github.fabianbeck.labelanything.Mark;
import io.github.fabianbeck.labelanything.Point;
import java.awt.Color;
import java.awt.Font;
import java.awt.FontMetrics;
import java.awt.Graphics2D;
import java.awt.RenderingHints;
import java.awt.geom.Ellipse2D;
import java.awt.geom.Line2D;
import java.awt.image.BufferedImage;
import java.io.File;
import java.util.List;
import javax.imageio.ImageIO;

public class Java2D {
  record Town(String name, double x, double y) {}

  public static void main(String[] args) throws Exception {
    List<Town> towns = List.of(new Town("Bamberg", 200, 110), new Town("Forchheim", 214, 128),
        new Town("Herzogenaurach", 206, 142), new Town("Erlangen", 219, 145), new Town("F\u00fcrth", 214, 158),
        new Town("N\u00fcrnberg", 226, 160), new Town("Schwabach", 220, 172), new Town("Ansbach", 170, 185));
    BufferedImage image = new BufferedImage(480, 320, BufferedImage.TYPE_INT_RGB);
    Graphics2D g = image.createGraphics();
    g.setRenderingHint(RenderingHints.KEY_ANTIALIASING, RenderingHints.VALUE_ANTIALIAS_ON);
    g.setRenderingHint(RenderingHints.KEY_FRACTIONALMETRICS, RenderingHints.VALUE_FRACTIONALMETRICS_ON);
    g.setColor(Color.WHITE);
    g.fillRect(0, 0, 480, 320);
    g.setColor(Color.BLACK);

    // --8<-- [start:measure]
    Font font = new Font("SansSerif", Font.PLAIN, 12);
    FontMetrics metrics = g.getFontMetrics(font);
    LabelProblem.Builder problem = LabelProblem.builder()
        .canvas(480, 320).fontSize(font.getSize())
        .leaders(Leaders.straight()).defaultMark(Mark.circle(3));
    for (Town town : towns) {
      g.fill(new Ellipse2D.Double(town.x() - 3, town.y() - 3, 6, 6));
      Label label = Label.text(town.name())
          .size(metrics.stringWidth(town.name()), metrics.getHeight());
      problem.item(town.name(), town.x(), town.y(), label);
    }
    // --8<-- [end:measure]

    // --8<-- [start:draw]
    LabelResult result = LabelAnything.place(problem.build());
    for (LabelPlacement p : result.placed()) {
      if (p.leader() != null) {
        List<Point> line = p.leader().points();
        for (int i = 1; i < line.size(); i++) {
          Point a = line.get(i - 1);
          Point b = line.get(i);
          g.draw(new Line2D.Double(a.x(), a.y(), b.x(), b.y()));
        }
      }
      LabelText text = p.textLayout();
      g.setFont(font.deriveFont((float) text.fontSize()));
      for (int i = 0; i < text.lines().size(); i++) {
        g.drawString(text.lines().get(i),
            (float) (p.box().x() + text.xOffsets().get(i)),
            (float) (p.box().y() + text.baselineOffsets().get(i)));
      }
    }
    ImageIO.write(image, "png", new File("towns.png"));
    // --8<-- [end:draw]
    if (result.stats().placed() != towns.size() || result.placed().stream().noneMatch(LabelPlacement::hasLeader)) {
      throw new AssertionError(result.json());
    }
    System.out.println("ok: " + result);
  }
}
