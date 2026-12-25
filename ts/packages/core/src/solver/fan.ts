/**
 * Fan labels (spec §6.8): the labels of a crowd of items stacked in a column beside the
 * crowd, with fanning leaders; port of `rust/crates/la-core/src/solver/fan.rs`.
 *
 * After the search, items (in priority order: with `placement.fan` = `auto` those left
 * without a label, with `always` every item) seed crowds: the items whose anchors lie
 * within one label height vertically and one em horizontally (between the marks) of a
 * crowd member, gathered breadth first, nearest first. For each side the seed's positions
 * allow (right, left), a column takes the crowd's members that allow it too and have no label
 * (`always`: and those labeled on that side): ordered by anchor height, stacked around it like
 * boundary labels, at a distance from the crowd that keeps the leaders at most 45° steep (as
 * far as the canvas and their greatest length allow). A placed member takes its label's text at
 * full size when the ladder shrank it, unless only the shrunk size fits. A placed label in
 * its way whose item stands in the crowd's strip joins the column; members that fail leave
 * it, a placed one with its label, and so do the least important ones of a column that is
 * too tall for its leaders.
 * The column is applied when it places more labels (`always`: at least as many, in a
 * column of two or more), within the label budget (`priority.budget`), and unless it
 * inverts priorities: an omitted item that would become placeable once less important
 * labels were removed.
 *
 * Fan leaders are built like boundary leaders (straight, or per the `orthogonal`, `elbow`
 * style) and keep to `leaders.max_length`; the `angles` style, whose leaders run along the
 * allowed rays, has no fans. Items that may not get leaders (neither their models nor the
 * ladder have `distant` or `boundary`), items kept with another, area anchors and grouped
 * items stay out.
 *
 * @module
 */

import { boundaryLeader, slotArea } from "../boundary.js";
import { Cand, Kind, SIDE_FAN } from "../candidates.js";
import { EPS, P, Rect } from "../geom/index.js";
import { cmpF64, maxf, minf } from "../math.js";
import { FanMode, type Item, LeaderStyle, Models, Omission, Pos, labelGap } from "../model/index.js";
import { unit } from "../priority.js";
import { type Laid, WORK_MIN, WORK_PER_ITEM, fit, sized, stack } from "./column.js";
import { Reason, type Solve } from "./index.js";
import { inverted } from "./verify.js";

/** Largest crowd a seed gathers, and most labels a column takes in. */
export const MAX_CROWD = 24;
export const MAX_COLUMN = 40;
/**
 * Horizontal run of a leader per pixel of vertical rise (at most 45° steep), and the
 * least run in em.
 */
export const RUN_PER_RISE = 1.0;
export const MIN_RUN_EM = 1.5;

/** A column: its candidates and the members it gives a label. */
export interface Plan {
  cands: [number, Cand][];
  added: number[];
  cost: number;
}

/** The pass's mode, the items it leaves alone, and the label evaluations it has left. */
interface Pass {
  always: boolean;
  excluded: boolean[];
  work: number;
}

export function fanPass(s: Solve): void {
  const model = s.model;
  const mode = model.placement.fan;
  if (
    mode === FanMode.Off ||
    model.leaders.style === LeaderStyle.Angles ||
    model.omission === Omission.Prefix ||
    s.cancelled ||
    s.timeGuardHit
  ) {
    return;
  }
  const area = slotArea(model, s.obs);
  if (area === null) return;
  const n = model.items.length;
  // fan labels have leaders: only items that may get leaders join a fan
  const ladderLeaders = model.ladder.some((st) => st.kind === "distant" || st.kind === "far" || st.kind === "boundary");
  const excluded: boolean[] = [];
  for (let i = 0; i < n; i++) {
    const it = model.items[i]!;
    const m = s.models[i]!;
    const leaders = ladderLeaders || (m & Models.DISTANT) !== 0 || (m & Models.BOUNDARY) !== 0;
    excluded.push(
      !leaders ||
        s.variants[i]!.length === 0 ||
        s.pri.setOf[i]! >= 0 ||
        it.extended() ||
        model.groupRep(i) !== null,
    );
  }
  const pass: Pass = { always: mode === FanMode.Always, excluded, work: Math.max(WORK_MIN, WORK_PER_ITEM * n) };
  // anchors by height, for the crowd queries
  const byY: number[] = [];
  for (let i = 0; i < n; i++) byY.push(i);
  byY.sort((a, b) => cmpF64(model.items[a]!.anchor.y, model.items[b]!.anchor.y) || a - b);
  const ys = byY.map((i) => model.items[i]!.anchor.y);
  const height: number[] = [];
  for (let i = 0; i < n; i++) height.push(s.variants[i]!.length > 0 ? s.variants[i]![0]!.h : 0);
  let maxH = 0;
  for (const h of height) maxH = maxf(maxH, h);
  const seeded = new Array<boolean>(n).fill(false);
  for (const seed of s.pri.order.slice()) {
    if (seeded[seed]! || pass.excluded[seed]!) continue;
    if (!pass.always && !fallbackLabel(s, seed)) {
      const r = s.reasons[seed]!;
      if (
        s.state.placed[seed]! >= 0 ||
        !(r === null || r === Reason.OmittedByPriority || r === Reason.NoFeasibleCandidate)
      ) {
        continue;
      }
    }
    if (pass.work === 0 || s.pollCancel()) return;
    const crowd = crowdOf(s, seed, byY, ys, height, maxH, pass.excluded);
    for (const j of crowd) seeded[j] = true;
    // (an item without a label alone can gather the labels in its way)
    if (crowd.length < 2 && s.state.placed[seed]! >= 0) continue;
    const sides = [true, false].filter((right) => allows(model.items[seed]!, right));
    // the better side first, then the other one for the members it leaves
    while (sides.length > 0) {
      let best: [boolean, Plan] | null = null;
      for (const right of sides) {
        const p = column(s, pass, area, crowd, right);
        if (p !== null && (best === null || betterPlan(s, p, best[1]))) best = [right, p];
      }
      if (best === null) break;
      const kept = applyUnlessInverting(s, best[1], omitted(s));
      if (s.trace !== null) s.trace.pass("fan", "fan", best[1].cands.map(([j]) => j), kept, true);
      const done = best[0];
      for (let k = sides.length - 1; k >= 0; k--) if (sides[k] === done) sides.splice(k, 1);
    }
  }
}

const RIGHT: readonly Pos[] = [Pos.Right, Pos.TopRight, Pos.BottomRight];
const LEFT: readonly Pos[] = [Pos.Left, Pos.TopLeft, Pos.BottomLeft];

/** Whether the label of `item` may stand in a column on this side of it (`position_order`). */
function allows(item: Item, right: boolean): boolean {
  return (right ? RIGHT : LEFT).some((p) => item.positions.includes(p));
}

/**
 * Whether item `j`'s label comes from the fallback search for an item without a place
 * (spec §6.4): it stands where nothing nearer was free.
 */
function fallbackLabel(s: Solve, j: number): boolean {
  const c = s.state.placed[j]!;
  return c >= 0 && s.cands[c]!.fallback;
}

/**
 * `a` gives labels to more important members than `b`, or to as important ones at a
 * lower cost.
 */
function betterPlan(s: Solve, a: Plan, b: Plan): boolean {
  const keys = (p: Plan): number[] => p.added.map((i) => s.pri.prio[i]!.key).sort((x, y) => x - y);
  const ka = keys(a);
  const kb = keys(b);
  const m = Math.min(ka.length, kb.length);
  for (let k = 0; k < m; k++) if (ka[k] !== kb[k]) return ka[k]! < kb[k]!;
  if (ka.length !== kb.length) return ka.length > kb.length;
  return a.cost < b.cost;
}

/** First index of the sorted `ys` whose value is not below `t` (`partition_point`). */
export function lowerBound(ys: readonly number[], t: number): number {
  let lo = 0;
  let hi = ys.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (ys[mid]! < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * The crowd of `seed`: items within one label height vertically (half of each item's
 * height) and one em horizontally (between the marks' boxes) of a member, gathered
 * breadth first, nearest first, at most MAX_CROWD.
 */
function crowdOf(
  s: Solve,
  seed: number,
  byY: readonly number[],
  ys: readonly number[],
  height: readonly number[],
  maxH: number,
  excluded: readonly boolean[],
): number[] {
  const items = s.model.items;
  const crowd = [seed];
  let k = 0;
  while (k < crowd.length && crowd.length < MAX_CROWD) {
    const a = crowd[k]!;
    k++;
    const pa = items[a]!.anchor;
    const ba = items[a]!.shape.bbox();
    const reach = (height[a]! + maxH) * 0.5;
    const near: [number, number][] = [];
    for (let q = lowerBound(ys, pa.y - reach); q < byY.length; q++) {
      const j = byY[q]!;
      const pj = items[j]!.anchor;
      if (pj.y > pa.y + reach) break;
      if (excluded[j]! || crowd.includes(j)) continue;
      const bj = items[j]!.shape.bbox();
      const dx = maxf(maxf(bj.x0, ba.x0) - minf(bj.x1, ba.x1), 0);
      if (
        Math.abs(pj.y - pa.y) <= (height[a]! + height[j]!) * 0.5 &&
        dx <= maxf(items[a]!.em(), items[j]!.em())
      ) {
        near.push([pa.dist(pj), j]);
      }
    }
    near.sort((x, y) => cmpF64(x[0], y[0]) || x[1] - y[1]);
    for (const [, j] of near) {
      if (crowd.length === MAX_CROWD) break;
      crowd.push(j);
    }
  }
  return crowd;
}

/** The column of `crowd` on one side, if it is worth applying. */
function column(s: Solve, pass: Pass, area: Rect, crowd: readonly number[], right: boolean): Plan | null {
  const items = s.model.items;
  const onSide = (j: number): boolean => {
    const c = s.state.placed[j]!;
    if (c < 0) return true;
    const cand = s.cands[c]!;
    return cand.kind !== Kind.Internal && (cand.rect.center().x >= items[j]!.anchor.x) === right;
  };
  // a member without a label that cannot take even the slot level with its anchor, for
  // a reason of its own (no placed label in its way), cannot take any: it stays out
  const members: number[] = [];
  for (const j of crowd) {
    if (!allows(items[j]!, right)) continue;
    // a label of the fallback search stands where nothing nearer was free: its item takes
    // part like one without a label
    if (s.state.placed[j]! >= 0 && !fallbackLabel(s, j)) {
      if (pass.always && onSide(j)) members.push(j);
      continue;
    }
    pass.work = Math.max(0, pass.work - 1);
    const r = layout(s, area, [j], right, true);
    if (r.fails === null || (r.fails.length > 0 && r.fails[0]![1] >= 0)) members.push(j);
  }
  // the crowd's strip: labels in the way join the column only for items standing in it
  let sx0 = Infinity;
  let sx1 = -Infinity;
  for (const j of crowd) {
    const b = items[j]!.shape.bbox();
    sx0 = minf(sx0, b.x0);
    sx1 = maxf(sx1, b.x1);
  }
  const em = items[crowd[0]!]!.em();
  const fixed: number[] = [];
  for (;;) {
    let unlabeled = 0;
    for (const j of members) if (s.state.placed[j]! < 0) unlabeled++;
    const worth = unlabeled > 0 || (pass.always && members.length >= 2);
    if (!worth || members.length > MAX_COLUMN || pass.work === 0) return null;
    // within the label budget (priority.budget): the lowest-priority member without a
    // label leaves
    const maxLabels = s.model.maxLabels;
    if (maxLabels !== null && s.state.nPlaced + unlabeled > maxLabels) {
      if (!dropLowestUnlabeled(s, members)) return null;
      continue;
    }
    const r = sized(s, pass, members, (full) => layout(s, area, members, right, full));
    const fails = r.fails;
    if (fails === null) {
      if (crowd.length < 2 && r.cands.length < 2) return null;
      const added = members.filter((j) => s.state.placed[j]! < 0);
      let cost = 0;
      for (const [, c] of r.cands) cost += c.cost;
      return { cands: r.cands, added, cost };
    }
    // too tall: the lowest-priority member without a label leaves
    if (fails.length === 0) {
      if (!dropLowestUnlabeled(s, members)) return null;
      continue;
    }
    // a placed label in the way joins the column
    let joins = -1;
    for (const [, k] of fails) {
      if (k < 0) continue;
      if (
        !pass.excluded[k]! &&
        !fixed.includes(k) &&
        !members.includes(k) &&
        s.state.placed[k]! >= 0 &&
        allows(items[k]!, right) &&
        onSide(k)
      ) {
        const b = items[k]!.shape.bbox();
        if (b.x1 >= sx0 - em && b.x0 <= sx1 + em) {
          joins = k;
          break;
        }
      }
    }
    if (joins >= 0) {
      members.push(joins);
      continue;
    }
    // one leaves: a member without a label that fails for a reason of its own, else a placed
    // one, which keeps its label; of these the lowest priority
    let k = -1;
    let first = 0;
    for (const [j, by] of fails) {
      const f = s.state.placed[j]! >= 0 ? 1 : by < 0 ? 2 : 0;
      if (k < 0 || f > first || (f === first && s.pri.prio[j]!.rank >= s.pri.prio[k]!.rank)) {
        k = j;
        first = f;
      }
    }
    members.splice(members.indexOf(k), 1);
    if (s.state.placed[k]! >= 0) fixed.push(k);
  }
}

/** Remove the lowest-priority member without a label (false: there is none). */
function dropLowestUnlabeled(s: Solve, members: number[]): boolean {
  let k = -1;
  for (const j of members) {
    if (s.state.placed[j]! < 0 && (k < 0 || s.pri.prio[j]!.rank >= s.pri.prio[k]!.rank)) k = j;
  }
  if (k < 0) return false;
  members.splice(members.indexOf(k), 1);
  return true;
}

/**
 * Stack `members` in one column (`full`: shrunk labels at full size) and test it against
 * everything else placed. No member fails when the column is too tall for its leaders.
 */
function layout(s: Solve, area: Rect, members: readonly number[], right: boolean, full: boolean): Laid {
  const model = s.model;
  const items = model.items;
  const order = members.slice();
  order.sort(
    (a, b) =>
      cmpF64(items[a]!.anchor.y, items[b]!.anchor.y) || cmpF64(items[a]!.anchor.x, items[b]!.anchor.x) || a - b,
  );
  const vis = order.map((j) => s.columnVariant(j, full));
  const hs = order.map((j, k) => s.variants[j]![vis[k]!]!.h);
  const desired = order.map((j) => items[j]!.anchor.y);
  // at least the larger label gap of the two labels apart (spec §6.8)
  const gaps: number[] = [];
  for (let k = 1; k < order.length; k++) {
    const m = maxf(labelGap(items[order[k - 1]!]!.len), labelGap(items[order[k]!]!.len));
    gaps.push((hs[k - 1]! + hs[k]!) * 0.5 + m);
  }
  const ys = stack(desired, gaps, area.y0 + hs[0]! * 0.5, area.y1 - hs[hs.length - 1]! * 0.5);
  // the column stands beyond the members' marks, as far as the steepest leader needs and
  // the longest can go
  let edge = right ? -Infinity : Infinity;
  let wmax = 0;
  for (let k = 0; k < order.length; k++) {
    const b = items[order[k]!]!.shape.bbox();
    edge = right ? maxf(edge, b.x1) : minf(edge, b.x0);
    wmax = maxf(wmax, s.variants[order[k]!]![vis[k]!]!.w);
  }
  let rise = 0;
  let reach = Infinity;
  for (let k = 0; k < order.length; k++) {
    const dy = Math.abs(desired[k]! - ys[k]!);
    const longest = items[order[k]!]!.len.leaderMax;
    rise = maxf(rise, dy);
    reach = minf(reach, Math.sqrt(maxf(longest * longest - dy * dy, 0)));
  }
  const least = MIN_RUN_EM * items[order[0]!]!.em();
  if (reach < least) return { cands: [], fails: [] };
  const room = right ? area.x1 - edge - wmax : edge - wmax - area.x0;
  const run = maxf(minf(minf(RUN_PER_RISE * rise, room), reach), least);
  const x = right ? edge + run : edge - run;
  const fresh: [number, Cand][] = [];
  for (let k = 0; k < order.length; k++) {
    const j = order[k]!;
    const v = s.variants[j]![vis[k]!]!;
    const y = ys[k]!;
    const rect = right
      ? new Rect(x, y - v.h * 0.5, x + v.w, y + v.h * 0.5)
      : new Rect(x - v.w, y - v.h * 0.5, x, y + v.h * 0.5);
    const c = new Cand(j, vis[k]!, v.level, Kind.Fan, SIDE_FAN, 8, rect);
    const l = boundaryLeader(model, items[j]!, v, rect, right ? 1 : 0, new P(x, y));
    const tooLong = l.len > items[j]!.len.leaderMax + 1e-9;
    if (l.len > 0) c.leaders.push(l);
    c.setVariantShape(v);
    // (a column with an infeasible label is not laid out: the failure below); fan leaders keep
    // to leaders.max_length like distant ones
    c.feasible = !tooLong;
    if (c.feasible) s.evaluator.evalUsable(c, v);
    fresh.push([j, c]);
  }
  return fit(s, fresh);
}

/** The omitted items with the box around their candidates. */
export function omitted(s: Solve): [number, Rect][] {
  const out: [number, Rect][] = [];
  for (let h = 0; h < s.model.items.length; h++) {
    if (s.state.placed[h]! >= 0) continue;
    let around: Rect | null = null;
    for (const c of s.byItem[h]!) {
      const b = s.cands[c]!.bbox();
      around = around === null ? b : around.union(b);
    }
    if (around !== null) out.push([h, around]);
  }
  return out;
}

/**
 * Apply a column, unless it lets an omitted item become placeable once labels of strictly
 * lower key are removed (the removal test of the verification, spec §9.2), where it was
 * not before: the items watched are those of `out` with a candidate meeting a label the
 * column places or lifts. Returns whether the column stays.
 */
export function applyUnlessInverting(s: Solve, plan: Plan, out: readonly [number, Rect][]): boolean {
  const reach = s.state.leaderReach(s.obs.dynamic) + s.state.marginMax() + 2 * EPS;
  const changed: Rect[] = [];
  for (const [j, c] of plan.cands) {
    changed.push(c.bbox().inflate(reach));
    const p = s.state.placed[j]!;
    if (p >= 0) changed.push(s.cands[p]!.bbox().inflate(reach));
  }
  const watch: number[] = [];
  for (const [h, around] of out) {
    if (!changed.some((r) => r.touches(around)) || plan.cands.some(([j]) => j === h)) continue;
    const first = unit(s.pri, h)[0]!; // (a `keep_with` set once)
    const meets = s.byItem[h]!.some((c) => {
      const b = s.cands[c]!.bbox();
      return changed.some((r) => r.touches(b));
    });
    if (meets && !watch.includes(first)) watch.push(first);
  }
  const buf: number[] = [];
  let holders = s.budgetHolders();
  const before = watch.map((h) => inverted(s, h, holders, buf));
  const old = plan.cands.map(([j]) => [j, s.state.placed[j]!, s.reasons[j]!] as const);
  const base = s.cands.length;
  apply(s, plan);
  holders = s.budgetHolders();
  let inverts = false;
  for (let k = 0; k < watch.length && !inverts; k++) {
    if (!before[k] && inverted(s, watch[k]!, holders, buf)) inverts = true;
  }
  if (!inverts) return true;
  // undo: the members' labels as they were, the column's candidates gone
  for (const [j] of old) {
    s.state.unplace(j, s.cands);
    const ids = s.byItem[j]!;
    s.byItem[j] = ids.filter((c) => c < base);
  }
  s.cands.length = base;
  for (const [j, c, r] of old) {
    if (c >= 0) s.state.place(j, c, s.cands);
    s.reasons[j] = r;
  }
  return false;
}

function apply(s: Solve, plan: Plan): void {
  for (const [j] of plan.cands) if (s.state.placed[j]! >= 0) s.state.unplace(j, s.cands);
  for (const [j, c] of plan.cands) {
    const id = s.cands.length;
    s.cands.push(c);
    s.byItem[j]!.push(id);
    s.state.place(j, id, s.cands);
    s.reasons[j] = null;
  }
}
