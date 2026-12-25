// Cytoscape.js (docs/tutorials/node-link.md): Cytoscape keeps drawing its node and edge
// labels; Label Anything decides where. Checked by ../browser-checks.mjs (headless Cytoscape).
// --8<-- [start:cytoscape]
import { labelCytoscape } from "@label-anything/extras/cytoscape";

// cy: a Cytoscape instance
export function labelNodes(cy) {
  return labelCytoscape(cy, {
    priority: (node) => node.degree(),    // hubs first
    avoidEdges: true,                     // edges are soft obstacles
  });
}
// --8<-- [end:cytoscape]
