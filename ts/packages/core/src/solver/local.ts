/**
 * Local search (spec §10.2): placed labels move to cheaper places, and items without a
 * label get one where the labels in the way can move aside; port of
 * `rust/crates/la-core/src/solver/local.rs`.
 *
 * Invariants: hard feasibility always holds; no item loses its label, except one less
 * important item for a more important one; every other change lowers the cost. No random
 * numbers: the result depends on the problem and the step budget alone.
 *
 * @module
 */

import { Kind } from "../candidates.js";
import { envNow, envProgress } from "../env.js";
import { EPS, Rect } from "../geom/index.js";
import { cmpF64 } from "../math.js";
import { Omission } from "../model/index.js";
import { AvoidKind, AvoidW, type Dynamic } from "../obstacles.js";
import { keepWithSets } from "../priority.js";
import { pairConflict } from "./greedy.js";
import { NO_ITEMS, Reason, type Solve } from "./index.js";

/**
 * Steps (places looked at) per millisecond of `time_budget_ms` in TypeScript. Rust uses
 * 10,000 with its 2.5× smaller default budget, so both take the same number of steps (ADR
 * solver/time-budget).
 */
export const STEPS_PER_MS = 4000;
/** The Rust rate (used by the `rust` budget profile of the parity tests). */
export const STEPS_PER_MS_RUST = 10000;

/** Steps of one visit of an item, and of all its visits. */
const VISIT_STEPS = 5000;
const ITEM_STEPS = 10000;
/** Steps of a visit's attempts that remove a label. */
const REMOVE_STEPS = 2000;

/** Steps charged for generating all places of an item (about the time they take). */
const COMPLETE_STEPS = 1000;

/** The first round, by its depth, in which items get all their places. */
const COMPLETE_DEPTH = 2;

/** Labels in the way of a place that may move aside, and how deep such moves nest. */
const BLOCKERS = 2;
const DEPTH = 3;
/** The nesting of an attempt that may remove a label. */
const REMOVE_DEPTH = 2;

/** Rounds over the items: they end sooner, once a round changes nothing. */
const ROUNDS = 20;

/** The cost of removing a label, before its gain: above that of any move. */
const REMOVAL = 1e6;

/** What becomes of a label in an attempt, but for the candidate it takes (≥ 0). */
const UNDECIDED = -1;
const REMOVED = -2;

/** Total cost of item `i` at candidate `c` given the other placed labels. */
function itemCost(s: Solve, i: number, c: number): number {
  const d = s.dynamicCost(i, c);
  return s.cands[c]!.cost + d;
}

/** A place an item may take, with what rejects it: most places looked at never load their candidate. */
interface Place {
  /** Its static cost. */
  cost: number;
  cand: number;
  leader: boolean;
  /** Where a change of the placement can change the labels in its way. */
  area: Rect;
  /** The labels in its way, as of a number of `changes` (-1: not known yet). */
  seen: number;
  way: number[];
}

/**
 * A label an attempt moves: the item, what becomes of it (the candidate it takes, or
 * {@link UNDECIDED}, {@link REMOVED}), and the bounding box of the place it takes.
 */
interface Move {
  item: number;
  to: number;
  bbox: Rect;
}

const move = (item: number, to: number): Move => ({ item, to, bbox: Rect.EMPTY });
const placeMove = (s: Solve, item: number, cand: number): Move => ({ item, to: cand, bbox: s.cands[cand]!.bbox() });

/** The labels an attempt moves, the item visited first. */
type Chain = Move[];

interface Item {
  /** Its usable places, cheapest first (ties by candidate id), as of `listed` candidates. */
  places: Place[];
  listed: number;
  /** It has all its candidates ({@link Solve.complete}). */
  complete: boolean;
  /** The area of all its places. */
  area: Rect;
  /** The changes up to its last visit, when that found nothing (else -1), and the visit's depth. */
  tried: number;
  triedDepth: number;
  stepsLeft: number;
  /** Its label stays: that of a fan, which one move would break up. */
  fixed: boolean;
  /** In a `keep_with` set, which is placed or omitted as a whole. */
  kept: boolean;
}

export class Search {
  private readonly items: Item[];
  /** Where the placement changed, in order. */
  private readonly changes: Rect[] = [];
  private readonly reach: number;
  /**
   * The rules between labels, with a soft one taken as hard: labels move aside for either.
   * `soft`: whether one is soft.
   */
  private readonly rules: Dynamic;
  private readonly soft: boolean;
  /** Steps taken. */
  steps = 0;
  private rounds = 0;
  // the attempt under way: the item visited, its remaining steps, whether it may remove a
  // label, whether items get all their places, and the labels it moves
  private root = 0;
  private left = 0;
  private remove = false;
  private all = false;
  private chain: Chain = [];
  /** The labels {@link inTheWay} found. */
  private readonly way = new Int32Array(BLOCKERS);

  /** A search with at most `stepsLeft` steps in all its runs. */
  constructor(
    s: Solve,
    private stepsLeft: number,
  ) {
    const rules = { ...s.obs.dynamic };
    let soft = false;
    for (const rule of ["labelLabels", "leaderLabels", "leaderLeaders"] as const) {
      if (rules[rule].kind === AvoidKind.Soft) {
        rules[rule] = AvoidW.HARD;
        soft = true;
      }
    }
    this.rules = rules;
    this.soft = soft;
    this.items = Array.from(s.state.placed, (c) => ({
      places: [],
      listed: -1,
      complete: false,
      area: Rect.EMPTY,
      tried: -1,
      triedDepth: 0,
      stepsLeft: ITEM_STEPS,
      fixed: c >= 0 && s.cands[c]!.kind === Kind.Fan,
      kept: false,
    }));
    for (const set of keepWithSets(s.model)) for (const i of set) this.items[i]!.kept = true;
    this.reach = s.state.leaderReach(rules) + s.state.marginMax() + 2 * EPS;
  }

  /**
   * Visit the items in total order, round by round, each allowing moves one level deeper
   * than the last, until a round of the full depth changes nothing, or `deadlineMs` (0:
   * without a clock).
   */
  run(s: Solve, deadlineMs: number): void {
    const order = s.pri.order;
    const prefix = s.model.omission === Omission.Prefix;
    for (let k = 0; k < ROUNDS; k++) {
      const depth = Math.min(DEPTH, this.rounds);
      if (s.trace !== null) s.trace.round(depth);
      let changed = false;
      // with `prefix` omission only the first item that ends the prefix gets a label
      let ended = false;
      envProgress(s.env, "local", depth / (DEPTH + 1));
      for (const i of order) {
        const placed = s.state.placed[i]! >= 0;
        if (prefix && !placed && (ended || s.inPrefix(i))) continue;
        const it = this.items[i]!;
        const r = s.reasons[i]!;
        const open = placed
          ? !it.fixed
          : !it.kept && (r === null || r === Reason.OmittedByPriority || r === Reason.NoFeasibleCandidate);
        if (open && !this.settled(it, depth)) {
          if (deadlineMs > 0 && envNow(s.env) > deadlineMs) {
            s.timeGuardHit = true;
            return;
          }
          if (this.stepsLeft === 0 || s.pollCancel()) return;
          const before = this.steps;
          const found = this.visit(s, i, depth);
          if (found) changed = true;
          if (s.trace !== null) s.trace.visit(i, this.steps - before, found);
        }
        if (prefix && s.state.placed[i]! < 0) ended = true;
      }
      this.rounds++;
      if (!changed && depth === DEPTH) break;
    }
  }

  /**
   * Take in what the columns and the priority repair changed since the placement `before`:
   * the next run looks there again, and leaves the labels in columns alone.
   */
  follow(s: Solve, before: ArrayLike<number>): void {
    this.items.forEach((it, i) => {
      const now = s.state.placed[i]!;
      it.fixed = now >= 0 && (s.cands[now]!.kind === Kind.Fan || s.cands[now]!.kind === Kind.Boundary);
      if (now !== before[i]) this.note(s, i, before[i]!);
    });
  }

  /** Record where the label of item `i` changed, from `from`: later visits look there again. */
  private note(s: Solve, i: number, from: number): void {
    for (const c of [from, s.state.placed[i]!]) if (c >= 0) this.changes.push(s.cands[c]!.bbox());
    const mark = s.state.markBBox(i);
    if (mark !== null) this.changes.push(mark);
  }

  /**
   * Whether a visit of item `it` would find nothing: nothing changed near its places since
   * a visit as deep.
   */
  private settled(it: Item, depth: number): boolean {
    if (it.stepsLeft === 0) return true;
    if (it.tried < 0 || it.triedDepth < depth) return false;
    for (let k = it.tried; k < this.changes.length; k++) if (this.changes[k]!.touches(it.area)) return false;
    return true;
  }

  /**
   * Move the label of item `i` to a cheaper place, or give it one, with moves nested up to
   * `depth`; whether it did.
   */
  private visit(s: Solve, i: number, depth: number): boolean {
    this.root = i;
    this.all = depth >= COMPLETE_DEPTH;
    let found: Chain | null;
    if (s.state.placed[i]! >= 0) {
      found = this.attempt(s, depth, -1e-9, false, -1, VISIT_STEPS);
    } else {
      // a label is removed only when moves are not enough
      found =
        this.attempt(s, depth, Infinity, false, -1, VISIT_STEPS) ??
        this.attempt(s, Math.min(depth, REMOVE_DEPTH), Infinity, true, -1, REMOVE_STEPS);
      const last = found === null ? this.lastLabel(s, i) : -1;
      if (last >= 0) found = this.attempt(s, depth, Infinity, false, last, VISIT_STEPS);
    }
    if (found !== null && this.apply(s, found)) return true;
    const it = this.items[i]!;
    it.tried = this.changes.length;
    it.triedDepth = depth;
    return false;
  }

  /**
   * With a label budget (`priority.budget`), the least important label that may be removed
   * for the more important item `i`, which takes its share of the budget; else -1.
   */
  private lastLabel(s: Solve, i: number): number {
    if (s.model.maxLabels === null && s.model.maxInkFraction === null) return -1;
    for (let k = s.pri.order.length - 1; k >= 0; k--) {
      const b = s.pri.order[k]!;
      if (s.pri.prio[b]!.key <= s.pri.prio[i]!.key) break;
      const it = this.items[b]!;
      if (s.state.placed[b]! >= 0 && !it.fixed && !it.kept && !s.model.items[b]!.required) return b;
    }
    return -1;
  }

  /**
   * The cheapest way to place the item visited, below `limit`, with moves nested up to
   * `depth` and at most `steps` steps; `out`: a label removed for it, or -1.
   */
  private attempt(
    s: Solve,
    depth: number,
    limit: number,
    remove: boolean,
    out: number,
    steps: number,
  ): Chain | null {
    const it = this.items[this.root]!;
    const most = Math.min(steps, this.stepsLeft, it.stepsLeft);
    this.left = most;
    this.remove = remove;
    this.chain = [move(this.root, UNDECIDED)];
    if (out >= 0) this.chain.push(move(out, REMOVED));
    const found = this.place(s, 0, limit, depth);
    const used = most - this.left;
    this.spend(used);
    it.stepsLeft -= used;
    if (found === null) return null;
    if (out >= 0) found[1].push(move(out, REMOVED));
    return found[1];
  }

  private spend(steps: number): void {
    const n = Math.min(steps, this.stepsLeft);
    this.steps += n;
    this.stepsLeft -= n;
  }

  /**
   * The cheapest place, by the change of cost it takes in all, for the item at position
   * `at` of the chain: a free one, or one whose labels in the way find a place in turn
   * (`depth` levels). Only changes below `limit` count. The change, and the chain from
   * `at` on: the item's own place, then the other labels that move.
   */
  private place(s: Solve, at: number, limit: number, depth: number): [number, Chain] | null {
    const chain = this.chain;
    const j = chain[at]!.item;
    const from = s.state.placed[j]!;
    // a label beside its mark takes a leader for no less important item
    const leaders =
      from < 0 || s.cands[from]!.leaders.length > 0 || s.pri.prio[j]!.key >= s.pri.prio[this.root]!.key;
    this.list(s, j, leaders);
    const old = from >= 0 ? itemCost(s, j, from) : 0;
    // (the label removed for the budget of the visited item, see `attempt`)
    const out = from >= 0 ? NO_ITEMS : chain.slice(1).map((m) => m.item);
    // the items of the chain, by their number modulo 32
    let mask = 0;
    for (let k = 0; k < chain.length; k++) mask |= 1 << (chain[k]!.item & 31);
    let best: [number, Chain] | null = null;
    // (an item is in a chain once: nothing lists its places again meanwhile)
    const places = this.items[j]!.places;
    for (let q = 0; q < places.length; q++) {
      const p = places[q]!;
      if (p.cost - old >= limit || this.left === 0) break;
      if (p.cand === from) continue;
      this.left -= 1;
      if ((!leaders && p.leader) || (from < 0 && !s.budgetAllows(s.cands[p.cand]!, out))) continue;
      // with soft rules also as it is, beside labels it conflicts with at a cost
      if (at === 0 && this.soft && s.state.isFree(s.cands[p.cand]!, s.cands, s.obs, j)) {
        const change = itemCost(s, j, p.cand) - old;
        if (change < limit) {
          limit = change;
          best = [change, [placeMove(s, j, p.cand)]];
        }
      }
      const count = this.inTheWay(s, j, p, depth, mask);
      if (count < 0 || this.meetsChain(s, p)) continue;
      if (count === 0) {
        const change = itemCost(s, j, p.cand) - old;
        if (change < limit) {
          limit = change;
          best = [change, [placeMove(s, j, p.cand)]];
        }
        continue;
      }
      const n = chain.length;
      chain[at] = placeMove(s, j, p.cand);
      for (let k = 0; k < count; k++) chain.push(move(this.way[k]!, UNDECIDED));
      const change = this.clear(s, n, count, p.cost - old, limit, depth - 1);
      if (change !== null) {
        limit = change;
        best = [change, [chain[at]!, ...chain.slice(n)]];
      }
      chain.length = n;
      chain[at] = move(j, UNDECIDED);
    }
    return best;
  }

  /**
   * Find a place for the `count` labels from position `first` of the chain on, which then
   * holds their moves: the change of cost in all (`sum` so far), below `limit`.
   */
  private clear(s: Solve, first: number, count: number, sum: number, limit: number, depth: number): number | null {
    for (let at = first; at < first + count; at++) {
      const found = this.place(s, at, limit - sum, depth);
      if (found !== null) {
        sum += found[0];
        this.chain[at] = found[1][0]!;
        for (let k = 1; k < found[1].length; k++) this.chain.push(found[1][k]!);
        continue;
      }
      // at most one label is removed: that of a less important item
      const b = this.chain[at]!.item;
      const p = s.pri.prio;
      sum += REMOVAL + p[b]!.gain;
      if (
        !this.remove ||
        this.chain.some((m) => m.to === REMOVED) ||
        p[b]!.key <= p[this.root]!.key ||
        s.model.items[b]!.required ||
        this.items[b]!.kept ||
        sum >= limit
      ) {
        return null;
      }
      this.chain[at]!.to = REMOVED;
    }
    return sum;
  }

  /**
   * Bring the places of item `j` up to date; from {@link COMPLETE_DEPTH} on all of them, if
   * it may take a leader (most missing places have one).
   */
  private list(s: Solve, j: number, leaders: boolean): void {
    const it = this.items[j]!;
    if (this.all && leaders && !it.complete) {
      // (no missing place is cheaper than a label that costs less than any leader)
      const c = s.state.placed[j]!;
      const cheap = c >= 0 && s.cands[c]!.leaders.length === 0 && s.cands[c]!.cost <= s.leaderCostBound(j);
      if (j !== this.root || !cheap) {
        it.complete = true;
        s.complete(j);
        this.spend(COMPLETE_STEPS);
        it.listed = -1;
      }
    }
    const ids = s.byItem[j]!;
    if (it.listed === ids.length) return;
    const places: Place[] = [];
    let area = Rect.EMPTY;
    // a label over the item's mark is in the way of all its places
    const mark = s.state.markBBox(j) ?? Rect.EMPTY;
    for (const cand of ids) {
      s.ensureEval(cand);
      const c = s.cands[cand]!;
      if (!c.feasible) continue;
      const a = c.bbox().union(mark).inflate(this.reach);
      area = area.union(a);
      places.push({ cost: c.cost, cand, leader: c.leaders.length > 0, area: a, seen: -1, way: [] });
    }
    places.sort((a, b) => cmpF64(a.cost, b.cost) || a.cand - b.cand);
    it.places = places;
    it.area = area;
    it.listed = ids.length;
  }

  /** Whether place `p` conflicts with a place taken in the chain. */
  private meetsChain(s: Solve, p: Place): boolean {
    const lower = s.state.hasLower();
    const chain = this.chain;
    for (let k = 0; k < chain.length; k++) {
      const m = chain[k]!;
      if (m.to < 0) continue;
      const near = p.area.touches(m.bbox);
      if (!near && !lower) continue;
      const cand = s.cands[p.cand]!;
      const o = s.cands[m.to]!;
      if ((near && pairConflict(cand, o, this.rules, s.state.spacing(cand.item, m.item))) || s.state.pairLower(cand, o)) {
        return true;
      }
    }
    return false;
  }

  /**
   * The number of labels in the way of place `p` of item `j`, but those of the chain, listed
   * in {@link way}; -1 when they cannot all move aside. `mask`: the chain's items, by their
   * number modulo 32.
   */
  private inTheWay(s: Solve, j: number, p: Place, depth: number, mask: number): number {
    const now = this.changes.length;
    if (p.seen !== now) {
      let stale = p.seen < 0;
      for (let k = p.seen; k < now && !stale; k++) stale = this.changes[k]!.touches(p.area);
      if (stale) s.state.conflicts(s.cands[p.cand]!, s.cands, this.rules, j, p.way);
      p.seen = now;
    }
    const way = p.way;
    let count = 0;
    for (let k = 0; k < way.length; k++) {
      const b = way[k]!;
      if (((mask >>> (b & 31)) & 1) === 1 && this.inChain(b)) continue;
      if (depth === 0 || count === BLOCKERS || this.items[b]!.fixed) return -1;
      this.way[count++] = b;
    }
    return count;
  }

  private inChain(item: number): boolean {
    for (let k = 0; k < this.chain.length; k++) if (this.chain[k]!.item === item) return true;
    return false;
  }

  /**
   * Make the moves of `chain`, unless they uncover a mark that ends the prefix (see
   * {@link Solve.uncovers}) or, for a placed item, the costs between the labels moved leave
   * no gain.
   */
  private apply(s: Solve, chain: Chain): boolean {
    const guard = s.prefixGuard();
    const old = chain.map(({ item: i }) => [i, s.state.placed[i]!, s.reasons[i]!] as const);
    const cost = (): number => {
      let sum = 0;
      for (const { item: i } of chain) {
        const c = s.state.placed[i]!;
        if (c >= 0) sum += itemCost(s, i, c);
      }
      return sum;
    };
    const before = cost();
    for (const { item: i } of chain) s.state.unplace(i, s.cands);
    for (const { item: i, to: c } of chain) {
      s.reasons[i] = Reason.OmittedByPriority;
      if (c >= 0) {
        s.state.place(i, c, s.cands);
        s.reasons[i] = null;
      }
    }
    const left = old.filter((o) => o[1] >= 0).map((o) => o[1]);
    const undo =
      (guard !== null && s.uncovers(left, guard, [])) || (old[0]![1] >= 0 && cost() >= before - 1e-9);
    if (undo) {
      for (const { item: i } of chain) s.state.unplace(i, s.cands);
      for (const [i, c, reason] of old) {
        if (c >= 0) s.state.place(i, c, s.cands);
        s.reasons[i] = reason;
      }
      return false;
    }
    for (const [i, from] of old) this.note(s, i, from);
    return true;
  }
}
