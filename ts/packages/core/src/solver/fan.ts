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
 * labels were removed. When all labels are placed, the columns of a side that stand in a
 * row, close together beside the same marks, are laid out as one, so that their labels
 * share a line, and a column takes in the labels with a leader that stand in a row with it
 * ({@link rowPass}).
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
import { type Laid, WORK_MIN, WORK_PER_ITEM, fit, fits, sized, stack } from "./column.js";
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
/** Columns of one side stand in a row when they are at most this many label heights apart. */
export const ROW_GAP = 3.0;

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
  // the anchors of the items that may join a crowd by height, for the crowd queries
  const byY: number[] = [];
  for (let i = 0; i < n; i++) if (!excluded[i]!) byY.push(i);
  byY.sort((a, b) => cmpF64(model.items[a]!.anchor.y, model.items[b]!.anchor.y) || a - b);
  const ys = byY.map((i) => model.items[i]!.anchor.y);
  const height: number[] = [];
  for (let i = 0; i < n; i++) height.push(s.variants[i]!.length > 0 ? s.variants[i]![0]!.h : 0);
  let maxH = 0;
  for (const h of height) maxH = maxf(maxH, h);
  const seeded = new Array<boolean>(n).fill(false);
  // (made for the first column: many passes have none)
  let out: Omitted | null = null;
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
    const crowd = crowdOf(s, seed, byY, ys, height, maxH);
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
      out ??= omitted(s);
      const kept = applyUnlessInverting(s, best[1], out);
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
 * A column as the pass left it: the line of its labels' near sides, its members, the strip
 * of their marks, the extent of its labels, the tallest of them and the largest type.
 */
interface Column {
  x: number;
  members: number[];
  sx0: number;
  sx1: number;
  y0: number;
  y1: number;
  h: number;
  em: number;
  /** The row it stands in: the first column of that row. */
  row: number;
}

/**
 * The columns of the fan labels on a side or, each a column of its own (`alone`), the labels
 * with a leader there that may join one: of the items that take part in fans and allow a
 * column on that side.
 */
function columnsOf(s: Solve, right: boolean, alone: boolean): Column[] {
  const items = s.model.items;
  const labels: Column[] = [];
  for (let i = 0; i < items.length; i++) {
    const p = s.state.placed[i]!;
    if (p < 0) continue;
    const c = s.cands[p]!;
    const it = items[i]!;
    const ofKind = alone
      ? c.kind === Kind.Distant &&
        c.leaders.length === 1 &&
        c.turn === null &&
        s.pri.setOf[i]! < 0 &&
        !it.extended() &&
        s.model.groupRep(i) === null &&
        allows(it, right)
      : c.kind === Kind.Fan;
    if (!ofKind || (c.rect.center().x >= it.anchor.x) !== right) continue;
    const b = it.shape.bbox();
    labels.push({
      x: right ? c.rect.x0 : c.rect.x1,
      members: [i],
      sx0: b.x0,
      sx1: b.x1,
      y0: c.rect.y0,
      y1: c.rect.y1,
      h: c.rect.h(),
      em: it.em(),
      row: labels.length,
    });
  }
  if (alone) return labels;
  // a column: the fan labels on one line that stand in a row with one another, as columns
  // do. (the labels of two columns far apart can have one line: those beside marks at one
  // x, and those that the edge of the canvas stops.) From the top down, line after line: a
  // label joins the columns it stands in a row with, and they one another. Below a gap that
  // no row spans, the columns above are done
  let tallest = 0;
  for (const k of labels) tallest = maxf(tallest, k.h);
  const order = labels.map((_, at) => at);
  order.sort((a, b) => cmpF64(labels[a]!.x, labels[b]!.x) || cmpF64(labels[a]!.y0, labels[b]!.y0) || a - b);
  const cols: (Column | null)[] = [];
  let open: number[] = [];
  let line = NaN;
  let bottom = -Infinity;
  for (const at of order) {
    const col = labels[at]!;
    if (col.x !== line || col.y0 - bottom > ROW_GAP * tallest) {
      open = [];
      line = col.x;
      bottom = -Infinity;
    }
    bottom = maxf(bottom, col.y1);
    for (;;) {
      const p = open.findIndex((o) => beside(cols[o]!, col));
      if (p < 0) break;
      const q = cols[open[p]!]!;
      cols[open[p]!] = null;
      open.splice(p, 1);
      col.members.push(...q.members);
      col.sx0 = minf(col.sx0, q.sx0);
      col.sx1 = maxf(col.sx1, q.sx1);
      col.y0 = minf(col.y0, q.y0);
      col.y1 = maxf(col.y1, q.y1);
      col.h = maxf(col.h, q.h);
      col.em = maxf(col.em, q.em);
    }
    open.push(cols.length);
    cols.push(col);
  }
  // (in the order of their first members)
  const out = cols.filter((k): k is Column => k !== null);
  for (const k of out) k.members.sort((a, b) => a - b);
  out.sort((p, q) => p.members[0]! - q.members[0]!);
  out.forEach((k, row) => (k.row = row));
  return out;
}

/** Whether two columns stand in a row: close to each other, beside the same marks. */
function beside(p: Column, q: Column): boolean {
  const em = maxf(p.em, q.em);
  const gap = maxf(q.y0 - p.y1, p.y0 - q.y1);
  return gap <= ROW_GAP * maxf(p.h, q.h) && p.sx1 >= q.sx0 - em && p.sx0 <= q.sx1 + em;
}

/**
 * The columns of one side that stand in a row become one column, on one line (spec §6.8):
 * crowd after crowd gets a column as far out as its own leaders need, and a row of them
 * has a ragged edge. So has a column with the labels that found a place with a leader
 * beside it: it takes them in. A pass of its own after the search and the other columns,
 * so that it moves labels and costs none. A label that has left its place can leave room
 * for an item without one: the last repair comes after this pass.
 */
export function rowPass(s: Solve): void {
  // (no fans, no rows of them: a warm start can bring fan labels where there are none)
  if (
    s.model.placement.fan === FanMode.Off ||
    s.model.leaders.style === LeaderStyle.Angles ||
    s.model.omission === Omission.Prefix ||
    s.cancelled ||
    s.timeGuardHit
  ) {
    return;
  }
  const area = slotArea(s.model, s.obs);
  if (area === null) return;
  const pass = { work: Math.max(WORK_MIN, WORK_PER_ITEM * s.model.items.length) };
  let traced = false;
  // (no label comes or goes in this pass: the items without one are the same throughout)
  let without: Omitted | null = null;
  // (a trace has the phase only where a row is joined)
  const apply = (what: string, members: number[], cands: [number, Cand][]): boolean => {
    let cost = 0;
    for (const [, c] of cands) cost += c.cost + s.state.coverCost(c);
    if (s.trace !== null && !traced) s.trace.phase("fan");
    traced = true;
    without ??= omitted(s);
    const kept = applyUnlessInverting(s, { cands, added: [], cost }, without);
    if (s.trace !== null) s.trace.pass("fan", what, members, kept, true);
    return kept;
  };
  for (const right of [true, false]) {
    const cols = columnsOf(s, right, false);
    // (so do two columns that stand in a row with a third)
    for (let a = 0; a < cols.length; a++) {
      for (let b = a + 1; b < cols.length; b++) {
        const p = cols[a]!;
        const q = cols[b]!;
        if (p.row !== q.row && beside(p, q)) {
          const from = Math.max(p.row, q.row);
          const to = Math.min(p.row, q.row);
          for (const k of cols) if (k.row === from) k.row = to;
        }
      }
    }
    for (let row = 0; row < cols.length; row++) {
      const ofRow = cols.filter((k) => k.row === row);
      if (ofRow.length < 2) continue;
      const members = ofRow.flatMap((k) => k.members);
      if (members.length > MAX_COLUMN) continue;
      if (pass.work === 0 || s.pollCancel()) return;
      const r = sized(s, pass, members, (full) => layout(s, area, members, right, full, () => false));
      if (fits(r)) apply("row", members, r.cands);
    }
    // a column takes in the labels with a leader that stand in a row with it, or with one
    // of them; one that fails in it stays where it is
    let alone = columnsOf(s, right, true);
    for (const col of columnsOf(s, right, false)) {
      const out: number[] = [];
      for (;;) {
        // (label after label of the row gathers those beside it, as long as the row is
        // not too long for a column)
        const row: Column[] = [col];
        let rest = alone.filter((l) => !out.includes(l.members[0]!));
        const members = col.members.slice();
        for (let at = 0; at < row.length && members.length <= MAX_COLUMN; at++) {
          const k = row[at]!;
          rest = rest.filter((l) => {
            const joins = beside(k, l);
            if (joins) {
              row.push(l);
              members.push(l.members[0]!);
            }
            return !joins;
          });
        }
        if (row.length < 2 || members.length > MAX_COLUMN) break;
        if (pass.work === 0 || s.pollCancel()) return;
        const r = sized(s, pass, members, (full) => layout(s, area, members, right, full, () => false));
        if (fits(r)) {
          if (apply("join", members, r.cands)) alone = alone.filter((l) => !members.includes(l.members[0]!));
          break;
        }
        if (r.fails < 0 || col.members.includes(r.fails)) break;
        out.push(r.fails);
      }
    }
  }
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
 * The crowd of `seed`: items (of `byY`, with their anchors' heights `ys`) within one label
 * height vertically (half of each item's height) and one em horizontally (between the
 * marks' boxes) of a member, gathered breadth first, nearest first, at most MAX_CROWD.
 */
function crowdOf(
  s: Solve,
  seed: number,
  byY: readonly number[],
  ys: readonly number[],
  height: readonly number[],
  maxH: number,
): number[] {
  const items = s.model.items;
  const crowd = [seed];
  const inside = new Uint8Array(items.length);
  inside[seed] = 1;
  let k = 0;
  while (k < crowd.length && crowd.length < MAX_CROWD) {
    const a = crowd[k]!;
    k++;
    const pa = items[a]!.anchor;
    const ba = items[a]!.shape.bbox();
    const reach = (height[a]! + maxH) * 0.5;
    const near: [number, number][] = [];
    const beside = (j: number): boolean => {
      const bj = items[j]!.shape.bbox();
      const dx = maxf(maxf(bj.x0, ba.x0) - minf(bj.x1, ba.x1), 0);
      return dx <= maxf(items[a]!.em(), items[j]!.em());
    };
    for (let q = lowerBound(ys, pa.y - reach); q < byY.length; q++) {
      const y = ys[q]!;
      if (y > pa.y + reach) break;
      const j = byY[q]!;
      if (inside[j] === 0 && Math.abs(y - pa.y) <= (height[a]! + height[j]!) * 0.5 && beside(j)) {
        near.push([pa.dist(items[j]!.anchor), j]);
      }
    }
    near.sort((x, y) => cmpF64(x[0], y[0]) || x[1] - y[1]);
    for (const [, j] of near) {
      if (crowd.length === MAX_CROWD) break;
      crowd.push(j);
      inside[j] = 1;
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
    // (no placed label has a part in the answer: it holds for the solve)
    const at = 2 * j + (right ? 1 : 0);
    const v = s.columnVariant(j, true);
    if (s.fanLevel[at]! >> 1 !== v) {
      const alone = layout(s, area, [j], right, true, () => true);
      s.fanLevel[at] = 2 * v + (alone.joins >= 0 || fits(alone) ? 1 : 0);
    }
    if ((s.fanLevel[at]! & 1) === 1) members.push(j);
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
    const joins = (k: number): boolean => {
      if (pass.excluded[k]! || fixed.includes(k) || members.includes(k) || s.state.placed[k]! < 0) return false;
      if (!allows(items[k]!, right) || !onSide(k)) return false;
      const b = items[k]!.shape.bbox();
      return b.x1 >= sx0 - em && b.x0 <= sx1 + em;
    };
    const r = sized(s, pass, members, (full) => layout(s, area, members, right, full, joins));
    if (fits(r)) {
      if (crowd.length < 2 && r.cands.length < 2) return null;
      const added = members.filter((j) => s.state.placed[j]! < 0);
      let cost = 0;
      for (const [, c] of r.cands) cost += c.cost + s.state.coverCost(c);
      return { cands: r.cands, added, cost };
    }
    // too tall: the lowest-priority member without a label leaves
    if (r.tooTall) {
      if (!dropLowestUnlabeled(s, members)) return null;
      continue;
    }
    // a placed label in the way joins the column
    if (r.joins >= 0) {
      members.push(r.joins);
      continue;
    }
    // a member that fails leaves it; if it has a label, it keeps that
    members.splice(members.indexOf(r.fails), 1);
    if (s.state.placed[r.fails]! >= 0) fixed.push(r.fails);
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
 * everything else placed (see {@link fit}).
 */
function layout(
  s: Solve,
  area: Rect,
  members: readonly number[],
  right: boolean,
  full: boolean,
  joins: (k: number) => boolean,
): Laid {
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
  if (reach < least) return { cands: [], joins: -1, fails: -1, tooTall: true };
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
    // fan leaders keep to leaders.max_length like distant ones
    c.feasible = !tooLong;
    fresh.push([j, c]);
  }
  return fit(s, fresh, joins);
}

/**
 * The items omitted when a pass begins (but those in `keep_with` sets) with the box around
 * their candidates, the box of each candidate and that of the item's mark, and what the
 * removal test last said of the item (`known`: 1 inverted, 0 not, -1 not known), where no
 * label has changed near its candidates since. The list serves a pass as long as its labels
 * change through {@link applyUnlessInverting} only.
 */
export interface Omitted {
  items: [number, Rect][];
  boxes: Rect[][];
  marks: (Rect | null)[];
  known: Int8Array;
}

export function omitted(s: Solve): Omitted {
  const items: [number, Rect][] = [];
  const boxes: Rect[][] = [];
  const marks: (Rect | null)[] = [];
  for (let h = 0; h < s.model.items.length; h++) {
    if (s.state.placed[h]! >= 0 || s.pri.setOf[h]! >= 0) continue;
    const of = s.byItem[h]!.map((c) => s.cands[c]!.bbox());
    if (of.length === 0) continue;
    let around = of[0]!;
    for (let k = 1; k < of.length; k++) around = around.union(of[k]!);
    items.push([h, around]);
    boxes.push(of);
    marks.push(s.state.markBBox(h));
  }
  return { items, boxes, marks, known: new Int8Array(items.length).fill(-1) };
}

/**
 * Apply a column, unless it lets an omitted item become placeable once labels of strictly
 * lower key are removed (the removal test of the verification, spec §9.2), where it was
 * not before: the items watched are those of `out` with a candidate meeting a label the
 * column places or lifts. Returns whether the column stays.
 *
 * The test of an item is made over all its candidates only where its answer is not known:
 * a label conflicts with what is near it, so that a column changes the answer for the
 * candidates that meet its labels and for no other. The exceptions are a label budget,
 * which every label has a share in, and the rule that lets labels cover the marks of less
 * important items (`avoid.label.lower_items`): a label over an item's mark shuts all its
 * candidates, and the mark of an item with a label is not to be covered.
 */
export function applyUnlessInverting(s: Solve, plan: Plan, out: Omitted): boolean {
  const reach = s.state.leaderReach(s.obs.dynamic) + s.state.marginMax() + 2 * EPS;
  const changed: Rect[] = [];
  // the marks of the items that get their first label
  const marks: Rect[] = [];
  for (const [j, c] of plan.cands) {
    changed.push(c.bbox().inflate(reach));
    const p = s.state.placed[j]!;
    if (p >= 0) changed.push(s.cands[p]!.bbox().inflate(reach));
    else {
      const m = s.state.markBBox(j);
      if (m !== null) marks.push(m);
    }
  }
  const local = s.model.maxLabels === null;
  const touched = (r: Rect): boolean => changed.some((c) => c.touches(r));
  const covers = (r: Rect): boolean => marks.some((m) => m.touches(r));
  const shut = (k: number): boolean => {
    const m = out.marks[k]!;
    return m !== null && touched(m);
  };
  const watch: number[] = [];
  for (let k = 0; k < out.items.length; k++) {
    const [h, around] = out.items[k]!;
    if (!touched(around) || plan.cands.some(([j]) => j === h)) continue;
    if (out.boxes[k]!.some(touched)) watch.push(k);
  }
  const buf: number[] = [];
  let holders = s.budgetHolders();
  const before = watch.map((k) => {
    if (!local || out.known[k]! < 0) out.known[k] = inverted(s, out.items[k]![0], holders, null, buf) ? 1 : 0;
    return out.known[k] === 1;
  });
  const old = plan.cands.map(([j]) => [j, s.state.placed[j]!, s.reasons[j]!] as const);
  const base = s.cands.length;
  apply(s, plan);
  holders = s.budgetHolders();
  let inverts = false;
  for (let q = 0; q < watch.length && !inverts; q++) {
    if (before[q]) continue;
    const k = watch[q]!;
    const h = out.items[k]![0];
    let only: number[] | null = null;
    if (local && !shut(k)) {
      const ids = s.byItem[h]!;
      const boxes = out.boxes[k]!;
      only = [];
      for (let p = 0; p < boxes.length; p++) if (touched(boxes[p]!) || covers(boxes[p]!)) only.push(ids[p]!);
    }
    if (inverted(s, h, holders, only, buf)) inverts = true;
  }
  if (!inverts) {
    // what the test said holds on, but where the column changed the answer unwatched
    for (let k = 0; k < out.items.length; k++) {
      if ((marks.length > 0 && out.boxes[k]!.some(covers)) || shut(k)) out.known[k] = -1;
    }
    for (let q = 0; q < watch.length; q++) out.known[watch[q]!] = before[q] ? -1 : 0;
    return true;
  }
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
