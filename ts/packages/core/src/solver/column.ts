/**
 * What the column passes share (the boundary columns of spec §6.6, the fan columns of
 * spec §6.8): stacking, slot assignment and the work budget; port of
 * `rust/crates/la-core/src/solver/column.rs`.
 *
 * @module
 */

import { clampf } from "../math.js";

/**
 * Label evaluations of a column pass (the boundary fill, the fan pass): at least this many,
 * or this many per item.
 */
export const WORK_MIN = 20000;
export const WORK_PER_ITEM = 20;

/**
 * Bounded isotonic stacking: positions `y_i` (sorted order) minimizing Σ (y_i − d_i)²
 * subject to `y_{i+1} − y_i ≥ g_i` and `lo ≤ y_0`, `y_{n−1} ≤ hi` (pool adjacent
 * violators).
 */
export function stack(desired: readonly number[], gaps: readonly number[], lo: number, hi: number): number[] {
  const n = desired.length;
  if (n === 0) return [];
  const offs = new Array<number>(n).fill(0);
  for (let i = 1; i < n; i++) offs[i] = offs[i - 1]! + gaps[i - 1]!;
  const z: number[] = [];
  for (let i = 0; i < n; i++) z.push(desired[i]! - offs[i]!);
  // PAV on z with unit weights: (mean, count)
  const bm: number[] = [];
  const bc: number[] = [];
  for (const v of z) {
    bm.push(v);
    bc.push(1);
    while (bm.length >= 2) {
      const m2 = bm[bm.length - 1]!;
      const c2 = bc[bc.length - 1]!;
      const m1 = bm[bm.length - 2]!;
      const c1 = bc[bc.length - 2]!;
      if (m1 <= m2) break;
      bm.length -= 2;
      bc.length -= 2;
      const c = c1 + c2;
      bm.push((m1 * c1 + m2 * c2) / c);
      bc.push(c);
    }
  }
  const out: number[] = [];
  for (let b = 0; b < bm.length; b++) for (let k = 0; k < bc[b]!; k++) out.push(bm[b]!);
  // constant bounds in z-space: z ≥ lo, z ≤ hi − offs[n−1]
  const zlo = lo;
  const zhi = hi - offs[n - 1]!;
  for (let i = 0; i < n; i++) {
    const clamped = zhi < zlo ? zlo : clampf(out[i]!, zlo, zhi);
    out[i] = clamped + offs[i]!;
  }
  return out;
}

/**
 * Minimum-cost perfect assignment of rows to columns (square cost matrix), Hungarian
 * algorithm with potentials (O(n³)). Ties resolve deterministically by index. A matrix
 * with a row that has no finite cost left (infinite or NaN costs, from geometry beyond
 * what a double holds) has no such assignment: rows keep their columns (the identity).
 */
export function hungarian(cost: readonly (readonly number[])[]): number[] {
  const n = cost.length;
  if (n === 0) return [];
  const inf = Infinity;
  const u = new Array<number>(n + 1).fill(0);
  const v = new Array<number>(n + 1).fill(0);
  const p = new Array<number>(n + 1).fill(0);
  const way = new Array<number>(n + 1).fill(0);
  for (let i = 1; i <= n; i++) {
    p[0] = i;
    let j0 = 0;
    const minv = new Array<number>(n + 1).fill(inf);
    const used = new Array<boolean>(n + 1).fill(false);
    for (;;) {
      used[j0] = true;
      const i0 = p[j0]!;
      let delta = inf;
      let j1 = 0;
      for (let j = 1; j <= n; j++) {
        if (!used[j]) {
          const cur = cost[i0 - 1]![j - 1]! - u[i0]! - v[j]!;
          if (cur < minv[j]!) {
            minv[j] = cur;
            way[j] = j0;
          }
          if (minv[j]! < delta) {
            delta = minv[j]!;
            j1 = j;
          }
        }
      }
      // no free column at a finite cost: the search below would never end
      if (j1 === 0) return Array.from({ length: n }, (_, k) => k);
      for (let j = 0; j <= n; j++) {
        if (used[j]) {
          u[p[j]!] += delta;
          v[j] -= delta;
        } else minv[j] -= delta;
      }
      j0 = j1;
      if (p[j0] === 0) break;
    }
    for (;;) {
      const j1 = way[j0]!;
      p[j0] = p[j1]!;
      j0 = j1;
      if (j0 === 0) break;
    }
  }
  const assign = new Array<number>(n).fill(0);
  for (let j = 1; j <= n; j++) if (p[j]! > 0) assign[p[j]! - 1] = j - 1;
  return assign;
}
