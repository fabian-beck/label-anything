//! Fan labels (spec §6.8): the labels of a crowd of items stacked in a column beside the
//! crowd, with fanning leaders.
//!
//! After the search, items (in priority order: with `placement.fan` = `auto` those left
//! without a label, with `always` every item) seed crowds: the items whose anchors lie
//! within one label height vertically and one em horizontally (between the marks) of a
//! crowd member, gathered breadth first, nearest first. For each side the seed's positions
//! allow (right, left), a column takes the crowd's members without a label (`always`: and
//! those labeled on that side): ordered by anchor height, stacked around it like boundary
//! labels, at a distance from the crowd that keeps the leaders at most 45° steep (as far
//! as the canvas allows). A placed member takes its label's text at full size when the
//! ladder shrank it, unless only the shrunk size fits. A placed label in its way whose item
//! stands in the crowd's strip joins the column; a placed member that cannot move into it
//! keeps its label; a member without a label that fails leaves it (lowest priority first).
//! The column is applied when it places more labels (`always`: at least as many, in a
//! column of two or more), within the label budget (`priority.budget`), and unless it
//! inverts priorities: an omitted item that would become placeable once less important
//! labels were removed. When all labels are placed, the columns of a side that stand in a
//! row, close together beside the same marks, are laid out as one, so that their labels
//! share a line, and a column takes in the labels with a leader that stand in a row with it
//! ([`row_pass`]).
//!
//! Fan leaders are built like boundary leaders (straight, or per the `orthogonal`, `elbow`
//! style) and keep to `leaders.max_length`; the `angles` style, whose leaders run along the
//! allowed rays, has no fans.
//! Items that may not get leaders (neither their models nor the ladder have `distant` or
//! `boundary`), items kept with another, area anchors and grouped items stay out.

use super::column::{fit, sized, stack, Misfit, WORK_MIN, WORK_PER_ITEM};
use super::{verify, Reason, Solve};
use crate::boundary::{boundary_leader, slot_area};
use crate::candidates::{Cand, Kind, Side};
use crate::geom::{Rect, P};
use crate::math::maxf;
use crate::model::opts::{FanMode, LeaderStyle, Models, Omission, Pos, Step};

/// Largest crowd a seed gathers, and most labels a column takes in.
pub const MAX_CROWD: usize = 24;
pub const MAX_COLUMN: usize = 40;
/// Horizontal run of a leader per pixel of vertical rise (at most 45° steep), and the
/// least run in em.
pub const RUN_PER_RISE: f64 = 1.0;
pub const MIN_RUN_EM: f64 = 1.5;
/// Columns of one side stand in a row when they are at most this many label heights apart.
pub const ROW_GAP: f64 = 3.0;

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
        if crowd.len() < 2 {
            continue;
        }
        let positions = &model.items[seed].positions;
        let allows = |ps: &[Pos]| ps.iter().any(|p| positions.contains(p));
        let mut sides: Vec<bool> = Vec::new();
        if allows(&[Pos::Right, Pos::TopRight, Pos::BottomRight]) {
            sides.push(true);
        }
        if allows(&[Pos::Left, Pos::TopLeft, Pos::BottomLeft]) {
            sides.push(false);
        }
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

/// A column as the pass left it: the line of its labels' near sides, its members, the strip
/// of their marks, the extent of its labels, the tallest of them and the largest type.
struct Column {
    x: f64,
    members: Vec<usize>,
    strip: (f64, f64),
    ys: (f64, f64),
    h: f64,
    em: f64,
    /// The row it stands in: the first column of that row.
    row: usize,
}

impl Column {
    /// The columns of the fan labels on a side or, each a column of its own (`alone`), the
    /// labels with a leader there that may join one: of the items that take part in fans.
    fn of_side(s: &Solve, right: bool, alone: bool) -> Vec<Column> {
        let mut cols: Vec<Column> = Vec::new();
        for (i, it) in s.model.items.iter().enumerate() {
            let Some(c) = s.state.placed[i] else { continue };
            let c = &s.cands[c as usize];
            let of_kind = if alone {
                c.kind == Kind::Distant
                    && c.leaders.len() == 1
                    && c.turn.is_none()
                    && s.pri.set_of[i].is_none()
                    && !it.extended()
                    && s.model.group_rep(i).is_none()
            } else {
                c.kind == Kind::Fan
            };
            if !of_kind || (c.rect.center().x >= it.anchor.x) != right {
                continue;
            }
            let x = if right { c.rect.x0 } else { c.rect.x1 };
            let known = cols.iter().position(|k| !alone && k.x == x);
            let at = known.unwrap_or_else(|| {
                cols.push(Column {
                    x,
                    members: Vec::new(),
                    strip: (f64::INFINITY, f64::NEG_INFINITY),
                    ys: (f64::INFINITY, f64::NEG_INFINITY),
                    h: 0.0,
                    em: 0.0,
                    row: cols.len(),
                });
                cols.len() - 1
            });
            let (k, b) = (&mut cols[at], it.shape.bbox());
            k.members.push(i);
            k.strip = (k.strip.0.min(b.x0), k.strip.1.max(b.x1));
            k.ys = (k.ys.0.min(c.rect.y0), k.ys.1.max(c.rect.y1));
            k.h = k.h.max(c.rect.h());
            k.em = k.em.max(it.em());
        }
        cols
    }

    /// Whether the two stand in a row: close to each other, beside the same marks.
    fn beside(&self, q: &Column) -> bool {
        let em = self.em.max(q.em);
        let gap = maxf(q.ys.0 - self.ys.1, self.ys.0 - q.ys.1);
        gap <= ROW_GAP * self.h.max(q.h)
            && self.strip.1 >= q.strip.0 - em
            && self.strip.0 <= q.strip.1 + em
    }
}

/// The columns of one side that stand in a row become one column, on one line (spec §6.8):
/// crowd after crowd gets a column as far out as its own leaders need, and a row of them
/// has a ragged edge. So has a column with the labels that found a place with a leader
/// beside it: it takes them in. A pass of its own after the search and the other columns,
/// so that it moves labels and costs none.
pub fn row_pass(s: &mut Solve) {
    if s.cancelled || s.time_guard_hit {
        return;
    }
    let Some(area) = slot_area(s.model, s.obs) else {
        return;
    };
    let mut work = WORK_MIN.max(WORK_PER_ITEM * s.model.items.len());
    for right in [true, false] {
        let mut cols = Column::of_side(s, right, false);
        // (so do two columns that stand in a row with a third)
        for a in 0..cols.len() {
            for b in a + 1..cols.len() {
                if cols[a].row != cols[b].row && cols[a].beside(&cols[b]) {
                    let (from, to) = (cols[a].row.max(cols[b].row), cols[a].row.min(cols[b].row));
                    for k in cols.iter_mut().filter(|k| k.row == from) {
                        k.row = to;
                    }
                }
            }
        }
        for row in 0..cols.len() {
            let of_row = || cols.iter().filter(|k| k.row == row);
            if of_row().count() < 2 {
                continue;
            }
            let members: Vec<usize> = of_row().flat_map(|k| k.members.iter().copied()).collect();
            if members.len() > MAX_COLUMN {
                continue;
            }
            if work == 0 || s.poll_cancel() {
                return;
            }
            let laid = sized(s, &mut work, &members, |s, full| {
                layout(s, &area, &members, right, full, |_, _| false)
            });
            if let Ok(cands) = laid {
                let cost = cands.iter().map(|(_, c)| c.cost).sum();
                let added = Vec::new();
                apply_unless_inverting(s, Plan { cands, added, cost }, &omitted(s));
            }
        }
        // a column takes in the labels with a leader that stand in a row with it, or with
        // one of them; one that fails in it stays where it is
        let mut alone = Column::of_side(s, right, true);
        for col in Column::of_side(s, right, false) {
            let mut out: Vec<usize> = Vec::new();
            loop {
                let mut row: Vec<&Column> = vec![&col];
                let mut rest: Vec<&Column> = (alone.iter())
                    .filter(|l| !out.contains(&l.members[0]))
                    .collect();
                while let Some(at) = rest.iter().position(|l| row.iter().any(|k| k.beside(l))) {
                    row.push(rest.remove(at));
                }
                let members: Vec<usize> =
                    row.iter().flat_map(|k| k.members.iter().copied()).collect();
                if row.len() < 2 || members.len() > MAX_COLUMN {
                    break;
                }
                if work == 0 || s.poll_cancel() {
                    return;
                }
                let laid = sized(s, &mut work, &members, |s, full| {
                    layout(s, &area, &members, right, full, |_, _| false)
                });
                match laid {
                    Ok(cands) => {
                        let cost = cands.iter().map(|(_, c)| c.cost).sum();
                        let added = Vec::new();
                        if apply_unless_inverting(s, Plan { cands, added, cost }, &omitted(s)) {
                            alone.retain(|l| !members.contains(&l.members[0]));
                        }
                        break;
                    }
                    Err(Misfit::Fails(k)) if !col.members.contains(&k) => out.push(k),
                    Err(_) => break,
                }
            }
        }
    }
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
    let on_side = |s: &Solve, j: usize| match s.state.placed[j] {
        None => true,
        Some(c) => {
            let c = &s.cands[c as usize];
            c.kind != Kind::Internal && (c.rect.center().x >= items[j].anchor.x) == right
        }
    };
    // a member without a label that cannot take even the slot level with its anchor, for
    // a reason of its own (no placed label in its way), cannot take any: it stays out
    let mut members: Vec<usize> = Vec::new();
    for &j in crowd {
        // a label of the fallback search stands where nothing nearer was free: its item
        // takes part like one without a label
        if s.state.placed[j].is_some() && !fallback_label(s, j) {
            if pass.always && on_side(s, j) {
                members.push(j);
            }
            continue;
        }
        pass.work = pass.work.saturating_sub(1);
        match layout(s, area, &[j], right, true, |_, _| true) {
            Ok(_) | Err(Misfit::Joins(_)) => members.push(j),
            Err(Misfit::Fails(_)) => {}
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
        let joins = |s: &Solve, k: usize| {
            !pass.excluded[k]
                && !fixed.contains(&k)
                && !members.contains(&k)
                && s.state.placed[k].is_some()
                && on_side(s, k)
                && {
                    let b = items[k].shape.bbox();
                    b.x1 >= sx0 - em && b.x0 <= sx1 + em
                }
        };
        let laid = sized(s, &mut pass.work, &members, |s, full| {
            layout(s, area, &members, right, full, joins)
        });
        match laid {
            // a placed label in the way joins the column
            Err(Misfit::Joins(k)) => members.push(k),
            // a member that fails leaves it; if it has a label, it keeps that
            Err(Misfit::Fails(k)) => {
                members.retain(|&j| j != k);
                if s.state.placed[k].is_some() {
                    fixed.push(k);
                }
            }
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
/// everything else placed (see [`fit`]).
fn layout(
    s: &mut Solve,
    area: &Rect,
    members: &[usize],
    right: bool,
    full: bool,
    joins: impl Fn(&Solve, usize) -> bool,
) -> Result<Vec<(usize, Cand)>, Misfit> {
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
    // the column stands beyond the members' marks, as far as the steepest leader needs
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
    let rise = desired
        .iter()
        .zip(&ys)
        .fold(0.0, |m: f64, (d, y)| m.max((d - y).abs()));
    let room = if right {
        area.x1 - edge - wmax
    } else {
        edge - wmax - area.x0
    };
    let run = (RUN_PER_RISE * rise)
        .min(room)
        .max(MIN_RUN_EM * items[order[0]].em());
    let x = if right { edge + run } else { edge - run };
    let mut fresh: Vec<(usize, Cand)> = Vec::with_capacity(order.len());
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
            c.leaders = vec![l];
        }
        c.set_variant_shape(v);
        // fan leaders keep to leaders.max_length like distant ones
        c.feasible = !too_long;
        fresh.push((j, c));
    }
    fit(s, fresh, joins)
}

/// The omitted items (but those in `keep_with` sets) with the box around their candidates.
pub(super) fn omitted(s: &Solve) -> Vec<(usize, Rect)> {
    (0..s.model.items.len())
        .filter(|&h| s.state.placed[h].is_none() && s.pri.set_of[h].is_none())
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
    let keys: Vec<usize> = s.pri.prio.iter().map(|p| p.key).collect();
    let reach =
        s.state.leader_reach(&s.obs.dynamic) + s.state.margin_max() + 2.0 * crate::geom::EPS;
    let mut changed: Vec<Rect> = Vec::new();
    for (j, c) in &plan.cands {
        changed.push(c.bbox().inflate(reach));
        if let Some(p) = s.state.placed[*j] {
            changed.push(s.cands[p as usize].bbox().inflate(reach));
        }
    }
    let watch: Vec<usize> = (omitted.iter())
        .filter(|&&(h, around)| {
            changed.iter().any(|r| r.touches(&around))
                && !plan.cands.iter().any(|&(j, _)| j == h)
                && s.by_item[h].iter().any(|&c| {
                    let b = s.cands[c as usize].bbox();
                    changed.iter().any(|r| r.touches(&b))
                })
        })
        .map(|&(h, _)| h)
        .collect();
    let holders = s.budget_holders();
    let mut buf = Vec::new();
    let before: Vec<bool> = watch
        .iter()
        .map(|&h| verify::inverted(s, h, &keys, &holders, &mut buf))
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
        .any(|(&h, &b)| !b && verify::inverted(s, h, &keys, &holders, &mut buf));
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
