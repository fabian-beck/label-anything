/**
 * Polygon utilities: area, containment, hull, distances, intersection tests, polylabel
 * (port of `rust/crates/la-core/src/geom/polygon.rs`).
 *
 * A polygon is a list of rings (`P[][]`); rings are implicitly closed. With the non-zero
 * rule the first ring is usually the outer boundary and the rest are holes (their
 * orientation does not matter for even-odd).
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
  distPointSegXY,
  distSegRectXY,
  orientXY,
  segCrossProperXY,
  segMissesXY,
  segOverlapsRectXY,
  segSegDistXY,
} from "./index.js";

/** A ring: implicitly closed list of vertices. */
export type Ring = readonly P[];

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
  return windingXY(ring, p.x, p.y);
}

function windingXY(ring: Ring, px: number, py: number): number {
  const n = ring.length;
  let w = 0;
  for (let i = 0; i < n; i++) w += turn(ring[i]!, ring[(i + 1) % n]!, false, px, py);
  return w;
}

/**
 * What the edge `ab` adds to the winding number of a point: ±1 when it passes the row of the
 * point on one side of it (with the even-odd rule, which only counts edges, always 1).
 */
function turn(a: P, b: P, evenOdd: boolean, px: number, py: number): number {
  if (evenOdd) {
    if (a.y > py === b.y > py) return 0;
    return px < a.x + ((py - a.y) / (b.y - a.y)) * (b.x - a.x) ? 1 : 0;
  }
  if (a.y <= py) return b.y > py && orientXY(a.x, a.y, b.x, b.y, px, py) > 0 ? 1 : 0;
  return b.y <= py && orientXY(a.x, a.y, b.x, b.y, px, py) < 0 ? -1 : 0;
}

/** Whether a point with the winding number `w` (even-odd: the number of edges) is inside. */
export function fills(w: number, evenOdd: boolean): boolean {
  return evenOdd ? w % 2 !== 0 : w !== 0;
}

/** Point-in-polygon for multi-ring polygons with the non-zero or even-odd rule. */
export function contains(rings: readonly Ring[], evenOdd: boolean, p: P): boolean {
  return containsXY(rings, evenOdd, p.x, p.y);
}

/** {@link contains} on scalars. */
export function containsXY(rings: readonly Ring[], evenOdd: boolean, px: number, py: number): boolean {
  let w = 0;
  for (let k = 0; k < rings.length; k++) {
    const r = rings[k]!;
    const n = r.length;
    for (let i = 0; i < n; i++) w += turn(r[i]!, r[(i + 1) % n]!, evenOdd, px, py);
  }
  return fills(w, evenOdd);
}

/**
 * How far the ray from `o`, a point of the polygon, runs along the unit vector `(dx, dy)`
 * until it leaves it: 48 halvings of `0..far` for a point that is inside or on an edge.
 */
export function exitRay(rings: readonly Ring[], evenOdd: boolean, o: P, dx: number, dy: number, far: number): number {
  let lo = 0;
  let hi = far;
  // The edges (both ends of each) that can still tell points of `lo..hi` apart, and what the
  // others add to the winding number of all of them.
  const open: P[] = [];
  for (const r of rings) for (let i = 0; i < r.length; i++) open.push(r[i]!, r[(i + 1) % r.length]!);
  let rest = 0;
  for (let step = 0; step < 48; step++) {
    const mid = (lo + hi) * 0.5;
    const x = o.x + dx * mid;
    const y = o.y + dy * mid;
    let w = rest;
    for (let k = 0; k < open.length; k += 2) w += turn(open[k]!, open[k + 1]!, evenOdd, x, y);
    let inside = fills(w, evenOdd);
    for (let k = 0; k < open.length && !inside; k += 2) {
      const a = open[k]!;
      const b = open[k + 1]!;
      inside = distPointSegXY(x, y, a.x, a.y, b.x, b.y) === 0;
    }
    if (inside) lo = mid;
    else hi = mid;
    const px = o.x + dx * lo;
    const py = o.y + dy * lo;
    const qx = o.x + dx * hi;
    const qy = o.y + dy * hi;
    let n = 0;
    for (let k = 0; k < open.length; k += 2) {
      const a = open[k]!;
      const b = open[k + 1]!;
      // no point of `lo..hi` is on the edge's line, nor in the row of one of its ends
      const u = orientXY(a.x, a.y, b.x, b.y, px, py);
      const v = orientXY(a.x, a.y, b.x, b.y, qx, qy);
      const tol = EPS * a.dist(b);
      if ((minf(u, v) > tol || maxf(u, v) < -tol) && a.y > py === a.y > qy && b.y > py === b.y > qy) {
        rest += turn(a, b, evenOdd, px, py);
      } else {
        open[n] = a;
        open[n + 1] = b;
        n += 2;
      }
    }
    open.length = n;
  }
  return lo;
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
export function distBoundary(rings: readonly Ring[], p: P): number {
  return distBoundaryXY(rings, p.x, p.y);
}

/** {@link distBoundary} on scalars. */
export function distBoundaryXY(rings: readonly Ring[], px: number, py: number): number {
  let m = Infinity;
  for (let k = 0; k < rings.length; k++) {
    const r = rings[k]!;
    const n = r.length;
    for (let i = 0; i < n; i++) {
      const a = r[i]!;
      const b = r[(i + 1) % n]!;
      m = minf(m, distPointSegXY(px, py, a.x, a.y, b.x, b.y));
    }
  }
  return m;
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

/** All edges of a multi-ring polygon as segment pairs `[r[i], r[(i + 1) % n]]`. */
export function* edges(rings: readonly Ring[]): Generator<[P, P]> {
  for (const r of rings) {
    const n = r.length;
    for (let i = 0; i < n; i++) yield [r[i]!, r[(i + 1) % n]!];
  }
}

/** The open rectangle `r` intersects the polygon's interior (overlap > `EPS`). */
export function overlapsRect(rings: readonly Ring[], evenOdd: boolean, bbox: Rect, r: Rect): boolean {
  if (!bbox.overlaps(r)) return false;
  // inner = r.inflate(-EPS)
  const d = -EPS;
  const ix0 = r.x0 - d;
  const iy0 = r.y0 - d;
  const ix1 = r.x1 + d;
  const iy1 = r.y1 + d;
  if (!(ix1 >= ix0 && iy1 >= iy0)) return false;
  // 1. A polygon edge passes through the rectangle interior.
  for (let k = 0; k < rings.length; k++) {
    const ring = rings[k]!;
    const n = ring.length;
    for (let i = 0; i < n; i++) {
      const a = ring[i]!;
      const b = ring[(i + 1) % n]!;
      if (segMissesXY(a.x, a.y, b.x, b.y, ix0, iy0, ix1, iy1)) continue;
      if (segOverlapsRectXY(a.x, a.y, b.x, b.y, ix0, iy0, ix1, iy1)) return true;
    }
  }
  // 2. No edge enters the rectangle: either the rectangle is inside the polygon or
  //    disjoint (or the polygon is inside the rectangle).
  if (containsXY(rings, evenOdd, (ix0 + ix1) * 0.5, (iy0 + iy1) * 0.5)) return true;
  // 3. Polygon inside rectangle: any vertex strictly inside.
  for (let k = 0; k < rings.length; k++) {
    const ring = rings[k]!;
    if (ring.length > 0) {
      const v = ring[0]!;
      if (v.x >= ix0 && v.x <= ix1 && v.y >= iy0 && v.y <= iy1) return true;
    }
  }
  return false;
}

/**
 * Rectangle `r` lies completely inside the polygon (with clearance `pad` from the
 * boundary).
 */
export function containsRect(rings: readonly Ring[], evenOdd: boolean, r: Rect, pad: number): boolean {
  // rr = r.inflate(pad); corners top-left, top-right, bottom-right, bottom-left
  const x0 = r.x0 - pad;
  const y0 = r.y0 - pad;
  const x1 = r.x1 + pad;
  const y1 = r.y1 + pad;
  if (!containsXY(rings, evenOdd, x0, y0)) return false;
  if (!containsXY(rings, evenOdd, x1, y0)) return false;
  if (!containsXY(rings, evenOdd, x1, y1)) return false;
  if (!containsXY(rings, evenOdd, x0, y1)) return false;
  for (let k = 0; k < rings.length; k++) {
    const ring = rings[k]!;
    const n = ring.length;
    for (let i = 0; i < n; i++) {
      const a = ring[i]!;
      const b = ring[(i + 1) % n]!;
      // (an edge whose bounding box misses the rectangle neither enters nor crosses it)
      if (segMissesXY(a.x, a.y, b.x, b.y, x0, y0, x1, y1)) continue;
      // Any boundary edge entering the rectangle invalidates containment.
      if (segOverlapsRectXY(a.x, a.y, b.x, b.y, x0, y0, x1, y1)) return false;
      for (let c = 0; c < 4; c++) {
        const cx = cornerX(c, x0, x1);
        const cy = cornerY(c, y0, y1);
        if (segCrossProperXY(a.x, a.y, b.x, b.y, cx, cy, cornerX(c + 1, x0, x1), cornerY(c + 1, y0, y1))) return false;
      }
    }
  }
  return true;
}

/** Distance between the polygon (as an area) and a rectangle; 0 if they overlap or touch. */
export function distRect(rings: readonly Ring[], evenOdd: boolean, bbox: Rect, r: Rect): number {
  if (overlapsRect(rings, evenOdd, bbox, r)) return 0;
  const { x0, y0, x1, y1 } = r;
  let m = Infinity;
  for (let k = 0; k < rings.length; k++) {
    const ring = rings[k]!;
    const n = ring.length;
    for (let i = 0; i < n; i++) {
      const a = ring[i]!;
      const b = ring[(i + 1) % n]!;
      // (an edge farther than the nearest so far, beyond rounding, cannot be nearer)
      const f = m * (1 + 1e-9);
      if (segMissesXY(a.x, a.y, b.x, b.y, x0 - f, y0 - f, x1 + f, y1 + f)) continue;
      for (let c = 0; c < 4; c++) {
        const cx = cornerX(c, x0, x1);
        const cy = cornerY(c, y0, y1);
        m = minf(m, segSegDistXY(a.x, a.y, b.x, b.y, cx, cy, cornerX(c + 1, x0, x1), cornerY(c + 1, y0, y1)));
      }
    }
  }
  return m;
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

/**
 * Polylabel: the pole of inaccessibility (point inside the polygon farthest from its
 * boundary), with the given precision. Returns the point and its distance.
 *
 * Deterministic: the queue is ordered by (potential, insertion index).
 */
/** Starting cells of {@link polylabel} at most (beyond, the cells grow). */
export const POLYLABEL_START_CELLS = 4096;

/** Refinement iterations of {@link polylabel}: `clamp(POLYLABEL_EDGE_WORK / edges, 256, 100000)`. */
export const POLYLABEL_EDGE_WORK = 50_000_000;

export function polylabel(rings: readonly Ring[], evenOdd: boolean, precision: number): [P, number] {
  const bb = bboxOf(rings.length > 0 ? rings[0]! : []);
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
  const sdist = (p: P): number => {
    const d = distBoundaryXY(rings, p.x, p.y);
    return containsXY(rings, evenOdd, p.x, p.y) ? d : -d;
  };
  const sqrt2 = Math.SQRT2;
  const mk = (c: P, h: number, seq: number): Cell => {
    const d = sdist(c);
    return { c, h, d, max: d + h * sqrt2, seq };
  };
  let seq = 0;
  const queue = new CellHeap();
  const half = cell * 0.5;
  let y = bb.y0;
  while (y < bb.y1) {
    let x = bb.x0;
    while (x < bb.x1) {
      queue.push(mk(new P(x + half, y + half), half, seq));
      seq += 1;
      x += cell;
    }
    y += cell;
  }
  // Initial best: centroid, then bbox center (their sequence number u64::MAX is never
  // compared: they are not queued).
  const centroid = ringCentroid(rings[0]!);
  let best = mk(centroid, 0, Infinity);
  const bc = mk(bb.center(), 0, Infinity);
  if (bc.d > best.d) best = bc;
  // bounded work: each iteration evaluates 4 cells, each O(edges)
  let edges = 0;
  for (const r of rings) edges += r.length;
  const maxIterations = Math.min(Math.max(Math.trunc(POLYLABEL_EDGE_WORK / Math.max(edges, 1)), 256), 100_000);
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
      queue.push(mk(new P(c.c.x + dx * h2, c.c.y + dy * h2), h2, seq));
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
 * (0 when an edge touches or crosses it), but `cap` at most: the edges farther away than
 * the room that counts are skipped by their bounding boxes. For a rectangle inside the
 * polygon.
 */
export function roomRectWithin(rings: readonly Ring[], r: Rect, cap: number): number {
  let m = cap;
  for (let k = 0; k < rings.length; k++) {
    const ring = rings[k]!;
    const n = ring.length;
    for (let i = 0; i < n; i++) {
      const a = ring[i]!;
      const b = ring[(i + 1) % n]!;
      // an edge whose bounding box is no nearer than the nearest edge so far is skipped
      const dx = maxf(maxf(r.x0 - maxf(a.x, b.x), minf(a.x, b.x) - r.x1), 0.0);
      const dy = maxf(maxf(r.y0 - maxf(a.y, b.y), minf(a.y, b.y) - r.y1), 0.0);
      if (dx * dx + dy * dy >= m * m) continue;
      m = minf(m, distSegRectXY(a.x, a.y, b.x, b.y, r.x0, r.y0, r.x1, r.y1));
    }
  }
  return m;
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
