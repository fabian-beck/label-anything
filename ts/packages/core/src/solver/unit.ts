/**
 * What the priority repair (spec §10.3) and the removal test of the verification (§9.2) share:
 * the places that an omitted item or `keep_with` set can take from less important labels; port
 * of `rust/crates/la-core/src/solver/unit.rs`.
 *
 * @module
 */

import { cmpF64 } from "../math.js";
import { Reason, type Solve } from "./index.js";
import { pairConflict } from "./state.js";

/** The most candidates the search for the places of a `keep_with` set rejects (spec §10.3). */
const SET_STEPS = 10_000;

/** Whether item `i` is omitted for want of a place, for itself or in its `keep_with` set. */
export function lacksPlace(s: Solve, i: number): boolean {
  if (s.state.placed[i]! >= 0) return false;
  // null: removed by the priority repair
  const r = s.reasons[i];
  return r === null || r === Reason.OmittedByPriority || r === Reason.NoFeasibleCandidate || r === Reason.KeepWith;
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
