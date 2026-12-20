# Label Anything — specification v1

Status: normative for `label-anything` 0.x. The JSON Schemas in `schema/` define the
syntax, `defaults.md` the default values, `presets/` the presets, `expr.peg` the
expression language. This document defines the **semantics** that every implementation
(Rust core, TypeScript core, and everything built on them) must follow. Section numbers
§x.y refer to the original design brief and are kept stable.

The key words MUST, SHOULD and MAY are used as in RFC 2119.

---

## 1. Overview

One problem goes in, one result comes out:

```
result = place(problem)            // problem.v1.json -> result.v1.json
report = validate(problem)         // { valid, errors[], warnings[] }
```

Pipeline: `validate → normalize → measure label variants → priority (font classes:
rescale and measure again) → prepare obstacles → candidates → greedy (+ ladder) → local
search → fan labels → boundary columns → uncross repair → verify → finalize`.

Two implementations (Rust, TypeScript) MUST satisfy the conformance suite
(`conformance/`). Results need not be bit-identical, but hard-constraint guarantees MUST
be identical, and the algorithms are specified here so that they agree closely. Where
this document says *identical*, the two implementations MUST produce the same bits for
the same input (it is tested).

---

## 2. Values, units, coordinates

### 2.1 Lengths

A length is a JSON number (pixels) or a string `<number><unit>`:

| unit | meaning |
|---|---|
| `px` | pixels |
| `pt` | 4/3 px |
| `em` | the font size (px) of the label the length is resolved for (after its font class, §9.4) |

Lengths that are not tied to one label (`canvas.padding`, `placement.boundary.margin`,
`solver.grid_cell`) resolve `em` against `defaults.font.size`. Parsing happens in one
place (`units` module). Invalid unit strings are validation errors (`code: "unit"`).

### 2.2 Coordinates

Canvas pixels, origin top-left, y down. Input coordinates (anchors, absolute item
polygons and paths, area polygons, the points of line anchors, vector obstacles,
`priority.focus`) are mapped by

1. `transform` `[a,b,c,d,e,f]` if present: `x' = a·x + c·y + e`, `y' = b·x + d·y + f`;
2. then, if `y_axis = "up"`, `y'' = canvas.height − y'` (requires `canvas`).

Radii, widths, sizes, offsets and `relative` mark geometry are pixel lengths and are
never transformed: a mark's `r`, `rx`, `ry`, `w`, `h`, the `width` of a line anchor, the
radius of a vector layer's
`points` and `circles`, the stroke `width` of its `polylines` and the sizes of its
`shapes`. A vector layer's `rects` (`[x, y, w, h]`) are geometry, not sizes: the corners
`(x, y)` and `(x + w, y + h)` are both mapped, so the extent scales with `transform` (and
a rotating or shearing `transform` maps the rect to the parallelogram of its four
corners). SVG and raster backgrounds are in canvas pixels (see §4). Output is always
canvas pixels, y down.

Angles: mark rotations are degrees **clockwise on screen** (SVG `rotate`). Leader angles
(`leaders.angles`) are degrees **counter-clockwise from +x as seen on screen** (0 = right,
90 = up); the screen direction vector of angle θ is `(cos θ, −sin θ)`.

### 2.3 Canvas

If `canvas` is absent, the canvas is taken from the first raster source (`width/scale`,
`height/scale`), else from the first SVG source (its viewport size), else the problem is
**unbounded**: there is no `canvas_edge` class and the working extent is the bounding box
of all geometry grown by `max(placement.max_distance · f, 20 em)`, with f the largest
factor of the ladder's `distant:f` steps (§10.1; 1 without one).

`canvas.padding` shrinks the label area: labels must lie inside
`[p, W−p] × [p, H−p]` (or inside `canvas.region` shrunk by `p`) unless
`canvas.allow_outside`. This is the `canvas_edge` class. Leaders may leave the region,
but not the canvas.

**Windows.** With `canvas.overscan` (a length, not `null`) the canvas is a **window** on
a larger drawing, as the view of a map that pans and zooms (ADR motion/windows). The
drawing goes on beyond the canvas edges: the host passes the items and obstacles up to
`overscan` beyond them, areas and lines whole, and cuts the labels and leaders it draws
at the edges. Then:

* The canvas bounds neither labels nor leaders. Labels must lie inside `canvas.region`
  shrunk by the padding when a region is given: the bounds of the whole drawing in canvas
  coordinates, which may reach beyond the canvas. Without a region there is no label
  area: no `canvas_edge` class and no edge term (§8).
* The **working extent** is the canvas grown by `overscan` on every side. The grids
  (§4.1) cover it, so a label is placed in the overscan as it is on the canvas, and keeps
  its place when the view moves it across an edge.
* Beyond the working extent, as beyond the canvas with `allow_outside`, the exact tests
  hold (§4.3) and the grids are empty: no coverage costs, no free-space seeds.
* An item with a point anchor whose mark lies entirely beyond the working extent (its
  bounding box does not touch it; not an area or a line anchor, which are passed whole)
  is a **mark only**: it gets no candidates and no label
  (reason `outside`, §9.3), and its mark counts like every item's. Not so while its
  warm-start box (§6.7) touches the canvas: a label that still shows is not taken away
  because its point has gone far. A host passes the
  points about a label's reach beyond the overscan: the labels placed in the overscan
  then keep off marks that are yet to come in, and need not make way for them later. The
  `auto` preset's crowding rule (§6.6) counts the other items only.

Everything else that refers to the canvas keeps to it: the default `priority.focus`, the
sides of the boundary model (§6.6), the position of raster backgrounds. Only
`priority.budget.max_ink_fraction` counts the labels of the whole working extent, as a
fraction of its area.

`canvas.background` (default white) is the colour of the canvas where no raster lies. It
only enters the backdrop luma of the `contrast` cost term (§4.6, §8): labels avoid
straddling the edge between a dark raster and a light canvas.

### 2.4 Merging defaults and presets

Effective options = `defaults.md` ← aggressiveness level ← `presets/<preset>.json#options`
← problem. Objects merge recursively; arrays and scalars replace. Maps keyed by class
(`avoid.label`, `avoid.leader`) merge per key. Preset `none` contributes nothing.

**Aggressiveness** (`placement.aggressiveness`; ADR placement/aggressiveness): how hard the
engine tries to place every label, in three levels. The level is the problem's
`placement.aggressiveness`, else the preset's, else `medium`. Its column of the
aggressiveness table in `defaults.md` replaces the defaults of the options it lists
(`degrade`, `placement.max_distance`, `placement.fan`, `placement.distant_refine`,
`defaults.margin`); a preset or the problem that sets one of them overrides it, as it
overrides any default. No level changes the type size.

* `high`: as `medium`, with less room around every label (a label margin of 0.1 em, §4.4,
  so 0.2 em between labels) and the refined search for leader directions
  (`placement.distant_refine` 1, §6.4).
* `medium` (default): every means that keeps a label clear of what it may not cover and
  nearer to its own mark than to any other at its type size — distant labels from the
  ladder, up to 8 em away where none is free within 4 em (`distant:2`, §6.4), and fan
  columns (§6.8).
* `low`: no distant labels from the ladder and no fan columns; the distant labels of the
  models within 2.5 em; a label margin of 0.3 em (§4.4), so 0.6 em between labels.

---

## 3. Items

### 3.1 Identity and order

`items[i].id` defaults to `String(i)`. Ids MUST be unique (`duplicate_id`). The input
index `i` is the item's *input order*.

### 3.2 Marks (item geometry)

`anchor.mark` (default `defaults.mark`, a circle of radius 2) is the geometry of the
labeled feature. The anchor point `(x, y)` is the shape's **reference point**:

| shape | geometry | reference point |
|---|---|---|
| circle | disc of radius `r` | center |
| ellipse | `rx`, `ry`, rotated by `rotation` (deg, clockwise) about the center | center |
| rect | `w × h`, corner radius `corner_radius`, rotated about the center | center |
| polygon | `points` (+ `holes`); absolute input coords, or px offsets if `relative` | the anchor as given |
| path | SVG path data, flattened to polygons (tolerance 0.25 px) | the anchor as given |
| icon | `w × h` box placed so that its `tip` (default `[w/2, h]`) is on the anchor; optional `silhouette` | the tip |
| from_svg | geometry of the SVG element(s) with `svg_id` / matching `selector` | the anchor as given |

Every mark is an obstacle of the reserved class `items` (§4.4). The `holes` of a polygon
mark and of an area anchor are cut out whichever way they wind: a hole wound like the
outer ring (signed area of the same sign) is reversed before use, so that the non-zero
rule leaves it empty.

### 3.3 Shape kernel

Every implementation provides the same operations on shapes, with identical algorithms:

* `bbox()`; `contains(p)`; signed `distance(p)` (negative inside);
* `support(d)`: the point of the shape that is extreme in direction `d` (for an edge or
  flat side: the point of that edge closest to the reference point's projection);
* `boundary_point(dir)`: first boundary hit of the ray from the reference point;
* `offset(o)`: Minkowski inflation by a disc of radius `o` (support point
  `support(d) + o·d/|d|`, exact for all shapes);
* `intersects_rect(r)`, `intersects_segment(s)`, `rasterize(grid)`.

Concave shapes use their convex hull for `support` (labels touch hull vertices, which
are true boundary points) and their true outline for containment, distance and
intersection tests.

---

## 4. Obstacles

### 4.1 Grid

Cell size `c = solver.grid_cell`, or `auto` = `clamp(min_font_size / 4, 1, 4)` where
`min_font_size` is the smallest effective font size of all labels. The grid covers the
working extent, `W × H` px — the canvas, in a window the canvas grown by the overscan,
without a canvas the unbounded extent (§2.3) — with `cols = ceil(W / c)`,
`rows = ceil(H / c)` cells, origin at the extent's top-left (the canvas origin, without
overscan).

The grid has at most 16 000 000 cells. When the `auto` cell size would exceed that (a
canvas of more than about 16 000 × 16 000 px), `c` becomes `max(c, sqrt(W·H / 16·10⁶))`
and is then multiplied by 1.25 until `cols · rows` fits. An explicit `solver.grid_cell`
that exceeds the limit, and a working extent that is not finite, are errors
(code `limit`).

Every class that occurs and is not `ignore` for both labels and leaders gets one
**coverage grid**: `u8` per cell, `0..255` = fraction of the cell covered (`255` = full).
A cell touched by geometry never stores 0 (minimum 1), so "any coverage" is
conservative. From each coverage grid a **summed-area table** (SAT) of `u32` values is
built with wrapping arithmetic (rectangle sums are exact as long as the true sum
< 2³², which holds for any grid up to 16.8 M cells).

**Covered area** of an axis-aligned rectangle `R` for class `k`: the integral of the
piecewise-constant coverage over `R`, computed exactly from the SAT by splitting `R`
into a 3 × 3 arrangement of interior, edge and corner blocks with fractional weights
(16 SAT lookups). In px²: `sum / 255 · c²`.

### 4.2 Vector rasterization

Own rasterizer, identical in all implementations: every primitive is rasterized with
**4 × 4 supersampling** per cell (sample positions at `(i + (2s+1)/8)·c`, s = 0..3) into
the class grid (coverage = samples inside / 16, scaled to 0..255, combined with `max`).
Primitives: discs (points, circles), axis-aligned rects, polygons (non-zero or even-odd),
polylines as **capsules** of the stroke width, shapes via their outline polygon.
Additionally every cell intersected by the primitive's exact geometry but with 0
samples inside gets coverage 1 (conservative touch).

### 4.3 Exact layers

Hard tests against vector geometry are **exact**: vector primitives of classes that are
hard for labels or leaders, all item marks, and the dynamic layers `labels` and
`leaders` are kept in uniform-grid spatial indexes and tested with exact geometry
(rect–circle, rect–polygon, rect–capsule, segment–segment, …). Raster-derived classes
are tested on their grid: a rectangle "touches" a raster class iff its covered area > 0.

### 4.4 Classes

* `items`: all item marks (their true shapes; area and line anchors contribute their dot
  only, see §6.5 and §6.5a).
* `labels`, `leaders`: placed labels and leaders (dynamic, exact).
* `canvas_edge`: outside of the label area (§2.3).
* `ink`, `text`: produced by SVG/raster backgrounds (and usable in vector layers).
* any other string: user classes.

`avoid.label[k]`, `avoid.leader[k]` give `"hard"`, `"ignore"` or a weight `w ≥ 0`; the
key `"*"` is the default for classes not listed. Unknown classes in `avoid` (not present
in any source and not reserved) produce a validation **warning** `unknown_class`.

**Marks of less important items** (`lower_items`, ADR priority/lower-items). The key `lower_items` of
`avoid.label` and `avoid.leader` (not a class; `"*"` does not set it) is the policy for
the marks of items `j` of lower priority key than the label's item `i` (§9.1:
`key(j) < key(i)`; never members of `i`'s group, §5.7); without it they follow `items`.
A soft `lower_items` counts its own coverage cost instead of that of `items` (§8). When
`avoid.label.lower_items` is given and not hard, a label of `i` that overlaps the mark
of a less important `j` (the exact test of `items`) **excludes every label of `j`**: the
two labels conflict like overlapping labels, whatever `avoid.label.labels` says. A
covered mark thus stays unlabeled, never wrongly attributed, and the labels of the
important items may claim the space of the marks around them — a hub keeps its label
in a dense region instead of losing it to the marks of minor items nearby. A label beside
its own mark may hide such a mark, but not stand beside it or partly on it where a place
beside its mark avoids that (own mark nearest, below).

**Label margin and spacing** (`defaults.margin`, 0.2 em, 0.3 em with aggressiveness `low`
(§2.4); `defaults.spacing`, twice the margin unless set; ADR placement/margin). Hard
`labels` and `items` keep a label away from what is not its own, while it touches its own
mark at `placement.offset`. An item's **label gap** `g` is its spacing, at least its
margin: `g = max(spacing, margin)`, with `spacing = 2m` when `defaults.spacing` is `null`
(the default: 0.4 em).

* With `avoid.label.labels` hard, two labels conflict when their boxes come closer than
  the larger label gap of their items, `g`: `dist(box_a, box_b) < g − EPS` (boxes `g`
  apart up to rounding, as in stacked columns, do not). With `g ≤ EPS`, their interiors
  must not overlap (exact shapes). With the default padding (0.15 em) the letters of two
  labels stand at least 0.7 em apart, farther than the lines of one label (§5.2: a line
  pitch of 1.2 em less the ink of the lines).
* With `avoid.label.items` hard, a label (not internal) overlaps no other item's mark and
  keeps its item's margin `m` from it: it is infeasible when `dist(mark_j, box) < m − EPS`
  and `dist(mark_j, box) < dist(mark_j, bbox(mark_i))` — never more than the other mark
  keeps from the bounding box of its own mark, so that items on top of or right next to
  each other can still be labeled.
* Warm-start candidates (§6.7: an item's warm-start box at any size, and its nudges)
  keep half the gap and the margin: two of them conflict below `g / 2`, and one is
  infeasible below `m / 2` from another mark. A label stays where it is until its
  neighbours come closer than half that, but takes a new place only with the whole of it.

**Own mark nearest** (`placement.own_nearest`, default `true`; ADR placement/margin). A label
without a distant leader — an adjacent or slider label, with or without a stub (§6.9) —
comes no closer to the mark of another item than to its own, and without a stub it is
nearer to its own by its margin: it is infeasible when
`dist(mark_j, box) < dist(mark_i, box) + s − EPS` for an item `j` (not a member of `i`'s
group) whose mark the label may not cover (`items`, or `lower_items` for a less important
`j`, hard), where `s = min(m + (k − m) · max(0, f_j − f_i), |p_j − p_i|)` for a label
without a stub (`m` its margin and `k` its side margin `defaults.side_margin`, 0.5 em, at
least `m`, both at half for warm-start candidates; `k = m` for an area or line item's mark, its dot;
`p` the marks' reference points) and `s = 0` for one with a stub. `f` says how squarely a
mark lies beside a side of the box: for the offset `(dx, dy)` of its reference point from
the box (0 along an axis where the point lies within the box's extent),
`f = |dx² − dy²| / (dx² + dy²)`, and 1 for an offset of 0: 1 straight across a side, 0 on the
diagonal of a corner. A reader takes a label for the label of the mark nearest to it; one
about as near to another mark could be that one's, unless a stub says whose it is. A mark
beside the middle of a side stands where its own label would go, one at a corner does not:
a mark more squarely beside the label than the label's own mark must be farther by up to
the side margin — a label hanging below and left of its mark's corner does not start right
beside another point. Marks closer together
than the margin need only the distance between them: a label of one of two coincident
marks may stand anywhere, one of two marks 1 px apart on the side away from the other.
Internal labels lie on their own mark, and the leader of a distant label says whose it is:
they are exempt. The margin above lets a mark that overlaps or touches the own mark come
closer than the margin; this rule still keeps it farther than the own mark.

The rule holds against the **marks of less important items that the label may cover** as
well (`avoid.label.lower_items` given and not hard; ADR priority/lower-items), by the same
test without the side margin (`k = m`), unless the label hides the mark: a mark is hidden
when its bounding box lies inside the label box and the label overlaps it, which excludes
every label of its item (above). Such a label hides a less important mark entirely or is
clearly nearer to its own: beside the mark it could be that mark's label, whether the
mark's item is labeled elsewhere or not, and a mark that shows from under the label's edge
is as good as beside it. The rule holds against these marks only for an item of which one
of the 8 fixed positions (§6.1) of its first variant hides or keeps clear of each of them
by this test with its margin: among minor marks so dense that no place beside the mark
could, the item's labels follow the rule for the marks they may not cover only, and it
keeps the place its priority gives it. Marks that are soft or ignored through `items` alone
stay outside the rule: hiding one does not stop its item from being labeled.

The rule holds against the **unlabeled points** as well (ADR placement/unlabeled-points),
unless `placement.own_nearest` is `"items"`: the discs of vector layers (`points`,
`circles`) and the closed shapes of class `points` (the circles and small markers an SVG
background puts there under the presets' rules), of classes labels do not `ignore`, whose
centre (of the bounding box) lies at least 0.5 px from every item's reference point — a
point drawn under an item's mark is that mark. The label is infeasible when
`dist(point, box) < dist(mark_i, box) + s − EPS`, `s` as above with the point's centre for
`p_j` but without the side margin (`k = m`). A point entirely inside the label box is hidden, not a competitor: what hiding it
costs is its class's cost (§8). How far the rule holds against the unlabeled points is
decided per item, by the positions of its first variant. When one of the 8 fixed positions
(§6.1) keeps clear of the points by this test with its margin, the rule holds as stated.
When none does, the points around the mark are counted: the unlabeled points whose bounding
box touches the bounding box of the 8 fixed positions' boxes, each inflated by its distance
from the mark plus the margin. More than 64 of them are a field of points so dense that no
place beside the mark could meet the rule. Whether a leader would end among as many points
is then told by the points within the reach of the item's leaders: the box `w/2 +
leaders.max_length` to either side of the item's reference point and `h/2 +
leaders.max_length` above and below it (`w × h` the box of the first variant). They are
counted on a grid of cells of `8c` from the grid origin (§4.1), `ceil(cols / 8) ×
ceil(rows / 8)` of them, each point in the cell of the centre of its bounding box (none
outside these cells): `n` points in the cells that the box overlaps, which have the area
`A`. With `n · em² > A` (more than one point per em², `em` the item's font size) the
item's labels follow the rule for items' marks only. Otherwise, and with at most 64 points
around the mark, the item's slider positions (§6.2; none without the `slider` model) count
as well as the fixed ones. When a slider position keeps clear of the points by the test
with the margin, the rule holds as stated. When none does, the rule holds with `s = 0` for
the item's labels: none of them is nearer to an unlabeled point than to its own mark,
though not by the margin. Where no place beside the mark passes even that test, the label
hides the points, takes a leader, which says whose it is, or is left out, as under any
other hard rule. With `false` the rule does not apply at all.

### 4.5 SVG backgrounds

Implemented identically by `label-anything-svg` and `@label-anything/svg` (ADR obstacles/svg) and
tested by `conformance/svg/`. All output is in canvas pixels, y down.

**Parsing.** XML 1.0 with namespaces and internal DTD entities; input that is not
well-formed is an error (`parse`). The root must be `<svg>` (SVG namespace or none,
else `invalid_value`); elements in other namespaces are never drawn. Limits (error
`limit`): 1024 nesting levels, 10⁶ elements, 2·10⁶ rendered elements after `<use>`
expansion, 8·10⁶ points; content more than 384 render levels deep (elements plus `<use>`
levels) is skipped with a `limit` warning.

**Viewport and canvas.** The root's `width`/`height` (unitless, px, pt, pc, in, cm, mm,
em = 16 px, ex, rem, %) give the viewport W × H. Percentages and missing values refer to
R = the `viewBox` size, else the canvas (if given), else 300 × 150; if exactly one of them
is missing and a `viewBox` exists, it follows the `viewBox` aspect ratio. The `viewBox` is
mapped into the viewport with `preserveAspectRatio` (all alignments, `meet`, `slice`,
`none`; default `xMidYMid meet`; a `viewBox` with width or height ≤ 0 is ignored), then
the viewport is scaled onto the canvas (non-uniform scale if the sizes differ; without a
canvas, canvas = viewport). Nested `<svg>` (x, y, width/height default 100 %, `viewBox`,
`transform`) and `<symbol>` instantiated by `<use>` (the `<use>`'s width/height override)
establish viewports the same way. Percent lengths refer to the nearest `viewBox` (else
viewport) size: x-like to the width, y-like to the height, others to √((w² + h²)/2).

**Styles.** Properties: `fill`, `stroke`, `stroke-width`, `fill-opacity`,
`stroke-opacity`, `opacity`, `fill-rule`, `display`, `visibility`, `font-size`,
`font-family`, `font-weight`, `font` (CSS only), `text-anchor`, `dominant-baseline`,
`vector-effect`. Priority (lowest first): presentation attributes, `<style>` rules
(by specificity, then source order; rules whose selector is outside the subset below, or
uses a pseudo-class, are dropped; @-rules are skipped), inline `style`, `!important`
rules, inline `!important`. Invalid values are ignored; `inherit`, `initial`, `unset`
work. All properties but `opacity`, `display` and `vector-effect` inherit; `opacity`
multiplies down the tree. A paint is *none* for `none`, colours with alpha 0
(`transparent`, `rgba(…, 0)`, `#rgba`, …) and `url(#id)` with a missing target and no
fallback; existing paint servers and `currentColor` count as opaque. An element is
**filled** if fill alpha × `fill-opacity` > 0 (images: always; `<line>`: never),
**stroked** if stroke alpha × `stroke-opacity` > 0 and `stroke-width` > 0, and **drawn**
if it is rendered (not `display:none`, not inside `<defs>`, `<clipPath>`, `<mask>`,
`<marker>`, `<pattern>`, `<symbol>` or other non-rendering elements unless instantiated by
`<use>`), its `visibility` is `visible` and the product of opacities is > 0.

**Geometry.** Drawn shapes (`rect` with `rx`/`ry`, `circle`, `ellipse`, `line`,
`polyline`, `polygon`, `path` with all commands, `image`) produce a polygon (one ring per
subpath, with the fill rule) if filled (never for lines), and a capsule polyline per
subpath if stroked, of width `stroke-width · √|det CTM|` (`vector-effect:
non-scaling-stroke`: unscaled). `<image>` is its `x/y/width/height` rectangle (no
intrinsic size). `<use>` (`href` or `xlink:href` to an element of the same document;
missing, external and circular references are skipped with an `ignored` warning) renders
its target with `transform · translate(x, y)`; styles inherit from the `<use>`.
`<switch>` renders its first child without `requiredExtensions` whose `systemLanguage`
(if any) includes English, skipping `<foreignObject>`; `<a>` acts like `<g>`. Not
modelled: clipping, masks, filters, markers, dashes, transparency inside gradients or
patterns, `<foreignObject>` content, external resources.

**Flattening** (tolerance `tolerance`, default 0.25 px): quadratic and cubic Béziers are
transformed to canvas px and split into n uniform parameter steps, n = ⌈√(k·M/tol)⌉,
M = maxᵢ |Pᵢ − 2Pᵢ₊₁ + Pᵢ₊₂|, k = ¼ (quadratic) or ¾ (cubic). Elliptical arcs (SVG
implementation notes F.6.5; radii that are too small are scaled up and the centre is the
chord midpoint), circles, ellipses and rounded corners are sampled uniformly in their
angle with n = max(⌈|Δθ| / (2·acos(1 − tol/r))⌉, ⌈|Δθ| / 90°⌉), r = the largest singular
value of CTM · R(φ) · diag(rx, ry); n ≤ 4096. All vertices lie on the exact curve and
the polyline is within `tol` of it.

**Text boxes.** Whitespace in a `<text>` collapses to single spaces and is trimmed at
both ends (`xml:space="preserve"`: tabs and newlines become spaces). `<tspan>`, `<a>` and
`<textPath>` content is laid out in order; the first value of `x`, `y`, `dx`, `dy`
(lengths, em, %) positions it, and an absolute `x` or `y` starts a new chunk. A run spans
`measure(text, font_size, first font family, weight)` horizontally and the measuring
font's ascent above / descent below the baseline (`dominant-baseline` `middle`,
`central`, `mathematical`: centred on y; `hanging`, `text-top`, `text-before-edge`: top at
y; `ideographic`, `text-bottom`, `text-after-edge`: bottom at y). The engine measures SVG
text with the bundled fonts (§5.2): their advances, and their ascender and descender
(1.069 em and 0.293 em, the vertical extent of a label line), as a browser's `getBBox`
does; an SVG parser without fonts uses 0.55 em per code point, 0.8 em and 0.2 em.
`text-anchor` shifts a chunk by 0, ½ or 1 times its advance. The box of each chunk (union of its visible,
painted runs) is transformed by the CTM; its axis-aligned bounding box is the `Rect`
primitive, attributed to the `<text>` element.

**Boxes and attribution.** Every rendered element has a geometry bbox (without stroke
width; ignoring visibility, paint and opacity, like `getBBox`): its own geometry or the
union over its rendered descendants (for `<use>`: its instance). Geometry drawn through
`<use>` is attributed to the **outermost** `<use>`: classification, `from_svg` lookups
and selectors see that element, never the referenced ones.

**Classification.** Primitives are classified by the first rule of `classes` (else the
preset's `svg_classes`) whose selector matches the element they are attributed to, else
by `default_class`; class `ignore` drops them. Selector subset (also for `from_svg`):
type selectors (case-sensitive), `*`, `.class`, `#id`, `[attr]`, `[attr=value]` (value
quoted or not, exact match), `[attr^=value]`, `[attr$=value]`, `[attr*=value]` (prefix,
suffix, substring; an empty value matches nothing), compound selectors
(`circle.outlier[data-k=1]`), descendant (whitespace) and child (`>`) combinators, comma
lists, CSS escapes, and the pseudo-classes
`:small` (element bbox ≤ 16 px in both dimensions), `:background` (bbox ≥ 90 % of the
canvas in both dimensions), `:filled` and `:unfilled`. Anything else (sibling
combinators, the `~=` and `|=` operators, attribute flags, other pseudo-classes and
pseudo-elements) is a `pattern` error.

**Regions.** `regions` (a selector, or rules `{selector, region}`) puts the fills of the
matching elements on the region map (§4.8), whatever their class: `{"selector":
".land path", "class": "ignore"}` with `"regions": ".land path"` makes every country of a
map a region without making it an obstacle.

`auto_mark_items: true`: items with `svg_id` take their mark geometry from that SVG
element (as `from_svg`), and that element is removed from its class. A `from_svg` mark is
the element's outline: per drawn shape its fill polygon, else its text boxes, else its
stroke capsules.

### 4.6 Raster backgrounds

The raster is decoded to RGBA8 (PNG, JPEG, WebP where available, or raw `rgba`) and
mapped onto the canvas with `scale` raster px per canvas px at `offset`. Modes produce a
per-pixel value in [0,1], which is area-averaged into the grid:

* `ink`: background colour = most frequent colour of the border pixels (quantized to 5
  bits per channel; ties → lowest quantized value), or `ink.background`. A pixel is
  composited over the background colour by its alpha and is ink (1) iff its OKLab
  distance to the background exceeds `ink.threshold`. After averaging, coverage is
  dilated by `ink.dilate` cells (3×3 max filter applied `dilate` times).
* `alpha`: 1 iff alpha/255 > `alpha.threshold`.
* `cost`: `1 − luma` of the pixel composited over white (`luma` = Rec. 709 of the sRGB
  values), or `luma` with `cost.invert`.
* `classmap`: each pixel goes to the class of the palette colour within
  `classmap_tolerance` (OKLab) of it (nearest wins, ties → first listed); background
  pixels (as in `ink`) are ignored; other pixels go to `ink` or nowhere (`unmatched`).
* `saliency`: Sobel gradient magnitude of the luma plus local contrast (|luma − 5×5 box
  mean|), each divided by its maximum over the image, averaged.

The rest of this section makes these rules exact. Decoding of PNG and raw RGBA, every
mode, the area averaging and the quantization are *identical* in all implementations
(reference: the `label-anything-raster` crate; tests: `conformance/raster`). Arithmetic
is IEEE-754 binary64 with `+ − × ÷ sqrt` only, evaluated in the order written
(left to right), plus exact integer arithmetic.

**Sources.** `source` is a `data:` URL (prefix and `;base64` marker case-insensitive,
media type not interpreted, payload base64 or percent-encoded) or bare base64; file
paths are resolved by the host. `rgba.data` is base64 of exactly `width·height·4` bytes.
Base64 accepts the standard and the URL-safe alphabet, ignores ASCII whitespace, and
allows padding only when it completes the last quantum (only whitespace may follow
it); a final quantum of one character is an error. Formats are recognized by
signature.

**PNG decoding** (the reference decodes with the Rust `image`/`png` crates; the
TypeScript decoder reproduces them): colour types 0/2/3/4/6, bit depths 1–16, Adam7.
Grey below 8 bit is scaled by `255 / (2^bits − 1)`, 16-bit samples become
`(v + 128) div 257`; palette indices beyond PLTE are opaque black; a palette `tRNS`
longer than the palette is ignored; a grey/RGB `tRNS` colour (compared on the low byte
of each sample below 16 bit) gets alpha 0. Gamma, colour profiles and APNG frames are
ignored (the default image is used). IHDR must come first; a PLTE length outside 3–768
or not a multiple of 3, duplicate IHDR/PLTE, unknown critical chunks before the image
data, IEND before IDAT and a CRC mismatch in a critical chunk are errors; ancillary
chunks with a bad CRC or content are ignored (the first valid `tRNS` before IDAT
counts). Only the first IDAT sequence is read; it must be followed by a complete chunk
header (length and type). The zlib header is checked, Adler-32 is not, and compressed
data beyond the image is ignored. An image whose expanded size (`w·h` times the bytes
per pixel after the expansion above, 2 per 16-bit sample) exceeds 512 MiB is rejected
(`limit_exceeded`) before its data is read.
JPEG and WebP are decoded where a decoder is available (Rust: `image`; TypeScript:
`createImageBitmap`); their pixels may differ between decoders.

Errors are structured, never crashes: `invalid_base64`, `invalid_data_url`,
`unsupported_format` (unknown signature), `corrupt_image`, `invalid_dimensions`,
`limit_exceeded`, `unsupported` (no decoder in this build/environment).

**Placement.** Raster pixel `(px, py)` covers the canvas square
`[ox + px/s, ox + (px+1)/s) × [oy + py/s, oy + (py+1)/s)` (`s` = `scale`,
`(ox, oy)` = `offset`); grid cell `(gx, gy)` covers
`[x0 + gx·c, x0 + (gx+1)·c) × [y0 + gy·c, y0 + (gy+1)·c)`.

**Compositing.** A pixel `(r, g, b, a)` is composited over a backdrop colour per
channel as `c' = (c·a + bg·(255 − a) + 127) div 255`, i.e.
`floor((c·a + bg·(255 − a)) / 255 + ½)` (no exact halves exist). The backdrop is the
background colour for `ink` and `classmap` and white for `cost` and `saliency`.

**Background colour** (`ink.background: "auto"`). Histogram of the border pixels (first
and last row and column, each pixel once) with alpha ≥ 128, keyed by the 5-bit
quantization `(r>>3, g>>3, b>>3)`; the most frequent key wins, ties go to the smallest
`(r5 << 10) | (g5 << 5) | b5`; the result is `(q << 3) | (q >> 2)` per channel. White if
no border pixel qualifies.

**OKLab** of an 8-bit colour. `r, g, b` are looked up in a 256-entry table holding the
sRGB EOTF of `i / 255` (`i/255/12.92` for `i ≤ 10`, else `((i/255 + 0.055)/1.055)^2.4`)
rounded once to binary64 (generated with exact arithmetic by
`tools/raster/gen_srgb_lut.py`). Then, with Björn Ottosson's matrices,

```
l = 0.4122214708·r + 0.5363325363·g + 0.0514459929·b
m = 0.2119034982·r + 0.6806995451·g + 0.1073969566·b
s = 0.0883024619·r + 0.2817188376·g + 0.6299787005·b
l' = cbrt(l), m' = cbrt(m), s' = cbrt(s)
L = 0.2104542553·l' + 0.7936177850·m' − 0.0040720468·s'
a = 1.9779984951·l' − 2.4285922050·m' + 0.4505937099·s'
b = 0.0259040371·l' + 0.7827717662·m' − 0.8086757660·s'
```

`cbrt` is deterministic: `±0`, `±∞` and NaN are returned unchanged and `cbrt(−x) =
−cbrt(x)`; for `x > 0` take the unique `k` with `u = x·8^k ∈ [1/8, 1)` (exact), start
from `y = ((0.5921815819·u − 1.385919418)·u + 1.458110692)·u + 0.3408421562`, apply three
Newton steps `y = y − ((y·y)·y − u) / ((3·y)·y)` and return `y·2^(−k)` (exact; within
1 ulp). The OKLab distance is `sqrt((ΔL·ΔL + Δa·Δa) + Δb·Δb)`.

**Pixel values.**

* `ink`: `v = 1` iff `distance(oklab(c'), oklab(bg)) > ink.threshold`, `c'` the pixel
  composited over the background colour `bg`.
* `alpha`: `v = 1` iff `a / 255 > alpha.threshold`.
* `cost`: with `n = 2126·R + 7152·G + 722·B` of the pixel composited over white (an
  integer; the Rec. 709 luma is `n / 2 550 000`), `v = (2 550 000 − n) / 2 550 000`, or
  `n / 2 550 000` with `cost.invert` (one division).
* `classmap`: the palette is the `classmap` object in document order (key order is
  significant). A pixel composited over the background colour (`ink.background`) is
  skipped if its distance to the background is ≤ `ink.threshold`. Otherwise it goes to
  the entry with the smallest distance among those within `classmap_tolerance`
  (`≤`; ties → first listed); an `"ignore"` entry drops it; without a match it goes to
  `ink` if `unmatched` is `"ink"`. The chosen class gets `v = 1`. One coverage grid is
  produced per class with non-zero coverage, in palette order of first occurrence,
  followed by `ink` for unmatched pixels if `ink` is not a palette class.
* `saliency`, on the integers `n` of `cost`: Sobel `gx`, `gy` with replicate-clamped
  neighbours (exact), `G = sqrt(gx·gx + gy·gy)`; the 5×5 window clipped to the image has
  `k` pixels with sum `S`, `C = |k·n − S| / k`; `v = (G / max G + C / max C) / 2` with the
  maxima over the whole image (a term is 0 when its maximum is 0). This is the
  normalized Sobel magnitude and `|luma − box mean|` (the luma scale cancels).

**Area averaging and quantization.** Per axis, a pixel interval `[p0, p1)` and a cell
interval `[g0, g1)` (computed as in *Placement*) have the weight
`w = (min(p1, g1) − max(p0, g0)) / c`, used iff the overlap is > 0. Then

```
h[py][gx]   = Σ over px ascending of  v(px, py) · wx(px, gx)
cov[gy][gx] = Σ over py ascending of  wy(py, gy) · h[py][gx]
```

each sum starting at +0 and adding term by term (zero terms may be skipped; they never
change a sum). The coverage byte is `q = min(255, floor(cov·255 + ½))`, and 1 if `q = 0`
but `cov > 0` (§4.1). Cells partially outside the raster simply receive less.

**Dilation** (`ink` only): a 3×3 maximum filter applied `ink.dilate` times to the
quantized grid, cells outside the grid ignored.

Inconsistent geometry (scale or cell not finite and > 0, non-finite offsets or grid
origin) yields zero coverage.

**Backdrop luma** (for the `contrast` cost term, §8). With `weights.contrast >
0` and at least one raster source, the engine also records how light the backdrop behind
the labels is, whatever the sources' modes. The backdrop grid has cells of `C = 2c` from
the grid origin, `ceil(cols / 2) × ceil(rows / 2)` of them (one per 2 × 2 grid cells).
Each backdrop cell `(col, row)` is sampled at the 2 × 2 points
`(x0 + (2·col + i + 0.5)·(C/2), y0 + (2·row + j + 0.5)·(C/2))`, `i, j ∈ {0, 1}`: the
centres of its grid cells. A sample starts with the luma numerator
`n = 2126·R + 7152·G + 722·B` of `canvas.background`. Every raster source in order
(later sources lie on top) whose pixel `px = floor((x − ox)·s)`, `py = floor((y − oy)·s)`
exists (`0 ≤ px < width`, `0 ≤ py < height`) changes it with that pixel's alpha `a` and
the numerator `n_px` of its own colour: to `n_px` if `a = 255`, to
`(a·n_px + (255 − a)·n) / 255` if `0 < a < 255`, not at all if `a = 0`. The cell's value
`v = ((n₀₀ + n₁₀) + (n₀₁ + n₁₁)) / 4` (`n_ij` of sample `(i, j)`) is quantized to
`s = min(255, floor(v / 10 000 + ½))` (the Rec. 709 luma of `cost` × 255). Sources with
inconsistent geometry are skipped. If every cell has the same `s` there is no backdrop
and the term is 0; otherwise summed-area tables of `s` (`u32`, as in §4.1) and of `s²`
(exact integer sums, below 2⁵³) are built. SVG backgrounds and vector layers carry no
colours here: they do not change the backdrop.

### 4.7 Distance transform

**Free-space seeds** are further positions of distant labels (§6.4): the places farthest
from everything a label may not cover. `placement.free_space_seeds` says when they are
made (ADR project/ablation): `auto` (default) only when the problem has a region map
(§4.8), `true` always, `false` never. Without seeds no distance transform is computed.

The exact Euclidean distance transform (Felzenszwalb–Huttenlocher) of the union of all
**static hard** classes for labels (cells with coverage > 0, the cells of the item marks
while `avoid.label.items` is hard, plus `canvas_edge` outside the label area) is computed
on the grid in cell units and stored in px. With a region map, every cell of a region (not
open) belongs to the union too: free space is open space, and the seeds of distant labels
lie in the sea, not on the land. The seeds are the local maxima of the transform: cell
centres with a clearance of at least 0.4 × the default font size that no 8-neighbour
exceeds (on a plateau, the first cell in row-major order).

### 4.8 Regions

Regions (ADR obstacles/regions) are the parts of a picture a label belongs to: the countries of a
map, the bars of a chart, the compartments of a diagram. The rest of the canvas is
**open** space — the sea, the plot's background — where any label may lie. A label
reads as naming the region it lies in, so a label should lie inside one region, its
item's own or open space, and a leader should cross few borders; three cost terms say
how much that matters (§7, §8). Regions are not obstacles; their one hard rule keeps the
labels that name a region by where they lie out of other regions (below).

**Sources**, painted in this order (later ones on top):

* SVG sources with `regions` (§4.5): a selector, or a list of rules
  `{selector, region}`. A drawn fill polygon (never a stroke or a text box) belongs to the
  nearest element, itself or an ancestor, that a rule's selector matches; the first rule
  that matches that element decides. Fills whose element and ancestors match no rule are
  not on the region map. The selectors are those of class rules; a syntax error is an
  error (`pattern`, at the selector).
* Vector layers with `region` (§4): their polygons (with the layer's fill rule), rects,
  circles (their outline, §3.3) and shapes (their outline rings; polygons with their fill
  rule), in that order; points and polylines never. A layer with a `region` and without
  a `class` adds no obstacles.

`region` (default `"each"` in SVG rules): `"each"` — every matched element (vector: every
primitive) is a region of its own; an SVG element with an `id` is the region of that
name. `"open"` — open space: it clears the regions below. `"none"` — not on the region
map (a rule that keeps a later rule from matching). Any other string — the region of
that name: all geometry with the same name, in every source, is one region. Regions are
numbered `1, 2, …` in the order of their first fill; 0 is open space.

**The region map.** One region number per grid cell (§4.1): every fill is painted in
order onto the cells whose centre `(x0 + (col + ½)·c, y0 + (row + ½)·c)` it covers under
its fill rule, as the rasterizer of §4.2 fills polygons at its sample rows (here one
sample per cell: an active edge list per cell row; edges with `y0 ≤ y < y1`, crossings
`x = x_top + (y − y_top) · slope` sorted by x then direction; a span `[xa, xb)` sets the
cells whose centre x lies in it, `ceil((xa − x0)/c − ½) ≤ col < ceil((xb − x0)/c − ½)`).
A cell takes the number of the last fill covering its centre; cells no fill covers are
open. A cell is on a **border** when one of its 4 neighbours has another number.

**Home.** The home of an item is the region named by `item.region` (a name no region has
is a warning `unknown_region`, and the rule below applies); else the region of the cell
containing its reference point (§11: point items' anchors, area items' poles, the
middle of line items' lines); when that
cell is open, the region with the most cells among those touched by the bounding box of
the item's mark grown by one cell (ties: the lower number) — the dot of a coastal city may
lie in the sea; else open space. In a window (§2.3) the pole of an area passed whole can
lie beyond the grid, where every cell reads as open: such an item names its home.

**A label box on the map.** For a box `B`, its overlap with each cell (the cell-unit
interval lengths `wx`, `wy` of the box clamped to the grid, `w = wx · wy`) is summed by
the cell's region: rows in ascending order, columns in ascending order, `A = Σ w` and per
region `a_r` (in the order the regions first occur). When no cell the box touches is on a
border, the box lies in one region: `A = (u1 − u0) · (v1 − v0)` (the box in cell units,
clamped), `a_r = A` for the region of its first cell. Then `Σ a_r²` is summed in the same
order. The **straddle** of the box is `2 · (A² − Σ a_r²) / A` (0 when `A ≤ 0`, and never
negative): `4 · Σ_{r<s} a_r · a_s / A`, the box's area for a box half in one region and
half in another, `4 · p · (1 − p)` of it for a share `p` across a border, nothing in one
region. Its **foreign** area is `Σ a_r` over the regions other than open space and the
item's home. Both are in cells²; times `c²` they are px².

**Foreign labels.** A label that names its item's region by where it lies — the label of
an area item, internal ones aside, and any label with a leader — is infeasible when its
foreign area exceeds `placement.max_foreign · A` (default 0.25): a country's name lies at
home or in open space, at most a quarter of it in other countries, and a name with no such
place is smaller, on a leader into open space, or omitted rather than misplaced. The hard
class that rejects it is `regions` (`blocking`, §9.3); only the box of a pinned solve is
exempt (§10.1). The
internal labels of area items and the labels of point items without a leader may lie in
other regions at the cost `w_foreign`: a capital near a border has its name next to its
dot, wherever that is.

**A leader on the map.** The polyline from the leader's start to its port (not an
underline) is sampled at its first point and, along each segment `a → b`, at
`a + (b − a) · k / n`, `k = 1 … n`, `n = max(1, ceil(|b − a| / c))`; the leader crosses
as many **borders** as consecutive samples lie in different regions (a sample's region
is that of its cell; outside the grid, open).

The map is built only when one of `weights.straddle`, `weights.foreign` and
`weights.leader_borders` is positive and a source has fills on it; without a map every
home is open space and the terms are 0.

---

## 5. Labels

### 5.1 Label kinds

* `text`: measured with the built-in shaper (§5.2) unless `width`/`height` are given, or
  with the host's measurement where a binding takes one (a `measure(text, font)` callback
  returning width, ascent and descent; called with the empty string for a font's vertical
  metrics; none: the built-in measurement).
* `icon`, `box`: fixed `width × height`; `shape` (`rect`, `rounded:r`, `circle`,
  `polygon` with `polygon` points) is used for exact collision tests.
* `composite`: parts laid out in a `row` (default) or `column`, `gap` (default 0)
  between consecutive parts, aligned `center` (default), `start` or `end` across the main
  axis. Text parts are single lines measured with their font (inheriting the composite's
  `font`), icon and box parts use their `width × height`; a part's own `padding` is
  ignored, the composite's `padding` (default `defaults.padding`) surrounds the whole
  row or column.

The **label box** is the content box grown by `padding` on every side. It is the
collision box and the reported `box`. Line `i` of a text label, of width `w_i`, starts at
`x_offsets[i] = padding + (W − w_i) · f` from the box's left edge and stands on the
reported baseline, where `W` is the widest line and `f` = ½ for `align: center`, 0 for
`start` and 1 for `end` (`label.align`, else `defaults.align`, default `center`): the lines of a label are centered on each other unless it says otherwise.
Host-measured lines (`width`, `height`) all start at `padding`. `x_offset` is the
padding, the left edge of the text block.

### 5.2 Text measurement

Fonts: the bundled Noto Sans subset (Regular 400, Bold 700, families `default` and
`Noto Sans`) or fonts supplied in `font.file` / registered through the API: TrueType,
OpenType (CFF) or the first font of a collection; WOFF2 only in Rust with the `woff2`
feature. A request `(family, weight, style)` resolves to the family compared ASCII
case-insensitively, else `default`, else the first registered family; within it to the
requested style if it has one (else the other); then to the nearest weight (smallest
|Δ|, ties → the lighter weight, identical entries → the latest registered). Fonts without
`head`, `hhea`, `maxp`, `hmtx` or a usable `cmap`, or with `unitsPerEm` outside 16–16384,
are rejected; a malformed `OS/2`, `GDEF`, `GPOS` or `kern` table is ignored.

**Simple shaping** (identical in all implementations, ±0.01 px tested; in practice
bit-identical):

1. *cmap*: one subtable is used, the first with the best (platform, encoding) of (3,10),
   (0,4), (3,1), (0,3) whose format is 4 or 12. Its segments (groups) are stably sorted by
   start code and the first one containing a code point maps it. Unmapped code points and
   glyph ids ≥ `numGlyphs` give glyph 0. There is no Unicode normalization and no special
   treatment of default-ignorable code points: they are measured with the glyph the
   `cmap` gives them.
2. *Advances*: the `hmtx` advance of every glyph (glyphs after `numberOfHMetrics` repeat
   the last one).
3. *GPOS kerning*: the kern lookups are the union of the lookup indices of every `kern`
   feature referenced by any script's default or language system (its feature indices
   and its required feature), in ascending order; only PairPos subtables take part (lookup
   type 2, or subtables of a type 9 lookup whose extension type is 2). Each lookup walks the
   whole glyph sequence: position `i` is skipped if its glyph is a mark (GDEF glyph class
   3) and the lookup flag has IgnoreMarks (other flags are ignored); `j` is the next
   position, skipping marks under IgnoreMarks. The first subtable that matches
   `(g[i], g[j])` — format 1: the pair is listed; format 2: `g[i]` is covered and both
   classes are below their counts, so class 0 matches too — adds the `XAdvance` of both of
   its value records, and the walk continues at `j + 1` if its ValueFormat2 ≠ 0, else at
   `j`; without a match it continues at `i + 1`. Device tables are ignored. Coverage and
   ClassDef ranges are stably sorted by start (the first containing a glyph wins);
   duplicate glyphs and pairs keep their first record.
4. *Legacy kerning*: if no language system references a GPOS `kern` feature, a `kern` table
   (Microsoft version 0 or Apple version 1.0) is one IgnoreMarks lookup whose pairs never
   skip their second glyph and whose values are summed over its format 0 subtables that
   are horizontal, not cross-stream and not minimum values (Apple: not vertical, not
   cross-stream, no variation).
5. *Width* = `(Σ advances + Σ adjustments) · size / unitsPerEm`, computed in that order
   (integers first, one multiplication and one division).

**Full shaping** (Rust: rustybuzz with its default features, so `kern` is on) is used when
`text.shaping = "full"`, or `"auto"` and the text contains a code point of U+0590–08FF
(Hebrew, Arabic, Syriac, Thaana, NKo, …, Arabic Extended-A), U+0900–0DFF (Devanagari …
Malayalam, Sinhala), U+0E00–109F (Thai, Lao, Tibetan, Myanmar), U+1100–11FF (Hangul
Jamo), U+1780–18AF (Khmer, Mongolian) or the extension blocks U+1CD0–1CFF, U+A8E0–A8FF,
U+A960–A97F, U+A9E0–A9FF, U+AA60–AA7F, U+D7B0–D7FF, U+10EC0–10EFF, U+11660–1167F,
U+11B00–11B5F. TypeScript has no full shaping and measures such texts with simple
shaping unless the host supplies `width`/`height`.

**Vertical metrics:** ascent = `hhea.ascender`, descent = `−hhea.descender` (or the
OS/2 typo metrics when USE_TYPO_METRICS, `fsSelection` bit 7, is set), scaled by
`size/unitsPerEm`.

**Ink:** a font may carry the vertical bounds of its glyphs' outlines in a private table
`LAvb` (the bundled fonts do, `tools/fonts/bounds.py`): `uint16` version (1), `uint16`
numGlyphs, then per glyph id `int16` yMin, `int16` yMax in font units, both 0 for a glyph
without outline; a table of another version, of another glyph count than `maxp`'s or too
short for its count is ignored. The **ink** of a line is the lowest yMin and the
highest yMax over its code points' glyphs (the `cmap` of simple shaping) whose yMin ≠ yMax,
scaled by `size/unitsPerEm`; a line has none when its font has no `LAvb`, when none of
its glyphs has an outline, or when it is measured with full shaping.

**Text block:** a block of `n` lines has height `top + bottom + (n−1)·line_height·size`,
where `top` is the ink top (yMax) of the first line and `bottom` the ink bottom (−yMin) of
the last line; an edge whose line has no ink, or every edge when the host measures the
vertical metrics (a measurement of the empty string, §5.1), takes the ascent or descent
instead. The baseline of line `i` is at `padding + top + i·line_height·size` from the box
top. So a box fits its letters: one line of `Alpha` is `0.76 + 0.24 + 2 × 0.15 = 1.3 em`
high with the default padding (with ascent and descent: 1.662 em), and a label above or
below its anchor stands as close to it as one beside it (ADR text/measurement).

### 5.3 Line breaking, wrapping, truncation

Positions are **code point** indices `0 … n−1` of the text; `width(s)` is the measured
width of a string (§5.2, or a host measurement). *White space* is the Unicode `White_Space`
property; *combining marks* have General_Category Mn, Mc or Me (Unicode 15.1, one table
shared by all implementations, generated by `tools/text/gen_unicode_tables.py`).

**Break opportunities.** A line may end after position `k` (`0 ≤ k < n−1`), between
`a = text[k]` and `b = text[k+1]`, iff `b` is not a combining mark and one of:

| rule | condition |
|---|---|
| space | `a` is white space other than the no-break spaces U+00A0, U+2007, U+202F |
| punctuation | `a` is one of `/ \ . _ - , ; : \|`, except between two colons (`::` breaks only after the second) and except `.` or `,` with an ASCII digit on both sides (`3.14`, `1,000`) |
| camelCase | `a` is Lowercase and `b` is Uppercase (Unicode properties) |
| acronym | `a` and `b` are Uppercase and `text[k+2]` is Lowercase (`XMLHttp` → `XML`·`Http`) |
| CJK | `a` and `b` are both in U+2E80–9FFF, U+AC00–D7AF, U+F900–FAFF, U+FF00–FFEF or U+20000–2FFFF |

There are no mandatory breaks here (line feeds are ordinary white space); a label whose
text contains line feeds is laid out by them instead (*hard breaks*, below).

**Lines.** The line `[s..e]` is the text from `s` to `e` without trailing white space. The
first line starts at the first position that is not white space; after a line ending at
`e` the next one starts after `e`, skipping white space. A blank text is one empty line.
The searches below assume that extending a line never makes it narrower: they scan in
ascending order and stop at the first candidate that does not fit, which for such widths
is the same as taking the largest candidate that fits.

`greedy(W)`: the line starting at `s` is the rest of the text if `width([s..n−1]) ≤ W`;
otherwise it ends at the last break `k ≥ s` with `width([s..k]) ≤ W` (scanning up to the
first break that does not fit). If even the first break after `s` does not fit, the line
ends inside the segment `[s..t]` (`t` = the first break `≥ s`, or `n−1`; *emergency
break*): at the last fitting `e ∈ [s, t)` that is not followed by a combining mark
(scanning up to the first that does not fit), else at the first such `e`, else at `t`.

`balanced(N, M)` (`M` optional): the candidate widths are `width([s..k])` for every line
start `s` (the first one and the one after each break) and every `k ≥ s` among the
breaks and `n−1`; with `M`, `k` runs in ascending order and stops at the first width
`> M`, and `M` is a candidate itself. Candidates narrower than the *floor* are dropped:
the widest first segment of a line, `max_s width([s..t])` over the same line starts (`t` =
the first break `≥ s`, or `n−1`), and with `M` at most `M` — below it `greedy` would end a
line inside a word, which only a segment wider than `M` may force. Sorted ascending without
duplicates, the smallest candidate `c` such that `greedy(c)` has at most `N` lines is found
by binary search
(`lo = 0`, `hi = last`; `mid = ⌊(lo + hi)/2⌋`; `hi = mid` if `greedy(c[mid])` has at most
`N` lines, else `lo = mid + 1`). The result is `greedy(c[lo])`, or `greedy(M)` if that still
has more than `N` lines.

`truncate_end(text, W)`: the text itself if it fits; else `p + "…"` for the longest prefix
`p` of `m` code points (`m = 1, 2, …` in ascending order, skipping `m` where `text[m]` is a
combining mark, trailing white space removed) such that `p + "…"` fits; `"…"` if none does.

`truncate_middle(text, W, L)`: the text is trimmed (`n` code points). If `greedy(W)` has at
most `L` lines, that is the result. Otherwise a binary search (`lo = 1`, `hi = n`, as
above) finds the smallest `r` such that `greedy(W)` of `left + "…" + right` has at most `L`
lines, where `left` is the first `⌈(n−r)/2⌉` code points, shortened while the code point
after it is a combining mark, and `right` the last `⌊(n−r)/2⌋`, shortened while it starts
with a combining mark, both without the white space next to `…`; the result is that
`greedy(W)`.

**Hard breaks.** A text label whose text contains a line feed (U+000A) has a single
normal variant: the lines between its line feeds (a carriage return right before a line
feed is dropped), as given. It has no wrap or truncation variants — neither from wrap
settings nor from the `wrap` and `truncate` ladder steps. The rest of this section applies
to texts without line feeds.

**Variants** of a text label with wrap settings (`max_width = M`, `max_lines = L`):
`L_min` = lines of `greedy(M)` (without `M`: 1, the single line). If `L_min ≤ L`, the
variants are `balanced(n, M)` for `n = L_min … min(L_min + 2, L)` without duplicates
(`wrap.balance: false`: only `greedy(M)`). If `L_min > L`, the text is truncated per
`truncate`: `end` keeps the first `L − 1` lines of `greedy(M)` and adds
`truncate_end(rest, M)` for the text from the start of line `L` on; `middle` uses
`truncate_middle(text, M, L)`; `none` keeps the whole text as `balanced(L)` without `M`
(lines may be wider than `M`; not counted as truncated), because the line count bounds
the label height. A variant reports its lines and `width(line)` of every line.
Without wrap settings the normal variant is the single line; the `wrap` ladder step adds
`balanced(n)` (no `M`) for `n = 2 … degrade_options.wrap_max_lines`, without duplicates,
without single-line results, without results with an emergency break (a line ending
neither at a break opportunity nor at the end of the text: `United Kingdom` in three lines
would split a word) and without results with a line narrower than 1.5 em of the label's
font at its scale (`France 3` in two lines would strand the `3`).

### 5.4 Label variants

A **variant** is one concrete label shape: text lines (or fixed size), font scale and
its shape penalty `shape_penalty` (sum): `0.25` per extra line, `0.5` per alternative
index + 0.5, `1.0` if truncated, `2·(1 − scale)` for shrinking. A
candidate that turns the label (§6.5) adds `|rotation| / 180`.

---

## 6. Candidates

Candidates are generated per item and variant; every candidate has a label box, an
optional leader, a model, a position rank, a degradation level and a static cost.

### 6.1 Adjacent (8 fixed positions)

For position direction `d` (top `(0,−1)`, right `(1,0)`, bottom `(0,1)`, left `(−1,0)`,
top-right `(1,−1)`, bottom-right `(1,1)`, top-left `(−1,−1)`, bottom-left `(−1,1)`), with
the shape `S` inflated by `offset` (`S ⊕ o`) and the label half-size `(hw, hh)`:

```
s = support_{S⊕o}(d)
center = s + (sign(dx)·hw, sign(dy)·hh)
```

i.e. the label's corner (diagonal positions) or side midpoint (axis positions) opposite
to `d` sits on the support point. The label touches `S ⊕ o` and does not intersect it
(exact for convex shapes; concave shapes use the hull). `position_order` gives the rank
`0..7`: `perceptual` = top, right, bottom, left, top-right, bottom-right, top-left,
bottom-left — the engine's order, which follows [Bobák et al. (2026)](https://arxiv.org/abs/2407.11996) in preferring top over
the conventional top-right; their measured order (PerceptPPO) is top, bottom, right,
top-right, bottom-right, left, top-left, bottom-left; `cartographic` = top-right, top-left,
bottom-right, bottom-left, right, left, top, bottom ([Yoeli 1972](https://doi.org/10.1179/caj.1972.9.2.99)); or an explicit list
(unlisted positions are not generated).

### 6.2 Slider

The touching positions of the label around `S ⊕ o` form a closed curve (the boundary of
the configuration obstacle `(S ⊕ o) ⊕ (−B)`). Between two angularly consecutive fixed
positions, `slider_per_quadrant` candidates are sampled at equal arc length along this
curve (excluding the endpoints). Their rank is the mean of the two neighbours' ranks
+ 0.5.

### 6.3 Internal

If `models` contains `internal` and the internal policy allows it (`auto`: prefer for
rect, ellipse, polygon, path marks and area anchors; allow for circles with
`r ≥ internal_circle_ratio × label height`; never for icons and r < that), candidates
at the pole of inaccessibility (polylabel, precision 0.5 px) and at the reference point,
accepted iff the label box grown by `inner_padding` lies inside the shape (area anchors:
§6.5). `prefer` gives
them rank −1 (before all external positions); `allow` gives rank 8.

### 6.4 Distant (with leader)

Positions on `distant_rings` rings with radii evenly spaced in
`[min_distance, max_distance]` (measured from the shape boundary), in the directions of
the leader style (`straight`: `distant_directions` evenly spaced; `angles`/`elbow`: the
listed angles; `orthogonal`: 8 octilinear directions). For each target the label is
attached by its port side facing the anchor and the leader is built per style (§7).
Where the solve makes free-space seeds (§4.7), they are further positions, but for the
`angles` and `elbow` styles: of the seeds no farther from the reference point than
`max_distance` plus half the larger side of the mark's bounding box, whose clearance is
at least the label's half-height and that lie farther than that from the reference
point, the 8 best by `clearance − 0.01 · distance` (ties in row-major order); the label is
centred on the seed, and its leader ends at the point of the box nearest to its start
(with the baseline port, §7, on the side edge facing the item). The
`k_distant` cheapest (static cost) are kept. An item whose `position_order` lists fewer
than the 8 fixed positions keeps its distant labels on those sides: only directions (and
seeds, seen from the reference point) within 22.5° of a listed position's direction are
used (`u·v ≥ cos 22.5° · |u|·|v|` less 10⁻⁹, so that a direction between two octants
belongs to both), e.g. `["right"]` keeps end labels of a line chart off the lines to the
left.

**Fallback search.** An item that finds no place on these rings can search further, for
its full labels (its level-0 variants) and without free-space seeds; the candidates are
generated like a ladder step's (§6.7: none is cut by `k_distant`), and fan columns treat
the items labeled by them like items without a label (§6.8; ADR placement/leader-search).

* **Refined directions** (`placement.distant_refine` = n > 0; `straight` and `curved`
  leaders only). When the ladder's `distant` step leaves an item without a live candidate
  (§10.1), the item gets further distant candidates, in up to n passes: pass p = 1 … n
  takes the `m = distant_directions · 2^(p−1)` directions at the angles
  `360° · (k + ½) / m`, k = 0 … m − 1 — those halfway between `m` evenly spaced ones, so
  that no pass repeats a direction — on the same rings. They are candidates of the
  `distant` step's level. A pass runs only when the one before left the item without a
  live candidate, and each pass at most once per item.
* **Outer rings** (the ladder step `distant:f`, f > 1). The item gets distant candidates
  on `m = ⌈distant_rings / 2⌉` rings beyond `max_distance`, ring j = 1 … m at
  `max_distance + (f − 1) · max_distance · j / m` (the outermost at f × `max_distance`), in
  the directions of the leader style followed by those of the passes of the refined
  search (n passes with `placement.distant_refine` = n), ring by ring within a direction.
  They rank after the rings up to `max_distance` (rank `8 + 0.5 · (distant_rings + j − 1)`)
  and are candidates of that step's level; leaders longer than `leaders.max_length` are
  dropped as everywhere.

### 6.5 Area anchors

The label of an area anchor lies inside the polygon, where it has room, and not beside a
point (ADR placement/areas). Area polygons are not obstacles of other labels.

**Directions.** A label is upright or, with `placement.area_rotation` > 0, **turned**
along the polygon's **main axis**: the direction of the largest second moment of area of
the polygon (holes cut out) about its centroid, `α = ½ · atan2(2·μ_xy, μ_xx − μ_yy)` in
degrees, clockwise on screen (y down), in (−90°, 90°]; 90° reads upwards (−90°). A polygon
has no main axis when it is degenerate or its larger principal moment is less than twice
the smaller (an axis ratio below about 1.41), and no label is turned by a main axis less
than 10° from the horizontal. A label is turned by `area_rotation` at most: a steeper
main axis gives `± area_rotation`. Only text labels in a rectangular box without parts
are turned. A turned label is its box turned by `α` about its center; in the polygon
turned back by `α` about the pole it is an upright box, and everything below holds for
it in that frame.

**Places.** Per direction, the samples are the pole of inaccessibility and the points of
a grid (spacing = label height, at least 4 px, and at least √(w · h / 65536) for a polygon
whose bounding box is w × h, which bounds the work for a polygon far larger than the
picture; from the bounding box's top-left corner plus half the label size) where the
label box grown by `inner_padding` lies inside the polygon. When some sample fits but the
grid's samples lie in fewer than three rows (their centers less than 1.5 spacings apart
vertically) or columns (horizontally), the grid is refined: after the grid, for each of its
points in order, the points half a spacing below it (fewer than three rows), to its right
(fewer than three columns) and below to its right (both) are sampled, in this order, within
the grid's bounds. So a part the label fits in only narrowly still has places on either
side of a mark or label in its way. Each has a **lack**:

```
lack = max(0, 1 − room / em) + |center − pole| / R
```

`room` is the distance between the label box and the polygon's boundary, `R` half the
diagonal of the polygon's bounding box (0: no second term). The candidates of a direction
are, in this order: the sample of least lack (the first on ties), **improved** — it moves
by `s` = half the grid spacing along +x, −x, +y, −y to the first place where the label
fits with a lack smaller by more than 10⁻⁹, at most 16 times, then `s` halves, while
`s` ≥ 0.5 px —, then one sample of each of the 3 × 3 equal cells of the bounding box of
the samples' centers: the one with the least `max(0, 1 − room / em) + |center − middle of
the cell| / R` (the first on ties; without the sample that was improved), these by
ascending lack. So a label has places all over the part of the polygon it fits in, the
best one first. Upright candidates come before turned ones; all are `internal`
(rank −1, with `internal: allow` 0; none with `never`).

**In a window** (§2.3) the area is passed whole and may be far larger than the view, so
the work keeps to the view. With `E` the working extent (for turned labels: the bounding
box of `E` turned back by `α` about the pole):

* The grid's samples are those whose label box touches `E`: `(x₀ + i · s, y₀ + j · s)`
  with `(x₀, y₀)` the bounding box's top-left corner plus half the label size, `s` the
  label height, at least 4 px (no coarser for a large polygon), `i` from
  `max(0, ⌊(E.x0 − w/2 − x₀) / s⌋)` while `x ≤ min(x1 − w/2, E.x1 + w/2) + 10⁻⁹`, `j`
  likewise. The grid is refined as above when these samples lie in fewer than three rows
  or columns, from the points of these `i` and `j`, and of the refined points those
  count whose label box touches `E`. The pole is a sample wherever it lies, and the best sample is improved as
  above; the 3 × 3 cells divide the bounding box of the samples' centers without a pole
  whose box does not touch `E`. So an area whose pole has room for the label is labeled
  there, in view or not, and the other places are near the view.
* For a box that touches `E`, containment and room are those of the polygon **cut** to
  `E` grown by `w + em + inner_padding + 1` px to the left and right and by
  `h + em + inner_padding + 1` px above and below: every ring by Sutherland–Hodgman
  against the left, right, top and bottom side in this order (a vertex on a side counts
  as inside; an edge from `a` to `b` is cut at `a + (b − a) · (side − a) / (b − a)` in the
  other coordinate), rings left with fewer than 3 vertices dropped. The cut polygon
  contains such a box exactly when the whole one does, and the box has the same room in
  both up to 1 em, where the lack ends. Other boxes (a pole beyond `E`, the places its
  improvement tries, a warm-start box) are tested against the whole polygon.

**Cost.** An area label has no gap to its mark; its `w_distance` term is `w_distance ·
lack`. A turned label adds `|α| / 180` to the shape penalty of its variant (§5.4): a
turned label takes the place of an upright one only where it has clearly more room.

**Tests of a turned label.** Its bounding box stands for it in the canvas and edge
terms, the contrast term, the region terms (§4.8), the spatial queries and the label
budget.
Against item marks and other labels it is tested exactly (its interior, §4.4). Where a
distance or a coverage is needed — the margin from other marks, the gap to other labels,
leaders through it, hard and soft classes — its **cover** stands for it: the label is cut
along its length into `n = clamp(⌈w / h⌉, 1, 32)` equal pieces, and the cover is their
bounding boxes. A distance is the least over the cover's boxes, a hard class is touched
when one box touches it, and a covered area is the sum over the boxes × (w · h / the sum
of the boxes' areas).

**Fallback.** A variant that fits nowhere inside (in no direction) makes the item
point-like for that variant: a point at the pole with mark `anchor.dot` (default circle
r = 2), with adjacent and slider candidates. Distant candidates and the ladder's leader
steps lead to that point in either case.

### 6.5a Line anchors

The label of a line anchor goes along the line: an edge of a node-link diagram, a street,
a river (ADR placement/lines). The line is `anchor.points`, a polyline of at least two
points (consecutive equal points count once) and a stroke of `anchor.width` px (default
1). Its length is `L`. The item's reference point is the point halfway along the line,
at arc length `L / 2`. The line is not an obstacle of other labels: a host that wants
labels kept off it lists it in `obstacles` as well.

**Places.** A label of size `w × h` centered at arc length `s` lies over the **stretch**
of the line between the arc lengths `max(0, s − w/2)` and `min(L, s + w/2)`. The places
are spread over a **range** `[r₀, r₁]` of the line: the whole line `[0, L]`; in a window
(§2.3), with `E` the working extent, the longest piece of the line inside the closed
rectangle `E` (the first on ties; pieces are the runs of consecutive segments' parts in
`E`, by Liang–Barsky clipping, that follow each other within 10⁻⁹ of arc length; the
whole line when none lies in `E`). With `lo = r₀ + w/2` and `hi = r₁ − w/2`:

* `hi ≤ lo` (the range is not longer than the label): one place, the middle of the range
  `(r₀ + r₁) / 2` clamped to `[w/2, L − w/2]`, or `L / 2` when `L < w`.
* else the middle `m = (lo + hi) / 2`, then `m + j·d` and `m − j·d` for `j = 1 … k`, with
  `k = min(4, ⌊(hi − lo) / (2 · max(h, 4))⌋)` and `d = (hi − lo) / (2k)`: up to nine places
  from end to end of the range, at least a label height apart.

**Direction.** The **chord** of a stretch runs between its two ends `a` and `b`; a place
whose ends are less than 10⁻⁹ apart is not used. Its direction `u = (b − a) / |b − a|` is
reversed when `u.x < 0`, or `u.x = 0` and `u.y > 0`: text reads from left to right. The
chord's angle is `α = atan2(u.y, u.x)` in degrees, clockwise on screen; an angle above
80° is taken 180° less: on a steep stretch text reads upwards, whichever way the stretch
leans, so `α` lies in (−100°, 80°]. With `(cos α, sin α)` of that angle, the normal
`n = (−sin α, cos α)` points below the line as the text reads. The **steepness** of the
stretch is `min(|α|, 180° − |α|)`. The label is **turned** by `α` about its center when
`α ≠ 0`, the steepness is at most `placement.line_rotation` (default 90°) and it is text
in a rectangular box without parts (as in §6.5); else it is upright. `e` is
how far the label reaches from its center towards the line: `h/2` for a turned label,
`(w/2)·|n.x| + (h/2)·|n.y|` for an upright one.

**Bend.** The offsets `(p − a) · n` of the stretch's ends and of the line's points between
them have a least value `d₀` and a largest `d₁`; the **bend** is `d₁ − d₀`. A place with
a bend of more than `h` (+ 10⁻⁹) is not used: a label is straight, and the line would
leave it. Nor is a place whose chord is shorter than 0.9 times the stretch's length: there
the line folds under the label, as a zigzag does, however little it leaves its chord.

**Positions.** With `c₀` the middle of the chord and `g = width/2 + placement.offset`:

| position | center | `anchor_side` | rank | when |
|---|---|---|---|---|
| on the line | `c₀ + n · (d₀ + d₁)/2` | `internal` | −1 (`internal: allow`: 0) | `internal` is `prefer` or `allow`, or `auto` and `width ≥ t` |
| above | `c₀ + n · (d₀ − g − e)` | `top` | its place among `top` and `bottom` in the item's `position_order` (0 or 1) | `position_order` lists `top` |
| below | `c₀ + n · (d₁ + g + e)` | `bottom` | likewise | `position_order` lists `bottom` |

`t` is how high the label's type is: for a text label without parts its font size times
its number of lines (the size of the variant: a shrunk label needs less), for any other
label its height `h`. The box of a text is higher than its type by the padding and the
room of ascenders and descenders, which a street's casing need not hold.

A label beside the line is used only when it keeps `g − 10⁻⁶` from the whole line (the
distance between the label's box, turned as the label is, and every segment), so that it
does not stand where the line comes back to it beyond the stretch, e.g. past a corner.
The candidates of a place come in this order, the places in the order above. All are
`internal` candidates (§6.3): the label belongs to the line as an area's label to its
area, without a gap to its mark or a rule about other marks being nearer (the lines of
other items have a rule of their own, below); they are made when the item's models
include `adjacent`, `slider` or `internal`.

**Other lines.** A label along its line must read as that line's, not as the label of
another line item's line: of the river in the next valley, the parallel street, the edge
that leaves the same node. With `q = 0` for a label on its line and `q = placement.offset`
for one beside it, `k` the item's `defaults.margin` (half of it for a warm-start
candidate, §6.7), and for every other line item `j` with the half stroke
`h_j = width_j / 2`:

* `gap_j` is the distance between the label's box, turned as the label is, and `j`'s
  polyline, less `h_j`.
* `run_j` measures how far `j` runs along the label. In the label's frame (origin at
  its center, x along the text), the parts of `j`'s segments inside the rectangle
  `|x| ≤ w/2 + q + k + h_j`, `|y| ≤ h/2 + q + k + h_j` (Liang–Barsky clipping) have a
  least and a largest x; cut to `[−w/2, w/2]`, their difference is `run_j` (0 when no
  part lies inside).

With `placement.own_nearest`, a candidate with `run_j ≥ w/2` for some `j` is infeasible
(blocked by items): a line that passes along half the label as near as the label's own
makes it anybody's. A line that only crosses the label does not: an edge label in a
dense graph is crossed, and still lies along its edge. With `gap = min_j gap_j`, a
candidate with `gap < q + em` (`em` the item's font size) costs
`0.5 · w_ambiguity · (1 − max(gap − q, 0) / em)`: among the places of a line the label
takes one that other lines leave alone, but a place another line touches stays cheaper
than a leader. Lines listed as obstacles only have no
part in this rule.

**Cost.** The `w_distance` term of a line label is `w_distance · lack` with

```
lack = 2 · |s − (r₀ + r₁)/2| / (r₁ − r₀)  +  bend / h  +  max(0, 1 − span / w)
```

(`span` the length of the stretch; the first term is 0 for an empty range): a label
stands in the middle of its line, where the line is straight, and a line shorter than
its label is labeled at a price. A turned label adds `|α| / 180` to the shape penalty,
and is tested as in §6.5 (*Tests of a turned label*).

**Fallback.** With `placement.line_fallback` `point` (the default; per item:
`items[].placement.line_fallback`), a variant without a place (every stretch bent or
folded too far, or no position allowed) makes the item point-like for that variant: a
point halfway along the line with mark `anchor.dot` (default circle r = 2), with adjacent
and slider candidates. Distant candidates and the ladder's leader steps lead to that
point in either case. With `none`, the label lies along the line or nowhere: such a
variant has no candidates, and the item gets no distant and no boundary candidates, from
its models or from the ladder (reason `no_feasible_candidate` when no variant has a
place, §9.3) — a street's name is not written beside a point of the street. The dot is the
item's mark (`items`, §4.4) in every case.

**Warm start.** The warm-start box of a line item (§6.7), turned by the `rotation` it
came with, is an internal candidate when it still lies along the line. With `s` the arc
length of the line's point nearest to the box's center (the first on ties) clamped to
`[w/2, L − w/2]` (`L / 2` when `L < w`), the stretch at `s`, and `t = 1 + h/4` px: a turned
box must be within 5° of the chord's angle (`min(|Δ|, 180 − |Δ|) ≤ 5`) and be text that
can be turned; `n` is the normal of the box's rotation (turned) or of the chord
(upright), `e` as above; `d₀` and `d₁` are the least and the largest offset of the
stretch from the box's center along `n`; the bend `d₁ − d₀` is at most `h + t`. The box is
on the line when `|(d₀ + d₁)/2| ≤ t`, above it when `|d₀ − (g + e)| ≤ t`, below it when
`|d₁ + g + e| ≤ t` (the first that holds, if the item has that position), and beside the
line it keeps `max(g − t, 0)` from the whole line. A box that fails is no candidate at
all while the variant has places along the line or the item's `line_fallback` is `none`;
the box of a point-like label is the candidate of §6.7.

### 6.6 Boundary

Boundary candidates come from the `boundary` model or the `boundary` ladder step; the
default ladder has no `boundary` step, since a label that fits nowhere near its anchor
would get a leader across the picture (ADR placement/ladder).
Slots in the margins along `placement.boundary.sides`, `margin` from the edge: an item's
candidates stand at its anchor's height (left and right; its x for top and bottom) and one,
two and three label heights (widths) above and below it. After the search and the fans
(§6.8), the labels on each side form a **column** (ADR placement/columns):

* **Layout.** The members, ordered by their anchors along the side (then index), keep
  their placed variant (else the first, at level 0 with the `boundary` model, else at the
  level of the ladder's `boundary` step); a column at **full size** takes, for a placed
  variant that the ladder's `shrink` step made, the first variant at scale 1 with the same
  text (lines, origin, truncation) instead. The labels are stacked by 1-D isotonic packing
  around their anchors' coordinates (`stack`) or evenly spread (`spread`), with gaps of
  the larger of `placement.boundary.gap` and the two labels' label gap (§4.4). The labels
  align on the column's line facing the picture, `margin + depth` from the edge (`depth`
  the widest label on the left and right sides, the tallest on the top and bottom), where
  every leader ends. With `straight` and `angles` leaders the items are assigned to the
  slots by minimum total leader length (min-cost bipartite matching to the ports on that
  line), which keeps the leaders from crossing; with the other styles they keep their
  order. Labels the search placed keep their rank and level; others get rank 9.
* **Re-stacking.** The labels the search placed on a side (at least two) are laid out as
  one column at full size; it replaces them when every label stays feasible and free and
  their total cost drops. When it does not and a member's label is shrunk, the column is
  laid out again with the placed variants and replaces them on the same terms.
* **Filling.** Then, side by side in the order of `sides`, items without a label that may
  take a boundary label (with `boundary` among their models, from the model or the ladder
  step; not `keep_with` members and grouped items; reason `omitted_by_priority`,
  `no_feasible_candidate` or none) join the side's column one at a time, in total order:
  the column with the item is laid out at full size and its labels are tested, in column
  order, against everything placed, the members' own labels lifted; a member fails for a
  reason of its own (statically infeasible) or because of the first placed label in
  conflict, the one in its way. When a member fails and a member's label is shrunk, the
  column is laid out and tested again with the placed variants, and the failures are those
  of that layout. While the column fails, the first label in the way of a failing member
  (in column order) whose item may take a boundary label, and whose label is not internal
  and stands on the column's side of its anchor (center x < the anchor's for the left
  side, ≥ for the right, y likewise for top and bottom), brings its item into the column,
  which is laid out again; when no such label is left, the item stays without a label. A
  column without failures replaces its members' labels, unless it inverts priorities (the
  priority rule of §6.8) or takes the label area past `priority.budget.max_ink_fraction`
  (the item stays without a label); the fill stops when the labels reach `max_labels`. Not
  with `prefix` omission, after a cancellation or after the time guard; at most
  `max(20000, 20 × n_items)` label evaluations (one per label of each laid-out column).
* **Leaders** run from the anchor to the port (§7) and keep no `leaders.max_length`. Like
  fan leaders they leave a crowd of touching marks: a mark closer than the clearance to
  the leader's start they must only not cross (§7).

### 6.7 Static cost and pruning

Static cost = every cost term of §8 that does not depend on other labels. Candidates
violating a static hard constraint are infeasible (kept only for explanations).
Candidates with static cost > `prune_factor × best + 1` of the same item and level are
dropped.

Filtering while generating (ADR placement/ladder), always exact:

* When labels may overlap no item mark (`avoid.label.items` and the own-mark policy
  hard), non-internal rectangular candidates whose box contains, with a 2·EPS margin,
  the center of an occupancy cell lying inside an item mark are not created; they are
  counted per item and reported as `items` among the blocking classes. The occupancy
  grid covers the extent with square cells of `max(2, sqrt(area / 10⁶))` px.
* Candidates generated while labels are placed (ladder steps, on-demand distant
  candidates) are not kept when a placed label or leader of higher or equal priority
  blocks them under a hard policy. With hard label–label overlaps and every placed
  label of key ≤ the item's, rectangular candidates are first tested against the same
  kind of occupancy grid of placed rectangular labels.
* The warm-start box of an item is an extra level-0 candidate of the level-0 variant of
  its size (width and height within 0.5 px; ADR motion/warm-starts): slider-kind on the allowed
  position its center points to when it is at most `offset + 1` px from the mark, else a
  distant candidate; none when it overlaps the own mark or is statically infeasible. A
  `warm_start` entry with an `anchor` (the anchor point it was placed for, as a result
  reports it) is first moved by the item's anchor movement: `box + (reference − anchor)`,
  the reference point of §11. The same box can become a candidate of a ladder variant
  (§10.1). The warm-start box of an area item that lies inside the polygon (grown by
  `inner_padding`) is an internal candidate instead (§6.5), turned by the entry's
  `rotation` (not 0, at most 90° either way; a label that can be turned), whatever
  `area_rotation` and the main axis are now.
* The leader of a distant warm-start candidate, within the leader length limits: with
  the `straight` style, a straight leader to the box; with `angles`, `elbow` and
  `orthogonal`, the entry's `leader` (its `points`, when its `style` is the one in use
  and the entry has no `leaders`), moved like the box, when it still starts where the
  item's leaders start (§7, `attach`) and ends on the box (both within 0.5 px) and, for
  `angles` and `elbow`, its first segment is within 0.5° of an allowed direction; with
  the `baseline` port (not `orthogonal`) it gets the variant's underline; not for the
  representative of a group (ADR motion/warm-starts). With `curved` there is none.
* Nudges: for the warm-start box of the level-0 variant that lies on a slider path (its
  center within 0.75 px of the path of §6.2 over the item's allowed gaps, chained
  through consecutive gaps, curved stretches followed by their chords between the
  vertices), the points 0.05, 0.1, 0.2, 0.4 and 0.8 em along the path from the nearest
  point, each step forwards and then backwards (a path all around the mark wraps, one
  that ends stops there), are slider candidates of that variant, placed as those of
  §6.2 are, on the allowed position their center points to (as the warm-start box);
  only statically feasible ones count. They are made when §10.1 asks for them
  (ADR motion/warm-starts).
* Warm-start candidates (the warm-start box, at any size, and its nudges) keep half the
  label gap and margin (§4.4, ADR placement/margin).

### 6.8 Fan labels

After the search (§10.3), crowds of items get their labels stacked in a column beside the
crowd, each with its own leader (model and anchor side `fan`; ADR placement/columns). `placement.fan`:
`auto` (default; `off` with aggressiveness `low`, §2.4) for crowds with items left without
a label, when the column places more labels; `always` for every crowd, when the column
places at least as many; `off`. There are no fans with `prefix` omission, with the
`angles` leader style (its leaders keep to the allowed rays, which a column of labels
cannot), after a cancellation or after the time guard. Items that may not get leaders
(neither their models, as extended by the `auto` preset, nor the ladder have `distant`,
`distant:f` or `boundary`), `keep_with` members, area and line anchors and grouped items take no part. `h` below
is the height of an item's first variant, `em` its font size.

* **Crowds.** In total order, every item not yet in a crowd seeds one (`auto`: only items
  without a label whose reason is `omitted_by_priority`, `no_feasible_candidate` or
  none, and items labeled by the fallback search of §6.4, which takes a place where none
  nearer was free). Breadth first from the seed, the items whose anchor lies within
  `(h_a + h_j) / 2` vertically of a member `a`'s and whose mark box is at most the larger
  `em` of the two away horizontally (the gap between the boxes, 0 when they overlap)
  join, nearest first (anchor distance, then index), up to 24 items. A crowd of one is
  left alone.
* **Sides.** A column stands right of the crowd when the seed's `position_order` has
  `right`, `top-right` or `bottom-right`, left of it when it has a left position. Each
  allowed side is laid out; the better plan is applied (labels for more important items:
  the sorted key lists compared lexicographically, then more labels, then the lower total
  static cost) and the other side is laid out again for the members left.
* **Members.** The crowd's items without a label or labeled by the fallback search
  (§6.4) (`always`: also those labeled on that side, by a non-internal label whose center x is ≥ the anchor's for the right side, < for
  the left), except one that fails in a column of its own for a reason of its own
  (below).
* **Layout.** Members ordered by anchor y, x, index keep their placed variant (else the
  first); at full size, a placed variant that the ladder's `shrink` step made is replaced
  by the first variant at scale 1 with the same text (lines, origin, truncation), as in
  boundary columns (§6.6). Each layout is made at full size first; when a member fails and
  a member's label is shrunk, it is made again with the placed variants, whose failures
  count. Their slots are stacked like boundary labels (`stack`, gaps
  `(h_a + h_b) / 2 + max(boundary.gap, g)` with `g` the larger label gap of the two labels,
  within the label area) around the anchors' heights. The labels' near side is at
  `edge ± run`: `edge` the outermost side of the members' mark boxes,
  `run = max(min(rise, room), 1.5 em)` (`rise` the largest vertical distance between a
  member's anchor height and its slot, so that leaders are at most 45° steep; `room` what
  the label area leaves beyond `edge` and the widest label). Members take the slots in
  their order, unless (equal heights, `straight` leaders) the min-cost matching of anchors
  to the ports' points by distance is shorter by more than `10⁻⁶ · (1 + total)`. The
  leader is built like a boundary leader (§7) to the middle of the label's near side; a
  leader longer than `leaders.max_length` makes the label infeasible. The labels (rank 8)
  are evaluated (§8) and tested in column order against everything placed, the members'
  own labels lifted and the members tested before counting as placed: a member fails for a
  reason of its own (statically infeasible) or because of the first placed label in
  conflict (in query order), the one in its way.
* **Repair.** While the column fails: the first label in the way of a failing member
  whose item is placed, takes part, is not fixed, is labeled on that side and has a
  mark box within the crowd's horizontal extent ± `em` joins the column; else the first
  failing member that has a label keeps it and leaves the column (fixed); else the
  failing member of the highest rank (lowest priority) leaves. The column is given up
  when no member is without a label (`always`: and fewer than two members remain), when
  more than 40 members remain, or when the budget is spent; a column without failures
  replaces its members' labels.
* **Label budgets.** A column keeps to `priority.budget`: while its members without a
  label would take the number of labels past `max_labels`, or its labels (replacing the
  members' own) the label area past `max_ink_fraction`, the lowest-priority member without
  a label leaves (the ink is checked once the column is laid out without failures).
* **Priority.** A column is not applied when it would make an omitted item placeable once
  labels of strictly lower key were removed (the removal test of §9.2) where it was not
  before: the items checked are those with a candidate meeting (within the leader spacing
  reach) a label the column places or lifts.
* **Work.** At most `max(20000, 20 × n_items)` label evaluations in all (one per label
  of each laid-out column).

### 6.9 Stubs

In a crowd of points a label next to its point can be read as the label of a neighbour.
With `placement.stubs: auto` (default `off`) such a label may stand off its point
a little, joined to it by a **stub**: a short straight leader at a right angle to the
label's side.

* **Ambiguous.** An adjacent or slider candidate (§6.1, §6.2) of item `i` is ambiguous
  when the mark of another item `j` (not a member of `i`'s group) comes closer to its box
  than `stub_reach` (`dist(S_j, box) < stub_reach`, the exact shape distance). Items whose
  mark is larger than their font size (the larger side of its bounding box `> em`) have no
  ambiguous candidates: a label against a large mark reads as attached to its outline.
* **Twin.** For an ambiguous candidate the same position is made with the offset
  `o + stub_length` (`o` = `placement.offset`): the adjacent position of the same direction
  on `S ⊕ (o + stub_length)` — for `left` and `right` centered vertically on the mark's
  reference point (center `(x, p.y)` with `x` that of the adjacent position) — or the
  slider sample of the same index on the path of `S ⊕ (o + stub_length)` (§6.2; concave
  polygons pushed in to that offset), with the same model, side and rank.
* **The stub** of a box with center `c`, width `w` and height `h`, for the mark's
  reference point `p`: horizontal when `|p.y − c.y| ≤ EPS` and `p` lies left or right of
  the box, from the mark's boundary point in direction `±x` (`anchor_gap` outside it, or
  the tip of an icon mark) to `(x0, p.y)` or `(x1, p.y)` on the box; vertical when
  `|p.x − c.x| ≤ w / 4` and `p` lies above or below the box, to `(p.x, y0)` or `(p.x, y1)`,
  likewise. It meets the side of the label facing the mark at a right angle: a left or
  right side in its middle, a top or bottom side within its middle half. A box
  diagonal to the mark, or beside it but off its middle, has no stub. `leaders.style`,
  `port`, `attach`, `min_length` and `max_length` do not apply; the result reports a stub
  as the label's `leader` with `stub: true`.
* **Replacement.** The twin with its stub replaces the ambiguous candidate when it has a
  stub and is statically feasible (§6.7, with the rules below); otherwise the candidate
  stays as it is. The candidate filter of §6.7 then applies to the one kept.
* **Rules.** A stub is a leader for the rules of §7: it crosses no other leader, passes
  through no label and keeps `leaders.clearance` from the marks of other items; it is
  exempt from the diverging-leaders rule, which compares distant leaders. With
  `avoid.leader.labels` hard, other labels also keep from a stub the space two labels keep
  (§4.4): a stub and the box of another label conflict when they come closer than the
  larger label gap of the two items, `g` (`dist < g − EPS`). The label itself follows §4.4 as
  an adjacent label does, so with `own_nearest` no mark it may not cover, and where the
  rule holds no less important mark it does not hide, is nearer to it than its own mark,
  `o + stub_length` away (as near is allowed: the stub says whose the label is). Its costs are those of §8 for a leader, except
  that `w_leader_length · len / em` (term `stub`) replaces
  `w_leader + w_leader_length · len / em + w_bends · bends`; the label keeps its
  `w_distance` term (its gap includes the stub) and has no ambiguity term. The uncross
  repair (§10.3) does not move labels with stubs.
* **Crowd.** An adjacent or slider candidate without a stub whose box is ambiguous (the
  rule above) costs `w_leader` more (term `crowd`, §8): a label in a crowd stands plain
  only where no stub, no clear position and no leader of about its cost is free.

---

## 7. Leaders

* Start: on the item's true boundary toward the port, `anchor_gap` outside (or at the
  icon tip; `attach: center` uses the reference point).
* `straight`: one segment start → port.
* `angles`: as straight, but distant candidates are generated along the allowed rays,
  so the segment direction is one of `leaders.angles`.
* `orthogonal`: `po` (one bend: vertical then horizontal, or horizontal then vertical)
  or straight when aligned. Boundary and fan labels get `po` leaders too: parallel to
  the side up to the label's row (left, right) or column (top, bottom), then straight
  into the label, so that no leader bends twice. Minimal bends first.
* `elbow`: a first segment at an allowed angle, then horizontal into the label's side
  center.
* `curved`: quadratic Bézier, flattened for collision tests (reported in `curve`).
* `port`: `nearest` = point of the label box closest to the leader's previous point;
  `side-center` = midpoint of the side facing the anchor; `baseline` = the point of the
  side edge facing the leader at the height of an underline below the first text line,
  which continues the leader to the far end of that line (the underline is part of the
  leader; straight, angles and elbow leaders — curved and orthogonal leaders keep their
  own ports, and labels without text use `side-center`).
* Leaders never enter their own label except at the port, never pass through other
  labels (`avoid.leader.labels`, default hard), and never cross other leaders
  (`avoid.leader.leaders`, default hard). Leaders shorter than `min_length` are dropped
  (the label is then reported as adjacent) and longer than `max_length` are not
  generated, except those of boundary labels (§6.6).
* **Text outline.** A leader passes through another text label when a segment passes
  through the label's box and its *text outline*, shrunk by `EPS` (each edge moved inwards
  by `EPS`): the convex hull of the cells of its glyphs. Line `i` has a cell for each code
  point `k` whose glyph has an outline (`yMin ≠ yMax`, §5.2), from `x_offsets[i] + W(k)` to
  `x_offsets[i] + W(k + 1)` and from `baselines[i] − yMax·s/upm` to
  `baselines[i] − yMin·s/upm`, where `W(k)` is the simple-shaping width of the line's first
  `k` code points at the font size `s` (§5.2). A leader may thus cross a corner of the box
  that the text leaves empty, such as the space above the lowercase letters after a
  capital. Labels without an outline use their box: icons, boxes and composite labels,
  turned labels, text the host measures, lines measured with full shaping, fonts without
  glyph bounds and text without any glyph outline. A stub keeps the label gap from the box
  (§6.9), and the soft cost of `avoid.leader.labels` (§8) measures a leader's length in the
  box.
* **Clearance from marks** (`avoid.leader.items`, default hard): every segment of a
  leader stays at least `clearance` (the item's `leaders.clearance`) away from the marks of
  other items — a leader passing a mark seems to point at it. Exempt are the marks of
  the item's own group and marks that contain the leader's anchor (the item's reference
  point; for a group label's leader to a member, the member's): no leader of the item
  avoids those. The leader of a fan or boundary label (§6.8, §6.6) is also exempt from
  marks that contain its start, and a mark closer than `clearance` to its start it must
  only not cross (it leaves a crowd of touching marks in the order of its column). Every
  leader, stubs included, must likewise only not cross a mark closer than `clearance` to
  its start that touches the bounding box of the leader's own mark (the item's; for a
  group label's leader to a member, the member's): it leaves a spot of touching marks,
  from which no leader could keep the clearance (ADR placement/leaders). With a soft
  weight `w`, every mark closer than `clearance` costs `w · (1 − d / clearance)`. The
  marks of less important items follow `avoid.leader.lower_items` where it is given
  (§4.4).
* **Region borders** (§4.8): on a region map, every border a leader crosses costs
  `weights.leader_borders` — a leader from a country to its name in the sea crosses one
  (the coast), one that runs across a neighbouring country three.
* **Spacing between leaders** (with `avoid.leader.leaders` hard): two leaders of
  different labels conflict when a segment of one intersects a segment of the other, or
  when a vertex of one (start, bends, port, underline ends) is closer than `clr` to a
  segment of the other, `clr` being the larger `leaders.clearance` of the two items;
  leaders that do not intersect are closest at such a vertex. The start of one leader is
  exempt when the other leader starts within `clr` of it: leaders of neighbouring marks
  start close together (if they stay close, their other vertices come close too). Two
  leaders closer than the clearance read as a crossing.
* **Diverging leaders** (with `avoid.leader.leaders` hard): two leaders of distant
  labels whose starts are closer than the larger font size of the two items conflict
  when the directions of their first segments differ by less than
  `leaders.min_angle_between` (`u·v > cos(α)·|u|·|v|`, `cos` from the deterministic math;
  0 turns the rule off). Boundary and fan leaders run in parallel by design and are
  exempt.

---

## 8. Cost model

For candidate `k` of item `i` (all terms ≥ 0, summed in this order):

```
cost = Σ_class w_label[class] · covered(label_k, class) / em²
     + w_contrast · (4 · D(label_k) · C² / 65025) / em²
     + w_straddle · straddle(label_k) · c² / em² + w_foreign · foreign(label_k) · c² / em²
     + [leader] (w_leader + w_leader_length · len/em + w_bends · bends
                 + w_leader_borders · borders + Σ_class w_leader[class] · covered_len/em)
     + w_position · rank / n_positions
     + w_distance · gap(label_k, S_i) / em   (inside an area: w_distance · lack, §6.5)
     + w_shape · shape_penalty(variant)       (+ |rotation| / 180 for a turned label)
     + w_edge · max(0, 1 − dist_to_label_area_edge / em)
     + w_ambiguity · ambiguity_k
     + [stubs, crowded] w_leader
     + w_stability · (min(1, d/em) + min(1, max(0, d/em − 1) / 4))
```

* Coverage costs count the covered amount in units of the item's font size: covered px²
  / em² for labels, covered length / em for leaders — what a label hides, whatever its
  size (a thin line across a long label costs as much as across a short one), and what a
  leader runs over, whatever its length. A weight `w` is thus the cost of hiding one em²
  of a class (`w_leader` = 1 costs as much as hiding 1 em² of weight 1). The same holds
  for `canvas_edge` (the label area outside the canvas) and soft `items` (and soft
  `lower_items` for the marks of less important items, §4.4). Internal labels of point
  items cover only their own mark,
  which hides what lies under it: they have no soft class costs (hard classes still
  apply).
* `dist_to_label_area_edge` = the least distance of the label box's sides from the sides
  of the label area (§2.3), at least 0; the term is 0 where there is no label area (no
  canvas, `allow_outside`, a window without a region).
* `D(label_k)`: how much the backdrop luma `s` (§4.6) varies under the label
  box, `D = I₂ − I₁ · I₁ / A`, with `I₁` and `I₂` the exact integrals of `s` and `s²` over
  the box on the backdrop grid (as covered areas, §4.1, in backdrop cells) and `A` the
  area of the box inside that grid in backdrop cells (the box corners in cell units,
  clamped to the grid: `(u1 − u0) · (v1 − v0)`); `D = 0` when `A ≤ 0`, when
  `D ≤ 10⁻¹² · I₂` and without a backdrop. `4 · D · C² / 65025` is four times the
  integral of `(Y − Ȳ)²` over the box in px², `Y` the luma in `[0, 1]`: a label half on
  black and half on white costs `w_contrast` per em² of its box, a label on any uniform
  backdrop nothing. Internal labels of point items, which lie on their mark, have none.
* `straddle(label_k)` and `foreign(label_k)` (§4.8, ADR obstacles/regions): how much of the box lies
  across region borders, and in regions other than the item's home (open space is never
  foreign), in cells² of the region map; `borders` is the number of region borders the
  leader crosses (§4.8).
  A label half in one region and half in another costs `w_straddle` per em² of its box,
  one in a neighbouring country `w_foreign` per em² of its box. Internal labels of point
  items, which lie on their mark, have neither; without a region map all three are 0.
* `d` = the distance between the centers of the label box and the item's warm-start box
  (§6.7): 1 per em up to 1 em, then 1/4 per em up to 5 em, so that a label that has to
  move prefers a near place (ADR motion/warm-starts); 0 without a warm-start box.
* `covered_len` of a leader: the segment is sampled every `c/2` px; each sample adds the
  class coverage of its cell × the sample spacing.
* `ambiguity_k = clamp((d_own − d_other) / em + 0.5, 0, 1)` when another item's shape is
  closer to the label box (signed distance) than `d_own + 0.5 em`, else 0. For leaders
  the port is used instead of the box. A label with a stub (§6.9) has none: the stub says
  whose it is; its stub costs `w_leader_length · len / em` instead of the `[leader]`
  terms `w_leader`, `w_leader_length · len/em` and `w_bends · bends`, and the label keeps
  its `w_distance` term.
* `[stubs, crowded]` (term `crowd`): with `placement.stubs: auto`, an adjacent or slider
  candidate without a stub whose box another item's mark comes within `stub_reach` of
  (the ambiguity rule of §6.9) costs as much as a leader.
* Dynamic terms (other labels and leaders, only for soft settings) are added the same way
  using exact intersection areas/lengths: overlap area / em², a leader's length inside
  another label / em, a placed leader's stroke area inside the label / em² (em of the
  candidate's item), and the weight of `avoid.leader.leaders` once per pair of leader
  segments that meet. With `labels` and `leaders` hard for labels and leaders (the
  default) there are none.
* `lookahead_k = w_lookahead · Σ_j fraction of j's live candidates killed by k +
  w_starve · #{j : all live candidates of j killed}` over unplaced items `j` of the same
  or lower key (greedy only).

---

## 9. Priority and omission

See §4.4 of the brief, made precise here.

### 9.1 Key

`key(i) = (required, tier, reserved, band(score))`, compared lexicographically, higher
wins; the **total order** additionally sorts by `score` and then by the tie rule
(`input_order`: lower index first; `id`: code-point order; `anchor_x`: smaller x first,
then index; `random`/`random(n)`: a PCG32 permutation with seed `n` or `solver.seed`).
`rank` = position in the total order (0 = highest).

* `tier`: `item.tier`, else the first matching `priority.tiers` rule, else 0 (a higher
  tier outranks a lower one).
* `score`: `item.priority` if given, else Σ `weight · normalized(term)`, else 0.
* Built-in terms (raw values; larger = more important before `weight`):

  | term | raw value of item `i` |
  |---|---|
  | `input_order` | `n − i` (earlier items larger) |
  | `label_size` | area of the item's first label variant in em² (use a negative weight to prefer short labels) |
  | `mark_size` | area of the item's mark shape in px² |
  | `centrality` | −distance from the anchor to `priority.focus` (default: the canvas center, else the extent center) |
  | `degree` | numeric `attrs.degree` if present, else the number of `obstacles.vector` polyline endpoints within 0.5 px of the mark (incident edges) |
  | `outlierness` | gap to the `k`-th nearest neighbour (default `k` = 5): `max(0, d − r_j − r_i)` over the other item marks and the discs of the `points` class, with `d` the center distance and `r` the circle radius or the area-equivalent radius `sqrt(area/π)`; with fewer than `k` neighbours the largest gap found (or the extent size) |
  | `isolation` | the same gap with `k` = 1 |
  | `crowding` | −`isolation` |

* Terms: raw value → `transform` (`log1p`, `sqrt`, `neg`, `abs`) → normalization over all
  items: `rank` (average rank of equal values, scaled to [0,1]; 1 = largest),
  `minmax` ((v − min)/(max − min), 0 when max = min), `none`. Missing values → 0 after
  normalization (and are excluded from min/max/rank). An `attr` term whose attribute no
  item has in its `attrs` produces a validation **warning** `unknown_attr`.
* `band(score)`: with `priority.band = b > 0`, sorted scores are cut into bands whenever
  a score is more than `b` below the first score of the current band; with `b = 0`
  bands are exact score ties.
* Coverage: with `priority.coverage = {by, min_per_group: n}`, the top-n items (in total
  order) of every group get `reserved = true`.
* `keep_with` sets are handled as one unit with the maximum key of their members.

### 9.2 Omission modes

* `strict`: for every omitted `h`, `h` has no feasible candidate (over all ladder levels
  it may use) given only the placed items whose key ≥ key(h) (with a soft or ignored
  `avoid.label.lower_items`, a placed label of higher key covering the mark of `h`
  leaves `h` no candidate, §4.4). `stats.priority_inversions`
  counts violations of this (verified after solving by the same removal test) and MUST
  be 0.
* `prefix`: the placed set is a prefix of the total order, apart from items unlabeled
  for a reason of their own, which do not end it: members of a group label (§5.7, reason
  `grouped`) and, with a soft or ignored `avoid.label.lower_items`, items whose mark a
  placed label of higher key covers (§4.4: no candidate is left them). Items after the
  first other omitted item are omitted with reason `omitted_by_priority`.
  `stats.priority_inversions` counts the placed items after it.
* `weighted`: maximize Σ max(score, 0) + ε per tier, tiers strict. Inversions are
  reported, not forbidden.

`max_labels` caps the placed set by total order.

### 9.3 Explanations

Unplaced items report `reason`: `no_feasible_candidate` (every candidate violates a
static hard constraint), `omitted_by_priority` (blocked only by placed labels/leaders of
higher or equal key, or cut by `prefix`/`max_labels`), `budget_exhausted` (not reached
before a cancellation, or past the time guard without a free level-0 candidate: its ladder
did not run, §10.1), `keep_with` (a member of its set failed), `grouped` (merged into a
group label), `outside` (a point beyond the working extent of a window, §2.3). `blocking` lists the hard classes that rejected candidates (most frequent
first); `blocked_by` lists the placed items whose label or leader conflicts with the
item's best feasible candidates (the 5 cheapest statically feasible ones). Candidates
dropped while they were generated because placed labels blocked them (§6.7) count: when
no kept candidate of an omitted item is statically feasible, its dropped candidates are
generated again without the placed labels — the distant candidates and the models added
by ladder steps of its level-0 variants, then all candidates of its ladder variants, in
generation order, then those of the fallback search that ran for it (§6.4): the passes of
the refined search, pass by pass, then the `distant:f` steps — and evaluated until 5 statically feasible ones are found; with one,
the reason is `omitted_by_priority` and those candidates stand for the best feasible
ones. `stats.omission_order` lists omitted ids from the lowest
total-order position upward.

---


### 9.4 Font classes

`priority.font_classes` sets the type size by importance: a list of classes
`{first, scale, weight}` that take consecutive stretches of the total order (§9.1), the
most important labels first.

* With `n` items, class `k` ends at `e_k = max(e_{k−1}, min(n, end_k))` (`e_{−1} = 0`):
  `end_k` is `first` when it is a number of items, `ceil(p/100 · n − 10⁻⁹)` (at least 0)
  when it is a share `"p%"`, and `n` without `first`. The class takes the items with
  `e_{k−1} ≤ rank < e_k`; items after the last class keep their size. A group label
  (§5.7) takes the class of the best rank among its members.
* `scale` (default 1) multiplies the font size of the item and of every text of its label
  (each text part of a composite label), host-measured text sizes (`width`, `height`) and
  wrap widths (`max_width`, so that lines break as at the nominal size); `weight`, when
  given, replaces their font weight. Lengths given in em are resolved against the scaled
  font size (offsets, padding, distances, leader lengths and clearances, the gap of a
  composite label); lengths in px, icons and boxes keep their size.
* The priorities are those of the nominal sizes (the `label_size` term measures the label
  before its class applies). The labels are then measured again, and everything after
  (grid cell, candidates, the ladder) uses the scaled sizes. The `shrink` steps start from
  the class size but never go below `degrade_options.min_scale` of the size before a
  smaller class: with class scale `c < 1`, the factors `f, f², …` stop at
  `min_scale / c`.
* `placements[].priority.font_class` reports the class index; `text.font_size` and
  `text.font_weight` the size and weight drawn.

## 10. Solver

### 10.1 Greedy with ladder

Items are processed band by band in key order. Within a band, the next item is the one
with the fewest live (feasible, unconflicted) level-0 candidates, ties by total order
(most-constrained first). It takes its live candidate of minimal
`static + dynamic + lookahead` cost, the lookahead evaluated for the 8 cheapest by
`static + dynamic` cost, in that order, until one of them costs more by itself than the
best total so far (the lookahead is never negative, so it cannot win; ties by candidate
id). After a
band's level-0 pass, every unplaced item of the band runs the degradation ladder in
total order: for each step, candidates of that level are generated and the cheapest live
one is taken. After a `distant` step without a live candidate, the passes of the refined
search (§6.4) run until one makes a live candidate, which is taken (the cheapest of that
pass). `distant:f` (f > 1) takes the outer rings of §6.4. `evict_lower` removes placed
labels of strictly lower key that conflict with the item's best candidate (fewest
evictions, then cost) and re-queues them.
`omit` gives up. Required items are a band of their own above everything and therefore
run first.

Time guard (ADR solver/time-budget): with a clock, the pass stops running bands and ladders
10 × `time_budget_ms` after it began (checked before every band and every 64 items).
The items still undecided then — except `keep_with` members and items whose level-0
attempt already failed — are visited once more in total order and take their best free
level-0 candidate as in a band's level-0 pass, without the ladder, until another
10 × `time_budget_ms` have passed (checked every 64 items); with `prefix` omission the
first of them without a free level-0 candidate ends the prefix (unless it does not end it
by §9.2). Every item left
undecided is `budget_exhausted`. Without a clock the guard never passes.

Warm starts (`warm_start`, with `weights.stability` > 0; ADR motion/warm-starts):

* Before a band's level-0 pass, its items (except `keep_with` members) whose level-0
  warm-start candidate (§6.7) is live take it, in total order. Then the others, in total
  order, take their free nudge (§6.7) of the smallest step, of the two directions the
  cheaper one (static plus dynamic cost), when there is one.
* An item whose level-0 attempt failed and whose warm box has the size of no level-0
  variant (the previous solve degraded the label) first tries that box: the ladder's
  steps run in order, as the ladder runs them (`evict_lower` skipped; up to `omit`), until one creates a variant of the box's size; the box becomes a
  candidate of that variant and level as for level 0 (§6.7). When it is statically
  feasible and free, the item takes it; otherwise the ladder runs as usual. The steps
  run only once per item (the ladder reuses their candidates).

Pinned labels (`warm_start.pin`, whatever `weights.stability`; ADR motion/pinned-labels):
for a view that only moved, as a map that was panned, where every label can stay. After a
zoom the labels that sit at their items can stay as well, their boxes moved with their
anchors; the host marks the others (`pin: false` in their placements), which the changed
scale gives a better place: a label on a leader, an area's label beside it.

* Before the first band, the items (except `keep_with` members) take their warm-start
  candidate in total order, whatever their keys: the level-0 one (§6.7), else the one of
  a ladder variant (above). An item takes it when it is statically feasible, free of the
  labels pinned before it and within the label budgets; its label is then **pinned**.
  With `prefix` omission the pinned labels are no part of the prefix. The `regions` class
  (§4.8) does not reject these two candidates of a pinned solve: the region map is a
  raster, its cells lie elsewhere on the drawing once the view has moved, and a box at
  the limit of `max_foreign` would lose its place to that. Their region costs count.
  An item whose warm-start placement says `pin: false` takes no part in this: it is placed
  in the bands like an item of a solve without the pin, with its warm-start candidates.
* With `pin: "yield"` the labels give way to more important ones among them. The bands
  run in two rounds: first those of the items the warm start has a label for, then those
  of the other items; a band is the items of one key in a round. The items of a band take
  their warm-start candidates when its turn comes (with `prefix` omission there are no
  rounds: each item takes its own in its turn, in total order). So a label keeps its box
  unless a more important label of before needs the place, and what is new comes after.
  `evict_lower` and the priority repair may remove a pinned label like any label of
  lower priority (it is then no longer pinned, and is placed again in its turn), and the
  `regions` class rejects its box like any other. The warm-start box of a line item
  (§6.5a) that no longer lies along the line as a warm start must (the line under the
  label runs and bends otherwise at the new scale) is **re-seated**: its candidate is the
  label of §6.5a at the point of the line nearest to the box's centre (clamped to keep
  the label on the line), on the line, above or below it, whichever of the places there
  has its centre nearest across the line to the box's centre (the first on ties); none
  when that stretch is no place (its bend or chord) or has none. The
  surroundings of a label change with the scale: its box may no longer be good, and the
  place a less important label had may be the best one of a more important label.
* The bands then run for the other items as always. No ladder step removes a pinned
  label (with `pin: true`): `evict_lower` takes no candidate that conflicts with one.
* When a label is pinned, the solve ends after the greedy pass with the first rule of the
  priority repair (§10.3) alone, in one pass over the omitted items (with their pruned
  level-0 candidates), where no pinned label counts as removable (with `pin: true`): an
  item left without a label takes a place that is free or that only unpinned labels of
  lower priority hold. No local search, no fans, no boundary columns, no other repair
  (§10.2, §10.3). The solve only adds labels
  around the pinned ones; the verification still runs. `stats.strategy_used` is
  `greedy`, `stats.pinned` the number of pinned labels.

So a label keeps its box exactly, where the hard rules still allow it, and an item that
is more important than a pinned label in its way waits: `stats.priority_inversions`
counts such items, and their reason is `omitted_by_priority`. Nothing is pinned without
a warm-start box of the size of a variant.

### 10.2 Local search

Moves: relocate one item; swap (relocate an item into a position that conflicts with one
other item which is relocated in turn); insert an unplaced item by an ejection chain of
depth ≤ 3; switch a label variant. Acceptance: hard feasibility is invariant; the
priority objective (strict: placed key multiset, lexicographic; prefix: prefix length;
weighted: tier-wise weight sums) must not get worse — with `prefix` omission no move
leaves the mark of an item before the end of the prefix uncovered that a moved label
covered (§9.2), and an insertion tries the item at the end; cost changes are accepted by the
Metropolis rule `u < exp(−Δ/T)` with a geometric schedule from `T₀` to `T₀/1000` over the
iteration budget. With `weighted` omission, which no priority repair follows (§10.3), an
insertion is undone when it makes an omitted item placeable once labels of strictly lower
key were removed (the removal test of §9.2) where it was not before: the items checked are
those with a candidate meeting (within the leader spacing reach) a label the insertion
places, moves or removes. `T₀` is the median increase of the static cost over 50 random
relocation probes, of those that increase it (0.1 when none does). `Δ` is the change of
the moved labels' own costs (static plus dynamic against the other labels); what a move
changes in the dynamic costs of the other labels is not part of it. The search keeps the
best state since the last insertion by the running sum of the `Δ`s and returns to it at
the end when the walk ended above it and its total cost, computed afresh, is lower than
the walk's. The iteration budget is
`min(max_iterations, time_budget_ms × rate, 400 × n_items)`, `rate` = 100 (Rust) or 40 (TS).

### 10.3 Uncross repair and verification

After search: fan labels (§6.8); the boundary labels of each side are re-stacked jointly
(§6.6) when that keeps them feasible and lowers their cost, and the sides' columns take in
items without a label (§6.6, filling); any two crossing leaders (only
possible when `avoid.leader.leaders` is soft) are uncrossed by exchanging label positions when that shortens the total leader
length. With `prefix` omission, a re-stacking or exchange that would leave a mark before the
end of the prefix uncovered (as in §10.2) is not made. With `strict` omission, the **priority repair** then visits the omitted items in
total order (except `keep_with` members and items cut by the time guard): an item with a
usable candidate (statically feasible) that
conflicts with no placed label, or only with labels of strictly lower key (not required),
takes the candidate with the fewest such labels (then the smallest sum of their gains,
then the lowest cost, then the lowest candidate id) within the label budgets, and those
labels are removed and visited in their turn. An item without such a candidate tries, by
the same rule, its level-0 candidates that the pruning of §6.7 dropped (generated again,
without distant ones; fan and boundary ones excepted; the first found on ties). An item
still without one may **move one label aside** (ADR priority/repair): of its usable
candidates (fan and boundary ones excepted), cheapest first (ties by id), the first 8 whose conflicts are one label `b` of a key not strictly
lower than its own (or required, not a fan or boundary label) and at most one removable
label are tried; `b` moves to one of the 16 cheapest of its usable candidates (fan and
boundary ones excepted) and of its level-0 candidates that the pruning of §6.7 dropped
(generated again, without distant ones, after all others on ties) that conflicts with
neither the item's candidate nor a placed label but removable ones; at most one label is
removed in all, within the label budgets. The choice: fewest removed, then the smallest
gain removed, then the smallest cost change (the item's candidate plus `b`'s new cost
minus its old), the first found on ties; the removed label is visited in its turn. When a
label was moved aside, the pass runs once more without such moves, in which an item tries
the level-0 candidates that the pruning dropped only when its mark (and area), inflated by
`placement.offset`, the largest width or height of its level-0 variants and the largest
label margin, touches the old place (box and leaders) of a moved label. The search keeps
the priority objective, but a move can free a position that a lower label then takes;
after the repair the removal test of §9.2 finds no inversion. Then all hard constraints
are re-verified exactly. A violation found here is a bug; the offending lower-key label is
removed and the item reported as omitted.

### 10.3a Cancellation and progress

Hosts may cancel a solve (a cancellation token, an `AbortSignal`). The solver polls the
request at every priority band and every 64 items of the greedy pass and every 256
local-search moves. Once cancelled it stops improving:
the greedy pass places no further items (they are reported as `budget_exhausted`), the
searches keep their best state, and repair and verification still run, so the result
is valid; `stats.cancelled` is `true`. Progress is reported per greedy band and every
256 local-search moves as `(phase, fraction)`.

### 10.4 Determinism

* No iteration over hash containers in decisions; stable sorts with total comparators.
* Float math only uses IEEE-754 `+ − × ÷ sqrt` (correctly rounded), exact operations
  (comparisons, negation, `abs`, `%` = fmod, scaling by powers of two) and the shared
  `det_math` functions. Platform math (`Math.sin`, `Math.round`, libm `exp`, `hypot`, …)
  MUST NOT be used. `det_math` is implemented with the same operation sequence in every
  implementation (Rust `la_expr::det_math`, TypeScript `detmath.ts`), so its results are
  *identical*; `conformance/math/` checks them bit for bit:

  | function | definition, special cases |
  |---|---|
  | `ln(x)` | natural logarithm; `ln(±0) = −∞`, `ln(x < 0) = NaN`, `ln(+∞) = +∞` |
  | `ln_1p(x)` | `ln(1 + x)`; `ln_1p(−1) = −∞`, `ln_1p(x < −1) = NaN`, `ln_1p(±0) = ±0` |
  | `exp(x)` | `eˣ`; overflow → `+∞`, underflow → `+0` (gradual underflow) |
  | `pow(x, y)` | special cases of C99 Annex F (`pow(x, ±0) = 1`, `pow(1, y) = 1` even for NaN, `pow(−1, ±∞) = 1`, signed zeros and infinities, finite `x < 0` with non-integer `y` → NaN); integer `y` with `\|y\| ≤ 2³⁰` by repeated squaring, otherwise `exp(y · ln\|x\|)` (sign from the parity of `y`), both in double-double precision |
  | `sin_cos_deg(d)` | `(sin d°, cos d°)`: `d % 360` exactly, reduced to `[−45°, 45°]` in degrees, then converted to radians with the double-double constant π/180; exact at multiples of 30° and 45° (`sin 45° = cos 45° = sqrt(0.5)`, `sin 30° = 0.5`, `cos 30° = sqrt(0.75)`); `cos` is never `−0`; `sin(±0) = ±0`, `sin(k·180°) = +0` for `k > 0` and `−0` for `k < 0`; non-finite `d` → NaN |
  | `atan2_deg(y, x)` | angle of `(x, y)` in degrees in `[−180, 180]` with the special cases of C99 `atan2` (signed zeros, infinities); exact on the axes and for `\|x\| = \|y\|` (±45°, ±135°) |
  | `cbrt(x)` | real cube root (odd function) |
  | `floor`, `ceil`, `trunc` | exact (C semantics incl. signed zeros) |
  | `round_half_away(x)` | nearest integer, halves away from zero (C `round`); **not** JS `Math.round` and not `floor(x + 0.5)` (wrong for 0.49999999999999994) |

  NaN results are the canonical quiet NaN (a conformance check accepts any NaN). Not
  normative but measured (`conformance/math/README.md`): the error is below 0.55 ulp for
  every function (subnormal results: one more ulp), and `det_math` agrees with glibc and
  V8 within 2 ulp.
* Random numbers: PCG32 (PCG-XSH-RR 64/32), `step()`: `state = state ·
  6364136223846793005 + 1442695040888963407 (mod 2⁶⁴)`:
  * seeding with a 64-bit `seed`: `state = 0; step(); state += seed; step()`;
  * `next_u32()`: `old = state; step(); x = u32(((old >> 18) ^ old) >> 27); rot = old >> 59;`
    result `x` rotated right by `rot`;
  * floats: `next_f64() = next_u32() / 2³²` in `[0, 1)`;
  * bounded integers: `next_below(n) = (next_u32() · n) >> 32` for `n < 2³²`, exact in 64
    bits (`= floor(u32 · n / 2³²)`); `next_below(0) = 0`; every call consumes one output;
  * `shuffle(a)`: Fisher–Yates from the end — for `i = len−1` down to `1`, swap `a[i]`
    and `a[next_below(i + 1)]`. A *PCG32 permutation* of `n` items (§9.1 `random` ties)
    is `shuffle([0, 1, …, n−1])` on a fresh generator; its `k`-th element is the input
    index of the item at position `k`.

  TypeScript emulates the 64-bit state without `BigInt` (32-bit halves, 16-bit limbs for
  the products). Vectors: `conformance/math/pcg32.json`.

---

## 11. Result

See `schema/result.v1.json`. Placements are reported in input order. `cost` is the final
total cost of the label (static + dynamic). `stats.hard_violations` and
`stats.leader_crossings` are computed by the independent verification pass. A placed
label reports `anchor`, its item's reference point in canvas px (point items: the
anchor; area items: the pole of their polygon, §6.5; line items: the point halfway along
the line, §6.5a), so that a result passed as
`warm_start` moves with the anchors (§6.7). A turned label (§6.5, §6.5a) reports `rotation`, in
degrees clockwise on screen (from −90° to 90°; down to −100° for a label along a steep
line, which reads upwards), and as `box` the label before it is turned about the box's
center: a host draws the text in `box` as for any label and turns it
(SVG: `transform="rotate(rotation, box.x + box.w/2, box.y + box.h/2)"`). The same holds
for `candidates`.
