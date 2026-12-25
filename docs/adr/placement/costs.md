# Coverage costs

Coverage costs count what a label hides in em², so a weight is the price of hiding one em²
of a class, whatever the label's size.

## Context
A label may cover soft classes, such as the lines and points of a chart, at a cost. Charged
as a fraction of the label, a thin line across a long label costs little: covering data is
cheaper than any other place, and a long label hides more for the same cost than a short
one.

## Decision
- A label pays `weight × covered area / em²` per class, a leader
  `weight × covered length / em` (spec §8): hiding one em² of a class of weight 1 costs as
  much as a leader.
- An em² of points costs 1 in the presets `auto` and `scatter`, and an em² of ink the same in
  `scatter`, since a picture does not tell which of its ink is points. Internal labels of
  points pay nothing, since their mark already hides what lies under them.
- An em² of lines costs 3 in `auto`, `scatter` and `graph`: a thin line under a name covers
  little of it and still strikes it through from end to end.
- The `illustration` preset, for callouts in the margins, charges an em² of the picture as
  much as a leader.

## Consequences
A weight means the same for every label size. Over the benchmark, labels hide 18 % fewer
points and 19 % less line length than with fractions. With lines at 3 instead of 1, 359 of
the 1,543 labels on its charts and graphs lie on a line instead of 423, as many are placed,
and 366 instead of 350 have a leader. In illustrations most callouts stand in the margins,
while regions in the middle of a picture keep their labels close by.

## Alternatives
- **Ink at 2 in `scatter`**: labels cover a third as many dots as at 1, but pale fills count as
  ink too, and labels leave shaded regions for places on leaders.
- **Hard points and lines, or hard ink for illustrations**: a tenth fewer readable labels,
  and a region in the middle of a picture could never be named.
- **Leaders around points and lines**: half the coverage, but many more labels on leaders
  and fewer readable.
