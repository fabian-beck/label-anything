/**
 * Joint boundary slot assignment (spec §6.6) and the priority repair (spec §10.3); port of
 * `rust/crates/la-core/src/solver/repair.rs`.
 *
 * @module
 */

import { columnCandidate, columnPort, sideCode, slotArea } from "../boundary.js";
import { type Cand, Kind } from "../candidates.js";
import type { Rect } from "../geom/index.js";
import { cmpF64, len2d, maxf } from "../math.js";
import { LeaderStyle, Models, Omission, labelGap } from "../model/index.js";
import { WORK_MIN, WORK_PER_ITEM, fit, fits, hungarian, sized, stack } from "./column.js";
import { applyUnlessInverting, omitted } from "./fan.js";
import { Reason, type Solve } from "./index.js";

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
 * when the ladder shrank it; else its first), its rank and its level. In the members' order
 * along the side, not evaluated yet.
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
      // (along the side the port is at the slot's position)
      const port = columnPort(area, items[i]!, side, 0, depth);
      const row = new Float64Array(positions.length);
      for (let k = 0; k < row.length; k++) {
        row[k] = horizontalSide ? len2d(a.x - port.x, a.y - positions[k]!) : len2d(a.x - positions[k]!, a.y - port.y);
      }
      return row;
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
    fresh.push([j, c]);
  }
  return fresh;
}

/**
 * Re-stack the boundary labels of each side jointly; keep the result when every label
 * stays feasible and the total cost drops. Labels the ladder shrank take their full size,
 * or their placed size when only that column is kept.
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
    if (!restack(s, area, side, members, true, guard) && s.anyShrunk(members)) restack(s, area, side, members, false, guard);
  }
}

/**
 * Lay out the boundary column of `members` on `side` (`full`: shrunk labels at full size)
 * and keep it when every label stays feasible and free and the total cost drops (and, with
 * `guard`, no mark before the prefix end is left uncovered, see {@link Solve.uncovers}).
 */
function restack(s: Solve, area: Rect, side: number, members: readonly number[], full: boolean, guard: number | null): boolean {
  const fresh = columnCands(s, area, side, members, full);
  for (const [i, c] of fresh) {
    s.evaluator.evalUsable(c, s.variants[i]![c.variant]!);
    if (!c.feasible) return false;
  }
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
    const after = totalCost(s, order);
    if (after < before - 1e-9 && !(guard !== null && s.uncovers(old.map(([, c]) => c), guard, []))) {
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
    const it = model.items[i]!;
    capable.push(
      (s.models[i]! & Models.BOUNDARY) !== 0 &&
        s.variants[i]!.length > 0 &&
        it.keepWith === null &&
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
        const joins = (k: number): boolean => capable[k]! && !trial.includes(k) && movable(k);
        const res = sized(s, pass, trial, (full) => fit(s, columnCands(s, area, side, trial, full), joins));
        if (fits(res)) {
          let cost = 0;
          for (const [, c] of res.cands) cost += c.cost;
          if (applyUnlessInverting(s, { cands: res.cands, added: [u], cost }, omitted(s))) {
            members = trial;
            if (s.trace !== null) s.trace.pass("boundary", "fill", trial);
          }
          break;
        }
        if (res.joins < 0) break;
        // a placed label in the way joins the column
        trial.push(res.joins);
      }
    }
  }
}

/**
 * Strict omission (spec §9.2, §10.3): an omitted item that has a usable
 * candidate in conflict with no placed label or only with labels of strictly lower priority
 * takes it, in priority order, and those labels are tried again in their turn. The search
 * keeps the priority objective, but a move can free a position that a lower label then
 * takes; after this pass the removal test of the verification finds no inversion.
 */
export function priorityRepair(s: Solve): void {
  if (s.model.omission === Omission.Prefix || s.cancelled) return;
  const pinned = s.pinned.includes(true);
  // a group label has the best key of its members but its own turn: it may yet remove
  // labels that outrank an item visited before it
  const settled = s.model.groups.length === 0;
  let holders = s.budgetHolders();
  for (const h of s.pri.order) {
    if (s.state.placed[h]! >= 0 || s.model.items[h]!.keepWith !== null) continue;
    // null: removed by this pass
    const rh = s.reasons[h];
    if (rh !== null && rh !== Reason.OmittedByPriority && rh !== Reason.NoFeasibleCandidate) continue;
    let best = repairChoice(s, h, holders);
    if (best === null && pinned && !(settled && s.state.markCovered(h, s.cands))) {
      // (no local search gave the item all its places)
      if (settled) s.completeFree(h);
      else s.complete(h);
      best = repairChoice(s, h, holders);
    }
    if (best !== null) {
      const [c, removed] = best;
      for (const j of removed) {
        s.pinned[j] = false;
        s.state.unplace(j, s.cands);
        s.reasons[j] = null;
      }
      s.state.place(h, c, s.cands);
      s.reasons[h] = null;
      holders = s.budgetHolders();
      if (s.trace !== null) s.trace.pass("repair", "repair", [h, ...removed]);
    } else s.reasons[h] ??= Reason.NoFeasibleCandidate;
  }
}

/**
 * The candidate that omitted item `h` takes in the priority repair and the labels it
 * removes: those of lower priority, not required, not pinned; the fewest, then the smallest
 * sum of their gains, then the lowest cost. Where the budget is used up, the least important
 * labels give their share to it (`holders`: `Solve.budgetHolders`).
 */
function repairChoice(s: Solve, h: number, holders: readonly number[]): [number, number[]] | null {
  const prio = s.pri.prio;
  const items = s.model.items;
  const keyH = prio[h]!.key;
  const confl: number[] = [];
  const below = s.budgetBelow(h, holders).filter((j) => !items[j]!.required && !s.holds(j));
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
    if (!confl.every((j) => prio[j]!.key > keyH && !items[j]!.required && !s.holds(j))) continue;
    for (const j of below) {
      if (s.budgetAllows(confl.length)) break;
      if (!confl.includes(j)) confl.push(j);
    }
    if (!s.budgetAllows(confl.length)) continue;
    const cost = cand.cost;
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
  return bestC < 0 ? null : [bestC, bestRemoved];
}
