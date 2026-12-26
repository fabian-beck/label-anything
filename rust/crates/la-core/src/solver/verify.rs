//! Independent verification of the final placement (spec §10.3).

use super::unit::{lacks_place, place_unit, restore};
use super::{Reason, Solve};
use crate::candidates::Cand;
use crate::geom::Rect;
use crate::leaders::leaders_cross;
use crate::model::opts::Omission;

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
    let pri = s.pri;
    if s.model.omission == Omission::Prefix {
        // the labels after the first omitted item that ends the prefix (spec §9.2); a
        // `keep_with` set stands where its first member does
        let end = s.prefix_end(0);
        return pri.order[end..]
            .iter()
            .filter(|&i| s.state.placed[*i].is_some() && pri.prio[pri.unit(i)[0]].rank >= end)
            .count();
    }
    let keys: Vec<usize> = pri.prio.iter().map(|p| p.key).collect();
    let mut count = 0;
    let holders = s.budget_holders();
    let mut buf = Vec::new();
    for (h, set) in pri.set_of.iter().enumerate() {
        if set.is_none() && inverted(s, h, &keys, &holders, None, &mut buf) {
            count += 1;
        }
    }
    // a `keep_with` set as a whole: whether the priority repair would give it places
    for set in &pri.sets {
        if !set.iter().all(|&i| lacks_place(s, i)) {
            continue;
        }
        let (before, failed) = place_unit(s, set, &holders, false);
        if failed.is_none() && before.len() > set.len() {
            count += 1;
        }
        restore(s, before);
    }
    count
}

/// Whether item `h` is omitted (by priority, or without a feasible candidate) although only
/// labels of strictly lower key keep one of its usable candidates from it, by standing in
/// its way or by their share of the budget: the removal test of strict
/// omission (spec §9.2). `holders`: [`Solve::budget_holders`]. With `only`, the test
/// is made over these of its candidates.
pub fn inverted(
    s: &mut Solve,
    h: usize,
    keys: &[usize],
    holders: &[u32],
    only: Option<&[u32]>,
    buf: &mut Vec<u32>,
) -> bool {
    if s.state.placed[h].is_some() {
        return false;
    }
    match s.reasons[h] {
        Some(Reason::OmittedByPriority) | Some(Reason::NoFeasibleCandidate) => {}
        _ => return false,
    }
    let key_h = keys[h];
    let below = s.budget_below(h, holders);
    let ids = only.map_or_else(|| s.by_item[h].clone(), <[u32]>::to_vec);
    for c in ids {
        // cheap rejection first: a conflict with a higher- or equal-key label
        let cand = &s.cands[c as usize];
        if cand.evaluated && !cand.feasible {
            continue;
        }
        if s.state
            .first_conflict(cand, &s.cands, s.obs, h, |j| keys[j] <= key_h)
            .is_some()
        {
            continue;
        }
        s.ensure_eval(c);
        let cand = &s.cands[c as usize];
        if !cand.feasible {
            continue;
        }
        s.state.conflicts(cand, &s.cands, &s.obs.dynamic, h, buf);
        // placeable once the (strictly) lower-key labels in its way are removed
        if buf.iter().all(|&j| keys[j as usize] > key_h)
            && (!buf.is_empty() || !s.budget_allows(0))
            && s.budget_allows(below.len())
        {
            return true;
        }
    }
    false
}
