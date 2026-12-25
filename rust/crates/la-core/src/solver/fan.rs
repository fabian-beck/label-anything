//! Fan labels (spec §6.8): the labels of a crowd of items stacked in a column beside the
//! crowd, with fanning leaders.
//!
//! After the search, items (in priority order: with `placement.fan` = `auto` those left
//! without a label, with `always` every item) seed crowds: the items whose anchors lie
//! within one label height vertically and one em horizontally (between the marks) of a
//! crowd member, gathered breadth first, nearest first. For each side the seed's positions
//! allow (right, left), a column takes the crowd's members that allow it too and have no label
//! (`always`: and those labeled on that side): ordered by anchor height, stacked around it like
//! boundary labels, at a distance from the crowd that keeps the leaders at most 45° steep (as
//! far as the canvas and their greatest length allow). A placed member takes its label's text at
//! full size when the ladder shrank it, unless only the shrunk size fits. A placed label in
//! its way whose item stands in the crowd's strip joins the column; members that fail leave
//! it, a placed one with its label, and so do the least important ones of a column that is
//! too tall for its leaders.
//! The column is applied when it places more labels (`always`: at least as many, in a
//! column of two or more), within the label budget (`priority.budget`), and unless it
//! inverts priorities: an omitted item that would become placeable once less important
//! labels were removed.
//!
//! Fan leaders are built like boundary leaders (straight, or per the `orthogonal`, `elbow`
//! style) and keep to `leaders.max_length`; the `angles` style, whose leaders run along the
//! allowed rays, has no fans.
//! Items that may not get leaders (neither their models nor the ladder have `distant` or
//! `boundary`), items kept with another, area anchors and grouped items stay out.

use super::column::{fit, sized, stack, Fails, WORK_MIN, WORK_PER_ITEM};
use super::{verify, Reason, Solve};
use crate::boundary::{boundary_leader, slot_area};
use crate::candidates::{Cand, Kind, Side};
use crate::cost::Evaluator;
use crate::geom::{Rect, P};
use crate::math::{maxf, minf};
use crate::model::opts::{FanMode, LeaderStyle, Models, Omission, Pos, Step};
use crate::model::Item;

/// Largest crowd a seed gathers, and most labels a column takes in.
pub const MAX_CROWD: usize = 24;
pub const MAX_COLUMN: usize = 40;
/// Horizontal run of a leader per pixel of vertical rise (at most 45° steep), and the
/// least run in em.
pub const RUN_PER_RISE: f64 = 1.0;
pub const MIN_RUN_EM: f64 = 1.5;

/// A column: its candidates and the members it gives a label.
pub(super) struct Plan {
    pub(super) cands: Vec<(usize, Cand)>,
    pub(super) added: Vec<usize>,
    pub(super) cost: f64,
}

/// The pass's mode, the items it leaves alone, and the label evaluations it has left.
struct Pass {
    always: bool,
    excluded: Vec<bool>,
    work: usize,
}

pub fn fan_pass(s: &mut Solve) {
    let mode = s.model.placement.fan;
    if mode == FanMode::Off
        || s.model.leaders.style == LeaderStyle::Angles
        || s.model.omission == Omission::Prefix
        || s.cancelled
        || s.time_guard_hit
    {
        return;
    }
    let Some(area) = slot_area(s.model, s.obs) else {
        return;
    };
    let model = s.model;
    let n = model.items.len();
    // fan labels have leaders: only items that may get leaders join a fan
    let ladder_leaders = model
        .ladder
        .iter()
        .any(|st| matches!(st, Step::Distant | Step::Far(_) | Step::Boundary));
    let mut pass = Pass {
        always: mode == FanMode::Always,
        excluded: (0..n)
            .map(|i| {
                let it = &model.items[i];
                let leaders = ladder_leaders
                    || s.models[i].has(Models::DISTANT)
                    || s.models[i].has(Models::BOUNDARY);
                !leaders
                    || s.variants[i].is_empty()
                    || s.pri.set_of[i].is_some()
                    || it.extended()
                    || model.group_rep(i).is_some()
            })
            .collect(),
        work: WORK_MIN.max(WORK_PER_ITEM * n),
    };
    // anchors by height, for the crowd queries
    let mut by_y: Vec<usize> = (0..n).collect();
    crate::sort::sort_by(&mut by_y, |&a, &b| {
        crate::math::cmp_f64(model.items[a].anchor.y, model.items[b].anchor.y).then(a.cmp(&b))
    });
    let ys: Vec<f64> = by_y.iter().map(|&i| model.items[i].anchor.y).collect();
    let height: Vec<f64> = (0..n)
        .map(|i| s.variants[i].first().map_or(0.0, |v| v.h))
        .collect();
    let max_h = height.iter().copied().fold(0.0, f64::max);
    let mut seeded = vec![false; n];
    for seed in s.pri.order.clone() {
        if seeded[seed] || pass.excluded[seed] {
            continue;
        }
        if !pass.always
            && !fallback_label(s, seed)
            && (s.state.placed[seed].is_some()
                || !matches!(
                    s.reasons[seed],
                    None | Some(Reason::OmittedByPriority) | Some(Reason::NoFeasibleCandidate)
                ))
        {
            continue;
        }
        if pass.work == 0 || s.poll_cancel() {
            return;
        }
        let crowd = crowd_of(s, seed, &by_y, &ys, &height, max_h, &pass.excluded);
        for &j in &crowd {
            seeded[j] = true;
        }
        // (an item without a label alone can gather the labels in its way)
        if crowd.len() < 2 && s.state.placed[seed].is_some() {
            continue;
        }
        let mut sides = vec![true, false];
        sides.retain(|&right| allows(&model.items[seed], right));
        // the better side first, then the other one for the members it leaves
        while !sides.is_empty() {
            let mut best: Option<(bool, Plan)> = None;
            for &right in &sides {
                if let Some(p) = column(s, &mut pass, &area, &crowd, right) {
                    if best.as_ref().is_none_or(|(_, b)| better_plan(s, &p, b)) {
                        best = Some((right, p));
                    }
                }
            }
            let Some((right, plan)) = best else { break };
            apply_unless_inverting(s, plan, &omitted(s));
            sides.retain(|&x| x != right);
        }
    }
}

/// Whether the label of `item` may stand in a column on this side of it (`position_order`).
fn allows(item: &Item, right: bool) -> bool {
    let side = if right {
        [Pos::Right, Pos::TopRight, Pos::BottomRight]
    } else {
        [Pos::Left, Pos::TopLeft, Pos::BottomLeft]
    };
    side.iter().any(|p| item.positions.contains(p))
}

/// Whether item `j`'s label comes from the fallback search for an item without a place
/// (spec §6.4): it stands where nothing nearer was free.
fn fallback_label(s: &Solve, j: usize) -> bool {
    s.state.placed[j].is_some_and(|c| s.cands[c as usize].fallback)
}

/// `a` gives labels to more important members than `b`, or to as important ones at a
/// lower cost.
fn better_plan(s: &Solve, a: &Plan, b: &Plan) -> bool {
    let keys = |p: &Plan| {
        let mut k: Vec<usize> = p.added.iter().map(|&i| s.pri.prio[i].key).collect();
        k.sort_unstable();
        k
    };
    let (ka, kb) = (keys(a), keys(b));
    for (x, y) in ka.iter().zip(&kb) {
        if x != y {
            return x < y;
        }
    }
    if ka.len() != kb.len() {
        return ka.len() > kb.len();
    }
    a.cost < b.cost
}

/// The crowd of `seed`: items within one label height vertically (half of each item's
/// height) and one em horizontally (between the marks' boxes) of a member, gathered
/// breadth first, nearest first, at most MAX_CROWD.
fn crowd_of(
    s: &Solve,
    seed: usize,
    by_y: &[usize],
    ys: &[f64],
    height: &[f64],
    max_h: f64,
    excluded: &[bool],
) -> Vec<usize> {
    let items = &s.model.items;
    let mut crowd = vec![seed];
    let mut k = 0;
    while k < crowd.len() && crowd.len() < MAX_CROWD {
        let a = crowd[k];
        k += 1;
        let pa = items[a].anchor;
        let ba = items[a].shape.bbox();
        let reach = (height[a] + max_h) * 0.5;
        let lo = ys.partition_point(|&y| y < pa.y - reach);
        let mut near: Vec<(f64, usize)> = Vec::new();
        for &j in &by_y[lo..] {
            let pj = items[j].anchor;
            if pj.y > pa.y + reach {
                break;
            }
            if excluded[j] || crowd.contains(&j) {
                continue;
            }
            let bj = items[j].shape.bbox();
            let dx = (bj.x0.max(ba.x0) - bj.x1.min(ba.x1)).max(0.0);
            if (pj.y - pa.y).abs() <= (height[a] + height[j]) * 0.5
                && dx <= items[a].em().max(items[j].em())
            {
                near.push((pa.dist(pj), j));
            }
        }
        crate::sort::sort_by(&mut near, |x, y| {
            crate::math::cmp_f64(x.0, y.0).then(x.1.cmp(&y.1))
        });
        for (_, j) in near {
            if crowd.len() == MAX_CROWD {
                break;
            }
            crowd.push(j);
        }
    }
    crowd
}

/// The column of `crowd` on one side, if it is worth applying.
fn column(
    s: &mut Solve,
    pass: &mut Pass,
    area: &Rect,
    crowd: &[usize],
    right: bool,
) -> Option<Plan> {
    let model = s.model;
    let items = &model.items;
    let on_side = |s: &Solve, j: usize| {
        s.state.placed[j].is_none_or(|c| {
            let c = &s.cands[c as usize];
            c.kind != Kind::Internal && (c.rect.center().x >= items[j].anchor.x) == right
        })
    };
    // a member without a label that cannot take even the slot level with its anchor, for
    // a reason of its own (no placed label in its way), cannot take any: it stays out
    let mut members: Vec<usize> = Vec::new();
    for &j in crowd.iter().filter(|&&j| allows(&items[j], right)) {
        // a label of the fallback search stands where nothing nearer was free: its item
        // takes part like one without a label
        if s.state.placed[j].is_some() && !fallback_label(s, j) {
            if pass.always && on_side(s, j) {
                members.push(j);
            }
            continue;
        }
        pass.work = pass.work.saturating_sub(1);
        match layout(s, area, &[j], right, true) {
            Ok(_) => members.push(j),
            Err(fails) if fails.first().is_some_and(|f| f.1.is_some()) => members.push(j),
            Err(_) => {}
        }
    }
    // the crowd's strip: labels in the way join the column only for items standing in it
    let (mut sx0, mut sx1) = (f64::INFINITY, f64::NEG_INFINITY);
    for &j in crowd {
        let b = items[j].shape.bbox();
        sx0 = sx0.min(b.x0);
        sx1 = sx1.max(b.x1);
    }
    let em = items[crowd[0]].em();
    let mut fixed: Vec<usize> = Vec::new();
    loop {
        let unlabeled = members
            .iter()
            .filter(|&&j| s.state.placed[j].is_none())
            .count();
        let worth = unlabeled > 0 || (pass.always && members.len() >= 2);
        if !worth || members.len() > MAX_COLUMN || pass.work == 0 {
            return None;
        }
        // within the label budget (priority.budget): the lowest-priority member without a
        // label leaves
        if model
            .max_labels
            .is_some_and(|m| s.state.n_placed + unlabeled > m)
        {
            if !drop_lowest_unlabeled(s, &mut members) {
                return None;
            }
            continue;
        }
        let laid = sized(s, &mut pass.work, &members, |s, full| {
            layout(s, area, &members, right, full)
        });
        match laid {
            // too tall: the lowest-priority member without a label leaves
            Err(fails) if fails.is_empty() => {
                if !drop_lowest_unlabeled(s, &mut members) {
                    return None;
                }
            }
            Err(fails) => {
                // a placed label in the way joins the column
                let joins = fails.iter().filter_map(|&(_, b)| b).find(|&k| {
                    !pass.excluded[k]
                        && !fixed.contains(&k)
                        && !members.contains(&k)
                        && s.state.placed[k].is_some()
                        && allows(&items[k], right)
                        && on_side(s, k)
                        && {
                            let b = items[k].shape.bbox();
                            b.x1 >= sx0 - em && b.x0 <= sx1 + em
                        }
                });
                if let Some(k) = joins {
                    members.push(k);
                    continue;
                }
                // one leaves: a member without a label that fails for a reason of its own,
                // else a placed one, which keeps its label; of these the lowest priority
                let &(k, _) = fails.iter().max_by_key(|&&(j, by)| {
                    let placed = s.state.placed[j].is_some();
                    (!placed && by.is_none(), placed, s.pri.prio[j].rank)
                })?;
                members.retain(|&j| j != k);
                if s.state.placed[k].is_some() {
                    fixed.push(k);
                }
            }
            Ok(cands) if crowd.len() < 2 && cands.len() < 2 => return None,
            Ok(cands) => {
                let added: Vec<usize> = members
                    .iter()
                    .copied()
                    .filter(|&j| s.state.placed[j].is_none())
                    .collect();
                let cost = cands.iter().map(|(_, c)| c.cost).sum();
                return Some(Plan { cands, added, cost });
            }
        }
    }
}

/// Remove the lowest-priority member without a label (false: there is none).
fn drop_lowest_unlabeled(s: &Solve, members: &mut Vec<usize>) -> bool {
    let lowest = members
        .iter()
        .copied()
        .filter(|&j| s.state.placed[j].is_none())
        .max_by_key(|&j| s.pri.prio[j].rank);
    match lowest {
        Some(k) => {
            members.retain(|&j| j != k);
            true
        }
        None => false,
    }
}

/// Stack `members` in one column (`full`: shrunk labels at full size) and test it against
/// everything else placed. No member fails when the column is too tall for its leaders.
fn layout(
    s: &mut Solve,
    area: &Rect,
    members: &[usize],
    right: bool,
    full: bool,
) -> Result<Vec<(usize, Cand)>, Fails> {
    let model = s.model;
    let items = &model.items;
    let mut order: Vec<usize> = members.to_vec();
    crate::sort::sort_by(&mut order, |&a, &b| {
        crate::math::cmp_f64(items[a].anchor.y, items[b].anchor.y)
            .then(crate::math::cmp_f64(items[a].anchor.x, items[b].anchor.x))
            .then(a.cmp(&b))
    });
    let vis: Vec<usize> = order.iter().map(|&j| s.column_variant(j, full)).collect();
    let hs: Vec<f64> = order
        .iter()
        .zip(&vis)
        .map(|(&j, &v)| s.variants[j][v].h)
        .collect();
    let desired: Vec<f64> = order.iter().map(|&j| items[j].anchor.y).collect();
    // at least the larger label gap of the two labels apart (spec §6.8)
    let gaps: Vec<f64> = (1..order.len())
        .map(|k| {
            let m = maxf(
                items[order[k - 1]].len.label_gap(),
                items[order[k]].len.label_gap(),
            );
            (hs[k - 1] + hs[k]) * 0.5 + m
        })
        .collect();
    let ys = stack(
        &desired,
        &gaps,
        area.y0 + hs[0] * 0.5,
        area.y1 - hs[hs.len() - 1] * 0.5,
    );
    // the column stands beyond the members' marks, as far as the steepest leader needs and
    // the longest can go
    let mut edge = if right {
        f64::NEG_INFINITY
    } else {
        f64::INFINITY
    };
    let mut wmax: f64 = 0.0;
    for (k, &j) in order.iter().enumerate() {
        let b = items[j].shape.bbox();
        edge = if right {
            edge.max(b.x1)
        } else {
            edge.min(b.x0)
        };
        wmax = wmax.max(s.variants[j][vis[k]].w);
    }
    let (mut rise, mut reach) = (0.0, f64::INFINITY);
    for (k, &j) in order.iter().enumerate() {
        let (dy, longest) = ((desired[k] - ys[k]).abs(), items[j].len.leader_max);
        rise = maxf(rise, dy);
        reach = minf(reach, maxf(longest * longest - dy * dy, 0.0).sqrt());
    }
    let least = MIN_RUN_EM * items[order[0]].em();
    if reach < least {
        return Err(Vec::new());
    }
    let room = if right {
        area.x1 - edge - wmax
    } else {
        edge - wmax - area.x0
    };
    let run = maxf(minf(minf(RUN_PER_RISE * rise, room), reach), least);
    let x = if right { edge + run } else { edge - run };
    let mut fresh: Vec<(usize, Cand)> = Vec::with_capacity(order.len());
    let mut ev = Evaluator::new(model, s.obs, s.env);
    for (k, &j) in order.iter().enumerate() {
        let v = &s.variants[j][vis[k]];
        let y = ys[k];
        let rect = if right {
            Rect::new(x, y - v.h * 0.5, x + v.w, y + v.h * 0.5)
        } else {
            Rect::new(x - v.w, y - v.h * 0.5, x, y + v.h * 0.5)
        };
        let mut c = Cand::new(
            j as u32,
            vis[k] as u16,
            v.level,
            Kind::Fan,
            Side::Fan,
            8.0,
            rect,
        );
        let l = boundary_leader(model, &items[j], if right { 1 } else { 0 }, P::new(x, y));
        let too_long = l.len > items[j].len.leader_max + 1e-9;
        if l.len > 0.0 {
            c.leaders.push(l);
        }
        c.set_variant_shape(v);
        // (a column with an infeasible label is not laid out: `Err` below); fan leaders keep
        // to leaders.max_length like distant ones
        c.feasible = !too_long;
        if c.feasible {
            ev.eval_usable(&mut c, v);
        }
        fresh.push((j, c));
    }
    fit(s, fresh)
}

/// The omitted items with the box around their candidates.
pub(super) fn omitted(s: &Solve) -> Vec<(usize, Rect)> {
    (0..s.model.items.len())
        .filter(|&h| s.state.placed[h].is_none())
        .filter_map(|h| {
            let boxes = s.by_item[h].iter().map(|&c| s.cands[c as usize].bbox());
            Some((h, boxes.reduce(|a, b| a.union(&b))?))
        })
        .collect()
}

/// Apply a column, unless it lets an omitted item become placeable once labels of strictly
/// lower key are removed (the removal test of the verification, spec §9.2), where it was
/// not before: the items watched are those of `omitted` with a candidate meeting a label the
/// column places or lifts. Returns whether the column stays.
pub(super) fn apply_unless_inverting(s: &mut Solve, plan: Plan, omitted: &[(usize, Rect)]) -> bool {
    let reach =
        s.state.leader_reach(&s.obs.dynamic) + s.state.margin_max() + 2.0 * crate::geom::EPS;
    let mut changed: Vec<Rect> = Vec::new();
    for (j, c) in &plan.cands {
        changed.push(c.bbox().inflate(reach));
        if let Some(p) = s.state.placed[*j] {
            changed.push(s.cands[p as usize].bbox().inflate(reach));
        }
    }
    let mut watch: Vec<usize> = (omitted.iter())
        .filter(|&&(h, around)| {
            changed.iter().any(|r| r.touches(&around))
                && !plan.cands.iter().any(|&(j, _)| j == h)
                && s.by_item[h].iter().any(|&c| {
                    let b = s.cands[c as usize].bbox();
                    changed.iter().any(|r| r.touches(&b))
                })
        })
        .map(|&(h, _)| s.pri.unit(h)[0]) // (a `keep_with` set once)
        .collect();
    watch.sort_unstable();
    watch.dedup();
    let holders = s.budget_holders();
    let mut buf = Vec::new();
    let before: Vec<bool> = watch
        .iter()
        .map(|&h| verify::inverted(s, h, &holders, &mut buf))
        .collect();
    let old: Vec<(usize, Option<u32>, Option<Reason>)> = plan
        .cands
        .iter()
        .map(|&(j, _)| (j, s.state.placed[j], s.reasons[j]))
        .collect();
    let base = s.cands.len();
    apply(s, plan);
    let holders = s.budget_holders();
    let inverts = watch
        .iter()
        .zip(&before)
        .any(|(&h, &b)| !b && verify::inverted(s, h, &holders, &mut buf));
    if !inverts {
        return true;
    }
    // undo: the members' labels as they were, the column's candidates gone
    for &(j, _, _) in &old {
        s.state.unplace(j, &s.cands);
        s.by_item[j].retain(|&c| (c as usize) < base);
    }
    s.cands.truncate(base);
    for &(j, c, r) in &old {
        if let Some(c) = c {
            s.state.place(j, c, &s.cands);
        }
        s.reasons[j] = r;
    }
    false
}

fn apply(s: &mut Solve, plan: Plan) {
    for &(j, _) in &plan.cands {
        if s.state.placed[j].is_some() {
            s.state.unplace(j, &s.cands);
        }
    }
    for (j, c) in plan.cands {
        let id = s.cands.len() as u32;
        s.cands.push(c);
        s.by_item[j].push(id);
        s.state.place(j, id, &s.cands);
        s.reasons[j] = None;
    }
}
