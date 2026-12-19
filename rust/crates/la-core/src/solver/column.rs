//! What the column passes share (the boundary columns of spec §6.6, the fan columns of
//! spec §6.8): stacking, slot assignment and the work budget.

/// Label evaluations of a column pass (the boundary fill, the fan pass): at least this
/// many, or this many per item.
pub(super) const WORK_MIN: usize = 20_000;
pub(super) const WORK_PER_ITEM: usize = 20;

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
    if n == 0 {
        return vec![];
    }
    let inf = f64::INFINITY;
    let mut u = vec![0.0; n + 1];
    let mut v = vec![0.0; n + 1];
    let mut p = vec![0usize; n + 1];
    let mut way = vec![0usize; n + 1];
    for i in 1..=n {
        p[0] = i;
        let mut j0 = 0usize;
        let mut minv = vec![inf; n + 1];
        let mut used = vec![false; n + 1];
        loop {
            used[j0] = true;
            let i0 = p[j0];
            let mut delta = inf;
            let mut j1 = 0usize;
            for j in 1..=n {
                if !used[j] {
                    let cur = cost[i0 - 1][j - 1] - u[i0] - v[j];
                    if cur < minv[j] {
                        minv[j] = cur;
                        way[j] = j0;
                    }
                    if minv[j] < delta {
                        delta = minv[j];
                        j1 = j;
                    }
                }
            }
            if j1 == 0 {
                // no free column at a finite cost: the search below would never end
                return (0..n).collect();
            }
            for j in 0..=n {
                if used[j] {
                    u[p[j]] += delta;
                    v[j] -= delta;
                } else {
                    minv[j] -= delta;
                }
            }
            j0 = j1;
            if p[j0] == 0 {
                break;
            }
        }
        loop {
            let j1 = way[j0];
            p[j0] = p[j1];
            j0 = j1;
            if j0 == 0 {
                break;
            }
        }
    }
    let mut assign = vec![0usize; n];
    for j in 1..=n {
        if p[j] > 0 {
            assign[p[j] - 1] = j - 1;
        }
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
