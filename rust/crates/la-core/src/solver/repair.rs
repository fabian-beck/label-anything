//! Joint boundary slot assignment (spec §6.6) and the priority repair (spec §10.3).

use super::column::{fit, hungarian, sized, stack, WORK_MIN, WORK_PER_ITEM};
use super::greedy::explain;
use super::verify::{over_lower, set_places};
use super::{Reason, Solve};
use crate::boundary::{column_candidate, column_port, slot_area};
use crate::candidates::{Cand, Kind};
use crate::cost::Evaluator;
use crate::geom::{Rect, EPS};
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
    let vis: Vec<usize> = order.iter().map(|&j| s.column_variant(j, full)).collect();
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
                (along[j - 1] + along[j]) * 0.5 + m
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
/// stays feasible and, unless they are to be spread evenly, the total cost drops. Labels the
/// ladder shrank take their full size, or their placed size when only that column is kept.
/// The labels of a column that is not kept move onto its line one by one.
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
        let kept = restack(s, &area, side, &members, true, guard)
            || s.any_shrunk(&members) && restack(s, &area, side, &members, false, guard);
        if !kept {
            straighten(s, &area, side, &members, guard);
        }
    }
}

/// Moves the labels of a boundary column onto its line facing the picture, one by one: each
/// to its row there or to one up to a label height beside it, the first where it is feasible
/// and free and costs no more (and, with `guard`, uncovers no mark before the prefix end).
fn straighten(s: &mut Solve, area: &Rect, side: u8, members: &[usize], guard: Option<usize>) {
    let model = s.model;
    // the center along the side and the size along and across it
    let row = |s: &Solve, i: usize| {
        let r = s.cands[s.state.placed[i].unwrap() as usize].rect;
        if side <= 1 {
            (r.center().y, r.h(), r.w())
        } else {
            (r.center().x, r.w(), r.h())
        }
    };
    let depth = members.iter().map(|&i| row(s, i).2).fold(0.0, maxf);
    for &i in members {
        let item = &model.items[i];
        let id = s.state.placed[i].unwrap();
        let old = s.cands[id as usize].clone();
        let (at, size, _) = row(s, i);
        let line = column_port(area, item, side, at, depth);
        if old.leaders.first().is_some_and(|l| l.port.dist(line) < EPS) {
            continue;
        }
        let v = s.variants[i][old.variant as usize].clone();
        let most = old.cost + s.dynamic_cost(i, id) + 1e-9;
        s.state.unplace(i, &s.cands);
        for k in [0.0, -0.25, 0.25, -0.5, 0.5, -0.75, 0.75, -1.0, 1.0] {
            let (vi, pos) = (old.variant as usize, at + k * size);
            let mut c = column_candidate(model, area, item, vi, &v, side, pos, depth, old.rank);
            c.level = old.level;
            c.set_variant_shape(&v);
            Evaluator::new(model, s.obs, s.env).eval_usable(&mut c, &v);
            if !c.feasible
                || !s.state.is_free(&c, &s.cands, s.obs, i)
                || c.cost + s.state.dynamic_cost(&c, &s.cands, s.obs, i) > most
            {
                continue;
            }
            let new = s.cands.len() as u32;
            s.cands.push(c);
            s.by_item[i].push(new);
            s.state.place(i, new, &s.cands);
            if guard.is_some_and(|end| s.uncovers(&[id], end, &mut Vec::new())) {
                s.state.unplace(i, &s.cands);
                continue;
            }
            break;
        }
        if s.state.placed[i].is_none() {
            s.state.place(i, id, &s.cands);
        }
    }
}

/// Lay out the boundary column of `members` on `side` (`full`: shrunk labels at full size)
/// and keep it when every label stays feasible and free and, unless they are to be spread
/// evenly, the total cost drops (and, with `guard`, no mark before the prefix end is left
/// uncovered, see [`Solve::uncovers`]).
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
        let better = after < before - 1e-9 || s.model.placement.boundary.spread;
        if better && !guard.is_some_and(|end| uncovers(s, end)) {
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
            s.models[i].has(Models::BOUNDARY)
                && !model.items[i].own_only()
                && !s.variants[i].is_empty()
                && s.pri.set_of[i].is_none()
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
                let laid = sized(s, &mut work, &trial, |s, full| {
                    let cands = column_cands(s, &area, side, &trial, full);
                    fit(s, cands)
                });
                match laid {
                    Ok(cands) => {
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

/// Strict omission (spec §9.2, §10.3): an omitted item that has a usable
/// candidate in conflict with no placed label or only with labels of strictly lower
/// priority takes it, in priority order, and those labels are tried again in their turn;
/// a `keep_with` set is placed, and leaves, as a whole.
/// The search keeps the priority objective, but a move can free a position that a lower
/// label then takes; after this pass the removal test of the verification finds no
/// inversion.
/// The last repair of a solve looks for places that are not among the candidates as well,
/// until `look_until` (ms; 0: without a clock).
pub fn priority_repair(s: &mut Solve, look_until: Option<f64>) {
    if s.model.omission == Omission::Prefix || s.cancelled {
        return;
    }
    let mut left = s.left();
    let mut holders = s.budget_holders();
    let mut way = Vec::new();
    let mut changed = false;
    s.gave_up = false;
    for &h in &s.pri.order {
        let unit = s.pri.unit(h);
        // `None`: removed by this pass
        let open = |&m: &usize| {
            matches!(
                s.reasons[m],
                None | Some(Reason::OmittedByPriority)
                    | Some(Reason::NoFeasibleCandidate)
                    | Some(Reason::KeepWith)
            )
        };
        if unit[0] != h || s.state.placed[h].is_some() || !unit.iter().all(open) {
            continue;
        }
        let mut best = repair_choice(s, unit, &holders);
        if best.is_none() {
            let before = s.cands.len();
            for &m in unit {
                // (the search passes over the sets)
                if unit.len() > 1 && !s.exhausted[m]
                    || look_until.is_some_and(|t| looks_on(s, m, &left, t))
                {
                    s.complete(m);
                }
            }
            if s.cands.len() > before {
                best = repair_choice(s, unit, &holders);
            }
        }
        if let Some((taken, removed)) = best {
            for j in removed {
                left.extend(s.state.placed[j as usize].map(|c| s.cands[c as usize].bbox()));
                s.pinned[j as usize] = false;
                s.state.unplace(j as usize, &s.cands);
                s.reasons[j as usize] = None;
            }
            for (&m, c) in unit.iter().zip(taken) {
                s.state.place(m, c, &s.cands);
                s.reasons[m] = None;
            }
            holders = s.budget_holders();
            changed = true;
        } else {
            for &m in unit {
                if s.reasons[m].is_none() {
                    // (a member that has a place by itself is omitted for its partners' sake)
                    let mut own = s.by_item[m].clone().into_iter();
                    let free = |c| over_lower(s, m, c, &mut way) && way.is_empty();
                    s.reasons[m] = Some(if unit.len() > 1 && own.any(free) {
                        Reason::KeepWith
                    } else {
                        explain(s, m)
                    });
                }
            }
        }
    }
    // a set whose search stopped at its limit can have places now
    if changed && s.gave_up {
        priority_repair(s, look_until);
    }
}

/// Whether the last repair looks for more places of item `i` (`left`: [`Solve::left`]),
/// unless it is past `deadline_ms` or cancelled.
fn looks_on(s: &mut Solve, i: usize, left: &[Rect], deadline_ms: f64) -> bool {
    if s.time_guard_hit || !s.lacks_places(i, left) || s.poll_cancel() {
        return false;
    }
    s.time_guard_hit = deadline_ms > 0.0 && s.env.now_ms() > deadline_ms;
    !s.time_guard_hit
}

/// The candidates that the members of the omitted `unit` take in the priority repair and the
/// labels they remove: those of lower priority, except pinned ones ([`Solve::holds`]), with
/// their sets. For an item the fewest, then the smallest sum of their gains, then the lowest
/// cost; for a `keep_with` set see [`set_places`]. Where the budget is used up, the least
/// important labels give their share to it (`holders`: [`Solve::budget_holders`]).
fn repair_choice(s: &mut Solve, unit: &[usize], holders: &[u32]) -> Option<(Vec<u32>, Vec<u32>)> {
    if unit.len() > 1 {
        return set_places(s, unit, holders, |s, j| !s.holds(j));
    }
    let h = unit[0];
    // ((removed labels, their gain, cost), candidate, removed)
    type Choice = ((usize, f64, f64), u32, Vec<u32>);
    let mut best: Option<Choice> = None;
    let mut confl = Vec::new();
    let mut below = s.budget_below(h, holders).to_vec();
    below.retain(|&j| !s.holds(j as usize));
    for c in s.by_item[h].clone() {
        if !over_lower(s, h, c, &mut confl) || confl.iter().any(|&j| s.holds(j as usize)) {
            continue;
        }
        s.add_partners(&mut confl);
        for &j in &below {
            if s.budget_allows(confl.len()) {
                break;
            }
            if !confl.contains(&j) {
                confl.push(j);
                s.add_partners(&mut confl);
            }
        }
        if !s.budget_allows(confl.len()) {
            continue;
        }
        let gain: f64 = confl.iter().map(|&j| s.pri.prio[j as usize].gain).sum();
        let score = (confl.len(), gain, s.cands[c as usize].cost);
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
    best.map(|(_, c, removed)| (vec![c], removed))
}
