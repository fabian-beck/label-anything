//! Stable sorting with one copy of the standard library's sort in a WebAssembly module.
//!
//! A `slice::sort_by` call site with its own comparator closure gets its own copy of the
//! sort (about 8 KB in WebAssembly, where the copies were a sixth of the module's code),
//! and with the comparator as a trait object there is still one copy per element type
//! (16 of them, 95 KB). So WebAssembly builds sort the places of the elements, with the
//! one copy of the sort for numbers, and move the elements after it; a short slice is
//! sorted by insertion, without the list of places. Native builds call `slice::sort_by`
//! directly. All of them are stable sorts: the results are identical.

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

/// A slice of up to this many elements is sorted by insertion.
#[cfg(any(target_arch = "wasm32", test))]
const SHORT: usize = 16;

#[cfg(any(target_arch = "wasm32", test))]
#[inline(never)]
fn sort_dyn<T>(v: &mut [T], cmp: &mut dyn FnMut(&T, &T) -> Ordering) {
    if v.len() <= SHORT {
        for i in 1..v.len() {
            if cmp(&v[i - 1], &v[i]) != Ordering::Greater {
                continue;
            }
            // (after the last of the elements before it that are not greater)
            let (mut lo, mut hi) = (0, i - 1);
            while lo < hi {
                let mid = (lo + hi) / 2;
                if cmp(&v[mid], &v[i]) == Ordering::Greater {
                    hi = mid;
                } else {
                    lo = mid + 1;
                }
            }
            v[lo..=i].rotate_right(1);
        }
        return;
    }
    // the sorted order of the places, then each element to its place, cycle by cycle
    let mut order: Vec<u32> = (0..v.len() as u32).collect();
    sort_places(&mut order, &mut |a, b| cmp(&v[a as usize], &v[b as usize]));
    for i in 0..order.len() {
        let mut j = i;
        loop {
            let k = order[j] as usize;
            order[j] = j as u32;
            if k == i {
                break;
            }
            v.swap(j, k);
            j = k;
        }
    }
}

/// The one copy of the standard library's sort.
#[cfg(any(target_arch = "wasm32", test))]
#[inline(never)]
fn sort_places(order: &mut [u32], cmp: &mut dyn FnMut(u32, u32) -> Ordering) {
    order.sort_by(|&a, &b| cmp(a, b));
}

#[cfg(test)]
mod tests {
    use super::*;

    /// What WebAssembly builds run is the standard library's stable sort.
    #[test]
    fn sort_dyn_is_the_stable_sort() {
        // (a linear congruential sequence: lengths around SHORT and long ones, many ties)
        let mut x: u64 = 0x9E37_79B9_7F4A_7C15;
        let mut next = move || {
            x = x
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            (x >> 33) as u32
        };
        for n in (0..40).chain([63, 64, 65, 200, 1000]) {
            for keys in [1, 3, 7, 1_000_000] {
                let v: Vec<(u32, usize, String)> = (0..n)
                    .map(|i| (next() % keys, i, format!("e{i}")))
                    .collect();
                let mut want = v.clone();
                want.sort_by_key(|a| a.0);
                let mut got = v.clone();
                sort_dyn(&mut got, &mut |a, b| a.0.cmp(&b.0));
                assert_eq!(got, want, "{n} elements, {keys} keys");
            }
        }
    }
}
