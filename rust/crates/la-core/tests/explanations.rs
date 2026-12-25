//! What is in the way of an omitted label is worked out only on request
//! (`explanations` of `output.include`, spec §9.3, ADR priority/explanations).
use label_anything_core::env::BasicEnv;
use label_anything_core::place;
use serde_json::{json, Value};

fn placements(p: &Value) -> Vec<Value> {
    let r = place(p, &BasicEnv).unwrap();
    r["placements"].as_array().unwrap().clone()
}

/// A crowd of 40 points with the given `output` options.
fn crowd(output: Value) -> Vec<Value> {
    let items: Vec<_> = (0..40)
        .map(|k| {
            json!({"id": format!("p{k}"),
                   "anchor": {"type": "point", "x": 20 + 34 * (k % 8), "y": 20 + 22 * (k / 8)},
                   "label": {"type": "text", "text": format!("Point {k}")}, "priority": 40 - k})
        })
        .collect();
    let canvas = json!({"width": 280, "height": 130});
    placements(&json!({"canvas": canvas, "items": items, "output": output}))
}

#[test]
fn explanations_come_on_request() {
    let plain = crowd(json!({}));
    let placed = |id: &Value| plain.iter().any(|p| p["id"] == *id && p["placed"] == true);
    // (the debug overlay shows them)
    for output in [
        json!({"include": ["explanations"]}),
        json!({"debug_svg": true}),
    ] {
        let (mut by_labels, mut without_place) = (0, 0);
        for (p, mut q) in plain.iter().zip(crowd(output)) {
            if p["placed"] == false {
                let q = q.as_object_mut().unwrap();
                assert!(!q["blocking"].as_array().unwrap().is_empty(), "{q:?}");
                q.shift_remove("blocking");
                let blocked_by = q.shift_remove("blocked_by").unwrap();
                let blocked_by = blocked_by.as_array().unwrap();
                assert!(blocked_by.iter().all(placed), "{blocked_by:?}");
                if q["reason"] == "omitted_by_priority" {
                    assert!(!blocked_by.is_empty(), "{q:?}");
                    by_labels += 1;
                } else {
                    assert_eq!(q["reason"], "no_feasible_candidate");
                    assert!(blocked_by.is_empty(), "{q:?}");
                    without_place += 1;
                }
            }
            assert_eq!(*p, q);
        }
        assert!(
            by_labels > 5 && without_place > 5,
            "{by_labels} {without_place}"
        );
    }
}

/// Every place of a label too wide for the canvas lies under a more important label as well:
/// without explanations that label is reason enough, unless the local search looks at all
/// places of the omitted one.
#[test]
fn explanations_tell_labels_without_any_place() {
    let omitted = |effort: &str, output: Value| {
        let items = json!([
            {"id": "high", "anchor": {"type": "point", "x": 10, "y": 10}, "priority": 2,
             "label": {"type": "box", "width": 368, "height": 268}},
            {"id": "wide", "anchor": {"type": "point", "x": 388, "y": 288}, "priority": 1,
             "label": {"type": "box", "width": 400, "height": 14}, "placement": {"models": ["distant"]}}]);
        let p = json!({"canvas": {"width": 396, "height": 296}, "items": items,
                       "output": output, "solver": {"effort": effort}});
        placements(&p).remove(1)
    };
    assert_eq!(omitted("low", json!({}))["reason"], "omitted_by_priority");
    assert_eq!(
        omitted("medium", json!({}))["reason"],
        "no_feasible_candidate"
    );
    let explained = omitted("low", json!({"include": ["explanations"]}));
    assert_eq!(explained["reason"], "no_feasible_candidate");
    assert_eq!(explained["blocking"], json!(["canvas_edge"]));
    assert_eq!(explained["blocked_by"], json!([]));
}
