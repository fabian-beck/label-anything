/**
 * Candidate generation (spec §6): adjacent, slider and internal candidates, the places of
 * area and line labels and warm-start candidates (distant and boundary candidates are made in
 * `leaders.ts` / `boundary.ts`); port of `rust/crates/la-core/src/generate.rs`.
 *
 * @module
 */

import { boundaryLeader } from "./boundary.js";
import {
  Cand,
  KEEP_BOX,
  type KeepFn,
  Kind,
  Leader,
  SIDE_BOUNDARY,
  SIDE_DISTANT,
  SIDE_FAN,
  SIDE_INTERNAL,
  type Side,
  isRectShape,
  labelShape,
  turnOf,
} from "./candidates.js";
import { atan2Deg } from "./detmath.js";
import { P, Rect, dirOf, distPointSegXY } from "./geom/index.js";
import { roomRectWithin } from "./geom/polygon.js";
import { Shape, TC, TC_ARGS, touchCenterAt } from "./geom/shape.js";
import type { Variant } from "./labels.js";
import { type Stubs, distantDirs, leaderStart, memberLeaders, stubLeader } from "./leaders.js";
import { clampf, cmpF64, floorFast, len2d, maxf, minf, sinCosDeg } from "./math.js";
import {
  type Area,
  InternalPolicy,
  type Item,
  type Line,
  type Model,
  Models,
  Pos,
  LeaderStyle as LS,
  Port,
  type WarmLeader,
  posAngularIndex,
  posFromAngularIndex,
  remEuclid,
} from "./model/index.js";

/** Whether {@link pushIn} can move a label (concave polygons only). */
function needsPushIn(shape: Shape): boolean {
  if (shape.kind !== "polygon") return false;
  const p = shape.poly;
  return !(p.rings.list.length === 1 && p.rings.list[0]!.length === p.hull.length);
}

/**
 * For concave polygons, labels placed against the convex hull are pushed toward the true
 * shape until they touch it (spec §4.5 rule 1: "a final push-out so the label clears the
 * inflated shape exactly").
 */
export function pushIn(shape: Shape, o: number, c: P, hw: number, hh: number): P {
  if (shape.kind !== "polygon") return c;
  const p = shape.poly;
  if (p.rings.list.length === 1 && p.rings.list[0]!.length === p.hull.length) return c; // convex
  const gap = shape.distRect(Rect.fromCenter(c, hw, hh)) - o;
  if (gap <= 0.25) return c;
  const d = c.sub(shape.reference()).norm();
  if (d.len2() === 0) return c;
  let lo = 0;
  let hi = gap + maxf(hw, hh);
  for (let i = 0; i < 30; i++) {
    const mid = (lo + hi) * 0.5;
    const r = Rect.fromCenter(c.sub(d.mul(mid)), hw, hh);
    if (shape.distRect(r) >= o - 1e-9 && !shape.overlapsRect(r)) lo = mid;
    else hi = mid;
  }
  return c.sub(d.mul(lo));
}

/**
 * The warm-start box of an item as candidates of variant `vi` (whose size must match), so
 * that an unchanged position costs no stability penalty (spec §6.7, §8), the first choice
 * first: with the leader it came with (see {@link warmLeader}); inside its area or along its
 * line; beside its point or on a new leader ({@link warmBeside}).
 */
export function warm(model: Model, item: Item, vi: number, v: Variant, rect: Rect): Cand[] {
  const members = memberLeaders(model, item, v, rect);
  const came = item.ownOnly() ? undefined : model.warmLeaders.get(item.id);
  // (the leaders of a group's label follow from the box, but for the one in a column)
  if (came !== undefined && (members.length === 0 || came.kind === "column")) {
    const c = warmLeader(model, item, vi, v, rect, came);
    if (c !== null) return [c];
  }
  const onLeaders = came?.kind === "members" || came?.kind === "line";
  if (onLeaders && members.length > 0) return some(warmSpread(item, vi, v, rect, members));
  const apart = model.warmApart.has(item.id);
  const out: Cand[] = [];
  if (item.area !== null) out.push(...some(areaWarm(model, item, item.area, vi, v, rect)));
  let along = false;
  if (item.line !== null) {
    out.push(...some(lineWarm(model, item, item.line, vi, v, rect)));
    // pinned after a zoom: at the same place along the line, as the line now runs there
    if (out.length === 0 && !apart && model.warmYield && model.pins(item.index)) {
      out.push(...some(lineReseat(item, item.line, vi, v, rect)));
    }
    // a label that has left its line has no place there, unless it came beside the line's
    // point; one of which nothing is known stays there where the line has no places
    if (out.length === 0 && !apart) {
      const places: Cand[] = [];
      line(item, vi, v, places);
      along = places.length > 0;
    }
  }
  if (((out.length === 0 && !along) || apart) && !item.ownOnly()) {
    out.push(...some(warmBeside(model, item, vi, v, rect, members)));
  }
  return out;
}

const some = (c: Cand | null): Cand[] => (c === null ? [] : [c]);

/**
 * The warm-start box of a group's label that came on leaders, with those from its members,
 * wherever it lies, but no farther from the group than a leader may be long.
 */
function warmSpread(item: Item, vi: number, v: Variant, rect: Rect, members: Leader[]): Cand | null {
  const gap = item.shape.distRect(rect) - item.len.anchorGap;
  return gap > item.len.leaderMax + 1e-9 ? null : led(item, vi, v, rect, members);
}

/** The warm-start box `rect` as a distant candidate with `leaders`. */
function led(item: Item, vi: number, v: Variant, rect: Rect, leaders: Leader[]): Cand {
  const c = new Cand(item.index, vi, v.level, Kind.Distant, SIDE_DISTANT, 8, rect);
  c.leaders = leaders;
  return c;
}

/**
 * The warm-start box of an item as the label of a point: a slider-kind candidate on the side
 * its center points to when it touches the inflated mark (gap ≤ offset + 1 px) or came with a
 * stub, else a distant candidate with a straight leader (straight style, within the leader
 * length limits; for a group those from its `members`).
 */
function warmBeside(model: Model, item: Item, vi: number, v: Variant, rect: Rect, members: Leader[]): Cand | null {
  const it = item.index;
  const came = model.warmLeaders.get(item.id);
  const gap = item.shape.distRect(rect);
  if (gap < -1e-6 || item.shape.overlapsRect(rect)) return null; // on the own mark: internal candidates cover that
  const refp = item.shape.reference();
  // (the stub of a box follows from the box)
  const stub = came?.kind === "stub" && model.placement.stubs ? stubLeader(item, rect) : null;
  if (gap <= item.len.offset + 1 || stub !== null) {
    const d = rect.center().sub(refp);
    if (d.len2() === 0) return null;
    // nearest of the item's allowed positions by direction
    let bestDot = 0;
    let bestPos: Pos | null = null;
    let bestRank = 0;
    for (let rank = 0; rank < item.positions.length; rank++) {
      const p = item.positions[rank]!;
      const pd = POS_DIRS[posAngularIndex(p)]!;
      const dot = (pd.x * d.x + pd.y * d.y) / Math.sqrt(d.len2());
      if (bestPos === null || dot > bestDot) {
        bestDot = dot;
        bestPos = p;
        bestRank = rank;
      }
    }
    if (bestPos === null) return null;
    const c = new Cand(it, vi, v.level, Kind.Slider, bestPos, bestRank + 0.25, rect);
    if (stub !== null) c.leaders.push(stub);
    return c;
  }
  if (model.leaders.style !== LS.Straight && members.length === 0) return null;
  const port0 = v.closestPoint(rect, refp);
  const start = leaderStart(model, item, port0);
  const port = v.closestPoint(rect, start);
  const l = new Leader([start, port], model.leaders.style);
  if (l.len < item.len.leaderMin || l.len > item.len.leaderMax + 1e-9) return null;
  return led(item, vi, v, rect, members.length > 0 ? members : [l]);
}

/** cos 0.5°: the tolerance of a warm-start leader's direction. */
const COS_HALF_DEGREE = 0.9999619230641714;

/**
 * A warm-start box as a candidate with the leader `came` that it came with. A boundary
 * label's leader is that of its column (§6.6). Another one is kept when it still starts
 * where the item's leaders start and ends on the label (both within 0.5 px) and keeps to
 * the length limits and, with the `angles` and `elbow` styles, to the allowed directions
 * (within 0.5°); that of a fan label may be short and take any direction.
 */
function warmLeader(
  model: Model,
  item: Item,
  vi: number,
  v: Variant,
  rect: Rect,
  came: WarmLeader,
): Cand | null {
  if (came.kind === "stub" || came.kind === "members") return null;
  if (came.kind === "column") {
    const { side } = came;
    const m = rect.center();
    const port =
      side === 0
        ? new P(rect.x1, m.y)
        : side === 1
          ? new P(rect.x0, m.y)
          : side === 2
            ? new P(m.x, rect.y1)
            : new P(m.x, rect.y0);
    const c = new Cand(item.index, vi, v.level, Kind.Boundary, SIDE_BOUNDARY, 9, rect);
    c.bside = side;
    const l = boundaryLeader(model, item, v, rect, side, port);
    if (l.len > 0) c.leaders.push(l);
    return c;
  }
  const style = model.leaders.style;
  const { pts, fan } = came;
  const s0 = pts[0]!;
  const port = pts[pts.length - 1]!;
  // (seen from a reference point outside the mark, a start is not in the direction it was
  // made for: that of the port or of the leader)
  const ahead = item.shape.reference().add(pts[1]!.sub(s0));
  if (![s0, port, ahead].some((toward) => s0.dist(leaderStart(model, item, toward)) <= 0.5)) return null;
  const inside = minf(minf(port.x - rect.x0, rect.x1 - port.x), minf(port.y - rect.y0, rect.y1 - port.y));
  const onBox = rect.distPoint(port) <= 0.5 && inside <= 0.5;
  const shape = labelShape(rect, v.shape);
  if (!onBox && !(shape !== null && Math.abs(shape.signedDistance(port)) <= 0.5)) return null;
  if (!fan && (style === LS.Angles || style === LS.Elbow)) {
    const d = pts[1]!.sub(s0).norm();
    if (!distantDirs(model).some(([, u]) => d.dot(u) >= COS_HALF_DEGREE)) return null;
  }
  const l = new Leader(pts.slice(), style);
  if ((!fan && l.len < item.len.leaderMin - 1e-9) || l.len > item.len.leaderMax + 1e-9) return null;
  if (came.curve !== null) {
    l.curve = came.curve;
    l.bends = 0;
  }
  // the `baseline` port's underline, for this variant's text (as `leaders.distant`)
  const t = v.text;
  if (came.underline && model.leaders.port === Port.Baseline && t !== null) {
    const x0 = rect.x0 + t.xOffsets[0]!;
    const far = port.x <= rect.center().x ? x0 + t.widths[0]! : x0;
    l.underline = [port, new P(far, port.y)];
  }
  const c = new Cand(item.index, vi, v.level, fan ? Kind.Fan : Kind.Distant, fan ? SIDE_FAN : SIDE_DISTANT, 8, rect);
  c.leaders.push(l);
  return c;
}

/**
 * Label centers along the slider paths of an item's allowed gaps (the C-space paths of
 * {@link adjacent}, whose curved stretches are followed by their chords between vertices
 * 9° apart), chained into runs of consecutive allowed gaps; a run that goes all around
 * the mark is closed (its last point is its first).
 */
function sliderRuns(item: Item, hw: number, hh: number): P[][] {
  const allowedPos = [false, false, false, false, false, false, false, false];
  for (const p of item.positions) allowedPos[posAngularIndex(p)] = true;
  const allowed = (k: number): boolean => allowedPos[k % 8]! && allowedPos[(k + 1) % 8]!;
  const shape = item.shape;
  const o = item.len.offset;
  // start after a gap that is not allowed, so that no run is split at the start
  let start = 0;
  for (let k = 0; k < 8; k++) {
    if (allowed(k) && !allowed(k + 7)) {
      start = k;
      break;
    }
  }
  const runs: P[][] = [];
  let cur: P[] = [];
  for (let j = 0; j < 8; j++) {
    const k = (start + j) % 8;
    if (!allowed(k)) {
      if (cur.length >= 2) runs.push(cur);
      cur = [];
      continue;
    }
    for (const v of cspacePath(shape, o, hw, hh, k)) {
      if (cur.length > 0 && cur[cur.length - 1]!.dist(v.p) < 1e-9) continue;
      cur.push(v.p);
    }
  }
  if (cur.length >= 2) runs.push(cur);
  return runs;
}

/**
 * The point `s` px (signed) along `run` from the point at parameter `t` of segment `seg`;
 * a closed run wraps around, an open one ends (null past its ends).
 */
function walkRun(run: readonly P[], seg: number, t: number, s: number): P | null {
  const n = run.length;
  const cum = new Array<number>(n).fill(0);
  for (let i = 1; i < n; i++) cum[i] = cum[i - 1]! + run[i - 1]!.dist(run[i]!);
  const total = cum[n - 1]!;
  if (total <= 1e-9) return null;
  const closed = run[0]!.dist(run[n - 1]!) < 1e-9;
  let target = cum[seg]! + (cum[seg + 1]! - cum[seg]!) * t + s;
  if (closed) target = remEuclid(target, total);
  else if (!(target >= 0 && target <= total)) return null;
  let i = 0;
  while (i + 2 < n && cum[i + 1]! < target) i += 1;
  const len = cum[i + 1]! - cum[i]!;
  const u = len > 0 ? (target - cum[i]!) / len : 0;
  return run[i]!.lerp(run[i + 1]!, u);
}

/**
 * Candidates of variant `vi` near a warm-start box that touches the mark: its center
 * moved `steps` px (each step forwards, then backwards; 0 is the box itself) along the slider
 * paths of the item's allowed gaps, as slider candidates (spec §6.7). For a box that a small
 * change blocked: a nudge instead of a jump. Empty when the box is not on a slider path (it
 * does not touch the mark, or the item has no slider model). Returns `[step index, candidate]`
 * pairs.
 */
export function warmNudges(
  item: Item,
  vi: number,
  v: Variant,
  rect: Rect,
  steps: readonly number[],
  models: Models,
): [number, Cand][] {
  if (!Models.has(models, Models.SLIDER)) return [];
  const hw = v.w * 0.5;
  const hh = v.h * 0.5;
  const runs = sliderRuns(item, hw, hh);
  const c0 = rect.center();
  // the nearest point of the paths: (distance, run, segment, parameter)
  let nd = 0;
  let nr = -1;
  let nk = 0;
  let nt = 0;
  for (let r = 0; r < runs.length; r++) {
    const run = runs[r]!;
    for (let k = 0; k + 1 < run.length; k++) {
      const a = run[k]!;
      const b = run[k + 1]!;
      const ab = b.sub(a);
      const l2 = ab.len2();
      const t = l2 > 0 ? Math.min(Math.max(((c0.x - a.x) * ab.x + (c0.y - a.y) * ab.y) / l2, 0), 1) : 0;
      const d = c0.dist(a.lerp(b, t));
      if (nr < 0 || d < nd) {
        nd = d;
        nr = r;
        nk = k;
        nt = t;
      }
    }
  }
  if (nr < 0 || nd > 0.75) return [];
  const refp = item.shape.reference();
  const out: [number, Cand][] = [];
  for (let si = 0; si < steps.length; si++) {
    const step = steps[si]!;
    for (const s of step > 0 ? [step, -step] : [step]) {
      const w = walkRun(runs[nr]!, nk, nt, s);
      if (w === null) continue;
      const c = pushIn(item.shape, item.len.offset, w, hw, hh);
      const dd = c.sub(refp);
      if (dd.len2() === 0) continue;
      // the nearest of the item's allowed positions by direction, as for `warm`
      let bestDot = 0;
      let bestPos: Pos | null = null;
      let bestRank = 0;
      for (let rank = 0; rank < item.positions.length; rank++) {
        const p = item.positions[rank]!;
        const pd = POS_DIRS[posAngularIndex(p)]!;
        const dot = (pd.x * dd.x + pd.y * dd.y) / Math.sqrt(dd.len2());
        if (bestPos === null || dot > bestDot) {
          bestDot = dot;
          bestPos = p;
          bestRank = rank;
        }
      }
      if (bestPos === null) continue;
      out.push([si, new Cand(item.index, vi, v.level, Kind.Slider, bestPos, bestRank + 0.25, Rect.fromCenter(c, hw, hh))]);
    }
  }
  return out;
}

/** Slider positions between two fixed ones (spec §6.2). */
const SLIDER_POSITIONS = 4;

/**
 * Adjacent and slider candidates of one variant. With `stubs`, a candidate that another
 * item's mark comes near is replaced by the same position `stub_length` farther out, with a
 * stub, where the stub meets a side of the label squarely and the candidate is statically
 * feasible (spec §6.9). With `keep`, boxes it rejects are not created (Rust filters the
 * created candidates right afterwards, calling `keep` on the same boxes in the same order).
 */
export function adjacent(
  item: Item,
  vi: number,
  v: Variant,
  models: Models,
  stubs: Stubs | null,
  out: Cand[],
  keep: KeepFn | null = null,
): void {
  const hw = v.w * 0.5;
  const hh = v.h * 0.5;
  const o = item.len.offset;
  // the offset of labels with a stub
  const os = o + item.len.stubLength;
  const shape = item.shape;
  const push = needsPushIn(shape);
  const positions = item.positions;
  const it = item.index;
  const kb = KEEP_BOX;
  // `keep` on the box `r`
  const kept = (r: Rect): boolean => {
    if (keep === null) return true;
    kb[0] = r.x0;
    kb[1] = r.y0;
    kb[2] = r.x1;
    kb[3] = r.y1;
    return keep(vi);
  };
  if (Models.has(models, Models.ADJACENT)) {
    for (let r = 0; r < positions.length; r++) {
      const p = positions[r]!;
      TC_ARGS[0] = o;
      TC_ARGS[1] = hw;
      TC_ARGS[2] = hh;
      touchCenterAt(shape, POS_DIRS[posAngularIndex(p)]!);
      let cx = TC[0]!;
      let cy = TC[1]!;
      if (push) {
        const c = pushIn(shape, o, new P(cx, cy), hw, hh);
        cx = c.x;
        cy = c.y;
      }
      if (stubs === null) {
        const x0 = cx - hw;
        const y0 = cy - hh;
        const x1 = cx + hw;
        const y1 = cy + hh;
        if (keep !== null) {
          kb[0] = x0;
          kb[1] = y0;
          kb[2] = x1;
          kb[3] = y1;
          if (!keep(vi)) continue;
        }
        out.push(new Cand(it, vi, v.level, Kind.Adjacent, p, r, new Rect(x0, y0, x1, y1)));
        continue;
      }
      const box = new Rect(cx - hw, cy - hh, cx + hw, cy + hh);
      let stubbed: Cand | null = null;
      if (stubs.ambiguous(item, box)) {
        TC_ARGS[0] = os;
        touchCenterAt(shape, POS_DIRS[posAngularIndex(p)]!);
        let fx = TC[0]!;
        // left and right: the stub meets the middle of the label's side
        let fy = p === Pos.Left || p === Pos.Right ? shape.reference().y : TC[1]!;
        if (push) {
          const f = pushIn(shape, os, new P(fx, fy), hw, hh);
          fx = f.x;
          fy = f.y;
        }
        const twin = new Rect(fx - hw, fy - hh, fx + hw, fy + hh);
        stubbed = stubs.stubbed(item, v, new Cand(it, vi, v.level, Kind.Adjacent, p, r, twin));
      }
      if (kept(stubbed?.rect ?? box)) {
        out.push(stubbed ?? new Cand(it, vi, v.level, Kind.Adjacent, p, r, box));
      }
    }
  }
  if (!Models.has(models, Models.SLIDER)) return;
  for (let k = 0; k < 8; k++) {
    const a = posFromAngularIndex(k);
    const b = posFromAngularIndex(k + 1);
    const ra = positions.indexOf(a);
    const rb = positions.indexOf(b);
    if (ra < 0 || rb < 0) continue;
    TC_ARGS[0] = o;
    TC_ARGS[1] = hw;
    TC_ARGS[2] = hh;
    const n = cspacePathInto(shape, k);
    const m = samplePathInto(n, SLIDER_POSITIONS, shape);
    const cand = (j: number, box: Rect): Cand => {
      const t = (j + 1) / (SLIDER_POSITIONS + 1);
      const rank = ra + (rb - ra) * t + 0.25;
      return new Cand(it, vi, v.level, Kind.Slider, t < 0.5 ? a : b, rank, box);
    };
    if (stubs === null) {
      for (let j = 0; j < m; j++) {
        let cx = SP_X[j]!;
        let cy = SP_Y[j]!;
        if (push) {
          const c = pushIn(shape, o, new P(cx, cy), hw, hh);
          cx = c.x;
          cy = c.y;
        }
        const x0 = cx - hw;
        const y0 = cy - hh;
        const x1 = cx + hw;
        const y1 = cy + hh;
        if (keep !== null) {
          kb[0] = x0;
          kb[1] = y0;
          kb[2] = x1;
          kb[3] = y1;
          if (!keep(vi)) continue;
        }
        out.push(cand(j, new Rect(x0, y0, x1, y1)));
      }
      continue;
    }
    // the boxes, whether another mark comes near them, and those of labels with a stub (made
    // only when needed)
    const boxes = pathBoxes(shape, m, push ? o : null, hw, hh);
    const near = boxes.map((b) => stubs.ambiguous(item, b));
    let far: Rect[] = [];
    if (near.includes(true)) {
      TC_ARGS[0] = os;
      far = pathBoxes(shape, samplePathInto(cspacePathInto(shape, k), SLIDER_POSITIONS, shape), push ? os : null, hw, hh);
    }
    for (let j = 0; j < m; j++) {
      const stubbed = near[j]! && j < far.length ? stubs.stubbed(item, v, cand(j, far[j]!)) : null;
      if (kept(stubbed?.rect ?? boxes[j]!)) out.push(stubbed ?? cand(j, boxes[j]!));
    }
  }
}

/**
 * The boxes of the half extent `hw × hh` centered on the first `m` samples of a path (`SP_X`,
 * `SP_Y`), pushed in to the offset `o` unless that is null.
 */
function pathBoxes(shape: Shape, m: number, o: number | null, hw: number, hh: number): Rect[] {
  const out: Rect[] = [];
  for (let j = 0; j < m; j++) {
    let cx = SP_X[j]!;
    let cy = SP_Y[j]!;
    if (o !== null) {
      const c = pushIn(shape, o, new P(cx, cy), hw, hh);
      cx = c.x;
      cy = c.y;
    }
    out.push(new Rect(cx - hw, cy - hh, cx + hw, cy + hh));
  }
  return out;
}

/**
 * The boxes of the slider positions of `item` for the variant `v` (spec §6.2): none for an
 * item without the `slider` model (Rust `slider_boxes`).
 */
export function sliderBoxes(item: Item, v: Variant): Rect[] {
  const out: Cand[] = [];
  adjacent(item, 0, v, item.models & Models.SLIDER, null, out);
  return out.map((c) => c.rect);
}

/**
 * A vertex of the configuration-space boundary: position, angle, and whether the segment
 * to the next vertex is straight (exact) or curved (re-evaluate by angle).
 */
export interface CVertex {
  p: P;
  phi: number;
  straightNext: boolean;
}

const SAMPLE_STEP_DEG = 9.0;
const EPS_DEG = 1e-4;

function isAxis(phi: number): boolean {
  const r = remEuclid(phi, 90);
  return r < 1e-9 || 90 - r < 1e-9;
}

/** Unit directions (`dirOf`) of the 8 fixed positions by angular index. */
const POS_DIRS: readonly P[] = [0, 1, 2, 3, 4, 5, 6, 7].map((k) => dirOf(45 * k));

/**
 * Vertex angles of the C-space path of gap `k` (between the fixed positions `k` and
 * `k + 1` in angular order), with their directions and the directions of the angle
 * midpoints between consecutive vertices. These depend only on `k`, so the trigonometry
 * is done once.
 */
interface GapTable {
  phis: number[];
  dirs: P[];
  mids: P[];
}

let GAP_TABLES: GapTable[] | null = null;

function gapTable(k: number): GapTable {
  if (GAP_TABLES === null) {
    const tables: GapTable[] = [];
    for (let g = 0; g < 8; g++) {
      const fa = 45 * g;
      const fb = g === 7 ? 360 : 45 * (g + 1);
      const phis: number[] = [fa];
      if (isAxis(fa)) phis.push(fa + EPS_DEG);
      const nc = Math.ceil((fb - fa) / SAMPLE_STEP_DEG);
      const n = Math.trunc(nc > 1 ? nc : 1);
      for (let j = 1; j < n; j++) phis.push(fa + ((fb - fa) * j) / n);
      if (isAxis(fb)) phis.push(fb - EPS_DEG);
      phis.push(fb);
      const dirs = phis.map((phi) => dirOf(phi));
      const mids: P[] = [];
      for (let j = 0; j + 1 < phis.length; j++) mids.push(dirOf((phis[j]! + phis[j + 1]!) * 0.5));
      tables.push({ phis, dirs, mids });
    }
    GAP_TABLES = tables;
  }
  return GAP_TABLES[k]!;
}

/** The C-space path of {@link cspacePathInto}: positions, angles, straight flags, table indices. */
const CS_X = new Float64Array(16);
const CS_Y = new Float64Array(16);
const CS_PHI = new Float64Array(16);
const CS_STRAIGHT = new Uint8Array(16);
const CS_IDX = new Int32Array(16);
const CS_CUM = new Float64Array(16);
/** The samples of {@link samplePathInto}. */
let SP_X = new Float64Array(64);
let SP_Y = new Float64Array(64);

/**
 * Boundary of `(S ⊕ o) ⊕ (−B)` over gap `k` (between two fixed positions; `o` and the
 * half sizes of `B` in {@link TC_ARGS}), into the `CS_*` arrays; returns the number of
 * vertices.
 */
function cspacePathInto(shape: Shape, k: number): number {
  const t = gapTable(k);
  let n = 0;
  for (let j = 0; j < t.phis.length; j++) {
    touchCenterAt(shape, t.dirs[j]!);
    const px = TC[0]!;
    const py = TC[1]!;
    // verts.last().p.dist(p) < 1e-12
    if (n > 0 && len2d(CS_X[n - 1]! - px, CS_Y[n - 1]! - py) < 1e-12) continue;
    CS_X[n] = px;
    CS_Y[n] = py;
    CS_PHI[n] = t.phis[j]!;
    CS_STRAIGHT[n] = 1;
    CS_IDX[n] = j;
    n++;
  }
  for (let i = 0; i + 1 < n; i++) {
    const m = CS_IDX[i + 1] === CS_IDX[i]! + 1 ? t.mids[CS_IDX[i]!]! : dirOf((CS_PHI[i]! + CS_PHI[i + 1]!) * 0.5);
    touchCenterAt(shape, m);
    CS_STRAIGHT[i] = distPointSegXY(TC[0]!, TC[1]!, CS_X[i]!, CS_Y[i]!, CS_X[i + 1]!, CS_Y[i + 1]!) <= 1e-9 ? 1 : 0;
  }
  return n;
}

/**
 * `k` samples at equal arc length of the path of {@link cspacePathInto} (`n` vertices),
 * excluding the endpoints, into `SP_X`/`SP_Y`; returns their number.
 */
function samplePathInto(n: number, k: number, shape: Shape): number {
  if (n < 2) return 0;
  CS_CUM[0] = 0;
  for (let i = 1; i < n; i++) CS_CUM[i] = CS_CUM[i - 1]! + len2d(CS_X[i - 1]! - CS_X[i]!, CS_Y[i - 1]! - CS_Y[i]!);
  const total = CS_CUM[n - 1]!;
  if (total <= 1e-9) return 0;
  if (SP_X.length < k) {
    SP_X = new Float64Array(k);
    SP_Y = new Float64Array(k);
  }
  const sx = SP_X;
  const sy = SP_Y;
  let seg = 0;
  for (let j = 1; j <= k; j++) {
    const target = (total * j) / (k + 1);
    while (seg + 1 < n - 1 && CS_CUM[seg + 1]! < target) seg += 1;
    const len = CS_CUM[seg + 1]! - CS_CUM[seg]!;
    const t = len > 0 ? (target - CS_CUM[seg]!) / len : 0;
    if (CS_STRAIGHT[seg]) {
      // a.p.lerp(b.p, t)
      sx[j - 1] = CS_X[seg]! + (CS_X[seg + 1]! - CS_X[seg]!) * t;
      sy[j - 1] = CS_Y[seg]! + (CS_Y[seg + 1]! - CS_Y[seg]!) * t;
    } else {
      // c_at(shape, o, hw, hh, phi)
      touchCenterAt(shape, dirOf(CS_PHI[seg]! + (CS_PHI[seg + 1]! - CS_PHI[seg]!) * t));
      sx[j - 1] = TC[0]!;
      sy[j - 1] = TC[1]!;
    }
  }
  return k;
}

/** Boundary of `(S ⊕ o) ⊕ (−B)` over gap `k` (between two fixed positions). */
export function cspacePath(shape: Shape, o: number, hw: number, hh: number, k: number): CVertex[] {
  TC_ARGS[0] = o;
  TC_ARGS[1] = hw;
  TC_ARGS[2] = hh;
  const n = cspacePathInto(shape, k);
  const out: CVertex[] = [];
  for (let i = 0; i < n; i++) out.push({ p: new P(CS_X[i]!, CS_Y[i]!), phi: CS_PHI[i]!, straightNext: CS_STRAIGHT[i] === 1 });
  return out;
}

/** `k` samples at equal arc length, excluding the endpoints. */
export function samplePath(path: readonly CVertex[], k: number, shape: Shape, o: number, hw: number, hh: number): P[] {
  const n = path.length;
  for (let i = 0; i < n; i++) {
    CS_X[i] = path[i]!.p.x;
    CS_Y[i] = path[i]!.p.y;
    CS_PHI[i] = path[i]!.phi;
    CS_STRAIGHT[i] = path[i]!.straightNext ? 1 : 0;
  }
  TC_ARGS[0] = o;
  TC_ARGS[1] = hw;
  TC_ARGS[2] = hh;
  const m = samplePathInto(n, k, shape);
  const out: P[] = [];
  for (let j = 0; j < m; j++) out.push(new P(SP_X[j]!, SP_Y[j]!));
  return out;
}

/**
 * Circles take internal labels by themselves from this radius on, in label heights (of a text:
 * the height of its capitals with the padding, spec §6.3).
 */
const INTERNAL_CIRCLE = 1.5;

/** Whether internal candidates apply to this item, and their rank. */
export function internalRank(item: Item, v: Variant, models: Models): number | null {
  // prefer: ahead of every external position; allow: on par with the best one (the
  // distance term then favours the label that sits on its mark)
  const prefer = -1;
  const allow = 0;
  switch (item.internal) {
    case InternalPolicy.Never:
      return null;
    case InternalPolicy.Prefer:
      return prefer;
    case InternalPolicy.Allow:
      return allow;
    default: {
      if (item.area !== null) return prefer;
      if (item.tip) return null;
      const s = item.shape;
      if (s.kind !== "circle") return prefer;
      return s.r >= INTERNAL_CIRCLE * (2.0 * v.inner.half) || Models.has(models, Models.INTERNAL) ? allow : null;
    }
  }
}

/** The grid of an area anchor's internal candidates has about this many samples at most (spec §6.5). */
const AREA_SAMPLES = 65536;

/** Whether the labels of variant `v` may be turned (spec §6.5): text in a rectangular box. */
export function canTurn(v: Variant): boolean {
  return v.text !== null && v.parts.length === 0 && isRectShape(v.shape);
}

/** The rank of an area anchor's internal candidates (null: it has none). */
export function areaRank(item: Item): number | null {
  switch (item.internal) {
    case InternalPolicy.Never:
      return null;
    case InternalPolicy.Allow:
      return 0;
    default:
      return -1;
  }
}

/**
 * The frame of an area's labels of one direction: the polygon as the labels see it (for
 * turned labels: turned back), with the size of the labels' inner box (spec §6.3).
 */
class AreaFrame {
  constructor(
    readonly shape: Shape,
    readonly pole: P,
    readonly radius: number,
    readonly em: number,
    readonly hw: number,
    readonly hh: number,
    readonly pad: number,
  ) {}

  fits(c: P): boolean {
    return this.fitsLess(c, 0.0);
  }

  /** Whether a label smaller by `d` on every side fits at `c`. */
  fitsLess(c: P, d: number): boolean {
    const r = Rect.fromCenter(c, maxf(this.hw - d, 0.0), maxf(this.hh - d, 0.0));
    // (a box inside the polygon lies in its bounding box: the cheap test first)
    return this.shape.bbox().containsRect(r.inflate(this.pad)) && this.shape.containsRect(r, this.pad);
  }

  /**
   * What the place `c` lacks (spec §6.5): the room the label lacks to 1 em from the
   * polygon's boundary, in em, plus its distance from the pole relative to the polygon's
   * size.
   */
  lack(c: P): number {
    return this.tight(c) + this.off(c, this.pole);
  }

  /** The room the label lacks at `c` to 1 em from the polygon's boundary, in em. */
  tight(c: P): number {
    if (this.shape.kind !== "polygon") return 0.0;
    const r = Rect.fromCenter(c, this.hw, this.hh);
    // (room beyond 1 em lacks nothing: no need to measure it)
    const room = roomRectWithin(this.shape.poly.rings, r, this.em);
    return maxf(0.0, 1.0 - room / this.em);
  }

  /** The distance of `c` from `from` relative to the polygon's size. */
  off(c: P, from: P): number {
    return this.radius > 0.0 ? c.dist(from) / this.radius : 0.0;
  }

  /**
   * The points of the sampling grid with spacing `step`, row by row from the top (spec
   * §6.5): from the bounding box's top-left corner plus half the label size.
   */
  grid(step: number, f: (c: P) => void): void {
    const bb = this.shape.bbox();
    const hw = this.hw;
    const hh = this.hh;
    let y = bb.y0 + hh;
    while (y <= bb.y1 - hh + 1e-9) {
      let x = bb.x0 + hw;
      while (x <= bb.x1 - hw + 1e-9) {
        f(new P(x, y));
        // coordinates so large that a step no longer changes them
        if (x + step <= x) break;
        x += step;
      }
      if (y + step <= y) break;
      y += step;
    }
  }

  /**
   * The places of a label that fits at no point of the grid with spacing `step` (spec §6.5,
   * "Narrow places"): each square between the points is split in four, and again, where the
   * label may still fit, until it fits at the middle of some.
   */
  between(step: number): P[] {
    let s = 0.5 * step;
    let squares: P[] = [];
    this.grid(step, (c) => squares.push(c.add(new P(s, s))));
    while (s >= 0.5 && squares.length > 0 && squares.length <= AREA_SAMPLES) {
      // the label at a place in the square covers the smaller one at the middle
      const half = s;
      squares = squares.filter((m) => this.fitsLess(m, half));
      const places = squares.filter((m) => this.fits(m));
      if (places.length > 0) return places;
      s *= 0.5;
      const d = s;
      squares = squares.flatMap((m) => [
        new P(m.x - d, m.y - d),
        new P(m.x + d, m.y - d),
        new P(m.x - d, m.y + d),
        new P(m.x + d, m.y + d),
      ]);
    }
    return [];
  }

  /**
   * The places of the area's labels in this frame with what they lack (spec §6.5): the
   * best sample, improved, then one sample of each of the 3 × 3 cells of the samples'
   * bounding box (the one that lacks least as seen from the cell's middle), in ascending
   * order.
   */
  places(): [P, number][] {
    const hw = this.hw;
    const hh = this.hh;
    // (center, lack, room lacking)
    const pts: [P, number, number][] = [];
    const sample = (c: P): [P, number, number] => {
      const t = this.tight(c);
      return [c, t + this.off(c, this.pole), t];
    };
    if (this.fits(this.pole)) pts.push(sample(this.pole));
    const bb = this.shape.bbox();
    // an area far larger than any picture is sampled more coarsely, at about
    // `AREA_SAMPLES` places
    const step = maxf(
      maxf(2.0 * hh, 4.0),
      maxf(Math.sqrt((bb.w() * bb.h()) / AREA_SAMPLES), maxf(bb.w(), bb.h()) / AREA_SAMPLES),
    );
    const first = pts.length;
    this.grid(step, (c) => {
      if (this.fits(c)) pts.push(sample(c));
    });
    const between = pts.length === 0;
    if (between) for (const c of this.between(step)) pts.push(sample(c));
    if (pts.length === 0) return [];
    // where the label fits only narrowly, the grid's samples lie in fewer than three rows
    // (columns), and the cells below would have no places above and below (beside) each
    // other: the points half a spacing below (right of, and with both below and right of)
    // the grid's points are sampled too
    let gb = Rect.EMPTY;
    for (let k = first; k < pts.length; k++) gb = gb.addPoint(pts[k]![0]);
    const rows = !between && gb.h() < 1.5 * step;
    const cols = !between && gb.w() < 1.5 * step;
    if (rows || cols) {
      const s = step * 0.5;
      const x1 = bb.x1 - hw + 1e-9;
      const y1 = bb.y1 - hh + 1e-9;
      const shifts: [boolean, P][] = [
        [rows, new P(0.0, s)],
        [cols, new P(s, 0.0)],
        [rows && cols, new P(s, s)],
      ];
      this.grid(step, (c) => {
        for (const [on, d] of shifts) {
          const q = c.add(d);
          if (on && q.x <= x1 && q.y <= y1 && this.fits(q)) pts.push(sample(q));
        }
      });
    }
    let best = 0;
    let sb = Rect.EMPTY;
    for (let k = 0; k < pts.length; k++) {
      if (pts[k]![1] < pts[best]![1]) best = k;
      sb = sb.addPoint(pts[k]![0]);
    }
    // one sample of each cell: near the cell's middle, where the label has room
    const cell = (v: number, lo: number, hi: number): number =>
      hi > lo ? clampf(floorFast((3.0 * (v - lo)) / (hi - lo)), 0.0, 2.0) : 0;
    const mid = (k: number, lo: number, hi: number): number => lo + ((k + 0.5) * (hi - lo)) / 3.0;
    const cells: number[] = [-1, -1, -1, -1, -1, -1, -1, -1, -1];
    const cellLack: number[] = [0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (let k = 0; k < pts.length; k++) {
      const c = pts[k]![0];
      const qx = cell(c.x, sb.x0, sb.x1);
      const qy = cell(c.y, sb.y0, sb.y1);
      const m = new P(mid(qx, sb.x0, sb.x1), mid(qy, sb.y0, sb.y1));
      const g = pts[k]![2] + this.off(c, m);
      const q = 3 * qy + qx;
      if (cells[q]! < 0 || g < cellLack[q]!) {
        cells[q] = k;
        cellLack[q] = g;
      }
    }
    const rest = cells.filter((k) => k >= 0 && k !== best);
    rest.sort((a, b) => cmpF64(pts[a]![1], pts[b]![1]) || a - b);
    // the best sample moves, by half the grid spacing and then by half of that again and
    // again down to 0.5 px, to where it lacks less
    let c = pts[best]![0];
    let g = pts[best]![1];
    let s = step * 0.5;
    while (Number.isFinite(s) && s >= 0.5) {
      for (let it = 0; it < 16; it++) {
        let moved = false;
        for (let d = 0; d < 4; d++) {
          const q = new P(c.x + (d === 0 ? s : d === 1 ? -s : 0.0), c.y + (d === 2 ? s : d === 3 ? -s : 0.0));
          if (!this.fits(q)) continue;
          const gq = this.lack(q);
          if (gq < g - 1e-9) {
            c = q;
            g = gq;
            moved = true;
            break;
          }
        }
        if (!moved) break;
      }
      s *= 0.5;
    }
    const out: [P, number][] = [[c, g]];
    for (const k of rest) out.push([pts[k]![0], pts[k]![1]]);
    return out;
  }
}

/**
 * Internal candidates of an area anchor for one variant (spec §6.5): upright ones, then
 * the ones turned along the polygon's main axis; for a polygon that runs out of the view, at
 * places in its part in view or, without any, at its pole.
 */
export function area(item: Item, vi: number, v: Variant, rank: number, out: Cand[]): void {
  const ar = item.area;
  if (ar === null) return;
  const hw = v.w * 0.5;
  const hh = v.h * 0.5;
  const pad = item.len.innerPadding;
  // the middle of the label's box as seen from the place, in the frame of the label
  const drop = new P(0.0, v.inner.drop);
  const place = (a: Area, poleOnly: boolean): void => {
    const places = (shape: Shape): [P, number][] => {
      const f = new AreaFrame(shape, a.pole, a.radius, item.em(), hw, v.innerHalf(pad), pad);
      if (!poleOnly) return f.places();
      return f.fits(a.pole) ? [[a.pole, f.lack(a.pole)]] : [];
    };
    const cand = (rect: Rect, lack: number): Cand => {
      const cd = new Cand(item.index, vi, v.level, Kind.Internal, SIDE_INTERNAL, rank, rect);
      cd.inside = lack;
      return cd;
    };
    for (const [c, g] of places(a.shape)) out.push(cand(Rect.fromCenter(c.add(drop), hw, hh), g));
    const t = a.turn;
    if (t === null || !canTurn(v)) return;
    for (const [cf, g] of places(t.shape)) {
      const c = a.pole.add(cf.add(drop).sub(a.pole).rotate(t.cos, t.sin));
      const [bbox, turn, shape] = turnOf(c, hw, hh, t.angle, t.cos, t.sin);
      const cd = cand(bbox, g);
      cd.turn = turn;
      cd.lshape = shape;
      out.push(cd);
    }
  };
  const start = out.length;
  place(ar.part ?? ar, false);
  if (out.length === start && ar.part !== null) place(ar, true);
}

/**
 * The warm-start box of an area item as an internal candidate of variant `vi`, where it
 * lies inside the polygon as the labels of {@link area} do, turned by the rotation it came with.
 */
function areaWarm(model: Model, item: Item, ar: Area, vi: number, v: Variant, rect: Rect): Cand | null {
  const rank = areaRank(item);
  if (rank === null) return null;
  const hw = v.w * 0.5;
  const hh = v.h * 0.5;
  const pad = item.len.innerPadding;
  const c = rect.center();
  const at = c.sub(new P(0.0, v.inner.drop));
  const angle = model.warmRotation.get(item.id) ?? 0.0;
  const cd = new Cand(item.index, vi, v.level, Kind.Internal, SIDE_INTERNAL, rank, Rect.fromCenter(c, hw, hh));
  const frame = (shape: Shape, pole: P): AreaFrame =>
    new AreaFrame(shape, pole, ar.radius, item.em(), hw, v.innerHalf(pad), pad);
  if (angle === 0.0) {
    const f = frame(ar.shape, ar.pole);
    if (!f.fits(at)) return null;
    cd.inside = f.lack(at);
    return cd;
  }
  if (!canTurn(v)) return null;
  // the polygon turned back about the label's center
  const s = ar.shape;
  if (s.kind !== "polygon") return null;
  const [sin, cos] = sinCosDeg(angle);
  const back = (q: P): P => c.add(q.sub(c).unrotate(cos, sin));
  const turned = Shape.polygon(
    s.poly.rings.list.map((r) => r.map(back)),
    false,
    back(ar.pole),
  );
  const f = frame(turned, back(ar.pole));
  if (!f.fits(at)) return null;
  const [bbox, turn, shape] = turnOf(c, hw, hh, angle, cos, sin);
  cd.rect = bbox;
  cd.inside = f.lack(at);
  cd.turn = turn;
  cd.lshape = shape;
  return cd;
}

/**
 * Most pairs of places on either side of the middle one that a line anchor's labels have
 * along the line (spec §6.5a).
 */
const LINE_PAIRS = 4.0;

/**
 * The chord of a stretch under a label is at least this share of the label's width, or of a
 * shorter line's length (spec §6.5a).
 */
const LINE_CHORD = 0.9;

/** A stretch steeper than this reads upwards (degrees from the horizontal, spec §6.5a). */
const LINE_UP = 80.0;

/** How far a direction is from the horizontal (degrees, 0–90). */
function steepness(angle: number): number {
  const a = Math.abs(angle);
  return minf(a, 180.0 - a);
}

/**
 * The rank of a line anchor's label on the line (spec §6.5a; null: it has none): with
 * `internal: auto`, a label goes on a line at least as wide as its type is high.
 */
export function lineOnRank(item: Item, ln: Line, v: Variant): number | null {
  switch (item.internal) {
    case InternalPolicy.Never:
      return null;
    case InternalPolicy.Allow:
      return 0.0;
    case InternalPolicy.Prefer:
      return -1.0;
    default: {
      // a line as wide as the type is high carries the text: the font size per line of
      // text (the padded box of a label is higher), the height of any other label
      const need = v.text !== null && v.parts.length === 0 ? v.text.fontSize * v.text.lines.length : v.h;
      return ln.width >= need ? -1.0 : null;
    }
  }
}

/**
 * The sides of a line its labels may stand on (spec §6.5a), in the order of the item's
 * positions: `top` (above the line as the label reads, −1) and `bottom` (+1), with their
 * ranks 0 and 1, as `[position, rank, sign]`.
 */
function lineSides(item: Item): [Pos, number, number][] {
  const out: [Pos, number, number][] = [];
  for (const p of item.positions) {
    if (p !== Pos.Top && p !== Pos.Bottom) continue;
    if (out.every((s) => s[0] !== p)) out.push([p, out.length, p === Pos.Top ? -1.0 : 1.0]);
  }
  return out;
}

/** A stretch of a line under a label (spec §6.5a). */
interface Stretch {
  /** The middle of the chord between the stretch's ends. */
  m: P;
  /** The chord's direction as text reads: degrees clockwise on screen, in (−100°, 80°]. */
  angle: number;
  cos: number;
  sin: number;
  /**
   * The least and the largest offset of the stretch from the chord, along the normal
   * (−sin, cos): below the line as the label reads.
   */
  lo: number;
  hi: number;
  /** The arc lengths of its ends. */
  s0: number;
  s1: number;
  /** 1 where the line runs as the label reads, −1 where it runs the other way. */
  along: number;
  /** The length of the chord. */
  chord: number;
}

/**
 * The stretch of `ln` under a label of width `w` centered at arc length `s` (null: its ends
 * coincide): longer than the label where the line winds, so that its ends are the label's
 * width apart (spec §6.5a).
 */
function lineStretch(ln: Line, s: number, w: number): Stretch | null {
  const ends = (t: number): [number, number] => [maxf(s - t, 0.0), minf(s + t, ln.len)];
  const chord = (t: number): number => {
    const [s0, s1] = ends(t);
    return ln.at(s1)[1].sub(ln.at(s0)[1]).len();
  };
  let t = 0.5 * w;
  if (chord(t) < 0.999 * w && chord(w) >= w) {
    let lo = t;
    t = w;
    for (let i = 0; i < 12; i++) {
      const mid = 0.5 * (lo + t);
      if (chord(mid) < w) lo = mid;
      else t = mid;
    }
  }
  const [s0, s1] = ends(t);
  const a = ln.at(s0)[1];
  const b = ln.at(s1)[1];
  const d = b.sub(a);
  if (d.len() <= 1e-9) return null;
  let u = d.norm();
  let along = 1.0;
  // text reads from left to right, and upwards on a vertical stretch
  if (u.x < 0.0 || (u.x === 0.0 && u.y > 0.0)) {
    u = u.neg();
    along = -along;
  }
  let angle = atan2Deg(u.y, u.x);
  // and upwards on every steep stretch, whichever way it leans
  if (angle > LINE_UP) {
    angle -= 180.0;
    along = -along;
  }
  const [sin, cos] = sinCosDeg(angle);
  const [lo, hi] = ln.deviation(s0, s1, a, new P(-sin, cos));
  return { m: a.lerp(b, 0.5), angle, cos, sin, lo, hi, s0, s1, along, chord: d.len() };
}

/**
 * The stretch of `ln` that a label of width `w` with its center at `c` lies on or beside,
 * and the arc length it is centered at (spec §6.5a, "Warm start").
 */
function lineStretchAt(ln: Line, c: P, w: number): [number, Stretch] | null {
  const place = (s: number): number => (ln.len >= w ? clampf(s, 0.5 * w, ln.len - 0.5 * w) : 0.5 * ln.len);
  const near = place(ln.project(c));
  const st = lineStretch(ln, near, w);
  if (st === null) return null;
  // where the line bends, the middle of the chord is not beside the line's nearest point
  const off = c.sub(st.m).dot(new P(st.cos, st.sin));
  const s = place(near + st.along * off);
  const under = lineStretch(ln, s, w);
  return under === null ? null : [s, under];
}

/**
 * What a label of size `w` × `h` lacks at arc length `s` of a line whose places lie
 * between `ra` and `rb` (spec §6.5a): its distance from the middle, the bend of the line
 * under it and the length the line is shorter than the label.
 */
function lineLack(s: number, ra: number, rb: number, bend: number, span: number, w: number, h: number): number {
  const off = rb > ra ? (2.0 * Math.abs(s - 0.5 * (ra + rb))) / (rb - ra) : 0.0;
  const bent = h > 0.0 ? bend / h : 0.0;
  const short = w > 0.0 ? maxf(0.0, 1.0 - span / w) : 0.0;
  return off + bent + short;
}

/**
 * The arc lengths between which the places of a label of variant `v` are spread along a line
 * (spec §6.5a): the whole line, or its longest piece in view that is long enough for the
 * label.
 */
function lineRange(item: Item, ln: Line, v: Variant): [number, number] {
  const whole: [number, number] = [0.0, ln.len];
  const view = item.view;
  if (view === null) return whole;
  const long = (r: Rect): [number, number] | null => {
    const p = ln.pieceIn(r);
    return p !== null && p[1] - p[0] >= v.w ? p : null;
  };
  // the label beside a line that runs along the view's edge can be in view, too
  const reach = v.h + 0.5 * ln.width + item.len.offset;
  return long(view) ?? long(view.inflate(reach)) ?? whole;
}

/**
 * The arc lengths of the places of a label of size `w` × `h` on a line where they lie
 * between `ra` and `rb` (spec §6.5a): the middle, then pairs on either side of it, evenly
 * spread, at least a label height apart.
 */
function linePositions(ra: number, rb: number, w: number, h: number): number[] {
  const lo = ra + 0.5 * w;
  const hi = rb - 0.5 * w;
  if (hi <= lo || hi !== hi || lo !== lo) return [0.5 * (ra + rb)];
  const mid = 0.5 * (lo + hi);
  const pairs = minf(floorFast((hi - lo) / (2.0 * maxf(h, 4.0))), LINE_PAIRS);
  const out = [mid];
  if (pairs >= 1.0) {
    const d = (0.5 * (hi - lo)) / pairs;
    for (let j = 1; j <= pairs; j++) {
      out.push(mid + j * d);
      out.push(mid - j * d);
    }
  }
  return out;
}

/**
 * Candidates of a line anchor for one variant (spec §6.5a): at places along the line, on
 * it and beside it, turned along it.
 */
export function line(item: Item, vi: number, v: Variant, out: Cand[]): void {
  const ln = item.line;
  if (ln === null) return;
  const range = lineRange(item, ln, v);
  lineAt(item, ln, vi, v, range, linePositions(range[0], range[1], v.w, v.h), out);
}

/** The candidates of {@link line} at the arc lengths `at`, for places that lie between `ra` and `rb`. */
function lineAt(
  item: Item,
  ln: Line,
  vi: number,
  v: Variant,
  [ra, rb]: readonly [number, number],
  at: readonly number[],
  out: Cand[],
): void {
  const on = lineOnRank(item, ln, v);
  const sides = lineSides(item);
  if ((on === null && sides.length === 0) || ln.pts.length < 2) return;
  const hw = v.w * 0.5;
  const hh = v.h * 0.5;
  const it = item.index;
  const turnable = canTurn(v);
  const need = 0.5 * ln.width + item.len.offset;
  for (const s of at) {
    const st = lineStretch(ln, s, v.w);
    if (st === null) continue;
    const bend = st.hi - st.lo;
    // a label is straight: not where the line leaves it or folds under it
    if (bend > v.h + 1e-9 || st.chord < LINE_CHORD * minf(v.w, st.s1 - st.s0)) continue;
    const turned = turnable && st.angle !== 0.0 && steepness(st.angle) <= ln.maxRotation;
    const n = new P(-st.sin, st.cos);
    // how far the label reaches from its center towards the line
    const e = turned ? hh : hw * Math.abs(n.x) + hh * Math.abs(n.y);
    const cos = turned ? st.cos : 1.0;
    const sin = turned ? st.sin : 0.0;
    const lack = lineLack(s, ra, rb, bend, st.s1 - st.s0, v.w, v.h);
    const cand = (c: P, side: Side, rank: number): Cand => {
      const cd = new Cand(it, vi, v.level, Kind.Internal, side, rank, Rect.fromCenter(c, hw, hh));
      cd.inside = lack;
      if (turned) {
        const [bbox, turn, shape] = turnOf(c, hw, hh, st.angle, cos, sin);
        cd.rect = bbox;
        cd.turn = turn;
        cd.lshape = shape;
      }
      return cd;
    };
    if (on !== null) {
      const down = turned ? n : new P(0.0, 1.0);
      out.push(cand(st.m.add(n.mul(0.5 * (st.lo + st.hi))).add(down.mul(v.inner.drop)), SIDE_INTERNAL, on));
    }
    for (const [p, rank, sign] of sides) {
      const d = sign < 0.0 ? st.lo - need - e : st.hi + need + e;
      const c = st.m.add(n.mul(d));
      // not where the line comes back to the label beyond the stretch
      if (ln.clear(c, hw, hh, cos, sin, need - 1e-6)) out.push(cand(c, p, rank));
    }
  }
}

/**
 * The warm-start box of a line item as a candidate of variant `vi`, where it still lies on
 * or beside the line as the labels of {@link line} do (within 1 px and a quarter of the
 * label's height), turned by the rotation it came with.
 */
function lineWarm(model: Model, item: Item, ln: Line, vi: number, v: Variant, rect: Rect): Cand | null {
  if (ln.pts.length < 2) return null;
  const hw = v.w * 0.5;
  const hh = v.h * 0.5;
  const c = rect.center();
  const angle = model.warmRotation.get(item.id) ?? 0.0;
  const turned = angle !== 0.0;
  if (turned && !canTurn(v)) return null;
  const under = lineStretchAt(ln, c, v.w);
  if (under === null) return null;
  const [s, st] = under;
  let sin = 0.0;
  let cos = 1.0;
  if (turned) [sin, cos] = sinCosDeg(angle);
  const n = turned ? new P(-sin, cos) : new P(-st.sin, st.cos);
  const e = turned ? hh : hw * Math.abs(n.x) + hh * Math.abs(n.y);
  const [lo, hi] = ln.deviation(st.s0, st.s1, c, n);
  const tol = 1.0 + 0.25 * v.h;
  const bend = hi - lo;
  // a turned label still goes along the line: within 5° (the same at ±90°), or where the
  // line bends, lying at it almost as well as the label turned by the chord's angle
  const off = Math.abs(angle - st.angle);
  const askew = turned && minf(off, 180.0 - off) > 5.0 && bend > st.hi - st.lo + tol;
  if (askew || bend > v.h + tol) return null;
  const need = 0.5 * ln.width + item.len.offset;
  // on, above or below the line, whichever of the places the item has is the nearest
  const sides = lineSides(item);
  const rankOf = (p: Pos) => sides.find((x) => x[0] === p)?.[1] ?? null;
  const drop = v.inner.drop * (turned ? 1.0 : n.y);
  let side: Side = SIDE_INTERNAL;
  let rank: number | null = null;
  let least = tol;
  for (const [off, at, r] of [
    [Math.abs(0.5 * (lo + hi) + drop), SIDE_INTERNAL, lineOnRank(item, ln, v)],
    [Math.abs(lo - (need + e)), Pos.Top, rankOf(Pos.Top)],
    [Math.abs(hi + need + e), Pos.Bottom, rankOf(Pos.Bottom)],
  ] as const) {
    if (r !== null && (rank === null ? off <= tol : off < least)) [side, rank, least] = [at, r, off];
  }
  if (rank === null) return null;
  if (side !== SIDE_INTERNAL && !ln.clear(c, hw, hh, cos, sin, maxf(need - tol, 0.0))) return null;
  const cd = new Cand(item.index, vi, v.level, Kind.Internal, side, rank, Rect.fromCenter(c, hw, hh));
  const [ra, rb] = lineRange(item, ln, v);
  cd.inside = lineLack(s, ra, rb, bend, st.s1 - st.s0, v.w, v.h);
  if (turned) {
    const [bbox, turn, shape] = turnOf(c, hw, hh, angle, cos, sin);
    cd.rect = bbox;
    cd.turn = turn;
    cd.lshape = shape;
  }
  return cd;
}

/**
 * With `warm_start.pin: "yield"` (spec §10.1), the warm-start box of a line item that no
 * longer lies along the line as {@link lineWarm} wants it (the view was zoomed: the stretch
 * under the label runs and bends otherwise): of the places of {@link line} at the stretch
 * that the box lies at and up to two label heights along the line from it, the one whose
 * center is nearest to the box's (the first on ties).
 */
function lineReseat(item: Item, ln: Line, vi: number, v: Variant, rect: Rect): Cand | null {
  const c0 = rect.center();
  const under = lineStretchAt(ln, c0, v.w);
  if (under === null) return null;
  const s = under[0];
  const from = 0.5 * v.w;
  const to = ln.len - 0.5 * v.w;
  const at = [s];
  for (let j = 1; j <= 4; j++) {
    const d = 0.5 * v.h * j;
    for (const t of [s + d, s - d]) if (t >= from && t <= to) at.push(t);
  }
  const near: Cand[] = [];
  lineAt(item, ln, vi, v, lineRange(item, ln, v), at, near);
  let best: Cand | null = null;
  let bestD = Infinity;
  for (const cd of near) {
    const d = cd.upright().center().dist(c0);
    if (d < bestD) {
      bestD = d;
      best = cd;
    }
  }
  return best;
}

/** Internal candidates of one variant (spec §6.3; area anchors: {@link area}). */
export function internal(item: Item, vi: number, v: Variant, rank: number, out: Cand[]): void {
  const hw = v.w * 0.5;
  const hh = v.h * 0.5;
  const pad = item.len.innerPadding;
  const inner = v.innerHalf(pad);
  const it = item.index;
  const push = (c: P): void => {
    const r = Rect.fromCenter(c.add(new P(0.0, v.inner.drop)), hw, hh);
    const dup = out.some((x) => x.item === it && x.variant === vi && x.kind === Kind.Internal && x.rect.eq(r));
    if (!dup) out.push(new Cand(it, vi, v.level, Kind.Internal, SIDE_INTERNAL, rank, r));
  };
  const shape = item.shape;
  const centers: P[] = [shape.reference()];
  if (shape.kind === "polygon") centers.unshift(item.pole());
  else centers.unshift(shape.bbox().center());
  for (const c of centers) {
    if (shape.containsRect(Rect.fromCenter(c, hw, inner), pad)) push(c);
  }
}
