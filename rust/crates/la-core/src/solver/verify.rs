//! Independent verification of the final placement (spec §10.3).

use super::state::pair_conflict;
use super::{Reason, Solve};
use crate::candidates::Cand;
use crate::geom::Rect;
use crate::leaders::leaders_cross;
use crate::math::cmp_f64;
use crate::model::opts::Omission;

/// The most candidates the search for the places of a `keep_with` set rejects (spec §10.3).
const SET_STEPS: usize = 10_000;

#[derive(Clone, Debug, Default)]
pub struct Verification {
    pub hard_violations: usize,
    pub leader_crossings: usize,
    pub priority_inversions: usize,
    /// Items removed by the repair step (should never happen).
    pub repaired: Vec<usize>,
}

/// Re-check all hard constraints exactly; repair (remove the lower-priority label of a
/// violating pair) and report.
pub fn verify(s: &mut Solve) -> Verification {
    let mut v = Verification::default();
    let n = s.model.items.len();
    // static feasibility
    for i in 0..n {
        let Some(c) = s.state.placed[i] else { continue };
        let cand = &s.cands[c as usize];
        if !cand.feasible {
            v.hard_violations += 1;
            v.repaired.push(i);
        }
    }
    for &i in &v.repaired {
        s.state.unplace(i, &s.cands);
        s.reasons[i] = Some(Reason::NoFeasibleCandidate);
    }
    // pairwise conflicts, lower priority loses
    let mut buf = Vec::new();
    loop {
        let mut worst: Option<usize> = None;
        for i in 0..n {
            let Some(c) = s.state.placed[i] else { continue };
            let cand = &s.cands[c as usize];
            s.state
                .conflicts(cand, &s.cands, &s.obs.dynamic, i, &mut buf);
            for &j in &buf {
                let j = j as usize;
                let lose = if s.pri.prio[i].rank > s.pri.prio[j].rank {
                    i
                } else {
                    j
                };
                worst = Some(
                    worst
                        .map(|w| {
                            if s.pri.prio[lose].rank > s.pri.prio[w].rank {
                                lose
                            } else {
                                w
                            }
                        })
                        .unwrap_or(lose),
                );
            }
        }
        match worst {
            Some(w) => {
                v.hard_violations += 1;
                v.repaired.push(w);
                s.state.unplace(w, &s.cands);
                s.reasons[w] = Some(Reason::OmittedByPriority);
            }
            None => break,
        }
    }
    // leader crossings (any policy): placed labels with leaders, and their boxes
    let led: Vec<(&Cand, Rect)> = s
        .state
        .placed
        .iter()
        .flatten()
        .map(|&c| &s.cands[c as usize])
        .filter(|c| !c.leaders.is_empty())
        .map(|c| (c, c.bbox()))
        .collect();
    for (a, &(ci, bi)) in led.iter().enumerate() {
        for &(cj, bj) in &led[a + 1..] {
            if !bi.touches(&bj) {
                continue;
            }
            if leaders_cross(ci, cj) {
                v.leader_crossings += 1;
            }
        }
    }
    v.priority_inversions = inversions(s);
    v
}

/// Count priority inversions (removal test for strict/weighted, prefix property for prefix).
pub fn inversions(s: &mut Solve) -> usize {
    let n = s.model.items.len();
    if s.model.omission == Omission::Prefix {
        // the labels after the first omitted item that ends the prefix (spec §9.2), a
        // `keep_with` set at its first member
        let end = s.prefix_end(0);
        let after = |&i: &usize| s.pri.prio[s.pri.unit(i)[0]].rank >= end;
        let placed = (0..n).filter(|&i| s.state.placed[i].is_some());
        return placed.filter(after).count();
    }
    let mut count = 0;
    let holders = s.budget_holders();
    let mut buf = Vec::new();
    for h in 0..n {
        // (a `keep_with` set once)
        if s.pri.unit(h)[0] == h && inverted(s, h, &holders, &mut buf) {
            count += 1;
        }
    }
    count
}

/// Whether item `h` is omitted (by priority, or without a feasible candidate) although only
/// labels of strictly lower key keep one of its usable candidates from it, by standing in
/// its way or by their share of the budget: the removal test of strict
/// omission (spec §9.2). A `keep_with` set is tested as a whole, by any of its members.
/// `holders`: [`Solve::budget_holders`].
pub fn inverted(s: &mut Solve, h: usize, holders: &[u32], buf: &mut Vec<u32>) -> bool {
    let unit = s.pri.unit(h);
    let set = unit.len() > 1;
    let open = |&m: &usize| {
        s.state.placed[m].is_none()
            && match s.reasons[m] {
                Some(Reason::OmittedByPriority) | Some(Reason::NoFeasibleCandidate) => true,
                Some(Reason::KeepWith) => set,
                _ => false,
            }
    };
    if !unit.iter().all(open) {
        return false;
    }
    if set {
        return set_places(s, unit, holders, |_, _| true).is_some_and(|(_, out)| !out.is_empty());
    }
    let below = s.budget_below(h, holders);
    for c in s.by_item[h].clone() {
        // placeable once the (strictly) lower-key labels in its way are removed
        if over_lower(s, h, c, buf)
            && (!buf.is_empty() || !s.budget_allows(0))
            && s.budget_allows(below.len())
        {
            return true;
        }
    }
    false
}

/// Whether nothing but labels of strictly lower key, put into `way`, keeps the omitted item
/// `h` from its candidate `c`.
pub fn over_lower(s: &mut Solve, h: usize, c: u32, way: &mut Vec<u32>) -> bool {
    let prio = &s.pri.prio;
    let key = prio[h].key;
    // cheap rejection first: a conflict with a higher- or equal-key label
    let cand = &s.cands[c as usize];
    if cand.evaluated && !cand.feasible
        || s.state
            .first_conflict(cand, &s.cands, s.obs, h, |j| prio[j].key <= key)
            .is_some()
    {
        return false;
    }
    s.ensure_eval(c);
    let cand = &s.cands[c as usize];
    if !cand.feasible {
        return false;
    }
    s.state.conflicts(cand, &s.cands, &s.obs.dynamic, h, way);
    way.iter().all(|&j| prio[j as usize].key > key)
}

/// Places for all members of the omitted `keep_with` set `set`, free of each other and of
/// every label but those of strictly lower key that `may_leave`, and the labels that leave
/// for them (spec §10.3): those in the way with their own sets, then with a budget the least
/// important ones (`holders`: [`Solve::budget_holders`]). Each member in turn takes its
/// cheapest place over the fewest labels, and the next one when it is in the way of a later
/// member that finds none.
pub fn set_places(
    s: &mut Solve,
    set: &[usize],
    holders: &[u32],
    may_leave: impl Fn(&Solve, usize) -> bool,
) -> Option<(Vec<u32>, Vec<u32>)> {
    let mut places: Vec<Vec<(u32, Vec<u32>)>> = Vec::new();
    let mut way = Vec::new();
    for &i in set {
        let mut own = Vec::new();
        for c in s.by_item[i].clone() {
            if over_lower(s, i, c, &mut way) && way.iter().all(|&j| may_leave(s, j as usize)) {
                own.push((c, way.clone()));
            }
        }
        if own.is_empty() {
            return None;
        }
        let cost = |c: u32| s.cands[c as usize].cost;
        crate::sort::sort_by(&mut own, |(a, wa), (b, wb)| {
            let by_labels = wa.len().cmp(&wb.len());
            by_labels.then(cmp_f64(cost(*a), cost(*b))).then(a.cmp(b))
        });
        places.push(own);
    }
    // depth first: `at[k]` is the place of the k-th member under trial, `met[k]` the members
    // before it that are in the way of its places
    let mut at = vec![0; set.len()];
    let mut met: Vec<Vec<usize>> = vec![Vec::new(); set.len()];
    let (mut k, mut steps) = (0, 0);
    while k < set.len() {
        if at[k] == places[k].len() {
            // back to the last of these, which the others are then in the way of as well
            let back = *met[k].iter().max()?;
            for q in std::mem::take(&mut met[k]) {
                if q != back && !met[back].contains(&q) {
                    met[back].push(q);
                }
            }
            k = back;
            at[k] += 1;
            continue;
        }
        let cand = |q: usize| &s.cands[places[q][at[q]].0 as usize];
        let meets = |&q: &usize| {
            let sp = s.state.spacing(set[q], set[k]);
            pair_conflict(cand(q), cand(k), &s.obs.dynamic, sp)
        };
        if let Some(q) = (0..k).find(meets) {
            if !met[k].contains(&q) {
                met[k].push(q);
            }
            at[k] += 1;
            steps += 1;
            if steps > SET_STEPS {
                s.gave_up = true;
                return None;
            }
        } else {
            k += 1;
            if k < set.len() {
                at[k] = 0;
                met[k].clear();
            }
        }
    }
    let mut out: Vec<u32> = Vec::new();
    for (own, &a) in places.iter().zip(&at) {
        for &j in &own[a].1 {
            if !out.contains(&j) {
                out.push(j);
            }
        }
    }
    s.add_partners(&mut out);
    // the budget must have room for the whole set
    let (placed, max) = (s.state.n_placed, s.model.max_labels);
    let fits = |out: &[u32]| max.is_none_or(|m| placed + set.len() <= m + out.len());
    for &j in s.budget_below(set[0], holders) {
        if fits(&out) {
            break;
        }
        if !out.contains(&j) && may_leave(s, j as usize) {
            out.push(j);
            s.add_partners(&mut out);
        }
    }
    let taken = places.iter().zip(&at).map(|(own, &a)| own[a].0).collect();
    fits(&out).then_some((taken, out))
}
