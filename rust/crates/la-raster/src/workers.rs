//! Whether rayon's global thread pool can be used (feature `parallel`).

use std::error::Error;
use std::sync::OnceLock;

/// Whether parallel work may run on rayon's global pool. Without it, callers do the work on
/// their own thread, with the same results.
///
/// Two processes have no pool: one that could not start its threads (a limit on their
/// number, or WebAssembly), and one forked from a process that has used the pool. The latter
/// inherits the memory of the pool but none of its threads, and would wait for them for ever.
#[doc(hidden)]
pub fn workers() -> bool {
    /// The process whose threads the pool has (`None`: they could not be started).
    static POOL: OnceLock<Option<u32>> = OnceLock::new();
    let owner = POOL.get_or_init(|| match rayon::ThreadPoolBuilder::new().build_global() {
        Ok(()) => Some(process()),
        // no source: the host has started the pool already
        Err(e) => e.source().is_none().then(process),
    });
    *owner == Some(process())
}

/// The process id (WebAssembly has none, and asking for it panics).
fn process() -> u32 {
    if cfg!(target_family = "wasm") {
        0
    } else {
        std::process::id()
    }
}
