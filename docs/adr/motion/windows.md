# Windows

With `canvas.overscan` the canvas is a window on a larger drawing, so a label at the border
of a view that pans and zooms keeps its place and is cut there.

## Context
A canvas keeps its labels inside, which suits a chart, whose edge is the edge of the
picture. At the edge of a map's view, a label changed sides as its point came near, and
went with its point while half of it still showed.

## Decision
- **`canvas.overscan`** (spec §2.3): the canvas grown by the overscan is solved like the
  view, and the canvas bounds neither labels nor leaders; the host cuts what it draws at
  the edge. `canvas.region` still bounds the labels of a map that ends somewhere.
- **Points beyond the overscan are marks only**, so that labels keep off points that come
  into view next.
- **Areas are passed whole**: a name's place belongs to the country, not to the part in
  view.
- **The map helpers are windows.**

## Consequences
On a pan over 600 points, 2.2 % of the labels at the border change their place per step
instead of 10.2 %, and none goes while in view; pinned labels end the rest (ADR
motion/pinned-labels). The items of the overscan cost solve time.

## Alternatives
- **`canvas.allow_outside`**: no edge either, but the grids end at the canvas, and a
  region bounds nothing.
- **A soft `canvas_edge`**: the label still changes sides, a little later.
