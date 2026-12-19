# Coverage costs

Coverage costs count what a label hides in em², so a weight is the price of hiding one em²
of a class, whatever the label's size.

## Context
A label may cover soft classes, such as the lines and points of a chart, at a cost. When
that cost is the covered fraction of the label, a thin line across a long label is a
small fraction of it: covering data is cheaper than any other place, and a long label
hides more for the same cost than a short one. Labels then lie on the lines of line
charts and on the points of scatterplots.

## Decision
- A label pays `weight × covered area / em²` per class, a leader
  `weight × covered length / em` (spec §8). Hiding one em² of a class of weight 1 costs as
  much as having a leader (`weights.leader`).
- Internal labels of point items pay no soft class costs: their mark already hides what
  lies under it.
- The default weights are set for this unit: `avoid.label.ink` 0.1 and `avoid.leader.ink`
  0.05.
- The `illustration` preset, meant for callouts in the margins, sets ink to 1.0 for
  labels: an em² of the picture costs as much as a leader. At 0.15 every callout of the
  two benchmark illustrations sat on the picture.

## Consequences
A weight means the same for every label size. Over the benchmark, labels hide 18 % fewer
points and 19 % less line length than with fractions. In illustrations most callouts
stand in the margins, while regions in the middle of a picture keep their labels close
by.

## Alternatives
- **Hard ink for illustrations**: a region in the middle of a picture with no free space
  nearby could never be named.
