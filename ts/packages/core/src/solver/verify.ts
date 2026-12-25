/**
 * Independent verification of the final placement (spec §10.3); port of
 * `rust/crates/la-core/src/solver/verify.rs`.
 *
 * @module
 */

import type { Cand } from "../candidates.js";
import { leadersCross } from "../leaders.js";
import { cmpF64 } from "../math.js";
import { Omission } from "../model/index.js";
import { unit } from "../priority.js";
import { Reason, type Solve } from "./index.js";
import { pairConflict } from "./state.js";

/** The most candidates the search for the places of a `keep_with` set rejects (spec §10.3). */
const SET_STEPS = 10_000;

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
    // the labels after the first omitted item that ends the prefix (spec §9.2), a
    // `keep_with` set at its first member
    const end = s.prefixEnd(0);
    const after = (i: number): boolean => s.pri.prio[unit(s.pri, i)[0]!]!.rank >= end;
    return s.state.placed.filter((c, i) => c >= 0 && after(i)).length;
  }
  let count = 0;
  const holders = s.budgetHolders();
  const buf: number[] = [];
  // (a `keep_with` set once)
  for (let h = 0; h < n; h++) if (unit(s.pri, h)[0] === h && inverted(s, h, holders, buf)) count += 1;
  return count;
}

/**
 * Whether item `h` is omitted (by priority, or without a feasible candidate) although only
 * labels of strictly lower key keep one of its usable candidates from it, by standing in
 * its way or by their share of the budget: the removal test of strict
 * omission (spec §9.2). A `keep_with` set is tested as a whole, by any of its members.
 * `holders`: `Solve.budgetHolders`.
 */
export function inverted(s: Solve, h: number, holders: readonly number[], buf: number[]): boolean {
  const members = unit(s.pri, h);
  const set = members.length > 1;
  for (const m of members) {
    const r = s.reasons[m];
    const open = r === Reason.OmittedByPriority || r === Reason.NoFeasibleCandidate || (set && r === Reason.KeepWith);
    if (s.state.placed[m]! >= 0 || !open) return false;
  }
  if (set) {
    const places = setPlaces(s, members, holders, () => true);
    return places !== null && places[1].length > 0;
  }
  const below = s.budgetBelow(h, holders);
  for (const c of s.byItem[h]!.slice()) {
    // placeable once the (strictly) lower-key labels in its way are removed
    if (overLower(s, h, c, buf) && (buf.length > 0 || !s.budgetAllows()) && s.budgetAllows(below.length)) return true;
  }
  return false;
}

/**
 * Whether nothing but labels of strictly lower key, put into `way`, keeps the omitted item
 * `h` from its candidate `c`.
 */
export function overLower(s: Solve, h: number, c: number, way: number[]): boolean {
  const prio = s.pri.prio;
  const key = prio[h]!.key;
  // cheap rejection first: a conflict with a higher- or equal-key label
  const cand = s.cands[c]!;
  if ((cand.evaluated && !cand.feasible) || s.state.firstConflict(cand, s.cands, s.obs, h, key) >= 0) return false;
  s.ensureEval(c);
  if (!cand.feasible) return false;
  s.state.conflicts(cand, s.cands, s.obs.dynamic, h, way);
  return way.every((j) => prio[j]!.key > key);
}

/**
 * Places for all members of the omitted `keep_with` set `set`, free of each other and of
 * every label but those of strictly lower key that `mayLeave`, and the labels that leave
 * for them (spec §10.3): those in the way with their own sets, then with a budget the least
 * important ones (`holders`: `Solve.budgetHolders`). Each member in turn takes its cheapest
 * place over the fewest labels, and the next one when it is in the way of a later member
 * that finds none.
 */
export function setPlaces(
  s: Solve,
  set: readonly number[],
  holders: readonly number[],
  mayLeave: (j: number) => boolean,
): [number[], number[]] | null {
  const places: [number, number[]][][] = [];
  const way: number[] = [];
  for (const i of set) {
    const own: [number, number[]][] = [];
    for (const c of s.byItem[i]!.slice()) {
      if (overLower(s, i, c, way) && way.every(mayLeave)) own.push([c, way.slice()]);
    }
    if (own.length === 0) return null;
    own.sort(
      ([a, wa], [b, wb]) => wa.length - wb.length || cmpF64(s.cands[a]!.cost, s.cands[b]!.cost) || a - b,
    );
    places.push(own);
  }
  // depth first: `at[k]` is the place of the k-th member under trial, `met[k]` the members
  // before it that are in the way of its places
  const at = new Array<number>(set.length).fill(0);
  const met = set.map((): number[] => []);
  let k = 0;
  let steps = 0;
  while (k < set.length) {
    if (at[k] === places[k]!.length) {
      if (met[k]!.length === 0) return null;
      // back to the last of these, which the others are then in the way of as well
      const back = met[k]!.reduce((a, b) => (b > a ? b : a));
      for (const q of met[k]!) if (q !== back && !met[back]!.includes(q)) met[back]!.push(q);
      k = back;
      at[k]! += 1;
      continue;
    }
    const c = s.cands[places[k]![at[k]!]![0]]!;
    let q = 0;
    while (q < k) {
      const d = s.cands[places[q]![at[q]!]![0]]!;
      if (pairConflict(d, c, s.obs.dynamic, s.state.spacing(set[q]!, set[k]!))) break;
      q += 1;
    }
    if (q < k) {
      if (!met[k]!.includes(q)) met[k]!.push(q);
      at[k]! += 1;
      steps += 1;
      if (steps > SET_STEPS) {
        s.gaveUp = true;
        return null;
      }
    } else {
      k += 1;
      if (k < set.length) {
        at[k] = 0;
        met[k] = [];
      }
    }
  }
  const taken = places.map((own, q) => own[at[q]!]!);
  const out: number[] = [];
  for (const [, w] of taken) for (const j of w) if (!out.includes(j)) out.push(j);
  s.addPartners(out);
  // the budget must have room for the whole set
  const max = s.model.maxLabels;
  const fits = (): boolean => max === null || s.state.nPlaced + set.length <= max + out.length;
  for (const j of s.budgetBelow(set[0]!, holders)) {
    if (fits()) break;
    if (!out.includes(j) && mayLeave(j)) {
      out.push(j);
      s.addPartners(out);
    }
  }
  return fits() ? [taken.map(([c]) => c), out] : null;
}
