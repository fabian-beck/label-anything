/**
 * Greedy placement with the degradation ladder (spec §10.1, ADR priority/key); port of
 * `rust/crates/la-core/src/solver/greedy.rs`.
 *
 * @module
 */

import type { Cand } from "../candidates.js";
import { envProgress } from "../env.js";
import { type Spacing, candLeadersConflict } from "../leaders.js";
import { cmpF64, minf } from "../math.js";
import { Omission, stepName } from "../model/index.js";
import { AvoidKind, type Dynamic } from "../obstacles.js";
import { keepWithSets } from "../priority.js";
import { IdList } from "../spatial.js";
import { EXPLAIN_CANDIDATES, Reason, type Solve } from "./index.js";
import { leadersHitLabel } from "./state.js";

/**
 * Exact hard conflict between two candidates of different items; `sp`: the spacing rules
 * between their leaders.
 */
export function pairConflict(a: Cand, b: Cand, dy: Dynamic, sp: Spacing): boolean {
  if (dy.labelLabels.kind === AvoidKind.Hard && a.labelOverlapsGap(b, sp.gap)) return true;
  if (dy.leaderLabels.kind === AvoidKind.Hard) {
    if (leadersHitLabel(a, b, sp.gap)) return true;
    if (leadersHitLabel(b, a, sp.gap)) return true;
  }
  return dy.leaderLeaders.kind === AvoidKind.Hard && candLeadersConflict(a, b, sp);
}

/** Number of lookahead-evaluated cheapest candidates. */
const LOOKAHEAD_TOP = 8;

/**
 * Max-heap of `(Reverse(live), Reverse(rank), item)` (Rust `BinaryHeap`): pops the
 * smallest live count, then the smallest rank, then the largest item.
 */
class ItemHeap {
  private live: number[] = [];
  private rank: number[] = [];
  private item: number[] = [];

  clear(): void {
    this.live.length = 0;
    this.rank.length = 0;
    this.item.length = 0;
  }

  /** Entry `a` has priority over entry `b`. */
  private above(a: number, b: number): boolean {
    const la = this.live[a]!;
    const lb = this.live[b]!;
    if (la !== lb) return la < lb;
    const ra = this.rank[a]!;
    const rb = this.rank[b]!;
    if (ra !== rb) return ra < rb;
    return this.item[a]! > this.item[b]!;
  }

  private swap(a: number, b: number): void {
    const l = this.live[a]!;
    this.live[a] = this.live[b]!;
    this.live[b] = l;
    const r = this.rank[a]!;
    this.rank[a] = this.rank[b]!;
    this.rank[b] = r;
    const t = this.item[a]!;
    this.item[a] = this.item[b]!;
    this.item[b] = t;
  }

  push(live: number, rank: number, item: number): void {
    this.live.push(live);
    this.rank.push(rank);
    this.item.push(item);
    let k = this.item.length - 1;
    while (k > 0) {
      const p = (k - 1) >> 1;
      if (!this.above(k, p)) break;
      this.swap(k, p);
      k = p;
    }
  }

  /** Pop the top entry into `POPPED` (`[live, rank, item]`); false when empty. */
  pop(): boolean {
    const n = this.item.length;
    if (n === 0) return false;
    POPPED[0] = this.live[0]!;
    POPPED[1] = this.rank[0]!;
    POPPED[2] = this.item[0]!;
    const last = n - 1;
    if (last > 0) this.swap(0, last);
    this.live.length = last;
    this.rank.length = last;
    this.item.length = last;
    let k = 0;
    for (;;) {
      const l = 2 * k + 1;
      if (l >= last) break;
      const r = l + 1;
      const c = r < last && this.above(r, l) ? r : l;
      if (!this.above(c, k)) break;
      this.swap(c, k);
      k = c;
    }
    return true;
  }
}

const POPPED = new Float64Array(3);

class Greedy {
  /** Per level-0 candidate: feasible, and free of the labels placed so far. */
  alive: Uint8Array;
  /** The number of live candidates per item. */
  live: Int32Array;
  /** Decided items: placed, or omitted with a reason. */
  done: Uint8Array;
  /**
   * The items of the running band by live candidates and rank, with outdated entries of
   * items whose count changed since; and the band's key (-1: none).
   */
  heap = new ItemHeap();
  bandKey = -1;
  /** Scratch of {@link lookahead}: the candidates each item would lose, and those items. */
  killed: Uint32Array;
  touched: number[] = [];
  /** The `keep_with` set of each item, and the members of each set in total order. */
  sets: Int32Array;
  setMembers: number[][] = [];
  /** A label did not fit the label budgets: with `prefix` omission no later one is placed. */
  capReached = false;
  /** Scratch of candidate index queries. */
  ids = new IdList();

  constructor(s: Solve) {
    const n = s.model.items.length;
    this.alive = new Uint8Array(s.nLevel0);
    for (let k = 0; k < s.nLevel0; k++) this.alive[k] = s.cands[k]!.feasible ? 1 : 0;
    this.live = new Int32Array(n);
    this.done = new Uint8Array(n);
    this.killed = new Uint32Array(n);
    this.sets = new Int32Array(n).fill(-1);
  }
}

export function run(s: Solve): void {
  const n = s.model.items.length;
  const g = new Greedy(s);
  for (let k = 0; k < s.nLevel0; k++) if (g.alive[k]) g.live[s.cands[k]!.item] += 1;
  // non-representative group members are labeled by their representative
  for (let i = 0; i < n; i++) {
    if (s.model.isGroupMember(i)) {
      g.done[i] = 1;
      s.reasons[i] = Reason.Grouped;
    }
  }
  keepWithSets(s.model).forEach((set, si) => {
    for (const i of set) g.sets[i] = si;
    g.setMembers.push(set.slice().sort((a, b) => s.pri.prio[a]!.rank - s.pri.prio[b]!.rank));
  });
  // in a window, the points beyond the working extent are marks only (spec §2.3; a member
  // of a `keep_with` set fails with its set)
  for (let i = 0; i < n; i++) {
    if (s.model.isBeyond(i) && !g.done[i] && g.sets[i]! < 0) {
      g.done[i] = 1;
      s.reasons[i] = Reason.Outside;
    }
  }
  // pinned labels (spec §10.1): all of them before any band; with `pin: "yield"` each in
  // its turn, after every more important item has its label
  if (s.model.warmPin && !s.model.warmYield) pin(s, g, s.pri.order.slice());
  // the guard runs from the start of this pass: preparation always completes, and its
  // time must not leave the most important bands unplaced (ADR solver/time-budget)
  const budgetGuard = s.model.solver.guardMs() * 10;
  const started = s.now();
  if (s.model.omission === Omission.Prefix) {
    const order = s.pri.order.slice();
    let cut = false;
    // after the guard, level 0 only (ADR solver/time-budget): the first item without a free level-0
    // position ends the prefix (as below, not one with a covered mark), and the guard of that
    // pass ends it as well
    let finish: number | null = null;
    for (let k = 0; k < order.length; k++) {
      const i = order[k]!;
      if (s.model.warmYield) pin(s, g, [i]);
      if (g.done[i]) continue;
      if (!cut && k % 64 === 63) {
        if (finish === null) {
          if (guardPassed(s, started, budgetGuard)) {
            s.timeGuardHit = true;
            finish = s.now();
          }
        } else if (guardPassed(s, finish, budgetGuard)) {
          cut = true;
        }
      }
      if (s.timeGuardHit && !g.capReached) {
        if (!cut && !placeLevel0(s, g, i) && !g.done[i] && !s.inPrefix(i)) cut = true;
        if (!g.done[i]) {
          g.done[i] = 1;
          s.reasons[i] = Reason.BudgetExhausted;
        }
        continue;
      }
      if (cut || g.capReached) {
        g.done[i] = 1;
        s.reasons[i] = Reason.OmittedByPriority;
        continue;
      }
      // level 0 and then the ladder (spec §10.1), in total order; the first item that
      // fails every step cuts the prefix, unless the label of a more important item covers
      // its mark (spec §9.2) — every member's, for a `keep_with` set
      if (s.trace !== null) s.trace.pick(i, g.live[i]!, "ordered");
      if (!processUnit(s, g, i, true)) {
        const si = g.sets[i]!;
        const unit = si >= 0 ? g.setMembers[si]! : [i];
        if (!unit.every((m) => s.inPrefix(m))) cut = true;
      }
    }
    return;
  }
  // bands in key order; with `pin: "yield"` the bands of the items that had a label first:
  // they settle among themselves, by priority, before a newcomer takes a place
  const [order, had] = bandOrder(s);
  let r = 0;
  while (r < order.length) {
    const key = s.pri.prio[order[r]!]!.key;
    const end = r < had ? had : order.length;
    const band: number[] = [];
    while (r < end && s.pri.prio[order[r]!]!.key === key) {
      band.push(order[r]!);
      r += 1;
    }
    if (s.model.warmYield) pin(s, g, band);
    envProgress(s.env, "greedy", (r - band.length) / order.length);
    if (s.trace !== null) s.trace.band(key, band);
    const cancelled = s.pollCancel();
    if (cancelled || s.timeGuardHit || guardPassed(s, started, budgetGuard)) {
      // (after the guard the undecided items wait for the level-0 pass below)
      s.timeGuardHit = s.timeGuardHit || !cancelled;
      continue;
    }
    // level 0, the most constrained item first, after the labels a warm start keeps; then
    // the ladder in total order. A band that may hit a cap goes through both in total order
    // (caps follow priority)
    const capped = capMayHit(s, band);
    if (!capped && s.model.weights.stability > 0) keepWarm(s, g, band);
    g.bandKey = capped ? -1 : key;
    g.heap.clear();
    for (const i of band) if (!g.done[i]) g.heap.push(capped ? 0 : g.live[i]!, s.pri.prio[i]!.rank, i);
    let tried = 0;
    let ladder = capped;
    for (;;) {
      if (!g.heap.pop()) {
        if (ladder) break;
        ladder = true;
        g.bandKey = -1;
        for (const i of band) if (!g.done[i]) g.heap.push(0, s.pri.prio[i]!.rank, i);
        continue;
      }
      const i = POPPED[2]!;
      if (g.done[i] || (!ladder && POPPED[0]! !== g.live[i])) continue;
      tried += 1;
      if (tried % 64 === 0 && (s.pollCancel() || guardPassed(s, started, budgetGuard))) {
        s.timeGuardHit = s.timeGuardHit || !s.cancelled;
        break;
      }
      if (s.labelCapReached()) {
        g.done[i] = 1;
        s.reasons[i] = Reason.OmittedByPriority;
        continue;
      }
      if (s.trace !== null) s.trace.pick(i, g.live[i]!, capped ? "ordered" : ladder ? "ladder" : "level0");
      if (!processUnit(s, g, i, ladder) && !g.done[i] && s.trace !== null) s.trace.deferred(i);
    }
  }
  if (s.timeGuardHit && !s.cancelled) finishLevel0(s, g, budgetGuard);
  // what a cancellation or the time guard left undecided
  for (let i = 0; i < n; i++) if (!g.done[i]) s.reasons[i] = Reason.BudgetExhausted;
}

/**
 * Warm start: labels placed in the previous solve keep their position when it is still free
 * (stability first; within one band, so priority is unaffected); then a box that a small
 * change blocked takes the nearest free spot along the slider path. Not the labels that a pinned
 * solve frees (spec §10.1): no local search would find them a better place afterwards.
 */
function keepWarm(s: Solve, g: Greedy, band: readonly number[]): void {
  for (const nudge of [false, true]) {
    for (const i of band) {
      if (g.done[i] || g.sets[i]! >= 0 || s.model.frees(i)) continue;
      let c: number | null;
      if (nudge) c = bestNudge(s, i);
      else {
        c = s.warmCand[i] ?? null;
        if (c !== null && !g.alive[c]) c = null;
      }
      if (c !== null && s.budgetAllows(s.cands[c]!)) commit(s, g, i, c);
    }
  }
}

/**
 * The items in the order of their bands, and how many of them come in a first round: all,
 * in total order; with `pin: "yield"` (spec §10.1) the items that had a label, in total
 * order, and then the others.
 */
function bandOrder(s: Solve): [number[], number] {
  const order = s.pri.order.slice();
  if (!s.model.warmYield) return [order, order.length];
  const first = order.filter((i) => s.model.hadLabel(i));
  const rest = order.filter((i) => !s.model.hadLabel(i));
  return [first.concat(rest), first.length];
}

/**
 * Pinned labels (`warm_start.pin`, spec §10.1): the `items`, in their order, keep their
 * warm-start boxes where these are statically feasible, free of the labels placed before
 * them and within the label budgets. Before any band every item, whatever its key; with
 * `pin: "yield"` the items of a band when its turn comes. The box is the level-0
 * warm-start candidate, else that of a ladder variant (a label the previous solve
 * degraded). Not for the members of `keep_with` sets.
 */
function pin(s: Solve, g: Greedy, items: readonly number[]): void {
  for (const i of items) {
    if (g.done[i] || g.sets[i]! >= 0 || !s.model.pins(i)) continue;
    let c: number | null;
    const w = s.warmCand[i];
    if (w !== null && w !== undefined) {
      // (level-0 candidates are tracked: dead once a pinned label is in the way)
      c = g.alive[w] ? w : null;
    } else {
      c = s.warmLadderCandidate(i);
      if (c !== null && !s.state.isFree(s.cands[c]!, s.cands, s.obs, i)) c = null;
    }
    if (c === null) continue;
    if (!s.budgetAllows(s.cands[c]!)) continue;
    commit(s, g, i, c);
    s.pinned[i] = true;
  }
}

/**
 * After the greedy guard (ADR solver/time-budget): the undecided items, in total order, get their
 * best free level-0 candidate — no ladder, no explanation of a failure — until the guard passes
 * once more from the start of this pass; whatever is left is `budget_exhausted`.
 */
function finishLevel0(s: Solve, g: Greedy, guard: number): void {
  const started = s.now();
  const order = s.pri.order.slice();
  let tried = 0;
  for (const i of order) {
    if (g.done[i]) continue;
    tried += 1;
    if (tried % 64 === 0 && (s.pollCancel() || guardPassed(s, started, guard))) break;
    placeLevel0(s, g, i);
  }
}

/**
 * The best free level-0 candidate of undecided item `i`, after the greedy guard
 * (ADR solver/time-budget). Not for members of a `keep_with` set (placed together or not at
 * all). A cap that the candidate would exceed omits the item; any other failure leaves it
 * undecided.
 */
function placeLevel0(s: Solve, g: Greedy, i: number): boolean {
  if (g.sets[i]! >= 0) return false;
  const c = bestLevel0(s, g, i);
  return c !== null && commitWithinBudget(s, g, i, c);
}

/**
 * Whether the greedy guard has passed: `guard` ms after `started` (ADR solver/time-budget;
 * never without a clock).
 */
function guardPassed(s: Solve, started: number, guard: number): boolean {
  return s.now() > 0 && s.now() - started > guard;
}

/**
 * The free nudge of item `i`'s warm-start box with the smallest step, the cheaper of the
 * two directions on a tie (see `Solve.warmNudges`).
 */
function bestNudge(s: Solve, i: number): number | null {
  const ids = s.warmNudges(i);
  let bestStep = -1;
  let bestCost = 0;
  let best: number | null = null;
  for (const [si, c] of ids) {
    if (best !== null && si > bestStep) break;
    const cand = s.cands[c]!;
    if (!s.state.isFree(cand, s.cands, s.obs, i)) continue;
    const t = cand.cost + s.dynamicCost(i, c);
    if (best === null || t < bestCost) {
      bestStep = si;
      bestCost = t;
      best = c;
    }
  }
  return best;
}

function capMayHit(s: Solve, band: readonly number[]): boolean {
  const m = s.model.maxLabels;
  if (m !== null && s.state.nPlaced + band.length > m) return true;
  return s.model.maxInkFraction !== null;
}

/**
 * Place an item, or its whole `keep_with` set or none of it; whether it was placed. Without
 * `ladder` an item that has no free level-0 candidate stays undecided.
 */
function processUnit(s: Solve, g: Greedy, i: number, ladder: boolean): boolean {
  const si = g.sets[i]!;
  if (si < 0) return placeItem(s, g, i, ladder);
  const members = g.setMembers[si]!;
  const alive = g.alive.slice();
  const live = g.live.slice();
  for (let k = 0; k < members.length; k++) {
    if (placeItem(s, g, members[k]!, true)) continue;
    for (let q = 0; q < k; q++) s.state.unplace(members[q]!, s.cands);
    g.alive = alive;
    g.live = live;
    for (const m of members) {
      g.done[m] = 1;
      s.reasons[m] ??= Reason.KeepWith;
    }
    return false;
  }
  return true;
}

/** Try level 0 and then, with `ladder`, the ladder: a failure then decides the item. */
function placeItem(s: Solve, g: Greedy, i: number, ladder: boolean): boolean {
  const c0 = bestLevel0(s, g, i);
  if (c0 !== null) return commitWithinBudget(s, g, i, c0);
  if (!ladder) return false;
  // a label the previous solve degraded keeps its box while that is free (ADR motion/warm-starts)
  if (s.model.weights.stability > 0) {
    const c = s.warmLadderCandidate(i);
    if (c !== null && s.state.isFree(s.cands[c]!, s.cands, s.obs, i)) return commitWithinBudget(s, g, i, c);
  }
  const steps = s.model.ladder;
  for (let si = 0; si < steps.length; si++) {
    const step = steps[si]!;
    s.stepsTried[i]!.push(stepName(step));
    if (step.kind === "omit") break;
    let ids: readonly number[] = s.ladderCandidates(i, si);
    let choice = bestFree(s, ids);
    // no place in the directions of the first search: those between them
    while (choice === null && step.kind === "distant") {
      const more = s.refineDistant(i, si + 1);
      if (more === null) break;
      choice = bestFree(s, more);
      ids = ids.concat(more);
    }
    if (s.trace !== null) s.trace.ladder(i, stepName(step), ids, choice);
    if (choice !== null) return commitWithinBudget(s, g, i, choice);
  }
  g.done[i] = 1;
  s.reasons[i] = explain(s, i);
  if (s.trace !== null) s.trace.omitted(i);
  return false;
}

/** Place item `i` at candidate `c`, or omit it when that exceeds the label budgets. */
function commitWithinBudget(s: Solve, g: Greedy, i: number, c: number): boolean {
  if (s.budgetAllows(s.cands[c]!)) {
    commit(s, g, i, c);
    return true;
  }
  g.done[i] = 1;
  g.capReached = true;
  s.reasons[i] = Reason.OmittedByPriority;
  if (s.trace !== null) s.trace.omitted(i);
  return false;
}

function commit(s: Solve, g: Greedy, i: number, c: number): void {
  s.state.place(i, c, s.cands);
  g.done[i] = 1;
  s.reasons[i] = null;
  // kill conflicting level-0 candidates of other undecided items
  const cand = s.cands[c]!;
  const ids = g.ids;
  s.candIx.query(cand.bbox().inflate(1e-6 + s.state.leaderReach(s.obs.dynamic) + s.state.marginMax()), ids);
  const all: number[] = [];
  for (let q = 0; q < ids.len; q++) all.push(ids.get(q));
  lowerAffected(s, i, c, all);
  const dy = s.obs.dynamic;
  const killed: number[] | null = s.trace !== null ? [] : null;
  for (const k of all) {
    if (!g.alive[k]) continue;
    const j = s.cands[k]!.item;
    if (j === i || s.state.placed[j]! >= 0) continue;
    if (pairConflict(s.cands[k]!, cand, dy, s.state.spacing(i, j)) || s.state.pairLower(s.cands[k]!, cand)) {
      g.alive[k] = 0;
      g.live[j] -= 1;
      if (killed !== null) killed.push(k);
      if (!g.done[j] && g.bandKey === s.pri.prio[j]!.key) g.heap.push(g.live[j]!, s.pri.prio[j]!.rank, j);
    }
  }
  if (killed !== null) s.trace!.placed(i, c, killed);
}

/**
 * With the `lower_items` rule, the label `c` of item `i` also excludes the labels of the
 * less important items whose marks it covers, wherever they are, and the labels of more
 * important items that would cover the mark of `i`: their level-0 candidates join `ids`.
 */
function lowerAffected(s: Solve, i: number, c: number, ids: number[]): void {
  const mark = s.state.markBBox(i);
  if (mark === null) return;
  const covered: number[] = [];
  s.state.lowerCovered(s.cands[c]!, covered);
  for (const j of covered) for (const k of s.byItem[j]!) if (k < s.nLevel0) ids.push(k);
  const near = new IdList();
  s.candIx.query(mark, near);
  for (let q = 0; q < near.len; q++) ids.push(near.get(q));
}

/** Best live level-0 candidate with lookahead. */
function bestLevel0(s: Solve, g: Greedy, i: number): number | null {
  const scoredCost: number[] = [];
  const scoredId: number[] = [];
  const byItem = s.byItem[i]!;
  const n0 = s.nLevel0;
  for (let q = 0; q < byItem.length; q++) {
    const c = byItem[q]!;
    if (c >= n0 || !g.alive[c]) continue;
    const cand = s.cands[c]!;
    const d = s.dynamicCost(i, c);
    scoredCost.push(cand.cost + d);
    scoredId.push(c);
  }
  // on-demand distant candidates: only when they could beat the best adjacent one
  let bestAdj = Infinity;
  for (const x of scoredCost) bestAdj = minf(bestAdj, x);
  if (s.distantPending[i] && bestAdj > s.leaderCostBound(i)) s.ensureDistant(i);
  const late = s.byItem[i]!.filter((c) => c >= n0 && s.cands[c]!.level === 0 && s.cands[c]!.feasible);
  for (const c of late) {
    const cand = s.cands[c]!;
    if (!s.state.isFree(cand, s.cands, s.obs, i)) continue;
    const d = s.dynamicCost(i, c);
    scoredCost.push(cand.cost + d);
    scoredId.push(c);
  }
  const m = scoredId.length;
  const tr = s.trace;
  if (m === 0) {
    if (tr !== null) tr.scored(i, scoredId, scoredCost, null, null, null);
    return null;
  }
  const idx: number[] = [];
  for (let k = 0; k < m; k++) idx.push(k);
  idx.sort((a, b) => cmpF64(scoredCost[a]!, scoredCost[b]!) || scoredId[a]! - scoredId[b]!);
  let bestTotal = Infinity;
  let bestC = 4294967295;
  const laIds: number[] | null = tr !== null ? [] : null;
  const laVals: number[] | null = tr !== null ? [] : null;
  for (let t = 0; t < m && t < LOOKAHEAD_TOP; t++) {
    const base = scoredCost[idx[t]!]!;
    // the lookahead is never negative: a candidate (and every later one) whose cost alone
    // exceeds the best total cannot win
    if (base > bestTotal) break;
    const c = scoredId[idx[t]!]!;
    const la = lookahead(s, g, i, c);
    if (laIds !== null) {
      laIds.push(c);
      laVals!.push(la);
    }
    const total = base + la;
    if (total < bestTotal || (total === bestTotal && c < bestC)) {
      bestTotal = total;
      bestC = c;
    }
  }
  if (tr !== null) tr.scored(i, scoredId, scoredCost, laIds, laVals, bestC);
  return bestC;
}

function lookahead(s: Solve, g: Greedy, i: number, c: number): number {
  const cand = s.cands[c]!;
  const ids = g.ids;
  s.candIx.query(cand.bbox().inflate(1e-6 + s.state.leaderReach(s.obs.dynamic) + s.state.marginMax()), ids);
  const dy = s.obs.dynamic;
  for (let q = 0; q < ids.len; q++) {
    const k = ids.get(q);
    if (!g.alive[k]) continue;
    const j = s.cands[k]!.item;
    if (j === i || g.done[j]) continue;
    if (pairConflict(s.cands[k]!, cand, dy, s.state.spacing(i, j)) || s.state.pairLower(s.cands[k]!, cand)) {
      if (g.killed[j] === 0) g.touched.push(j);
      g.killed[j] += 1;
    }
  }
  const w = s.model.weights;
  let la = 0;
  let starve = 0;
  for (const j of g.touched) {
    const lj = g.live[j]!;
    const live = lj > 1 ? lj : 1;
    const k = g.killed[j]!;
    la += k / live;
    if (k >= lj) starve += 1;
    g.killed[j] = 0;
  }
  g.touched.length = 0;
  return w.lookahead * la + w.starve * starve;
}

/**
 * Cheapest feasible free candidate among `ids`.
 * Lazily generated candidates are evaluated only when they are free.
 */
function bestFree(s: Solve, ids: readonly number[]): number | null {
  let bestTotal = 0;
  let bestC = -1;
  for (const c of ids) {
    const i = s.cands[c]!.item;
    // lazily generated candidates are evaluated once they are free
    const fresh = !s.cands[c]!.evaluated;
    if (fresh) {
      if (!s.state.isFree(s.cands[c]!, s.cands, s.obs, i)) continue;
      s.ensureEval(c);
    }
    const cand = s.cands[c]!;
    if (!cand.feasible) continue;
    if (!fresh && !s.state.isFree(cand, s.cands, s.obs, i)) continue;
    const d = s.dynamicCost(i, c);
    const total = cand.cost + d;
    if (bestC < 0 || total < bestTotal || (total === bestTotal && c < bestC)) {
      bestTotal = total;
      bestC = c;
    }
  }
  return bestC < 0 ? null : bestC;
}

/**
 * Why item `i` could not be placed. Without a statically feasible candidate among its
 * kept ones, the candidates that the placed labels blocked while they were generated
 * decide (they were dropped then, spec §6.7): `omitted_by_priority` when one of them is
 * statically feasible (kept in `s.blockedFeasible[i]` for `blocked_by`).
 */
export function explain(s: Solve, i: number): Reason {
  // ladder candidates are evaluated lazily: one never evaluated is not known to be feasible
  const anyStatic = s.byItem[i]!.some((c) => {
    s.ensureEval(c);
    const cd = s.cands[c]!;
    return cd.feasible;
  });
  if (anyStatic) return Reason.OmittedByPriority;
  const found = s.feasibleUnfiltered(i, EXPLAIN_CANDIDATES);
  s.blockedFeasible[i] = found;
  return found.length > 0 ? Reason.OmittedByPriority : Reason.NoFeasibleCandidate;
}

