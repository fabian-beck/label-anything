/**
 * Leaders in keeping with their neighbours (spec §6.10); port of
 * `rust/crates/la-core/src/solver/align.rs`.
 *
 * The search prices every label on its own, so the leaders of neighbours point anywhere,
 * which makes a picture look chaotic. This last pass moves the labels with leaders once
 * more, now also at the cost of what a leader and those next to it lack in common: the
 * direction, the length, and the line on which their labels begin or end.
 *
 * @module
 */

import { slotArea } from "../boundary.js";
import { Cand, Kind, Leader, SIDE_DISTANT } from "../candidates.js";
import { EPS, P, type Rect, dirOf } from "../geom/index.js";
import { attachLabel, distantDirs, keepsToPositions, leaderStart, ringStart } from "../leaders.js";
import { cmpF64, maxf, minf } from "../math.js";
import { LeaderStyle, Omission, Port } from "../model/index.js";
import { applyUnlessInverting, lowerBound, omitted } from "./fan.js";
import type { Solve } from "./index.js";

/** A leader is compared with those of the nearest anchors within a reach in em. */
const NEIGHBOURS = 3;
const REACH_EM = 10.0;
/**
 * Costs against each of them: of a direction 60° or more apart, of a length more than
 * twice or less than half as long, and of a label edge on another line.
 */
const TURN = 1.5;
const LENGTH = 0.75;
const LINE = 0.75;
/**
 * The places tried for a label: this many directions (`straight` leaders), and steps from
 * the least to the largest distance.
 */
const DIRECTIONS = 32;
const STEPS = 8;
/** Rounds over the labels; after the first, over those with a neighbour that moved. */
const ROUNDS = 3;

/**
 * A leader as its neighbours see it: direction, length, and the label edge it ends on, left
 * or right, with its x (none for the middle of a top or bottom edge); on a round label, the
 * edge of the half it ends on.
 */
interface Ray {
  dir: P;
  len: number;
  edge: { left: boolean; x: number } | null;
}

function rayOf(l: Leader, r: Rect): Ray {
  const { x } = l.port;
  const m = r.center().x;
  const round = r.inflate(-EPS).containsPoint(l.port);
  let edge: Ray["edge"] = null;
  if (Math.abs(x - r.x0) <= EPS || (round && x < m - EPS)) edge = { left: true, x: r.x0 };
  else if (Math.abs(x - r.x1) <= EPS || (round && x > m + EPS)) edge = { left: false, x: r.x1 };
  return { dir: l.port.sub(l.pts[0]!).norm(), len: l.len, edge };
}

/** What two neighbouring leaders lack in common. */
function disorder(a: Ray, b: Ray, em: number): number {
  const turn = minf(2 * (1 - a.dir.dot(b.dir)), 1);
  const q = (a.len - b.len) / (a.len + b.len);
  const aligned =
    a.edge !== null && b.edge !== null && a.edge.left === b.edge.left && Math.abs(a.edge.x - b.edge.x) <= 0.05 * em;
  return TURN * turn + LENGTH * minf(8 * q * q, 1) + (aligned ? 0 : LINE);
}

export function alignPass(s: Solve): void {
  const model = s.model;
  let dirs: P[];
  if (model.leaders.style === LeaderStyle.Straight) {
    dirs = Array.from({ length: DIRECTIONS }, (_, k) => dirOf((360 * k) / DIRECTIONS));
  } else if (model.leaders.style === LeaderStyle.Angles) {
    dirs = distantDirs(model).map((d) => d[1]);
  } else return;
  if (model.leaders.port === Port.Baseline || model.omission === Omission.Prefix || s.cancelled || s.timeGuardHit) return;
  const area = slotArea(model, s.obs);
  if (area === null) return;
  const items = model.items;
  const rays = items.map((it, i): Ray | null => {
    const id = s.state.placed[i]!;
    if (id < 0 || s.pri.setOf[i]! >= 0 || it.extended()) return null;
    const c = s.cands[id]!;
    return c.kind === Kind.Distant && c.leaders.length === 1 && c.turn === null ? rayOf(c.leaders[0]!, c.rect) : null;
  });
  const compared = neighbours(s, rays);
  const order = s.pri.order.filter((i) => compared[i]!.length > 0);
  // (the pass moves labels, so the same items stay without one)
  const out = omitted(s);
  const open = new Array<boolean>(items.length).fill(true);
  for (let round = 0; round < ROUNDS; round++) {
    for (const i of order) {
      if (!open[i]!) continue;
      open[i] = false;
      if (s.pollCancel()) return;
      const near = compared[i]!.map((j) => rays[j]!);
      const c = betterPlace(s, i, near, dirs, area);
      if (c === null) continue;
      if (applyUnlessInverting(s, { cands: [[i, c]], added: [], cost: 0 }, out)) {
        if (s.trace !== null) s.trace.pass("align", "align", [i]);
        rays[i] = rayOf(c.leaders[0]!, c.rect);
        for (const j of compared[i]!) open[j] = true;
      }
    }
  }
}

/**
 * The items each item with a leader is compared with: its nearest ones, and those it is
 * one of the nearest of.
 */
function neighbours(s: Solve, rays: readonly (Ray | null)[]): number[][] {
  const items = s.model.items;
  const at = (i: number): P => items[i]!.anchor;
  const led: number[] = [];
  for (let i = 0; i < items.length; i++) if (rays[i] !== null) led.push(i);
  led.sort((a, b) => cmpF64(at(a).y, at(b).y) || a - b);
  const ys = led.map((i) => at(i).y);
  const out: number[][] = items.map(() => []);
  for (const i of led) {
    const reach = REACH_EM * items[i]!.em();
    const near: [number, number][] = [];
    for (let q = lowerBound(ys, at(i).y - reach); q < led.length && ys[q]! <= at(i).y + reach; q++) {
      const j = led[q]!;
      const d = at(i).dist(at(j));
      if (j !== i && d <= reach) near.push([d, j]);
    }
    near.sort((a, b) => cmpF64(a[0], b[0]) || a[1] - b[1]);
    for (const [, j] of near.slice(0, NEIGHBOURS)) {
      if (!out[i]!.includes(j)) out[i]!.push(j);
      if (!out[j]!.includes(i)) out[j]!.push(i);
    }
  }
  return out;
}

/**
 * The place that lowers the cost of item `i` most, its disorder with the leaders `near` it
 * included: in each direction at evenly spaced distances, and where the edge of its label
 * comes to stand on a neighbour's line.
 */
function betterPlace(s: Solve, i: number, near: readonly Ray[], dirs: readonly P[], area: Rect): Cand | null {
  const model = s.model;
  const item = model.items[i]!;
  const w = model.weights;
  const em = item.em();
  const len = item.len;
  const id = s.state.placed[i]!;
  const was = s.cands[id]!;
  const ray = rayOf(was.leaders[0]!, was.rect);
  const disorderOf = (r: Ray): number => {
    let sum = 0;
    for (const o of near) sum += disorder(r, o, em);
    return sum;
  };
  const v = s.variants[i]![was.variant]!;
  // no farther than distant labels go, or than this one is
  const least = len.minDistance;
  const most = minf(maxf(len.maxDistance, ray.len), len.leaderMax);
  let limit = was.cost + s.dynamicCost(i, id) + disorderOf(ray) - 1e-6;
  let best: Cand | null = null;
  const p = item.shape.reference();
  for (const u of dirs) {
    if (!keepsToPositions(item, u.x, u.y)) continue;
    const start = leaderStart(model, item, p.add(u));
    const from = ringStart(model, item, u);
    const runs: number[] = [];
    for (let k = 0; k <= STEPS; k++) runs.push(least + ((most - least) * k) / STEPS);
    // (a leader ends inside the edges of the box of a round label)
    const r = attachLabel(new P(0, 0), u, v, model.leaders.port);
    for (const { edge } of near) {
      if (edge !== null && edge.left === u.x > 0) runs.push((edge.x - (edge.left ? r.x0 : r.x1) - from.x) / u.x);
    }
    for (const run of runs) {
      if (!(run > 0 && run >= least && run >= len.leaderMin && run <= most + 1e-9)) continue;
      const port = from.add(u.mul(run));
      const rect = attachLabel(port, u, v, model.leaders.port);
      const l = new Leader([start, port], model.leaders.style);
      const extra = disorderOf(rayOf(l, rect));
      // (the least the leader costs, whatever is around)
      if (l.len > len.leaderMax + 1e-9 || w.leader + (w.leaderLength * l.len) / em + extra >= limit) continue;
      if (!area.containsRect(rect)) continue;
      const c = new Cand(i, was.variant, was.level, Kind.Distant, SIDE_DISTANT, 8, rect);
      c.leaders.push(l);
      c.setVariantShape(v);
      if (!s.state.isFree(c, s.cands, s.obs, i)) continue;
      s.evaluator.evalUsable(c, v);
      if (!c.feasible || c.cost + extra >= limit) continue;
      const total = c.cost + s.state.dynamicCost(c, s.cands, s.obs, i) + extra;
      if (total < limit) {
        limit = total;
        best = c;
      }
    }
  }
  return best;
}
