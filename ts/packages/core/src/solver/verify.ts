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
import { lacksPlace, overLower, setPlaces } from "./unit.js";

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
      if (!ci.bbox().inflate(s.state.rootGap).touches(cj.bbox())) continue;
      if (leadersCross(ci, cj, s.state.spacing(ci.item, cj.item))) v.leaderCrossings += 1;
    }
  }
  v.priorityInversions = inversions(s);
  return v;
}

/** Count priority inversions (removal test for strict/weighted, prefix property for prefix). */
export function inversions(s: Solve): number {
  const n = s.model.items.length;
  if (s.model.omission === Omission.Prefix) {
    // the labels after the first omitted item that ends the prefix (spec §9.2)
    return s.pri.order.slice(s.prefixEnd(0)).filter((i) => s.state.placed[i]! >= 0).length;
  }
  let count = 0;
  const holders = s.budgetHolders();
  const buf: number[] = [];
  // (a `keep_with` set once)
  for (let h = 0; h < n; h++) if (s.pri.unit(h)[0] === h && inverted(s, h, holders, null, buf)) count += 1;
  return count;
}

/**
 * Whether item `h` is omitted (by priority, or without a feasible candidate) although only
 * labels of strictly lower key keep one of its usable candidates from it, by standing in
 * its way or by their share of the budget: the removal test of strict
 * omission (spec §9.2). A `keep_with` set is tested as a whole, by any of its members.
 * `holders`: `Solve.budgetHolders`. With `only`, the test of an item is made over these of
 * its candidates.
 */
export function inverted(
  s: Solve,
  h: number,
  holders: readonly number[],
  only: readonly number[] | null,
  buf: number[],
): boolean {
  const unit = s.pri.unit(h);
  if (!unit.every((m) => lacksPlace(s, m))) return false;
  if (unit.length > 1) {
    const places = setPlaces(s, unit, holders, () => true);
    return places !== null && places[1].length > 0;
  }
  const below = s.budgetBelow(h, holders);
  for (const c of only ?? s.byItem[h]!.slice()) {
    // placeable once the (strictly) lower-key labels in its way are removed
    if (overLower(s, h, c, buf) && (buf.length > 0 || !s.budgetAllows()) && s.budgetAllows(below.length)) return true;
  }
  return false;
}
