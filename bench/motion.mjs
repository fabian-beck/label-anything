// The labels of a sequence as an app draws them: LabelMotion (@label-anything/extras) between the solves, with the
// clock of the sequence instead of the browser's. Called by bench/motion.py; needs `npm ci && npm run build`.
//
//   node bench/motion.mjs < in.json > out.json
//
// in:  { duration, fps, cycles, solves: [{ t, result }], anchors: { id: [[x, y], ...] } }, times in ms, `solves` by
//      time, `anchors` where every item is at every drawn frame (round(duration / 1000 * fps) + 1 of them)
// out: a list per drawn frame of the last cycle, of its visible labels: { id, box: [x, y], text, opacity, leader:
//      points or null, line: the leader's opacity }
import { readFileSync } from "node:fs";
import { LabelMotion } from "../bindings/js-extras/dist/motion.js";

const { duration, fps, cycles, solves, anchors } = JSON.parse(readFileSync(0, "utf8"));
const n = Math.round((duration / 1000) * fps);
const motion = new LabelMotion();
const ids = Object.keys(anchors);
let out;
for (let c = 0; c < cycles; c++) {
  out = [];
  let next = 0;
  for (let i = 0; i <= n; i++) {
    const t = (i * duration) / n;
    // the last moment of a cycle is the first of the next one, which solves the first frame again
    for (; next < solves.length && solves[next].t <= t + 1e-6; next++) {
      motion.target(solves[next].result, undefined, c * duration + solves[next].t);
    }
    const f = motion.frame(new Map(ids.map((id) => [id, anchors[id][i]])), c * duration + t);
    out.push(f.result.placements.map((p) => {
      const opacity = f.opacity.get(p.id) ?? 1;
      return { id: p.id, box: [p.box.x, p.box.y], text: p.text, opacity, leader: p.leader?.points ?? null,
               line: f.leaderOpacity.get(p.id) ?? opacity };
    }));
  }
}
process.stdout.write(JSON.stringify(out));
