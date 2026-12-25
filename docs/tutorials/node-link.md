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
  rounded rectangles. Labels never overlap a node.
* **Internal labels.** The `graph` preset puts labels inside nodes large enough to hold
  them, like the servers and the two hubs. Small nodes get labels beside them.
* **Edges are obstacles.** They are `obstacles.vector` polylines of class `lines`, which
  labels may cross at a cost. Draw them from outline to outline, as a renderer does, so
  that a label inside a node does not pay for edges hidden under it. Make them hard
  (`"avoid": {"label": {"lines": "hard"}}`) if labels must never cross them, and expect
  more leaders and omissions.
* **Priority by degree.** The built-in `degree` term counts the edges that end on each
  node. When space runs out, hubs are labeled first.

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

The label stands along its edge and moves along it, or to its other side, when something
is in the way ([line anchors](shapes.md#line-anchors)). A `line` anchor keeps no other
label off its line, so list the edges under `obstacles` as before.

In Python the anchor is `la.Line(points, width=1.5)`, in Java `Item.line(id, points)`.
With d3, `labelSelection` with `along: true` labels the elements that draw a line along
them:

```js
--8<-- "examples/tutorials/js/browser/links.mjs:links"
```

## Cytoscape.js

`labelCytoscape` lets Cytoscape draw its own node labels and sets their positions, hiding
omitted ones. It solves again after layouts, node drags and graph changes. An edge with a
label is labeled along its line.

```js
--8<-- "examples/tutorials/js/browser/cytoscape.mjs:cytoscape"
```

## sigma.js

`labelSigma` replaces the label renderer of sigma.js 2 and 3 (`npm install sigma@3`). It does
not work with sigma.js 4, which draws labels in WebGL. It solves again after each camera
move, starting from the previous result, as the [map helpers](interactive-maps.md) do: while
the camera pans, no label moves.

```js
--8<-- "examples/tutorials/js/browser/sigma.mjs:sigma"
```

The type declarations document the options of both helpers
([`cytoscape.ts`](gh:bindings/js-extras/src/cytoscape.ts),
[`sigma.ts`](gh:bindings/js-extras/src/sigma.ts)).

## Layouts that move

While a force-directed layout runs or the user drags a node, solve every few ticks from the
previous result. [Moving points](moving-points.md) shows how.
