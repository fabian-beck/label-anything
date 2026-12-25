/**
 * The places of an area's label outside the area: over its edge and beside its outline (spec
 * §6.5, ADR placement/areas), for an area that is its own mark ({@link Item.bare}); port of
 * `rust/crates/la-core/src/outside.rs`.
 *
 * @module
 */

import { Cand, Kind } from "./candidates.js";
import { P, Rect } from "./geom/index.js";
import * as polygon from "./geom/polygon.js";
import { GridSpec } from "./grid/index.js";
import { MaskRaster } from "./grid/raster.js";
import type { SplitScratch } from "./grid/regions.js";
import type { Variant } from "./labels.js";
import { keepsToPositions, nearestPosition } from "./leaders.js";
import { ceilFast, clampf, cmpF64, floorFast, len2d, maxf, minf, toIndex } from "./math.js";
import { type Area, InternalPolicy, type Item, type Model } from "./model/index.js";
import { MAX_FOREIGN, type Obstacles } from "./obstacles.js";

/** The grid of places over an area's edge has about this many samples at most. */
const SAMPLES = 4096;

/** The least share of a label over the edge that lies on its area. */
const MIN_OWN = 0.25;

/** The largest share of its area that a label over the edge hides. */
const MAX_HIDDEN = 0.5;

/** Most steps between the places along one side of an area. */
const MAX_STEPS = 128;

/** The share of a label at a center in other regions, `null` where it cannot be. */
type Foreign = (c: P) => number | null;

/** The labels of one size outside an area. */
class Frame {
  readonly hw: number;
  readonly hh: number;
  /**
   * The polygon's bounding box; in a window only as far as labels that touch the working
   * extent can meet it.
   */
  readonly bb: Rect;
  /** Half the diagonal of the box all centers lie in: the scale of a label's distance from the pole. */
  readonly radius: number;
  readonly rings: readonly P[][];

  constructor(
    readonly item: Item,
    readonly area: Area,
    v: Variant,
    view: Rect | null,
  ) {
    this.hw = v.w * 0.5;
    this.hh = v.h * 0.5;
    const o = item.len.offset;
    const all = area.shape.bbox();
    if (view === null) this.bb = all;
    else {
      const gx = v.w + o + 1;
      const gy = v.h + o + 1;
      this.bb = all.intersection(new Rect(view.x0 - gx, view.y0 - gy, view.x1 + gx, view.y1 + gy));
    }
    this.radius = 0.5 * len2d(all.w() + v.w + 2 * o, all.h() + v.h + 2 * o);
    this.rings = area.shape.kind === "polygon" ? area.shape.poly.rings.list : [];
  }

  rect(c: P): Rect {
    return Rect.fromCenter(c, this.hw, this.hh);
  }

  /** The distance of `c` from `p` relative to the area's size. */
  far(c: P, p: P): number {
    return this.radius > 0 ? c.dist(p) / this.radius : 0;
  }

  /** The distance of `c` from the pole relative to the area's size. */
  off(c: P): number {
    return this.far(c, this.area.pole);
  }

  /** The part of the label at `c` that lies in the area (px²). */
  own(c: P): number {
    const r = this.rect(c);
    return polygon.area(
      this.rings.map((ring) => polygon.clipRing(ring, r)),
      false,
    );
  }

  /** The candidate at `c`, of which `own` px² lie in the area (0: beside it). */
  cand(vi: number, v: Variant, c: P, own: number, foreign: number): Cand | null {
    const p = nearestPosition(this.item, c.sub(this.area.pole));
    if (p === null) return null;
    const share = own > 0 ? own / maxf(v.w * v.h, 1e-9) : 0;
    const cd = new Cand(this.item.index, vi, v.level, Kind.Adjacent, p[0], own > 0 ? 0 : p[1], this.rect(c));
    cd.inside = maxf(1 - share, 0) + foreign + this.off(c);
    return cd;
  }

  /**
   * The centers over the area's edge, the best first, with their share in other regions (spec
   * §6.5): of the grid's samples that `foreign` accepts the one that lacks least, improved, and
   * the best of each of the 3 × 3 cells of their bounding box.
   */
  over(step: number, foreign: Foreign): [P, number][] {
    const { bb, hw, hh } = this;
    // the area's coverage, for the boxes of all samples
    const cell = maxf(maxf(0.5 * hh, 1), Math.sqrt((bb.w() * bb.h()) / (4 * SAMPLES)));
    const grid = GridSpec.covering(bb, cell);
    const mask = new MaskRaster(grid);
    mask.polygon(this.rings, false);
    const sat = mask.intoSat();
    const size = maxf(4 * hw * hh, 1e-9);
    const most = MAX_HIDDEN * polygon.area(this.rings, false);
    const lack = (c: P): number | null => {
      const own = sat.coveredArea(grid, this.rect(c));
      if (own < MIN_OWN * size || own > most) return null;
      const f = foreign(c);
      return f === null ? null : 1 - own / size + f + this.off(c);
    };
    const pts: [P, number][] = [];
    const sample = (c: P): void => {
      const g = lack(c);
      if (g !== null) pts.push([c, g]);
    };
    sample(this.area.pole);
    const x0 = bb.x0 - hw + step;
    let y = bb.y0 - hh + step;
    while (y < bb.y1 + hh) {
      let x = x0;
      while (x < bb.x1 + hw) {
        sample(new P(x, y));
        // coordinates so large that a step no longer changes them
        if (x + step <= x) break;
        x += step;
      }
      if (y + step <= y) break;
      y += step;
    }
    if (pts.length === 0) return [];
    let best = 0;
    let sb = Rect.EMPTY;
    for (let k = 0; k < pts.length; k++) {
      if (pts[k]![1] < pts[best]![1]) best = k;
      sb = sb.addPoint(pts[k]![0]);
    }
    const cells: ([number, number] | null)[] = new Array<null>(9).fill(null);
    for (let k = 0; k < pts.length; k++) {
      const [c, g0] = pts[k]!;
      const col = third(c.x, sb.x0, sb.x1);
      const row = third(c.y, sb.y0, sb.y1);
      const mid = new P(sb.x0 + ((col + 0.5) / 3) * sb.w(), sb.y0 + ((row + 0.5) / 3) * sb.h());
      const g = g0 - this.off(c) + this.far(c, mid);
      const q = 3 * row + col;
      const b = cells[q]!;
      if (b === null || g < b[1]) cells[q] = [k, g];
    }
    const rest: number[] = [];
    for (const b of cells) if (b !== null && b[0] !== best) rest.push(b[0]);
    rest.sort((a, b) => cmpF64(pts[a]![1], pts[b]![1]) || a - b);
    let [c, g] = pts[best]!;
    let s = step * 0.5;
    while (Number.isFinite(s) && s >= 0.5) {
      for (let n = 0; n < 16; n++) {
        let moved = false;
        for (const [dx, dy] of [
          [s, 0],
          [-s, 0],
          [0, s],
          [0, -s],
        ] as const) {
          const q = new P(c.x + dx, c.y + dy);
          const l = lack(q);
          if (l !== null && l < g - 1e-9) {
            c = q;
            g = l;
            moved = true;
            break;
          }
        }
        if (!moved) break;
      }
      s *= 0.5;
    }
    return [c, ...rest.map((k) => pts[k]![0])].map((q) => [q, foreign(q) ?? 0]);
  }

  /**
   * The centers beside the outline (spec §6.5): above, below, left and right of what the area
   * has across from the label, `offset` from it; of each side the best of each third that
   * `foreign` accepts, by ascending lack, with their share in other regions.
   */
  beside(step: number, foreign: Foreign): [P, number][] {
    const { bb, hw, hh } = this;
    const o = this.item.len.offset;
    const all = this.area.shape.bbox();
    // (in a window: the polygon cut to `bb`, which the labels that touch the working extent
    // see as the whole one)
    const whole = bb.x0 === all.x0 && bb.y0 === all.y0 && bb.x1 === all.x1 && bb.y1 === all.y1;
    const rings = whole ? this.rings : this.rings.map((r) => polygon.clipRing(r, bb));
    const pole = this.area.pole;
    // [center, lack, share in other regions]
    const best: ([P, number, number] | null)[] = new Array<null>(12).fill(null);
    for (const upright of [true, false]) {
      // the places along a side: `t` is their coordinate along it
      const lo = upright ? bb.x0 - hw : bb.y0 - hh;
      const hi = upright ? bb.x1 + hw : bb.y1 + hh;
      const half = upright ? hw : hh;
      const across = upright ? hh : hw;
      const n = clampf(ceilFast((hi - lo) / step), 1, MAX_STEPS);
      const last = toIndex(n);
      for (let k = -1; k <= last; k++) {
        const t = k < 0 ? (upright ? pole.x : pole.y) : lo + ((hi - lo) * k) / n;
        const e = extent(rings, t - half - o, t + half + o, upright);
        if (e === null) continue;
        for (let side = 0; side < 2; side++) {
          const u = side === 0 ? e[0] - o - across : e[1] + o + across;
          const c = upright ? new P(t, u) : new P(u, t);
          const off = this.off(c);
          const q = (upright ? 0 : 6) + 3 * side + third(t, lo, hi);
          const b = best[q]!;
          if ((b !== null && off >= b[1]) || !keepsToPositions(this.item, c.x - pole.x, c.y - pole.y)) continue;
          const f = foreign(c);
          if (f !== null && (b === null || f + off < b[1])) best[q] = [c, f + off, f];
        }
      }
    }
    const out: [P, number, number][] = [];
    for (const b of best) if (b !== null) out.push(b);
    // stable, as Rust's sort
    out.sort((a, b) => cmpF64(a[1], b[1]));
    return out.map((b) => [b[0], b[2]]);
  }
}

/** In which third of `lo`–`hi` the value `v` lies. */
function third(v: number, lo: number, hi: number): number {
  return hi > lo ? toIndex(clampf(floorFast((3 * (v - lo)) / (hi - lo)), 0, 2)) : 0;
}

/**
 * How far the polygon reaches up and down (`upright`; else to the left and right) between `a`
 * and `b`: the least and the largest y (x) of its edges there.
 */
function extent(rings: readonly (readonly P[])[], a: number, b: number, upright: boolean): [number, number] | null {
  let lo = Infinity;
  let hi = -Infinity;
  for (const ring of rings) {
    const n = ring.length;
    for (let i = 0; i < n; i++) {
      const p = ring[i]!;
      const q = ring[i + 1 < n ? i + 1 : 0]!;
      let p0 = upright ? p.x : p.y;
      let p1 = upright ? p.y : p.x;
      let q0 = upright ? q.x : q.y;
      let q1 = upright ? q.y : q.x;
      if (p0 > q0) {
        [p0, q0] = [q0, p0];
        [p1, q1] = [q1, p1];
      }
      if (q0 < a || p0 > b) continue;
      const u = p0 < a ? p1 + ((q1 - p1) * (a - p0)) / (q0 - p0) : p1;
      const v = q0 > b ? p1 + ((q1 - p1) * (b - p0)) / (q0 - p0) : q1;
      lo = minf(lo, minf(u, v));
      hi = maxf(hi, maxf(u, v));
    }
  }
  return lo <= hi ? [lo, hi] : null;
}

/**
 * The candidates of variant `vi` outside the area of `item`: over its edge, then beside its
 * outline, where it covers no mark that it may not, reads as the area's (spec §4.8) and, in a
 * window, touches the working extent.
 */
export function outsidePlaces(model: Model, obs: Obstacles, item: Item, vi: number, v: Variant, out: Cand[]): void {
  const area = item.area;
  if (area === null) return;
  const view = model.areaView();
  const f = new Frame(item, area, v, view);
  const bb = f.bb;
  if (bb.isEmpty()) return;
  const step = maxf(maxf(f.hh, 4), Math.sqrt(((bb.w() + v.w) * (bb.h() + v.h)) / SAMPLES));
  const gx = v.w + item.len.offset;
  const gy = v.h + item.len.offset;
  const around = obs.neighbourhood(model, item.index, new Rect(bb.x0 - gx, bb.y0 - gy, bb.x1 + gx, bb.y1 + gy));
  const usable: Foreign = (c) => {
    const r = f.rect(c);
    return (view === null || view.touches(r)) && !obs.coversMark(model, item.index, r) ? around(r) : null;
  };
  const push = (c: Cand | null): void => {
    if (c !== null) out.push(c);
  };
  if (item.internal !== InternalPolicy.Never) for (const [c, foreign] of f.over(step, usable)) push(f.cand(vi, v, c, f.own(c), foreign));
  for (const [c, foreign] of f.beside(step, usable)) push(f.cand(vi, v, c, 0, foreign));
}

/**
 * The warm-start box of an item as a place outside its area: where it lies over the area's
 * edge or at most `offset` + 1 px beside its outline.
 */
export function warmOutside(model: Model, obs: Obstacles, item: Item, vi: number, v: Variant, rect: Rect): Cand | null {
  const area = item.area;
  if (area === null) return null;
  const f = new Frame(item, area, v, null);
  const c = rect.center();
  const own = f.own(c);
  if (!(own > 0 || area.shape.distRect(f.rect(c)) <= item.len.offset + 1)) return null;
  const buf: SplitScratch = { ids: [], areas: [] };
  return f.cand(vi, v, c, own, obs.foreignShare(model, item.index, rect, buf) ?? MAX_FOREIGN);
}
