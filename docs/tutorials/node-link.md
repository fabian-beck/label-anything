# Node-link diagrams

In a node-link diagram, labels compete with nodes of very different sizes and with edges
running everywhere.

```json
--8<-- "examples/tutorials/problems/graph.json:1:12"
  "items": [ ... ]
}
```

![A service graph: hubs and servers labeled inside, small nodes outside](../assets/gallery/node-link.svg)

* **Nodes are items.** A circle node's radius grows with its degree; the two servers are
  rounded rectangles. Labels never overlap a node (`items` is hard).
* **Internal labels.** The `graph` preset tries the `internal` model first. Rectangles take
  their labels inside. So do circles with a radius of at least 1.5 label heights, like the
  two hubs. Small nodes get adjacent labels.
* **Edges are obstacles.** They are `obstacles.vector` polylines of class `lines`. In the
  `graph` preset, they cost 1.0 for labels and 0.5 for leaders. Draw them from outline to
  outline, as a renderer does. A label inside a node then does not pay for edges hidden
  under it.
* **Priority by degree.** The built-in `degree` term counts the polyline ends that touch
  each node's mark, or reads `attrs.degree`. When space runs out, hubs are labeled first.

For labels that must move away, the `graph` preset draws `angles` leaders at multiples of
45° ([presets](../reference/presets.md)).

## In Python

```python
--8<-- "examples/tutorials/python/node_link.py:graph"
```

## Edge labels

An edge with a label is an item too, with a `line` anchor: the points of the edge as it is
drawn, and the width of its stroke.

```json
--8<-- "examples/tutorials/problems/edge-labels.json:16:17"
```

![A service graph whose edges are labeled along their lines](../assets/gallery/edge-labels.svg)

The label stands above the middle of its edge, turned to the edge's direction. When a
node, another label or a hard obstacle is in the way, it moves along the edge or to its
other side. [Line anchors](shapes.md#line-anchors) has the options: sides, rotation,
labels on the line, and bent edges.

A `line` anchor keeps no other label off its line. List the edges under `obstacles` as
before, so that the node labels avoid them. An edge's own label stands clear of its line.

In Python the anchor is `la.Line(points, width=1.5)`, in Java `Item.line(id, points)`.
With d3, `labelSelection` makes line anchors of the elements that draw a line when you pass
`along: true`. The links stay part of the background, so the other labels avoid them as the
preset says:

```js
--8<-- "examples/tutorials/js/browser/links.mjs:links"
```

## Edges as obstacles

Edges can be any geometry: straight segments as above, polylines of orthogonal or bundled
edges, or the edges of an SVG drawing. The `graph` preset's SVG rules classify the latter as
`lines`. Make edges hard (`"avoid": {"label": {"lines": "hard"}}`) if labels must never
cross them, and expect more leaders and omissions.

## Cytoscape.js

`labelCytoscape` lets Cytoscape draw its own node labels and sets their positions
(`text-margin-x/y`), hiding omitted ones. It solves in model coordinates, so the layout
stays valid as you pan and zoom. It solves again after layouts, node drags and graph
changes. Unlabeled nodes are hard obstacles (`nodes`), edges soft ones (`edges`). Leaders,
if enabled, go into an SVG overlay.

An edge with a label (its `label` style, or `edgeText`) is a line item. The helper sets the
edge's `text-margin-x/y` and `text-rotation`. Cytoscape then draws the label beside the
edge, turned to its direction and clear of the nodes and the other labels.
`edgeLabels: false` leaves the edge labels as styled.

```js
--8<-- "examples/tutorials/js/browser/cytoscape.mjs:cytoscape"
```

## sigma.js

`labelSigma` replaces sigma's label renderer. Sigma draws labels at a fixed pixel size while
nodes move under the camera. So the helper solves in viewport pixels after each camera move
(debounced), starting from the previous result. It works like the
[map helpers](interactive-maps.md):

* The viewport is a [window](interactive-maps.md#the-view-is-a-window) on the graph. Nodes
  up to `overscan` px beyond it are labeled as well; the default is 8 times the font size.
  `false` keeps every label inside the viewport. A label at its edge is cut there.
* While the camera only pans, the labels are pinned: none moves. After a zoom, those beside
  their nodes stay there. `pin: false` uses warm starts alone.
* Between solves, labels follow their nodes. After a solve, they move and fade calmly
  ([smooth transitions](moving-points.md#smooth-transitions)).

```js
--8<-- "examples/tutorials/js/browser/sigma.mjs:sigma"
```

With `edgeLabels`, the helper also replaces sigma's edge label renderer. The default is
sigma's `renderEdgeLabels` setting. An edge's label lies along the edge between the
outlines of its two nodes, and follows it between solves. In the result, these labels have
the ids `edge:<key>`.

## Layouts that move

While a force-directed layout runs or the user drags a node, solve every few ticks from the
previous result. [Moving points](moving-points.md) shows how.
