//! Data parallelism for independent per-element work (feature `parallel`, rayon): the maps
//! keep the element order, so results never depend on the number of threads or on how
//! the work is split. Where the pool has no threads (`la_raster::workers`), the calling
//! thread does the work.

/// `(0..n).map(f).collect()`, in parallel with the `parallel` feature from `least` elements
/// on: fewer are done sooner on the calling thread than the worker threads wake up.
pub fn map<T: Send>(n: usize, least: usize, f: impl Fn(usize) -> T + Sync + Send) -> Vec<T> {
    #[cfg(feature = "parallel")]
    if n >= least && la_raster::workers() {
        use rayon::prelude::*;
        return (0..n).into_par_iter().map(f).collect();
    }
    let _ = least;
    (0..n).map(f).collect()
}

/// The number of worker threads (1 without the `parallel` feature).
pub fn threads() -> usize {
    #[cfg(feature = "parallel")]
    if la_raster::workers() {
        return rayon::current_num_threads();
    }
    1
}

/// `f(k, chunk, scratch)` for the consecutive chunks of `len` elements of `data`, each
/// worker with scratch from `init`; in parallel with the `parallel` feature, as in [`map`]
/// from `least` elements of `data` on.
pub fn chunks_mut<T: Send, S>(
    data: &mut [T],
    len: usize,
    least: usize,
    init: impl Fn() -> S + Sync + Send,
    f: impl Fn(usize, &mut [T], &mut S) + Sync + Send,
) {
    let len = len.max(1);
    #[cfg(feature = "parallel")]
    if data.len() >= least && la_raster::workers() {
        use rayon::prelude::*;
        data.par_chunks_mut(len)
            .enumerate()
            .for_each_init(init, |s, (k, c)| f(k, c, s));
        return;
    }
    let _ = least;
    let mut s = init();
    for (k, c) in data.chunks_mut(len).enumerate() {
        f(k, c, &mut s);
    }
}
