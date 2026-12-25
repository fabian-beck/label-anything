//! What the priority repair (spec §10.3) and the removal test of the verification (§9.2) share:
//! the places that an omitted item or `keep_with` set can take from less important labels.

use super::state::pair_conflict;
use super::{Reason, Solve};
use crate::math::cmp_f64;

/// The most candidates the search for the places of a `keep_with` set rejects (spec §10.3).
const SET_STEPS: usize = 10_000;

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
