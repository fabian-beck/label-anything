/**
 * Joint boundary slot assignment (spec §6.6) and the priority repair (spec §10.3); port of
 * `rust/crates/la-core/src/solver/repair.rs`.
 *
 * @module
 */

import { columnCandidate, columnPort, sideCode, slotArea } from "../boundary.js";
import { type Cand, Kind } from "../candidates.js";
import { envNow } from "../env.js";
import { EPS, type Rect } from "../geom/index.js";
import { cmpF64, maxf } from "../math.js";
import { LeaderStyle, Models, Omission, labelGap } from "../model/index.js";
import { unit } from "../priority.js";
import { WORK_MIN, WORK_PER_ITEM, fit, hungarian, sized, stack } from "./column.js";
import { applyUnlessInverting, omitted } from "./fan.js";
import { explain } from "./greedy.js";
import { Reason, type Solve } from "./index.js";
import { overLower, setPlaces } from "./verify.js";

function totalCost(s: Solve, items: readonly number[]): number {
  let t = 0;
  for (const i of items) {
    const c = s.state.placed[i]!;
    if (c >= 0) {
      const d = s.dynamicCost(i, c);
      t += s.cands[c]!.cost + d;
    }
  }
  return t;
}

/**
 * The labels of a boundary column along `side` (spec §6.6): `members` ordered by their
 * anchors along the side, stacked (`stack`, or evenly spread), matched to the slots by
 * total leader length (straight and `angles` leaders; else in order) and aligned on the
 * column's line facing the picture; each keeps its placed variant (with `full` at full size
 * when the ladder shrank it; else its first), its rank and its level, and is evaluated. In
 * the members' order along the side.
 */
function columnCands(s: Solve, area: Rect, side: number, members: readonly number[], full: boolean): [number, Cand][] {
  const model = s.model;
  const items = model.items;
  const horizontalSide = side <= 1;
  const key = (i: number): number => (horizontalSide ? items[i]!.anchor.y : items[i]!.anchor.x);
  const order = members.slice().sort((a, b) => cmpF64(key(a), key(b)) || a - b);
  // a member without a label takes its first variant, at the level its boundary
  // candidates have: 0 with the boundary model, else that of the ladder's boundary step
  const si = model.ladder.findIndex((st) => st.kind === "boundary");
  const stepLevel = si < 0 ? 0 : si + 1;
  const placed: (Cand | null)[] = order.map((j) => {
    const c = s.state.placed[j]!;
    return c >= 0 ? s.cands[c]! : null;
  });
  const vis = order.map((j) => s.columnVariant(j, full));
  const along: number[] = [];
  const across: number[] = [];
  for (let k = 0; k < order.length; k++) {
    const v = s.variants[order[k]!]![vis[k]!]!;
    along.push(horizontalSide ? v.h : v.w);
    across.push(horizontalSide ? v.w : v.h);
  }
  let depth = 0;
  for (const d of across) depth = maxf(depth, d);
  const lo = horizontalSide ? area.y0 : area.x0;
  const hi = horizontalSide ? area.y1 : area.x1;
  let positions: number[];
  if (model.placement.boundary.spread) {
    const k = order.length;
    positions = order.map((_, j) => lo + ((hi - lo) * (j + 0.5)) / k);
  } else {
    const desired = order.map((i) => key(i));
    // at least the larger label gap of the two labels apart
    const gaps: number[] = [];
    for (let j = 1; j < order.length; j++) {
      const m = maxf(labelGap(items[order[j - 1]!]!.len), labelGap(items[order[j]!]!.len));
      gaps.push((along[j - 1]! + along[j]!) * 0.5 + m);
    }
    positions = stack(desired, gaps, lo + along[0]! * 0.5, hi - along[along.length - 1]! * 0.5);
  }
  // assignment: straight leaders → min total length (to the ports, all on the column's
  // line); otherwise keep the order
  let assign: number[];
  const style = model.leaders.style;
  if (style === LeaderStyle.Straight || style === LeaderStyle.Angles) {
    const cost = order.map((i) => {
      const a = items[i]!.anchor;
      return positions.map((p) => a.dist(columnPort(area, items[i]!, side, p, depth)));
    });
    assign = hungarian(cost);
  } else assign = order.map((_, k) => k);
  const fresh: [number, Cand][] = [];
  for (let k = 0; k < order.length; k++) {
    const j = order[k]!;
    const v = s.variants[j]![vis[k]!]!;
    const item = items[j]!;
    const p = placed[k]!;
    const rank = p === null ? 9 : p.rank;
    const c = columnCandidate(model, area, item, vis[k]!, v, side, positions[assign[k]!]!, depth, rank);
    c.level = p !== null ? p.level : (item.models & Models.BOUNDARY) !== 0 ? v.level : stepLevel;
    c.setVariantShape(v);
    // (the callers drop a column with an infeasible label)
    s.evaluator.evalUsable(c, v);
    fresh.push([j, c]);
  }
  return fresh;
}

/**
 * Re-stack the boundary labels of each side jointly; keep the result when every label
 * stays feasible and, unless they are to be spread evenly, the total cost drops. Labels the
 * ladder shrank take their full size, or their placed size when only that column is kept.
 * The labels of a column that is not kept move onto its line one by one.
 */
export function boundaryPass(s: Solve): void {
  const area = slotArea(s.model, s.obs);
  if (area === null) return;
  const n = s.model.items.length;
  const guard = s.prefixGuard();
  for (let side = 0; side < 4; side++) {
    const members: number[] = [];
    for (let i = 0; i < n; i++) {
      const c = s.state.placed[i]!;
      if (c >= 0 && s.cands[c]!.kind === Kind.Boundary && s.cands[c]!.bside === side) members.push(i);
    }
    if (members.length < 2) continue;
    const kept =
      restack(s, area, side, members, true, guard) ||
      (s.anyShrunk(members) && restack(s, area, side, members, false, guard));
    if (!kept) straighten(s, area, side, members, guard);
  }
}

/**
 * Moves the labels of a boundary column onto its line facing the picture, one by one: each to
 * its row there or to one up to a label height beside it, the first where it is feasible and
 * free and costs no more (and, with `guard`, uncovers no mark before the prefix end).
 */
function straighten(s: Solve, area: Rect, side: number, members: readonly number[], guard: number | null): void {
  const model = s.model;
  let depth = 0;
  for (const i of members) {
    const r = s.cands[s.state.placed[i]!]!.rect;
    depth = maxf(depth, side <= 1 ? r.w() : r.h());
  }
  const moved: number[] = [];
  for (const i of members) {
    const item = model.items[i]!;
    const id = s.state.placed[i]!;
    const old = s.cands[id]!;
    const at = side <= 1 ? old.rect.center().y : old.rect.center().x;
    const size = side <= 1 ? old.rect.h() : old.rect.w();
    const line = columnPort(area, item, side, at, depth);
    if (old.leaders.length > 0 && old.leaders[0]!.port.dist(line) < EPS) continue;
    const v = s.variants[i]![old.variant]!;
    const most = old.cost + s.dynamicCost(i, id) + 1e-9;
    s.state.unplace(i, s.cands);
    for (const k of [0, -0.25, 0.25, -0.5, 0.5, -0.75, 0.75, -1, 1]) {
      const c = columnCandidate(model, area, item, old.variant, v, side, at + k * size, depth, old.rank);
      c.level = old.level;
      c.setVariantShape(v);
      s.evaluator.evalUsable(c, v);
      if (
        !c.feasible ||
        !s.state.isFree(c, s.cands, s.obs, i) ||
        c.cost + s.state.dynamicCost(c, s.cands, s.obs, i) > most
      ) {
        continue;
      }
      const next = s.cands.length;
      s.cands.push(c);
      s.byItem[i]!.push(next);
      s.state.place(i, next, s.cands);
      if (guard !== null && s.uncovers([id], guard, [])) {
        s.state.unplace(i, s.cands);
        continue;
      }
      moved.push(i);
      break;
    }
    if (s.state.placed[i]! < 0) s.state.place(i, id, s.cands);
  }
  if (s.trace !== null) s.trace.pass("boundary", "straighten", moved);
}

/**
 * Lay out the boundary column of `members` on `side` (`full`: shrunk labels at full size)
 * and keep it when every label stays feasible and free and, unless they are to be spread
 * evenly, the total cost drops (and, with `guard`, no mark before the prefix end is left
 * uncovered, see {@link Solve.uncovers}).
 */
function restack(s: Solve, area: Rect, side: number, members: readonly number[], full: boolean, guard: number | null): boolean {
  const fresh = columnCands(s, area, side, members, full);
  if (fresh.some(([, c]) => !c.feasible)) return false;
  const order = fresh.map(([i]) => i);
  const old: [number, number][] = order.map((i) => [i, s.state.placed[i]!]);
  const before = totalCost(s, order);
  for (const i of order) s.state.unplace(i, s.cands);
  let ok = true;
  const placedNow: number[] = [];
  for (const [i, c] of fresh) {
    const id = s.cands.length;
    s.cands.push(c);
    s.byItem[i]!.push(id);
    if (!s.state.isFree(s.cands[id]!, s.cands, s.obs, i)) {
      ok = false;
      break;
    }
    s.state.place(i, id, s.cands);
    placedNow.push(i);
  }
  if (ok) {
    const better = totalCost(s, order) < before - 1e-9 || s.model.placement.boundary.spread;
    if (better && !(guard !== null && s.uncovers(old.map(([, c]) => c), guard, []))) {
      if (s.trace !== null) s.trace.pass("boundary", "boundary", order);
      return true;
    }
  }
  for (const i of placedNow) s.state.unplace(i, s.cands);
  for (const [i, c] of old) s.state.place(i, c, s.cands);
  return false;
}

/**
 * Boundary columns (spec §6.6): on each side in `placement.boundary.sides`, items without a
 * label that may take a boundary label join the side's column one after the other, in
 * priority order, when the column stacked again with them stays feasible and free. A placed
 * label in the way of a member whose item may take a boundary label, and that stands on
 * the column's side of its anchor, moves into the column too. Not with `prefix` omission,
 * after a cancellation or the time guard.
 */
export function boundaryFill(s: Solve): void {
  const model = s.model;
  if (model.omission === Omission.Prefix || s.cancelled || s.timeGuardHit) return;
  const area = slotArea(model, s.obs);
  if (area === null) return;
  const n = model.items.length;
  // items that may take a boundary label: the boundary model or the ladder's step
  const capable: boolean[] = [];
  for (let i = 0; i < n; i++) {
    capable.push(
      (s.models[i]! & Models.BOUNDARY) !== 0 &&
        !model.items[i]!.ownOnly() &&
        s.variants[i]!.length > 0 &&
        s.pri.setOf[i]! < 0 &&
        model.groupRep(i) === null,
    );
  }
  const pass = { work: Math.max(WORK_MIN, WORK_PER_ITEM * n) };
  for (const sideName of model.placement.boundary.sides) {
    const side = sideCode(sideName);
    // a placed label that may move into the column: not internal, on the column's side
    // of its anchor
    const movable = (i: number): boolean => {
      const ci = s.state.placed[i]!;
      if (ci < 0) return false;
      const c = s.cands[ci]!;
      if (c.kind === Kind.Internal) return false;
      const a = model.items[i]!.anchor;
      const m = c.rect.center();
      switch (side) {
        case 0:
          return m.x < a.x;
        case 1:
          return m.x >= a.x;
        case 2:
          return m.y < a.y;
        default:
          return m.y >= a.y;
      }
    };
    let members: number[] = [];
    for (let i = 0; i < n; i++) {
      const ci = s.state.placed[i]!;
      if (ci >= 0 && s.cands[ci]!.kind === Kind.Boundary && s.cands[ci]!.bside === side) members.push(i);
    }
    for (const u of s.pri.order.slice()) {
      const r = s.reasons[u]!;
      if (
        s.state.placed[u]! >= 0 ||
        !capable[u]! ||
        !(r === null || r === Reason.OmittedByPriority || r === Reason.NoFeasibleCandidate)
      ) {
        continue;
      }
      if (s.labelCapReached()) return;
      const trial = members.slice();
      trial.push(u);
      for (;;) {
        if (pass.work === 0 || s.pollCancel()) return;
        const res = sized(s, pass, trial, (full) => fit(s, columnCands(s, area, side, trial, full)));
        if (res.fails === null) {
          let cost = 0;
          for (const [, c] of res.cands) cost += c.cost;
          if (applyUnlessInverting(s, { cands: res.cands, added: [u], cost }, omitted(s))) {
            members = trial;
            if (s.trace !== null) s.trace.pass("boundary", "fill", trial);
          }
          break;
        }
        // a placed label in the way joins the column
        let joins = -1;
        for (const [, b] of res.fails) {
          if (b >= 0 && capable[b]! && !trial.includes(b) && movable(b)) {
            joins = b;
            break;
          }
        }
        if (joins < 0) break;
        trial.push(joins);
      }
    }
  }
}

/**
 * Strict omission (spec §9.2, §10.3): an omitted item that has a usable
 * candidate in conflict with no placed label or only with labels of strictly lower priority
 * takes it, in priority order, and those labels are tried again in their turn; a
 * `keep_with` set is placed, and leaves, as a whole. The search
 * keeps the priority objective, but a move can free a position that a lower label then
 * takes; after this pass the removal test of the verification finds no inversion.
 * The last repair of a solve looks for places that are not among the candidates as well,
 * until `lookUntil` (ms; 0: without a clock).
 */
export function priorityRepair(s: Solve, lookUntil: number | null): void {
  if (s.model.omission === Omission.Prefix || s.cancelled) return;
  const left = s.left();
  let holders = s.budgetHolders();
  const way: number[] = [];
  let changed = false;
  s.gaveUp = false;
  for (const h of s.pri.order) {
    const members = unit(s.pri, h);
    if (members[0] !== h || s.state.placed[h]! >= 0) continue;
    // null: removed by this pass
    const open = members.every((m) => {
      const r = s.reasons[m];
      return r === null || r === Reason.OmittedByPriority || r === Reason.NoFeasibleCandidate || r === Reason.KeepWith;
    });
    if (!open) continue;
    let best = repairChoice(s, members, holders);
    if (best === null) {
      const before = s.cands.length;
      for (const m of members) {
        // (the search passes over the sets)
        if ((members.length > 1 && !s.exhausted[m]) || (lookUntil !== null && looksOn(s, m, left, lookUntil))) {
          s.complete(m);
        }
      }
      if (s.cands.length > before) best = repairChoice(s, members, holders);
    }
    if (best !== null) {
      const [taken, removed] = best;
      for (const j of removed) {
        left.push(s.cands[s.state.placed[j]!]!.bbox());
        s.pinned[j] = false;
        s.state.unplace(j, s.cands);
        s.reasons[j] = null;
      }
      members.forEach((m, k) => {
        s.state.place(m, taken[k]!, s.cands);
        s.reasons[m] = null;
      });
      holders = s.budgetHolders();
      changed = true;
      if (s.trace !== null) s.trace.pass("repair", "repair", [...members, ...removed]);
    } else {
      for (const m of members) {
        if (s.reasons[m] !== null) continue;
        // (a member that has a place by itself is omitted for its partners' sake)
        const free =
          members.length > 1 && s.byItem[m]!.slice().some((c) => overLower(s, m, c, way) && way.length === 0);
        s.reasons[m] = free ? Reason.KeepWith : explain(s, m);
      }
    }
  }
  // a set whose search stopped at its limit can have places now
  if (changed && s.gaveUp) priorityRepair(s, lookUntil);
}

/**
 * Whether the last repair looks for more places of item `i` (`left`: `Solve.left`), unless
 * it is past `deadlineMs` or cancelled.
 */
function looksOn(s: Solve, i: number, left: readonly Rect[], deadlineMs: number): boolean {
  if (s.timeGuardHit || !s.lacksPlaces(i, left) || s.pollCancel()) return false;
  s.timeGuardHit = deadlineMs > 0 && envNow(s.env) > deadlineMs;
  return !s.timeGuardHit;
}

/**
 * The candidates that the omitted `members` of a unit take in the priority repair and the
 * labels they remove: those of lower priority, except pinned ones (`Solve.holds`), with their
 * sets. For an item the fewest, then the smallest sum of their gains, then the lowest cost;
 * for a `keep_with` set see `setPlaces`. Where the budget is used up, the least important
 * labels give their share to it (`holders`: `Solve.budgetHolders`).
 */
function repairChoice(
  s: Solve,
  members: readonly number[],
  holders: readonly number[],
): [number[], number[]] | null {
  const mayLeave = (j: number): boolean => !s.holds(j);
  if (members.length > 1) return setPlaces(s, members, holders, mayLeave);
  const h = members[0]!;
  const prio = s.pri.prio;
  const confl: number[] = [];
  const below = s.budgetBelow(h, holders).filter(mayLeave);
  let bestN = 0;
  let bestGain = 0;
  let bestCost = 0;
  let bestC = -1;
  let bestRemoved: number[] = [];
  for (const c of s.byItem[h]!) {
    if (!overLower(s, h, c, confl) || !confl.every(mayLeave)) continue;
    s.addPartners(confl);
    for (const j of below) {
      if (s.budgetAllows(confl.length)) break;
      if (!confl.includes(j)) {
        confl.push(j);
        s.addPartners(confl);
      }
    }
    if (!s.budgetAllows(confl.length)) continue;
    const cost = s.cands[c]!.cost;
    let gain = -0;
    for (const j of confl) gain += prio[j]!.gain;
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
  return bestC < 0 ? null : [[bestC], bestRemoved];
}
