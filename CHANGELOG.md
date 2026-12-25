# Changelog

What changed for people who use Label Anything: the problem and result formats, the
placements, the options and the APIs of the packages. One version covers every package
(`node tools/version.mjs`). The reasons behind a change are in the decision records
(`docs/adr/`), and the measured effect is on each release's
[Gallery page](https://fabian-beck.github.io/label-anything/gallery/) and in the test suite
(`bench/`); the [Comparison page](https://fabian-beck.github.io/label-anything/comparison/)
compares the release with other labeling tools.

While the version is 0.x, a minor version (0.2.0) may change formats, APIs and placements
without deprecation; a patch version (0.1.1) changes none of them except to fix an error.

## Unreleased

The first release, 0.1.0. Nothing is published to a package registry yet.

### The engine

- One problem format and one result format, both versioned JSON Schemas (`problem.v1`,
  `result.v1`), with a validator that reports every error by JSON pointer and code (the
  first 1,000 of them).
- Labels for points and areas of any shape — circles, ellipses, rectangles, polygons,
  paths, pins — placed adjacent, on a slider around the mark, or at a distance with a
  leader; internal labels for shapes that have room. Leaders are straight, angled,
  orthogonal, elbowed or curved. They do not cross, and none slips between another leader
  and its mark. A leader keeps clear of the text of other labels, not of their whole box: it
  may cross a corner the text leaves empty. It ends on the shape of its own label, such as a
  round balloon, not on the box around it. The elbow of a leader to the margin bends at one
  of `leaders.angles`.
- A crowd of marks, such as the ends of the lines of a chart, has its labels in a column on
  leaders that fan out, on a side that the `position_order` of each item allows. The column
  keeps to `leaders.max_length`; where it would be too tall, only the least important labels
  are left out. It could be given up as a whole.
- Neighbouring leaders go together: straight and angled leaders side by side get similar
  directions and lengths, and their labels line up where there is room.
- Avoidance by class: other labels, items, text, the canvas edge, vector obstacles, SVG
  backgrounds and raster backgrounds (ink, alpha, cost, class map, saliency), each either
  forbidden or at a cost.
- Regions: the countries of a map, the bars of a chart (`obstacles.svg.regions`, a vector
  layer's `region`). A label stays in its own region or in open space, and its leader
  crosses few borders (`placement.regions`). An item belongs to the region under it, however
  small: the name of a tiny country stays out of its neighbour.
- A label beside its mark stands clearly nearer to it than to any other mark or unlabeled
  point, and farther still from one beside its side (`placement.own_nearest`). It may hide a
  point, but a point beside the shorter line of a wrapped label is in view and counts.
  Where no place beside the mark is nearer to it, as among the
  touching dots of a beeswarm, the label takes a leader. Only where the points are dense
  everywhere a leader could reach (more than one per em²) does a label stand among them as
  it can; clusters with room between them, as in a map of films, keep the rule.
- Priority and omission: explicit priorities, attribute expressions, outlierness, tiers
  and per-category coverage decide which labels are left out; the result gives the reason
  for every omitted label and, with `"include": ["explanations"]` in `output`, the classes
  and the labels in its way (`blocking`, `blocked_by`). Font classes set important labels
  larger or bold.
- Labels of areas go where they have room inside the polygon, at places spread over the
  part they fit in, and are turned along a slanted area where an upright label has less
  room (`placement.rotation`, 45° at most by default; the placement then has a
  `rotation` about the center of its `box`). `placement.fallback: none` omits a label
  that fits nowhere inside instead of putting it beside a point of the area.
- Labels of lines: an item with a `line` anchor (`points`, `width`) is an edge of a
  node-link diagram, a street or a river, and its label goes along it — above or below
  the line (`top` and `bottom` of `position_order`), or on a line wide enough for it
  (`placement.internal`) —, turned to the line's direction (`placement.rotation`,
  90° by default; `0`: upright labels), at one of up to nine places from end to end. A
  text goes on a line as wide as its font size; on a steep line it reads upwards (the
  `rotation` of a result may be as low as −100°); `placement.fallback: none` omits a
  label that has no place along its line instead of putting it beside a point of it. A
  label along its line keeps off the lines of the other line items that run along it —
  it does not stand between two rivers, as near to the neighbour as to its own — and
  prefers a place they do not cross. A line may be listed under `obstacles` to keep other
  labels off it: its own label does not pay for covering it, so a street still carries its
  name and a contour line (`placement.internal: prefer`) its value. The
  anchor type `line` was reserved and rejected before (`unsupported`); the Python
  (`la.Line`) and Java (`Item.line`) builders have it too.
- The helpers label lines: `labelCytoscape` places the labels of edges along them
  (`edgeLabels`, on by default: it now sets `text-margin-x/y` and `text-rotation` of
  edges with a label) and `labelSigma` does with `edgeLabels`; `labelLayer` (Leaflet)
  and `labelMapLibre` take data with a `line` and a `strokeWidth`, for street names;
  `labelSelection` (d3) labels line elements along them with `along`. In Python,
  `label_lines` of the matplotlib, Plotly and seaborn helpers labels the lines of a chart
  along them instead of a legend. The matplotlib helper now also draws a turned label
  turned (the name of a slanted area).
- A degradation ladder for labels that do not fit: alternative texts, wrapping, distant
  placement, shrinking, omission. An alternative text is used before a text is cut to its
  `wrap` settings.
- How hard the engine tries to place every label is one option, `placement.aggressiveness`:
  `medium` (the default) uses leaders and fan columns, `high` also packs labels closer
  (a margin of 0.1 em) and searches finer directions for leaders, `low` keeps labels next
  to their marks with more room around them. No level changes the type size.
- Leaders search farther only where they must: a label that finds no free place on a
  leader within `placement.max_distance` (4 em) tries two rings beyond it, up to twice as
  far, with the ladder's `distant:2` step (in the default ladders of `medium` and `high`;
  `distant:f` in general). `high` also tries finer directions for
  these labels. Only the labels that need them pay for the searches.
- Presets `auto`, `scatter`, `map`, `graph`, `illustration` and `none`. `auto` and
  `scatter` charge a label for the unlabeled points it hides as for lines (weight 1.0 per
  em², 0.3 before): labels hide fewer points, and as many are placed. `scatter` charges ink
  likewise (0.1 before), as a picture of a chart does not tell which of its ink is points:
  labels hide a third as much of the dots, without more leaders. In charts with pale fills
  or shaded regions, a few more labels take leaders; `avoid.label.ink: 0.1` brings the old
  weight back.
- Warm starts and stability costs for interactive and animated views.
- Windows for views that pan and zoom: with `canvas.overscan` the canvas shows part of a
  larger drawing. What lies up to that far beyond the canvas is labeled as well, labels
  cross its edges and are cut there by the host, and `canvas.region` gives the bounds of
  the whole drawing. A label at the border keeps its place while the view moves. Areas and
  lines are passed whole: a street has its name on its longest piece in view, and the name of
  a country comes in with its middle, or goes in the part in view while the middle is far
  outside. A point beyond the overscan is a mark
  only (reason `outside`): labels keep off it before it comes in.
- An area or a line that runs out of the canvas or `canvas.region` is labeled on its part
  inside. Its label was looked for in the whole of it, and was often left out.
- More names of areas and lines: a river that winds a little along a straight course is
  named, and an area with only a few pixels to spare has its name inside. On a map of the
  434 districts of Germany, 191 names stand inside instead of 145.
- Pinned labels for a view that is only panned: with `warm_start.pin` every label keeps
  its box exactly where the hard rules still allow it, whatever its priority, and the
  solve only adds labels around them (`stats.pinned`). No label moves while a map is
  panned. A turned label is pinned with its rotation, one on a leader with the leader, a
  `keep_with` set as a whole, and a label in a margin stays there and follows its point
  along it (before, labels in a margin, in fans and on curved leaders were placed anew).
  Neither the region map, a raster
  that shifts with the view, nor `placement.own_nearest` unpins a label. For a view that
  was zoomed, `pin: "yield"` keeps the labels likewise but lets one give way to a more
  important label, a line's label stays at its place along the line, on the side it was on
  where a little way along it there is room, and `pin: false` on a warm-start placement
  leaves that label free to take a better place, as from a leader to a place beside its item.
- A deterministic solver (greedy pass, local search) with a time budget that does not
  depend on the machine's speed. The local search moves labels aside for items without one,
  up to three deep, before it leaves an item out. For an item of a higher tier it removes
  labels of lower tiers, also several.
- Text measurement with a bundled Noto Sans subset, with the host's fonts, or through a
  callback; line breaking, wrapping and truncation. A text with a `wrap.max_width` and no
  `wrap.max_lines` gets as many lines as it needs (it had one before, so the width did
  nothing). A short first word may stand on a line of its own (`La / Paz`), which the
  `wrap` ladder step rejected; it still breaks off no letters (`Up / Set`, `France / 3`).
  The result warns of characters the font has no glyph for (`missing_glyphs`), and of a
  font family the engine does not have (`unknown_font`), such as `Segoe UI`: their boxes are
  estimates. Of a list such as `Inter, sans-serif` the first family it has is taken. A label
  with a `family` of its own is no longer measured with the default font's `file`, nor do
  other labels with that file report its family. The
  text parts of a `composite` label may have a size of their own, measured by the host.
- The label boxes of a TrueType font of your own fit its letters, as those of the bundled
  font do; they reached from the font's ascent to its descent, so fewer labels fitted.
- A soft hyphen marks where a word may be broken with a hyphen. It and other invisible
  characters (joiners, variation selectors) no longer take room. A line of Chinese or
  Japanese neither begins with a stop or a closing bracket nor ends with an opening one, and
  Korean breaks at its spaces.
- `degrade_options.min_font_size` in px is the smallest size of the ladder's `shrink` steps:
  small names no longer shrink with the large ones.
- Options that did nothing, or not what they say, now work: `leaders.attach: center` no
  longer rules out every leader; `solver.time_budget_ms` above the default gives the search
  more steps; a `placement.max_distance` below `placement.min_distance` holds; and the Rust
  engine and its bindings accept whole numbers written as floats (`max_labels: 3.0`), which
  they ignored. `leaders: false` of the JavaScript helpers (the default in Vega) draws no
  leaders: the ladder's `distant` steps and fans still did.
- The label of a group (`item.group`) keeps its place in a warm start. Its box was moved by
  the distance from the group's first member to the middle of the group, so that the label
  drifted from solve to solve although nothing had changed. It keeps the leaders to its
  members too, which were gone after a warm start, and each starts at the member's own mark:
  that of the first member started at the outline of the whole group.
- A scene that stands still keeps its labels when it is solved again from its own result. The
  name beside the middle of a line moved by 0.6 px with every solve, also with `pin: true`, or
  was laid along the line with `pin: "yield"`, and a label freed with `pin: false` could swap
  with an item that had none, again and again.
- Fewer options: those that no one needs to set, or that another one covers, are gone, in
  every binding too. A problem that sets one is rejected; results with the default options
  are the same. What to write instead:

  | Removed | Instead |
  |---|---|
  | `priority.omission: "weighted"` | `"strict"`: the same results |
  | `priority.terms[].transform` | an expression: `{"expr": "log1p(attrs.pop)"}` |
  | terms `isolation`, `crowding` | `outlierness` with `"k": 1`, for `crowding` with a negative weight |
  | `priority.band` | a rounded priority, or `priority.tiers` |
  | `priority.ties: "random"`, `solver.seed` (with `stats.seed` and `--seed`) | shuffled items, or a random number as their priority |
  | `priority.budget.max_ink_fraction` | `priority.budget.max_labels` |
  | `placement.internal_circle_ratio` | `"placement": {"internal": "allow"}` or `"never"` on the item |
  | `leaders.attach: "tip"` | `"center"`; `"auto"` attaches to the tip of icons |
  | `leaders.min_angle_between` | nothing: always 10°, the former default |
  | `leaders.clearance` | nothing: always 0.4 em, the former default, whatever the margin |
  | `leaders.width` | nothing: a leader counts as 1 px wide, the former default. One drawn wider can touch what `avoid.leader` keeps it off, by half of the rest |
  | `solver.strategy: "local"` | `"auto"`: the same results |
  | `solver.max_iterations` | `solver.time_budget_ms`: 1 ms is 10,000 steps, 4,000 in the TypeScript engine |
  | `degrade_options.wrap_max_lines` | `"wrap": {"max_lines": 2, "balance": false}` on labels without a `wrap` of their own; those with a `max_width` get the lines it needs |
  | `obstacles.svg.default_class` | a last rule with the selector `*` |

  Others are merged: one option sets what several did.

  | Merged | Into |
  |---|---|
  | `defaults.spacing`, `placement.boundary.gap` | `defaults.margin`: labels keep twice the margin from each other. For 10 px between labels in a column: `"margin": 5`. This also keeps them further from marks, so a full column can lose a name: try the default first |
  | `defaults.side_margin` | `defaults.margin`: 2.5 times the margin. It now follows a margin that is set |
  | `solver.strategy` | `solver.effort`: `"low"` for `"greedy"` (no local search); `"medium"`, the default, for `"auto"`; `"high"` also tries twice as many leader directions |
  | `placement.slider_per_quadrant`, `placement.distant_rings`, `placement.distant_directions`, `placement.distant_refine` | `solver.effort`. The counts are constants (4, 4, 16), the finer search belongs to `placement.aggressiveness` `high` |
  | `placement.max_foreign`, `weights.straddle`, `weights.foreign`, `weights.leader_borders` | `placement.regions`: `"soft"` for `max_foreign: 1`, `"off"` for the three weights at 0, `"strict"` is the default |
  | `weights.leader_length` | `weights.leader`, which now sets both: its value for having a leader, a quarter of it per em of length. For a length weight `w`: `"leader": 4w` |
  | `placement.area_rotation`, `placement.line_rotation` | `placement.rotation`; not set, it is 45 for areas and 90 for lines as before. It can also be set per item, where a problem has areas and lines and should treat them differently |
  | `placement.area_fallback`, `placement.line_fallback` | `placement.fallback`, for all items or per item |
  | `defaults.truncate`, a label's `truncate` | `truncate` in `defaults.wrap` and in a label's `wrap`: it has only ever had an effect together with a `max_width`. A label's own `wrap` replaces the default one as a whole, so it must repeat `truncate` |
  | `priority.focus` | `focus` of the `centrality` term: `{"builtin": "centrality", "focus": [x, y]}`, so that two such terms can have two points |
  | `degrade_options.min_scale` | `degrade_options.min_font_size` in em: `"0.7em"`, the new default, for 0.7. In px, as before, it is now the only limit: a size of 7 lets a name of 20 px shrink to 7 px, where it stopped at 14 |
  | `output.cost_breakdown`, `output.candidates`, `output.item_shape` | one list, `output.include`: `["cost_breakdown", "item_shape"]`. The result has the same fields |
- A debug overlay (SVG or PNG): placed labels, leaders, candidates and cost heatmaps. Drawn
  from a problem and its result, it needs no images; what it cannot draw without (a valid
  problem, its SVG background) is an error, where it left out canvas and marks before.
  Control characters in a label no longer break it.
- Warnings for what is probably a mistake: a polygon or path mark that lies around the origin
  instead of its anchor (`mark_off_anchor`; offsets from the anchor need `relative: true`), and
  content of an SVG background that the engine skips, such as a `<use>` of another file or
  text on a path (`ignored`).
- An unknown type of an anchor, a label or a part, or an unknown `shape` of a mark, is one
  error that names those there are, and the likely one; there was one error for each type,
  about a missing field. A wrong entry of a list such as `position_order` is named itself.
- Every kind of anchor and mark is a definition of its own in the problem schema, so that
  types generated from it keep their fields; they lost all but `type` and `shape`.
- Results have room for what later releases add ([how the formats
  grow](https://fabian-beck.github.io/label-anything/reference/schemas/)): their schema allows
  further fields, and whatever reads a result (the debug overlay, the command line, Java's
  `LabelResult.parse`, Python's `Result`) refuses one of another `version`. An italic text
  says so (`font_style`), so that a program that draws it knows.
- SVG backgrounds follow the CSS of their file: `transform`, `transform-origin`, `x`, `width`
  and the like in style sheets, custom properties (`var()`), letter and word spacing,
  `direction` and `textLength`. Their curves are the same to the last bit in both engines, and
  deeply nested groups no longer end a thread with a small stack.
- An item with a blank label (no text, only white space) is not labeled: its entry in the
  result has the reason `no_label`, it is not counted in `stats.total`, and other labels
  keep off its mark as off an unlabeled point. It was an empty box that took a place.
- Marks and obstacles given as a `path` in the units of the data (`transform`) are as round as
  those in px: their curves had corners, and labels stood inside them. A label no longer
  touches the mark of another item where that is an ellipse, nor comes too close to one
  without a width or a height, such as the bar of a zero.
- A class that comes from a picture and from vectors (`walls` of a floor plan) is kept off
  beyond the canvas, too. No leader is longer than `leaders.max_length` where it starts at the
  center of its mark.
- A colour listed in a raster's `classmap` always counts, also where it is the most frequent
  colour of the image's border: labels stood on the forbidden sea around an island.
- Small areas in large units (a house in degrees or in web map coordinates from 0 to 1) are
  no longer refused as areas of size zero.
- The `shrink` steps make text smaller, not icons and boxes, which could shrink to nothing.
  With `priority.omission: "prefix"`, a point outside the window no longer leaves out every
  less important label.
- No label is left out where it still fits. Positions that cost much more than an item's
  best one were not looked at again when the best one was taken, nor those that a label left
  in the last steps of a solve. No step of `degrade` runs after `omit`.
- Solves that hung end: in a process forked after another solve (Python's `multiprocessing`
  on Linux, preforking servers), and with an area that reaches far beyond the picture (a
  band open to the right, a NODATA value). Coordinates in metres no longer cost gigabytes of
  memory and many labels.
- On a busy machine, fewer solves stop at the clock instead of at their budget, and fewer
  results differ from run to run: the local search has as much time as the greedy pass, ten
  times the budget (three times before).
- The path of a raster image needs no extension: only text that starts like a PNG, JPEG or
  WebP image is taken for base64.
- A solve that is cancelled ends at once, also while it still looks for places: with
  thousands of points at one spot it went on for half a minute.
- A text has at most 10,000 characters (`limit`). Wrapping long texts is fast in Arabic and
  other scripts whose letters join, too, where 1,500 words took more than a minute, and asks
  a `measure` callback a few times instead of thousands.
- `points` or `text` in `avoid` over an image, whose only class is `ink`, gets the warning
  `unknown_class` instead of having no effect without a word. The warning says which classes
  there are, or which one was probably meant.
- A hundred obstacle classes on a large canvas no longer take gigabytes of memory: the more
  classes, the larger the cells of their grids. `leaders.angles` has at most 360 entries,
  `priority.terms` at most 100.

### Packages

- Rust: the crate `label-anything` and its parts (`label-anything-core`, `-text`,
  `-expr`, `-svg`, `-raster`, `-render`). `NativeEnv::without_files()` solves problems of
  strangers. An `Env` of your own implements only what it changes (`priority` needed a second
  method to have an effect), and an answer that is not a finite number is named. The default
  features work in a browser's WebAssembly, too.
- Command line: `label-anything` (`place`, `render`, `validate`, `bench`, `serve`). `serve`
  answers a small problem on a kept-alive connection in under 1 ms (44 ms before), and
  `/health` while all workers are busy; it reads files only with `--allow-files`, on every
  address, and ends in good order on SIGTERM. `render` draws a PNG with the problem's own
  fonts, and refuses one of more than 400 million pixels, which could ask for terabytes of
  memory. A CSV file may have semicolons or tabs; a damaged row, an empty id and one given
  twice are errors with their line, where labels were lost or cut without a word.
  `place --no-clock` solves without the wall-clock guards, with the same result on any
  machine however busy it is, and `--debug-svg -` writes the overlay to stdout. A failed
  write leaves no part of a file, and output that nobody takes is exit code 2.
  `label-anything-ts` refuses what `label-anything` refuses, with the same exit codes.
- Python ≥ 3.9: `label-anything`, and `label-anything-extras`, which builds on it, with
  helpers for matplotlib, Plotly and seaborn (`label_anything_extras.matplotlib`,
  `.plotly`, `.seaborn`). `la.Area` and `la.Line` take geometries of shapely, GeoPandas
  and GeoJSON. The matplotlib helper returns the artists of each item (`by_id`), and with
  `background="svg"` it tells the dots of a bubble chart from other ink. Labels keep out
  of legends, insets, colorbars and neighbouring panels, and formulas are measured as
  drawn, as is the frame of a label (`bbox`) in matplotlib 3.11 too. The result is in the
  pixels of the axes with every background, also with `"svg"`. The label font follows
  rcParams, and a label's own italic font is drawn italic.
  The seaborn helper finds the dots of strip and swarm plots, and lines told apart by
  dashes or width, and labels the facets of a grid (`map_dataframe`). The Plotly helper
  works on date axes too, and gives axes the ranges that the browser shows, also those
  that match or have a fixed aspect; beside bars, heatmaps, stacked traces and error bars
  it asks for the range instead of guessing one. Its labels keep off the figure's
  annotations, reference lines and bubbles, are measured with their markup as shown, and
  those of lines have the line's colour. It warns when the legend will shift the plot area
  in the browser. What the engine warns of is a Python warning at the line that called the
  helper. The numbers of a `priority` list may be in strings, as `csv` reads them, and the error
  about one that is no number names its item.
- JavaScript and TypeScript: `@label-anything/core` (pure TypeScript, the same placements as
  the Rust engine; `/lean` without the bundled fonts, SVG and rasters is 40 % smaller),
  `@label-anything/wasm` (the Rust engine as WebAssembly, without dependencies: it installs
  without the TypeScript engine), `@label-anything/cli`, and `@label-anything/extras` for d3,
  Observable Plot, Vega, Leaflet, MapLibre, Cytoscape, sigma and Web Workers. The Leaflet,
  MapLibre and sigma helpers treat the view as a window (option `overscan`, 8 times the font
  size by default; `false` keeps every label inside the view) and pin the labels (option
  `pin`): while the view is panned none moves, after a zoom those beside their points stay,
  and the others change in one transition. `Overlay` does the same for a view of your own. The
  Observable Plot mark lets labels cover Plot's faint grid lines, which pushed them onto the
  data before, takes texts, colours and links from Plot itself, and labels facets. Labels look
  and stand as measured whatever the styles and the writing direction of the page.
  `labelSigma` works with the app's own reducers, and places the labels anew after a layout;
  the hover label of sigma shows names that have no place. `serveEngine` takes the promise of
  an engine. `canvasMeasure` measures a problem without a font family in `sans-serif`: the
  browser ignored the family `default`, and with it the font size.
- The map helpers follow the map as Leaflet and MapLibre draw it, and compile with their types
  (Mapbox GL's too). The names of streets turn with their streets, labels stay beside their
  points through a flight, on a globe and across the antimeridian, and a label that only moves
  keeps its element, so that it can be clicked. A row without coordinates is left out, one
  without a text is a mark that labels keep off. The features of `avoidLayers` are as large as
  they are drawn, with their holes, and are read again when their tiles arrive. An item that
  becomes more important gets its label at once. A forgotten `text` or position is an error.
- The helpers hold against the rules of the page around them, such as `svg { max-width: 100% }`,
  which emptied Leaflet maps, `* { transition: all }`, `path { fill: … }`, and fonts for every
  `tspan` or with `!important`. Names on a map are dark on their white halo on a dark page, too.
  Labels keep off the texts of a chart as the browser draws them: in their own font, in capitals,
  spaced, from right to left. The lines of an Arabic or Hebrew label read as one paragraph. Font
  names with a digit work without quotes, and `var()` as a family is an error: both were
  measured and drawn in another font. Charts drawn into an `<iframe>` are measured in its fonts.
- The labels of a fan move with a map that is dragged; they stood still until the next solve
  (`LabelMotion`: `fans: "follow"`). `labelSelection` with a worker draws the result of the last
  call only. `@label-anything/core` warns of texts that need the shaping of the Rust engine
  (`simple_shaping`), such as Arabic without a `measure` callback.
- The helpers work under a strict Content Security Policy and in contrast themes, and draw no
  transitions for users who prefer reduced motion. `renderLabels` draws the labels of a problem
  that names no font in the font it is given; they were drawn in the browser's `sans-serif`.
  Labels are measured anew as soon as a web font has loaded. The page search finds wrapped
  labels, and they are copied with their spaces. A label with an italic font of its own is
  drawn italic.
- An option of `place` or of a helper that there is not, or of the wrong kind, is an error that
  names the likely one: `{ fontSize: 20 }` had no effect, and nothing said so. `priority` and
  `id` take the name of a field, as `text` does, also in Cytoscape.
- The `cost` callback returns 0 or more, in Rust's `Env::extra_cost` too. A lower cost is an
  error: the engine had passed over some of the places that it favoured.
- A `priority` may be a number in a string, as `d3.csv` reads it, in all helpers; one that is no
  number is an error that names the item. `labelSelection` labels marks that CSS moves or sizes,
  that share an id or that have no length, draws right in a `container` that is moved or scaled,
  in the font of that group, and lets the mouse through to the marks. A selection in several
  `<svg>`s is an error. In Observable Plot, `priority` and `attrs` get the groups that a
  transform makes. The Vega transform avoids marks as Vega draws them, areas, arcs and curves
  with the width of their lines, also those in groups, and not the boxes around them; a mark may
  have any name.
- The graph helpers place labels as the libraries draw them. `labelCytoscape` takes size,
  wrapping, background and turn from the stylesheet, names a compound node on its top edge and
  a curved edge along its curve, knows the shapes of the nodes and lets leaders go with them;
  `remove()` gives back the app's own styles. `labelSigma` follows sigma's label settings,
  `setGraph` and reducers set later. It needs sigma.js 3, or 2 since 2.3, and says so with
  sigma.js 4. `LabelMotion` draws a changed or rewrapped text in its size at once.
- Java ≥ 17: `io.github.fabian-beck:label-anything`, through FFM on Java 22+ and JNI
  before; a named module, for `jlink`. `textLayout()` and `parts()` of a placement say where
  to draw its lines, `byId()` finds a label. The message on a wrong number names its item and
  field. Several class loaders can load the JAR, as in an application server. A raster that
  the memory cannot hold is an error (`limit`), not the end of the JVM. The JAR loads the
  library it brings before one on `java.library.path`, and refuses one of another version.
- C ABI: `liblabelanything` with `label_anything.h`, with examples in C and Go. The library
  has a name of its own (soname, install name), so that programs find it at run time; a
  raster size that cannot be right is an error (`limit`) instead of the end of the process.
  The pixels are copied once, not twice.
