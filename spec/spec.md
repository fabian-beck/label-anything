# Label Anything — specification v1

Status: normative for `label-anything` 0.x. The JSON Schemas in `schema/` define the
syntax, `defaults.md` the default values, `presets/` the presets, `expr.peg` the
expression language. This document defines the **semantics** that every implementation
(Rust core, TypeScript core, and everything built on them) must follow. Section numbers
§x.y are kept stable.

The key words MUST, SHOULD and MAY are used as in RFC 2119.

---

## 1. Overview

One problem goes in, one result comes out:

```
result = place(problem)            // problem.v1.json -> result.v1.json
report = validate(problem)         // { valid, errors[], warnings[] }
```

Pipeline: `validate → normalize → measure label variants → priority (font classes:
rescale and measure again) → prepare obstacles → candidates → greedy (+ ladder) → fan
labels → (local search → columns → priority repair) × 2 → verify → finalize`.

Two implementations (Rust, TypeScript) MUST satisfy the conformance suite
(`conformance/`). Results need not be bit-identical, but hard-constraint guarantees MUST
be identical. Where this document says *identical*, the two implementations MUST produce
the same bits for the same input.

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
polygons and paths, area polygons, the points of line anchors, vector obstacles, the
`focus` of a priority term) are mapped by

1. `transform` `[a,b,c,d,e,f]` if present: `x' = a·x + c·y + e`, `y' = b·x + d·y + f`;
2. then, if `y_axis = "up"`, `y'' = canvas.height − y'` (requires `canvas`).

Radii, widths, sizes, offsets and `relative` mark geometry are pixel lengths and are
never transformed: a mark's `r`, `rx`, `ry`, `w`, `h`, the `width` of a line anchor, the
radius of a vector layer's
`points` and `circles`, the stroke `width` of its `polylines` and the sizes of its
`shapes`. A vector layer's `rects` (`[x, y, w, h]`) are geometry, not sizes: the corners
`(x, y)` and `(x + w, y + h)` are both mapped (a rotating or shearing `transform` maps the
rect to the parallelogram of its four corners). SVG and raster backgrounds are in canvas
pixels (see §4). Output is always canvas pixels, y down.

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

The **view** of an area or a line is where its label goes when it runs out of the picture
(§6.5, §6.5a): the label area, when `canvas_edge` is hard for labels, and in a window
(below) the canvas, or for an area whose pole of inaccessibility lies in the working extent
the working extent (where both bound it, their intersection). Otherwise there is none.

**Windows.** With `canvas.overscan` (a length, not `null`) the canvas is a **window** on
a larger drawing (ADR motion/windows). The host passes the items and obstacles up to
`overscan` beyond the canvas edges, areas and lines whole, and cuts the labels and
leaders it draws at the edges. Then:

* The canvas bounds neither labels nor leaders. Labels must lie inside `canvas.region`
  shrunk by the padding when a region is given: the bounds of the whole drawing in canvas
  coordinates, which may reach beyond the canvas. Without a region there is no label
  area: no `canvas_edge` class and no edge term (§8).
* The **working extent** is the canvas grown by `overscan` on every side. The grids
  (§4.1) cover it.
* Beyond the working extent, as beyond the canvas with `allow_outside`, the exact tests
  hold (§4.3) and the grids are empty: no coverage costs, no free-space seeds.
* An item with a point anchor whose mark lies entirely beyond the working extent (its
  bounding box does not touch it; not an area or a line anchor, which are passed whole)
  is a **mark only**: it gets no candidates and no label
  (reason `outside`, §9.3), and its mark counts like every item's. Not so while its
  warm-start box (§6.7) touches the canvas. A host passes the points about a label's
  reach beyond the overscan. The `auto` preset's crowding rule (§6.6) counts the other
  items only.

Everything else that refers to the canvas keeps to it: the default focus of `centrality`, the
sides of the boundary model (§6.6), the position of raster backgrounds.

`canvas.background` is the colour of the canvas where no raster lies. It only enters the
backdrop luma of the `contrast` cost term (§4.6, §8).

### 2.4 Merging defaults and presets

Effective options = `defaults.md` ← aggressiveness level ← `presets/<preset>.json#options`
← problem. Objects merge recursively; arrays and scalars replace. Maps keyed by class
(`avoid.label`, `avoid.leader`) merge per key. Preset `none` contributes nothing.

**Aggressiveness** (`placement.aggressiveness`; ADR placement/aggressiveness): how hard the
engine tries to place every label, in three levels. The level is the problem's
`placement.aggressiveness`, else the preset's, else `medium`. Its column of the
aggressiveness table in `defaults.md` replaces the defaults of the options it lists; a
preset or the problem that sets one of them overrides it, as it overrides any default.
No level changes the type size.

---

## 3. Items

### 3.1 Identity and order

`items[i].id` defaults to `String(i)`. Ids MUST be unique (`duplicate_id`). The input
index `i` is the item's *input order*.

### 3.2 Marks (item geometry)

`anchor.mark` (default `defaults.mark`) is the geometry of the
labeled feature. The anchor point `(x, y)` is the shape's **reference point**:

| shape | geometry | reference point |
|---|---|---|
| circle | disc of radius `r` | center |
| ellipse | `rx`, `ry`, rotated by `rotation` (deg, clockwise) about the center | center |
| rect | `w × h`, corner radius `corner_radius`, rotated about the center | center |
| polygon | `points` (+ `holes`); absolute input coords, or px offsets if `relative` | the anchor as given |
| path | SVG path data, flattened to polygons (below) | the anchor as given |
| icon | `w × h` box placed so that its `tip` (default `[w/2, h]`) is on the anchor; optional `silhouette` | the tip |
| from_svg | outline of the SVG element(s) with `svg_id` / matching `selector` (§4.5) | the anchor as given |

The curves of a path are flattened with a tolerance `t` of 0.25 px on the canvas, which is
0.25 / s in the units of the path, with the largest singular value `s` of the coordinate
map (1 if `relative`). A Bézier curve is halved until its control points lie within `t` of
the chord, 12 times at most; an arc of the larger radius `r` gets `⌈|Δθ| / √(8·t/r)⌉`
segments, 4096 at most. All paths of a problem together get at most 2·10⁶ points from
their curves (error `limit`).

An absolute polygon or path whose bounding box holds the origin of the input coordinates
but not the anchor gets a warning `mark_off_anchor`: most likely its points are offsets.

Every mark is an obstacle of the reserved class `items` (§4.4). The `holes` of a polygon
mark and of an area anchor are cut out whichever way they wind: a hole wound like the
outer ring (signed area of the same sign) is reversed before use.

### 3.3 Shape kernel

Every implementation provides the same operations on shapes, with identical algorithms:

* `bbox()`; `contains(p)`; signed `distance(p)` (negative inside);
* `support(d)`: the point of the shape that is extreme in direction `d` (for an edge or
  flat side: the point of that edge closest to the reference point's projection);
* `boundary_point(dir)`: where the ray from the reference point leaves the shape. Polygons and
  rectangles find it by 48 halvings of the ray for containment, so that in a concave shape
  it need not be the first such point. From a reference point outside the shape (the middle
  of a ring, an anchor beside its mark): where the ray crosses the outline for the last time
  or, if it misses the shape, the point of the outline nearest to the reference point;
* `offset(o)`: Minkowski inflation by a disc of radius `o` (support point
  `support(d) + o·d/|d|`, exact for all shapes);
* `intersects_rect(r)`, `intersects_segment(s)`, `rasterize(grid)`.

Concave shapes use their convex hull for `support` and their true outline for
containment, distance and intersection tests.

---

## 4. Obstacles

### 4.1 Grid

Cell size `c = solver.grid_cell`, or `auto` = `clamp(min_font_size / 4, 1, 4)` where
`min_font_size` is the smallest effective font size of all labels. The grid covers the
working extent, `W × H` px (the canvas; in a window the canvas grown by the overscan;
without a canvas the unbounded extent, §2.3), with `cols = ceil(W / c)`, `rows = ceil(H / c)` cells,
origin at the extent's top-left (the canvas origin, without overscan).

The grid has at most `N = min(16·10⁶, 64·10⁶ / n)` cells, with `n` the number of classes
that the obstacles may have: those of the vector layers and of what the SVG backgrounds
draw, and every one that the options of a raster name. When the `auto` cell size would
exceed that, `c` becomes `max(c, sqrt(W·H / N))` and is then multiplied by 1.25 until
`cols · rows` fits. An explicit `solver.grid_cell` that exceeds the limit, and a working
extent that is not finite, are errors (code `limit`).

Every class that occurs and is not `ignore` for both labels and leaders gets one
**coverage grid**: `u8` per cell, `0..255` = fraction of the cell covered (`255` = full).
A cell touched by geometry never stores 0 (minimum 1). From each coverage grid a
**summed-area table** (SAT) of `u32` values is built with wrapping arithmetic.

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
samples inside gets coverage 1.

### 4.3 Exact layers

Hard tests against vector geometry are **exact**: vector primitives of classes that are
hard for labels or leaders, all item marks, and the dynamic layers `labels` and
`leaders` are kept in uniform-grid spatial indexes and tested with exact geometry
(rect–circle, rect–polygon, rect–capsule, segment–segment, …). Raster-derived classes
are tested on their grid: a rectangle "touches" a raster class iff its covered area > 0.

### 4.4 Classes

* `items`: all item marks (their true shapes; line anchors and area anchors with a dot
  contribute that dot only, area anchors without one nothing, see §6.5 and §6.5a).
* `labels`, `leaders`: placed labels and leaders (dynamic, exact).
* `canvas_edge`: outside of the label area (§2.3).
* `points`: unlabeled points: the marks of items with a blank label (§5.1), and what vector
  layers and SVG rules put into this class.
* `ink`, `text`: produced by SVG/raster backgrounds (and usable in vector layers).
* any other string: user classes.

`avoid.label[k]`, `avoid.leader[k]` give `"hard"`, `"ignore"` or a weight `w ≥ 0`; the
key `"*"` is the default for classes not listed. Unknown classes in `avoid` (not present
in any source and not reserved) produce a validation **warning** `unknown_class`. So do
`points`, `ink` and `text` in a solve with an SVG or raster background, unless a source can
have the class (`ink`: every SVG, and a raster by its options) or, for `points`, an item has
a blank label; with the value `"ignore"` they do not.

**Marks of less important items** (`lower_items`, ADR priority/lower-items). The key `lower_items` of
`avoid.label` and `avoid.leader` (not a class; `"*"` does not set it) is the policy for
the marks of items `j` of lower priority key than the label's item `i` (§9.1:
`key(j) < key(i)`; never members of `i`'s group, `item.group`); without it they follow `items`.
A soft `lower_items` counts its own coverage cost instead of that of `items` (§8). When
`avoid.label.lower_items` is given and not hard, a label of `i` that overlaps the mark
of a less important `j` (the exact test of `items`) **excludes every label of `j`**: the
two labels conflict like overlapping labels, whatever `avoid.label.labels` says. Unless
`avoid.label.lower_items` is `"ignore"` or `j` is an area or a line, whose dot is not drawn,
such a label is its item's **last resort**: the solver takes it where it finds no other place
(§10.1).

**Label margin** (`defaults.margin`; ADR placement/margin). One length sets the space around
an item's label: its margin `m`, its **label gap** `g = 2m` and its side margin `k = 2.5m`
(below). Its leader keeps the same clearance whatever the margin (§7).

* With `avoid.label.labels` hard, two labels conflict when their boxes come closer than
  the larger label gap of their items, `g`: `dist(box_a, box_b) < g − EPS`. With
  `g ≤ EPS`, their interiors must not overlap (exact shapes).
* With `avoid.label.items` hard, a label (not internal) overlaps no other item's mark and
  keeps its item's margin `m` from it: it is infeasible when `dist(mark_j, box) < m − EPS`
  and `dist(mark_j, box) < dist(mark_j, bbox(mark_i))`.
* Warm-start candidates (§6.7: an item's warm-start box at any size, and its nudges)
  keep half the gap and the margin: two of them conflict below `g / 2`, and one is
  infeasible below `m / 2` from another mark.

**Own mark nearest** (`placement.own_nearest`; ADR placement/margin). A label
without a distant leader — an adjacent or slider label, with or without a stub (§6.9) —
comes no closer to the mark of another item than to its own, and without a stub it is
nearer to its own by its margin: it is infeasible when
`dist(mark_j, box) < dist(mark_i, box) + s − EPS` for an item `j` (not a member of `i`'s
group) whose mark the label may not cover (`items`, or `lower_items` for a less important
`j`, hard), where `s = min(m + (k − m) · max(0, f_j − f_i), |p_j − p_i|)` for a label
without a stub (`m` its margin and `k = 2.5m` its side margin, both at half for warm-start
candidates; `k = m` for an area or line item's mark, its dot, and for the label of an area
item without a dot, whose `mark_i` is the area itself, §6.5;
`p` the marks' reference points) and `s = 0` for one with a stub. `f` says how squarely a
mark lies beside a side of the box: for the offset `(dx, dy)` of its reference point from
the box (0 along an axis where the point lies within the box's extent),
`f = |dx² − dy²| / (dx² + dy²)`, and 1 for an offset of 0. Internal labels and labels on
distant leaders are exempt.

The rule holds against the **marks of less important items that the label may cover** as
well (`avoid.label.lower_items` given and not hard; ADR priority/lower-items), by the same
test without the side margin (`k = m`), unless the label hides the mark. A label **hides** a
mark when the mark's bounding box lies inside the label box and, with a text of several
lines, within the width of each line (and its padding) whose row it touches: beside a
shorter line it stays in view. The row of a line ends at `0.7 b + 0.3 b'`, `b` and `b'` the
baselines of this line and the next. An item's mark is hidden only if the label overlaps it
as well, which excludes every label of its item (above). The rule holds against these marks
only for an item of which one of the 8 fixed positions (§6.1) of its first variant hides or
keeps clear of each of them by this test with its margin; otherwise the item's labels follow
the rule for the marks they may not cover only. Marks that are soft or ignored through
`items` alone stay outside the rule.

The rule holds against the **unlabeled points** as well (ADR placement/unlabeled-points),
unless `placement.own_nearest` is `"items"`: the discs of vector layers (`points`,
`circles`) and the closed shapes of class `points`, of classes labels do not `ignore`, whose
centre (of the bounding box) lies at least 0.5 px from every item's reference point. The
label is infeasible when `dist(point, box) < dist(mark_i, box) + s − EPS`, `s` as above
with the point's centre for `p_j` but without the side margin (`k = m`). A point that the
label hides is exempt (its class's cost applies, §8). How far the rule holds against the
unlabeled points is decided per item, by the positions of its first variant:

* When one of the 8 fixed positions (§6.1) keeps clear of the points by this test with its
  margin, the rule holds as stated.
* When none does, the points around the mark are counted: the unlabeled points whose
  bounding box touches the bounding box of the 8 fixed positions' boxes, each inflated by
  its distance from the mark plus the margin. With more than 64 of them, the points within
  the reach of the item's leaders are then counted: the box `w/2 + leaders.max_length`
  to either side of the item's reference point and `h/2 + leaders.max_length` above and
  below it (`w × h` the box of the first variant), on a grid of cells of `8c` from the grid
  origin (§4.1), `ceil(cols / 8) × ceil(rows / 8)` of them, each point in the cell of the
  centre of its bounding box (none outside these cells): `n` points in the cells that the
  box overlaps, which have the area `A`. With `n · em² > A` (`em` the item's font size) the
  item's labels follow the rule for items' marks only.
* Otherwise, and with at most 64 points around the mark, the item's slider positions
  (§6.2; none without the `slider` model) count as well as the fixed ones. When a slider position keeps clear of the points by the test
  with the margin, the rule holds as stated; when none does, it holds with `s = 0` for the
  item's labels.

With `placement.own_nearest: false` the rule does not apply at all.

### 4.5 SVG backgrounds

Implemented identically by `label-anything-svg` and `@label-anything/svg` (ADR obstacles/svg) and
tested by `conformance/svg/`. All output is in canvas pixels, y down.

**Parsing.** XML 1.0 with namespaces and internal DTD entities; input that is not
well-formed is an error (`parse`). The root must be `<svg>` (SVG namespace or none,
else `invalid_value`); elements in other namespaces are never drawn. Limits (error
`limit`): 1024 nesting levels, 10⁶ elements, 2·10⁶ rendered elements after `<use>`
expansion, 8·10⁶ points; content more than 64 render levels deep (elements plus `<use>`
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
`vector-effect`, `letter-spacing`, `word-spacing`, `direction`. Priority (lowest first):
presentation attributes, `<style>` rules (by specificity, then source order; rules whose
selector is outside the subset below, or uses a pseudo-class but `:root`, are dropped;
@-rules are skipped), inline `style`, `!important` rules, inline `!important`. Invalid
values are ignored; `inherit`, `initial`, `unset` work. All properties but `opacity`,
`display` and `vector-effect` inherit; `opacity` multiplies down the tree. `var(--name,
fallback)` is replaced by the custom property of the element or its nearest ancestor with
one, else by the fallback; without either (or when custom properties refer to one another
more than 8 deep, or with more than 10,000 UTF-16 units of text to read) the property is
`unset`. `light-dark(a, b)` is the colour `a`. A paint is *none* for `none`, colours with
alpha 0 and `url(#id)` with a missing target and no fallback; existing paint servers and
`currentColor` count as opaque. An element is **filled** if fill alpha × `fill-opacity` >
0 (images: always; `<line>`: never), **stroked** if stroke alpha × `stroke-opacity` > 0
and `stroke-width` > 0, and **drawn** if it is rendered (not `display:none`, not inside
`<defs>`, `<clipPath>`, `<mask>`, `<marker>`, `<pattern>`, `<symbol>` or other
non-rendering elements unless instantiated by `<use>`), its `visibility` is `visible` and
the product of opacities is > 0.

**Geometry properties.** As CSS declarations, `x`, `y`, `width`, `height`, `cx`, `cy`, `r`,
`rx`, `ry` (lengths; the size of the root in no percentage), `transform` and
`transform-origin` override the attribute of the same name. The property `transform` has the
2-D functions of CSS with angles in `deg`, `grad`, `rad` or `turn`, and lengths with a unit
or in per cent of the nearest `viewBox` (else viewport). `transform-origin` `(x, y)` (default
`0 0`; also as an attribute; lengths, percentages as for `transform`, `left`, `center`,
`right`, `top`, `bottom`) makes the transform
`translate(x, y) · transform · translate(−x, −y)`.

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
patterns, `<foreignObject>` content, external resources, `calc()`; and with an `ignored`
warning for the first use of each `transform-box` other than `view-box`, `writing-mode`
other than horizontal and the path of a `<textPath>`.

**Flattening** (tolerance `tolerance`): quadratic and cubic Béziers are transformed to
canvas px and split into n uniform parameter steps, n = ⌈√(k·M/tol)⌉, M = maxᵢ |Pᵢ − 2Pᵢ₊₁ +
Pᵢ₊₂|, k = ¼ (quadratic) or ¾ (cubic). Elliptical arcs (SVG implementation notes F.6.5;
radii that are too small are scaled up and the centre is the chord midpoint), circles,
ellipses and rounded corners are sampled uniformly in their angle with n = max(⌈|Δθ| /
(2·acos(1 − tol/r))⌉, ⌈|Δθ| / 90°⌉), r = the largest singular value of CTM · R(φ) · diag(rx,
ry); n ≤ 4096. (In `det_math`, §10.4, with angles in degrees: acos x = atan2(√((1 − x)·(1 +
x)), x).) All vertices lie on the exact curve and the polyline is within `tol` of it.

**Text boxes.** Whitespace in a `<text>` collapses to single spaces and is trimmed at both
ends (`xml:space="preserve"`: tabs and newlines become spaces). `<tspan>`, `<a>` and
`<textPath>` content is laid out in order; the first value of `x`, `y`, `dx`, `dy`
(lengths, em, %) positions it, and an absolute `x` or `y` starts a new chunk. A run spans
`measure(text, font_size, first font family, weight)`, plus `letter-spacing` for each code
point and `word-spacing` for each space, horizontally and the measuring font's ascent
above / descent below the baseline (`dominant-baseline` `middle`, `central`,
`mathematical`: centred on y; `hanging`, `text-top`, `text-before-edge`: top at y;
`ideographic`, `text-bottom`, `text-after-edge`: bottom at y). The engine measures SVG
text with the bundled fonts (§5.2): their advances, and their ascender and descender
(1.069 em and 0.293 em); an SVG parser without fonts uses 0.55 em per code point, 0.8 em
and 0.2 em. The runs of an element with a `textLength` (> 0; that of its descendants comes
first) are as wide together, each in proportion. `text-anchor` shifts a chunk by 0, ½ or 1
times its advance, with `direction: rtl` (of its first run, as the anchor) by 1, ½ or 0.
The box of each chunk (union of its visible, painted runs) is transformed by the CTM; its
axis-aligned bounding box is the `Rect` primitive, attributed to the `<text>` element.

**Boxes and attribution.** Every rendered element has a geometry bbox (without stroke
width; ignoring visibility, paint and opacity, like `getBBox`): its own geometry or the
union over its rendered descendants (for `<use>`: its instance). Geometry drawn through
`<use>` is attributed to the **outermost** `<use>`: classification, `from_svg` lookups
and selectors see that element, never the referenced ones.

**Classification.** Primitives are classified by the first rule of `classes` (else the
preset's `svg_classes`) whose selector matches the element they are attributed to, else
as `ink`; class `ignore` drops them. Selector subset (also for `from_svg`):
type selectors (case-sensitive), `*`, `.class`, `#id`, `[attr]`, `[attr=value]` (value
quoted or not, exact match), `[attr^=value]`, `[attr$=value]`, `[attr*=value]` (prefix,
suffix, substring; an empty value matches nothing), compound selectors, descendant
(whitespace) and child (`>`) combinators, comma lists, CSS escapes, and the pseudo-classes
`:small` (element bbox ≤ 16 px in both dimensions), `:background` (bbox ≥ 90 % of the
canvas in both dimensions), `:filled` and `:unfilled`. Anything else is a `pattern` error.

**Regions.** `regions` (a selector, or rules `{selector, region}`) puts the fills of the
matching elements on the region map (§4.8), whatever their class.

`auto_mark_items: true`: items with `svg_id` take their mark geometry from that SVG
element (as `from_svg`), and that element is removed from its class. A `from_svg` mark is
the element's outline: per drawn shape its fill polygon, else its text boxes, else its
stroke capsules (round ends and joins within the larger of 0.25 px and 1 % of the half
width). A mark of several shapes is their union. When no element has the `svg_id`, or what
is found draws nothing, the mark is a disc of radius 2 px and an `ignored` warning says
which.

### 4.6 Raster backgrounds

The raster is decoded to RGBA8 (PNG, JPEG, WebP where available, or raw `rgba`) and
mapped onto the canvas with `scale` raster px per canvas px at `offset`. Each mode
(`ink`, `alpha`, `cost`, `classmap`, `saliency`) produces a per-pixel value in [0,1]
(*Pixel values*, below), which is area-averaged into the grid.

Decoding of PNG and raw RGBA, every mode, the area averaging and the quantization are
*identical* in all implementations (reference: the `label-anything-raster` crate; tests:
`conformance/raster`). Arithmetic is IEEE-754 binary64 with `+ − × ÷ sqrt` only,
evaluated in the order written (left to right), plus exact integer arithmetic.

**Sources.** `source` is a `data:` URL (prefix and `;base64` marker case-insensitive,
media type not interpreted, payload base64 or percent-encoded), bare base64 or a file
path, which the host resolves. Bare base64 is text of more than 4096 characters, or text
that starts, after whitespace, as the base64 of a PNG, JPEG or WebP image does
(`iVBORw0KGgo`, `/9j/` or `_9j_`, `UklGR`); every other text is a path. `rgba.data` is
base64 of exactly `width·height·4` bytes. Base64 accepts the standard and the URL-safe
alphabet, ignores ASCII whitespace, and allows padding only when it completes the last
quantum (only whitespace may follow it); a final quantum of one character is an error.
Formats are recognized by signature.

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
`createImageBitmap`); their pixels may differ between decoders. A JPEG is turned upright by
its EXIF orientation, as every viewer shows it; its size is that of the turned image. The
metadata of PNG and WebP files is ignored.

Errors are structured, never crashes: `invalid_base64`, `invalid_data_url`,
`unsupported_format` (unknown signature), `corrupt_image`, `invalid_dimensions`,
`limit_exceeded`, `unsupported` (no decoder in this build/environment).

**Placement.** Raster pixel `(px, py)` covers the canvas square
`[ox + px/s, ox + (px+1)/s) × [oy + py/s, oy + (py+1)/s)` (`s` = `scale`,
`(ox, oy)` = `offset`); grid cell `(gx, gy)` covers
`[x0 + gx·c, x0 + (gx+1)·c) × [y0 + gy·c, y0 + (gy+1)·c)`.

**Compositing.** A pixel `(r, g, b, a)` is composited over a backdrop colour per
channel as `c' = (c·a + bg·(255 − a) + 127) div 255`. The backdrop is the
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
  significant). A pixel composited over the background colour (`ink.background`) goes to
  the entry with the smallest distance among those within `classmap_tolerance`
  (`≤`; ties → first listed); an `"ignore"` entry drops it. A pixel without a match is
  background, and dropped, if its distance to the background colour is ≤ `ink.threshold`;
  else it goes to `ink` if `unmatched` is `"ink"`. The chosen class gets `v = 1`. One
  coverage grid is produced per class with non-zero coverage, in palette order of first
  occurrence, followed by `ink` for unmatched pixels if `ink` is not a palette class.
* `saliency`, on the integers `n` of `cost`: Sobel `gx`, `gy` with replicate-clamped
  neighbours (exact), `G = sqrt(gx·gx + gy·gy)`; the 5×5 window clipped to the image has
  `k` pixels with sum `S`, `C = |k·n − S| / k`. Both are averaged on their own (below), into
  `covG` and `covC`, and `cov = (covG / max G + covC / max C) / 2` with the maxima over the
  whole image (a term is 0 when its maximum is 0).

**Area averaging and quantization.** Per axis, a pixel interval `[p0, p1)` and a cell
interval `[g0, g1)` (computed as in *Placement*) have the weight
`w = (min(p1, g1) − max(p0, g0)) / c`, used iff the overlap is > 0. Then

```
h[py][gx]   = Σ over px ascending of  v(px, py) · wx(px, gx)
cov[gy][gx] = Σ over py ascending of  wy(py, gy) · h[py][gx]
```

each sum starting at +0 and adding term by term (zero terms may be skipped; they never
change a sum). The coverage byte is `q = min(255, floor(cov·255 + ½))`, and 1 if `q = 0`
but `cov > 0` (§4.1).

**Dilation** (`ink` only): a 3×3 maximum filter applied `ink.dilate` times to the
quantized grid, cells outside the grid ignored.

Inconsistent geometry (scale or cell not finite and > 0, non-finite offsets or grid
origin) yields zero coverage.

**Backdrop luma** (for the `contrast` cost term, §8). With `weights.contrast >
0` and at least one raster source, the engine also records how light the backdrop behind
the labels is, whatever the sources' modes. The backdrop grid has cells of `C = 2c` from
the grid origin, `ceil(cols / 2) × ceil(rows / 2)` of them. Each backdrop cell
`(col, row)` is sampled at the 2 × 2 points
`(x0 + (2·col + i + 0.5)·(C/2), y0 + (2·row + j + 0.5)·(C/2))`, `i, j ∈ {0, 1}`. A sample starts with the luma numerator
`n = 2126·R + 7152·G + 722·B` of `canvas.background`. Every raster source in order
(later sources lie on top) whose pixel `px = floor((x − ox)·s)`, `py = floor((y − oy)·s)`
exists (`0 ≤ px < width`, `0 ≤ py < height`) changes it with that pixel's alpha `a` and
the numerator `n_px` of its own colour: to `n_px` if `a = 255`, to
`(a·n_px + (255 − a)·n) / 255` if `0 < a < 255`, not at all if `a = 0`. The cell's value
`v = ((n₀₀ + n₁₀) + (n₀₁ + n₁₁)) / 4` (`n_ij` of sample `(i, j)`) is quantized to
`s = min(255, floor(v / 10 000 + ½))`. Sources with
inconsistent geometry are skipped. If every cell has the same `s` there is no backdrop
and the term is 0; otherwise summed-area tables of `s` (`u32`, as in §4.1) and of `s²`
(exact integer sums, below 2⁵³) are built. SVG backgrounds and vector layers do not
change the backdrop.

### 4.7 Distance transform

**Free-space seeds** are further positions of distant labels (§6.4).
`placement.free_space_seeds` says when they are
made (ADR project/ablation): `auto` only when the problem has a region map
(§4.8), `true` always, `false` never. Without seeds no distance transform is computed.

The exact Euclidean distance transform (Felzenszwalb–Huttenlocher) of the union of all
**static hard** classes for labels (cells with coverage > 0, the cells of the item marks
while `avoid.label.items` is hard, plus `canvas_edge` outside the label area) is computed
on the grid in cell units and stored in px. With a region map, every cell of a region (not
open) belongs to the union too. The seeds are the local maxima of the transform: cell
centres with a clearance of at least 0.4 × the default font size that no 8-neighbour
exceeds (on a plateau, the first cell in row-major order).

### 4.8 Regions

Regions (ADR obstacles/regions) are the parts of a picture a label belongs to, such as the
countries of a map; the rest of the canvas is **open** space. Regions are not obstacles:
three cost terms (§7, §8) and one hard rule (*Foreign labels*, below) apply to them.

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
is a warning `unknown_region`, and the rule below applies); else the region of the last
fill that contains its reference point (§11), be it smaller than a cell or beyond the grid;
without such a fill, the region of the cell containing the point; when the region found is
open space, the region with the most cells among those touched by the bounding box of the
item's mark grown by one cell (ties: the lower number); else open space.

**A label box on the map.** For a box `B`, its overlap with each cell (the cell-unit
interval lengths `wx`, `wy` of the box clamped to the grid, `w = wx · wy`) is summed by
the cell's region: rows in ascending order, columns in ascending order, `A = Σ w` and per
region `a_r` (in the order the regions first occur). When no cell the box touches is on a
border, the box lies in one region: `A = (u1 − u0) · (v1 − v0)` (the box in cell units,
clamped), `a_r = A` for the region of its first cell. Then `Σ a_r²` is summed in the same
order. The **straddle** of the box is `2 · (A² − Σ a_r²) / A` (0 when `A ≤ 0`, and never
negative). Its **foreign** area is `Σ a_r` over the regions other than open space and the
item's home. Both are in cells²; times `c²` they are px².

**Foreign labels.** A label that names its item's region by where it lies — the label of
an area item, internal ones aside, and any label with a leader — is infeasible when its
foreign area exceeds `A / 4`, with `placement.regions` `strict` (the default). The hard class that rejects it is
`regions` (`blocking`, §9.3); only the box of a pinned solve is exempt (§10.1). The
internal labels of area items and the labels of point items without a leader may lie in
other regions at a cost (§8).

**The name of an area outside it.** Over the edge of its area or beside it (§6.5), a label
is read as the name of the region nearest to it. With `strict` it **reads as its area's**
when, for its box `B` with the overlap `A` and the home area `a` and the foreign area `f`
of a box on the map (above; unclamped sums, open space for a home there):

* `f ≤ A / 4` for `B`, and
* `a ≥ A / 2` for `B`, or both `f ≤ a` for `B` grown by `offset` on every side and
  `f < a` for `B` grown by 1 em.

A new label is only placed where it does; a warm-start box where it does not is infeasible
(class `regions`, but for the box of a pinned solve). This holds **without a region map**
too: then the polygons of the area items are the map (all of them, a larger one below a
smaller one, in input order on ties; an item's home is its own polygon). That map has no
other effect. With `placement.regions` `soft` or `off` every label reads as its area's.

**A leader on the map.** The polyline from the leader's start to its port (not an
underline) is sampled at its first point and, along each segment `a → b`, at
`a + (b − a) · k / n`, `k = 1 … n`, `n = max(1, ceil(|b − a| / c))`; the leader crosses
as many **borders** as consecutive samples lie in different regions (a sample's region
is that of its cell; outside the grid, open).

The region map is built only when a source has fills on it and `placement.regions` is not
`off`; without it every home is open space and the terms of regions (§8) are 0.

---

## 5. Labels

### 5.1 Label kinds

* `text`: measured with the built-in shaper (§5.2) unless `width`/`height` are given, or
  with the host's measurement where a binding takes one (a `measure(text, font)` callback
  returning width, ascent and descent; called with the empty string for a font's vertical
  metrics; none: the built-in measurement). A text (or an alternative) longer than 10 000
  code points is a validation error (`limit`).
* `icon`, `box`: fixed `width × height`; `shape` (`rect`, `rounded:r`, `circle`,
  `polygon` with `polygon` points) is used for exact collision tests and is where leaders
  end (§7).
* `composite`: parts laid out in a `row` (default) or `column`, `gap` (default 0)
  between consecutive parts, aligned `center` (default), `start` or `end` across the main
  axis. Icon and box parts use their `width × height`, and so does a text part that has
  them. Any other text part is measured with its font (inheriting the composite's `font`)
  as the lines between its line feeds (*hard breaks*, §5.3): as wide as the widest and
  `ascent + descent + (n − 1)·line_height·size` high for `n` lines, which align in it as in
  a text label. The composite's `padding` (default `defaults.padding`) surrounds the whole
  row or column; `wrap`, `alternatives` and `padding` of a part have no effect (warning
  `ignored`).

An item is **not labeled** when its label has nothing to draw: a text label with a blank
text (empty or only white space, §5.3) and without `width` and `height`, or a composite of
such parts only. In a group (`item.group`), this holds when it does for every member. The
solve goes on without the item, as if the host had passed the mark of its point anchor as an
unlabeled point, a shape of the class `points` (§4.4), and nothing for an area or a line
anchor. Its placement has the reason `no_label` (§9.3), and the statistics leave it out.

The **label box** is the content box grown by `padding` on every side. It is the
collision box and the reported `box`. Line `i` of a text label, of width `w_i`, starts at
`x_offsets[i] = padding + (W − w_i) · f` from the box's left edge and stands on the
reported baseline, where `W` is the widest line and `f` = ½ for `align: center`, 0 for
`start` and 1 for `end` (`label.align`, else `defaults.align`).
Host-measured lines (`width`, `height`) all start at `padding`. `x_offset` is the
padding, the left edge of the text block.

### 5.2 Text measurement

Fonts: the bundled Noto Sans subset (Regular 400, Bold 700, families `default` and
`Noto Sans`) or fonts supplied in `font.file` / registered through the API: TrueType,
OpenType (CFF) or the first font of a collection; WOFF2 only in Rust with the `woff2`
feature. A file belongs to its `family`: a font that names another one does not inherit the
`file` of `defaults.font` (or, in a part of a `composite`, of the label). A request `(family, weight, style)` resolves to the family compared ASCII
case-insensitively, else to the first registered name of the comma-separated list it may be
(the names without the white space and quotes around them), else `default`, else the first
registered family; within it to the requested style if it has one (else the other); then to
the nearest weight (smallest |Δ|, ties → the lighter weight, identical entries → the latest
registered). Fonts without `head`, `hhea`, `maxp`, `hmtx` or a usable `cmap`, or with
`unitsPerEm` outside 16–16384, are rejected; a malformed `OS/2`, `GDEF`, `GPOS` or `kern`
table is ignored.

**Simple shaping** (identical in all implementations, ±0.01 px tested):

1. *cmap*: one subtable is used, the first with the best (platform, encoding) of (3,10),
   (0,4), (3,1), (0,3) whose format is 4 or 12. Its segments (groups) are stably sorted by
   start code and the first one containing a code point maps it. Unmapped code points and
   glyph ids ≥ `numGlyphs` give glyph 0. There is no Unicode normalization. *Ignorable* code
   points only steer how others are drawn and have no glyph, whatever the `cmap` says: the
   soft hyphen U+00AD, U+034F, U+061C, U+180B–180F, U+200B–200F, U+202A–202E, U+2060–206F,
   U+FE00–FE0F, U+FEFF and U+E0000–E0FFF.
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
`text.shaping = "full"`, or `"auto"` and the text contains a code point of U+0590–08FF,
U+0900–0DFF, U+0E00–109F, U+1100–11FF, U+1780–18AF or the extension blocks U+1CD0–1CFF,
U+A8E0–A8FF, U+A960–A97F, U+A9E0–A9FF, U+AA60–AA7F, U+D7B0–D7FF, U+10EC0–10EFF, U+11660–1167F,
U+11B00–11B5F. TypeScript has no full shaping and measures such texts with simple
shaping, unless `width`/`height` or the host give their size: its result then has one
**warning** `simple_shaping`, at the first such label, with the number of labels (none with
`text.shaping = "simple"`).

**Unknown fonts:** a family is unknown when neither it nor a name of its list is registered
or the generic `sans-serif`. It is measured as `default` (above), while whatever draws the
text may have it. The result has one **warning** `unknown_font` for each unknown family, at
the `font.family` that the first label in it takes it from; texts with `width`/`height` do
not count, and there is none when the host measures the first text in the family.

**Missing glyphs:** a code point the font's `cmap` does not map is measured as glyph 0 (the
empty box), while whatever draws the text takes another font for it. When a text (or an
alternative) has such code points — other than white space, control characters and the
ignorable ones — and neither `width`/`height` nor the host measures it, the result has one
**warning** `missing_glyphs` for the problem, at the first such label, with the characters
and the number of labels.

**Vertical metrics:** ascent = `hhea.ascender`, descent = `−hhea.descender` (or the
OS/2 typo metrics when USE_TYPO_METRICS, `fsSelection` bit 7, is set), scaled by
`size/unitsPerEm`.

**Ink:** the vertical bounds of a glyph are `yMin` and `yMax` in the header of its TrueType
outline (`glyf`, found through `loca`), both 0 for a glyph without one. A font without
outlines may carry them in a private table `LAvb` (the bundled fonts do,
`tools/fonts/bounds.py`): `uint16` version (1), `uint16` numGlyphs, then per glyph id
`int16` yMin, `int16` yMax in font units; a table of another version, of another glyph count
than `maxp`'s or too short for its count gives no bounds, nor do CFF outlines and tables
that are cut off. The **ink** of a line is the lowest yMin and the highest yMax over its
glyphs whose yMin ≠ yMax, scaled by `size/unitsPerEm`: with simple shaping the glyphs the
`cmap` gives its code points, with full shaping those of the shaper, each moved by its
vertical offset. A line has none when its font has no bounds or none of its glyphs has an
outline.

**Text block:** a block of `n` lines has height `top + bottom + (n−1)·line_height·size`,
where `top` is the ink top (yMax) of the first line and `bottom` the ink bottom (−yMin) of
the last line; an edge whose line has no ink, or every edge when the host measures the
vertical metrics (a measurement of the empty string, §5.1), takes the ascent or descent
instead. The baseline of line `i` is at `padding + top + i·line_height·size` from the box
top (ADR text/measurement).

### 5.3 Line breaking, wrapping, truncation

Positions are **code point** indices `0 … n−1` of the text; `width(s)` is the measured
width of a string (§5.2, or a host measurement). *White space* is the Unicode `White_Space`
property and the zero width space U+200B; a *soft hyphen* (U+00AD) is a place where a word may
be broken with a hyphen; *combining marks* have General_Category Mn, Mc or Me (Unicode 15.1,
one table shared by all implementations, generated by `tools/text/gen_unicode_tables.py`).

**Break opportunities.** A line may end after position `k` (`0 ≤ k < n−1`), between
`a = text[k]` and `b = text[k+1]`, iff `b` is neither a combining mark nor a word joiner
(U+2060, U+FEFF) and one of:

| rule | condition |
|---|---|
| space | `a` is white space other than the no-break spaces U+00A0, U+2007, U+202F |
| soft hyphen | `a` is a soft hyphen, and `text[k−1]` is neither one nor white space |
| punctuation | `a` is one of `/ \ . _ - , ; : \|`, except between two colons (`::` breaks only after the second) and except `.` or `,` with an ASCII digit on both sides (`3.14`, `1,000`) |
| camelCase | `a` is Lowercase and `b` is Uppercase (Unicode properties) |
| acronym | `a` and `b` are Uppercase and `text[k+2]` is Lowercase (`XMLHttp` → `XML`·`Http`) |
| CJK | `a` and `b` are both in U+2E80–9FFF, U+AC00–D7AF, U+F900–FAFF, U+FF00–FFEF or U+20000–2FFFF, with the exceptions below |

A line of CJK text neither begins with a closing bracket, a stop, a small kana or a sign that
belongs to what is before it (`b` is one of ``、。，．：；！？）］｝｠」』】〕〉》〗〙〛〞〟・゠〜～ー々〻ゝゞヽヾ゛゜％￠``
``ぁぃぅぇぉっゃゅょゎゕゖァィゥェォッャュョヮヵヶㇰㇱㇲㇳㇴㇵㇶㇷㇸㇹㇺㇻㇼㇽㇾㇿ｡｣､･ｰﾞﾟｧｨｩｪｫｬｭｮｯ``) nor ends with an
opening bracket or the sign before a number (`a` is one of ``（［｛｟「『【〔〈《〖〘〚〝｢＄￡￥￦``). Korean
breaks at its spaces: between two Hangul syllables (U+AC00–D7AF) a line may end only in a
text that is one word, without white space at which a line may end but at its ends.

There are no mandatory breaks here (line feeds are ordinary white space); a label whose
text contains line feeds is laid out by them instead (*hard breaks*, below).

**Lines.** The line `[s..e]` is the text from `s` to `e` without white space at its end and
without soft hyphens; if it ends at a break of the rule for soft hyphens, a `-` follows. The
first line starts at the first position that is neither white space nor a soft hyphen; after a
line ending at `e` the next one starts after `e`, skipping white space and soft hyphens. A
text of nothing else is one empty line. A line is taken to be no narrower than a shorter one
with the same start, apart from such a `-`. Where widths break this rule (a host's, or full
shaping inside a word), the lines still fit, but another choice of them may as well.

`greedy(W)`: the line starting at `s` is the rest of the text if `width([s..n−1]) ≤ W`;
otherwise it ends at the last break `k ≥ s` with `width([s..k]) ≤ W`. If there is none, the
line ends inside the segment `[s..t]` (`t` = the first break `≥ s`, or `n−1`; *emergency
break*): at the last fitting `e ∈ [s, t)` that is not followed by a combining mark, else
at the first such `e`, else at `t`.

`balanced(N, M)` (`M` optional) is `greedy(c)` for the smallest width `c` (at most `M`) at
which it has at most `N` lines and no emergency break, or `greedy(M)` if there is none.

`truncate_end(text, W)`: the text, without its soft hyphens (`n` code points), if it fits;
else `p + "…"` for the longest prefix `p` of it of `m` code points (`1 ≤ m < n`, `text[m]` not
a combining mark; white space at its end removed) such that `p + "…"` fits; `"…"` if none
does.

`truncate_middle(text, W, L)`: the text is trimmed of white space and soft hyphens at both
ends (`n` code points). If `greedy(W)` has at
most `L` lines, that is the result. Otherwise a binary search (`lo = 1`, `hi = n`;
`mid = ⌊(lo + hi)/2⌋`; `hi = mid` if `mid` will do, else `lo = mid + 1`) finds the smallest
`r` such that `greedy(W)` of `left + "…" + right` has at most `L` lines, where `left` is the
first `⌈(n−r)/2⌉` code points, shortened while the code point after it is a combining mark,
and `right` the last `⌊(n−r)/2⌋`, shortened while it starts with a combining mark, both
without the white space and soft hyphens next to `…`; the result is that `greedy(W)`.

**Hard breaks.** A text label whose text contains a line feed (U+000A) has a single
normal variant: the lines between its line feeds (a carriage return right before a line
feed is dropped), as given but without soft hyphens, which a line of a label never shows. It
has no wrap or truncation variants — neither from wrap
settings nor from the `wrap` and `truncate` ladder steps. The rest of this section applies
to texts without line feeds.

**Variants** of a text label with wrap settings (`max_width = M`, `max_lines = L`, `truncate`;
the label's `wrap`, else `defaults.wrap`):
`L_min` = lines of `greedy(M)` (without `M`: 1, the single line). Without `max_lines`, `L` is
`L_min`, or 1 if there is an `M` and `truncate` is `end` or `middle`. If `L_min ≤ L`, the
variants are `balanced(n, M)` for `n = L_min … min(L_min + 2, L)` without duplicates
(`wrap.balance: false`: only `greedy(M)`), without those of more than `L_min` lines that
strand a few letters: that have a line narrower than 1.5 em of the label's font at its
scale, other than a first line that white space ends (`La / Paz`, but neither `Up / Set`,
`Ü- / ber` nor `France / 3`). If `L_min > L`, the
text is truncated per `truncate`: `end` keeps the first `L − 1` lines of `greedy(M)` and adds
`truncate_end(rest, M)` for the text from the start of line `L` on; `middle` uses
`truncate_middle(text, M, L)`; `none` keeps the whole text as `balanced(L)` without `M`
(lines may be wider than `M`; not counted as truncated). A variant reports its lines and
`width(line)` of every line. When the text of a label is truncated here and one of its
`alternatives` is not, the variants of the first such alternative are the normal ones
instead. Without wrap settings the normal variant is the single line; the `wrap` ladder
step adds
`balanced(n)` (no `M`) for `n = 2` and `3`, without duplicates,
without single-line results, without results with an emergency break (a line ending
neither at a break opportunity nor at the end of the text) and without results that
strand a few letters, as above; with wrap settings, it adds the `balanced(n, M)` for
the `n ≤ L` beyond the normal variants (without `max_lines`, unless it is 1 for truncation: the
`n ≤ 3`).

### 5.4 Label variants

A **variant** is one concrete label shape: text lines (or fixed size), font scale and
its shape penalty `shape_penalty` (sum): `0.25` per extra line, `0.5` per alternative
index + 0.5, `1.0` if truncated, `2·(1 − scale)` for shrinking. A
candidate that turns the label (§6.5, §6.5a) adds `|rotation| / 180`.

The `shrink:f` ladder step (§10.1) adds every variant of scale 1 again at the scales
`f, f², …` (at most 8), as long as no text of the label gets smaller than
`degrade_options.min_font_size` (§9.4). When the next of them would make one smaller, the
scale at which the label's smallest text has exactly that size comes last. A label whose
smallest text has that size or less is not shrunk.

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

The label touches `S ⊕ o` and does not intersect it
(exact for convex shapes; concave shapes use the hull). `position_order` gives the rank
`0..7`: `perceptual` = top, right, bottom, left, top-right, bottom-right, top-left,
bottom-left; `cartographic` = top-right, top-left, bottom-right, bottom-left, right, left,
top, bottom; or an explicit list (unlisted positions are not generated).

### 6.2 Slider

The touching positions of the label around `S ⊕ o` form a closed curve (the boundary of
the configuration obstacle `(S ⊕ o) ⊕ (−B)`). Between two angularly consecutive fixed
positions, 4 candidates are sampled at equal arc length along this
curve (excluding the endpoints). Their rank is the mean of the two neighbours' ranks
+ 0.5.

### 6.3 Internal

The internal policy (`placement.internal`) gives an item candidates inside its mark, of rank
−1 (`prefer`) or 0 (`allow`), or none (`never`). `auto` is `prefer` for rect, ellipse,
polygon and path marks and area anchors, and `never` for icons; for a circle it is `allow`
when `models` contains `internal` or `r ≥ 1.5 · 2a` (`a` below), else `never`. The places are
the middle of the mark's bounding box (of a polygon or path: its pole of inaccessibility,
polylabel, precision 0.5 px) and its reference point. Area anchors: §6.5; line anchors:
§6.5a.

**Inner box.** Inside a mark and on a line, the letters of a text decide neither whether it
fits nor where its baseline is (ADR text/measurement). Of a text label whose first and last
line have ink (§5.2), the middle of the capitals lies at the place, halfway between the
first baseline less `C` and the last baseline, with `C` the ink top of `H` in the label's
font and size; `a` is half the distance of these two plus `padding`, and `D` the ink bottom
of `p`. Of any other label the middle of its box lies there, `a` is half the height of the
box and `D = 0`. Where the middle of the label box is `d` away from the place, the label's
**inner box** is centered at the place, as wide as the label box, and `2b` high,

```
b = max(a + max(D − p, 0), h/2 + d − p)      (p = inner_padding, h the height of the label box)
```

The label lies inside the mark iff its inner box grown by `inner_padding` does.

### 6.4 Distant (with leader)

Positions on 4 rings with radii evenly spaced in `[min_distance,
max_distance]` (measured from the shape boundary; a `min_distance` beyond `max_distance`
counts as `max_distance`), in the directions of the leader style
(`straight`, `curved`: 16 evenly spaced, 32 with `solver.effort` `high`; `angles`/`elbow`: the listed angles;
`orthogonal`: 8 octilinear directions). For each target the label is attached by its port
side facing the anchor and the leader is built per style (§7). Where the solve makes
free-space seeds (§4.7), they are further positions, but for the `angles` and `elbow`
styles: of the seeds no farther from the reference point than `max_distance` plus half the
larger side of the mark's bounding box, whose clearance is at least the label's
half-height and that lie farther than that from the reference point, the 8 best by
`clearance − 0.01 · distance` (ties in row-major order); the label is centred on the seed,
and its leader ends at the point of the label nearest to its start (with the baseline port,
§7, on the side edge facing the item). An item whose `position_order` lists fewer than the
8 fixed positions keeps its distant labels on those sides: only directions (and seeds,
seen from the reference point) within 22.5° of a listed position's direction are used
(`u·v ≥ cos 22.5° · |u|·|v|` less 10⁻⁹).

**Fallback search.** An item that finds no place on these rings can search further, for
its full labels (its level-0 variants) and without free-space seeds; the candidates are
generated like a ladder step's (§6.7), and fan columns treat the items labeled by them
like items without a label (§6.8; ADR placement/leader-search).

* **Refined directions** (`placement.aggressiveness` `high`; `straight` and `curved`
  leaders only). When the ladder's `distant` step finds an item no live candidate but last
  resorts (§10.1), the item gets further distant candidates, once: in the `m` directions (16 or 32)
  halfway between those tried, at the angles `360° · (k + ½) / m`, k = 0 … m − 1, on the
  same rings. They are candidates of the `distant` step's level.
* **Outer rings** (the ladder step `distant:f`, f > 1). The item gets distant candidates
  on 2 rings beyond `max_distance`, ring j = 1, 2 at
  `max_distance + (f − 1) · max_distance · j / 2`, in the directions of the leader style
  followed by the refined ones (where the refined search is on), ring by ring within a
  direction. They rank after the rings up to `max_distance` (rank `8 + 0.5 · (3 + j)`) and are candidates of that step's level.

### 6.5 Area anchors

The label of an area anchor lies inside the polygon, where it has room; else over its edge,
beside its outline or on a leader that ends in it (ADR placement/areas). Area polygons are
not obstacles of other labels. One without an area (0, or less than 10⁻¹² of its bounding
box) is an error (`invalid_value`).

**Dot.** The area is its own mark: nothing is drawn for a label outside it. Only an area
**with a dot** is point-like, a point at its reference point (*Pole*) with a mark, where its
label does not fit inside. That is an area

* with an `anchor.dot`: this is the mark,
* so small that a dot would cover it (the distance of the pole from the boundary is less
  than 2 px, and `fallback` is `point`), or of an item with a `group`: a circle of radius
  2 px.

**Pole.** The pole of an area item is the pole of inaccessibility of its polygon
(polylabel, precision 0.5 px). Its label goes around the pole (*Places*), and the pole is
its reference point: its dot stands there (*Dot*) and its leaders start there.

A pole inside the polygon of an area item with a smaller area (`|Σ signed ring areas|`)
would point at that item. The item then has an **own part**: its polygon without the
polygons of all area items with a smaller area. The own part's pole is found the same way,
with `min(d, −d_1, …, −d_k)` for the distance, `d` and `d_j` the signed distances (positive
inside) of a point from the boundaries of the polygon and of the smaller ones, and in 128
refinement steps at most. The searches of a problem have a budget of 32 per area item: in
ascending order of the items' areas (ties in input order), a search takes the number of
smaller polygons whose bounding box touches the item's own, and an item whose search the
rest does not cover has no own part. Where the pole is 2 px or more from the own part's
boundary, the room of a dot, it is the item's reference point, and it is the pole of each
label that has room there: one whose half height plus `inner_padding` is at most that
distance. Other labels keep to the polygon's pole. A view or the canvas may cut the own
part's pole off (*In view*).

**Directions.** A label is upright or, with a `placement.rotation` (per item:
`items[].placement.rotation`; 45° for areas when `null`) above 0, **turned**
along the polygon's **main axis**: the direction of the largest second moment of area of
the polygon (holes cut out) about its centroid, `α = ½ · atan2(2·μ_xy, μ_xx − μ_yy)` in
degrees, clockwise on screen (y down), in (−90°, 90°]; 90° reads upwards (−90°). A polygon
has no main axis when it is degenerate or its larger principal moment is less than twice
the smaller, and no label is turned by a main axis less
than 10° from the horizontal. A label is turned by `rotation` at most: a steeper
main axis gives `± rotation`. Only text labels in a rectangular box without parts
are turned. A turned label is its box turned by `α` about its center; in the polygon
turned back by `α` about the polygon's pole it is an upright box, and everything below
holds for it in that frame.

**Places.** Per direction, the samples are the label's pole and the points of
a grid (spacing = label height, at least 4 px, and at least √(w · h / 65536) and
max(w, h) / 65536 for a polygon whose bounding box is w × h; from the bounding box's
top-left corner plus half the label size) where the label box grown by `inner_padding` lies
inside the polygon.

* When no sample fits, the **narrow places** between the grid's points are searched. With
  `s` half the spacing, each point of the grid is the top-left corner of a square of side
  `2s`. A square is kept when the label, smaller by `s` on every side (no side below 0),
  fits at its middle: else the label fits nowhere in the square. The samples are the middles
  of the kept squares where the label itself fits; without any, `s` halves, each kept square
  is split into its quarters (top left, top right, bottom left, bottom right), and so on
  while `s` ≥ 0.5 px and 1 to 65536 squares are left.
* When a sample fits but the grid's samples lie in fewer than three rows (their centers less
  than 1.5 spacings apart vertically) or columns (horizontally), the grid is refined: after
  the grid, for each of its points in order, the points half a spacing below it (fewer than
  three rows), to its right (fewer than three columns) and below to its right (both) are
  sampled, in this order, within the grid's bounds.

Each has a **lack**:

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
ascending lack. Upright candidates come before turned ones; all are `internal`
(rank −1, with `internal: allow` 0; none with `never`).

**In view.** The places of a polygon that runs out of its view (§2.3: its bounding box does
not lie in it) are those of its **part** in view: every ring cut by Sutherland–Hodgman
against the left, right, top and bottom side of the view in this order (a vertex on a side
counts as inside; an edge from `a` to `b` is cut at `a + (b − a) · (side − a) / (b − a)` in
the other coordinate), rings left with fewer than 3 vertices dropped. The part keeps the
polygon's pole, `R` and main axis when the bounding box of the polygon's largest circle
(about the pole, up to the boundary) lies in the view: no larger one fits in the part. Else
it has its own. The pole of the polygon's own part (*Pole*) counts while the room of the
dot there, the bounding box of the circle of 2 px about it, lies in the view, or for an
item without a view in the canvas (§2.3; an unbounded problem has none). Else the item
has none, as without smaller areas: the dot or the leader's end would be out of sight, and
beyond the canvas no leader would reach it. The part has that pole when the bounding box
of its whole circle (up to the own part's boundary) lies in the view, and else none: its
labels then keep to the part's pole. A label that fits nowhere in the part has one place
per direction, its pole in the polygon, if it fits there in the polygon: out of sight in a
window, infeasible beyond a hard canvas edge (`canvas_edge`).

**Cost.** An area label has no gap to its mark; its `w_distance` term is `w_distance ·
lack`. A turned label adds to the shape penalty (§5.4).

**Tests of a turned label.** Its bounding box stands for it in the canvas and edge
terms, the contrast term, the spatial queries and the label budget.
Against item marks and other labels it is tested exactly (its interior, §4.4). Where a
distance or a coverage is needed — the margin from other marks, the gap to other labels,
leaders through it, hard and soft classes — its **cover** stands for it: the label is cut
along its length into `n = clamp(⌈w / h⌉, 1, 32)` equal pieces, and the cover is their
bounding boxes. A distance is the least over the cover's boxes, a hard class is touched
when one box touches it, and a covered area is the sum over the boxes × (w · h / the sum
of the boxes' areas); so are the areas of the region terms (§4.8), `A` and every `a_r`.

**Fallback.** With `placement.fallback` `point` (per item:
`items[].placement.fallback`), a variant that fits nowhere inside (in no direction) gets
places outside:

* An area with a dot is point-like for that variant: its dot is the mark of adjacent and
  slider candidates, and leaders start at it as at any mark (§7).
* The label of an area without one goes over the edge or beside the outline (below), with
  `adjacent` or `slider` among the models. Leaders start in the area, at its reference point
  (*Pole*), whatever `leaders.attach` is; their lengths and the rings (§6.4) are measured
  from a circle of 2 px there.

With `none`, the label lies inside the area or nowhere, as for lines (§6.5a, *Fallback*).

**Over the edge and beside the outline.** The candidates are upright, with the box `B` of
the label, `w × h`, around their center `c`, and have the model `adjacent`; their side is
the allowed position (§6.1) whose direction is the nearest to `c − pole` (the first on ties
and for `c = pole`). `bb` is the bounding box of the polygon, `o` the `offset`, and `R'` half
the diagonal of a box of the size of `bb` plus `(w + 2o, h + 2o)`. A center is **usable** when `B`
covers no mark that the label may not cover (§4.4, `items` and `lower_items`), and reads as
its area's (§4.8), whose share in other regions is `φ = f / A`. The **lack**, for the area
`own` of the part of `B` in the polygon, is

```
lack = max(0, 1 − own / (w · h)) + φ + |c − pole| / R'
```

*Over the edge* (rank 0; none with `internal: never`), a label has at least a quarter of its
box in the polygon, and hides at most half of the polygon. The samples are the pole and the
points of a grid over `bb` grown by `(w/2, h/2)`, from its top-left corner plus one spacing
and before its right and bottom side. The spacing is `s = max(h/2, 4, √((bb.w + w) · (bb.h + h) / 4096))`.
`own` is read from the coverage of the polygon (§4.1, §4.2) on a grid over `bb` with
cells of `max(h/4, 1, √(bb.w · bb.h / 16384))`. The candidates are the usable sample of least
lack (the first on ties), improved as a place inside is (above; `s` halves from half the
spacing), then one sample of each of the 3 × 3 equal cells of the bounding box of the usable
centers: the one with the least lack with the middle of the cell for the pole (the first on
ties; without the sample that was improved), these by ascending lack. The lack of a candidate
is that of the exact `own`.

*Beside the outline* (rank: that of its position), a label lies `o` px above, below, left or
right of the part of the polygon across from it. For a side above or below, `c.x` is that of
the pole, then `x₀ + (x₁ − x₀) · i / n`, `i = 0 … n`, with `x₀ = bb.x0 − w/2`,
`x₁ = bb.x1 + w/2` and `n = clamp(⌈(x₁ − x₀) / s⌉, 1, 128)`; the top and bottom of the
polygon's edges between `c.x − w/2 − o` and `c.x + w/2 + o` give the two `c.y`. Left and
right are the same with the axes swapped. Of each side and each third of `[x₀, x₁]` one
candidate remains, the usable center of least lack (`own` = 0; the first on ties) that keeps
to an explicit `position_order` (§6.4). They follow those over the edge, by ascending lack.

For a polygon that runs out of its view, all of this is about its part in view (above, *In
view*), with the part's pole, and a usable center's `B` touches the view.

The label has no gap to its mark over the edge; its `w_distance` term is `w_distance ·
(gap / em + lack)`, with the gap from the area. The straddle (§4.8) of an adjacent label of
an area without a dot counts home and open space as one region.

### 6.5a Line anchors

The label of a line anchor goes along the line (ADR placement/lines). The line is
`anchor.points`, a polyline of at least two points (consecutive equal points count once) and a stroke of `anchor.width` px (default
1). Its length is `L`. The item's reference point is the point halfway along the line,
at arc length `L / 2`. The line is not an obstacle of other labels: a host that wants
labels kept off it lists it in `obstacles` as well.

**Places.** A label of size `w × h` centered at arc length `s` lies over the **stretch**
of the line between the arc lengths `max(0, s − t)` and `min(L, s + t)`. `t` is `w/2`, or
more where the line winds, so that the ends of the stretch are the label's width apart: if
they are nearer to each other than `0.999 · w` with `t = w/2` and at least `w` apart with
`t = w`, `t` is the upper end of the interval `[w/2, w]` after 12 bisections, each keeping
the upper half where the ends are nearer than `w` for its middle, else the lower half. The
places are spread over a **range** `[r₀, r₁]` of the line. It is the whole line `[0, L]`, but for a
line that runs out of its view (§2.3: its bounding box does not lie in it) the longest piece
of the line in the view, if that is at least `w` long, else the longest piece in the view
grown by `h + g` on every side (`g` as below: beside a line there, the label can still be in
view), if that is at least `w` long. (The longest piece inside a closed rectangle: the first
on ties; pieces are the runs of consecutive segments' parts in it, by Liang–Barsky clipping,
that follow each other within 10⁻⁹ of arc length.) With `lo = r₀ + w/2` and
`hi = r₁ − w/2`:

* `hi ≤ lo` (the range is not longer than the label): one place, the middle of the range
  `(r₀ + r₁) / 2`.
* else the middle `m = (lo + hi) / 2`, then `m + j·d` and `m − j·d` for `j = 1 … k`, with
  `k = min(4, ⌊(hi − lo) / (2 · max(h, 4))⌋)` and `d = (hi − lo) / (2k)`.

**Direction.** The **chord** of a stretch runs between its two ends `a` and `b`; a place
whose ends are less than 10⁻⁹ apart is not used. Its direction `u = (b − a) / |b − a|` is
reversed when `u.x < 0`, or `u.x = 0` and `u.y > 0`. The chord's angle is
`α = atan2(u.y, u.x)` in degrees, clockwise on screen; an angle above 80° is taken 180°
less, so `α` lies in (−100°, 80°]. With `(cos α, sin α)` of that angle, the normal
`n = (−sin α, cos α)` points below the line as the text reads. The **steepness** of the
stretch is `min(|α|, 180° − |α|)`. The label is **turned** by `α` about its center when
`α ≠ 0`, the steepness is at most `placement.rotation` (per item as in §6.5; 90° for lines
when `null`) and it is text in a rectangular box without parts (as in §6.5); else it is upright. `e` is
how far the label reaches from its center towards the line: `h/2` for a turned label,
`(w/2)·|n.x| + (h/2)·|n.y|` for an upright one.

**Bend.** The offsets `(p − a) · n` of the stretch's ends and of the line's points between
them have a least value `d₀` and a largest `d₁`; the **bend** is `d₁ − d₀`. A place with
a bend of more than `h` (+ 10⁻⁹) is not used, nor is one where the line folds: its chord is
shorter than 0.9 times `w`, or times the stretch's length where that is shorter.

**Positions.** With `c₀` the middle of the chord and `g = width/2 + placement.offset`:

| position | center | `anchor_side` | rank | when |
|---|---|---|---|---|
| on the line | `c₀ + n · (d₀ + d₁)/2`, where the middle of the capitals lies (§6.3) | `internal` | −1 (`internal: allow`: 0) | `internal` is `prefer` or `allow`, or `auto` and `width ≥ t` |
| above | `c₀ + n · (d₀ − g − e)` | `top` | its place among `top` and `bottom` in the item's `position_order` (0 or 1) | `position_order` lists `top` |
| below | `c₀ + n · (d₁ + g + e)` | `bottom` | likewise | `position_order` lists `bottom` |

`t` is how high the label's type is: for a text label without parts its font size (that
of the variant) times its number of lines, for any other label its height `h`.

A label beside the line is used only when it keeps `g − 10⁻⁶` from the whole line (the
distance between the label's box, turned as the label is, and every segment).
The candidates of a place come in this order, the places in the order above. All are
`internal` candidates (§6.3), made when the item's models include `adjacent`, `slider` or
`internal`.

**Other lines.** With `q = 0` for a label on its line and `q = placement.offset`
for one beside it, `k` the item's `defaults.margin` (half of it for a warm-start
candidate, §6.7), and for every other line item `j`, except those whose label has the same
non-empty text (the parts or directions of one street), with the half stroke
`h_j = width_j / 2`:

* `gap_j` is the distance between the label's box, turned as the label is, and `j`'s
  polyline, less `h_j`.
* `run_j` measures how far `j` runs along the label. In the label's frame (origin at
  its center, x along the text), the parts of `j`'s segments inside the rectangle
  `|x| ≤ w/2 + q + k + h_j`, `|y| ≤ h/2 + q + k + h_j` (Liang–Barsky clipping) have a
  least and a largest x; cut to `[−w/2, w/2]`, their difference is `run_j` (0 when no
  part lies inside).

With `placement.own_nearest`, a candidate with `run_j ≥ w/2` for some `j` is infeasible
(blocked by items). With `gap = min_j gap_j`, a candidate with `gap < q + em` (`em` the
item's font size) costs `0.5 · w_ambiguity · (1 − max(gap − q, 0) / em)`. Lines listed as
obstacles only have no part in this rule.

**Its own line.** A label on its line covers the line, and the cover of a turned label
beside it (§6.5) reaches over it, so what a soft class has under the line's stroke is free:
the class's covered area (§8) is reduced, to no less than 0, by the area under the stroke,
measured alike. In the label box, or in each box of a turned label's cover, that is
`min(width · Σ len · hits / n, the box's area)` over the parts of the line's segments inside
the box (Liang–Barsky clipping). A part of length `len` is sampled at the middles of
`n = max(1, ⌈len / c⌉)` equal pieces, `hits` of them in cells with a coverage above 0.
Listed as an obstacle to keep other labels off it, a street still carries its own name.

**Cost.** The `w_distance` term of a line label is `w_distance · lack` with

```
lack = 2 · |s − (r₀ + r₁)/2| / (r₁ − r₀)  +  bend / h  +  max(0, 1 − span / w)
```

(`span` the length of the stretch; the first term is 0 for an empty range). A turned
label adds to the shape penalty (§5.4) and is tested as in §6.5 (*Tests of a turned
label*).

**Fallback.** With `placement.fallback` `point`, a variant without a place (every stretch bent or
folded too far, or no position allowed) makes the item point-like for that variant: a
point halfway along the line with mark `anchor.dot` (default circle r = 2), with adjacent
and slider candidates. Distant candidates and the ladder's leader steps lead to that
point in either case. With
`none`, the label lies along the line or nowhere: such a
variant has no candidates, and the item gets no distant and no boundary candidates, from
its models or from the ladder (reason `no_feasible_candidate` when no variant has a
place, §9.3). The dot is the item's mark (`items`, §4.4) in every case.

**Warm start.** The warm-start box of a line item (§6.7), turned by the `rotation` it
came with, is an internal candidate when it still lies along the line. Its arc length `s` is
that of the line's point nearest to the box's center `c` (the first on ties), corrected once,
as that point is not beside the middle of the chord where the line bends: by
`(c − c₀) · (cos α, sin α)` for the stretch there, added where the line runs as the label
reads and subtracted where it runs the other way. Both are clamped to `[w/2, L − w/2]`
(`L / 2` when `L < w`). With the stretch at `s` and `t = 1 + h/4` px: `n` is the normal of
the box's rotation (turned; it must be text that can be turned) or of the chord (upright),
`e` as above; `d₀` and `d₁` are the least and the largest offset of the stretch from the
box's center along `n`; the bend `d₁ − d₀` is at most `h + t`, and that of a turned box more
than 5° off the chord's angle (`min(|Δ|, 180 − |Δ|) > 5`) at most `t` more than the
stretch's own. The box is
`|(d₀ + d₁)/2 + u|` from its place on the line (`u` how far its center is there from the
middle of its capitals along `n`, §6.3), `|d₀ − (g + e)|` from that above it and
`|d₁ + g + e|` from that below it. It stands at the nearest of those that the item has a
position for (the first on ties), when that is at most `t` away, and beside the line it keeps
`max(g − t, 0)` from the whole line. A box that fails is no candidate at all while the variant
has places along the line, unless it came apart from the line (§6.7).

### 6.6 Boundary

Boundary candidates come from the `boundary` model or the `boundary` ladder step (ADR
placement/ladder). Slots in the margins along `placement.boundary.sides`, `margin` from the
edge: an item's candidates stand at its anchor's height (left and right; its x for top and
bottom) and one, two and three label heights (widths) above and below it. After the search
(§6.8), the labels on each side form a **column** (ADR placement/columns):

* **Layout.** The members, ordered by their anchors along the side (then index), keep
  their placed variant (else the first, at level 0 with the `boundary` model, else at the
  level of the ladder's `boundary` step); a column at **full size** takes, for a placed
  variant that the ladder's `shrink` step made, the first variant at scale 1 with the same
  text (lines, origin, truncation) instead. The labels are stacked by 1-D isotonic packing
  around their anchors' coordinates (`stack`) or evenly spread (`spread`), with gaps of
  the larger label gap of the two labels (§4.4). The labels
  align on the column's line facing the picture, `margin + depth` from the edge (`depth`
  the widest label on the left and right sides, the tallest on the top and bottom), where
  every leader ends. With `straight` and `angles` leaders the items are assigned to the
  slots by minimum total leader length (min-cost bipartite matching to the ports on that
  line); with the other styles they keep their order. Labels the search placed keep their
  rank and level; others get rank 9.
* **Re-stacking.** The labels the search placed on a side (at least two) are laid out as
  one column at full size; it replaces them when every label stays feasible and free and,
  with `stack`, their total cost drops. When it does not and a member's label is shrunk, the
  column is laid out again with the placed variants and replaces them on the same terms.
* **Straightening.** When no column replaces them, the labels move onto the column's line
  one by one, by index, in their placed variants (`depth` is that of these). A label moves to
  the first of the positions `p, p − h/4, p + h/4, p − h/2, …, p + h` along the side (`p` its
  center, `h` its height; on the top and bottom sides its width) where it is feasible and
  free on the line and costs no more than before; without one it stays where it is.
* **Filling.** Then, side by side in the order of `sides`, items without a label that may
  take a boundary label (with `boundary` among their models, from the model or the ladder
  step; not `keep_with` members, grouped items and those whose label takes no leader
  (`placement.fallback: none` of an area or a line); reason `omitted_by_priority`,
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
  priority rule of §6.8; the item stays without a label then); the fill stops when the labels reach `max_labels`. Not
  with `prefix` omission, after a cancellation or after the time guard; at most
  `max(20000, 20 × n_items)` label evaluations (one per label of each laid-out column).
* **Leaders** run from the anchor to the port (§7) and keep no `leaders.max_length`.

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
  blocks them under a hard policy. The local search (§10.2) and the last priority repair
  (§10.3) generate them again: that label may have moved. With hard label–label overlaps and
  every placed label of key ≥ the item's, rectangular candidates are first tested against the same
  kind of occupancy grid of placed rectangular labels, else their boxes against those labels
  of key ≥ the item's. An item whose mark a label of higher key covers (§4.4) gets none.
* The warm-start box of an item is an extra level-0 candidate of the level-0 variant
  nearest to its size (width and height within 0.5 px; ADR motion/warm-starts): the first of
  these that it can be and that is statically feasible.
  1. With the leader it came with (below). When it can be this one, it is no other.
  2. For an area or a line, inside or along it. The box of an area item that lies inside the
     polygon (grown by `inner_padding`) is an internal candidate (§6.5), turned by the entry's
     `rotation` (not 0, at most 90° either way; a label that can be turned), whatever
     `placement.rotation` and the main axis are now; that of a line item as in §6.5a.
  3. For an area without a dot, over the edge or beside the outline (§6.5): a box that
     overlaps the polygon, or is at most `offset + 1` px from it, with `φ` = ¼ when it does
     not read as its area's (§4.8).
  4. Beside the mark: slider-kind on the allowed position its center points to when it is at
     most `offset + 1` px from the mark (not for an area without a dot), else a distant candidate with a straight leader to
     the box (`straight` style only, within the leader length limits); none when it overlaps
     the own mark. An area or a line item can be the last two when it cannot be the second, or
     when the label came **apart** from its area or line (the entry's `model` is another one
     than `internal`), but never with `placement.fallback: none`.

  A `warm_start` entry with an `anchor` (the anchor point it was placed for, as a result
  reports it) is first moved by the item's anchor movement: `box + (reference − anchor)`,
  the reference point of §11 (for the label of a group, the mean of its members' anchors;
  for an entry without a `leader` and without `dot`, the point that such a label reports);
  a boundary label by the part of it along its side alone, so that its column stays in the
  margin.
  The same box can become a candidate of a ladder variant (§10.1). For an area or a line
  that runs out of its view (§6.5, §6.5a) it is none when it does not touch the view while
  one of the item's statically feasible candidates so far lies in it.
* The leader of a warm-start box is the entry's `leader` (ADR motion/warm-starts), for an
  item whose label may have one (not `placement.fallback: none` for an area or a line):
  * A `stub`: the box is slider-kind, with its stub of §6.9.
  * The leader of a boundary label (`model: boundary`): a boundary candidate, with the
    leader of §6.6, in the column opposite to the side of the box that the way from its center
    to the end of the entry's leader points to (the left column for the right side; left or
    right for a corner).
  * Any other one of the `style` in use, moved like the box, with its `curve`: a fan
    candidate for `model` `fan`, else a distant one. It must still start where the item's
    leaders start (§7, `attach`; toward that start, toward the port or in the direction of
    the first segment) and end on the box, both within 0.5 px, and be no longer than
    `leaders.max_length`; a distant one no shorter than `leaders.min_length` and, with
    `angles` and `elbow`, its first segment within 0.5° of an allowed direction. One with
    an `underline` gets that of the variant (`baseline` port).

  The label of a group that came with `leaders`, or with a `leader` of the `style` in use, is
  a distant candidate with those of its members (§7) instead, wherever its box lies, but none
  when the box is farther than `leaders.anchor_gap + leaders.max_length` from the outline of
  the group. The leader of a boundary label is as above.
* Nudges: for the warm-start box of the level-0 variant that lies on a slider path (its
  center within 0.75 px of the path of §6.2 over the item's allowed gaps, chained
  through consecutive gaps, curved stretches followed by their chords between the
  vertices), the nearest point of the path and those 0.05, 0.1, 0.2, 0.4 and 0.8 em along it
  from there, each step forwards and then backwards (a path all around the mark wraps, one
  that ends stops there), are slider candidates of that variant, placed as those of
  §6.2 are, on the allowed position their center points to (as the warm-start box);
  only statically feasible ones count. They are made when §10.1 asks for them
  (ADR motion/warm-starts).

### 6.8 Fan labels

Before the local search and after it (§10.2, §10.3), crowds of items get their labels
stacked in a column beside the crowd, each with its own leader (model and anchor side
`fan`; ADR placement/columns). `placement.fan`: `auto` for crowds with items left without
a label, when the column places more labels; `always` for every crowd, when the column
places at least as many; `off`. There are no fans with `prefix` omission, with the
`angles` leader style, after a cancellation or after the time guard. Items that may not
get leaders (neither their models, as extended by the `auto` preset, nor the ladder have
`distant`, `distant:f` or `boundary`), `keep_with` members, area and line anchors and
grouped items take no part. `h` below is the height of an item's first variant, `em` its
font size.

* **Crowds.** In total order, every item not yet in a crowd seeds one (`auto`: only items
  without a label whose reason is `omitted_by_priority`, `no_feasible_candidate` or none,
  and items labeled by the fallback search of §6.4). Breadth first from the seed, the
  items whose anchor lies within `(h_a + h_j) / 2` vertically of a member `a`'s and whose
  mark box is at most the larger `em` of the two away horizontally (the gap between the
  boxes, 0 when they overlap) join, nearest first (anchor distance, then index), up to 24
  items. A crowd of one gets a column only when its item has no label and at least one label
  in the way joins it (below).
* **Sides.** An item allows a column right of it when its `position_order` has `right`,
  `top-right` or `bottom-right`, and one left of it when it has a left position. Each side
  that the seed allows is laid out; the better plan is applied (labels for more important
  items: the sorted key lists compared lexicographically, then more labels, then the lower
  total static cost) and the other side is laid out again for the members left.
* **Members.** The crowd's items that allow the side and have no label or one of the
  fallback search (§6.4) (`always`: also those labeled on that side, by a non-internal
  label whose center x is ≥ the anchor's for the right side, < for the left), except one
  that fails in a column of its own for a reason of its own (below).
* **Layout.** Members ordered by anchor y, x, index keep their placed variant (else the
  first). Each layout is made at full size (as boundary columns, §6.6) first; when a member
  fails and a member's label is shrunk, it is made again with the placed variants, whose
  failures count. Their slots are stacked like boundary labels (`stack`, gaps
  `(h_a + h_b) / 2 + g` with `g` the larger label gap of the two labels, within the label
  area) around the anchors' heights. The labels' near side is at `edge ± run`: `edge` the
  outermost side of the members' mark boxes, `run = max(min(rise, room, reach), 1.5 em)`
  (`rise` the largest vertical distance between a member's anchor height and its slot;
  `room` what the label area leaves beyond `edge` and the widest label; `reach` the least
  `√max(L² − r², 0)` of the members, `L` a member's `leaders.max_length` and `r` its own
  vertical distance). With `reach < 1.5 em` the column is *too tall* and fails as a whole.
  Members take the slots in their order. The leader is built like a boundary leader (§7) to
  the middle of the label's near side; a leader longer than `leaders.max_length` makes the
  label infeasible. The labels (rank 8) are evaluated (§8) and tested in column order
  against everything placed, the members' own labels lifted and the members tested before
  counting as placed: a member fails for a reason of its own (statically infeasible) or
  because of the first placed label in conflict (in query order), the one in its way.
* **Repair.** While the column fails: when it is too tall, the member without a label of
  the highest rank (lowest priority) leaves; else the first label in the way of a failing
  member whose item is placed, takes part, is not fixed, allows the side, is labeled on it
  and has a mark box within the crowd's horizontal extent ± `em` joins the column; else
  one leaves, a failing member without a label that fails for a reason of its own, else
  one with a label, which keeps it (fixed), else another failing member (of these the one
  of the highest rank). The column is given up when no member is without a label
  (`always`: and fewer than two members remain), when more than 40 members remain, or when
  the budget is spent; a column without failures replaces its members' labels.
* **Label budget.** A column keeps to `priority.budget`: while its members without a
  label would take the number of labels past `max_labels`, the lowest-priority member
  without a label leaves.
* **Priority.** A column is not applied when it would make an omitted item placeable once
  labels of strictly lower key were removed (the removal test of §9.2) where it was not
  before: the items checked are those with a candidate meeting (within the leader spacing
  reach) a label the column places or lifts, but no `keep_with` members: the repair (§10.3)
  sees to the sets.
* **Work.** At most `max(20000, 20 × n_items)` label evaluations in all (one per label
  of each laid-out column).
* **Rows.** Each crowd's column stands as far out as its own leaders need, so the columns
  beside one row of marks stand on different lines. After the last columns and before the
  last repair (§10.3) the columns of each side are joined, the right side first. Two
  columns stand in a **row** when the gap between the vertical extents of their labels'
  boxes is at most 3 times the tallest label of the two columns, and the gap between the
  horizontal extents of their members' mark boxes is at most the largest `em` of their
  members. A column is made of labels of model `fan` on a side (center x ≥ the anchor's:
  right) with the same near side: each label is a column, and two of them that stand in a
  row become one, until no two do. (Labels far apart can have one near side, beside marks
  at one x or where the canvas ends: they are columns of their own.) The columns so found
  form rows: two that stand in a row are in one, and so are two that are in a row with a
  third. In the order of their first members (by index), the members of each row of two or
  more columns, at most 40, are laid out as one column (Layout above, without the repair),
  which replaces their labels when no member fails and the priority rule above allows it.
  Then each column of the side, in that order, takes in the labels with a leader beside
  it. A placed label of the `distant` model on that side that is upright and has one
  leader, of an item that takes part in fans and allows the side, counts as a column of
  its own here; the column's row is the column, the labels that stand in a row with it and
  those that stand in a row with one of these. A row of two or more, at most 40 members,
  is laid out as one column, which replaces their labels as before. When a label taken in
  fails, the row is found again without it; when a member of the column fails, the column
  takes in none. A label that has joined a column joins no other. The pass has a work
  budget of its own, as large as the fans', and is left out where there are no fans (`off`
  and the cases above) and in a pinned solve (§10.1).

### 6.9 Stubs

With `placement.stubs: auto` an ambiguous label (below) may stand off its point a little,
joined to it by a **stub**: a short straight leader at a right angle to the label's side.

* **Ambiguous.** An adjacent or slider candidate (§6.1, §6.2) of item `i` is ambiguous
  when the mark of another item `j` (not a member of `i`'s group) comes closer to its box
  than `stub_reach` (`dist(S_j, box) < stub_reach`, the exact shape distance). Items whose
  mark is larger than their font size (the larger side of its bounding box `> em`) have no
  ambiguous candidates.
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
  likewise. Any other box has no stub, nor has one whose direction misses the mark.
  `leaders.style`, `port`, `attach`, `min_length` and `max_length` do not apply; the result
  reports a stub as the label's `leader` with `stub: true`.
* **Replacement.** The twin with its stub replaces the ambiguous candidate when it has a
  stub and is statically feasible (§6.7, with the rules below); otherwise the candidate
  stays as it is. The candidate filter of §6.7 then applies to the one kept.
* **Rules.** A stub is a leader for the rules of §7, except the diverging-leaders rule. With
  `avoid.leader.labels` hard, other labels also keep from a stub the space two labels keep
  (§4.4): a stub and the box of another label conflict when they come closer than the
  larger label gap of the two items, `g` (`dist < g − EPS`). The label itself follows §4.4 as
  an adjacent label with a stub does (`s = 0`). Its costs are those of §8 for a leader, except
  that `w_leader · 0.25 · len / em` (term `stub`) replaces
  `w_leader · (1 + 0.25 · len / em) + w_bends · bends`; the label keeps its
  `w_distance` term (its gap includes the stub) and has no ambiguity term.
* **Crowd.** An adjacent or slider candidate without a stub whose box is ambiguous (the
  rule above) costs `w_leader` more (term `crowd`, §8).

### 6.10 Neighbouring leaders

The search prices each label on its own, so leaders side by side may point anywhere. After
the search, the **align pass** moves labels with leaders once more, one at a time, now also
at the cost of their *disorder* (ADR placement/alignment).

* **Labels.** Placed distant labels (§6.4) with one leader; not area and line items, turned
  labels, groups and `keep_with` members. The pass runs with the `straight` and `angles`
  leader styles, except with the `baseline` port, `prefix` omission or where §10 has no
  local search.
* **Neighbours.** Of a label: those of the 3 nearest anchors among these labels, at most
  10 em away (its own font size; ties by input index), and every label that has it among its
  own. They are determined once, before the first move.
* **Disorder** of a leader against a neighbour's, for their directions `u`, `v` (unit
  vectors start → port) and lengths `a`, `b`:
  `1.5 · min(1, 2(1 − u·v)) + 0.75 · min(1, 8((a − b)/(a + b))²) + 0.75` — the last term not
  when both leaders end on the left, or both on the right edge of their labels (inside the
  box of a label with a shape, §7: on that half of it) and these edges are at most 0.05 em
  apart in x: such labels stand on one line. A label's disorder is the sum over its
  neighbours.
* **Places.** For each of 32 evenly spaced directions `u` from 0° (`angles`: the directions
  of §6.4) that the item's positions allow (§6.4), a leader from its start (§7) of length
  `d₀ + k(d₁ − d₀)/8` for `k = 0 … 8`, then of the length at which the label's edge comes to
  stand on the line of each neighbour whose leader ends on the same edge (left for
  `u.x > 0`), if that is within `[d₀, d₁]`; none shorter than
  `leaders.min_length`. `d₀ = min_distance`; `d₁` is the larger of
  `max_distance` and the label's present leader length, at most `leaders.max_length`. The
  label keeps its variant and is attached as in §6.4. A place counts when it lies in the
  label area, is statically feasible and conflicts with no other placed label.
* **Moves.** The label takes the place with the least sum of cost (§8) and disorder (the
  first of equals), if that is lower than its present sum by more than 1e−6 and the move
  leaves no more important item without a label that a removal could give one (as for fan
  labels, §6.8). The labels are visited in total order (§9.1), at most 3 times; the second and
  third time only those with a neighbour that has moved since their last visit.

The reported cost (§11) has no disorder.

---

## 7. Leaders

* Start: on the item's true boundary toward the port (`boundary_point`, §3.3), `anchor_gap`
  outside (or at the icon tip; `attach: center` and an area without a dot, §6.5, use the
  reference point). A leader never passes through its own mark, but for the first segment of
  one that starts at the reference point. A distant label of a group (`item.group`) has a leader for each member, straight from
  the member's own mark to the point of the label nearest to it.
* `straight`: one segment start → port.
* `angles`: as straight, but distant candidates are generated along the allowed rays,
  so the segment direction is one of `leaders.angles`. Boundary labels, whose ports are
  given, have straight leaders in any direction.
* `orthogonal`: `po` (one bend: vertical then horizontal, or horizontal then vertical)
  or straight when aligned. Boundary and fan labels get `po` leaders too: parallel to
  the side up to the label's row (left, right) or column (top, bottom), then straight
  into the label. Minimal bends first.
* `elbow`: a first segment at an allowed angle, then horizontal into the label's side
  center. The leader of a boundary or fan label bends in the label's row (left, right) or
  column (top, bottom) and goes from there straight into the label. Its first segment takes
  the allowed angle, none parallel to the side, that brings it closest to the port and not
  up to it; when there is none, the leader is straight.
* `curved`: quadratic Bézier, flattened for collision tests (reported in `curve`).
* `port`: `nearest` = point of the label closest to the leader's previous point;
  `side-center` = midpoint of the side facing the anchor; `baseline` = the point of the
  side edge facing the leader at the height of an underline below the first text line,
  which continues the leader to the far end of that line (the underline is part of the
  leader; straight, angles and elbow leaders — curved and orthogonal leaders keep their
  own ports, and labels without text use `side-center`).
* **Labels with a shape** (§5.1) have their port on it. With the `nearest` port, a label
  attached in direction `u` (§6.4) has the middle of its box at
  `port + u · r + (sign(u.x) · a, sign(u.y) · b)` (`sign` is 0 up to 1e−9): `r` is the radius
  of its corners, `a` and `b` half its width and height less `r`; a box has `r = 0`, and a
  circle, inscribed in its box, `a = b = 0`. A polygon is attached where the ray from the
  middle of its box in direction `−u` leaves it for the last time (one that misses it: at the
  point of its outline closest to that middle). A leader without a bend to a circle or
  polygon in a column (§6.6, §6.8) ends at that port too, with the direction straight into
  the label. Any other leader made for a side of the box goes straight on to the shape, up to
  0.01 px. If it would miss the shape, a leader of one segment ends at the point of the shape
  closest to its end on the box; one of the `angles` style stays on the box.
* In the tests against obstacle classes a leader is a stroke 1 px wide.
* Leaders never enter their own label except at the port, never pass through other
  labels (with `avoid.leader.labels` hard), and never cross other leaders (with
  `avoid.leader.leaders` hard). Leaders shorter than `min_length` or longer
  than `max_length` are not generated, except those of boundary labels (§6.6). The label of a
  group keeps these limits with the leader from the outline of the whole group; those to its
  members can be longer.
* **Text outline.** A leader passes through another text label when a segment passes
  through the label's box and its *text outline*, shrunk by `EPS` (each edge moved inwards
  by `EPS`): the convex hull of the cells of its glyphs, each grown by 0.05 em on every
  side, so that a line 1 px wide does not touch the letters. Line `i` has a cell for each
  code point `k` whose glyph has an outline (`yMin ≠ yMax`, §5.2), from `x_offsets[i] + W(k)`
  to `x_offsets[i] + W(k + 1)` and from `baselines[i] − yMax·s/upm` to
  `baselines[i] − yMin·s/upm`, where `W(k)` is the simple-shaping width of the line's first
  `k` code points at the font size `s` (§5.2). Labels without an outline use their box:
  icons, boxes and composite labels, turned labels, text the host measures, lines measured
  with full shaping, fonts without glyph bounds and text without any glyph outline. The
  soft cost of `avoid.leader.labels` (§8) measures a leader's length in the box.
* **Clearance from marks** (with `avoid.leader.items` hard): every segment of a leader stays
  at least `clearance = 0.4 em` (of the item's font size) away from the marks of other
  items, whatever its margin (§4.4). Exempt are the marks of the item's own group and marks
  that contain the leader's anchor (the item's reference point; for a group label's leader
  to a member, the member's). The leader of a fan or boundary label (§6.8, §6.6) is also
  exempt from marks that contain its start, and a mark closer than `√2 · clearance` to its
  start it must only not cross (at 45°, the steepest that most leaders of columns are, one
  passes what is that far from its start at `clearance`). Every leader, stubs included, must
  likewise only not cross a mark closer than `clearance` to its start that touches the
  bounding box of the leader's own mark (the item's; for a group label's leader to a member,
  the member's; ADR placement/leaders). With a soft weight `w`, every mark closer than
  `clearance` costs `w · (1 − d / clearance)`. The marks of less important items follow
  `avoid.leader.lower_items` where it is given (§4.4).
* **Region borders** (§4.8): on a region map, every border a leader crosses costs 1, as
  much as having a leader does by default.
* **Spacing between leaders** (with `avoid.leader.leaders` hard): two leaders of different
  labels conflict when they cross, or when a vertex of one (start, bends, port, underline
  ends) is closer than `clr` to a segment of the other, `clr` being the larger clearance
  of the two items. The start of one leader is exempt when the other leader starts within
  `clr` of it, or within `√2 · clr` when both lead to fan or boundary labels. Two leaders
  cross when a segment of one intersects a segment of the other, or crosses properly (in
  the interior of both) the way from the start of the other back to its mark: `anchor_gap`
  px toward the mark's reference point (no way where the leader starts at that point). A
  line through this gap would cut the mark off from its leader.
* **Diverging leaders** (with `avoid.leader.leaders` hard): two leaders of distant
  labels whose starts are closer than the larger font size of the two items conflict
  when the directions of their first segments differ by less than
  10° (`u·v > cos(10°)·|u|·|v|`, `cos` from the deterministic math). Boundary and fan leaders are exempt.

---

## 8. Cost model

For candidate `k` of item `i` (all terms ≥ 0, summed in this order):

```
cost = Σ_class w_label[class] · covered(label_k, class) / em²
     + w_contrast · (4 · D(label_k) · C² / 65025) / em²
     + 0.5 · straddle(label_k) · c² / em² + 0.5 · foreign(label_k) · c² / em²
     + [leader] (w_leader · (1 + 0.25 · len/em) + w_bends · bends
                 + borders + Σ_class w_leader[class] · covered_len/em)
     + w_position · rank / 8
     + w_distance · gap(label_k, S_i) / em   (an area's label without a leader: + w_distance · lack, §6.5)
     + w_shape · shape_penalty(variant)       (+ |rotation| / 180 for a turned label)
     + w_edge · max(0, 1 − dist_to_label_area_edge / em)
     + w_ambiguity · ambiguity_k
     + [stubs, crowded] w_leader
     + w_stability · (min(1, d/em) + min(1, max(0, d/em − 1) / 4))
```

* Coverage costs count the covered amount in units of the item's font size: covered px²
  / em² for labels, covered length / em for leaders (ADR placement/costs). The same holds
  for `canvas_edge` (the label area outside the canvas) and soft `items` (and soft
  `lower_items` for the marks of less important items, §4.4). Internal labels of point
  items have no soft class costs (hard classes still apply); a label on its line has none
  for what lies under the line's stroke (§6.5a).
* `dist_to_label_area_edge` = the least distance of the label box's sides from the sides
  of the label area (§2.3), at least 0; the term is 0 where there is no label area (no
  canvas, `allow_outside`, a window without a region).
* `D(label_k)`: how much the backdrop luma `s` (§4.6) varies under the label
  box, `D = I₂ − I₁ · I₁ / A`, with `I₁` and `I₂` the exact integrals of `s` and `s²` over
  the box on the backdrop grid (as covered areas, §4.1, in backdrop cells) and `A` the
  area of the box inside that grid in backdrop cells (the box corners in cell units,
  clamped to the grid: `(u1 − u0) · (v1 − v0)`); `D = 0` when `A ≤ 0`, when
  `D ≤ 10⁻¹² · I₂` and without a backdrop. Internal labels of point items have none.
* `straddle(label_k)` and `foreign(label_k)`: the straddle and the foreign area of the box
  (§4.8), in cells² of the region map (terms `straddle` and `foreign`); `borders` (term
  `leader_borders`) is the number of region borders the
  leader crosses (§4.8). Internal labels of point items have neither; without a region
  map all three are 0.
* `d` = the distance between the centers of the label box and the item's warm-start box
  (§6.7; ADR motion/warm-starts); 0 without a warm-start box.
* `covered_len` of a leader: the segment is sampled every `c/2` px; each sample adds the
  class coverage of its cell × the sample spacing.
* `ambiguity_k = clamp((d_own − d_other) / em + 0.5, 0, 1)` when another item's shape is
  closer to the label box (signed distance) than `d_own + 0.5 em`, else 0. For leaders
  the port is used instead of the box. A label with a stub has none; its stub's costs:
  §6.9.
* `[stubs, crowded]` (term `crowd`): an ambiguous adjacent or slider candidate without a
  stub, with `placement.stubs: auto` (§6.9).
* Dynamic terms (other labels and leaders, only for soft settings) are added the same way
  using exact intersection areas/lengths: overlap area / em², a leader's length inside
  another label / em, a placed leader's stroke area inside the label / em² (em of the
  candidate's item), and the weight of `avoid.leader.leaders` once per pair of leader
  segments that meet. With `labels` and `leaders` hard for labels and leaders there are
  none.
* `lookahead_k = w_lookahead · Σ_j fraction of j's live candidates killed by k +
  w_starve · #{j : all live candidates of j killed}` over unplaced items `j` of the same
  or lower key (greedy only).

---

## 9. Priority and omission

### 9.1 Key

`key(i) = (required, tier, reserved, score)`, compared lexicographically, higher
wins; the **total order** breaks the ties of equal keys by the tie rule (`input_order`:
lower index first; `id`: code-point order; `anchor_x`: smaller x first, then index).
`rank` = position in the total order (0 = highest).

* `tier`: `item.tier`, else the first matching `priority.tiers` rule, else 0.
* `score`: `item.priority` if given, else Σ `weight · normalized(term)`, else 0.
* Built-in terms (raw values; larger = more important before `weight`):

  | term | raw value of item `i` |
  |---|---|
  | `input_order` | `n − i` (earlier items larger) |
  | `label_size` | area of the item's first label variant in em² |
  | `mark_size` | area of the item's mark shape in px² |
  | `centrality` | −distance from the anchor to the term's `focus` (default: the canvas center, else the extent center) |
  | `degree` | numeric `attrs.degree` if present, else the number of `obstacles.vector` polyline endpoints within 0.5 px of the mark (incident edges) |
  | `outlierness` | gap to the `k`-th nearest neighbour: `max(0, d − r_j − r_i)` over the other item marks and the discs of the `points` class, with `d` the center distance and `r` the circle radius or the area-equivalent radius `sqrt(area/π)`; with fewer than `k` neighbours the largest gap found (or the extent size) |

* Terms: raw value → normalization over all items: `rank` (average rank of equal values,
  scaled to [0,1]; 1 = largest), `minmax` ((v − min)/(max − min), 0 when max = min), `none`. Missing values → 0 after
  normalization (and are excluded from min/max/rank). An `attr` term whose attribute no
  item has in its `attrs` produces a validation **warning** `unknown_attr`, as does every
  such attribute that an `expr` term, the `where` of a tier or the `by` of the coverage reads
  by name (`attrs.pop`, `attrs["pop"]`); there is none for a problem without items.
* Coverage: with `priority.coverage = {by, min_per_group: n}`, the top-n items (in total
  order) of every group get `reserved = true`.
* Groups and sets change this order. The label of a group (`item.group`) goes to the place
  of the group's first member. Of a `keep_with` set all members have a label or none has,
  and they go to the place of the first of them; the label of a group is in the sets of its
  members. Those that share a place then keep their order among each other, and have the key
  of that place.

### 9.2 Omission modes

* `strict`: for every omitted `h`, `h` has no feasible candidate (over all ladder levels
  it may use) given only the placed items whose key ≥ key(h) (with a soft or ignored
  `avoid.label.lower_items`, a placed label of higher key covering the mark of `h`
  leaves `h` no candidate, §4.4). The members of an omitted `keep_with` set have no feasible
  candidates that they can take together. `stats.priority_inversions`
  counts violations of this (verified after solving by the same removal test, a set once)
  and MUST be 0. The label budget (`max_labels`) counts: `h` has no feasible candidate
  either where those placed items use it up.
* `prefix`: the placed set is a prefix of the total order, apart from items unlabeled
  for a reason of their own, which do not end it: members of a group label (`item.group`, reason
  `grouped`), points out of a window (`outside`, §2.3) and, with a soft or ignored
  `avoid.label.lower_items`, items whose mark a placed label of higher key covers (§4.4: no
  candidate is left them). Items after the
  first other omitted item are omitted with reason `omitted_by_priority`.
  `stats.priority_inversions` counts the placed items after it.

`max_labels` caps the placed set by total order.

### 9.3 Explanations

Unplaced items report `reason`: `no_feasible_candidate` (every candidate violates a
static hard constraint), `omitted_by_priority` (placed labels/leaders of higher or equal
key block candidates, or `prefix`/`max_labels` cut it), `budget_exhausted` (not reached
before a cancellation, or past the time guard without a free level-0 candidate: its ladder
did not run, §10.1), `keep_with` (a member of its set failed), `grouped` (merged into a
group label), `outside` (a point beyond the working extent of a window, §2.3), `no_label`
(its label has nothing to draw, §5.1). A candidate that placed labels blocked before it was
evaluated, or dropped while it was generated (§6.7), counts as blocked by them alone.
`stats.omission_order` lists omitted ids from the lowest total-order position upward.

With `explanations` in `output.include` (`output.debug_svg` implies it) they also report what
is in the way: `blocking` lists the hard classes that rejected candidates (most frequent first),
`blocked_by` the placed items whose label or leader conflicts with the item's best feasible
candidates (the 5 cheapest statically feasible ones). The candidates never evaluated are
evaluated for it. When no kept candidate of an omitted item is statically feasible, those
dropped because of placed labels are generated again without them — the distant candidates
and the models added by ladder steps of its level-0 variants, then all candidates of its
ladder variants, in generation order, then those of the fallback search that ran for it
(§6.4): the passes of the refined search, pass by pass, then the `distant:f` steps — until 5
statically feasible ones are found, which stand for the best feasible ones. Without any, the
reason is `no_feasible_candidate`.

### 9.4 Font classes

`priority.font_classes` sets the type size by importance: a list of classes
`{first, scale, weight}` that take consecutive stretches of the total order (§9.1), the
most important labels first.

* With `n` items, class `k` ends at `e_k = max(e_{k−1}, min(n, end_k))` (`e_{−1} = 0`):
  `end_k` is `first` when it is a number of items, `ceil(p/100 · n − 10⁻⁹)` (at least 0)
  when it is a share `"p%"`, and `n` without `first`. The class takes the items with
  `e_{k−1} ≤ rank < e_k`; items after the last class keep their size. A group label
  (`item.group`) takes the class of the best rank among its members.
* `scale` (default 1) multiplies the font size of the item and of every text of its label
  (each text part of a composite label), host-measured text sizes (`width`, `height`) and
  wrap widths (`max_width`); `weight`, when
  given, replaces their font weight. Lengths given in em are resolved against the scaled
  font size (offsets, padding, distances, leader lengths and clearances, the gap of a
  composite label); lengths in px, icons and boxes keep their size.
* The priorities are those of the nominal sizes (the `label_size` term measures the label
  before its class applies). The labels are then measured again, and everything after
  (grid cell, candidates, the ladder) uses the scaled sizes. The `shrink` steps start from
  the class size and make no text of the label smaller than `degrade_options.min_font_size`.
  In em it refers to the size before a smaller class: with `m` em and class scale `c < 1`,
  the factors `f, f², …` stop at `m / c`. In px it is the size drawn: a label whose smallest
  text has that size keeps it. A label without a text keeps its size, too.
* `placements[].priority.font_class` reports the class index; `text.font_size` and
  `text.font_weight` the size and weight drawn.

---

## 10. Solver

### 10.1 Greedy with ladder

The items of one key form a **band**. Bands are processed in key order. Within a band, the next item is the one
with the fewest live (feasible, unconflicted) level-0 candidates, ties by total order. It
takes its live candidate of minimal `static + dynamic + lookahead` cost, the lookahead
evaluated for the 8 cheapest by `static + dynamic` cost, in that order, until one of them
costs more by itself than the best total so far (ties by candidate id). After a band's
level-0 pass, every unplaced item of the band runs the degradation ladder in total order:
for each step, candidates of that level are generated and the cheapest live one is taken.

A candidate whose label covers the mark of a less important point is a **last resort**
(§4.4). Wherever the solver compares costs, here and in §6.6, §6.8, §6.10, §10.2 and §10.3,
its static cost counts 10³ more than §8 says; the pruning of §6.7 and the costs in the
result (§11) are without it. The level-0 pass of a band and the steps of the ladder pass
over an item whose cheapest live candidate is a last resort. After the last step it takes
the one that level 0 found, else that of the first step that found one.

A band that may hit the label budget (more items than `max_labels` leaves room for) goes
through its items in total order instead, each with level 0 and then the ladder. When a
member of a `keep_with` set has its turn, the members take their places one after the other,
in total order, each with level 0 and then the ladder; when one finds none, the others give
theirs back (reason `keep_with`). After a `distant` step without a live candidate but last
resorts, the refined search (§6.4) runs, and its cheapest live candidate is taken (a last
resort only when the step had none). `distant:f` (f > 1) takes the outer rings of §6.4.
`omit` gives up.
Required items are a band of their own above everything.

Time guard (ADR solver/time-budget): with `g = max(time_budget_ms, 100)` and a clock, the
pass stops running bands and ladders `10 g` ms after it began (checked before every band
and every 64 items). The items still undecided then, except `keep_with` members, are
visited once more in total order and take their best free level-0 candidate as in a band's
level-0 pass, a last resort too, without the ladder, until another `10 g` ms have passed
(checked every 64 items); with `prefix` omission the first of them without a free level-0
candidate ends the prefix (unless it does not end it by §9.2). Every item left undecided is
`budget_exhausted`. Without a clock the guard never passes.

Warm starts (`warm_start`, with `weights.stability` > 0; ADR motion/warm-starts):

* Before a band's level-0 pass, its items (except `keep_with` members) whose level-0
  warm-start candidate (§6.7) is live take it, in total order. Then the others, in total
  order, take their free nudge (§6.7) of the smallest step, of the two directions the
  cheaper one (static plus dynamic cost), when there is one.
* An item whose level-0 attempt failed and whose warm box has the size of no level-0
  variant first tries that box: the ladder's steps run in order, as the ladder runs them
  (up to `omit`), until one creates a variant of the box's size; the box becomes a
  candidate of that variant and level as for level 0 (§6.7). When it is statically
  feasible and free, the item takes it; otherwise the ladder runs as usual. The steps run
  only once per item (the ladder reuses their candidates).

Pinned labels (`warm_start.pin`, whatever `weights.stability`; ADR motion/pinned-labels):

* Before the first band, the items take their warm-start
  candidate in total order, whatever their keys: the level-0 one (§6.7), else the one of
  a ladder variant (above). An item takes it when it is statically feasible, free of the
  labels pinned before it and within the label budget; its label is then **pinned**. The
  members of a `keep_with` set take theirs at the turn of the first one, all of them or
  none.
  With `prefix` omission the pinned labels are no part of the prefix. The `regions` class
  (§4.8) and `placement.own_nearest` (§4.4) do not reject these two candidates of a pinned
  solve; their costs count.
  An item whose warm-start placement says `pin: false` takes no part in this, and does not
  take its warm-start candidate or a nudge of it before its band's level-0 pass (above)
  either: that pass gives it the cheapest of its candidates, the warm-start one among them,
  which alone costs no stability.
* With `pin: true` and no label budget, an item is sure to be pinned when its level-0
  warm-start candidate conflicts with that of no other item that may be pinned, and lies
  apart from the warm-start boxes of ladder variants among them (the square that holds
  such a box however it is turned, with its leader and mark). It gets no other candidates:
  nothing would use them, and `stats.candidates` does not count them. Not `keep_with`
  members, nor an area or a line whose warm-start box lies out of its view (§6.7), nor, with
  the `auto` preset, an item whose candidate has a leader.
* With `pin: "yield"` the labels give way to more important ones among them. The bands run
  in two rounds: first those of the items the warm start has a label for, then those of
  the other items; a band is the items of one key in a round. The items of a band take
  their warm-start candidates when its turn comes (with `prefix` omission there are no
  rounds: each item takes its own in its turn, in total order). The bands run in the two
  rounds with `pin: true`, too, when an entry says `pin: false`. The priority repair may
  remove a pinned label like any label of lower priority (it is then no longer pinned),
  and the `regions` class and `placement.own_nearest` reject its box like any other. The
  warm-start box of a line item (§6.5a) that did not come apart from the line (§6.7) and no
  longer lies along it as a warm start
  must is **re-seated**: its candidate is the place of §6.5a whose centre is nearest to the
  box's centre (the first on ties), of those at the arc length found there for the box, then
  at `h/2`, `h`, `3h/2` and `2h` after and before it, as far as the label ends on the line;
  none where there is no place.
* The bands then run for the other items as always.
* When a label is pinned, the solve ends after the greedy pass with the priority repair
  (§10.3) alone, where no pinned label counts as removable (with `pin: true`): an item
  left without a label takes a place that is free or that only unpinned labels of lower
  priority hold. No local search, no fans, no boundary columns, no align pass; the verification
  still runs. `stats.strategy_used` is
  `greedy`, `stats.pinned` the number of pinned labels.

`stats.priority_inversions` counts the items more important than a pinned label in their
way, and their reason is `omitted_by_priority`. Nothing is pinned without a warm-start box
of the size of a variant.

### 10.2 Local search

The local search (ADR solver/search) moves placed labels to cheaper places, and gives items
without a label one where the labels in the way can move aside. It follows the greedy pass
and a first pass of fan labels (§6.8), which find room where it cannot (none with a
`warm_start`: the search then mends the columns there are), and is left out with `solver.effort`
`low` or a single item. Hard feasibility is invariant; no
item loses its label, except one of strictly lower key for a more important one; every
change without an insertion lowers the cost. The labels of a column stay where they are: fan
labels, and in the second search (§10.3) boundary labels.

**Visits.** The items are visited in total order, in rounds. Round `r = 0, 1, …` nests moves
up to `d = min(r, 3)` deep. The rounds end with one of depth 3 that changes nothing, after 20
of them, or with the step budget. An item is visited when it has a label (not a column one),
or has none for lack of a free place (`no_feasible_candidate`, `omitted_by_priority`) and
belongs to no `keep_with` set; with `prefix` omission, of the items without a label only the
first that ends the prefix. An item whose last visit found nothing is *settled*, and skipped,
until the round's depth exceeds that visit's or a label changes near its places (its box and
leaders, or its item's mark, touch the area of the item's places: their boxes and leaders
and the item's mark, inflated by the leader reach and the largest label margin).

**Places.** The places of an item are its statically feasible candidates, cheapest static
cost first (ties by id). From depth 2 on, an item that may take a leader first gets every
statically feasible candidate it can have, including those that the pruning and the filter
of §6.7 dropped; but not the visited item while its label has no leader and costs no more
than the least a leader costs. The visited item gets those of the whole ladder too (all of
them again, if it got the others before) when it has no label, or only a last resort
(§10.1) and the omission is not `prefix`, where the marks it covers do not end the prefix.

**The cheapest chain.** `place(j, limit, d)` looks for the change of least cost, below
`limit`, that puts item `j` at another of its places:

* The places are tried in order until one's static cost alone, less the present cost of `j`
  (0 without a label), is not below `limit`. `limit` falls to each change found.
* A place in conflict with a label moved earlier in the chain is none. Neither is one with a
  leader when the item's label has none and its key is strictly higher than the visited
  item's: a label beside its mark takes a leader for no less important item. An item
  without a label also needs room in the label budget.
* A place without conflicts costs the static plus dynamic cost of the candidate less the
  present cost of `j`.
* A place in conflict with one or two labels, none of a column, with `d > 0`: each of them
  in turn (by item index) takes its `place(·, limit − sum so far, d − 1)`; the changes add
  up. Fails one, the place is none.
* With soft rules between labels (`avoid.label.labels`, `avoid.leader.labels`,
  `avoid.leader.leaders`), labels in conflict under them move aside as under hard ones; for
  the visited item a place is also tried as it stands, with its dynamic cost.

A visited item with a label takes its chain when it lowers the cost by more than 10⁻⁹, also
summed over the moved labels in place. One without a label takes any. When there is none, it
tries again with moves up to `min(d, 2)` deep, in which one label in the way that finds no
place may be removed instead: of strictly lower key and in no `keep_with` set,
for a cost of 10⁶ plus its gain. The labels of a lower tier than the visited item's (when it is
required, of all items that are not) are then counted neither among the one or two in the way,
of which there may be eight with them, nor as the one removed. With a label budget
(`priority.budget`) and still none, it
tries once more, up to `d` deep, without the least important label that this may be done to
(and in no column), whose share of the budget it takes. A chain that would leave a mark
before the end of the prefix uncovered (`prefix` omission, as in §10.3) is not made.

**Budget.** Looking at one place is a step; generating the places of an item again counts as
1,000. An attempt of a visit takes at most 5,000 steps, the second one 2,000, all visits of
an item 10,000 (with `prefix` omission ten times as many each while the item has no label:
every later one depends on it), and the search `time_budget_ms × rate`, `rate` = 10,000
(Rust) or 4,000 (TS). `stats.iterations` is the number of steps. With a clock the search
stops `10 g` ms after it began (`g` as in §10.1; `stats.time_guard_hit`).

### 10.3 Columns, priority repair, alignment and verification

After the search come the columns: fan labels (§6.8); the boundary labels of each side are
re-stacked jointly (§6.6) when that keeps them feasible and lowers their cost, or else
straightened; and the sides' columns take in items without a label (§6.6, filling). With
`prefix` omission, a re-stacking or a move onto the line that would leave a mark before the
end of the prefix uncovered that a moved label covered (§9.2) is not made. The columns are
not built again on the labels they left.
Then the **priority repair**. When the columns or the repair changed a label, which can give
the search new openings, search, columns and repair run once more; the second search goes on
with the first one's budget and settled items. Then the fan columns that stand in a row are
joined and take in the labels with a leader beside them (§6.8), the align pass (§6.10)
brings neighbouring leaders in line, and the repair runs a last time. (Without a search there is
one repair, which is the last: the fan columns are joined before it, since a label that
moves into a column can leave the only place of an item without one.)

With `strict` omission the repair (ADR priority/repair) visits the omitted items in total
order (except items cut by the time guard), a `keep_with` set at its first member. An item
with a usable candidate (statically feasible) that conflicts with no placed label, or only
with labels of strictly lower key, takes the candidate with the fewest such labels (then
the smallest sum of their gains, then the lowest cost, then the lowest candidate id)
within the label budget, and those labels are removed and visited in their turn. The
labels of a `keep_with` set leave together, and all count among those removed. Where a
budget has no room for the candidate, the labels of strictly lower key give theirs, the
least important first (lowest key, then last in the total order), and count among those
removed.

The members of a set take such candidates together or not at all: each in its turn (total
order) the one with the fewest labels in its way (then the lowest cost, then the lowest
candidate id) that meets no place of the members before it. A candidate that meets one is
rejected, and the first member it meets is *in the way*. A member with all its candidates
rejected goes back to the last member in its way, which takes its next candidate and has
the others in its way as well. The search fails when there is none, or after 10,000
rejections. Then the members get every feasible candidate, as in the local search (§10.2),
and the search runs once more. When a search failed by the number of rejections and the
repair changed a label, the repair runs again.

In the last repair an item without such a candidate gets further ones, and is tried once
more, when it can lack one that is free now (§6.7): the pruning dropped some of its
candidates, it lost its label before the ladder came to its end, or a label within its reach
has left its place since the greedy pass. Its **reach** is the bounding box of its mark, grown
by the largest width and height of its variants, by `offset + stub_length` (with the
`distant` model, `anchor_gap + max_length` when that is more), by the leader reach, the
largest label margin and 1 px; that of an area, a line, a group and an item with the
`boundary` model is everything. `10 g` ms after the greedy pass (`g` as in §10.1;
`stats.time_guard_hit`) no further item gets candidates. It gets the feasible candidates of
the whole ladder that no label or leader of higher or equal priority blocks, for none of
those leaves its place any more; with the explanations of §9.3 also the first five in
generation order, which explain its omission. So do the members of a set there.

After the last repair the removal test of §9.2 finds no inversion, and every omitted item is
without a free place. Then all hard constraints are re-verified exactly. A
violation found here is a bug; the offending lower-key label is removed and the item
reported as omitted.

### 10.3a Cancellation and progress

Hosts may cancel a solve (a cancellation token, an `AbortSignal`). The solver polls the
request while it generates the candidates, at every priority band and every 64 items of the
greedy pass, and at every item the local search or the align pass visits or the last repair
gives more candidates. Once cancelled it stops improving: the greedy pass places no further
items (they are reported as `budget_exhausted`), the local search and the align pass keep
what they have, and repair and verification still run, so the result is valid;
`stats.cancelled` is `true`. Progress is reported per greedy band and per round of the local
search as `(phase, fraction)`.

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
  | `sin_cos_deg(d)` | `(sin d°, cos d°)`: `d % 360` exactly, reduced to `[−45°, 45°]` in degrees, then converted to radians with the double-double constant π/180; exact at multiples of 30° and 45° (`sin 45° = cos 45° = sqrt(0.5)`, `sin 30° = 0.5`, `cos 30° = sqrt(0.75)`); `cos` is never `−0`; `sin(±0) = ±0`, `sin(k·180°) = +0` for `k > 0` and `−0` for `k < 0`; non-finite `d` → NaN |
  | `atan2_deg(y, x)` | angle of `(x, y)` in degrees in `[−180, 180]` with the special cases of C99 `atan2` (signed zeros, infinities); exact on the axes and for `\|x\| = \|y\|` (±45°, ±135°) |
  | `floor`, `ceil`, `trunc` | exact (C semantics incl. signed zeros) |
  | `round_half_away(x)` | nearest integer, halves away from zero (C `round`); **not** JS `Math.round` and not `floor(x + 0.5)` (wrong for 0.49999999999999994) |

  NaN results are the canonical quiet NaN (a conformance check accepts any NaN). Measured
  accuracy: `conformance/math/README.md`.
* No random numbers: no decision depends on any.

---

## 11. Result

See `schema/result.v1.json`. `version` is `"1"`; a reader refuses a result of another version.
Placements are reported in input order. The schema says which fields a placed and an
omitted label have (`placed`). `cost` is the final
total cost of the label (static + dynamic). `stats.hard_violations` and
`stats.leader_crossings` are computed by the independent verification pass. A placed
label reports `anchor`, its item's reference point in canvas px (point items: the
anchor; area items: the pole of their own part or else of their polygon, §6.5; line
items: the point halfway along the line, §6.5a; used by `warm_start`, §6.7). The label of
an area or line item has `dot: true` when the item has a dot and the label is not internal:
only then is the dot drawn, at `anchor`. A label of an area item that has neither a leader
nor `dot` lies in its area, over its edge or beside its outline: it reports the polygon's
pole also where the item has an own part, since the smaller areas move that part's pole and
the label goes with the polygon. A turned label (§6.5, §6.5a) reports
`rotation`, in degrees clockwise on screen (from −90° to 90°; down to −100° for a label
along a steep line), and as `box` the label before it is turned about the box's
center: a host draws the text in `box` as for any label and turns it
(SVG: `transform="rotate(rotation, box.x + box.w/2, box.y + box.h/2)"`). The same holds
for `candidates`.
