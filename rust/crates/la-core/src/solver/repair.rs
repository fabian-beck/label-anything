//! Joint boundary slot assignment (spec §6.6) and the priority repair (spec §10.3).

use super::column::{hungarian, stack, WORK_MIN, WORK_PER_ITEM};
use super::greedy::explain;
use super::{Reason, Solve};
use crate::boundary::{column_candidate, column_port, slot_area};
use crate::candidates::{Cand, Kind};
use crate::cost::Evaluator;
use crate::geom::Rect;
use crate::math::maxf;
use crate::model::opts::{LeaderStyle, Models, Omission, Step};

fn total_cost(s: &mut Solve, items: &[usize]) -> f64 {
    let mut t = 0.0;
    for &i in items {
        if let Some(c) = s.state.placed[i] {
            let d = s.dynamic_cost(i, c);
            t += s.cands[c as usize].cost + d;
        }
    }
    t
}

/// The labels of a boundary column along `side` (spec §6.6): `members` ordered by their
/// anchors along the side, stacked (`stack`, or evenly spread), matched to the slots by
/// total leader length (straight and `angles` leaders; else in order) and aligned on the
/// column's line facing the picture; each keeps its placed variant (with `full` at full
/// size when the ladder shrank it; else its first), its rank and its level, and is
/// evaluated. In the members' order along the side.
fn column_cands(
    s: &Solve,
    area: &Rect,
    side: u8,
    members: &[usize],
    full: bool,
) -> Vec<(usize, Cand)> {
    let model = s.model;
    let items = &model.items;
    let horizontal_side = side <= 1;
    let key = |i: usize| {
        if horizontal_side {
            items[i].anchor.y
        } else {
            items[i].anchor.x
        }
    };
    let mut order: Vec<usize> = members.to_vec();
    crate::sort::sort_by(&mut order, |&a, &b| {
        crate::math::cmp_f64(key(a), key(b)).then(a.cmp(&b))
    });
    // a member without a label takes its first variant, at the level its boundary
    // candidates have: 0 with the boundary model, else that of the ladder's boundary step
    let step_level = model
        .ladder
        .iter()
        .position(|st| matches!(st, Step::Boundary))
        .map_or(0, |si| (si + 1) as u8);
    let placed: Vec<Option<&Cand>> = order
        .iter()
        .map(|&j| s.state.placed[j].map(|c| &s.cands[c as usize]))
        .collect();
    let vis: Vec<usize> = order
        .iter()
        .map(|&j| s.state.placed[j].map_or(0, |c| s.column_variant(j, c, full)))
        .collect();
    let (along, across): (Vec<f64>, Vec<f64>) = order
        .iter()
        .zip(&vis)
        .map(|(&j, &v)| {
            let v = &s.variants[j][v];
            if horizontal_side {
                (v.h, v.w)
            } else {
                (v.w, v.h)
            }
        })
        .unzip();
    let depth = across.iter().copied().fold(0.0, f64::max);
    let gap = items[order[0]].len.boundary_gap;
    let (lo, hi) = if horizontal_side {
        (area.y0, area.y1)
    } else {
        (area.x0, area.x1)
    };
    let positions: Vec<f64> = if model.placement.boundary.spread {
        let k = order.len() as f64;
        (0..order.len())
            .map(|j| lo + (hi - lo) * (j as f64 + 0.5) / k)
            .collect()
    } else {
        let desired: Vec<f64> = order.iter().map(|&i| key(i)).collect();
        // at least the larger label gap of the two labels apart
        let gaps: Vec<f64> = (1..order.len())
            .map(|j| {
                let m = maxf(
                    items[order[j - 1]].len.label_gap(),
                    items[order[j]].len.label_gap(),
                );
                (along[j - 1] + along[j]) * 0.5 + maxf(gap, m)
            })
            .collect();
        stack(
            &desired,
            &gaps,
            lo + along[0] * 0.5,
            hi - along[along.len() - 1] * 0.5,
        )
    };
    // assignment: straight leaders → min total length (to the ports, all on the column's
    // line); otherwise keep the order
    let assign: Vec<usize> = if matches!(
        model.leaders.style,
        LeaderStyle::Straight | LeaderStyle::Angles
    ) {
        let cost: Vec<Vec<f64>> = order
            .iter()
            .map(|&i| {
                let a = items[i].anchor;
                positions
                    .iter()
                    .map(|&p| a.dist(column_port(area, &items[i], side, p, depth)))
                    .collect()
            })
            .collect();
        hungarian(&cost)
    } else {
        (0..order.len()).collect()
    };
    let mut ev = Evaluator::new(model, s.obs, s.env);
    let mut fresh: Vec<(usize, Cand)> = Vec::with_capacity(order.len());
    for (k, &j) in order.iter().enumerate() {
        let v = &s.variants[j][vis[k]];
        let item = &items[j];
        let rank = placed[k].map_or(9.0, |c| c.rank);
        let mut c = column_candidate(
            model,
            area,
            item,
            vis[k],
            v,
            side,
            positions[assign[k]],
            depth,
            rank,
        );
        c.level = match placed[k] {
            Some(p) => p.level,
            None if item.models.has(Models::BOUNDARY) => v.level,
            None => step_level,
        };
        c.set_variant_shape(v);
        // (the callers drop a column with an infeasible label)
        ev.eval_usable(&mut c, v);
        fresh.push((j, c));
    }
    fresh
}

/// Re-stack the boundary labels of each side jointly; keep the result when every label
/// stays feasible and the total cost drops. Labels the ladder shrank take their full size,
/// or their placed size when only that column is kept.
pub fn boundary_pass(s: &mut Solve) {
    let Some(area) = slot_area(s.model, s.obs) else {
        return;
    };
    let n = s.model.items.len();
    let guard = s.prefix_guard();
    for side in 0u8..4 {
        let members: Vec<usize> = (0..n)
            .filter(|&i| {
                s.state.placed[i]
                    .map(|c| {
                        s.cands[c as usize].kind == Kind::Boundary
                            && s.cands[c as usize].bside == side
                    })
                    .unwrap_or(false)
            })
            .collect();
        if members.len() < 2 {
            continue;
        }
        if !restack(s, &area, side, &members, true, guard) && s.any_shrunk(&members) {
            restack(s, &area, side, &members, false, guard);
        }
    }
}

/// Lay out the boundary column of `members` on `side` (`full`: shrunk labels at full size)
/// and keep it when every label stays feasible and free and the total cost drops (and, with
/// `guard`, no mark before the prefix end is left uncovered, see [`Solve::uncovers`]).
fn restack(
    s: &mut Solve,
    area: &Rect,
    side: u8,
    members: &[usize],
    full: bool,
    guard: Option<usize>,
) -> bool {
    let fresh = column_cands(s, area, side, members, full);
    if fresh.iter().any(|(_, c)| !c.feasible) {
        return false;
    }
    let order: Vec<usize> = fresh.iter().map(|&(i, _)| i).collect();
    let old: Vec<(usize, u32)> = order
        .iter()
        .map(|&i| (i, s.state.placed[i].unwrap()))
        .collect();
    let before = total_cost(s, &order);
    for &i in &order {
        s.state.unplace(i, &s.cands);
    }
    let mut ok = true;
    let mut placed_now: Vec<usize> = Vec::new();
    for (i, c) in fresh {
        let id = s.cands.len() as u32;
        s.cands.push(c);
        s.by_item[i].push(id);
        let cand = &s.cands[id as usize];
        if !s.state.is_free(cand, &s.cands, s.obs, i) {
            ok = false;
            break;
        }
        s.state.place(i, id, &s.cands);
        placed_now.push(i);
    }
    if ok {
        let after = total_cost(s, &order);
        let uncovers = |s: &mut Solve, end: usize| {
            let olds: Vec<u32> = old.iter().map(|&(_, c)| c).collect();
            s.uncovers(&olds, end, &mut Vec::new())
        };
        if after < before - 1e-9 && !guard.is_some_and(|end| uncovers(s, end)) {
            return true;
        }
    }
    for &i in &placed_now {
        s.state.unplace(i, &s.cands);
    }
    for (i, c) in old {
        s.state.place(i, c, &s.cands);
    }
    false
}

/// Boundary columns (spec §6.6): on each side in `placement.boundary.sides`, items without a
/// label that may take a boundary label join the side's column one after the other, in
/// priority order, when the column stacked again with them stays feasible and free. A placed
/// label in the way of a member whose item may take a boundary label, and that stands on
/// the column's side of its anchor, moves into the column too. Not with `prefix` omission,
/// after a cancellation or the time guard.
pub fn boundary_fill(s: &mut Solve) {
    if s.model.omission == Omission::Prefix || s.cancelled || s.time_guard_hit {
        return;
    }
    let Some(area) = slot_area(s.model, s.obs) else {
        return;
    };
    let model = s.model;
    let n = model.items.len();
    // items that may take a boundary label: the boundary model or the ladder's step
    let capable: Vec<bool> = (0..n)
        .map(|i| {
            let it = &model.items[i];
            s.models[i].has(Models::BOUNDARY)
                && !s.variants[i].is_empty()
                && it.keep_with.is_none()
                && model.group_rep(i).is_none()
        })
        .collect();
    let mut work = WORK_MIN.max(WORK_PER_ITEM * n);
    for side_name in &model.placement.boundary.sides {
        let side = crate::boundary::side_code(side_name);
        // a placed label that may move into the column: not internal, on the column's
        // side of its anchor
        let movable = |s: &Solve, i: usize| {
            s.state.placed[i].is_some_and(|c| {
                let c = &s.cands[c as usize];
                let (a, m) = (model.items[i].anchor, c.rect.center());
                c.kind != Kind::Internal
                    && match side {
                        0 => m.x < a.x,
                        1 => m.x >= a.x,
                        2 => m.y < a.y,
                        _ => m.y >= a.y,
                    }
            })
        };
        let mut members: Vec<usize> = (0..n)
            .filter(|&i| {
                s.state.placed[i].is_some_and(|c| {
                    let c = &s.cands[c as usize];
                    c.kind == Kind::Boundary && c.bside == side
                })
            })
            .collect();
        for u in s.pri.order.clone() {
            if s.state.placed[u].is_some()
                || !capable[u]
                || !matches!(
                    s.reasons[u],
                    None | Some(Reason::OmittedByPriority) | Some(Reason::NoFeasibleCandidate)
                )
            {
                continue;
            }
            if s.label_cap_reached() {
                return;
            }
            let mut trial = members.clone();
            trial.push(u);
            loop {
                if work == 0 || s.poll_cancel() {
                    return;
                }
                work = work.saturating_sub(trial.len());
                // the members' labels at full size first, at their placed sizes when that
                // fails
                let mut laid = side_layout(s, &area, side, &trial, true);
                if laid.is_err() && s.any_shrunk(&trial) {
                    work = work.saturating_sub(trial.len());
                    laid = side_layout(s, &area, side, &trial, false);
                }
                match laid {
                    Ok(cands) => {
                        if !within_ink(s, &cands) {
                            break;
                        }
                        let added: Vec<usize> = vec![u];
                        let cost = cands.iter().map(|(_, c)| c.cost).sum();
                        let plan = super::fan::Plan { cands, added, cost };
                        if super::fan::apply_unless_inverting(s, plan, &super::fan::omitted(s)) {
                            members = trial;
                        }
                        break;
                    }
                    Err(fails) => {
                        // a placed label in the way joins the column
                        let joins = fails
                            .iter()
                            .filter_map(|&(_, b)| b)
                            .find(|&k| capable[k] && !trial.contains(&k) && movable(s, k));
                        match joins {
                            Some(k) => trial.push(k),
                            None => break,
                        }
                    }
                }
            }
        }
    }
}

/// Whether the labels `cands` (replacing the members' own) keep the label area within
/// `priority.budget.max_ink_fraction`.
fn within_ink(s: &Solve, cands: &[(usize, Cand)]) -> bool {
    let (Some(f), Some(whole)) = (s.model.max_ink_fraction, s.model.ink_area()) else {
        return true;
    };
    let mut ink = s.state.label_area_sum;
    for (j, c) in cands {
        if let Some(p) = s.state.placed[*j] {
            ink -= s.cands[p as usize].rect.area();
        }
        ink += c.rect.area();
    }
    ink / whole.max(1e-9) <= f
}

/// Lay out a boundary column of `members` (`column_cands`, `full` as there) and test it
/// against everything else placed, the members' own labels lifted meanwhile. `Err`: the
/// members that fail, each with the placed item in its way (none: a reason of its own).
#[allow(clippy::type_complexity)]
fn side_layout(
    s: &mut Solve,
    area: &Rect,
    side: u8,
    members: &[usize],
    full: bool,
) -> Result<Vec<(usize, Cand)>, Vec<(usize, Option<usize>)>> {
    let fresh = column_cands(s, area, side, members, full);
    let saved: Vec<(usize, u32)> = fresh
        .iter()
        .filter_map(|&(j, _)| s.state.placed[j].map(|c| (j, c)))
        .collect();
    for &(j, _) in &saved {
        s.state.unplace(j, &s.cands);
    }
    let base = s.cands.len();
    let mut failed: Vec<(usize, Option<usize>)> = Vec::new();
    let mut placed_now: Vec<usize> = Vec::new();
    for (j, c) in &fresh {
        if !c.feasible {
            failed.push((*j, None));
            continue;
        }
        match s.state.first_conflict(c, &s.cands, s.obs, *j, |_| true) {
            Some(k) => failed.push((*j, Some(k))),
            None => {
                let id = s.cands.len() as u32;
                s.cands.push(c.clone());
                s.state.place(*j, id, &s.cands);
                placed_now.push(*j);
            }
        }
    }
    for &j in &placed_now {
        s.state.unplace(j, &s.cands);
    }
    s.cands.truncate(base);
    for &(j, c) in &saved {
        s.state.place(j, c, &s.cands);
    }
    if failed.is_empty() {
        Ok(fresh)
    } else {
        Err(failed)
    }
}

/// Strict and weighted omission (spec §9.2, §10.3): an omitted item that has a usable
/// candidate in conflict with no placed label or only with labels of strictly lower
/// priority takes it, in priority order, and those labels are tried again in their turn.
/// The search keeps the priority objective, but a move can free a position that a lower
/// label then takes; after this pass the removal test of the verification finds no
/// inversion.
pub fn priority_repair(s: &mut Solve) {
    if s.model.omission == Omission::Prefix || s.cancelled {
        return;
    }
    let pinned = s.pinned.iter().any(|&p| p);
    let order = s.pri.order.clone();
    for h in order {
        if s.state.placed[h].is_some() || s.model.items[h].keep_with.is_some() {
            continue;
        }
        // `None`: removed by this pass
        if !matches!(
            s.reasons[h],
            None | Some(Reason::OmittedByPriority) | Some(Reason::NoFeasibleCandidate)
        ) {
            continue;
        }
        let mut best = repair_choice(s, h);
        if best.is_none() && pinned {
            // (no local search gave the item all its places)
            s.complete(h);
            best = repair_choice(s, h);
        }
        match best {
            Some((c, removed)) => {
                for j in removed {
                    s.pinned[j as usize] = false;
                    s.state.unplace(j as usize, &s.cands);
                    s.reasons[j as usize] = None;
                }
                s.state.place(h, c, &s.cands);
                s.reasons[h] = None;
            }
            None if s.reasons[h].is_none() => s.reasons[h] = Some(explain(s, h)),
            None => {}
        }
    }
}

/// The candidate that omitted item `h` takes in the priority repair and the labels it
/// removes: those of lower priority, not required, not pinned; the fewest, then the
/// smallest sum of their gains, then the lowest cost.
fn repair_choice(s: &mut Solve, h: usize) -> Option<(u32, Vec<u32>)> {
    let key_h = s.pri.prio[h].key;
    // ((removed labels, their gain, cost), candidate, removed)
    type Choice = ((usize, f64, f64), u32, Vec<u32>);
    let mut best: Option<Choice> = None;
    let mut confl = Vec::new();
    for c in s.by_item[h].clone() {
        let cand = &s.cands[c as usize];
        if cand.evaluated && !cand.feasible {
            continue;
        }
        let prio = &s.pri.prio;
        if s.state
            .first_conflict(cand, &s.cands, s.obs, h, |j| prio[j].key <= key_h)
            .is_some()
        {
            continue;
        }
        s.ensure_eval(c);
        let cand = &s.cands[c as usize];
        if !cand.feasible {
            continue;
        }
        s.state
            .conflicts(cand, &s.cands, &s.obs.dynamic, h, &mut confl);
        if !confl.iter().all(|&j| {
            s.pri.prio[j as usize].key > key_h
                && !s.model.items[j as usize].required
                && !s.holds(j as usize)
        }) {
            continue;
        }
        if !s.budget_allows(cand, &confl) {
            continue;
        }
        let gain: f64 = confl.iter().map(|&j| s.pri.prio[j as usize].gain).sum();
        let score = (confl.len(), gain, cand.cost);
        let better = match &best {
            None => true,
            Some((b, bc, _)) => {
                score.0 < b.0
                    || (score.0 == b.0
                        && (score.1 < b.1
                            || (score.1 == b.1 && (score.2 < b.2 || (score.2 == b.2 && c < *bc)))))
            }
        };
        if better {
            best = Some((score, c, confl.clone()));
        }
    }
    best.map(|(_, c, removed)| (c, removed))
}
