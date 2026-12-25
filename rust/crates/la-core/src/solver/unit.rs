//! An omitted item or `keep_with` set takes its places from less important labels: the
//! priority repair (spec §10.3) and the removal test of a set (§9.2).

use super::{Reason, Solve};

/// Whether item `i` is omitted for want of a place, for itself or in its `keep_with` set.
pub fn lacks_place(s: &Solve, i: usize) -> bool {
    use Reason::{KeepWith, NoFeasibleCandidate, OmittedByPriority};
    // `None`: removed by the priority repair
    s.state.placed[i].is_none()
        && matches!(
            s.reasons[i],
            None | Some(OmittedByPriority | NoFeasibleCandidate | KeepWith)
        )
}

/// A changed item as it was: its candidate, its reason and its pin.
type Before = (usize, Option<u32>, Option<Reason>, bool);

/// Give the members of the omitted `unit` (an item, or a `keep_with` set) their places, one
/// after the other, and remove the labels in the way (see [`repair_choice`]). Returns the
/// changed items as they were, and the member that finds no place, if one does not. In a
/// `pinned` solve such a member first gets the places that no search gave it, and pinned
/// labels stay.
pub fn place_unit(
    s: &mut Solve,
    unit: &[usize],
    holders: &[u32],
    pinned: bool,
) -> (Vec<Before>, Option<usize>) {
    let mut before = Vec::new();
    let mut note = |s: &mut Solve, i: usize| {
        before.push((i, s.state.placed[i], s.reasons[i].take(), s.pinned[i]));
    };
    // a group label has the best key of its members but its own turn: it may yet remove
    // labels that outrank an item visited before it
    let settled = s.model.groups.is_empty();
    for &h in unit {
        let mut best = repair_choice(s, h, holders, pinned);
        if best.is_none() && pinned && !(settled && s.state.mark_covered(h, &s.cands)) {
            if settled {
                s.complete_free(h);
            } else {
                s.complete(h);
            }
            best = repair_choice(s, h, holders, pinned);
        }
        let Some((c, removed)) = best else {
            return (before, Some(h));
        };
        for j in removed {
            let j = j as usize;
            note(s, j);
            s.pinned[j] = false;
            s.state.unplace(j, &s.cands);
        }
        note(s, h);
        s.state.place(h, c, &s.cands);
    }
    (before, None)
}

/// Take back what [`place_unit`] changed.
pub fn restore(s: &mut Solve, before: Vec<Before>) {
    for &(i, ..) in &before {
        s.state.unplace(i, &s.cands);
    }
    for (i, placed, reason, pinned) in before {
        if let Some(c) = placed {
            s.state.place(i, c, &s.cands);
        }
        s.reasons[i] = reason;
        s.pinned[i] = pinned;
    }
}

/// The candidate that omitted item `h` takes in the priority repair and the labels it
/// removes: those of lower priority, each with its `keep_with` set, but in a `pinned` solve
/// none that is pinned; the fewest, then the smallest sum of their gains, then the lowest
/// cost. Where the budget is used up, the least important labels give their share to it
/// (`holders`: [`Solve::budget_holders`]).
fn repair_choice(
    s: &mut Solve,
    h: usize,
    holders: &[u32],
    pinned: bool,
) -> Option<(u32, Vec<u32>)> {
    let pri = s.pri;
    let key_h = pri.prio[h].key;
    let goes =
        |s: &Solve, j: u32| pri.prio[j as usize].key > key_h && !(pinned && s.holds(j as usize));
    // with the label at `k` go the others of its set
    let join_set = |confl: &mut Vec<u32>, k: usize| {
        for &m in pri.unit(&(confl[k] as usize)) {
            if !confl.contains(&(m as u32)) {
                confl.push(m as u32);
            }
        }
    };
    // ((removed labels, their gain, cost), candidate, removed)
    type Choice = ((usize, f64, f64), u32, Vec<u32>);
    let mut best: Option<Choice> = None;
    let mut confl = Vec::new();
    let mut below = s.budget_below(h, holders).to_vec();
    below.retain(|&j| s.state.placed[j as usize].is_some() && goes(s, j));
    for c in s.by_item[h].clone() {
        let cand = &s.cands[c as usize];
        if cand.evaluated && !cand.feasible {
            continue;
        }
        if s.state
            .first_conflict(cand, &s.cands, s.obs, h, |j| pri.prio[j].key <= key_h)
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
        if !confl.iter().all(|&j| goes(s, j)) {
            continue;
        }
        for k in 0..confl.len() {
            join_set(&mut confl, k);
        }
        for &j in &below {
            if s.budget_allows(confl.len()) {
                break;
            }
            if !confl.contains(&j) {
                confl.push(j);
                let k = confl.len() - 1;
                join_set(&mut confl, k);
            }
        }
        if !s.budget_allows(confl.len()) {
            continue;
        }
        let gain: f64 = confl.iter().map(|&j| pri.prio[j as usize].gain).sum();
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
