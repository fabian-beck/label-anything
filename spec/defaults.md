# Defaults

These tables are **data**. `tools/codegen.mjs` parses the rows between the
`defaults:begin` and `defaults:end` markers and those between `aggressiveness:begin` and
`aggressiveness:end`, and generates the constants used by the Rust
(`rust/crates/la-core/src/generated/spec_data.rs`) and TypeScript
(`ts/packages/core/src/generated/spec-data.ts`) implementations. Never copy a value by
hand: edit these tables and run `node tools/codegen.mjs`. CI fails if the generated files
are stale. The documentation's Defaults page shows the tables.

* **Key** is a dotted path into the problem. `obstacles.vector.*`, `obstacles.svg.*` and
  `obstacles.raster.*` are the defaults of every layer or source, `priority.term.*` those of
  every term in `priority.terms`.
* **Default** is a JSON literal. A length is in px, or in em of the label's font size.
* The descriptions are summaries. The exact rules are in the [specification](spec.md), as is
  the merge order (§2.4).

<!-- defaults:begin -->

## Canvas and coordinates

<!-- --8<-- [start:canvas] -->
| Key | Default | Values | Description |
|---|---|---|---|
| `canvas.padding` | `4` | length ≥ 0 | Labels stay this far inside the canvas or `canvas.region`. |
| `canvas.allow_outside` | `false` | bool | Labels may leave the canvas: there is no `canvas_edge` class. |
| `canvas.overscan` | `null` | length ≥ 0 or null | Makes the canvas a window on a larger drawing: labels are placed up to this far beyond its edges. |
| `canvas.region` | `null` | `[x, y, w, h]` or null | A rectangle that labels must stay in; leaders may leave it. With `canvas.overscan`: the bounds of the whole drawing. |
| `canvas.background` | `"#ffffff"` | #rrggbb | The canvas color where no raster image lies, for `weights.contrast`. |
| `y_axis` | `"down"` | down \| up | `up`: input y grows upwards. |
| `transform` | `null` | 6 numbers | Affine map `[a, b, c, d, e, f]` from input coordinates to pixels. |
| `preset` | `"auto"` | auto \| scatter \| map \| graph \| illustration \| none | Option values for one kind of graphic. |
<!-- --8<-- [end:canvas] -->

## Labels

<!-- --8<-- [start:labels] -->
| Key | Default | Values | Description |
|---|---|---|---|
| `defaults.font.family` | `"default"` | string | `default` is the bundled Noto Sans (Latin, Greek, Cyrillic). |
| `defaults.font.size` | `12` | > 0 | Font size in px. |
| `defaults.font.weight` | `400` | 1–1000 | The nearest available weight is used; the bundled font has 400 and 700. |
| `defaults.font.style` | `"normal"` | normal \| italic | The bundled font has no italic and stays upright. |
| `defaults.font.line_height` | `1.2` | > 0 | Distance between the lines of a label, in em. |
| `defaults.padding` | `"0.15em"` | length ≥ 0 | Space around the text, inside the label box. |
| `defaults.margin` | `"0.2em"` | length ≥ 0 | Space around the label box: this much to other items' marks, twice as much to other labels. |
| `defaults.mark` | `{"shape": "circle", "r": 2}` | mark | The mark of items that set none. |
| `defaults.wrap` | `null` | wrap or null | Line breaks: `max_width`, `max_lines`, `balance`, `truncate`. `null`: one line, unless the ladder's `wrap` step breaks it. |
| `defaults.align` | `"center"` | start \| center \| end | How the lines of a label align. |
| `text.shaping` | `"auto"` | auto \| simple \| full | `simple`: kerning only. `full`: complex scripts, in the Rust engine. `auto`: `full` where the script needs it. |
<!-- --8<-- [end:labels] -->

## Placement

<!-- --8<-- [start:placement] -->
| Key | Default | Values | Description |
|---|---|---|---|
| `placement.aggressiveness` | `"medium"` | low \| medium \| high | How hard the engine tries to place every label: changes the defaults of the options [below](#aggressiveness). |
| `placement.models` | `["adjacent", "slider", "distant"]` | list | The kinds of place a label may take. |
| `placement.position_order` | `"perceptual"` | perceptual \| cartographic \| list | The preferred positions around a mark: `perceptual` starts at the top, `cartographic` at the top right. A list allows only its positions. |
| `placement.offset` | `1` | length ≥ 0 | Gap between a mark and the label next to it. |
| `placement.max_distance` | `"4em"` | length ≥ 0 | Largest distance between a mark and its label on a leader. The ladder's `distant:f` goes f times as far. |
| `placement.min_distance` | `"1.5em"` | length ≥ 0 | Smallest distance between a mark and its label on a leader. |
| `placement.free_space_seeds` | `"auto"` | auto \| true \| false | Also try the emptiest spots of the picture for labels on leaders. `auto`: only with regions. |
| `placement.internal` | `"auto"` | auto \| prefer \| allow \| never | Labels inside their mark, area or line. `auto`: preferred in areas and in rect, ellipse, polygon and path marks, allowed in large circles, and on lines as wide as the text is high. |
| `placement.inner_padding` | `"0.2em"` | length ≥ 0 | Space between a label inside its mark and the mark's outline; above and below a text it counts from the capitals and is at least the depth of a `p`. |
| `placement.rotation` | `null` | null or 0–90 degrees | How far a label may turn to follow its area or line. `null`: 45 for areas, 90 for lines. `0`: labels stay horizontal. |
| `placement.fallback` | `"point"` | point \| none | A label without room inside its area or along its line goes outside (`point`): over the edge of the area or beside it, or beside a dot halfway along the line. Or it is omitted (`none`). |
| `placement.prune_factor` | `4` | ≥ 1 | Candidates that cost more than this factor × the item's cheapest + 1 are dropped. |
| `placement.boundary.sides` | `["right", "left"]` | list | The canvas sides that take labels in the margins. |
| `placement.boundary.align` | `"stack"` | stack \| spread | `stack`: as close to the height of their marks as possible. `spread`: evenly distributed, where the hard rules allow it. |
| `placement.boundary.margin` | `4` | length ≥ 0 | Distance of labels in the margins from the edge. |
| `placement.fan` | `"auto"` | auto \| always \| off | Stack the labels of a crowd in a column beside it. `auto`: where that places more labels. `always`: for every crowd of two or more items. |
| `placement.own_nearest` | `true` | true \| items \| false | Keep labels nearer to their own mark than to other marks and unlabeled points. `"items"`: than to other marks only. |
| `placement.stubs` | `"off"` | off \| auto | `auto`: a label with another mark close by stands a little off its own, joined to it by a short leader. |
| `placement.stub_length` | `"0.5em"` | length ≥ 0 | How much farther off a label with a stub stands. |
| `placement.stub_reach` | `"0.75em"` | length ≥ 0 | How close another mark must come to a label for a stub. |
| `placement.regions` | `"strict"` | strict \| soft \| off | How far labels keep to their own region. `strict`: at most a quarter of an area's label, or of a label on a leader, may lie in other regions. `soft`: other regions only cost. `off`: regions have no effect. |
<!-- --8<-- [end:placement] -->

## Leaders

<!-- --8<-- [start:leaders] -->
| Key | Default | Values | Description |
|---|---|---|---|
| `leaders.style` | `"straight"` | straight \| angles \| orthogonal \| elbow \| curved | The shape of the leaders. |
| `leaders.angles` | `[0, 45, 90, 135, 180, 225, 270, 315]` | list of degrees, at most 360 | The directions of `angles` leaders and of the first segment of `elbow` leaders: 0 is right, 90 is up. |
| `leaders.port` | `"nearest"` | nearest \| side-center \| baseline | Where the leader meets the label: at the nearest point, at the middle of a side, or as a line under the text. |
| `leaders.attach` | `"auto"` | auto \| boundary \| center | Where the leader starts: at the mark's outline or its center. `auto`: at the outline, for icons at the tip. |
| `leaders.min_length` | `6` | length ≥ 0 | Shortest leader. Stubs may be shorter. |
| `leaders.max_length` | `"10em"` | length ≥ 0 | Longest leader. Labels in the margins may have longer ones. |
| `leaders.anchor_gap` | `1.5` | length ≥ 0 | Gap between the mark and the start of the leader. |
<!-- --8<-- [end:leaders] -->

## Avoidance

<!-- --8<-- [start:avoid] -->
| Key | Default | Values | Description |
|---|---|---|---|
| `avoid.label` | `{"labels": "hard", "items": "hard", "text": "hard", "canvas_edge": "hard", "own_mark": "hard", "ink": 0.1, "*": 1.0}` | map | What a label may cover, per class. `*`: the classes not listed. `own_mark`: its own mark. `lower_items`: the marks of less important items, by default as `items`; with a weight, only where the label finds no other place. |
| `avoid.leader` | `{"leaders": "hard", "labels": "hard", "items": "hard", "ink": 0.05, "*": 0.2}` | map | What a leader may cross, per class. `lower_items`: the marks of less important items, by default as `items`. |
<!-- --8<-- [end:avoid] -->

## Priority

<!-- --8<-- [start:priority] -->
| Key | Default | Values | Description |
|---|---|---|---|
| `priority.terms` | `[]` | list, at most 100 | The terms whose sum is the score of an item without a `priority`. Without terms, the score is 0. |
| `priority.tiers` | `[]` | list | Rules `{where, tier}`. The first that matches sets the item's tier. |
| `priority.omission` | `"strict"` | strict \| prefix | `strict`: a label is omitted only if more or equally important ones leave it no place. `prefix`: with a label, all less important ones are omitted, too. |
| `priority.coverage` | `null` | object or null | `{by, min_per_group}`: the first items of every group come before all others of their tier. |
| `priority.coverage.min_per_group` | `1` | int ≥ 1 | How many items of each group. |
| `priority.ties` | `"input_order"` | input_order \| id \| anchor_x | The order of equally important items. |
| `priority.budget.max_labels` | `null` | int or null | The largest number of labels. |
| `priority.font_classes` | `[]` | list | Font sizes by importance: classes `{first, scale, weight}`, the most important items first. |
| `priority.term.k` | `5` | int ≥ 1 | For `outlierness`: the gap to the k-th nearest neighbor counts. |
| `priority.term.focus` | `null` | point or null | For `centrality`: the point to be close to. `null`: the canvas center. |
| `priority.term.weight` | `1` | number | The factor of a term. |
| `priority.term.normalize` | `"rank"` | rank \| minmax \| none | Scales a term to 0–1 over all items: by rank, or from its smallest to its largest value. |
<!-- --8<-- [end:priority] -->

## Solver and degradation

<!-- --8<-- [start:solver] -->
| Key | Default | Values | Description |
|---|---|---|---|
| `solver.effort` | `"medium"` | low \| medium \| high | How long the engine searches. `low`: no label moves aside for another. `high`: twice as many leader directions. |
| `solver.time_budget_ms` | `{"rust": 100, "ts": 250}` | > 0 | The length of the search, per engine. It is converted to a fixed number of steps, so results do not depend on the machine. |
| `solver.grid_cell` | `"auto"` | auto or > 0 | Cell size of the grid that measures coverage, in px. `auto`: a quarter of the smallest font size, from 1 to 4. |
| `degrade` | `["alternatives", "wrap", "distant", "distant:2", "omit"]` | list | The degradation ladder: what to try, in order, for a label without a place. |
| `degrade_options.min_font_size` | `"0.7em"` | length ≥ 0 | How small `shrink:f` may make a text: in px, or in em of its own size. |
<!-- --8<-- [end:solver] -->

## Weights

<!-- --8<-- [start:weights] -->
| Key | Default | Values | Cost of a label |
|---|---|---|---|
| `weights.position` | `0.6` | ≥ 0 | × rank of its position / 8 |
| `weights.distance` | `0.3` | ≥ 0 | × gap to its mark, in em. Inside an area: × lack of room and distance from the middle |
| `weights.leader` | `1.0` | ≥ 0 | for having a leader, plus a quarter of it per em of the leader's length |
| `weights.bends` | `0.3` | ≥ 0 | × number of bends of its leader |
| `weights.shape` | `0.5` | ≥ 0 | × how far it is changed: wrapped, shortened, shrunk or turned |
| `weights.edge` | `0.2` | ≥ 0 | × closeness to the edge of the label area: 1 at the edge, 0 from 1 em on |
| `weights.ambiguity` | `1.0` | ≥ 0 | × how close another item's mark is, compared with its own (0 to 1) |
| `weights.lookahead` | `0.3` | ≥ 0 | × share of their places it takes from the items not yet placed |
| `weights.starve` | `2.0` | ≥ 0 | × number of items not yet placed that it leaves without a place |
| `weights.contrast` | `0.5` | ≥ 0 | × contrast in the image under it, per em² (1 if half is black and half white) |
| `weights.stability` | `1.0` | ≥ 0 | × distance from its place in `warm_start`: 1 per em for the first em, then a quarter per em, up to 5 em |
<!-- --8<-- [end:weights] -->

## Obstacles

<!-- --8<-- [start:obstacles] -->
| Key | Default | Values | Description |
|---|---|---|---|
| `obstacles.vector.r` | `2` | ≥ 0 | Radius of `points`. |
| `obstacles.vector.width` | `1` | ≥ 0 | Stroke width of `polylines`. |
| `obstacles.vector.region` | `null` | each \| open \| none \| name | What the layer's shapes are on the region map. |
| `obstacles.vector.fill_rule` | `"nonzero"` | nonzero \| evenodd | Fill rule of `polygons`. |
| `obstacles.svg.auto_mark_items` | `false` | bool | Take the marks of items from the SVG elements their `svg_id` names. |
| `obstacles.svg.regions` | `null` | selector or rules | The regions of the picture. |
| `obstacles.svg.tolerance` | `0.25` | > 0 | How far a curve may deviate from its approximation by lines, in px. |
| `obstacles.raster.mode` | `"ink"` | ink \| alpha \| cost \| classmap \| saliency | What counts in the image. |
| `obstacles.raster.class` | `"ink"` | class | The class of what counts, in all modes but `classmap`. |
| `obstacles.raster.scale` | `1` | > 0 | Image pixels per canvas pixel. |
| `obstacles.raster.offset` | `[0, 0]` | point | Canvas position of the image's top-left corner. |
| `obstacles.raster.ink.background` | `"auto"` | auto or #rrggbb | The background color. `auto`: the most frequent color of the image's border. |
| `obstacles.raster.ink.threshold` | `0.12` | ≥ 0 | A pixel is ink if its color is farther than this from the background (OKLab distance). |
| `obstacles.raster.ink.dilate` | `1` | int ≥ 0 | How far ink is widened, in grid cells. |
| `obstacles.raster.alpha.threshold` | `0.1` | 0–1 | A pixel counts if its opacity is higher than this. |
| `obstacles.raster.cost.invert` | `false` | bool | `false`: dark pixels cost most. `true`: bright ones do. |
| `obstacles.raster.classmap_tolerance` | `0.08` | ≥ 0 | How far a pixel's color may be from a palette color to match it (OKLab distance). |
| `obstacles.raster.unmatched` | `"ink"` | ink \| ignore | What a pixel counts as that matches no palette color and is not background. |
<!-- --8<-- [end:obstacles] -->

## Output

<!-- --8<-- [start:output] -->
| Key | Default | Values | Description |
|---|---|---|---|
| `output.debug_svg` | `false` | bool | Add the debug overlay to the result. |
| `output.include` | `[]` | list of cost_breakdown \| candidates \| item_shape \| explanations | More details in the result. |
<!-- --8<-- [end:output] -->

<!-- defaults:end -->

## Aggressiveness

Each level of `placement.aggressiveness` is a column of defaults, merged between the tables
above and the preset (spec §2.4). `medium`, the default, repeats the Default column.

<!-- --8<-- [start:aggressiveness] -->
<!-- aggressiveness:begin -->
| Key | `low` | `medium` | `high` |
|---|---|---|---|
| `degrade` | `["alternatives", "wrap", "omit"]` | `["alternatives", "wrap", "distant", "distant:2", "omit"]` | `["alternatives", "wrap", "distant", "distant:2", "omit"]` |
| `placement.max_distance` | `"2.5em"` | `"4em"` | `"4em"` |
| `placement.fan` | `"off"` | `"auto"` | `"auto"` |
| `defaults.margin` | `"0.3em"` | `"0.2em"` | `"0.1em"` |
<!-- aggressiveness:end -->
<!-- --8<-- [end:aggressiveness] -->
