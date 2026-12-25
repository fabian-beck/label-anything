// d3 (docs/tutorials/node-link.md): label the links of a graph along their lines. Checked
// by ../browser-checks.mjs.
import { select } from "d3-selection";
import { labelSelection } from "@label-anything/extras/d3";

// nodes: [{ id, x, y }], links: [{ source, target, relation }] with source and target nodes
export function linkLabels(container, nodes, links) {
  const svg = select(container).append("svg").attr("width", 480).attr("height", 320);
  const lines = svg.append("g").attr("stroke", "#999").selectAll("line").data(links).join("line")
    .attr("x1", (d) => d.source.x).attr("y1", (d) => d.source.y)
    .attr("x2", (d) => d.target.x).attr("y2", (d) => d.target.y);
  svg.append("g").selectAll("circle").data(nodes).join("circle")
    .attr("cx", (d) => d.x).attr("cy", (d) => d.y).attr("r", 5);
  // --8<-- [start:links]
  // lines: the d3 selection of the <line> elements
  const result = labelSelection(lines, (d) => d.relation, {
    along: true,
    preset: "graph",
    font: { size: 10 },
  });
  // --8<-- [end:links]
  return result;
}
