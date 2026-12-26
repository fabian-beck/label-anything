/**
 * Polygon utilities: area, containment, hull, distances, intersection tests, polylabel
 * (port of `rust/crates/la-core/src/geom/polygon.rs`).
 *
 * A polygon is a list of rings (`P[][]`); rings are implicitly closed. With the non-zero
 * rule the first ring is usually the outer boundary and the rest are holes (their
 * orientation does not matter for even-odd). Queries take {@link Rings}.
 *
 * @module
 */

import { atan2Deg } from "../detmath.js";
import { cmpF64, maxf, minf } from "../math.js";
import {
  EPS,
  P,
  Rect,
  bboxOf,
  closestOnSeg,
  cornerX,
  cornerY,
  dist2PointSegXY,
  dist2SegRectXY,
  dist2SegSegXY,
  dist2SegSidesXY,
  distPointSegXY,
  orientXY,
  segCrossProperXY,
  segMissesXY,
  segOverlapsRectXY,
  rectDist2XY,
} from "./index.js";

/** A ring: implicitly closed list of vertices. */
export type Ring = readonly P[];

/** Most edges of a run of {@link Rings}. */
const RUN = 8;
/** The numbers of a run in {@link Rings.runs}. */
const STRIDE = 7;

/**
 * The rings of a polygon with the bounding boxes of runs of neighboring edges, so that a
 * query passes over the parts of a long outline that are far away.
 */
export class Rings {
  readonly list: P[][];
  /**
   * How often the rings of `runs` occur: 2 when the second half of `list` repeats the first,
   * as the stroke of an SVG element repeats its fill.
   */
  readonly times: number;
  /**
   * Seven numbers for each run, the edges of a ring that start at its vertices `start..end`:
   * x0, y0, x1, y1 of their bounding box, grown by `EPS` (what lies outside is apart from
   * the edges in spite of rounding), the ring, `start` and `end`.
   */
  readonly runs: number[] = [];

  constructor(list: P[][]) {
    this.list = list;
    const half = list.length >> 1;
    this.times = half > 0 && 2 * half === list.length && repeats(list, half) ? 2 : 1;
    for (let k = 0; k < list.length / this.times; k++) {
      const ring = list[k]!;
      for (let start = 0; start < ring.length; start += RUN) {
        const end = Math.min(start + RUN, ring.length);
        let { x: x0, y: y0 } = next(ring, end);
        let x1 = x0;
        let y1 = y0;
        for (let i = start; i < end; i++) {
          const { x, y } = ring[i]!;
          x0 = minf(x0, x);
          y0 = minf(y0, y);
          x1 = maxf(x1, x);
          y1 = maxf(y1, y);
        }
        this.runs.push(x0 - EPS, y0 - EPS, x1 + EPS, y1 + EPS, k, start, end);
      }
    }
  }

  /** The rings without those that repeat others. */
  distinct(): P[][] {
    return this.times === 1 ? this.list : this.list.slice(0, this.list.length / this.times);
  }
}

/** The rings of `list` from `half` on are the same as those before. */
function repeats(list: readonly Ring[], half: number): boolean {
  for (let k = 0; k < half; k++) {
    const a = list[k]!;
    const b = list[half + k]!;
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!a[i]!.eq(b[i]!)) return false;
  }
  return true;
}

/** Vertex `i` of a closed ring, `i` at most its length. */
function next(ring: Ring, i: number): P {
  return ring[i < ring.length ? i : 0]!;
}

/** How often the edges of run `at` pass a point on its right upwards, less how often downwards. */
function turns(rings: Rings, at: number, evenOdd: boolean, px: number, py: number): number {
  const runs = rings.runs;
  if (py < runs[at + 1]! || py > runs[at + 3]! || px > runs[at + 2]!) return 0;
  const ring = rings.list[runs[at + 4]!]!;
  const end = runs[at + 6]!;
  let a = ring[runs[at + 5]!]!;
  // all of the run is on the right: its edges pass the point like one from end to end
  if (px < runs[at]!) return rises(a.y, next(ring, end).y, py);
  let w = 0;
  for (let i = runs[at + 5]! + 1; i <= end; i++) {
    const b = next(ring, i);
    w += turn(a.x, a.y, b.x, b.y, evenOdd, px, py);
    a = b;
  }
  return w;
}

/** How an edge passes a point on its right: upwards 1, downwards −1, not at all 0. */
function turn(ax: number, ay: number, bx: number, by: number, evenOdd: boolean, px: number, py: number): number {
  const up = rises(ay, by, py);
  if (up === 0) return 0;
  return (evenOdd ? px < ax + ((py - ay) / (by - ay)) * (bx - ax) : up * orientXY(ax, ay, bx, by, px, py) > 0) ? up : 0;
}

/** How a way between two heights passes the height `y`: upwards 1, downwards −1, else 0. */
function rises(from: number, to: number, y: number): number {
  return (to > y ? 1 : 0) - (from > y ? 1 : 0);
}

/** {@link turnsAll} of edges that are not alike to all points. */
const DIFFER = 2;

/**
 * How often edges between two heights in a box (`bx0`… grown by `EPS`) pass a point of the
 * rectangle `x0`… on its right, if they are apart from it and all its points are alike.
 */
function turnsAll(from: number, to: number, bx0: number, by0: number, bx1: number, by1: number, x0: number, y0: number, x1: number, y1: number): number {
  if (y1 < by0 || y0 > by1 || x0 > bx1) return 0;
  return x1 < bx0 && from > y0 === from > y1 && to > y0 === to > y1 ? rises(from, to, y0) : DIFFER;
}

/** A point with the winding number `w` of the distinct rings lies in the polygon. */
export function covers(rings: Rings, evenOdd: boolean, w: number): boolean {
  return evenOdd ? w % 2 !== 0 && rings.times === 1 : w !== 0;
}

/** The edges of run `at` come as near to a point as `d`. */
function comesNear(rings: Rings, at: number, px: number, py: number, d: number): boolean {
  const runs = rings.runs;
  const h = d + EPS;
  if (runs[at]! > px + h || runs[at + 2]! < px - h || runs[at + 1]! > py + h || runs[at + 3]! < py - h) return false;
  const ring = rings.list[runs[at + 4]!]!;
  const end = runs[at + 6]!;
  let a = ring[runs[at + 5]!]!;
  for (let i = runs[at + 5]! + 1; i <= end; i++) {
    const b = next(ring, i);
    if (!segMissesXY(a.x, a.y, b.x, b.y, px - h, py - h, px + h, py + h) && distPointSegXY(px, py, a.x, a.y, b.x, b.y) <= d) return true;
    a = b;
  }
  return false;
}

/** What {@link nearest} looks for: the point a, segment ab, the sides of the rectangle from a to b, or that rectangle. */
const POINT = 0;
const SEGMENT = 1;
const SIDES = 2;
const RECT = 3;

/**
 * The smallest square of a distance between an edge and what `to` says, but `m2` at most. It
 * starts with the nearest run, so that most others can be passed over.
 */
function nearest(rings: Rings, to: number, ax: number, ay: number, bx: number, by: number, m2: number): number {
  const x0 = to === SEGMENT ? minf(ax, bx) : ax;
  const y0 = to === SEGMENT ? minf(ay, by) : ay;
  const x1 = to === SEGMENT ? maxf(ax, bx) : bx;
  const y1 = to === SEGMENT ? maxf(ay, by) : by;
  const { list, runs } = rings;
  const n = runs.length;
  let first = 0;
  if (n > STRIDE) {
    let d2 = Infinity;
    for (let at = 0; at < n; at += STRIDE) {
      const g = rectDist2XY(runs[at]!, runs[at + 1]!, runs[at + 2]!, runs[at + 3]!, x0, y0, x1, y1);
      if (g < d2) {
        first = at;
        d2 = g;
      }
    }
  }
  // the nearest run, then the others in order
  for (let k = -STRIDE; k < n; k += STRIDE) {
    if (k === first || (k < 0 && n === 0)) continue;
    const at = k < 0 ? first : k;
    if (k >= 0 && rectDist2XY(runs[at]!, runs[at + 1]!, runs[at + 2]!, runs[at + 3]!, x0, y0, x1, y1) > m2) continue;
    const ring = list[runs[at + 4]!]!;
    const end = runs[at + 6]!;
    let p = ring[runs[at + 5]!]!;
    for (let i = runs[at + 5]! + 1; i <= end; i++) {
      const q = next(ring, i);
      if (to === POINT) m2 = minf(m2, dist2PointSegXY(ax, ay, p.x, p.y, q.x, q.y));
      else if (!apart(p, q, x0, y0, x1, y1, m2)) {
        const d2 =
          to === SEGMENT
            ? dist2SegSegXY(ax, ay, bx, by, p.x, p.y, q.x, q.y)
            : to === SIDES
              ? dist2SegSidesXY(p.x, p.y, q.x, q.y, x0, y0, x1, y1)
              : dist2SegRectXY(p.x, p.y, q.x, q.y, x0, y0, x1, y1);
        m2 = minf(m2, d2);
      }
      p = q;
    }
  }
  return m2;
}

/** The bounding box of the edge `ab` is farther from a rectangle than the square root of `m2`, beyond rounding. */
function apart(a: P, b: P, x0: number, y0: number, x1: number, y1: number, m2: number): boolean {
  const g = rectDist2XY(minf(a.x, b.x) - EPS, minf(a.y, b.y) - EPS, maxf(a.x, b.x) + EPS, maxf(a.y, b.y) + EPS, x0, y0, x1, y1);
  return g > m2;
}

/**
 * Signed area (shoelace), positive for counter-clockwise rings in math orientation
 * (clockwise on screen with y down).
 */
export function signedArea(ring: Ring): number {
  const n = ring.length;
  if (n < 3) return 0;
  let s = 0;
  for (let i = 0; i < n; i++) {
    const a = ring[i]!;
    const b = ring[(i + 1) % n]!;
    s += a.x * b.y - b.x * a.y;
  }
  return s * 0.5;
}

/**
 * Turns every hole (ring after the first) against the outer ring, so that the non-zero
 * rule cuts it out whichever way it was given (spec §3.2).
 */
export function orientHoles(rings: P[][]): void {
  if (rings.length === 0) return;
  const outer = signedArea(rings[0]!);
  for (let i = 1; i < rings.length; i++) {
    if (signedArea(rings[i]!) * outer > 0) rings[i]!.reverse();
  }
}

/**
 * Turns the rings of a polygon so that the non-zero rule fills what the polygon's own rule
 * fills, wound positively: the rings of several polygons taken together then fill their
 * union.
 */
export function orientRings(rings: P[][], evenOdd: boolean): void {
  if (!evenOdd) {
    let sum = 0;
    for (const r of rings) sum += signedArea(r);
    if (sum < 0) for (const r of rings) r.reverse();
    return;
  }
  // a hole lies in an odd number of the other rings
  const holes = rings.map((ring, i) => {
    const around = rings.filter((r, k) => k !== i && winding(r, ring[0]!) % 2 !== 0);
    return around.length % 2 === 1;
  });
  rings.forEach((r, i) => {
    if (signedArea(r) < 0 !== holes[i]) r.reverse();
  });
}

/**
 * The outline of a line drawn with a round pen of radius `r`, as rings for the non-zero
 * rule: one around an open line, one along each side of a closed one. Its bends and ends
 * are round within the larger of 0.25 px and 1 % of `r`.
 */
export function strokeRings(line: readonly P[], r: number, closed: boolean): P[][] {
  const eq = (a: P, b: P): boolean => a.x === b.x && a.y === b.y;
  const walk = line.filter((p, i) => i === 0 || !eq(p, line[i - 1]!));
  if (closed && walk.length > 1 && eq(walk[0]!, walk[walk.length - 1]!)) walk.pop();
  if (walk.length === 0) return [];
  if (walk.length === 1) walk.push(walk[0]!.add(new P(EPS, 0))); // a dot
  const back = walk.slice().reverse();
  if (closed) return [leftSide(walk, r), leftSide(back, r)];
  return [leftSide(walk.concat(back.slice(1, -1)), r)];
}

/** The left side (on screen) of a closed walk drawn with a round pen of radius `r`. */
function leftSide(walk: readonly P[], r: number): P[] {
  const tol = maxf(0.25, 0.01 * r);
  const n = walk.length;
  const out: P[] = [];
  for (let i = 0; i < n; i++) {
    const p = walk[i]!;
    const e0 = p.sub(walk[(i + n - 1) % n]!);
    const e1 = walk[(i + 1) % n]!.sub(p);
    const d0 = e0.norm();
    const d1 = e1.norm();
    // the points beside `p` on the two edges
    const a = new P(d0.y, -d0.x).mul(r);
    const b = new P(d1.y, -d1.x).mul(r);
    const left = d0.cross(d1) < 0;
    const k = 1 + d0.dot(d1);
    // The sides of the two edges meet at `r/cos` of half the turn from `p`; in a left turn
    // that shortens both by `r·tan` of it.
    const meet = left ? -d0.cross(d1) * r < 0.5 * minf(e0.len(), e1.len()) * k : 2 * r * r < (r + tol) * (r + tol) * k;
    if (meet) {
      out.push(p.add(a.add(b).mul(1 / k)));
    } else if (left) {
      // too short for it: by way of `p`, both keep a half that is wound positively
      out.push(p.add(a), p, p.add(b));
    } else {
      const m = d0.sub(d1).norm().mul(r);
      out.push(p.add(a));
      arc(p, a, m, tol, out);
      out.push(p.add(m));
      arc(p, m, b, tol, out);
      out.push(p.add(b));
    }
  }
  return out;
}

/** The points between `c + a` and `c + b` that keep the arc around `c` within `tol`. */
function arc(c: P, a: P, b: P, tol: number, out: P[]): void {
  const r = a.len();
  const s = a.add(b);
  if (r - 0.5 * s.len() > tol) {
    const m = s.norm().mul(r);
    arc(c, a, m, tol, out);
    out.push(c.add(m));
    arc(c, m, b, tol, out);
  }
}

/** Winding number of `p` with respect to one ring. */
export function winding(ring: Ring, p: P): number {
  const n = ring.length;
  let w = 0;
  for (let i = 0; i < n; i++) {
    const a = ring[i]!;
    const b = ring[(i + 1) % n]!;
    w += turn(a.x, a.y, b.x, b.y, false, p.x, p.y);
  }
  return w;
}

/** Point-in-polygon for multi-ring polygons with the non-zero or even-odd rule. */
export function contains(rings: Rings, evenOdd: boolean, p: P): boolean {
  return containsXY(rings, evenOdd, p.x, p.y);
}

/** {@link contains} on scalars. */
export function containsXY(rings: Rings, evenOdd: boolean, px: number, py: number): boolean {
  let w = 0;
  for (let at = 0; at < rings.runs.length; at += STRIDE) w += turns(rings, at, evenOdd, px, py);
  return covers(rings, evenOdd, w);
}

/** The polygon's boundary comes as near to a point as `d` ({@link distBoundary} is at most `d`). */
export function nearBoundaryXY(rings: Rings, px: number, py: number, d: number): boolean {
  for (let at = 0; at < rings.runs.length; at += STRIDE) if (comesNear(rings, at, px, py, d)) return true;
  return false;
}

/** The runs and the edges (ax, ay, bx, by) left in {@link reachXY}. */
const LEFT: number[] = [];
const EDGES: number[] = [];

/**
 * How far the polygon (closed) goes from (`ox`, `oy`), a point in it, in direction (`dx`, `dy`):
 * a bisection between 0 and `far` for a place where it ends.
 */
export function reachXY(rings: Rings, evenOdd: boolean, ox: number, oy: number, dx: number, dy: number, far: number): number {
  let lo = 0;
  let hi = far;
  // the runs (`n`), and once they are few their edges (`m` numbers), that are not alike to all
  // points between `lo` and `hi`, and the winding number that the others give each of these points
  const { list, runs } = rings;
  let n = 0;
  let m = 0;
  let w = 0;
  for (let at = 0; at < runs.length; at += STRIDE) LEFT[n++] = at;
  for (let step = 0; step < 48; step++) {
    if (n > 0 || m > 4) {
      const ax = ox + dx * lo;
      const ay = oy + dy * lo;
      const bx = ox + dx * hi;
      const by = oy + dy * hi;
      const x0 = minf(ax, bx);
      const y0 = minf(ay, by);
      const x1 = maxf(ax, bx);
      const y1 = maxf(ay, by);
      let k = 0;
      for (let i = 0; i < n; i++) {
        const at = LEFT[i]!;
        const ring = list[runs[at + 4]!]!;
        const from = ring[runs[at + 5]!]!.y;
        const t = turnsAll(from, next(ring, runs[at + 6]!).y, runs[at]!, runs[at + 1]!, runs[at + 2]!, runs[at + 3]!, x0, y0, x1, y1);
        if (t === DIFFER) LEFT[k++] = at;
        else w += t;
      }
      n = k;
      if (n < 3) {
        for (let i = 0; i < n; i++) m = pushEdges(rings, LEFT[i]!, m);
        n = 0;
      }
      k = 0;
      for (let i = 0; i < m; i += 4) {
        const ax = EDGES[i]!;
        const ay = EDGES[i + 1]!;
        const bx = EDGES[i + 2]!;
        const by = EDGES[i + 3]!;
        const t = turnsAll(ay, by, minf(ax, bx) - EPS, minf(ay, by) - EPS, maxf(ax, bx) + EPS, maxf(ay, by) + EPS, x0, y0, x1, y1);
        if (t === DIFFER) {
          EDGES[k] = ax;
          EDGES[k + 1] = ay;
          EDGES[k + 2] = bx;
          EDGES[k + 3] = by;
          k += 4;
        } else w += t;
      }
      m = k;
    }
    const mid = (lo + hi) * 0.5;
    const px = ox + dx * mid;
    const py = oy + dy * mid;
    let t = w;
    for (let i = 0; i < n; i++) t += turns(rings, LEFT[i]!, evenOdd, px, py);
    for (let i = 0; i < m; i += 4) t += turn(EDGES[i]!, EDGES[i + 1]!, EDGES[i + 2]!, EDGES[i + 3]!, evenOdd, px, py);
    let inside = covers(rings, evenOdd, t);
    for (let i = 0; i < n && !inside; i++) inside = comesNear(rings, LEFT[i]!, px, py, 0);
    for (let i = 0; i < m && !inside; i += 4) inside = dist2PointSegXY(px, py, EDGES[i]!, EDGES[i + 1]!, EDGES[i + 2]!, EDGES[i + 3]!) <= 0;
    if (inside) lo = mid;
    else hi = mid;
  }
  return lo;
}

/** Appends the edges of run `at` to {@link EDGES} at `m`; the new end. */
function pushEdges(rings: Rings, at: number, m: number): number {
  const ring = rings.list[rings.runs[at + 4]!]!;
  const end = rings.runs[at + 6]!;
  let a = ring[rings.runs[at + 5]!]!;
  for (let i = rings.runs[at + 5]! + 1; i <= end; i++) {
    const b = next(ring, i);
    EDGES[m] = a.x;
    EDGES[m + 1] = a.y;
    EDGES[m + 2] = b.x;
    EDGES[m + 3] = b.y;
    m += 4;
    a = b;
  }
  return m;
}

/** The edges of `rings`. */
export function* edges(rings: readonly Ring[]): Generator<[P, P]> {
  for (const r of rings) for (let i = 0; i < r.length; i++) yield [r[i]!, next(r, i + 1)];
}

/**
 * Where the ray from `o` along the unit vector `d` crosses the boundary for the last time
 * or, if it misses the polygon, the boundary point nearest to `o`.
 */
export function lastCrossing(rings: readonly Ring[], o: P, d: P): P {
  let far = -1;
  for (const [a, b] of edges(rings)) {
    // on which side of the ray's line the ends lie
    const u = d.cross(a.sub(o));
    const v = d.cross(b.sub(o));
    if (u > 0 !== v > 0) far = maxf(far, d.dot(a.add(b.sub(a).mul(u / (u - v))).sub(o)));
  }
  return far >= 0 ? o.add(d.mul(far)) : closestPoint(rings, o);
}

/** The point of the boundary nearest to `p`. */
export function closestPoint(rings: readonly Ring[], p: P): P {
  let best = Infinity;
  let near = p;
  for (const [a, b] of edges(rings)) {
    const c = closestOnSeg(p, a, b);
    if (p.dist(c) < best) {
      best = p.dist(c);
      near = c;
    }
  }
  return near;
}

/** Distance from `p` to the polygon boundary (unsigned). */
export function distBoundary(rings: Rings, p: P): number {
  return distBoundaryXY(rings, p.x, p.y);
}

/** {@link distBoundary} on scalars. */
export function distBoundaryXY(rings: Rings, px: number, py: number): number {
  return Math.sqrt(nearest(rings, POINT, px, py, px, py, Infinity));
}

function cmpPoints(a: P, b: P): number {
  return cmpF64(a.x, b.x) || cmpF64(a.y, b.y);
}

function orientP(a: P, b: P, c: P): number {
  return orientXY(a.x, a.y, b.x, b.y, c.x, c.y);
}

/**
 * Convex hull (Andrew's monotone chain). Returns vertices counter-clockwise in math
 * orientation, without collinear points. Deterministic for identical input.
 */
export function convexHull(points: readonly P[]): P[] {
  const all: P[] = [];
  for (let i = 0; i < points.length; i++) {
    const p = points[i]!;
    if (p.isFinite()) all.push(p);
  }
  all.sort(cmpPoints); // stable, like Rust's sort_by
  // dedup: drop consecutive equal points
  const pts: P[] = [];
  for (let i = 0; i < all.length; i++) {
    const p = all[i]!;
    if (pts.length === 0 || !pts[pts.length - 1]!.eq(p)) pts.push(p);
  }
  if (pts.length < 3) return pts;
  const lower: P[] = [];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]!;
    while (lower.length >= 2 && orientP(lower[lower.length - 2]!, lower[lower.length - 1]!, p) <= 0) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper: P[] = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i]!;
    while (upper.length >= 2 && orientP(upper[upper.length - 2]!, upper[upper.length - 1]!, p) <= 0) {
      upper.pop();
    }
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  for (let i = 0; i < upper.length; i++) lower.push(upper[i]!);
  return lower;
}

/** The open rectangle `r` intersects the polygon's interior (overlap > `EPS`). */
export function overlapsRect(rings: Rings, evenOdd: boolean, bbox: Rect, r: Rect): boolean {
  if (!bbox.overlaps(r)) return false;
  // inner = r.inflate(-EPS)
  const d = -EPS;
  const ix0 = r.x0 - d;
  const iy0 = r.y0 - d;
  const ix1 = r.x1 + d;
  const iy1 = r.y1 + d;
  if (!(ix1 >= ix0 && iy1 >= iy0)) return false;
  // 1. A polygon edge passes through the rectangle interior.
  let corner = false;
  const { list, runs } = rings;
  for (let at = 0; at < runs.length; at += STRIDE) {
    if (runs[at]! > ix1 || runs[at + 2]! < ix0 || runs[at + 1]! > iy1 || runs[at + 3]! < iy0) continue;
    const ring = list[runs[at + 4]!]!;
    const start = runs[at + 5]!;
    const end = runs[at + 6]!;
    let a = ring[start]!;
    if (start === 0 && a.x >= ix0 && a.x <= ix1 && a.y >= iy0 && a.y <= iy1) corner = true;
    for (let i = start + 1; i <= end; i++) {
      const b = next(ring, i);
      if (!segMissesXY(a.x, a.y, b.x, b.y, ix0, iy0, ix1, iy1) && segOverlapsRectXY(a.x, a.y, b.x, b.y, ix0, iy0, ix1, iy1)) return true;
      a = b;
    }
  }
  // 2. No edge enters the rectangle: either the polygon is inside the rectangle (then a
  //    vertex of a ring is), or the rectangle is inside the polygon or disjoint.
  return corner || containsXY(rings, evenOdd, (ix0 + ix1) * 0.5, (iy0 + iy1) * 0.5);
}

/**
 * Rectangle `r` lies completely inside the polygon (with clearance `pad` from the
 * boundary).
 */
export function containsRect(rings: Rings, evenOdd: boolean, r: Rect, pad: number): boolean {
  // rr = r.inflate(pad); corners top-left, top-right, bottom-right, bottom-left
  const x0 = r.x0 - pad;
  const y0 = r.y0 - pad;
  const x1 = r.x1 + pad;
  const y1 = r.y1 + pad;
  if (!containsXY(rings, evenOdd, x0, y0)) return false;
  if (!containsXY(rings, evenOdd, x1, y0)) return false;
  if (!containsXY(rings, evenOdd, x1, y1)) return false;
  if (!containsXY(rings, evenOdd, x0, y1)) return false;
  const { list, runs } = rings;
  for (let at = 0; at < runs.length; at += STRIDE) {
    if (runs[at]! > x1 || runs[at + 2]! < x0 || runs[at + 1]! > y1 || runs[at + 3]! < y0) continue;
    const ring = list[runs[at + 4]!]!;
    const end = runs[at + 6]!;
    let a = ring[runs[at + 5]!]!;
    for (let i = runs[at + 5]! + 1; i <= end; i++) {
      const p = a;
      const b = next(ring, i);
      a = b;
      if (segMissesXY(p.x, p.y, b.x, b.y, x0, y0, x1, y1)) continue;
      // Any boundary edge entering the rectangle invalidates containment.
      if (segOverlapsRectXY(p.x, p.y, b.x, b.y, x0, y0, x1, y1)) return false;
      for (let c = 0; c < 4; c++) {
        const cx = cornerX(c, x0, x1);
        const cy = cornerY(c, y0, y1);
        if (segCrossProperXY(p.x, p.y, b.x, b.y, cx, cy, cornerX(c + 1, x0, x1), cornerY(c + 1, y0, y1))) return false;
      }
    }
  }
  return true;
}

/** Distance between the polygon (as an area) and a rectangle; 0 if they overlap or touch. */
export function distRect(rings: Rings, evenOdd: boolean, bbox: Rect, r: Rect): number {
  if (overlapsRect(rings, evenOdd, bbox, r)) return 0;
  return Math.sqrt(nearest(rings, SIDES, r.x0, r.y0, r.x1, r.y1, Infinity));
}

/** Distance between the polygon (as an area) and the segment `ab`; 0 if they touch. */
export function distSegmentXY(rings: Rings, evenOdd: boolean, ax: number, ay: number, bx: number, by: number): number {
  if (containsXY(rings, evenOdd, ax, ay) || containsXY(rings, evenOdd, bx, by)) return 0;
  return Math.sqrt(nearest(rings, SEGMENT, ax, ay, bx, by, Infinity));
}

/** A polylabel cell: center, half size, signed distance, potential, sequence number. */
interface Cell {
  c: P;
  h: number;
  d: number;
  max: number;
  seq: number;
}

/** Rust `Cell::cmp`: max-heap on potential; ties: lower sequence number first. */
function cellCmp(a: Cell, b: Cell): number {
  const c = cmpF64(a.max, b.max);
  if (c !== 0) return c;
  return b.seq < a.seq ? -1 : b.seq > a.seq ? 1 : 0;
}

/** Binary max-heap of cells under {@link cellCmp} (pop order equals Rust's `BinaryHeap`). */
class CellHeap {
  private readonly a: Cell[] = [];

  push(c: Cell): void {
    const a = this.a;
    let i = a.length;
    a.push(c);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (cellCmp(a[i]!, a[p]!) <= 0) break;
      const t = a[i]!;
      a[i] = a[p]!;
      a[p] = t;
      i = p;
    }
  }

  pop(): Cell | null {
    const a = this.a;
    if (a.length === 0) return null;
    const top = a[0]!;
    const last = a.pop()!;
    if (a.length > 0) {
      a[0] = last;
      let i = 0;
      const n = a.length;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < n && cellCmp(a[l]!, a[m]!) > 0) m = l;
        if (r < n && cellCmp(a[r]!, a[m]!) > 0) m = r;
        if (m === i) break;
        const t = a[i]!;
        a[i] = a[m]!;
        a[m] = t;
        i = m;
      }
    }
    return top;
  }
}

/** Starting cells of {@link polylabel} at most (beyond, the cells grow). */
export const POLYLABEL_START_CELLS = 4096;

/** Refinement iterations of {@link polylabel}: `clamp(POLYLABEL_EDGE_WORK / edges, 256, 100000)`. */
export const POLYLABEL_EDGE_WORK = 50_000_000;

/**
 * Polylabel: the pole of inaccessibility (point inside the polygon farthest from its
 * boundary), with the given precision. Returns the point and its distance.
 *
 * Deterministic: the queue is ordered by (potential, insertion index).
 */
export function polylabel(rings: Rings, evenOdd: boolean, precision: number): [P, number] {
  return polylabelWithout(rings, evenOdd, [], precision);
}

/**
 * Refinement iterations of {@link polylabelWithout} at most where polygons are cut out. What
 * is left around a smaller polygon is a ring, as far from its sides all around: the search
 * has a place on it long before it has seen that there is no better one.
 */
export const OWN_PART_STEPS = 128;

/**
 * {@link polylabel} of the polygon without the polygons `cut` (non-zero fill): the point of
 * that part farthest from its boundary (spec §6.5), as far as {@link OWN_PART_STEPS} find
 * it. The distance is 0 when nothing is left.
 */
export function polylabelWithout(rings: Rings, evenOdd: boolean, cut: readonly Rings[], precision: number): [P, number] {
  const { list } = rings;
  const bb = bboxOf(list.length > 0 ? list[0]! : []);
  if (bb.isEmpty()) return [new P(0, 0), 0];
  const w = bb.w();
  const h = bb.h();
  let cell = minf(w, h);
  if (cell <= 0) return [bb.center(), 0];
  // at most about POLYLABEL_START_CELLS starting cells (extreme aspect ratios); a cell
  // larger than the short side leaves one row of max(w, h) / cell cells
  if ((w / cell) * (h / cell) > POLYLABEL_START_CELLS) {
    cell = maxf(Math.sqrt((w * h) / POLYLABEL_START_CELLS), maxf(w, h) / POLYLABEL_START_CELLS);
  }
  const sqrt2 = Math.SQRT2;
  const mk = (c: P, h: number, d: number, seq: number): Cell => ({ c, h, d, max: d + h * sqrt2, seq });
  const boxes = cut.map((k) => bboxOf(k.list.flat()));
  // the signed distance of a point in polygons that are cut out from the boundary of what
  // is left (null: it is in none): it is as far outside as it is deep in the one it is
  // deepest in, whatever the polygon and the other ones are (where provinces fill a
  // country, no point is elsewhere)
  const deep = (c: P): number | null => {
    let m: number | null = null;
    // (the largest first: a point in a smaller one is mostly deeper in a larger one)
    for (let at = cut.length - 1; at >= 0; at--) {
      const k = cut[at]!;
      if (boxes[at]!.containsPoint(c) && containsXY(k, false, c.x, c.y)) {
        const d = -distBoundaryXY(k, c.x, c.y);
        m = m === null ? d : minf(m, d);
      }
    }
    return m;
  };
  // what `m`, the distance of a point in none of them from the boundary of what is left of
  // the polygon so far, becomes without the `at`-th of `cut` too: an edge of it counts only
  // when nearer (so one whose bounding box is as far away changes nothing)
  const beside = (m: number, at: number, c: P): number => {
    const bb = boxes[at]!;
    if (m > 0 && rectDist2XY(bb.x0, bb.y0, bb.x1, bb.y1, c.x, c.y, c.x, c.y) < m * m) {
      const d2 = nearest(cut[at]!, POINT, c.x, c.y, c.x, c.y, m * m);
      if (d2 < m * m) return Math.sqrt(d2);
    }
    return m;
  };
  // Initial best: centroid, then bbox center (their sequence number u64::MAX is never
  // compared: they are not queued).
  const place = (c: P): Cell => {
    let d = distBoundaryXY(rings, c.x, c.y);
    if (!containsXY(rings, evenOdd, c.x, c.y)) return mk(c, 0, -d, Infinity);
    const within = deep(c);
    if (within !== null) return mk(c, 0, within, Infinity);
    for (let k = cut.length - 1; k >= 0; k--) d = beside(d, k, c);
    return mk(c, 0, d, Infinity);
  };
  let best = place(ringCentroid(list[0]!));
  const m = bb.center();
  const bc = place(m);
  if (bc.d > best.d) best = bc;
  // no point in a ring is farther from it than the middle of a box is from its sides
  const most = minf(minf(m.x - bb.x0, bb.x1 - m.x), minf(m.y - bb.y0, bb.y1 - m.y));
  if (list.length === rings.times && best.d >= most) return [best.c, best.d];
  // Cells that can neither win nor be refined are not queued: `best` only gets better.
  const useless = (c: Cell): boolean => c.d <= best.d && c.max - best.d <= precision;
  const queue = new CellHeap();
  const add = (c: P, h: number, seq: number): void => {
    // (a point in polygons that are cut out is not measured against the polygon)
    const inside = cut.length > 0 && containsXY(rings, evenOdd, c.x, c.y);
    const within = inside ? deep(c) : null;
    // (one that is useless inside the polygon is as useless outside)
    const d = within ?? distBoundaryXY(rings, c.x, c.y);
    let cell = mk(c, h, d, seq);
    if (useless(cell)) return;
    if (within === null) {
      if (!(inside || (cut.length === 0 && containsXY(rings, evenOdd, c.x, c.y)))) {
        cell = mk(c, h, -d, seq);
        if (useless(cell)) return;
      } else {
        // (what is left of a useless cell is not looked at)
        for (let k = cut.length - 1; k >= 0; k--) {
          cell = mk(c, h, beside(cell.d, k, c), seq);
          if (useless(cell)) return;
        }
      }
    }
    queue.push(cell);
  };
  let seq = 0;
  const half = cell * 0.5;
  let y = bb.y0;
  while (y < bb.y1) {
    let x = bb.x0;
    while (x < bb.x1) {
      add(new P(x + half, y + half), half, seq);
      seq += 1;
      x += cell;
    }
    y += cell;
  }
  // bounded work: each iteration evaluates 4 cells, each O(edges)
  let edges = 0;
  for (const r of list) edges += r.length;
  const maxIterations =
    cut.length === 0
      ? Math.min(Math.max(Math.trunc(POLYLABEL_EDGE_WORK / Math.max(edges, 1)), 256), 100_000)
      : OWN_PART_STEPS;
  let iterations = 0;
  for (let c = queue.pop(); c !== null; c = queue.pop()) {
    iterations += 1;
    if (iterations > maxIterations) break;
    if (c.d > best.d) best = c;
    if (c.max - best.d <= precision) continue;
    const h2 = c.h * 0.5;
    for (let k = 0; k < 4; k++) {
      const dx = k === 0 || k === 2 ? -1 : 1;
      const dy = k < 2 ? -1 : 1;
      add(new P(c.c.x + dx * h2, c.c.y + dy * h2), h2, seq);
      seq += 1;
    }
  }
  return [best.c, maxf(best.d, 0)];
}

/** Area centroid of a ring (falls back to the vertex mean for degenerate rings). */
export function ringCentroid(ring: Ring): P {
  const n = ring.length;
  if (n === 0) return new P(0, 0);
  let a = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < n; i++) {
    const p = ring[i]!;
    const q = ring[(i + 1) % n]!;
    const f = p.x * q.y - q.x * p.y;
    a += f;
    cx += (p.x + q.x) * f;
    cy += (p.y + q.y) * f;
  }
  if (Math.abs(a) < 1e-12) {
    let sx = 0;
    let sy = 0;
    for (let i = 0; i < n; i++) {
      sx = sx + ring[i]!.x;
      sy = sy + ring[i]!.y;
    }
    const k = 1 / n;
    return new P(sx * k, sy * k);
  }
  return new P(cx / (3 * a), cy / (3 * a));
}

/**
 * A polygon has a main axis when its larger principal moment is at least this many times
 * the smaller (an axis ratio of about 1.41).
 */
export const MAIN_AXIS_RATIO = 2.0;

/**
 * The main axis of a polygon with oppositely wound holes (spec §6.5): the direction of
 * its largest second moment of area about its centroid, as an angle in degrees in
 * (−90, 90], clockwise on screen from the x axis. Null for a polygon without one: a
 * degenerate polygon, or one whose larger principal moment is less than
 * {@link MAIN_AXIS_RATIO} times the smaller. The moments are taken about `origin` (a point
 * near the polygon, which keeps the sums small) and moved to the centroid.
 */
export function mainAxis(rings: readonly Ring[], origin: P): number | null {
  let a = 0;
  let cx = 0;
  let cy = 0;
  let ixx = 0;
  let iyy = 0;
  let ixy = 0;
  for (const ring of rings) {
    const n = ring.length;
    for (let i = 0; i < n; i++) {
      const p0 = ring[i]!;
      const q0 = ring[(i + 1) % n]!;
      const px = p0.x - origin.x;
      const py = p0.y - origin.y;
      const qx = q0.x - origin.x;
      const qy = q0.y - origin.y;
      const f = px * qy - qx * py;
      a += f;
      cx += (px + qx) * f;
      cy += (py + qy) * f;
      ixx += (px * px + px * qx + qx * qx) * f;
      iyy += (py * py + py * qy + qy * qy) * f;
      ixy += (px * qy + 2.0 * px * py + 2.0 * qx * qy + qx * py) * f;
    }
  }
  if (!(Math.abs(a) > 1e-12)) return null;
  // area = a / 2; first moments / 6, second moments / 12 (the mixed one / 24)
  cx = cx / (3.0 * a);
  cy = cy / (3.0 * a);
  const mxx = ixx / (6.0 * a) - cx * cx;
  const myy = iyy / (6.0 * a) - cy * cy;
  const mxy = ixy / (12.0 * a) - cx * cy;
  const d = mxx - myy;
  const t = Math.sqrt(d * d + 4.0 * mxy * mxy);
  const hi = (mxx + myy + t) * 0.5;
  const lo = (mxx + myy - t) * 0.5;
  if (!(Number.isFinite(hi) && lo > 0 && hi >= MAIN_AXIS_RATIO * lo)) return null;
  return 0.5 * atan2Deg(2.0 * mxy, d);
}

/**
 * A ring cut to a rectangle (Sutherland–Hodgman: against the left, right, top and bottom
 * side in this order; a vertex on a side counts as inside). Where the ring leaves the
 * rectangle, the result runs along its sides instead: inside the rectangle the polygon
 * covers the same points, with the same winding, and its boundary is the same (spec §6.5).
 * Empty when nothing of the ring is left.
 */
export function clipRing(ring: Ring, r: Rect): P[] {
  let pts: readonly P[] = ring;
  for (let side = 0; side < 4; side++) {
    if (pts.length === 0) break;
    const inside = (q: P): boolean => (side === 0 ? q.x >= r.x0 : side === 1 ? q.x <= r.x1 : side === 2 ? q.y >= r.y0 : q.y <= r.y1);
    const cut = (a: P, b: P): P =>
      side === 0
        ? new P(r.x0, a.y + ((b.y - a.y) * (r.x0 - a.x)) / (b.x - a.x))
        : side === 1
          ? new P(r.x1, a.y + ((b.y - a.y) * (r.x1 - a.x)) / (b.x - a.x))
          : side === 2
            ? new P(a.x + ((b.x - a.x) * (r.y0 - a.y)) / (b.y - a.y), r.y0)
            : new P(a.x + ((b.x - a.x) * (r.y1 - a.y)) / (b.y - a.y), r.y1);
    const n = pts.length;
    const out: P[] = [];
    for (let i = 0; i < n; i++) {
      const a = pts[(i + n - 1) % n]!;
      const b = pts[i]!;
      if (inside(b)) {
        if (!inside(a)) out.push(cut(a, b));
        out.push(b);
      } else if (inside(a)) out.push(cut(a, b));
    }
    pts = out;
  }
  return pts === ring ? ring.slice() : (pts as P[]);
}

/**
 * The room of rectangle `r` inside the polygon: its distance from the polygon's boundary
 * (0 when an edge touches or crosses it), but `cap` at most. For a rectangle inside the
 * polygon.
 */
export function roomRectWithin(rings: Rings, r: Rect, cap: number): number {
  // (a little more than `cap`, which is exact for a room that is not smaller)
  const far = cap + EPS;
  return minf(cap, Math.sqrt(nearest(rings, RECT, r.x0, r.y0, r.x1, r.y1, far * far)));
}

/**
 * Total absolute area of a multi-ring polygon under its fill rule, approximated by the
 * signed-area sum for non-zero (outer minus holes when holes are oppositely oriented)
 * and by |outer| − Σ|holes| for even-odd.
 */
export function area(rings: readonly Ring[], evenOdd: boolean): number {
  if (rings.length === 0) return 0;
  if (evenOdd) {
    let a = Math.abs(signedArea(rings[0]!));
    for (let k = 1; k < rings.length; k++) a -= Math.abs(signedArea(rings[k]!));
    return maxf(a, 0);
  }
  let s = 0;
  for (let k = 0; k < rings.length; k++) s += signedArea(rings[k]!);
  return Math.abs(s);
}
