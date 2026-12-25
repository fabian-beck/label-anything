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

import { Kind, inColumn } from "../candidates.js";
import { envNow, envProgress } from "../env.js";
import { EPS, Rect } from "../geom/index.js";
import { cmpF64 } from "../math.js";
import { Omission } from "../model/index.js";
import { AvoidKind, AvoidW, type Dynamic } from "../obstacles.js";
import { Reason, type Solve } from "./index.js";
import { pairConflict } from "./state.js";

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
/**
 * With `prefix` omission an item without a label may take this many times as many of each:
 * every later label depends on it.
 */
const PREFIX_SHARE = 10;

/** Steps charged for generating all places of an item (about the time they take). */
const COMPLETE_STEPS = 1000;

/** The first round, by its depth, in which items get all their places. */
const COMPLETE_DEPTH = 2;

/** Labels in the way of a place that may move aside, and how deep such moves nest. */
const BLOCKERS = 2;
const DEPTH = 3;
/**
 * Labels in the way in an attempt that may remove some: those of a lower tier than the item
 * visited do not count among the {@link BLOCKERS}.
 */
const WAY = 8;
/** The nesting of an attempt that may remove a label. */
const REMOVE_DEPTH = 2;

/** Rounds over the items: they end sooner, once a round changes nothing. */
const ROUNDS = 20;

/** The cost of removing a label, before its gain: above that of any move. */
const REMOVAL = 1e6;

/** Pairs of places whose conflict the search remembers: 2 to the power of this. */
const PAIR_BITS = 12;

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
  /** Its static cost, and that of the marks of less important items it covers. */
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
 * A label an attempt moves: the item, and what becomes of it (the candidate it takes, or
 * {@link UNDECIDED}, {@link REMOVED}).
 */
interface Move {
  item: number;
  to: number;
}

const move = (item: number, to: number): Move => ({ item, to });

/** The labels an attempt moves, the item visited first. */
type Chain = Move[];

interface Item {
  /** Its usable places, cheapest first (ties by candidate id), as of `listed` candidates. */
  places: Place[];
  listed: number;
  /**
   * The costs of the places, and the items whose labels are in the way of each, by their
   * number modulo 32, as of `seen` changes (0: none, or not known): most places looked at
   * need no more.
   */
  costs: number[];
  ways: number[];
  seen: number;
  /** It has all its candidates ({@link Solve.complete}), and those of the whole ladder. */
  complete: boolean;
  laddered: boolean;
  /** The area of all its places. */
  area: Rect;
  /** The changes up to its last visit, when that found nothing (else -1), and the visit's depth. */
  tried: number;
  triedDepth: number;
  /** Steps its visits took. */
  steps: number;
  /** Its label stays: that of a fan, which one move would break up. */
  fixed: boolean;
}

export class Search {
  private readonly items: Item[];
  /** Where the placement changed, in order: the item whose label did, and the area of it (four numbers). */
  private readonly changes: number[] = [];
  private readonly changeAreas: number[] = [];
  /**
   * Whether two places conflict (most pairs come together in many chains), at a hash of
   * their candidates: the one, and twice the other plus the answer.
   */
  private readonly pairs = new Int32Array(2 << PAIR_BITS).fill(-1);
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
  private readonly way = new Int32Array(WAY);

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
      costs: [],
      ways: [],
      seen: -1,
      complete: false,
      laddered: false,
      area: Rect.EMPTY,
      tried: -1,
      triedDepth: 0,
      steps: 0,
      fixed: c >= 0 && s.cands[c]!.kind === Kind.Fan,
    }));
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
          : s.pri.setOf[i]! < 0 && (r === null || r === Reason.OmittedByPriority || r === Reason.NoFeasibleCandidate);
        if (open && !this.settled(s, i, depth)) {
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
      it.fixed = now >= 0 && inColumn(s.cands[now]!.kind);
      if (now !== before[i]) this.note(s, i, before[i]!);
    });
  }

  /** Record where the label of item `i` changed, from `from`: later visits look there again. */
  private note(s: Solve, i: number, from: number): void {
    const bbox = (c: number): Rect | null => (c >= 0 ? s.cands[c]!.bbox() : null);
    for (const r of [bbox(from), bbox(s.state.placed[i]!), s.state.markBBox(i)]) {
      if (r === null) continue;
      this.changes.push(i);
      this.changeAreas.push(r.x0, r.y0, r.x1, r.y1);
    }
  }

  /** How many times the usual steps item `i` may take. */
  private share(s: Solve, i: number): number {
    return s.model.omission === Omission.Prefix && s.state.placed[i]! < 0 ? PREFIX_SHARE : 1;
  }

  /**
   * Whether a visit of item `i` would find nothing: nothing changed near its places since
   * a visit as deep.
   */
  private settled(s: Solve, i: number, depth: number): boolean {
    const it = this.items[i]!;
    if (it.steps >= ITEM_STEPS * this.share(s, i)) return true;
    if (it.tried < 0 || it.triedDepth < depth) return false;
    return this.nextChange(it.tried, it.area) === this.changes.length;
  }

  /** The first change from the `k`-th on that touches `area` (their number: none does). */
  private nextChange(k: number, area: Rect): number {
    const { changes, changeAreas: r } = this;
    const { x0, y0, x1, y1 } = area;
    for (let b = 4 * k; k < changes.length; k++, b += 4) {
      if (r[b]! <= x1 && r[b + 2]! >= x0 && r[b + 1]! <= y1 && r[b + 3]! >= y0) break;
    }
    return k;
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
    const free = (b: number): boolean => !this.items[b]!.fixed && s.pri.setOf[b]! < 0;
    return s.budgetBelow(i, s.budgetHolders()).find(free) ?? -1;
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
    const share = this.share(s, this.root);
    const most = Math.min(steps * share, Math.max(ITEM_STEPS * share - it.steps, 0), this.stepsLeft);
    this.left = most;
    this.remove = remove;
    this.chain = [move(this.root, UNDECIDED)];
    if (out >= 0) this.chain.push(move(out, REMOVED));
    const found = this.place(s, 0, limit, depth);
    const used = most - this.left;
    this.spend(used);
    it.steps += used;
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
    // (the rest of the chain so far: the label removed for the budget, see `attempt`)
    const room = from >= 0 || s.budgetAllows(chain.length - 1);
    // the items of the chain, by their number modulo 32
    let mask = 0;
    for (let k = 0; k < chain.length; k++) mask |= 1 << (chain[k]!.item & 31);
    let best: [number, Chain] | null = null;
    // (an item is in a chain once: nothing lists its places again meanwhile)
    const it = this.items[j]!;
    const { places, costs, ways } = it;
    const now = this.changes.length;
    if (it.seen !== now) {
      it.seen = now;
      ways.fill(0);
    }
    // on the last level a label in the way of a place cannot move aside
    const shut = depth === 0 && !(at === 0 && this.soft) ? ~mask : 0;
    for (let q = 0; q < places.length; q++) {
      const cost = costs[q]!;
      if (cost - old >= limit || this.left === 0) break;
      if ((ways[q]! & shut) !== 0) {
        this.left -= 1;
        continue;
      }
      const p = places[q]!;
      if (p.cand === from) continue;
      this.left -= 1;
      if (!room || (!leaders && p.leader)) continue;
      // with soft rules also as it is, beside labels it conflicts with at a cost
      if (at === 0 && this.soft && s.state.isFree(s.cands[p.cand]!, s.cands, s.obs, j)) {
        const change = itemCost(s, j, p.cand) - old;
        if (change < limit) {
          limit = change;
          best = [change, [move(j, p.cand)]];
        }
      }
      if (p.seen !== now) ways[q] = this.look(s, j, p);
      const count = this.inTheWay(s, p, depth, mask);
      if (count < 0 || this.meetsChain(s, p)) continue;
      if (count === 0) {
        const change = itemCost(s, j, p.cand) - old;
        if (change < limit) {
          limit = change;
          best = [change, [move(j, p.cand)]];
        }
        continue;
      }
      const n = chain.length;
      chain[at] = move(j, p.cand);
      for (let k = 0; k < count; k++) chain.push(move(this.way[k]!, UNDECIDED));
      const change = this.clear(s, n, count, cost - old, limit, depth - 1);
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
      // removed are labels of less important items: any of a lower tier, and one other
      const b = this.chain[at]!.item;
      const p = s.pri.prio;
      sum += REMOVAL + p[b]!.gain;
      if (
        !this.remove ||
        (!this.givesWay(s, b) && this.chain.some((m) => m.to === REMOVED && !this.givesWay(s, m.item))) ||
        p[b]!.key <= p[this.root]!.key ||
        s.pri.setOf[b]! >= 0 ||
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
    const short = j === this.root && s.isShort(j);
    if (this.all && leaders && !(short ? it.laddered : it.complete)) {
      // (no missing place is cheaper than a label that costs less than any leader)
      const c = s.state.placed[j]!;
      const cheap = c >= 0 && s.cands[c]!.leaders.length === 0 && s.loneCost(c) <= s.leaderCostBound(j);
      if (j !== this.root || !cheap) {
        it.complete = true;
        it.laddered ||= short;
        s.complete(j, short);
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
      places.push({ cost: s.loneCost(cand), cand, leader: c.leaders.length > 0, area: a, seen: -1, way: [] });
    }
    places.sort((a, b) => cmpF64(a.cost, b.cost) || a.cand - b.cand);
    it.places = places;
    it.costs = places.map((p) => p.cost);
    it.ways = places.map(() => 0);
    it.area = area;
    it.listed = ids.length;
  }

  /** Whether place `p` conflicts with a place taken in the chain (the last ones are the likeliest). */
  private meetsChain(s: Solve, p: Place): boolean {
    for (let k = this.chain.length - 1; k >= 0; k--) {
      const c = this.chain[k]!.to;
      if (c >= 0 && this.conflict(s, p, c)) return true;
    }
    return false;
  }

  /** Whether place `p` conflicts with candidate `b` of another item. */
  private conflict(s: Solve, p: Place, b: number): boolean {
    const a = p.cand;
    const pairs = this.pairs;
    const h = 2 * ((Math.imul(a, 0x9e3779b1) + Math.imul(b, 0x85ebca6b)) >>> (32 - PAIR_BITS));
    if (pairs[h] === a && pairs[h + 1]! >> 1 === b) return (pairs[h + 1]! & 1) === 1;
    const c = s.cands[a]!;
    const o = s.cands[b]!;
    const near = p.area.touches(o.bbox());
    const met = (near && pairConflict(c, o, this.rules, s.state.spacing(c.item, o.item))) || s.state.pairLower(c, o);
    pairs[h] = a;
    pairs[h + 1] = 2 * b + (met ? 1 : 0);
    return met;
  }

  /**
   * Bring the labels in the way of place `p` of item `j` up to date; returns their items, by
   * their number modulo 32.
   */
  private look(s: Solve, j: number, p: Place): number {
    const { changes } = this;
    const { placed } = s.state;
    const way = p.way;
    if (p.seen < 0) s.state.conflicts(s.cands[p.cand]!, s.cands, this.rules, j, way);
    else {
      // only a label that changed near the place can have come in its way or left it
      for (let k = this.nextChange(p.seen, p.area); k < changes.length; k = this.nextChange(k + 1, p.area)) {
        const b = changes[k]!;
        if (b === j) continue;
        const met = placed[b]! >= 0 && this.conflict(s, p, placed[b]!);
        const at = way.indexOf(b);
        if (at >= 0 && !met) way.splice(at, 1);
        else if (at < 0 && met) {
          way.push(b);
          way.sort((x, y) => x - y);
        }
      }
    }
    p.seen = changes.length;
    let items = 0;
    for (let k = 0; k < way.length; k++) items |= 1 << (way[k]! & 31);
    return items;
  }

  /**
   * The number of labels in the way of place `p`, but those of the chain, listed in
   * {@link way}; -1 when they cannot all move aside. `mask`: the chain's items, by their
   * number modulo 32.
   */
  private inTheWay(s: Solve, p: Place, depth: number, mask: number): number {
    const way = p.way;
    let count = 0;
    let own = 0;
    for (let k = 0; k < way.length; k++) {
      const b = way[k]!;
      if (((mask >>> (b & 31)) & 1) === 1 && this.inChain(b)) continue;
      if (!this.givesWay(s, b)) own++;
      if (depth === 0 || own > BLOCKERS || count === WAY || this.items[b]!.fixed) return -1;
      this.way[count++] = b;
    }
    return count;
  }

  /**
   * Whether the attempt may remove the label of item `b` whatever else it removes: that of a
   * lower tier than the item visited.
   */
  private givesWay(s: Solve, b: number): boolean {
    if (!this.remove) return false;
    const low = s.pri.prio[b]!;
    const high = s.pri.prio[this.root]!;
    return low.required === high.required ? low.tier < high.tier : high.required;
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
