# 07 — Node-link diagrams

**What.** Labeled node-link diagrams: the Les Misérables character co-occurrence network
(77 nodes, 254 edges) and the largest connected component of the Cora citation network
(2,485 papers, 5,069 citation links).

**Why.** Labels must avoid nodes (items) and, softly, edges; edges carry labels of their
own, along their lines (`lesmis-edges`); node shapes vary (circles,
UML-like rounded rectangles that hold their label inside, ER-like ellipses); leaders are
octilinear (`angles`, preset `graph`).

**Layout.** networkx `forceatlas2_layout` with strong gravity (gravity 0.05) and seed 7
(Les Mis: 600 iterations, unweighted, node sizes 3 + 1.5·sqrt(degree) for overlap
prevention; Cora: 300 iterations), rotated about the centroid so that the principal axis
is horizontal, scaled uniformly into the canvas with a margin, then freed of node
overlaps: overlapping node boxes (Les Mis: the larger node of the two configs) move
apart along the axis of the smaller overlap until 2 px separate them. The earlier
`spring_layout` drew Cora as one dense disc (74 of 150 labels placed, 1,874 overlapping
node pairs); this layout separates its communities (148 of 150, about 2.5 min of layout
time, cached in `bench/data/cora/` by `cora.py`). Edges are straight center-to-center segments: `obstacles.vector` polylines of
class `lines` (0.8 px; Cora 0.6 px).

**Configs** (preset `graph`):

| config | items | node shapes | notes |
|---|---|---|---|
| `lesmis-circles` (quick) | 77 (all) | circles r = 3 + 1.5·sqrt(degree) | canvas 1000 × 760, font 10 px, priority = degree, font classes: the top 5 % at 1.3 ×, the next 20 % at 1.1 × |
| `lesmis-edges` (quick) | 77 nodes as in `lesmis-circles` + the 72 edges between characters who share ≥ 4 chapters, labeled with that number | circles; the edges are `line` anchors from node outline to node outline, 0.8 px | names 10 px, edge labels 8 px along the edge (spec §6.5a); priority = `importance` (not normalized): a node's degree, an edge's chapters / 10, so names come before numbers; all 254 edges stay soft `lines` |
| `lesmis-shapes` | 77 | degree ≥ 8: rounded rect (text width + 16) × 24, corner radius 4 (label fits inside); else ellipse rx = 5 + 1.5·sqrt(degree), ry = 0.65·rx | internal labels for rects (policy `auto`); no font classes (the rectangles fit the 10 px names) |
| `lesmis-force` | 77 (all), names written out (`Mme.Thenardier` → `Mme. Thenardier`) | circles r = 3 + 1.5·sqrt(degree), in the color of the character's community (`group`, `attrs.color`) | the d3-force layout of scenario 11 at rest (300 ticks, `bench.common.forcesim`) fitted to 1000 × 760; edges 0.5 + 0.25·sqrt(co-occurrences) px; font 10 px, priority = degree, font classes as `lesmis-circles` |
| `flare-imports` | the 100 most connected of the 220 classes of the Flare toolkit (vega-datasets `flare.json`, `flare-dependencies.json`; 708 import pairs), class names | circles r = 2 + 0.8·sqrt(degree) in the color of the top-level package (legend, hard) | the same force simulation (charge −150, 300 ticks), rotated so that its principal axis is horizontal, on 1400 × 1000; the other 120 classes are **hard** `nodes`; font 9 px, priority = degree, font classes as `lesmis-circles` |
| `cora-circles` | 150 most cited papers, label = paper id (alternative: its last 4 digits); topic in `attrs` | circles r = 1.5 + 0.8·sqrt(degree) | canvas 1600 × 1200, font 9 px; the 2,335 other papers are **hard** `nodes` obstacles; priority = log citations, font classes: the top 5 % at 1.3 ×, the next 20 % at 1.1 × |
