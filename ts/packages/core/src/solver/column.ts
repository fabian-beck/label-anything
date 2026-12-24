/**
 * What the column passes share (the boundary columns of spec §6.6, the fan columns of
 * spec §6.8): the test of a column, stacking, slot assignment and the work budget; port of
 * `rust/crates/la-core/src/solver/column.rs`.
 *
 * @module
 */

import type { Cand } from "../candidates.js";
import { clampf, cmpF64, maxf } from "../math.js";
import type { Solve } from "./index.js";

/**
 * Label evaluations of a column pass (the boundary fill, the fan pass): at least this many,
 * or this many per item.
 */
export const WORK_MIN = 20000;
export const WORK_PER_ITEM = 20;

/** The labels of a column, and why it does not fit. */
export interface Laid {
  cands: [number, Cand][];
  /** The first placed label in the way that may join the column (-1: none). */
  joins: number;
  /**
   * Without one, the member that fails (-1: none): the first that has a label, else the one of
   * the lowest priority.
   */
  fails: number;
}

/** Whether a column fits. */
export function fits(l: Laid): boolean {
  return l.joins < 0 && l.fails < 0;
}

/**
 * Test the labels `fresh` of a column one after the other against everything else placed, the
 * members' own labels lifted meanwhile. Ends at a placed label in the way that may join the
 * column (`joins`): the column is laid out again with it. Evaluates all labels of a column
 * that fits, but only those that the answer depends on when it does not, as most columns do.
 */
export function fit(s: Solve, fresh: [number, Cand][], joins: (k: number) => boolean): Laid {
  const state = s.state;
  const saved: [number, number][] = [];
  for (const [j] of fresh) {
    const c = state.placed[j]!;
    if (c >= 0) saved.push([j, c]);
  }
  const ink = state.labelAreaSum;
  for (const [j] of saved) state.unplace(j, s.cands);
  const base = s.cands.length;
  let joining = -1;
  // the labels with nothing in their way, placed without knowing whether they are usable
  const placedNow: [number, Cand][] = [];
  for (let at = 0; at < fresh.length && joining < 0; at++) {
    const [j, c] = fresh[at]!;
    while (c.feasible) {
      const k = state.firstConflict(c, s.cands, s.obs, j, Infinity);
      if (k < 0) {
        state.place(j, s.cands.push(c) - 1, s.cands);
        placedNow.push(fresh[at]!);
        break;
      }
      const p = placedNow.findIndex((x) => x[0] === k);
      if (p >= 0) {
        // a label of the column is in the way if it is usable
        if (!usable(s, k, placedNow[p]![1])) {
          state.unplace(k, s.cands);
          placedNow.splice(p, 1);
          continue;
        }
      } else if (joins(k) && usable(s, j, c)) {
        joining = k;
        break;
      }
      c.feasible = false;
    }
  }
  for (const [j] of placedNow) state.unplace(j, s.cands);
  s.cands.length = base;
  for (const [j, c] of saved) state.place(j, c, s.cands);
  state.labelAreaSum = ink;
  if (joining >= 0) return { cands: fresh, joins: joining, fails: -1 };
  // the member that would leave the column first is tested first
  const rank = (j: number): number => (state.placed[j]! >= 0 ? Infinity : s.pri.prio[j]!.rank);
  const order = fresh.slice().sort(([a], [b]) => cmpF64(rank(b), rank(a)));
  const failing = order.find(([j, c]) => !usable(s, j, c));
  return { cands: fresh, joins: -1, fails: failing === undefined ? -1 : failing[0] };
}

/** Whether the label `c` of item `j` is usable: evaluated, if nothing told it before. */
function usable(s: Solve, j: number, c: Cand): boolean {
  if (c.feasible && !c.evaluated) s.evaluator.evalUsable(c, s.variants[j]![c.variant]!);
  return c.feasible;
}

/**
 * Lay out and test a column of `members` with `lay`: with their labels at full size and,
 * when that fails and the ladder shrank one, at their placed sizes. Counts as `pass.work`.
 */
export function sized(
  s: Solve,
  pass: { work: number },
  members: readonly number[],
  lay: (full: boolean) => Laid,
): Laid {
  pass.work = Math.max(0, pass.work - members.length);
  const laid = lay(true);
  if (fits(laid) || !s.anyShrunk(members)) return laid;
  pass.work = Math.max(0, pass.work - members.length);
  return lay(false);
}

/**
 * Whether the labels `cands` (replacing the members' own) keep the label area within
 * `priority.budget.max_ink_fraction`.
 */
export function withinInk(s: Solve, cands: readonly [number, Cand][]): boolean {
  const f = s.model.maxInkFraction;
  const whole = s.model.inkArea();
  if (f === null || whole === null) return true;
  let ink = s.state.labelAreaSum;
  for (const [j, c] of cands) {
    const p = s.state.placed[j]!;
    if (p >= 0) ink -= s.cands[p]!.rect.area();
    ink += c.rect.area();
  }
  return ink / maxf(whole, 1e-9) <= f;
}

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
export function hungarian(cost: readonly ArrayLike<number>[]): number[] {
  const n = cost.length;
  // the potentials, the row of every column, and the column before it on the path
  const u = new Float64Array(n);
  const v = new Float64Array(n);
  const rowOf = new Int32Array(n).fill(-1);
  const before = new Int32Array(n).fill(-1);
  // the least reduced cost of each column, and the potentials of the columns not reached
  // yet; −∞ keeps a reached one out
  const slack = new Float64Array(n);
  const open = new Float64Array(n);
  const reached: number[] = [];
  for (let i = 0; i < n; i++) {
    slack.fill(Infinity);
    open.set(v);
    reached.length = 0;
    let j = -1;
    let delta = 0;
    for (;;) {
      const row = j < 0 ? i : rowOf[j]!;
      if (row < 0) break;
      const c = cost[row]!;
      const ui = u[row]!;
      let least = Infinity;
      let at = 0;
      for (let k = 0; k < n; k++) {
        // (lowered by the step before)
        let d = slack[k]! - delta;
        const cur = c[k]! - ui - open[k]!;
        if (cur < d) {
          d = cur;
          before[k] = j;
        }
        slack[k] = d;
        if (d < least) {
          least = d;
          at = k;
        }
      }
      // no free column at a finite cost: the search would never end
      if (least === Infinity) return Array.from({ length: n }, (_, k) => k);
      j = at;
      delta = least;
      u[i]! += delta;
      for (let k = 0; k < reached.length; k++) {
        const r = reached[k]!;
        u[rowOf[r]!]! += delta;
        v[r]! -= delta;
      }
      reached.push(j);
      slack[j] = Infinity;
      open[j] = -Infinity;
    }
    while (before[j]! >= 0) {
      rowOf[j] = rowOf[before[j]!]!;
      j = before[j]!;
    }
    rowOf[j] = i;
  }
  const assign = new Array<number>(n).fill(0);
  for (let j = 0; j < n; j++) assign[rowOf[j]!] = j;
  return assign;
}
