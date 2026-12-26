/**
 * Distant candidates with leaders (spec §6.4, §7); port of
 * `rust/crates/la-core/src/leaders.rs`.
 *
 * @module
 */

import { Cand, KEEP_BOX, type KeepFn, Kind, Leader, SIDE_DISTANT, startReach } from "./candidates.js";
import { Evaluator, crowded } from "./cost.js";
import { BasicEnv } from "./env.js";
import { EPS, P, Rect, dirOf, distPointSeg, segCrossProper, segIntersects } from "./geom/index.js";
import type { Shape } from "./geom/shape.js";
import type { Variant } from "./labels.js";
import { cmpF64, len2d, maxf, minf, signEps } from "./math.js";
import { Attach, Effort, type Item, LeaderStyle, type Model, Port, type Pos, posAngularIndex, posDir } from "./model/index.js";
import type { Obstacles } from "./obstacles.js";
import { IdList } from "./spatial.js";

/** Leader start on the item for a leader toward `toward` (boundary + gap, center or tip). */
export function leaderStart(model: Model, item: Item, toward: P): P {
  if (item.bare) return item.shape.reference();
  return startAt(model, item.shape, item.tip, item.len.anchorGap, toward);
}

/** {@link leaderStart} at a mark, `gap` outside it. */
function startAt(model: Model, mark: Shape, tip: boolean, gap: number, toward: P): P {
  LS[0] = toward.x;
  LS[1] = toward.y;
  if (leaderStartIn(model, mark, tip, gap)) return mark.reference();
  return new P(LS[0]!, LS[1]!);
}

/**
 * The leaders of a group's distant label at `rect`: one per member, from its mark straight to
 * the nearest point of the label (spec §7). They follow from the box alone, so that a warm
 * start gives the same.
 */
export function memberLeaders(model: Model, item: Item, v: Variant, rect: Rect): Leader[] {
  return model.groupMembers(item.index).map((mi) => {
    const [, mark, tip] = model.leaderMark(item.index, mi);
    const toward = v.closestPoint(rect, mark.reference());
    const s0 = startAt(model, mark, tip, model.items[mi]!.len.anchorGap, toward);
    const l = new Leader([s0, v.closestPoint(rect, s0)], model.leaders.style);
    l.member = mi;
    return l;
  });
}

/**
 * Where the distance of a distant label in direction `d` is measured from: the mark's
 * boundary, also for a leader that starts inside the mark.
 */
export function ringStart(model: Model, item: Item, d: P): P {
  if (model.startsInside(item)) return item.shape.boundaryPoint(d).add(d.mul(item.len.anchorGap));
  return leaderStart(model, item, item.shape.reference().add(d));
}

/** In/out point of {@link leaderStartIn}: `[x, y]`. */
const LS = new Float64Array(2);

/**
 * {@link startAt} toward the point in {@link LS}, which it replaces by the start (the
 * same operations, without allocating or passing coordinates as arguments). Returns true
 * when the start is the mark's reference point.
 */
function leaderStartIn(model: Model, mark: Shape, tip: boolean, gap: number): boolean {
  const attach = model.leaders.attach;
  const refp = mark.reference();
  if (attach === Attach.Boundary || (attach === Attach.Auto && !tip)) {
    // d = (toward - refp).norm()
    const vx = LS[0]! - refp.x;
    const vy = LS[1]! - refp.y;
    const l = len2d(vx, vy);
    const dx = l > 0 ? vx / l : 0;
    const dy = l > 0 ? vy / l : 0;
    if (dx * dx + dy * dy !== 0) {
      // boundary_point(d) + d * anchor_gap
      LS[0] = dx;
      LS[1] = dy;
      mark.boundaryPointIn(LS);
      LS[0] = LS[0]! + dx * gap;
      LS[1] = LS[1]! + dy * gap;
      return false;
    }
  }
  return referenceIn(mark);
}

/** The reference point of a mark as the start in {@link LS}. */
function referenceIn(mark: Shape): true {
  const refp = mark.reference();
  LS[0] = refp.x;
  LS[1] = refp.y;
  return true;
}

/**
 * Stubs (spec §6.9): what an adjacent or slider candidate needs to decide whether it stands
 * farther out with a stub.
 */
export class Stubs {
  private readonly buf = new IdList();
  private readonly ev: Evaluator;

  constructor(
    readonly model: Model,
    readonly obs: Obstacles,
  ) {
    this.ev = new Evaluator(model, obs, new BasicEnv());
  }

  /** The stubs of a solve, when `placement.stubs` is `auto`. */
  static of(model: Model, obs: Obstacles): Stubs | null {
    return model.placement.stubs ? new Stubs(model, obs) : null;
  }

  /** Whether the label box `r` of `item` is ambiguous ({@link crowded}). */
  ambiguous(item: Item, r: Rect): boolean {
    return crowded(this.model, this.obs, item, r, this.buf);
  }

  /**
   * The candidate `c` of variant `v` with its stub, when the stub meets a side of the label
   * squarely and the candidate is statically feasible (spec §6.9); null otherwise.
   */
  stubbed(item: Item, v: Variant, c: Cand): Cand | null {
    const l = stubLeader(item, c.rect);
    if (l === null) return null;
    c.leaders.push(l);
    c.setVariantShape(v);
    this.ev.evalUsable(c, v);
    // evaluated again with the item's other candidates
    c.evaluated = false;
    return c.feasible ? c : null;
  }
}

/**
 * The stub of an item's label box `r` (spec §6.9): horizontal or vertical, from the mark
 * (`anchor_gap` outside its boundary, or the tip of an icon mark) to the box side facing it,
 * which it meets at a right angle: a left or right side in its middle (the box centered on
 * the mark's reference point vertically), a top or bottom side within its middle half. Null
 * when the box is not beside, above or below the mark's reference point in that way, or the
 * mark not in its direction.
 */
export function stubLeader(item: Item, r: Rect): Leader | null {
  const refp = item.shape.reference();
  const m = r.center();
  const beside = Math.abs(refp.y - m.y) <= EPS;
  const over = Math.abs(refp.x - m.x) <= 0.25 * r.w();
  let port: P;
  let d: P;
  if (beside && refp.x < r.x0) {
    port = new P(r.x0, refp.y);
    d = new P(1, 0);
  } else if (beside && refp.x > r.x1) {
    port = new P(r.x1, refp.y);
    d = new P(-1, 0);
  } else if (over && refp.y < r.y0) {
    port = new P(refp.x, r.y0);
    d = new P(0, 1);
  } else if (over && refp.y > r.y1) {
    port = new P(refp.x, r.y1);
    d = new P(0, -1);
  } else {
    return null;
  }
  const start = item.tip ? refp : item.shape.boundaryPoint(d).add(d.mul(item.len.anchorGap));
  if (Math.abs(start.sub(refp).cross(d)) > EPS) return null;
  const l = new Leader([start, port], LeaderStyle.Straight);
  l.stub = true;
  return l;
}

/** Output of {@link attachCenter}: the label center `[x, y]`. */
const AC = new Float64Array(2);

/**
 * Center of a label of variant `v` placed so that its port side faces direction `(dx, dy)`
 * at `(tx, ty)` (Rust `attach_label`; the port is `t` itself), into {@link AC}.
 */
function attachCenter(tx: number, ty: number, dx: number, dy: number, v: Variant, port: Port): void {
  if (port === Port.SideCenter || port === Port.Baseline) {
    if (Math.abs(dx) >= Math.abs(dy) * 0.999) {
      AC[0] = tx + signEps(dx, 1e-9) * (v.w * 0.5);
      AC[1] = ty;
    } else {
      AC[0] = tx;
      AC[1] = ty + signEps(dy, 1e-9) * (v.h * 0.5);
    }
    return;
  }
  v.fromPort(dx, dy, AC);
  AC[0] = tx + AC[0]!;
  AC[1] = ty + AC[1]!;
}

/** The box `[x0, y0, x1, y1]` of {@link attachCenter} for a leader that ends at `(tx, ty)` in direction `d`. */
export function attachLabel(tx: number, ty: number, d: P, v: Variant, port: Port, out: Float64Array): void {
  attachCenter(tx, ty, d.x, d.y, v, port);
  const hw = v.w * 0.5;
  const hh = v.h * 0.5;
  out[0] = AC[0]! - hw;
  out[1] = AC[1]! - hh;
  out[2] = AC[0]! + hw;
  out[3] = AC[1]! + hh;
}

/**
 * The box (width `w`, height `h`) of a label whose leader ends at `(tx, ty)` on its
 * `baseline` port: on the side edge facing the leader (the left edge when the label lies
 * to the right of the anchor, `dx >= 0`), at the height `u` of the underline (from the
 * box top). Mirrors `attach_baseline`.
 */
function attachBaseline(tx: number, ty: number, dx: number, w: number, h: number, u: number): Rect {
  const x0 = dx >= 0 ? tx : tx - w;
  return new Rect(x0, ty - u, x0 + w, ty - u + h);
}

/**
 * Height of the underline of the `baseline` port below the box top: below the first
 * line's baseline, halfway into its descent (at most 0.25 em). Mirrors `underline_offset`.
 */
export function underlineOffset(t: { baselines: ArrayLike<number> }, h: number, em: number): number {
  return t.baselines[0]! + minf(h - t.baselines[0]!, em * 0.25) * 0.5;
}

/**
 * cos 22.5° (half the angle between neighbouring fixed positions), less a tolerance so
 * that a ray on the boundary of two octants belongs to both.
 */
const COS_HALF_OCTANT = 0.9238795325112867 - 1e-9;

/**
 * Whether a distant label in direction `v` from its item keeps to the item's positions:
 * an explicit `position_order` with fewer than the 8 fixed positions allows only the
 * directions within 22.5° of a listed position's direction (spec §6.4), so that labels
 * restricted to the right of line ends do not move left over the lines.
 */
export function keepsToPositions(item: Item, vx: number, vy: number): boolean {
  if (item.positions.length >= 8) return true;
  const n = len2d(vx, vy);
  if (n === 0) return true;
  for (const p of item.positions) {
    const u = posDir(p);
    if (vx * u.x + vy * u.y >= COS_HALF_OCTANT * n * u.len()) return true;
  }
  return false;
}

/** Unit directions (`dirOf`) of the 8 fixed positions by angular index. */
export const POS_DIRS: readonly P[] = [0, 1, 2, 3, 4, 5, 6, 7].map((k) => dirOf(45 * k));

/**
 * The allowed position of an item that the direction `d` from its mark points to most
 * closely, with its rank.
 */
export function nearestPosition(item: Item, d: P): [Pos, number] | null {
  const len = Math.sqrt(d.len2());
  let best = 0;
  let pos: Pos | null = null;
  let at = 0;
  for (let rank = 0; rank < item.positions.length; rank++) {
    const p = item.positions[rank]!;
    const pd = POS_DIRS[posAngularIndex(p)]!;
    const dot = len > 0 ? (pd.x * d.x + pd.y * d.y) / len : 0;
    if (pos === null || dot > best) {
      best = dot;
      pos = p;
      at = rank;
    }
  }
  return pos === null ? null : [pos, at];
}

/**
 * Leader directions of distant candidates with their unit vectors (computed once per
 * solve; the trigonometry is the expensive part of candidate generation).
 */
export function distantDirs(model: Model): [number, P][] {
  return directions(model).map((t) => [t, dirOf(t)]);
}

/** The rings of distant candidates from `min_distance` to `max_distance` (spec §6.4). */
const RINGS = 4;

/** Evenly spaced directions of `straight` and `curved` leaders (spec §6.4). */
function directionCount(model: Model): number {
  return model.solver.effort === Effort.High ? 32 : 16;
}

/**
 * The directions of the refined search (spec §6.4): halfway between those of the first
 * one. None at an aggressiveness below `high`, and for the leader styles whose directions
 * are given (`angles`, `elbow`, `orthogonal`).
 */
export function refinedDirs(model: Model): [number, P][] {
  const style = model.leaders.style;
  if (!model.placement.refine || (style !== LeaderStyle.Straight && style !== LeaderStyle.Curved)) return [];
  const n = directionCount(model);
  const out: [number, P][] = [];
  for (let k = 0; k < n; k++) {
    const t = (360 * (k + 0.5)) / n;
    out.push([t, dirOf(t)]);
  }
  return out;
}

function directions(model: Model): number[] {
  const out: number[] = [];
  switch (model.leaders.style) {
    case LeaderStyle.Angles:
    case LeaderStyle.Elbow:
      if (model.leaders.angles.length > 0) return model.leaders.angles.slice();
      for (let k = 0; k < 8; k++) out.push(45 * k);
      return out;
    case LeaderStyle.Orthogonal:
      for (let k = 0; k < 8; k++) out.push(45 * k);
      return out;
    default: {
      const n = directionCount(model);
      for (let k = 0; k < n; k++) out.push((360 * k) / n);
      return out;
    }
  }
}

/**
 * Distant candidates of one variant. Label boxes for which `keep(vi, box)` is false are
 * skipped before their leaders are built. `seeds`: whether the free-space seeds are further
 * positions, where the solve uses them (not in the fallback search). With `far` (the
 * ladder's `distant:f` step), half as many rings lie beyond `max_distance`, up
 * to `f` times it.
 */
export function distant(
  model: Model,
  obs: Obstacles,
  item: Item,
  vi: number,
  v: Variant,
  dirs: readonly [number, P][],
  seeds: boolean,
  far: number | null,
  keep: KeepFn,
  out: Cand[],
): void {
  const hw = v.w * 0.5;
  const hh = v.h * 0.5;
  const em = item.em();
  const len = item.len;
  // `distant:f`: half as many rings beyond `max_distance`
  const n = far !== null ? RINGS / 2 : RINGS;
  const style = model.leaders.style;
  const port = model.leaders.port;
  const it = item.index;
  const kb = KEEP_BOX;
  // baseline port (straight, angles and elbow leaders, and free-space seeds): the leader
  // ends on the box's side edge at the height of an underline below the first text
  // line, which continues it to the far end of that line (spec §7)
  const under = port === Port.Baseline && v.text !== null ? underlineOffset(v.text, v.h, em) : null;
  const push = (rect: Rect, pts: P[], ring: number, underline: boolean): void => {
    const l = new Leader(pts, style);
    if (l.len < len.leaderMin || l.len > len.leaderMax + 1e-9) return;
    const t = v.text;
    if (underline && t !== null) {
      const p = l.port;
      const x0 = rect.x0 + t.xOffsets[0]!;
      const far = p.x <= rect.center().x ? x0 + t.widths[0]! : x0;
      l.underline = [p, new P(far, p.y)];
    }
    const c = new Cand(it, vi, v.level, Kind.Distant, SIDE_DISTANT, 8 + ring * 0.5, rect);
    c.leaders = memberLeaders(model, item, v, rect);
    if (c.leaders.length === 0) c.leaders = [l];
    out.push(c);
  };
  const ref = item.shape.reference();
  for (let di = 0; di < dirs.length; di++) {
    const d = dirs[di]![1];
    const dx = d.x;
    const dy = d.y;
    if (!keepsToPositions(item, dx, dy)) continue;
    // start = leader_start(item.shape.reference() + d), as scalars; the point itself is
    // only built for kept candidates
    LS[0] = ref.x + dx;
    LS[1] = ref.y + dy;
    const startAtRef = item.bare ? referenceIn(item.shape) : leaderStartIn(model, item.shape, item.tip, len.anchorGap);
    const sx0 = LS[0]!;
    const sy0 = LS[1]!;
    const from = model.startsInside(item) ? ringStart(model, item, d) : null;
    const fx = from === null ? sx0 : from.x;
    const fy = from === null ? sy0 : from.y;
    let start: P | null = null;
    for (let j = 0; j < n; j++) {
      const r =
        far !== null
          ? // `distant:f`: the rings evenly spaced beyond `max_distance` to f times it
            len.maxDistance + ((far - 1) * len.maxDistance * (j + 1)) / n
          : len.minDistance + ((len.maxDistance - len.minDistance) * j) / (RINGS - 1);
      if (r <= 0) continue;
      // the outer rings rank after the inner ones
      const k = far !== null ? RINGS + j : j;
      // t = ring_start(d) + d * r
      const tx = fx + dx * r;
      const ty = fy + dy * r;
      switch (style) {
        case LeaderStyle.Elbow: {
          const run = 0.75 * em;
          const sx = dx >= 0 ? 1 : -1;
          const px = tx + sx * run;
          const cx = px + sx * hw;
          const rect = under !== null ? attachBaseline(px, ty, dx, v.w, v.h, under) : null;
          if (rect !== null) {
            kb[0] = rect.x0;
            kb[1] = rect.y0;
            kb[2] = rect.x1;
            kb[3] = rect.y1;
          } else {
            kb[0] = cx - hw;
            kb[1] = ty - hh;
            kb[2] = cx + hw;
            kb[3] = ty + hh;
          }
          if (keep(vi)) {
            start ??= startAtRef ? ref : new P(sx0, sy0);
            push(
              rect ?? new Rect(cx - hw, ty - hh, cx + hw, ty + hh),
              [start, new P(tx, ty), new P(px, ty)],
              k,
              rect !== null,
            );
          }
          break;
        }
        case LeaderStyle.Orthogonal: {
          attachCenter(tx, ty, dx, dy, v, Port.SideCenter);
          const cx = AC[0]!;
          const cy = AC[1]!;
          kb[0] = cx - hw;
          kb[1] = cy - hh;
          kb[2] = cx + hw;
          kb[3] = cy + hh;
          if (!keep(vi)) continue;
          start ??= startAtRef ? ref : new P(sx0, sy0);
          const rect = new Rect(cx - hw, cy - hh, cx + hw, cy + hh);
          const portPt = new P(tx, ty);
          if (Math.abs(dx) < 1e-9 || Math.abs(dy) < 1e-9) push(rect, [start, portPt], k, false);
          else {
            // po: vertical then horizontal into the side-center port
            const bend = new P(start.x, portPt.y);
            push(rect, [start, bend, portPt], k, false);
          }
          break;
        }
        case LeaderStyle.Curved: {
          attachCenter(tx, ty, dx, dy, v, port);
          const cx = AC[0]!;
          const cy = AC[1]!;
          kb[0] = cx - hw;
          kb[1] = cy - hh;
          kb[2] = cx + hw;
          kb[3] = cy + hh;
          if (!keep(vi)) continue;
          start ??= startAtRef ? ref : new P(sx0, sy0);
          const rect = new Rect(cx - hw, cy - hh, cx + hw, cy + hh);
          const p0 = v.closestPoint(rect, start);
          const s0 = leaderStart(model, item, p0);
          const portPt = v.closestPoint(rect, s0);
          // straight and two bows; the flattened curve is the collision geometry
          for (const bow of BOWS) {
            const pts = curvePoints(s0, portPt, bow);
            const ctrl = curveControl(s0, portPt, bow);
            const before = out.length;
            push(rect, pts, k, false);
            if (out.length > before) {
              const ls = out[out.length - 1]!.leaders;
              // (the leaders of a group's label are straight)
              if (ls.length === 1) {
                ls[0]!.curve = [s0, ctrl, portPt];
                ls[0]!.bends = 0;
              }
            }
          }
          break;
        }
        default: {
          let x0: number;
          let y0: number;
          let x1: number;
          let y1: number;
          if (under !== null) {
            const b = attachBaseline(tx, ty, dx, v.w, v.h, under);
            x0 = b.x0;
            y0 = b.y0;
            x1 = b.x1;
            y1 = b.y1;
          } else {
            attachCenter(tx, ty, dx, dy, v, port);
            const cx = AC[0]!;
            const cy = AC[1]!;
            x0 = cx - hw;
            y0 = cy - hh;
            x1 = cx + hw;
            y1 = cy + hh;
          }
          kb[0] = x0;
          kb[1] = y0;
          kb[2] = x1;
          kb[3] = y1;
          if (!keep(vi)) continue;
          const rect = new Rect(x0, y0, x1, y1);
          if (style === LeaderStyle.Straight && port === Port.Nearest) {
            const s0 = leaderStart(model, item, v.closestPoint(rect, new P(sx0, sy0)));
            push(rect, [s0, v.closestPoint(rect, s0)], k, false);
          } else {
            start ??= startAtRef ? ref : new P(sx0, sy0);
            push(rect, [start, new P(tx, ty)], k, under !== null);
          }
        }
      }
    }
  }
  // free-space seeds: local maxima of the distance transform near the item (where the
  // solve uses them, spec §4.7)
  if (seeds && obs.freeSpaceSeeds(model) && obs.dt.length > 0) {
    for (const seed of freeSpaceSeeds(obs, item, hh)) {
      kb[0] = seed.x - hw;
      kb[1] = seed.y - hh;
      kb[2] = seed.x + hw;
      kb[3] = seed.y + hh;
      if (!keepsToPositions(item, seed.x - ref.x, seed.y - ref.y) || !keep(vi)) continue;
      if (style === LeaderStyle.Angles || style === LeaderStyle.Elbow) continue; // angle-restricted styles only use their rays
      const rect = Rect.fromCenter(seed, hw, hh);
      const start0 = leaderStart(model, item, seed);
      const baseline = under !== null && style !== LeaderStyle.Orthogonal;
      // baseline: the side edge facing the item, at the underline's height
      const portPt = baseline
        ? new P(start0.x <= seed.x ? rect.x0 : rect.x1, rect.y0 + under)
        : v.closestPoint(rect, start0);
      const start = leaderStart(model, item, portPt);
      let pts: P[];
      if (style === LeaderStyle.Orthogonal) {
        const bend = new P(start.x, portPt.y);
        pts =
          Math.abs(bend.x - portPt.x) < 1e-9 || Math.abs(bend.y - start.y) < 1e-9 ? [start, portPt] : [start, bend, portPt];
      } else pts = [start, portPt];
      push(rect, pts, RINGS, baseline);
    }
  }
}

/** Bows of the curved leader style: straight, then one to each side. */
const BOWS = [0, 0.3, -0.3];

const SEED_IDS = new IdList();

/**
 * The seeds within reach of one item (`dd <= reach`), in seed-index query order, with
 * their clearance, distance and score: what {@link freeSpaceSeeds} computes before its
 * per-variant filter, kept for the item's next calls (one per variant and ladder step).
 */
class NearSeeds {
  item = -1;
  n = 0;
  id = new Int32Array(64);
  v = new Float64Array(64);
  dd = new Float64Array(64);
  score = new Float64Array(64);

  fill(obs: Obstacles, item: Item): void {
    const bb = item.shape.bbox();
    const reach = item.len.maxDistance + maxf(bb.w(), bb.h()) * 0.5;
    const c = item.shape.reference();
    obs.seedIndex.query(Rect.fromCenter(c, reach, reach), SEED_IDS);
    if (this.id.length < SEED_IDS.len) {
      const cap = Math.max(SEED_IDS.len, 2 * this.id.length);
      this.id = new Int32Array(cap);
      this.v = new Float64Array(cap);
      this.dd = new Float64Array(cap);
      this.score = new Float64Array(cap);
    }
    let n = 0;
    for (let q = 0; q < SEED_IDS.len; q++) {
      const id = SEED_IDS.get(q);
      const s = obs.seeds[id]!;
      const v = s[1];
      const dd = s[0].dist(c);
      if (!(dd <= reach)) continue;
      this.id[n] = id;
      this.v[n] = v;
      this.dd[n] = dd;
      this.score[n] = v - 0.01 * dd;
      n++;
    }
    this.n = n;
    this.item = item.index;
  }
}

/** The {@link NearSeeds} of each solve's obstacles (the last item asked for). */
const NEAR_SEEDS = new WeakMap<Obstacles, NearSeeds>();

/**
 * Up to 8 local maxima of the distance transform within `max_distance` of the item whose
 * clearance is at least `hh` (precomputed in `Obstacles.seeds`).
 */
export function freeSpaceSeeds(obs: Obstacles, item: Item, hh: number): P[] {
  let near = NEAR_SEEDS.get(obs);
  if (near === undefined) {
    near = new NearSeeds();
    NEAR_SEEDS.set(obs, near);
  }
  if (near.item !== item.index) near.fill(obs, item);
  // The 8 best by (score descending, row, col): a strict total order, so keeping the
  // best 8 by insertion gives exactly the first 8 of Rust's full sort.
  let n = 0;
  for (let q = 0; q < near.n; q++) {
    // v >= hh && dd <= reach && dd > hh (the cached seeds are within reach)
    if (!(near.v[q]! >= hh && near.dd[q]! > hh)) continue;
    const id = near.id[q]!;
    const s = obs.seeds[id]!;
    const score = near.score[q]!;
    // position of the new seed among the kept ones
    let k = n;
    while (k > 0 && seedBefore(score, s[3], s[2], TOP_SCORE[k - 1]!, obs.seeds[TOP_ID[k - 1]!]!)) k--;
    if (k >= 8) continue;
    const last = n < 8 ? n : 7;
    for (let j = last; j > k; j--) {
      TOP_SCORE[j] = TOP_SCORE[j - 1]!;
      TOP_ID[j] = TOP_ID[j - 1]!;
    }
    TOP_SCORE[k] = score;
    TOP_ID[k] = id;
    if (n < 8) n++;
  }
  const out: P[] = [];
  for (let k = 0; k < n; k++) out.push(obs.seeds[TOP_ID[k]!]![0]);
  return out;
}

const TOP_SCORE = new Float64Array(8);
const TOP_ID = new Int32Array(8);

/** Seed `(score, row, col)` sorts before the kept seed `(s, other)` (Rust's comparator). */
function seedBefore(score: number, row: number, col: number, s: number, other: readonly [P, number, number, number]): boolean {
  // Rust: cmp_f64(b.0, a.0) — higher scores first
  const c = cmpF64(s, score);
  if (c !== 0) return c < 0;
  if (row !== other[3]) return row < other[3];
  return col < other[2];
}

/** Control point of a quadratic leader bowed by `bow × length` to the left of `a → b`. */
export function curveControl(a: P, b: P, bow: number): P {
  const m = a.lerp(b, 0.5);
  const d = b.sub(a);
  return m.add(new P(-d.y, d.x).mul(bow));
}

/** Flattened quadratic Bézier (8 segments; straight when `bow` is 0). */
export function curvePoints(a: P, b: P, bow: number): P[] {
  if (bow === 0) return [a, b];
  const c = curveControl(a, b, bow);
  const out: P[] = [];
  for (let k = 0; k <= 8; k++) {
    const t = k / 8;
    const u = 1 - t;
    out.push(new P(u * u * a.x + 2 * u * t * c.x + t * t * b.x, u * u * a.y + 2 * u * t * c.y + t * t * b.y));
  }
  return out;
}

/** Distant leaders that start close together differ in direction by at least this many degrees (spec §7). */
export const MIN_ANGLE = 10;

/** Spacing rules between the leaders of two items (spec §7). */
export interface Spacing {
  /** The larger clearance of the two items (`ItemLengths.clearance`). */
  clr: number;
  /** Distant leaders starting closer than this (the larger font size) must diverge. */
  near: number;
  /** Cosine of {@link MIN_ANGLE}. */
  cosMin: number;
  /** The space two labels keep: the larger of the two items' label gaps (spacing, at least margin). */
  gap: number;
  /** The {@link roots} of the leaders of every item. */
  roots: readonly (readonly [Root, Root])[];
}

function rootOf(sp: Spacing, c: Cand, l: Leader): Root {
  return l.member === null ? sp.roots[c.item]![0] : sp.roots[l.member]![1];
}

/**
 * Where a leader leads from: the reference point of its mark, and how far outside the mark it
 * starts (`leaders.anchor_gap`), unless it starts at that point.
 */
export interface Root {
  at: P;
  gap: number;
}

/**
 * The roots of the leaders of item `i`: of its own ones, and of the one that the label of its
 * group has to it.
 */
export function roots(model: Model, i: number): readonly [Root, Root] {
  const gap = model.items[i]!.len.anchorGap;
  return [
    { at: model.leaderMark(i, null)[1].reference(), gap },
    { at: model.leaderMark(i, i)[1].reference(), gap },
  ];
}

/** Whether leader `l` passes between leader `a`, with the root `ra`, and its mark. */
function cutsOff(l: Leader, a: Leader, ra: Root): boolean {
  const s = a.pts[0]!;
  const e = s.add(ra.at.sub(s).norm().mul(ra.gap));
  const n = l.segCount();
  for (let k = 0; k < n; k++) if (segCrossProper(s, e, l.segA(k), l.segB(k))) return true;
  return false;
}

/**
 * Whether the leaders `a` and `b` with the roots `ra` and `rb` cross: a segment of one
 * intersects a segment of the other, or passes between the other and its mark.
 */
function crossing(a: Leader, b: Leader, ra: Root, rb: Root): boolean {
  const na = a.segCount();
  const nb = b.segCount();
  for (let i = 0; i < na; i++) {
    const p = a.segA(i);
    const q = a.segB(i);
    for (let k = 0; k < nb; k++) if (segIntersects(p, q, b.segA(k), b.segB(k))) return true;
  }
  return cutsOff(b, a, ra) || cutsOff(a, b, rb);
}

/**
 * Whether two leaders of different labels conflict when `avoid.leader.leaders` is hard
 * (spec §7): they cross, or come closer than `clr` anywhere except where both start, at most
 * `near` apart (leaders of neighbouring marks start close together).
 */
export function leadersConflict(a: Leader, b: Leader, ra: Root, rb: Root, clr: number, near: number): boolean {
  // a's box grown by the largest distance that counts touches b's
  const g = maxf(clr, maxf(ra.gap, rb.gap));
  const ab = a.bbox();
  const bb = b.bbox();
  if (!(ab.x0 - g <= bb.x1 && bb.x0 <= ab.x1 + g && ab.y0 - g <= bb.y1 && bb.y0 <= ab.y1 + g)) return false;
  return crossing(a, b, ra, rb) || (clr > 0 && (vertexNear(a, b, clr, near) || vertexNear(b, a, clr, near)));
}

/** Whether a leader of `a` crosses one of `b`, whatever the policy on crossings. */
export function leadersCross(a: Cand, b: Cand, sp: Spacing): boolean {
  return a.leaders.some((la) => b.leaders.some((lb) => crossing(la, lb, rootOf(sp, a, la), rootOf(sp, b, lb))));
}

/**
 * A vertex of `a` closer than `clr` to `b`, except `a`'s start when `b` starts within `near`
 * of it (leaders of neighbouring marks start close together; if they stay close, their
 * other vertices come close too). Leaders that do not intersect are closest at a vertex of
 * one of them.
 */
function vertexNear(a: Leader, b: Leader, clr: number, near: number): boolean {
  if (b.pts.length === 0) return false;
  const b0 = b.pts[0]!;
  const nb = b.segCount();
  const nv = a.pts.length + (a.underline !== null ? 2 : 0);
  for (let k = 0; k < nv; k++) {
    const p = k < a.pts.length ? a.pts[k]! : a.underline![k - a.pts.length]!;
    let d = Infinity;
    for (let s = 0; s < nb; s++) d = minf(d, distPointSeg(p, b.segA(s), b.segB(s)));
    if (d < clr - EPS && !(k === 0 && p.dist(b0) <= near)) return true;
  }
  return false;
}

/**
 * Whether two leaders start closer than `near` and leave in directions less than
 * {@link MIN_ANGLE} apart (`cosMin` its cosine).
 */
export function leadersParallel(a: Leader, b: Leader, near: number, cosMin: number): boolean {
  if (a.pts.length < 2 || b.pts.length < 2) return false;
  const a0 = a.pts[0]!;
  const b0 = b.pts[0]!;
  if (a0.dist(b0) >= near) return false;
  const u = a.pts[1]!.sub(a0);
  const v = b.pts[1]!.sub(b0);
  const lu = u.len();
  const lv = v.len();
  return lu > EPS && lv > EPS && u.dot(v) > cosMin * lu * lv;
}

/**
 * Hard leader conflict between two candidates of different items: their leaders intersect
 * or come too close, or (both distant) start close together in nearly the same direction.
 */
export function candLeadersConflict(a: Cand, b: Cand, sp: Spacing): boolean {
  const angle = a.kind === Kind.Distant && b.kind === Kind.Distant;
  const near = sp.clr * minf(startReach(a.kind), startReach(b.kind));
  for (const la of a.leaders) {
    for (const lb of b.leaders) {
      if (leadersConflict(la, lb, rootOf(sp, a, la), rootOf(sp, b, lb), sp.clr, near) || (angle && leadersParallel(la, lb, sp.near, sp.cosMin))) return true;
    }
  }
  return false;
}
