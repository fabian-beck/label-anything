//! Cancellation (spec §10.3a): a cancelled solve stops early but returns a valid result.
use label_anything_core::env::Env;
use label_anything_core::place;
use serde_json::{json, Value};
use std::cell::Cell;

/// Cancels after `after` polls and records progress reports.
#[derive(Default)]
struct CancelAfter {
    polls: Cell<usize>,
    after: usize,
    progress: Cell<usize>,
}

impl CancelAfter {
    fn new(after: usize) -> CancelAfter {
        CancelAfter {
            after,
            ..CancelAfter::default()
        }
    }
}

impl Env for CancelAfter {
    fn cancelled(&self) -> bool {
        self.polls.set(self.polls.get() + 1);
        self.polls.get() > self.after
    }
    fn progress(&self, _phase: &str, fraction: f64) {
        assert!((0.0..1.0).contains(&fraction));
        self.progress.set(self.progress.get() + 1);
    }
}

fn crowded(omission: &str) -> Value {
    let items: Vec<Value> = (0..300)
        .map(|i| {
            let (x, y) = (20.0 + (i % 20) as f64 * 18.0, 20.0 + (i / 20) as f64 * 14.0);
            json!({"id": format!("i{i}"), "anchor": {"type": "point", "x": x, "y": y},
                   "label": {"type": "text", "text": format!("Label {i}")}, "priority": (i % 5) as f64})
        })
        .collect();
    json!({"canvas": {"width": 400, "height": 260}, "items": items,
           "priority": {"omission": omission}, "solver": {"time_budget_ms": 10}})
}

#[test]
fn cancelled_solve_is_valid_and_reported() {
    for omission in ["strict", "prefix"] {
        let p = crowded(omission);
        let uncut = CancelAfter::new(usize::MAX);
        let full = place(&p, &uncut).unwrap();
        assert_eq!(full["stats"]["cancelled"], false);
        // the first and the last question, and some between
        let polls = uncut.polls.get();
        for after in [0, 1, 3, polls / 2, polls - 1] {
            let env = CancelAfter::new(after);
            let r = place(&p, &env).unwrap();
            let st = &r["stats"];
            assert_eq!(st["cancelled"], true, "{omission}, after {after}");
            assert_eq!(st["hard_violations"], 0, "{omission}, after {after}");
            assert!(env.progress.get() > 0);
            // items never reached are reported as budget_exhausted
            let placements = r["placements"].as_array().unwrap().iter();
            let exhausted = placements.filter(|q| q["reason"] == "budget_exhausted");
            if after == 0 {
                assert_eq!(st["placed"], 0);
                assert_eq!(exhausted.count(), 300);
            }
        }
    }
}

/// Neither the first look at the candidates nor the order of `prefix` keeps a cancelled
/// solve busy: the host is asked while it goes through the items.
#[test]
fn the_host_is_asked_throughout() {
    let mut p = crowded("prefix");
    p["solver"] = json!({"effort": "low"});
    let env = CancelAfter::new(usize::MAX);
    place(&p, &env).unwrap();
    // (at least every 64 items of the pass)
    assert!(env.polls.get() > 300 / 64 + 1, "{}", env.polls.get());
}
