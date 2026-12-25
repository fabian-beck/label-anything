// Moving points (docs/tutorials/moving-points.md): label a d3-force
// layout while it runs, re-solving every few ticks warm-started from the previous result,
// and measure how much the labels move compared with solving every frame from scratch.
import assert from "node:assert/strict";

import {
  forceCenter, forceLink, forceManyBody, forceSimulation,
} from "d3-force";
import { place } from "@label-anything/core";

const names = ["core", "api", "db", "cache", "auth", "web", "mobile", "admin", "queue", "worker",
  "search", "index", "metrics", "logs", "billing", "mail", "cdn", "dns"];
const edges = [["core", "api"], ["core", "db"], ["core", "cache"], ["core", "auth"], ["core", "queue"],
  ["api", "web"], ["api", "mobile"], ["api", "auth"], ["auth", "admin"], ["queue", "worker"],
  ["worker", "db"], ["db", "search"], ["search", "index"], ["cache", "metrics"], ["worker", "metrics"],
  ["core", "logs"], ["api", "logs"], ["billing", "core"], ["billing", "mail"], ["web", "cdn"], ["cdn", "dns"]];
const nodes = names.map((id) => ({ id }));
const links = edges.map(([source, target]) => ({ source, target }));
const width = 640, height = 420;

const simulation = forceSimulation(nodes)
  .force("link", forceLink(links).id((d) => d.id).distance(50))
  .force("charge", forceManyBody().strength(-150))
  .force("center", forceCenter(width / 2, height / 2))
  .stop();                               // ticked by hand below

// --8<-- [start:force]
// nodes, links: as d3-force updates them
function problem(warmStart) {
  return {
    canvas: { width, height },
    preset: "graph",
    defaults: { mark: { shape: "circle", r: 6 } },
    items: nodes.map((n) => ({
      id: n.id,
      anchor: { type: "point", x: n.x, y: n.y },
      label: { type: "text", text: n.id },
    })),
    obstacles: {
      vector: [{ class: "lines", width: 1, polylines: links.map((l) => [
        [l.source.x, l.source.y], [l.target.x, l.target.y],
      ]) }],
    },
    solver: { time_budget_ms: 10 },    // keeps each solve short
    warm_start: warmStart,
  };
}

let result, ticks = 0;
simulation.on("tick", () => {
  if (ticks++ % 4 === 0) result = place(problem(result));
  // draw the nodes, the links and result.placements
});
// --8<-- [end:force]

// the simulation, ticked by hand (d3 calls "tick" listeners only when its timer runs)
const frames = [];
for (let tick = 0; tick < 120; tick++) {
  simulation.tick();
  simulation.on("tick")();
  if (tick % 4 === 0) frames.push({ pos: new Map(nodes.map((n) => [n.id, [n.x, n.y]])), result });
}

// the same frames solved from scratch
const cold = frames.map((f) => {
  for (const n of nodes) [n.x, n.y] = f.pos.get(n.id);
  return { pos: f.pos, result: place(problem(undefined)) };
});

/** Mean change of the label offsets (box center − node) between consecutive frames, px. */
function movement(fs) {
  const d = [];
  for (let k = 1; k < fs.length; k++) {
    const off = (f) => new Map(f.result.placements.filter((p) => p.placed).map((p) => {
      const [x, y] = f.pos.get(p.id);
      return [p.id, [p.box.x + p.box.w / 2 - x, p.box.y + p.box.h / 2 - y]];
    }));
    const a = off(fs[k - 1]), b = off(fs[k]);
    for (const [id, [ax, ay]] of a) if (b.has(id)) d.push(Math.hypot(b.get(id)[0] - ax, b.get(id)[1] - ay));
  }
  return d.reduce((s, x) => s + x, 0) / d.length;
}
const warmMove = movement(frames), coldMove = movement(cold);
console.log(`${frames.length} frames; labels move ${warmMove.toFixed(1)} px per frame warm-started, ${coldMove.toFixed(1)} px from scratch`);
assert.ok(warmMove < coldMove, `${warmMove} < ${coldMove}`);
assert.ok(frames.every((f) => f.result.stats.hard_violations === 0));
assert.ok(frames.slice(1).every((f) => f.result.stats.flicker !== undefined));
assert.ok(frames.every((f) => f.result.placements.every((p) => !p.placed || p.anchor !== undefined)));
console.log("ok");
