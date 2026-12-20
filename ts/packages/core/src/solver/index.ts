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
import { Stubs, distant, distantDirs, refinedDirs } from "../leaders.js";
import { cosDeg } from "../detmath.js";
import { cmpF64, maxf, minf } from "../math.js";
import { type Item, type Model, Models, Omission, labelGap } from "../model/index.js";
import type { Obstacles } from "../obstacles.js";
import type { Priorities } from "../priority.js";
import { StaticIndex } from "../spatial.js";
import { newWindow } from "../grid/occupancy.js";
import { LowerMarks, State } from "./state.js";
import type { Tracer } from "../trace.js";

/** Why an item ended up unplaced. */
export const Reason = {
  OmittedByPriority: 0,
  NoFeasibleCandidate: 1,
  BudgetExhausted: 2,
  KeepWith: 3,
  Grouped: 4,
  /** Beyond the working extent of a window (spec §2.3). */
  Outside: 5,
} as const;
export type Reason = (typeof Reason)[keyof typeof Reason];

/** No removed items (`Solve.budgetAllows`). */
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
  /** The first search: `distant_directions` directions on the rings up to `max_distance`, and the free-space seeds. */
  | { kind: "first" }
  /** Pass `pass` (1, 2, …) of the refined search: the directions between those tried. */
  | { kind: "refine"; pass: number }
  /** The ladder's `distant:f` step: the rings beyond `max_distance`, up to `f` times it. */
  | { kind: "far"; f: number };

const FIRST: Reach = { kind: "first" };

/** Everything the solver works on. */
/**
 * The models whose candidates an item gets: a line whose label lies along it or nowhere
 * (`placement.line_fallback: none`) takes no label on a leader either.
 */
function lineModels(item: Item, models: Models): Models {
  return item.lineOnly() ? ((models & ~(Models.DISTANT | Models.BOUNDARY)) as Models) : models;
}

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
  /**
   * Candidates of each item dropped during generation because their box covers an item
   * mark (reported as `items` among the blocking classes).
   */
  staticDropped: number[];
  /**
   * Whether the pruning of §6.7 dropped a level-0 candidate of each item other than a
   * distant one: only then can the item's regenerated level-0 candidates hold one of its
   * models at level 0 that it does not have.
   */
  prunedLevel0: boolean[];
  /** The warm-start candidate of each item (see `generateWarm`). */
  warmCand: (number | null)[];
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
   * Directions of each pass of the refined search for distant candidates (see
   * `refinedDirs`): `placement.distant_refine` passes, none for the leader styles without
   * them.
   */
  refinedDirs: [number, P][][];
  /** Passes of the refined search run per item (see {@link refineDistant}). */
  refined: number[];
  /**
   * Directions of the ladder's `distant:f` step: those of the first search, then those of
   * the passes of the refined search.
   */
  farDirs: [number, P][];
  /** Stubs (spec §6.9), when `placement.stubs` is `auto`. */
  readonly stubs: Stubs | null;
  /**
   * Statically feasible candidates of unplaced items that the placed-label filter had
   * dropped (see {@link feasibleUnfiltered}); explanations only.
   */
  blockedFeasible: Cand[][];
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
      model.items.map((it) => labelGap(it.len)),
      model.leaders.minAngleBetween > 0 ? cosDeg(model.leaders.minAngleBetween) : 1,
      obs.dynamic.lowerCover
        ? new LowerMarks(
            model.items.map((it) => it.shape),
            model.items.map((_, k) => model.groupRep(k)),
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
    this.warmCand = new Array<number | null>(n).fill(null);
    this.pinned = new Array<boolean>(n).fill(false);
    this.warmLadder = new Array<number | null | undefined>(n).fill(undefined);
    this.warmBox = new Array<[number, Rect] | null>(n).fill(null);
    this.warmNudge = new Array<[number, number][] | null>(n).fill(null);
    this.staticDropped = new Array<number>(n).fill(0);
    this.prunedLevel0 = new Array<boolean>(n).fill(false);
    this.distantDirs = distantDirs(model);
    this.refinedDirs = [];
    for (let pass = 1; pass <= model.placement.distantRefine; pass++) {
      const dirs = refinedDirs(model, pass);
      if (dirs.length > 0) this.refinedDirs.push(dirs);
    }
    this.refined = new Array<number>(n).fill(0);
    this.farDirs = this.distantDirs.slice();
    for (let pass = 1; pass <= model.placement.distantRefine; pass++) for (const d of refinedDirs(model, pass)) this.farDirs.push(d);
    this.stubs = Stubs.of(model, obs);
    this.blockedFeasible = [];
    for (let i = 0; i < n; i++) this.blockedFeasible.push([]);
    this.evaluator = new Evaluator(model, obs, env);
  }

  /**
   * The variant of placed item `j` (candidate `c`) in a column (fan or boundary, spec §6.6,
   * §6.8): its placed one, at full size with `full` when the ladder shrank it.
   */
  columnVariant(j: number, c: number, full: boolean): number {
    const v = this.cands[c]!.variant;
    return full ? fullSize(this.variants[j]!, v) : v;
  }

  /**
   * Whether a placed label among `members` is shrunk: a column takes them at full size
   * first, and with their placed sizes only when that column fails (spec §6.6, §6.8).
   */
  anyShrunk(members: readonly number[]): boolean {
    return members.some((j) => {
      const c = this.state.placed[j]!;
      return c >= 0 && this.columnVariant(j, c, true) !== this.columnVariant(j, c, false);
    });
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
        return [this.refinedDirs[reach.pass - 1]!, null];
      case "far":
        return [this.farDirs, reach.f];
    }
  }

  /**
   * Up to `k` statically feasible candidates of item `i` among those that the
   * placed-label filter of {@link generateMode} may have dropped, generated again without that filter, in
   * generation order: the distant candidates and the models added by ladder steps of the
   * item's level-0 variants, and every candidate of its ladder variants, then those of the
   * fallback search that ran for it (the passes of the refined search, then the ladder's
   * `distant:f` steps). For the
   * explanation of an omitted item (spec §9.3) whose kept candidates all violate a static
   * hard constraint: it was blocked by placed labels when one of these exists.
   */
  feasibleUnfiltered(i: number, k: number): Cand[] {
    const model = this.model;
    const obs = this.obs;
    const item = model.items[i]!;
    const models = this.models[i]!;
    // level-0 variants: their adjacent, slider, internal and boundary candidates were
    // generated before any label was placed (all kept); distant candidates on demand
    const level0 = (models & ~item.models) | (models & Models.DISTANT);
    const variants = this.variants[i]!;
    const itemOcc = obs.itemOcc;
    const box = KEEP_BOX;
    // the item-mark test of generateMode, without the placed labels
    const keep: KeepFn = (vi) =>
      itemOcc === null || !isRectShape(variants[vi]!.shape) || !itemOcc.blockedBox(box);
    const adjKeep = itemOcc !== null ? keep : null;
    const sliderPerGap = model.placement.sliderPerGap;
    const circleRatio = model.placement.internalCircleRatio;
    const out: Cand[] = [];
    // then the fallback search that ran for the item: the passes of the refined search,
    // then the ladder's `distant:f` steps (spec §6.4)
    const reaches: Reach[] = [FIRST];
    for (let pass = 1; pass <= this.refined[i]!; pass++) reaches.push({ kind: "refine", pass });
    model.ladder.forEach((step, si) => {
      if (step.kind === "far" && this.levelDone[i]! > si) reaches.push({ kind: "far", f: step.f });
    });
    for (const reach of reaches) {
      for (let vi = 0; vi < variants.length; vi++) {
        const v = variants[vi]!;
        // the fallback search: the item's full labels alone
        if (reach.kind !== "first" && v.level > 0) continue;
        const m0 = reach.kind !== "first" ? Models.DISTANT : v.level === 0 ? level0 : models;
        const [dirs, far] = this.rays(reach);
        if (m0 === 0) continue;
        const m = lineModels(item, m0);
        const fresh: Cand[] = [];
        if (item.extended()) {
          this.areaCandidates(item, vi, v, m, fresh, adjKeep);
        } else {
          adjacent(item, vi, v, sliderPerGap, m, this.stubs, fresh, adjKeep);
          const rank = internalRank(item, v, m, circleRatio);
          if (rank !== null) internal(item, vi, v, rank, fresh);
        }
        if (Models.has(m, Models.DISTANT)) distant(model, obs, item, vi, v, dirs, reach.kind === "first", far, keep, fresh);
        if (Models.has(m, Models.BOUNDARY)) boundaryCandidates(model, obs, item, variants, [vi], keep, fresh);
        for (const c of fresh) {
          c.level = v.level;
          c.setVariantShape(v);
          this.evaluator.evalUsable(c, v);
          if (c.feasible) {
            out.push(c);
            if (out.length === k) return out;
          }
        }
      }
    }
    return out;
  }

  /**
   * The candidates of an area anchor for variant `vi` (spec §6.5): places inside the
   * polygon; beside the dot at the pole only when the label fits nowhere inside. A pass
   * for leaders alone (the ladder's `distant` and `boundary` steps) makes none of them
   * again.
   */
  private areaCandidates(item: Item, vi: number, v: Variant, models: Models, fresh: Cand[], adjKeep: KeepFn | null): void {
    const inside: Cand[] = [];
    if (item.line !== null) {
      // line anchors: places along the line; beside the dot halfway along it only when
      // the label has none (spec §6.5a)
      line(item, vi, v, this.model.areaView(), inside);
    } else {
      const rank = areaRank(item);
      if (rank !== null) area(item, vi, v, rank, this.model.areaView(), inside);
    }
    if (inside.length === 0 && item.lineOnly()) {
      // no place along the line: no label
    } else if (inside.length === 0) {
      adjacent(item, vi, v, this.model.placement.sliderPerGap, models, this.stubs, fresh, adjKeep);
    } else if (Models.has(models, Models.ADJACENT) || Models.has(models, Models.SLIDER) || Models.has(models, Models.INTERNAL)) {
      for (const c of inside) fresh.push(c);
    }
  }

  /**
   * The level-0 candidates of item `i` that the pruning of §6.7 dropped: generated again
   * (without distant ones) and statically feasible, none equal to one the item has. They are not added to the candidates.
   */
  unprunedLevel0(i: number): Cand[] {
    return this.usableUnpruned(i, this.regeneratedLevel0(i));
  }

  /**
   * The level-0 candidates of item `i` generated again (without distant ones), none equal
   * to one the item has, not evaluated yet: those the pruning of §6.7 dropped.
   */
  regeneratedLevel0(i: number): Cand[] {
    const model = this.model;
    const obs = this.obs;
    const item = model.items[i]!;
    const models = this.models[i]! & ~Models.DISTANT;
    const variants = this.variants[i]!;
    const itemOcc = obs.itemOcc;
    const box = KEEP_BOX;
    // the item-mark test of generateMode, without the placed labels
    const keep: KeepFn = (vi) =>
      itemOcc === null || !isRectShape(variants[vi]!.shape) || !itemOcc.blockedBox(box);
    const adjKeep = itemOcc !== null ? keep : null;
    const sliderPerGap = model.placement.sliderPerGap;
    const circleRatio = model.placement.internalCircleRatio;
    const vis: number[] = [];
    for (let vi = 0; vi < variants.length; vi++) if (variants[vi]!.level === 0) vis.push(vi);
    const fresh: Cand[] = [];
    const gm = lineModels(item, models);
    for (const vi of vis) {
      const v = variants[vi]!;
      if (item.extended()) {
        this.areaCandidates(item, vi, v, gm, fresh, adjKeep);
      } else {
        adjacent(item, vi, v, sliderPerGap, gm, this.stubs, fresh, adjKeep);
        const rank = internalRank(item, v, gm, circleRatio);
        if (rank !== null) internal(item, vi, v, rank, fresh);
      }
    }
    if (Models.has(gm, Models.BOUNDARY)) boundaryCandidates(model, obs, item, variants, vis, keep, fresh);
    const out: Cand[] = [];
    for (const c of fresh) {
      c.level = 0;
      c.setVariantShape(variants[c.variant]!);
      let known = false;
      for (const k of this.byItem[i]!) {
        const o = this.cands[k]!;
        if (
          o.variant === c.variant &&
          o.kind === c.kind &&
          o.rect.x0 === c.rect.x0 &&
          o.rect.y0 === c.rect.y0 &&
          o.rect.x1 === c.rect.x1 &&
          o.rect.y1 === c.rect.y1
        ) {
          known = true;
          break;
        }
      }
      if (!known) out.push(c);
    }
    return out;
  }

  /**
   * The candidates of `fresh` (regenerated candidates of item `i`) that are statically
   * feasible once evaluated.
   */
  usableUnpruned(i: number, fresh: readonly Cand[]): Cand[] {
    const variants = this.variants[i]!;
    const out: Cand[] = [];
    for (const c of fresh) {
      this.evaluator.evalUsable(c, variants[c.variant]!);
      if (c.feasible) out.push(c);
    }
    return out;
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
   * `reach`: the distant candidates; those of the fallback search (a pass of the refined
   * search, see {@link refineDistant}, or the ladder's `distant:f` step) have no free-space
   * seeds.
   */
  generateMode(i: number, vis: readonly number[], models: Models, level: number, lazy: boolean, reach: Reach): number[] {
    const model = this.model;
    const [dirs, far] = this.rays(reach);
    const obs = this.obs;
    const item = model.items[i]!;
    // While labels are placed (ladder steps, on-demand distant candidates), candidates
    // blocked (hard) by a placed label or leader of higher or equal priority are dropped
    // (spec §6.7): they cannot be used while that label stays, and they can never be
    // evict_lower targets or witnesses of a priority inversion (those only involve
    // strictly lower-priority labels). The occupancy grid rejects most of them before
    // their leaders are built; the exact test below decides the rest.
    const keyI = this.pri.prio[i]!.key;
    const filter = this.state.nPlaced > 0;
    const mk = this.state.maxPlacedKey();
    const quick = filter && obs.dynamic.labelLabels.isHard() && mk !== null && mk <= keyI;
    const state = this.state;
    const variants = this.variants[i]!;
    const itemOcc = obs.itemOcc;
    const occ = state.occupancy();
    // both grids cover the model extent with the same cells: one window serves both
    const shared = itemOcc === null || itemOcc.sameCells(occ);
    const win = this.window;
    let dropped = 0;
    let early = 0;
    // `keep` serves non-internal candidates only (internal labels sit on their mark)
    const box = KEEP_BOX;
    const keep: KeepFn = (vi) => {
      if (!(quick || itemOcc !== null) || !isRectShape(variants[vi]!.shape)) return true;
      const w = occ.windowBox(box, win);
      if (itemOcc !== null) {
        const hit = shared ? w && itemOcc.blockedIn(win) : itemOcc.blockedBox(box);
        if (hit) {
          dropped += 1;
          return false;
        }
      }
      const blocked = quick && state.nPlaced > 0 && w && occ.blockedIn(win);
      if (blocked) early += 1;
      return !blocked;
    };
    // Rust creates the adjacent and slider candidates and then drops those `keep` rejects;
    // `adjacent` applies the same test to the same boxes in the same order before creating
    // them (internal candidates are exempt either way).
    const adjKeep = quick || itemOcc !== null ? keep : null;
    const fresh: Cand[] = [];
    const sliderPerGap = model.placement.sliderPerGap;
    const circleRatio = model.placement.internalCircleRatio;
    const gm = lineModels(item, models);
    for (const vi of vis) {
      const v = variants[vi]!;
      if (item.extended()) {
        this.areaCandidates(item, vi, v, gm, fresh, adjKeep);
      } else {
        adjacent(item, vi, v, sliderPerGap, gm, this.stubs, fresh, adjKeep);
        const rank = internalRank(item, v, gm, circleRatio);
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
    if (lazy) {
      const ids: number[] = [];
      for (const c of kept) {
        ids.push(this.cands.length);
        this.cands.push(c);
      }
      for (const id of ids) this.byItem[i]!.push(id);
      if (this.trace !== null) this.trace.generated(i, level, fresh, kept, null, Infinity, early + dropped);
      return ids;
    }
    const ev = this.evaluator;
    // the cost of an infeasible candidate is that of the rules up to the one it violates: it
    // ranks the distant candidates below and is listed with `output.candidates` (or traced).
    // Every other candidate stops at its first violation (most of those in a crowd of marks)
    const listed = model.output.candidates || this.trace !== null;
    for (const c of kept) {
      const v = this.variants[c.item]![c.variant]!;
      if (listed || c.kind === Kind.Distant) ev.eval(c, v, null);
      else ev.evalUsable(c, v);
    }
    // keep the k_distant cheapest distant candidates per variant
    const kd = model.placement.kDistant;
    const keepFlags = new Uint8Array(kept.length).fill(1);
    for (const vi of vis) {
      const ds: number[] = [];
      for (let k = 0; k < kept.length; k++) if (kept[k]!.variant === vi && kept[k]!.kind === Kind.Distant) ds.push(k);
      if (ds.length <= kd) continue;
      ds.sort((a, b) => {
        const ca = kept[a]!;
        const cb = kept[b]!;
        const fa = ca.feasible ? 0 : 1;
        const fb = cb.feasible ? 0 : 1;
        return fa - fb || cmpF64(ca.cost, cb.cost) || a - b;
      });
      for (let k = kd; k < ds.length; k++) keepFlags[ds[k]!] = 0;
    }
    // prune expensive feasible candidates
    let best = Infinity;
    for (let k = 0; k < kept.length; k++) if (keepFlags[k] && kept[k]!.feasible) best = minf(best, kept[k]!.cost);
    let lim = Infinity;
    if (Number.isFinite(best)) {
      lim = model.placement.pruneFactor * Math.abs(best) + 1 + minf(best, 0);
      for (let k = 0; k < kept.length; k++) {
        const c = kept[k]!;
        if (c.feasible && c.cost > lim) {
          if (keepFlags[k] && c.kind !== Kind.Distant && level === 0) this.prunedLevel0[i] = true;
          keepFlags[k] = 0;
        }
      }
    }
    const ids: number[] = [];
    const byItem = this.byItem[i]!;
    for (let k = 0; k < kept.length; k++) {
      if (keepFlags[k]) {
        ids.push(this.cands.length);
        byItem.push(this.cands.length);
        this.cands.push(kept[k]!);
      }
    }
    if (this.trace !== null) this.trace.generated(i, level, fresh, kept, keepFlags, lim, early + dropped);
    return ids;
  }

  /**
   * Level-0 candidates of all items, then the candidate index. Distant candidates are
   * generated on demand (see {@link ensureDistant}).
   */
  generateLevel0(): void {
    const n = this.model.items.length;
    for (let i = 0; i < n; i++) {
      const vis = range(this.variants[i]!.length);
      const m = this.models[i]!;
      this.distantPending[i] = Models.has(m, Models.DISTANT);
      this.generate(i, vis, m & ~Models.DISTANT, 0);
      this.generateWarm(i);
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
          const add = crowdedModels & ~this.models[i]!;
          if (add !== 0) {
            this.models[i] = this.models[i]! | add;
            if (Models.has(add, Models.DISTANT)) this.distantPending[i] = true;
            const rest = add & ~Models.DISTANT;
            if (rest !== 0) this.generate(i, range(this.variants[i]!.length), rest, 0);
          }
        }
      }
    }
    this.nLevel0 = this.cands.length;
    this.candIx = new StaticIndex(
      this.cands.map((c) => c.bbox()),
      this.model.extent,
      this.obs.indexCell,
    );
  }

  /**
   * The warm-start box of item `i` as an extra level-0 candidate (kept when statically
   * feasible), for the variant of the same size.
   */
  private generateWarm(i: number): void {
    const item = this.model.items[i]!;
    const b = this.model.warm.get(item.id);
    if (b === undefined || b === null) return;
    if (this.model.isGroupMember(i) || this.model.isBeyond(i)) return;
    const vs = this.variants[i]!;
    const v0 = vs.findIndex((v) => v.level === 0 && Math.abs(v.w - b.w()) <= 0.5 && Math.abs(v.h - b.h()) <= 0.5);
    if (v0 >= 0) this.warmBox[i] = [v0, b];
    const vi = vs.findIndex((v) => Math.abs(v.w - b.w()) <= 0.5 && Math.abs(v.h - b.h()) <= 0.5);
    if (vi < 0) return;
    const v = vs[vi]!;
    const c = warm(this.model, item, vi, v, b);
    if (c === null) return;
    c.warm = true;
    c.pin = this.model.pins(i) && !this.model.warmYield;
    c.level = 0;
    c.setVariantShape(v);
    this.evaluator.eval(c, v, null);
    if (c.feasible) {
      this.warmCand[i] = this.cands.length;
      this.byItem[i]!.push(this.cands.length);
      this.cands.push(c);
    }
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
   * The next pass of the refined search for item `i` (spec §6.4): distant candidates of
   * ladder level `level` for its full labels, in the directions between those tried so
   * far, generated like a ladder step's. `null` once `placement.distant_refine` passes
   * have run for the item.
   */
  refineDistant(i: number, level: number): number[] | null {
    const pass = this.refined[i]! + 1;
    if (pass > this.refinedDirs.length) return null;
    this.refined[i] = pass;
    return this.generateMode(i, this.fullLabels(i), Models.DISTANT, level, true, { kind: "refine", pass });
  }

  /** The full labels of item `i` (its level-0 variants), which the fallback search tries (spec §6.4). */
  private fullLabels(i: number): number[] {
    const vs = this.variants[i]!;
    const out: number[] = [];
    for (let v = 0; v < vs.length; v++) if (vs[v]!.level === 0) out.push(v);
    return out;
  }

  /**
   * Soft costs of candidate `c` of item `i` against the placed labels and leaders
   * (`State.dynamicCost`).
   */
  dynamicCost(i: number, c: number): number {
    return this.state.dynamicCost(this.cands[c]!, this.cands, this.obs, this.model.leaders.width, i);
  }

  /** Whether `priority.budget.max_labels` labels are placed. */
  labelCapReached(): boolean {
    const m = this.model.maxLabels;
    return m !== null && this.state.nPlaced >= m;
  }

  /**
   * Whether the budget (`priority.budget`: `max_labels` and `max_ink_fraction`) allows one
   * more label with the box of `c`, once the labels of the placed items `removed` are
   * removed.
   */
  budgetAllows(c: Cand, removed: readonly number[] = NO_ITEMS): boolean {
    const m = this.model.maxLabels;
    if (m !== null && this.state.nPlaced + 1 > m + removed.length) return false;
    const f = this.model.maxInkFraction;
    const whole = this.model.inkArea();
    if (f !== null && whole !== null) {
      let area = this.state.labelAreaSum;
      for (const j of removed) area -= this.cands[this.state.placed[j]!]!.rect.area();
      if ((area + c.rect.area()) / maxf(whole, 1e-9) > f) return false;
    }
    return true;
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
          this.model.degrade.minScale,
          this.model.degrade.wrapMaxLines,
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
   * size. Like the level-0 warm candidate (`generateWarm`), it is slider-kind or distant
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
    const same = (v: Variant) => Math.abs(v.w - b.w()) <= 0.5 && Math.abs(v.h - b.h()) <= 0.5;
    if (this.variants[i]!.some((v) => v.level === 0 && same(v))) return null;
    const steps = this.model.ladder.slice();
    for (let si = 0; si < steps.length; si++) {
      const step = steps[si]!;
      if (step.kind === "omit") break;
      if (step.kind === "evict_lower") continue;
      const level = (si + 1) & 0xff;
      this.ladderCandidates(i, si);
      if (step.kind !== "alternatives" && step.kind !== "wrap" && step.kind !== "truncate" && step.kind !== "shrink") {
        continue;
      }
      const vs = this.variants[i]!;
      const vi = vs.findIndex((v) => v.level === level && same(v));
      if (vi < 0) continue;
      const v = vs[vi]!;
      const c = warm(this.model, item, vi, v, b);
      if (c === null) return null;
      c.warm = true;
      c.pin = this.model.pins(i) && !this.model.warmYield;
      c.level = level;
      c.setVariantShape(v);
      this.evaluator.eval(c, v, null);
      if (!c.feasible) return null;
      const id = this.cands.length;
      this.byItem[i]!.push(id);
      this.cands.push(c);
      this.warmLadder[i] = id;
      return id;
    }
    return null;
  }

  /**
   * The warm-start box of item `i` nudged along its slider path (steps of 0.05, 0.1, 0.2,
   * 0.4 and 0.8 em, both ways), as statically feasible level-0 candidates with their step
   * index; made once.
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
      const steps = [0.05 * em, 0.1 * em, 0.2 * em, 0.4 * em, 0.8 * em];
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
    return this.state.placed[i]! >= 0 || this.reasons[i] === Reason.Grouped || this.state.markCovered(i, this.cands);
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
