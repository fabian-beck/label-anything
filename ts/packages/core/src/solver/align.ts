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
import { EPS, P, Rect, dirOf } from "../geom/index.js";
import { attachLabel, distantDirs, keepsToPositions, leaderStart, ringStart } from "../leaders.js";
import { cmpF64, len2d, maxf, minf } from "../math.js";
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

/** The label box tried (see {@link attachLabel}). */
const BOX = new Float64Array(4);

/**
 * A leader as its neighbours see it: direction, length, and the label edge it ends on, left
 * (-1) or right (1), with its x (0: the middle of a top or bottom edge); on a round label,
 * the edge of the half it ends on.
 */
interface Ray {
  dx: number;
  dy: number;
  len: number;
  side: number;
  x: number;
}

/**
 * The ray of a leader of length `len` from `a` to `(bx, by)` at the label `[x0, y0, x1, y1]`,
 * into `r`.
 */
function setRay(
  r: Ray,
  a: P,
  bx: number,
  by: number,
  len: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): void {
  const dx = bx - a.x;
  const dy = by - a.y;
  const l = len2d(dx, dy);
  r.dx = l > 0 ? dx / l : 0;
  r.dy = l > 0 ? dy / l : 0;
  r.len = len;
  const m = (x0 + x1) * 0.5;
  const round = bx >= x0 + EPS && bx <= x1 - EPS && by >= y0 + EPS && by <= y1 - EPS;
  if (Math.abs(bx - x0) <= EPS || (round && bx < m - EPS)) r.side = -1;
  else r.side = Math.abs(bx - x1) <= EPS || (round && bx > m + EPS) ? 1 : 0;
  r.x = r.side < 0 ? x0 : x1;
}

function rayOf(l: Leader, r: Rect): Ray {
  const ray = { dx: 0, dy: 0, len: 0, side: 0, x: 0 };
  setRay(ray, l.pts[0]!, l.port.x, l.port.y, l.len, r.x0, r.y0, r.x1, r.y1);
  return ray;
}

/** What a leader and its neighbours `near` lack in common. */
function disorder(a: Ray, near: readonly Ray[], em: number): number {
  let sum = 0;
  for (let k = 0; k < near.length; k++) {
    const b = near[k]!;
    const turn = minf(2 * (1 - (a.dx * b.dx + a.dy * b.dy)), 1);
    const q = (a.len - b.len) / (a.len + b.len);
    const aligned = a.side !== 0 && a.side === b.side && Math.abs(a.x - b.x) <= 0.05 * em;
    sum += TURN * turn + LENGTH * minf(8 * q * q, 1) + (aligned ? 0 : LINE);
  }
  return sum;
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
  const v = s.variants[i]![was.variant]!;
  // no farther than distant labels go, or than this one is
  const least = len.minDistance;
  const most = minf(maxf(len.maxDistance, ray.len), len.leaderMax);
  let limit = was.cost + s.dynamicCost(i, id) + disorder(ray, near, em) - 1e-6;
  // what every place tried here costs besides its leader: its position and its variant
  const fixed = maxf(w.position + w.shape * v.penalty, 0) - 1e-9;
  let best: Cand | null = null;
  const p = item.shape.reference();
  const style = model.leaders.style;
  for (const u of dirs) {
    if (!keepsToPositions(item, u.x, u.y)) continue;
    const start = leaderStart(model, item, p.add(u));
    const from = ringStart(model, item, u);
    // (a leader ends inside the edges of the box of a round label)
    attachLabel(0, 0, u, v, model.leaders.port, BOX);
    const edge = u.x > 0 ? BOX[0]! : BOX[2]!;
    // evenly spaced distances, then those that bring its edge to a neighbour's line
    for (let k = 0; k <= STEPS + near.length; k++) {
      let run: number;
      if (k <= STEPS) run = least + ((most - least) * k) / STEPS;
      else {
        const o = near[k - STEPS - 1]!;
        if (o.side !== (u.x > 0 ? -1 : 1)) continue;
        run = (o.x - edge - from.x) / u.x;
      }
      if (!(run > 0 && run >= least && run >= len.leaderMin && run <= most + 1e-9)) continue;
      const px = from.x + u.x * run;
      const py = from.y + u.y * run;
      // the least the label costs there, whatever is around, without the disorder and with it
      const length = len2d(start.x - px, start.y - py);
      const lead = w.leader + (w.leaderLength * length) / em;
      if (length > len.leaderMax + 1e-9 || lead >= limit || lead + fixed >= limit) continue;
      attachLabel(px, py, u, v, model.leaders.port, BOX);
      const x0 = BOX[0]!;
      const y0 = BOX[1]!;
      const x1 = BOX[2]!;
      const y1 = BOX[3]!;
      // (area.containsRect)
      if (!(x0 >= area.x0 - EPS && x1 <= area.x1 + EPS && y0 >= area.y0 - EPS && y1 <= area.y1 + EPS)) continue;
      setRay(ray, start, px, py, length, x0, y0, x1, y1);
      const extra = disorder(ray, near, em);
      if (lead + extra >= limit || lead + fixed + extra >= limit) continue;
      const box = new Rect(x0, y0, x1, y1);
      if (s.state.boxTaken(i, box, s.cands, s.obs.dynamic)) continue;
      const c = new Cand(i, was.variant, was.level, Kind.Distant, SIDE_DISTANT, 8, box);
      c.leaders.push(new Leader([start, new P(px, py)], style));
      c.setVariantShape(v);
      if (!s.state.isFree(c, s.cands, s.obs, i)) continue;
      s.evaluator.evalUsable(c, v);
      if (!c.feasible || c.cost + extra >= limit) continue;
      const total = c.cost + (s.state.dynamicCost(c, s.cands, s.obs, i) + s.state.coverCost(c)) + extra;
      if (total < limit) {
        limit = total;
        best = c;
      }
    }
  }
  return best;
}
