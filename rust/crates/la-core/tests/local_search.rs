//! The local search (ADR solver/search): it finds places that the placed labels blocked when
//! the candidates were made, takes no label's place beside its mark for a less important one,
//! and never makes a result worse than the greedy pass.
use label_anything_core::env::BasicEnv;
use label_anything_core::place;
use serde_json::{json, Value};

fn item(id: &str, x: f64, y: f64, priority: f64) -> Value {
    json!({"id": id, "anchor": {"type": "point", "x": x, "y": y}, "priority": priority,
           "label": {"type": "text", "text": id, "width": 38, "height": 10, "padding": 0}})
}

fn solve(p: &Value, strategy: &str) -> Value {
    let mut p = p.clone();
    p["solver"] = json!({"strategy": strategy});
    place(&p, &BasicEnv).unwrap()
}

/// A cluster of `n` points on a spiral around the middle of a small canvas.
fn cluster(n: usize) -> Value {
    let (mut x, mut y) = (1.0f64, 0.0f64);
    let items: Vec<Value> = (0..n)
        .map(|k| {
            // (a turn by about 137.5° each: no trigonometric function needed)
            (x, y) = (-0.7374 * x - 0.6755 * y, 0.6755 * x - 0.7374 * y);
            let r = 9.0 * (k as f64 + 0.5).sqrt();
            item(
                &format!("i{k}"),
                150.0 + r * x,
                110.0 + r * y,
                (n - k) as f64,
            )
        })
        .collect();
    json!({"version": "1", "canvas": {"width": 300, "height": 220}, "items": items})
}

fn placed(r: &Value) -> Vec<bool> {
    r["placements"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| p["placed"] == true)
        .collect()
}

#[test]
fn the_search_never_loses_a_more_important_label() {
    let mut gained = 0;
    for n in [12, 20, 28, 36, 44] {
        let p = cluster(n);
        let (greedy, local) = (solve(&p, "greedy"), solve(&p, "local"));
        assert_eq!(local["stats"]["hard_violations"], 0);
        assert_eq!(local["stats"]["priority_inversions"], 0);
        // the items are in the order of their importance: the first difference is a gain
        let (a, b) = (placed(&greedy), placed(&local));
        if let Some(k) = (0..n).find(|&k| a[k] != b[k]) {
            assert!(b[k], "n {n}: item {k} lost its label");
        }
        let count = |v: &[bool]| v.iter().filter(|&&x| x).count();
        assert!(count(&b) >= count(&a), "n {n}");
        gained += count(&b) - count(&a);
    }
    assert!(
        gained > 0,
        "the search placed no label the greedy pass left out"
    );
}

#[test]
fn the_search_is_deterministic_and_ignores_the_seed() {
    let mut p = cluster(36);
    let first = solve(&p, "local");
    p["solver"] = json!({"strategy": "local", "seed": 7});
    let other = place(&p, &BasicEnv).unwrap();
    assert_eq!(first["placements"], other["placements"]);
}

#[test]
fn the_steps_stay_within_their_cap() {
    let mut p = cluster(44);
    for cap in [0, 1, 500, 5000] {
        p["solver"] = json!({"strategy": "local", "max_iterations": cap});
        let r = place(&p, &BasicEnv).unwrap();
        assert!(r["stats"]["iterations"].as_u64().unwrap() <= cap);
        assert_eq!(r["stats"]["hard_violations"], 0);
        assert_eq!(r["stats"]["priority_inversions"], 0);
    }
}

#[test]
fn with_a_label_limit_more_important_items_come_first() {
    let mut gained = 0;
    for n in [20, 28, 36, 44] {
        let mut p = cluster(n);
        let most = placed(&solve(&p, "local")).iter().filter(|&&x| x).count();
        p["priority"] = json!({"budget": {"max_labels": most - 4}});
        let (greedy, local) = (solve(&p, "greedy"), solve(&p, "local"));
        assert_eq!(local["stats"]["placed"], most - 4);
        assert_eq!(local["stats"]["priority_inversions"], 0);
        let (a, b) = (placed(&greedy), placed(&local));
        if let Some(k) = (0..n).find(|&k| a[k] != b[k]) {
            assert!(b[k], "n {n}: item {k} lost its label");
            gained += 1;
        }
    }
    assert!(gained > 1, "the limit kept more important items out");
}
