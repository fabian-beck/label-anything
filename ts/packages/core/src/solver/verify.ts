/**
 * Independent verification of the final placement (spec §10.3); port of
 * `rust/crates/la-core/src/solver/verify.rs`.
 *
 * @module
 */

import type { Cand } from "../candidates.js";
import { leadersCross } from "../leaders.js";
import { Omission } from "../model/index.js";
import { Reason, type Solve } from "./index.js";
import { lacksPlace, placeUnit, restore } from "./unit.js";

export interface Verification {
  hardViolations: number;
  leaderCrossings: number;
  priorityInversions: number;
  /** Items removed by the repair step (should never happen). */
  repaired: number[];
}

/**
 * Re-check all hard constraints exactly; repair (remove the lower-priority label of a
 * violating pair) and report.
 */
export function verify(s: Solve): Verification {
  const v: Verification = { hardViolations: 0, leaderCrossings: 0, priorityInversions: 0, repaired: [] };
  const n = s.model.items.length;
  // static feasibility
  for (let i = 0; i < n; i++) {
    const c = s.state.placed[i]!;
    if (c < 0) continue;
    const cand = s.cands[c]!;
    if (!cand.feasible) {
      v.hardViolations += 1;
      v.repaired.push(i);
    }
  }
  for (const i of v.repaired) {
    s.state.unplace(i, s.cands);
    s.reasons[i] = Reason.NoFeasibleCandidate;
  }
  // pairwise conflicts, lower priority loses
  const buf: number[] = [];
  for (;;) {
    let worst = -1;
    for (let i = 0; i < n; i++) {
      const c = s.state.placed[i]!;
      if (c < 0) continue;
      s.state.conflicts(s.cands[c]!, s.cands, s.obs.dynamic, i, buf);
      for (const j of buf) {
        const lose = s.pri.prio[i]!.rank > s.pri.prio[j]!.rank ? i : j;
        worst = worst < 0 ? lose : s.pri.prio[lose]!.rank > s.pri.prio[worst]!.rank ? lose : worst;
      }
    }
    if (worst < 0) break;
    v.hardViolations += 1;
    v.repaired.push(worst);
    s.state.unplace(worst, s.cands);
    s.reasons[worst] = Reason.OmittedByPriority;
  }
  // leader crossings (any policy): placed labels with leaders
  const led: Cand[] = [];
  for (let i = 0; i < n; i++) {
    const pid = s.state.placed[i]!;
    if (pid >= 0 && s.cands[pid]!.leaders.length > 0) led.push(s.cands[pid]!);
  }
  for (let a = 0; a < led.length; a++) {
    const ci = led[a]!;
    for (let b = a + 1; b < led.length; b++) {
      const cj = led[b]!;
      if (ci.bbox().touches(cj.bbox()) && leadersCross(ci, cj)) v.leaderCrossings += 1;
    }
  }
  v.priorityInversions = inversions(s);
  return v;
}

/** Count priority inversions (removal test for strict/weighted, prefix property for prefix). */
export function inversions(s: Solve): number {
  const n = s.model.items.length;
  if (s.model.omission === Omission.Prefix) {
    // the labels after the first omitted item that ends the prefix (spec §9.2); a
    // `keep_with` set stands where its first member does
    const { order, prio } = s.pri;
    const end = s.prefixEnd(0);
    return order.slice(end).filter((i) => s.state.placed[i]! >= 0 && prio[s.pri.unit(i)[0]!]!.rank >= end).length;
  }
  let count = 0;
  const holders = s.budgetHolders();
  const buf: number[] = [];
  for (let h = 0; h < n; h++) if (s.pri.setOf[h]! < 0 && inverted(s, h, holders, null, buf)) count += 1;
  // a `keep_with` set as a whole: whether the priority repair would give it places
  for (const set of s.pri.sets) {
    if (!set.every((i) => lacksPlace(s, i))) continue;
    const [before, failed] = placeUnit(s, set, holders, false);
    if (failed < 0 && before.length > set.length) count += 1;
    restore(s, before);
  }
  return count;
}

/**
 * Whether item `h` is omitted (by priority, or without a feasible candidate) although only
 * labels of strictly lower key keep one of its usable candidates from it, by standing in
 * its way or by their share of the budget: the removal test of strict
 * omission (spec §9.2). `holders`: `Solve.budgetHolders`. With `only`, the test is made
 * over these of its candidates.
 */
export function inverted(
  s: Solve,
  h: number,
  holders: readonly number[],
  only: readonly number[] | null,
  buf: number[],
): boolean {
  if (s.state.placed[h]! >= 0) return false;
  const rh = s.reasons[h];
  if (rh !== Reason.OmittedByPriority && rh !== Reason.NoFeasibleCandidate) return false;
  const keyH = s.pri.prio[h]!.key;
  const below = s.budgetBelow(h, holders);
  const ids = only ?? s.byItem[h]!.slice();
  for (const c of ids) {
    // cheap rejection first: a conflict with a higher- or equal-key label
    let cand = s.cands[c]!;
    if (cand.evaluated && !cand.feasible) continue;
    if (s.state.firstConflict(cand, s.cands, s.obs, h, keyH) >= 0) continue;
    s.ensureEval(c);
    cand = s.cands[c]!;
    if (!cand.feasible) continue;
    s.state.conflicts(cand, s.cands, s.obs.dynamic, h, buf);
    // placeable once the (strictly) lower-key labels in its way are removed
    if (
      buf.every((j) => s.pri.prio[j]!.key > keyH) &&
      (buf.length > 0 || !s.budgetAllows()) &&
      s.budgetAllows(below.length)
    )
      return true;
  }
  return false;
}
