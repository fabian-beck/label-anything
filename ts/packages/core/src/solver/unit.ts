/**
 * An omitted item or `keep_with` set takes its places from less important labels: the
 * priority repair (spec §10.3) and the removal test of a set (§9.2); port of
 * `rust/crates/la-core/src/solver/unit.rs`.
 *
 * @module
 */

import { Reason, type Solve } from "./index.js";

/** Whether item `i` is omitted for want of a place, for itself or in its `keep_with` set. */
export function lacksPlace(s: Solve, i: number): boolean {
  if (s.state.placed[i]! >= 0) return false;
  // null: removed by the priority repair
  const r = s.reasons[i];
  return r === null || r === Reason.OmittedByPriority || r === Reason.NoFeasibleCandidate || r === Reason.KeepWith;
}

/** A changed item as it was: its candidate (-1: none), its reason and its pin. */
type Before = [item: number, placed: number, reason: Reason | null, pinned: boolean];

/**
 * Give the members of the omitted `unit` (an item, or a `keep_with` set) their places, one
 * after the other, and remove the labels in the way (see {@link repairChoice}). Returns the
 * changed items as they were, and the member that finds no place, or -1. In a `pinned`
 * solve such a member first gets the places that no search gave it, and pinned labels stay.
 */
export function placeUnit(
  s: Solve,
  unit: readonly number[],
  holders: readonly number[],
  pinned: boolean,
): [Before[], number] {
  const before: Before[] = [];
  const note = (i: number): void => {
    before.push([i, s.state.placed[i]!, s.reasons[i]!, s.pinned[i]!]);
    s.reasons[i] = null;
  };
  // a group label has the best key of its members but its own turn: it may yet remove
  // labels that outrank an item visited before it
  const settled = s.model.groups.length === 0;
  for (const h of unit) {
    let best = repairChoice(s, h, holders, pinned);
    if (best === null && pinned && !(settled && s.state.markCovered(h, s.cands))) {
      if (settled) s.completeFree(h);
      else s.complete(h);
      best = repairChoice(s, h, holders, pinned);
    }
    if (best === null) return [before, h];
    const [c, removed] = best;
    for (const j of removed) {
      note(j);
      s.pinned[j] = false;
      s.state.unplace(j, s.cands);
    }
    note(h);
    s.state.place(h, c, s.cands);
  }
  return [before, -1];
}

/** Take back what {@link placeUnit} changed. */
export function restore(s: Solve, before: readonly Before[]): void {
  for (const b of before) s.state.unplace(b[0], s.cands);
  for (const [i, c, reason, pinned] of before) {
    if (c >= 0) s.state.place(i, c, s.cands);
    s.reasons[i] = reason;
    s.pinned[i] = pinned;
  }
}

/**
 * The candidate that omitted item `h` takes in the priority repair and the labels it
 * removes: those of lower priority, each with its `keep_with` set, but in a `pinned` solve
 * none that is pinned; the fewest, then the smallest sum of their gains, then the lowest
 * cost. Where the budget is used up, the least important labels give their share to it
 * (`holders`: `Solve.budgetHolders`).
 */
function repairChoice(s: Solve, h: number, holders: readonly number[], pinned: boolean): [number, number[]] | null {
  const pri = s.pri;
  const keyH = pri.prio[h]!.key;
  const confl: number[] = [];
  const goes = (j: number): boolean => pri.prio[j]!.key > keyH && !(pinned && s.holds(j));
  // with the label at `k` go the others of its set
  const joinSet = (k: number): void => {
    if (pri.setOf[confl[k]!]! >= 0) for (const m of pri.unit(confl[k]!)) if (!confl.includes(m)) confl.push(m);
  };
  const below = s.budgetBelow(h, holders).filter((j) => s.state.placed[j]! >= 0 && goes(j));
  let bestN = 0;
  let bestGain = 0;
  let bestCost = 0;
  let bestC = -1;
  let bestRemoved: number[] = [];
  for (const c of s.byItem[h]!) {
    const cand = s.cands[c]!;
    if (cand.evaluated && !cand.feasible) continue;
    if (s.state.firstConflict(cand, s.cands, s.obs, h, keyH) >= 0) continue;
    s.ensureEval(c);
    if (!cand.feasible) continue;
    s.state.conflicts(cand, s.cands, s.obs.dynamic, h, confl);
    if (!confl.every(goes)) continue;
    for (let k = 0; k < confl.length; k++) joinSet(k);
    for (const j of below) {
      if (s.budgetAllows(confl.length)) break;
      if (confl.includes(j)) continue;
      confl.push(j);
      joinSet(confl.length - 1);
    }
    if (!s.budgetAllows(confl.length)) continue;
    const cost = cand.cost;
    let gain = -0;
    for (const j of confl) gain += pri.prio[j]!.gain;
    const n = confl.length;
    const better =
      bestC < 0 ||
      n < bestN ||
      (n === bestN && (gain < bestGain || (gain === bestGain && (cost < bestCost || (cost === bestCost && c < bestC)))));
    if (better) {
      bestN = n;
      bestGain = gain;
      bestCost = cost;
      bestC = c;
      bestRemoved = confl.slice();
    }
  }
  return bestC < 0 ? null : [bestC, bestRemoved];
}
