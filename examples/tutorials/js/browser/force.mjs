// Moving points (docs/tutorials/moving-points.md#smooth-transitions): the labels of a
// running d3-force layout, re-solved every 4th tick, warm-started, and drawn with smooth
// transitions; once the layout is at rest, a last solve with a lower stability weight.
// Checked by ../browser-checks.mjs.
import {
  forceCenter, forceLink, forceManyBody, forceSimulation,
} from "d3-force";
import { place } from "@label-anything/core";
import { LabelMotion, renderLabels } from "@label-anything/extras";

export function forceLabels(svg, nodes, links, width, height) {
  const group = svg.appendChild(document.createElementNS("http://www.w3.org/2000/svg", "g"));
  const font = { family: "Noto Sans, sans-serif", size: 12, weight: 400 };   // what the engine measured
  const problem = (warmStart) => ({
    canvas: { width, height },
    preset: "graph",
    items: nodes.map((n) => ({
      id: n.id,
      anchor: { type: "point", x: n.x, y: n.y, mark: { shape: "circle", r: 6 } },
      label: { type: "text", text: n.id },
    })),
    solver: { time_budget_ms: 10 },
    warm_start: warmStart,
  });
  const simulation = forceSimulation(nodes)
    .force("link", forceLink(links).id((d) => d.id).distance(50))
    .force("charge", forceManyBody().strength(-150))
    .force("center", forceCenter(width / 2, height / 2));

  // --8<-- [start:force-motion]
  const motion = new LabelMotion();
  let result, ticks = 0;

  function solve(stability) {
    result = place({ ...problem(result), weights: { stability } });
    motion.target(result);
  }

  function draw() {
    const points = new Map(nodes.map((n) => [n.id, [n.x, n.y]]));
    const { result: labels, opacity, leaderOpacity } = motion.frame(points);
    // group: an SVG <g>; font: the family, size and weight of the labels
    renderLabels(group, labels, { font, opacity, leaderOpacity });
  }

  function settle() {
    solve(0.3);
    motion.settle();
    (function animate() {
      draw();
      if (motion.moving) requestAnimationFrame(animate);
    })();
  }

  simulation.on("tick", () => {
    if (ticks++ % 4 === 0) solve(1);
    draw();
  }).on("end", settle);
  // --8<-- [end:force-motion]
  return { sim: simulation, motion, settle, result: () => result };
}
