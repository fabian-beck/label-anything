//! Stable sorting with one copy of the standard library's sort in WebAssembly.
//!
//! A `slice::sort_by` call site with its own comparator closure gets its own copy of the
//! sort, and so does every element type (6–8 KB each, a sixth of the module's code), so
//! WebAssembly builds sort the elements' indices, with the comparator as a trait object,
//! and then move the elements. Native builds call `slice::sort_by` directly. Both sorts are
//! stable: the results are identical.
//!
//! A `BTreeMap` that is collected sorts its entries with such a copy too: the maps of the
//! core are filled with `insert`.

use std::cmp::Ordering;

/// `v.sort_by(cmp)` (stable).
#[inline]
pub fn sort_by<T, F: FnMut(&T, &T) -> Ordering>(v: &mut [T], mut cmp: F) {
    #[cfg(target_arch = "wasm32")]
    sort_dyn(v, &mut cmp);
    #[cfg(not(target_arch = "wasm32"))]
    v.sort_by(&mut cmp);
}

/// `v.sort_by_key(key)` (stable).
#[inline]
pub fn sort_by_key<T, K: Ord, F: FnMut(&T) -> K>(v: &mut [T], mut key: F) {
    sort_by(v, |a, b| key(a).cmp(&key(b)));
}

#[cfg(any(test, target_arch = "wasm32"))]
#[inline(never)]
fn sort_dyn<T>(v: &mut [T], cmp: &mut dyn FnMut(&T, &T) -> Ordering) {
    // short slices, the most frequent ones: insertion, without an allocation
    if v.len() <= 20 {
        for i in 1..v.len() {
            let mut k = i;
            while k > 0 && cmp(&v[k], &v[k - 1]) == Ordering::Less {
                v.swap(k, k - 1);
                k -= 1;
            }
        }
        return;
    }
    let mut from = sorted_indices(v.len(), &mut |a, b| cmp(&v[a], &v[b]));
    // the element for place `k` is at `from[k]`: move along the cycles
    for start in 0..v.len() {
        let mut k = start;
        loop {
            let next = std::mem::replace(&mut from[k], k);
            if next == start || next == k {
                break;
            }
            v.swap(k, next);
            k = next;
        }
    }
}

/// The indices `0..n` in the order of `cmp`.
#[cfg(any(test, target_arch = "wasm32"))]
#[inline(never)]
fn sorted_indices(n: usize, cmp: &mut dyn FnMut(usize, usize) -> Ordering) -> Vec<usize> {
    let mut order: Vec<usize> = (0..n).collect();
    order.sort_by(|&a, &b| cmp(a, b));
    order
}

#[cfg(test)]
mod tests {
    use super::sort_dyn;

    #[test]
    fn the_sort_of_webassembly_builds_is_the_stable_sort() {
        let mut seed = 7u32;
        let mut next = |n: u32| {
            seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            (seed >> 16) % n
        };
        for n in (0..70).chain([500, 3000]) {
            for keys in [1, 3, 50, 60_000] {
                let v: Vec<(u32, String)> = (0..n).map(|i| (next(keys), i.to_string())).collect();
                let (mut a, mut b) = (v.clone(), v);
                a.sort_by_key(|p| p.0);
                sort_dyn(&mut b, &mut |p, q| p.0.cmp(&q.0));
                assert_eq!(a, b, "{n} elements, {keys} keys");
            }
        }
    }
}
