# Windows

With `canvas.overscan` the canvas is a window on a larger drawing: labels are placed as
if the drawing went on beyond its edges, so a label at the border of a view that pans and
zooms keeps its place and is cut there.

## Context
A canvas keeps its labels inside, which suits a chart, whose edge is the edge of the
picture. The view of a map is not such an edge. There a label changed sides as its point
came near the edge, and went with its point while half of it still showed.

## Decision
- **`canvas.overscan`** (a length; default `null`, labels stay inside): the canvas grown
  by the overscan is solved like the view, and the canvas bounds neither labels nor
  leaders (spec §2.3). The host cuts what it draws at the edge.
- **Points beyond the overscan are marks only** (reason `outside`), unless their label
  still shows. Hosts pass them so that labels in the overscan keep off points that come
  into view next.
- **`canvas.region` bounds the labels of a window**: a map that ends somewhere keeps its
  names inside.
- **Areas are passed whole**: a name's place belongs to the country, not to the part in
  view. On a region map (ADR obstacles/regions) such an item names its home
  (`item.region`).
- **The map helpers are windows** (Leaflet, MapLibre, sigma.js), with an overscan of 8
  times the font size; `overscan: false` gives the labels of a canvas.

## Consequences
On a pan over 600 points, 2.2 % of the labels at the border change their place per step
instead of 10.2 %, and none goes while in view; while the view is only panned, pinned
labels end the rest (ADR motion/pinned-labels). It costs the labels of the overscan:
96 px around 800 × 600 px are three quarters more items.

## Alternatives
- **`canvas.allow_outside`**: no edge either, but the grids end at the canvas, and a
  region bounds nothing.
- **A soft `canvas_edge`**: the label still changes sides, a little later.
