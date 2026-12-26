/**
 * Solver pipeline (spec §10): candidates → greedy with ladder → local search →
 * verification; port of `rust/crates/la-core/src/solver/mod.rs`.
 *
 * @module
 */

import { boundaryCandidates } from "../boundary.js";
import { Cand, KEEP_BOX, Kind, type KeepFn, isRectShape } from "../candidates.js";
import { Evaluator } from "../cost.js";
import { type Env, envCancelled, envNow } from "../env.js";
import { adjacent, area, areaRank, internal, internalRank, line, warm, warmNudges } from "../generate.js";
import { type P, Rect } from "../geom/index.js";
import { type Measurer, type Variant, fullSize, ladderVariants } from "../labels.js";
import { MIN_ANGLE, Stubs, distant, distantDirs, refinedDirs, roots } from "../leaders.js";
import { outsidePlaces } from "../outside.js";
import { cosDeg } from "../detmath.js";
import { cmpF64, len2d, maxf, minf } from "../math.js";
import { type Item, type Model, Models, Omission, labelGap } from "../model/index.js";
import { AvoidKind, type Obstacles } from "../obstacles.js";
import type { Priorities } from "../priority.js";
import { StaticIndex } from "../spatial.js";
import { newWindow } from "../grid/occupancy.js";
import { LowerMarks, State, pairConflict } from "./state.js";
import type { Tracer } from "../trace.js";

/** Why an item ended up unplaced. */
export const Reason = {
  OmittedByPriority: 0,
  /** During the solve: no free candidate found (`Solve.omission` tells why). */
  NoFeasibleCandidate: 1,
  BudgetExhausted: 2,
  KeepWith: 3,
  Grouped: 4,
  /** Beyond the working extent of a window (spec §2.3). */
  Outside: 5,
} as const;
export type Reason = (typeof Reason)[keyof typeof Reason];

/** No removed items ({@link Solve.budgetAllows}). */
const NO_ITEMS: readonly number[] = [];

const REASON_NAMES = ["omitted_by_priority", "no_feasible_candidate", "budget_exhausted", "keep_with", "grouped", "outside"] as const;

/** `Reason::name`. */
export function reasonName(r: Reason): string {
  return REASON_NAMES[r];
}

/**
 * Statically feasible candidates an explanation looks at (the cheapest of the kept ones,
 * or the first ones found by `Solve.feasibleUnfiltered`).
 */
export const EXPLAIN_CANDIDATES = 5;

/** Which distant candidates a generation makes (spec §6.4): Rust `Reach`. */
export type Reach =
  /** The first search: the directions of the leader style on the rings up to `max_distance`, and the free-space seeds. */
  | { kind: "first" }
  /** The refined search: the directions between those tried. */
  | { kind: "refine" }
  /** The ladder's `distant:f` step: the rings beyond `max_distance`, up to `f` times it. */
  | { kind: "far"; f: number };

const FIRST: Reach = { kind: "first" };

/**
 * The models whose candidates an item gets: a label that lies in its area or along its line
 * or nowhere (`placement.fallback`: `none`) does not go on a leader
 * either.
 */
function ownModels(item: Item, models: Models): Models {
  return item.ownOnly() ? ((models & ~(Models.DISTANT | Models.BOUNDARY)) as Models) : models;
}

/**
 * The variant of ladder level `level` that the warm-start box `b` is the box of: the nearest
 * in size, with width and height within 0.5 px (the first of equally near ones); −1 without.
 */
function sizedLike(variants: readonly Variant[], level: number, b: Rect): number {
  let best = -1;
  let off = 0;
  for (const [k, v] of variants.entries()) {
    const dw = Math.abs(v.w - b.w());
    const dh = Math.abs(v.h - b.h());
    if (v.level === level && dw <= 0.5 && dh <= 0.5 && (best < 0 || dw + dh < off - 1e-9)) {
      best = k;
      off = dw + dh;
    }
  }
  return best;
}

/** Everything the solver works on. */
export class Solve {
  cands: Cand[] = [];
  /** Candidate ids per item (all generated levels). */
  byItem: number[][];
  /** Index of level-0 candidate bounding boxes (for live counts and lookahead). */
  candIx: StaticIndex;
  nLevel0 = 0;
  /** Models in effect per item (grows with the `distant`/`boundary` steps). */
  models: Models[];
  state: State;
  reasons: (Reason | null)[];
  /** Ladder steps an item went through (placed or not). */
  stepsTried: string[][];
  /** Highest ladder level generated per item. */
  levelDone: number[];
  /** Level-0 distant candidates not generated yet (they are created on demand). */
  distantPending: boolean[];
  /** Items that list all their feasible level-0 places beside (or in) their marks. */
  private readonly besideKept: boolean[];
  /**
   * Whether an item has got all the places it can have without a label (see
   * {@link complete}).
   */
  exhausted: boolean[];
  /** Whether the pruning dropped a place of an item (spec §6.7). */
  private pruned: boolean[];
  /** The labels after the greedy pass, whose places its candidates were filtered by (spec §6.7). */
  first: Int32Array;
  /**
   * Candidates of each item dropped during generation because their box covers an item
   * mark (reported as `items` among the blocking classes).
   */
  staticDropped: number[];
  /** Items that lack candidates which placed labels blocked while they were generated. */
  labelDropped: boolean[];
  /** The warm-start candidate of each item (see `warmCandidate`). */
  warmCand: (number | null)[];
  /**
   * Whether each item can take the fan slot level with its anchor on the left and on the
   * right (two entries an item), for the variant it was last asked with: twice the variant,
   * plus 1 if it can; -1 = not asked (see `column` of the fan pass).
   */
  fanLevel: Int32Array;
  /**
   * Items whose label is pinned to its warm-start box (`warm_start.pin`, spec §10.1):
   * nothing moves or removes it.
   */
  pinned: boolean[];
  /**
   * The warm-start candidate of each item for a ladder variant, once computed (see
   * `warmLadderCandidate`): `undefined` = not computed yet.
   */
  warmLadder: (number | null | undefined)[];
  /**
   * The warm-start box of each item with its level-0 variant, feasible or not (for
   * nudges, see {@link warmNudges}).
   */
  warmBox: ([number, Rect] | null)[];
  /** The nudged warm-start candidates of each item with their step index, once made. */
  warmNudge: ([number, number][] | null)[];
  /** Directions of distant candidates (see `distantDirs`). */
  distantDirs: [number, P][];
  /**
   * Directions of the refined search for distant candidates (see `refinedDirs`): empty
   * where there is none.
   */
  refinedDirs: [number, P][];
  /** The items the refined search ran for (see {@link refineDistant}). */
  refined: boolean[];
  /**
   * Directions of the ladder's `distant:f` step: those of the first search, then those of
   * the refined search.
   */
  farDirs: [number, P][];
  /** Stubs (spec §6.9), when `placement.stubs` is `auto`. */
  readonly stubs: Stubs | null;
  /** A search for the places of a `keep_with` set stopped at its limit (spec §10.3). */
  gaveUp = false;
  iterations = 0;
  timeGuardHit = false;
  /** The host cancelled the solve (sticky once seen; see {@link pollCancel}). */
  cancelled = false;
  /**
   * Observer of the solver's decisions (TypeScript only, ADR project/solve-traces); null: not
   * traced.
   */
  trace: Tracer | null = null;
  /** Static cost evaluation (scratch buffers). */
  readonly evaluator: Evaluator;
  /** Scratch query window of the candidate filter. */
  private readonly window = newWindow();

  constructor(
    readonly model: Model,
    readonly obs: Obstacles,
    readonly env: Env,
    readonly pri: Priorities,
    readonly measurer: Measurer,
    public variants: Variant[][],
  ) {
    const n = model.items.length;
    this.byItem = [];
    for (let i = 0; i < n; i++) this.byItem.push([]);
    this.candIx = new StaticIndex([], model.extent, obs.indexCell);
    this.models = model.items.map((it) => it.models);
    this.state = new State(
      n,
      model.extent,
      obs.indexCell,
      pri.prio.map((p) => p.key),
      model.items.map((it) => it.len.clearance),
      model.items.map((it) => it.em()),
      model.items.map((_, i) => roots(model, i)),
      model.items.map((it) => labelGap(it.len)),
      cosDeg(MIN_ANGLE),
      obs.dynamic.lowerCover
        ? new LowerMarks(
            model.items.map((it) => it.mark()),
            model.items.map((_, k) => model.groupRep(k)),
            model.items.map((it) => obs.dynamic.labelLower.kind !== AvoidKind.Ignore && !it.extended()),
            model.extent,
            obs.indexCell,
          )
        : null,
    ).withStubs(model.placement.stubs);
    this.reasons = new Array<Reason | null>(n).fill(null);
    this.stepsTried = [];
    for (let i = 0; i < n; i++) this.stepsTried.push([]);
    this.levelDone = new Array<number>(n).fill(0);
    this.distantPending = new Array<boolean>(n).fill(false);
    this.besideKept = new Array<boolean>(n).fill(false);
    this.exhausted = new Array<boolean>(n).fill(false);
    this.pruned = new Array<boolean>(n).fill(false);
    this.first = new Int32Array(n).fill(-1);
    this.warmCand = new Array<number | null>(n).fill(null);
    this.fanLevel = new Int32Array(2 * n).fill(-1);
    this.pinned = new Array<boolean>(n).fill(false);
    this.warmLadder = new Array<number | null | undefined>(n).fill(undefined);
    this.warmBox = new Array<[number, Rect] | null>(n).fill(null);
    this.warmNudge = new Array<[number, number][] | null>(n).fill(null);
    this.staticDropped = new Array<number>(n).fill(0);
    this.labelDropped = new Array<boolean>(n).fill(false);
    this.distantDirs = distantDirs(model);
    this.refinedDirs = refinedDirs(model);
    this.refined = new Array<boolean>(n).fill(false);
    this.farDirs = this.distantDirs.concat(this.refinedDirs);
    this.stubs = Stubs.of(model, obs);
    this.evaluator = new Evaluator(model, obs, env);
  }

  /**
   * The variant of item `j` in a column (fan or boundary, spec §6.6, §6.8): its placed one,
   * with `full` at full size when the ladder shrank it; without a label its first.
   */
  columnVariant(j: number, full: boolean): number {
    const c = this.state.placed[j]!;
    if (c < 0) return 0;
    const v = this.cands[c]!.variant;
    return full ? fullSize(this.variants[j]!, v) : v;
  }

  /**
   * Whether the ladder shrank the label of one of `members`: a column takes them at full
   * size first, and at their placed sizes only when that fails (spec §6.6, §6.8).
   */
  anyShrunk(members: readonly number[]): boolean {
    return members.some((j) => this.columnVariant(j, true) !== this.columnVariant(j, false));
  }

  /** Generate and evaluate candidates for `variants[vis]` of item `i` with `models`. */
  generate(i: number, vis: readonly number[], models: Models, level: number): number[] {
    if (this.model.isGroupMember(i) || this.model.isBeyond(i)) return [];
    return this.generateMode(i, vis, models, level, false, FIRST);
  }

  /** The directions and ring band (`distant:f`) of the distant candidates of search `reach`. */
  private rays(reach: Reach): [readonly [number, P][], number | null] {
    switch (reach.kind) {
      case "first":
        return [this.distantDirs, null];
      case "refine":
        return [this.refinedDirs, null];
      case "far":
        return [this.farDirs, reach.f];
    }
  }

  /**
   * The first `k` statically feasible candidates of item `i`, generated again without the
   * pruning and the placed-label filter of {@link generateMode}, in generation order: those
   * of its variants, then those of the fallback search that ran for it (the refined search,
   * then the ladder's `distant:f` steps); with `free`, after them also those that pass the
   * filter; and whether the filter dropped any. For {@link addPlaces} and {@link omission}.
   */
  private feasibleUnfiltered(i: number, k: number, free: boolean): [Cand[], boolean] {
    const model = this.model;
    const obs = this.obs;
    const item = model.items[i]!;
    const models = this.models[i]!;
    const variants = this.variants[i]!;
    const key = this.pri.prio[i]!.key;
    const itemOcc = obs.itemOcc;
    const box = KEEP_BOX;
    // most places in a crowd cover a mark or, once `k` are found, a placed label: these are
    // skipped before their leaders are built (the marks unless a grid holds them)
    const dy = obs.dynamic;
    const marks = (dy.labelItems.isHard() || dy.labelLower.isHard()) && itemOcc === null;
    let labels = false;
    let blocked = false;
    const keep: KeepFn = (vi) => {
      if (!isRectShape(variants[vi]!.shape)) return true;
      if (itemOcc !== null && itemOcc.blockedBox(box)) return false;
      if (!marks && !labels) return true;
      const r = new Rect(box[0]!, box[1]!, box[2]!, box[3]!);
      if (marks && obs.coversMark(model, i, r)) return false;
      const inWay = labels && this.state.labelInWay(r, i, key, this.cands);
      blocked ||= inWay;
      return !inWay;
    };
    const adjKeep = itemOcc !== null || marks || free ? keep : null;
    const out: Cand[] = [];
    let at = 0;
    // then the fallback search that ran for the item: the refined search, then the
    // ladder's `distant:f` steps (spec §6.4)
    const reaches: Reach[] = [FIRST];
    if (this.refined[i]!) reaches.push({ kind: "refine" });
    model.ladder.forEach((step, si) => {
      if (step.kind === "far" && this.levelDone[i]! > si) reaches.push({ kind: "far", f: step.f });
    });
    for (const reach of reaches) {
      for (let vi = 0; vi < variants.length; vi++) {
        const v = variants[vi]!;
        // the fallback search: the item's full labels alone
        if (reach.kind !== "first" && v.level > 0) continue;
        const m0 = reach.kind !== "first" ? Models.DISTANT : models;
        const [dirs, far] = this.rays(reach);
        if (m0 === 0) continue;
        const m = ownModels(item, m0);
        labels = out.length >= k && dy.labelLabels.isHard();
        const fresh: Cand[] = [];
        if (reach.kind === "first" && v.level === 0 && this.besideKept[i]!) {
          for (const id of this.byItem[i]!) {
            const c = this.cands[id]!;
            if (id < this.nLevel0 && c.variant === vi && c.kind <= Kind.Internal && c.feasible && !c.warm) fresh.push(c);
          }
        } else if (item.extended()) {
          this.areaCandidates(item, vi, v, m, fresh, adjKeep);
        } else {
          adjacent(item, vi, v, m, this.stubs, fresh, adjKeep);
          const rank = internalRank(item, v, m);
          if (rank !== null) internal(item, vi, v, rank, fresh);
        }
        if (Models.has(m, Models.DISTANT)) distant(model, obs, item, vi, v, dirs, reach.kind === "first", far, keep, fresh);
        if (Models.has(m, Models.BOUNDARY)) boundaryCandidates(model, obs, item, variants, [vi], keep, fresh);
        // (whether distant ones were made before)
        const made = v.level > 0 || !this.distantPending[i]!;
        for (const c of fresh) {
          if (!c.evaluated) {
            c.level = v.level;
            c.setVariantShape(v);
          }
          if (out.length >= k && this.state.firstConflict(c, this.cands, obs, i, key) >= 0) {
            blocked = true;
            continue;
          }
          if (!c.evaluated) {
            const twin = made || c.kind !== Kind.Distant ? this.twin(i, c, at) : -1;
            if (twin >= 0) {
              const t = this.cands[this.byItem[i]![twin]!]!;
              c.cost = t.cost;
              c.feasible = t.feasible;
              c.evaluated = true;
              at = twin + 1;
            } else this.evaluator.evalUsable(c, v);
          }
          if (c.feasible) {
            out.push(c);
            if (out.length === k && !free) return [out, false];
          }
        }
      }
    }
    return [out, blocked];
  }

  /**
   * The position in the list of item `i` of an evaluated candidate that is the same as the
   * raw candidate `c`, −1 for none: most were evaluated when they were generated the first
   * time, in about the same order, so the search starts at `at`, behind the last one found.
   */
  private twin(i: number, c: Cand, at: number): number {
    const ids = this.byItem[i]!;
    const n = ids.length;
    for (let k = 0; k < n; k++) {
      const p = at + k < n ? at + k : at + k - n;
      const t = this.cands[ids[p]!]!;
      if (t.evaluated && !t.warm && t.samePlace(c)) return p;
    }
    return -1;
  }

  /**
   * The candidates of an area anchor for variant `vi` (spec §6.5): places inside the
   * polygon; where the label fits nowhere inside, over its edge and beside its outline, or
   * beside the dot of an area that is too small to see. A pass for leaders alone (the
   * ladder's `distant` and `boundary` steps) makes none of them again.
   */
  private areaCandidates(item: Item, vi: number, v: Variant, models: Models, fresh: Cand[], adjKeep: KeepFn | null): void {
    const inside: Cand[] = [];
    if (item.line !== null) {
      // line anchors: places along the line; beside the dot halfway along it only when
      // the label has none (spec §6.5a)
      line(item, vi, v, inside);
    } else {
      const rank = areaRank(item);
      if (rank !== null) area(item, vi, v, rank, inside);
    }
    if (inside.length === 0 && item.ownOnly()) {
      // no place in the area or along the line: no label
    } else if (inside.length === 0 && item.bare) {
      if (!Models.has(models, Models.ADJACENT) && !Models.has(models, Models.SLIDER)) return;
      const places: Cand[] = [];
      outsidePlaces(this.model, this.obs, item, vi, v, places);
      for (const c of places) {
        KEEP_BOX[0] = c.rect.x0;
        KEEP_BOX[1] = c.rect.y0;
        KEEP_BOX[2] = c.rect.x1;
        KEEP_BOX[3] = c.rect.y1;
        if (adjKeep === null || adjKeep(vi)) fresh.push(c);
      }
    } else if (inside.length === 0) {
      adjacent(item, vi, v, models, this.stubs, fresh, adjKeep);
    } else if (Models.has(models, Models.ADJACENT) || Models.has(models, Models.SLIDER) || Models.has(models, Models.INTERNAL)) {
      for (const c of inside) fresh.push(c);
    }
  }

  /**
   * Give item `i` all its places (spec §10.2): every statically feasible candidate, those
   * that the pruning and the placed-label filter of §6.7 dropped included; with `ladder`,
   * those of the whole ladder.
   */
  complete(i: number, ladder: boolean): void {
    this.addPlaces(i, Infinity, false, ladder);
  }

  /**
   * Give item `i` of a pinned solve, which has no label, the places it may take there (spec
   * §10.1): as {@link complete}, but only the ones that no label or leader of higher or
   * equal priority blocks, as none of those moves any more. The first
   * {@link EXPLAIN_CANDIDATES} whether blocked or not, when they are to explain its omission.
   */
  completeFree(i: number): void {
    this.addPlaces(i, this.model.output.explanations ? EXPLAIN_CANDIDATES : 0, true, true);
  }

  /** Exchange the candidates of item `i` for {@link feasibleUnfiltered}. */
  private addPlaces(i: number, k: number, free: boolean, ladder: boolean): void {
    if (this.model.isGroupMember(i) || this.model.isBeyond(i)) return;
    const placed = this.state.placed[i]!;
    if (ladder) {
      this.model.ladder.forEach((step, si) => {
        if (this.levelDone[i]! <= si) this.ladderCandidates(i, si);
        if (step.kind === "distant") this.refineDistant(i, si + 1);
      });
      this.exhausted[i] = true;
    }
    // (the rejected ones stay for the explanation of an omitted item, spec §9.3)
    if (this.model.output.explanations) for (const c of this.byItem[i]!) this.ensureEval(c);
    const [all, blocked] = this.feasibleUnfiltered(i, k, free);
    this.distantPending[i] = false;
    this.besideKept[i] = false;
    this.labelDropped[i] = blocked;
    const ids = this.byItem[i]!.filter((c) => {
      const k = this.cands[c]!;
      return c === placed || k.warm || (k.evaluated && !k.feasible);
    });
    for (const c of all) {
      ids.push(this.cands.length);
      this.cands.push(c);
    }
    this.byItem[i] = ids;
  }

  /** The boxes, with their leaders, that labels have left since the greedy pass. */
  left(): Rect[] {
    const out: Rect[] = [];
    this.first.forEach((c, i) => {
      if (c >= 0 && c !== this.state.placed[i]) out.push(this.cands[c]!.bbox());
    });
    return out;
  }

  /**
   * Whether a free place of the omitted item `i` can be missing among its candidates
   * (spec §10.3); `left`: {@link left}.
   */
  lacksPlaces(i: number, left: readonly Rect[]): boolean {
    if (this.exhausted[i]) return false;
    // (an item can lose its label before it has come to all steps)
    let steps = 0;
    for (const step of this.model.ladder) if (step.kind !== "omit") steps += 1;
    if (this.pruned[i] || this.distantPending[i] || steps > this.levelDone[i]!) return true;
    const reach = this.reach(i);
    return left.some((r) => reach === null || reach.touches(r));
  }

  /**
   * A box around every label with its leader that item `i` can have, and the gaps they
   * keep; `null` for an item whose labels can be anywhere.
   */
  private reach(i: number): Rect | null {
    const item = this.model.items[i]!;
    const models = this.models[i]!;
    if (
      Models.has(models, Models.BOUNDARY) ||
      item.area !== null ||
      item.line !== null ||
      this.model.groupMembers(i).length > 0
    ) {
      return null;
    }
    const len = item.len;
    let far = len.offset + len.stubLength;
    if (Models.has(models, Models.DISTANT)) far = maxf(far, len.anchorGap + len.leaderMax);
    let w = 0;
    let h = 0;
    for (const v of this.variants[i]!) {
      w = maxf(w, v.w);
      h = maxf(h, v.h);
    }
    const gap = this.state.leaderReach(this.obs.dynamic) + this.state.marginMax() + 1;
    const dx = far + w + gap;
    const dy = far + h + gap;
    const b = item.shape.bbox();
    return new Rect(b.x0 - dx, b.y0 - dy, b.x1 + dx, b.y1 + dy);
  }

  /**
   * Why item `i` has no label and, with the explanations of `output.include`, its best feasible candidates,
   * which placed labels block (spec §9.3): the {@link EXPLAIN_CANDIDATES} cheapest kept
   * ones, else the first ones of those dropped while they were generated. Without the
   * option, a candidate blocked before it was evaluated counts as feasible.
   */
  omission(i: number): [Reason, Cand[]] {
    const reason = this.reasons[i] ?? Reason.OmittedByPriority;
    const open = reason === Reason.NoFeasibleCandidate;
    const kept = this.byItem[i]!;
    let best: Cand[] = [];
    let blocked: boolean;
    if (this.model.output.explanations) {
      for (const c of kept) this.ensureEval(c);
      const byCost = (a: Cand, b: Cand): number => cmpF64(a.cost, b.cost);
      // (sorted stably: ties in the order of the ids, which is that of the list)
      best = kept
        .map((c) => this.cands[c]!)
        .filter((c) => c.feasible)
        .sort(byCost)
        .slice(0, EXPLAIN_CANDIDATES);
      if (open && best.length === 0 && !this.exhausted[i]) {
        best = this.feasibleUnfiltered(i, EXPLAIN_CANDIDATES, false)[0].sort(byCost);
      }
      blocked = best.length > 0;
    } else {
      blocked = this.labelDropped[i]! || kept.some((c) => this.cands[c]!.feasible || !this.cands[c]!.evaluated);
    }
    return [open && blocked ? Reason.OmittedByPriority : reason, best];
  }

  /** Statically evaluate candidate `cid` if it is not evaluated yet. */
  ensureEval(cid: number): void {
    const c = this.cands[cid]!;
    if (c.evaluated) return;
    const v = this.variants[c.item]![c.variant]!;
    // nothing compares the cost of an infeasible candidate evaluated here: the evaluation
    // stops at its first violation, unless the candidates are listed (or traced)
    if (this.model.output.candidates || this.trace !== null) this.evaluator.eval(c, v, null);
    else this.evaluator.evalUsable(c, v);
  }

  /**
   * `lazy`: skip static evaluation and pruning (ladder candidates; see `ensureEval`).
   * `reach`: the distant candidates; those of the fallback search (the refined
   * search, see {@link refineDistant}, or the ladder's `distant:f` step) have no free-space
   * seeds.
   */
  generateMode(i: number, vis: readonly number[], models: Models, level: number, lazy: boolean, reach: Reach): number[] {
    const state = this.state;
    // (the label over its mark is in the way of all places of an item)
    if (this.trace === null && state.markCovered(i, this.cands)) {
      this.labelDropped[i] = true;
      return [];
    }
    const model = this.model;
    const [dirs, far] = this.rays(reach);
    const obs = this.obs;
    const item = model.items[i]!;
    // While labels are placed (ladder steps, on-demand distant candidates), candidates
    // blocked (hard) by a placed label or leader of higher or equal priority are dropped
    // (spec §6.7): they cannot be used while that label stays. The local search, which can
    // move it, generates them again (`complete`). The occupancy grid, or while it holds less
    // important labels too (pinned ones) a test of the box, rejects most of them before their
    // leaders are built; the exact test below decides the rest.
    const keyI = this.pri.prio[i]!.key;
    const filter = state.nPlaced > 0;
    const labels = filter && obs.dynamic.labelLabels.isHard();
    const mk = state.maxPlacedKey();
    const occ = labels && mk !== null && mk <= keyI ? state.occupancy() : null;
    const variants = this.variants[i]!;
    const itemOcc = obs.itemOcc;
    // both grids cover the model extent with the same cells: one window serves both
    const shared = itemOcc !== null && occ !== null && itemOcc.sameCells(occ);
    const win = this.window;
    let dropped = 0;
    let early = 0;
    // `keep` serves non-internal candidates only (internal labels sit on their mark)
    const box = KEEP_BOX;
    const keep: KeepFn = (vi) => {
      if (!(labels || itemOcc !== null) || !isRectShape(variants[vi]!.shape)) return true;
      const w = occ !== null && occ.windowBox(box, win);
      if (itemOcc !== null) {
        const hit = shared ? w && itemOcc.blockedIn(win) : itemOcc.blockedBox(box);
        if (hit) {
          dropped += 1;
          return false;
        }
      }
      let blocked = false;
      if (occ !== null) blocked = w && occ.blockedIn(win);
      else if (labels) blocked = state.labelInWay(new Rect(box[0]!, box[1]!, box[2]!, box[3]!), i, keyI, this.cands);
      if (blocked) early += 1;
      return !blocked;
    };
    // Rust creates the adjacent and slider candidates and then drops those `keep` rejects;
    // `adjacent` applies the same test to the same boxes in the same order before creating
    // them (internal candidates are exempt either way).
    const adjKeep = labels || itemOcc !== null ? keep : null;
    const fresh: Cand[] = [];
    const gm = ownModels(item, models);
    for (const vi of vis) {
      const v = variants[vi]!;
      if (item.extended()) {
        this.areaCandidates(item, vi, v, gm, fresh, adjKeep);
      } else {
        adjacent(item, vi, v, gm, this.stubs, fresh, adjKeep);
        const rank = internalRank(item, v, gm);
        if (rank !== null) internal(item, vi, v, rank, fresh);
      }
      if (Models.has(gm, Models.DISTANT)) distant(model, obs, item, vi, v, dirs, reach.kind === "first", far, keep, fresh);
    }
    if (Models.has(gm, Models.BOUNDARY)) boundaryCandidates(model, obs, item, variants, vis, keep, fresh);
    this.staticDropped[i] += dropped;
    for (const c of fresh) {
      c.level = level;
      c.setVariantShape(variants[c.variant]!);
      if (reach.kind !== "first") c.fallback = true;
    }
    let kept: Cand[] = fresh;
    if (filter) {
      kept = [];
      for (const c of fresh) if (state.firstConflict(c, this.cands, obs, i, keyI) < 0) kept.push(c);
    }
    if (early > 0 || kept.length < fresh.length) this.labelDropped[i] = true;
    if (lazy) {
      const ids: number[] = [];
      for (const c of kept) {
        ids.push(this.cands.length);
        this.cands.push(c);
      }
      for (const id of ids) this.byItem[i]!.push(id);
      if (this.trace !== null) this.trace.generated(i, level, fresh, kept, Infinity, early + dropped);
      return ids;
    }
    const ev = this.evaluator;
    // a candidate stops at its first violation, unless its cost is listed all the same
    // (`output.include`) or traced
    const listed = model.output.candidates || this.trace !== null;
    let best = Infinity;
    for (const c of kept) {
      const v = this.variants[c.item]![c.variant]!;
      if (listed) ev.eval(c, v, null);
      else ev.evalUsable(c, v);
      if (c.feasible) best = minf(best, c.cost);
    }
    let lim = Infinity;
    if (Number.isFinite(best)) lim = model.placement.pruneFactor * Math.abs(best) + 1 + minf(best, 0);
    const ids: number[] = [];
    const byItem = this.byItem[i]!;
    for (const c of kept) {
      if (c.feasible && c.cost > lim) {
        this.pruned[i] = true;
        continue;
      }
      ids.push(this.cands.length);
      byItem.push(this.cands.length);
      this.cands.push(c);
    }
    if (this.trace !== null) this.trace.generated(i, level, fresh, kept, lim, early + dropped);
    return ids;
  }

  /**
   * Level-0 candidates of all items, then the candidate index. Distant candidates are
   * generated on demand (see {@link ensureDistant}).
   */
  generateLevel0(): void {
    const n = this.model.items.length;
    const warm = this.variants.map((_, i) => (this.pollCancel() ? null : this.warmCandidate(i)));
    const sure = this.surePins(warm);
    for (let i = 0; i < n; i++) {
      if (this.pollCancel()) break;
      const m = this.models[i]!;
      this.distantPending[i] = Models.has(m, Models.DISTANT);
      if (!sure[i]) {
        this.generate(i, range(this.variants[i]!.length), m & ~Models.DISTANT, 0);
        this.besideKept[i] = !this.pruned[i]!;
      }
      const c = warm[i]!;
      if (c === null || this.outOfSight(i, c)) continue;
      this.warmCand[i] = this.cands.length;
      this.byItem[i]!.push(this.cands.length);
      this.cands.push(c);
    }
    // auto preset: enable distant labels when crowded
    const ac = this.model.autoCrowded;
    if (ac !== null) {
      const [frac, crowdedModels] = ac;
      // (the items a window labels: those beyond its working extent have no candidates)
      let nLabeled = n;
      let lacking = 0;
      for (let i = 0; i < n; i++) {
        if (this.model.isBeyond(i)) {
          nLabeled -= 1;
          continue;
        }
        let ok = false;
        for (const cid of this.byItem[i]!) {
          const c = this.cands[cid]!;
          if (c.feasible && (c.kind === Kind.Adjacent || c.kind === Kind.Slider || c.kind === Kind.Internal)) {
            ok = true;
            break;
          }
        }
        if (!ok) lacking += 1;
      }
      if (n > 0 && lacking > frac * nLabeled) {
        if (this.trace !== null) this.trace.crowded(lacking, n);
        for (let i = 0; i < n; i++) {
          if (this.pollCancel()) break;
          const add = crowdedModels & ~this.models[i]!;
          if (add !== 0) {
            this.models[i] = this.models[i]! | add;
            if (Models.has(add, Models.DISTANT)) this.distantPending[i] = true;
            const rest = add & ~Models.DISTANT;
            if (rest !== 0 && !sure[i]) {
              this.generate(i, range(this.variants[i]!.length), rest, 0);
              this.besideKept[i] = false; // (not in the order of `feasibleUnfiltered`)
            }
          }
        }
      }
    }
    this.nLevel0 = this.cands.length;
    // (the greedy pass, which alone asks this index, passes over an infeasible candidate)
    this.candIx = new StaticIndex(
      this.cands.map((c) => (c.feasible ? c.bbox() : Rect.EMPTY)),
      this.model.extent,
      this.obs.indexCell,
    );
  }

  /** The warm-start box of item `i` as an extra level-0 candidate of the variant of its size. */
  private warmCandidate(i: number): Cand | null {
    const { model } = this;
    const item = model.items[i]!;
    const b = model.warm.get(item.id);
    if (b === undefined || b === null || model.isGroupMember(i) || model.isBeyond(i)) return null;
    const vi = sizedLike(this.variants[i]!, 0, b);
    if (vi < 0) return null;
    this.warmBox[i] = [vi, b];
    return this.warmAs(i, vi, b);
  }

  /**
   * The warm-start box `rect` of item `i` as an extra candidate of its variant `vi`: the first
   * statically feasible one that it can be (see {@link warm}).
   */
  private warmAs(i: number, vi: number, rect: Rect): Cand | null {
    const { model } = this;
    const v = this.variants[i]![vi]!;
    for (const c of warm(model, this.obs, model.items[i]!, vi, v, rect)) {
      c.warm = true;
      c.pin = model.pins(i) && !model.warmYield;
      c.setVariantShape(v);
      this.evaluator.eval(c, v, null);
      if (c.feasible) return c;
    }
    return null;
  }

  /**
   * The items sure to be pinned to their warm-start candidates (`warm`, spec §10.1): they
   * need no other ones. With `pin: true` and no label budget, those whose candidate is clear
   * of every place another label may be pinned to.
   */
  private surePins(warm: readonly (Cand | null)[]): boolean[] {
    const m = this.model;
    const { state } = this;
    const sure = new Array<boolean>(warm.length).fill(false);
    if (!m.warmPin || m.warmYield || m.maxLabels !== null) return sure;
    const places = warm.map((c, i) => this.pinPlace(i, c));
    const dy = this.obs.dynamic;
    const reach = 1e-6 + state.leaderReach(dy) + state.marginMax();
    const ix = new StaticIndex(
      places.map((r) => r.inflate(reach)),
      m.extent,
      this.obs.indexCell,
    );
    warm.forEach((c, i) => {
      const place = places[i]!;
      if (c === null || place.isEmpty()) return;
      // (a `keep_with` set may lose its pins; the `auto` preset counts the items without a
      // place beside their marks; a box out of view may give way to another place)
      const view = m.items[i]!.view;
      const outOfView = view !== null && !view.touches(c.rect);
      if (this.pri.setOf[i]! >= 0 || (m.autoCrowded !== null && c.kind === Kind.Distant) || outOfView) return;
      const clash = (j: number): boolean => {
        const o = warm[j]!;
        return j !== i && (o === null || pairConflict(c, o, dy, state.spacing(i, j)) || state.pairLower(c, o));
      };
      sure[i] = ix.find(place, clash) < 0;
    });
    return sure;
  }

  /**
   * The bounding box of the label that item `i` may be pinned to, its leader and the item's
   * mark: of the warm-start candidate `c`, or without one of the warm-start box of a ladder
   * variant (see {@link warmLadderCandidate}). Empty without either.
   */
  private pinPlace(i: number, c: Cand | null): Rect {
    const m = this.model;
    const item = m.items[i]!;
    if (!m.pins(i) || m.isGroupMember(i) || m.isBeyond(i)) return Rect.EMPTY;
    const mark = item.shape.bbox();
    if (c !== null) return mark.union(c.bbox());
    const b = m.warm.get(item.id);
    // (with a `warmBox`: a full label, not feasible there)
    if (b === undefined || b === null || this.warmBox[i] !== null) return Rect.EMPTY;
    // however it is turned, with leaders that start at the gap from the marks
    const r = 0.5 * len2d(b.w(), b.h()) + 0.5;
    const gap = item.len.anchorGap;
    let place = Rect.fromCenter(b.center(), r, r).union(mark.inflate(gap));
    for (const k of m.groupMembers(i)) place = place.union(m.leaderMark(i, k)[1].bbox().inflate(gap));
    const l = m.warmLeaders.get(item.id);
    if (l?.kind === "line") for (const p of l.pts.concat(l.curve ?? [])) place = place.addPoint(p);
    return place;
  }

  /**
   * Whether the warm-start box `c` of item `i`, an area or a line, has gone out of view while
   * one of the item's other candidates lies in view (spec §6.7).
   */
  private outOfSight(i: number, c: Cand): boolean {
    const view = this.model.items[i]!.view;
    if (view === null || view.touches(c.rect)) return false;
    return this.byItem[i]!.some((k) => {
      const o = this.cands[k]!;
      return o.feasible && view.containsRect(o.rect);
    });
  }

  /** Generate the pending level-0 distant candidates of item `i` (once). */
  ensureDistant(i: number): number[] {
    if (!this.distantPending[i]) return [];
    this.distantPending[i] = false;
    const vis: number[] = [];
    this.variants[i]!.forEach((v, k) => {
      if (v.level === 0) vis.push(k);
    });
    return this.generate(i, vis, Models.DISTANT, 0);
  }

  /**
   * The refined search for item `i` (spec §6.4): distant candidates of ladder level
   * `level` for its full labels, in the directions between those tried, generated like a
   * ladder step's. None without a refined search, or once it has run for the item.
   */
  refineDistant(i: number, level: number): number[] {
    if (this.refinedDirs.length === 0 || this.refined[i]!) return [];
    this.refined[i] = true;
    return this.generateMode(i, this.fullLabels(i), Models.DISTANT, level, true, { kind: "refine" });
  }

  /** The full labels of item `i` (its level-0 variants), which the fallback search tries (spec §6.4). */
  private fullLabels(i: number): number[] {
    const vs = this.variants[i]!;
    const out: number[] = [];
    for (let v = 0; v < vs.length; v++) if (vs[v]!.level === 0) out.push(v);
    return out;
  }

  /**
   * What candidate `c` of item `i` costs the solver besides its static cost: the soft costs
   * against the placed labels and leaders (`State.dynamicCost`), and the marks of less
   * important items it covers (`State.coverCost`).
   */
  dynamicCost(i: number, c: number): number {
    const cand = this.cands[c]!;
    return this.state.dynamicCost(cand, this.cands, this.obs, i) + this.state.coverCost(cand);
  }

  /** What candidate `c` costs the solver whatever labels are around it. */
  loneCost(c: number): number {
    const cand = this.cands[c]!;
    return cand.cost + this.state.coverCost(cand);
  }

  /**
   * Whether candidate `c` is a last resort: its label covers the mark of a less important
   * item (spec §10.1).
   */
  isLast(c: number): boolean {
    return this.state.coverCost(this.cands[c]!) > 0;
  }

  /**
   * Whether item `i` still lacks a good place: it has no label, or its label is a last resort
   * (with `prefix` omission that is good: the marks it covers do not end the prefix).
   */
  isShort(i: number): boolean {
    const c = this.state.placed[i]!;
    return c < 0 || (this.model.omission !== Omission.Prefix && this.isLast(c));
  }

  /** Whether `priority.budget.max_labels` labels are placed. */
  labelCapReached(): boolean {
    const m = this.model.maxLabels;
    return m !== null && this.state.nPlaced >= m;
  }

  /** Whether `priority.budget.max_labels` allows one more label once `removed` placed ones are removed. */
  budgetAllows(removed = 0): boolean {
    const m = this.model.maxLabels;
    return m === null || this.state.nPlaced < m + removed;
  }

  /**
   * With a budget (`priority.budget`), the placed items, the least important first (for
   * {@link budgetBelow}).
   */
  budgetHolders(): readonly number[] {
    if (this.model.maxLabels === null) return NO_ITEMS;
    return this.pri.order.filter((j) => this.state.placed[j]! >= 0).reverse();
  }

  /**
   * The `holders` ({@link budgetHolders}) of strictly lower key than item `h`: the budget is
   * `h`'s before it is theirs (spec §9.2).
   */
  budgetBelow(h: number, holders: readonly number[]): readonly number[] {
    const prio = this.pri.prio;
    let k = 0;
    while (k < holders.length && prio[holders[k]!]!.key > prio[h]!.key) k += 1;
    return holders.slice(0, k);
  }

  /**
   * Add the placed partners of the labels `out` that leave: a `keep_with` set leaves as a
   * whole.
   */
  addPartners(out: number[]): void {
    for (let k = 0, n = out.length; k < n; k++) {
      for (const m of this.pri.unit(out[k]!)) if (this.state.placed[m]! >= 0 && !out.includes(m)) out.push(m);
    }
  }

  /** Lower bound of the static cost of any leadered candidate of item `i`. */
  leaderCostBound(i: number): number {
    const w = this.model.weights;
    const it = this.model.items[i]!;
    return w.leader + (w.leaderLength * it.len.leaderMin) / it.em() + w.position;
  }

  /**
   * Run ladder step `si` for item `i`: create its variants/candidates (once) and return
   * the new candidate ids.
   */
  ladderCandidates(i: number, si: number): number[] {
    const level = (si + 1) & 0xff;
    if (this.levelDone[i]! >= level) return this.byItem[i]!.filter((c) => this.cands[c]!.level === level);
    this.levelDone[i] = level;
    const step = this.model.ladder[si]!;
    const item = this.model.items[i]!;
    switch (step.kind) {
      case "alternatives":
      case "wrap":
      case "truncate":
      case "shrink": {
        const fresh = ladderVariants(
          this.measurer,
          item,
          step,
          this.variants[i]!,
          this.model.degrade,
        );
        if (fresh.length === 0) return [];
        const vs = this.variants[i]!;
        const start = vs.length;
        for (const v of fresh) {
          v.level = level;
          vs.push(v);
        }
        const vis: number[] = [];
        for (let k = start; k < vs.length; k++) vis.push(k);
        return this.generateMode(i, vis, this.models[i]!, level, true, FIRST);
      }
      case "distant": {
        if (Models.has(this.models[i]!, Models.DISTANT)) return this.ensureDistant(i);
        this.models[i] = Models.with(this.models[i]!, Models.DISTANT);
        return this.generateMode(i, range(this.variants[i]!.length), Models.DISTANT, level, true, FIRST);
      }
      case "far":
        // the outer rings of the item's full labels, for an item that found no place
        // nearer (spec §10.1)
        return this.generateMode(i, this.fullLabels(i), Models.DISTANT, level, true, { kind: "far", f: step.f });
      case "boundary": {
        if (Models.has(this.models[i]!, Models.BOUNDARY)) return [];
        this.models[i] = Models.with(this.models[i]!, Models.BOUNDARY);
        return this.generateMode(i, range(this.variants[i]!.length), Models.BOUNDARY, level, true, FIRST);
      }
      default:
        return [];
    }
  }

  /**
   * Whether the label of item `j` is pinned and holds its place against every other item
   * (spec §10.1): not with `warm_start.pin: "yield"`, where a more important item may
   * remove it.
   */
  holds(j: number): boolean {
    return this.pinned[j] === true && !this.model.warmYield;
  }

  /**
   * The warm box of item `i` as a candidate of the ladder variant of its size, when no
   * level-0 variant has that size (the previous solve degraded the label): the ladder
   * steps run in order, as the ladder would run them, until one creates a variant of that
   * size. Like the level-0 warm candidate (`warmCandidate`), it is slider-kind or distant
   * with a straight leader, and only statically feasible ones count. Computed once per
   * item.
   */
  warmLadderCandidate(i: number): number | null {
    const known = this.warmLadder[i];
    if (known !== undefined) return known;
    this.warmLadder[i] = null;
    if (this.model.isBeyond(i)) return null;
    const item = this.model.items[i]!;
    const b = this.model.warm.get(item.id);
    if (b === undefined || b === null) return null;
    if (sizedLike(this.variants[i]!, 0, b) >= 0) return null;
    const steps = this.model.ladder.slice();
    for (let si = 0; si < steps.length; si++) {
      const step = steps[si]!;
      if (step.kind === "omit") break;
      const level = (si + 1) & 0xff;
      this.ladderCandidates(i, si);
      if (step.kind !== "alternatives" && step.kind !== "wrap" && step.kind !== "truncate" && step.kind !== "shrink") {
        continue;
      }
      const vs = this.variants[i]!;
      const vi = sizedLike(vs, level, b);
      if (vi < 0) continue;
      const c = this.warmAs(i, vi, b);
      if (c === null || this.outOfSight(i, c)) return null;
      const id = this.cands.length;
      this.byItem[i]!.push(id);
      this.cands.push(c);
      this.warmLadder[i] = id;
      return id;
    }
    return null;
  }

  /**
   * The warm-start box of item `i` on its slider path, there and nudged along it (steps of
   * 0.05, 0.1, 0.2, 0.4 and 0.8 em, both ways), as statically feasible level-0 candidates with
   * their step index; made once.
   */
  warmNudges(i: number): [number, number][] {
    const known = this.warmNudge[i];
    if (known !== null && known !== undefined) return known;
    const ids: [number, number][] = [];
    const wb = this.warmBox[i];
    if (wb !== null && wb !== undefined) {
      const [vi, rect] = wb;
      const item = this.model.items[i]!;
      const em = item.em();
      const steps = [0, 0.05, 0.1, 0.2, 0.4, 0.8].map((k) => k * em);
      const v = this.variants[i]![vi]!;
      for (const [si, c] of warmNudges(item, vi, v, rect, steps, this.models[i]!)) {
        c.level = 0;
        c.warm = true;
        c.setVariantShape(v);
        this.evaluator.eval(c, v, null);
        if (c.feasible) {
          const id = this.cands.length;
          this.byItem[i]!.push(id);
          this.cands.push(c);
          ids.push([si, id]);
        }
      }
    }
    this.warmNudge[i] = ids;
    return ids;
  }

  now(): number {
    return envNow(this.env);
  }

  /**
   * Poll the host's cancellation request (`Env.cancelled`); once set it stays set. The
   * solver then stops improving and returns the best valid state so far.
   */
  pollCancel(): boolean {
    if (!this.cancelled && envCancelled(this.env)) this.cancelled = true;
    return this.cancelled;
  }

  /**
   * With `prefix` omission (spec §9.2): whether item `i` keeps the prefix going — it is
   * placed, merged into a group label, or has no candidate because a placed label of a
   * more important item covers its mark (§4.4).
   */
  inPrefix(i: number): boolean {
    const reason = this.reasons[i];
    if (this.state.placed[i]! >= 0 || reason === Reason.Grouped || reason === Reason.Outside) return true;
    return this.state.markCovered(i, this.cands);
  }

  /**
   * With `prefix` omission: the total-order position of the first item from position
   * `from` on that ends the prefix (see {@link inPrefix}), the number of items when none
   * does.
   */
  prefixEnd(from: number): number {
    let r = from;
    while (r < this.pri.order.length && this.inPrefix(this.pri.order[r]!)) r++;
    return r;
  }

  /**
   * With `prefix` omission and labels that may cover the marks of less important items:
   * the end of the prefix, which moves of placed labels keep (see {@link uncovers}), else
   * null.
   */
  prefixGuard(): number | null {
    return this.model.omission === Omission.Prefix && this.state.hasLower() ? this.prefixEnd(0) : null;
  }

  /**
   * With `prefix` omission: whether the labels that left the candidates `old` covered the
   * mark of an item before position `end` of the total order that now ends the prefix
   * (`buf`: scratch). Moves of placed labels must not do that.
   */
  uncovers(old: readonly number[], end: number, buf: number[]): boolean {
    for (const c of old) {
      this.state.lowerCovered(this.cands[c]!, buf);
      for (let k = 0; k < buf.length; k++) {
        const j = buf[k]!;
        if (this.pri.prio[j]!.rank < end && !this.inPrefix(j)) return true;
      }
    }
    return false;
  }
}

/** `0..n` as an array. */
export function range(n: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push(i);
  return out;
}
