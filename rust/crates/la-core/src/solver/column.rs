//! What the column passes share (the boundary columns of spec §6.6, the fan columns of
//! spec §6.8): the test of a column, stacking, slot assignment and the work budget.

use super::Solve;
use crate::candidates::Cand;
use crate::cost::Evaluator;
use std::cmp::Reverse;

/// Label evaluations of a column pass (the boundary fill, the fan pass): at least this
/// many, or this many per item.
pub(super) const WORK_MIN: usize = 20_000;
pub(super) const WORK_PER_ITEM: usize = 20;

/// Why a column does not fit.
pub(super) enum Misfit {
    /// The first placed label in the way that may join the column.
    Joins(usize),
    /// Without one, the member that fails: one without a label that fails for a reason of its
    /// own, else one with a label, else one with another label in its way; of these the one of
    /// the lowest priority.
    Fails(usize),
    /// The column is too tall for its leaders.
    TooTall,
}

/// The labels of a column that fits, or why it does not.
///
/// (The functions that lay out and test a column take what differs between the passes as
/// trait objects: as generic functions they were in a WebAssembly module once for every
/// pass, 9 KB of it.)
pub(super) type Laid = Result<Vec<(usize, Cand)>, Misfit>;

/// Test the labels `fresh` of a column one after the other against everything else placed,
/// the members' own labels lifted meanwhile. Ends at a placed label in the way that may join
/// the column (`joins`): the column is laid out again with it. Evaluates all labels of a
/// column that fits, but only those that the answer depends on when it does not, as most
/// columns do.
pub(super) fn fit(
    s: &mut Solve,
    mut fresh: Vec<(usize, Cand)>,
    joins: &dyn Fn(&Solve, usize) -> bool,
) -> Laid {
    let saved: Vec<(usize, u32)> = fresh
        .iter()
        .filter_map(|&(j, _)| s.state.placed[j].map(|c| (j, c)))
        .collect();
    for &(j, _) in &saved {
        s.state.unplace(j, &s.cands);
    }
    let base = s.cands.len();
    let mut ev = Evaluator::new(s.model, s.obs, s.env);
    let mut usable = |s: &Solve, (j, c): &mut (usize, Cand)| {
        if c.feasible && !c.evaluated {
            ev.eval_usable(c, &s.variants[*j][c.variant as usize]);
        }
        c.feasible
    };
    let mut joining: Option<usize> = None;
    // the labels with nothing in their way, placed without knowing whether they are usable,
    // and those with something in their way
    let mut placed_now: Vec<usize> = Vec::new();
    let mut blocked = vec![false; fresh.len()];
    'column: for at in 0..fresh.len() {
        while fresh[at].1.feasible {
            let (j, c) = &fresh[at];
            let hit = (s.state).first_conflict(c, &s.cands, s.obs, *j, |_| true);
            let Some(k) = hit else {
                s.cands.push(c.clone());
                s.state.place(*j, s.cands.len() as u32 - 1, &s.cands);
                placed_now.push(at);
                break;
            };
            if let Some(p) = placed_now.iter().position(|&p| fresh[p].0 == k) {
                // a label of the column is in the way if it is usable
                if !usable(s, &mut fresh[placed_now[p]]) {
                    s.state.unplace(k, &s.cands);
                    placed_now.remove(p);
                    continue;
                }
            } else if joins(s, k) && usable(s, &mut fresh[at]) {
                joining = Some(k);
                break 'column;
            }
            blocked[at] = true;
            break;
        }
    }
    for &p in &placed_now {
        s.state.unplace(fresh[p].0, &s.cands);
    }
    s.cands.truncate(base);
    for &(j, c) in &saved {
        s.state.place(j, c, &s.cands);
    }
    if let Some(k) = joining {
        return Err(Misfit::Joins(k));
    }
    // the member that would leave the column first is tested first
    let mut order: Vec<usize> = (0..fresh.len()).collect();
    crate::sort::sort_by_key(&mut order, |&p| Reverse(s.pri.prio[fresh[p].0].rank));
    let (labeled, bare): (Vec<usize>, Vec<usize>) =
        (order.into_iter()).partition(|&p| s.state.placed[fresh[p].0].is_some());
    let fails = (bare.iter().find(|&&p| !usable(s, &mut fresh[p])))
        .or_else(|| {
            let mut of = labeled.iter();
            of.find(|&&p| blocked[p] || !usable(s, &mut fresh[p]))
        })
        .or_else(|| bare.iter().find(|&&p| blocked[p]));
    match fails {
        Some(&p) => Err(Misfit::Fails(fresh[p].0)),
        None => Ok(fresh),
    }
}

/// Lay out and test a column of `members` with `lay`: with their labels at full size and,
/// when that fails and the ladder shrank one, at their placed sizes. Counts as `work`.
pub(super) fn sized(
    s: &mut Solve,
    work: &mut usize,
    members: &[usize],
    lay: &dyn Fn(&mut Solve, bool) -> Laid,
) -> Laid {
    *work = work.saturating_sub(members.len());
    let laid = lay(s, true);
    if laid.is_ok() || !s.any_shrunk(members) {
        return laid;
    }
    *work = work.saturating_sub(members.len());
    lay(s, false)
}

/// Bounded isotonic stacking: positions `y_i` (sorted order) minimizing Σ (y_i − d_i)²
/// subject to `y_{i+1} − y_i ≥ g_i` and `lo ≤ y_0`, `y_{n−1} ≤ hi` (pool adjacent violators).
pub fn stack(desired: &[f64], gaps: &[f64], lo: f64, hi: f64) -> Vec<f64> {
    let n = desired.len();
    if n == 0 {
        return vec![];
    }
    let mut offs = vec![0.0; n];
    for i in 1..n {
        offs[i] = offs[i - 1] + gaps[i - 1];
    }
    let z: Vec<f64> = (0..n).map(|i| desired[i] - offs[i]).collect();
    // PAV on z with unit weights
    let mut blocks: Vec<(f64, usize)> = Vec::with_capacity(n); // (mean, count)
    for &v in &z {
        blocks.push((v, 1));
        while blocks.len() >= 2 {
            let (m2, c2) = blocks[blocks.len() - 1];
            let (m1, c1) = blocks[blocks.len() - 2];
            if m1 <= m2 {
                break;
            }
            blocks.pop();
            blocks.pop();
            let c = c1 + c2;
            blocks.push(((m1 * c1 as f64 + m2 * c2 as f64) / c as f64, c));
        }
    }
    let mut out = Vec::with_capacity(n);
    for (m, c) in blocks {
        for _ in 0..c {
            out.push(m);
        }
    }
    // constant bounds in z-space: z ≥ lo, z ≤ hi − offs[n−1]
    let zlo = lo;
    let zhi = hi - offs[n - 1];
    for (i, v) in out.iter_mut().enumerate() {
        let clamped = if zhi < zlo { zlo } else { v.clamp(zlo, zhi) };
        *v = clamped + offs[i];
    }
    out
}

/// Minimum-cost perfect assignment of rows to columns (square cost matrix), Hungarian
/// algorithm with potentials (O(n³)). Ties resolve deterministically by index. A matrix
/// with a row that has no finite cost left (infinite or NaN costs, from geometry beyond
/// what `f64` holds) has no such assignment: rows keep their columns (the identity).
pub fn hungarian(cost: &[Vec<f64>]) -> Vec<usize> {
    let n = cost.len();
    const NONE: usize = usize::MAX;
    let inf = f64::INFINITY;
    // the potentials, the row of every column, and the column before it on the path
    let (mut u, mut v) = (vec![0.0; n], vec![0.0; n]);
    let mut row_of = vec![NONE; n];
    let mut before = vec![NONE; n];
    // the least reduced cost of each column, and the potentials of the columns not reached
    // yet; −∞ keeps a reached one out
    let (mut slack, mut open) = (vec![inf; n], vec![0.0; n]);
    let mut reached: Vec<usize> = Vec::with_capacity(n);
    for i in 0..n {
        slack.fill(inf);
        open.copy_from_slice(&v);
        reached.clear();
        let (mut j, mut delta) = (NONE, 0.0);
        loop {
            let row = if j == NONE { i } else { row_of[j] };
            if row == NONE {
                break;
            }
            let ui = u[row];
            let (mut least, mut at) = (inf, 0);
            let columns = slack.iter_mut().zip(&mut before);
            for (k, (((s, b), &c), &vj)) in columns.zip(&cost[row]).zip(&open).enumerate() {
                // (lowered by the step before)
                let was = *s - delta;
                let cur = c - ui - vj;
                let less = cur < was;
                *s = if less { cur } else { was };
                *b = if less { j } else { *b };
                if *s < least {
                    (least, at) = (*s, k);
                }
            }
            if least == inf {
                // no free column at a finite cost: the search would never end
                return (0..n).collect();
            }
            (j, delta) = (at, least);
            u[i] += delta;
            for &r in &reached {
                u[row_of[r]] += delta;
                v[r] -= delta;
            }
            reached.push(j);
            slack[j] = inf;
            open[j] = -inf;
        }
        while before[j] != NONE {
            row_of[j] = row_of[before[j]];
            j = before[j];
        }
        row_of[j] = i;
    }
    let mut assign = vec![0usize; n];
    for (j, &i) in row_of.iter().enumerate() {
        assign[i] = j;
    }
    assign
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stacking_respects_gaps_and_bounds() {
        let y = stack(&[10.0, 11.0, 12.0], &[5.0, 5.0], 0.0, 100.0);
        assert!((y[1] - y[0] - 5.0).abs() < 1e-9 && (y[2] - y[1] - 5.0).abs() < 1e-9);
        assert!((y[1] - 11.0).abs() < 1e-9); // centered on the desired mean
        let y = stack(&[0.0, 1.0], &[10.0], 5.0, 100.0);
        assert!(y[0] >= 5.0 - 1e-9);
        let y = stack(&[10.0, 50.0], &[5.0], 0.0, 100.0);
        assert_eq!(y, vec![10.0, 50.0]);
    }

    #[test]
    fn hungarian_min_cost() {
        let c = vec![
            vec![4.0, 1.0, 3.0],
            vec![2.0, 0.0, 5.0],
            vec![3.0, 2.0, 2.0],
        ];
        let a = hungarian(&c);
        let total: f64 = a.iter().enumerate().map(|(i, &j)| c[i][j]).sum();
        assert_eq!(total, 5.0);
    }

    /// Costs that are not finite have no minimum: the assignment is the identity, and the
    /// search ends.
    #[test]
    fn hungarian_without_finite_costs() {
        let inf = f64::INFINITY;
        assert_eq!(hungarian(&[vec![inf, inf], vec![inf, inf]]), [0, 1]);
        assert_eq!(
            hungarian(&[vec![f64::NAN, f64::NAN], vec![1.0, 2.0]]),
            [0, 1]
        );
        assert_eq!(hungarian(&[vec![1.0, 2.0], vec![inf, inf]]), [0, 1]);
        // a row with one finite cost is still assigned
        assert_eq!(hungarian(&[vec![inf, 1.0], vec![1.0, inf]]), [1, 0]);
    }
}
