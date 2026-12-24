//! Small problems that ask for unbounded work: each once hung a solve or took the host's
//! memory. They must end, quickly, with a result or an error.
//! (TypeScript: ts/packages/core/test/hostile-inputs.test.ts.)

use label_anything_core::{env::BasicEnv, place};
use serde_json::{json, Value};
use std::time::Instant;

fn point(id: &str, x: f64, y: f64) -> Value {
    json!({"id": id, "anchor": {"type": "point", "x": x, "y": y}, "label": {"type": "text", "text": id}})
}

/// Solves within `secs` seconds (a normal solve of these takes milliseconds).
fn solve(problem: &Value, secs: u64) -> Result<Value, Vec<String>> {
    let t = Instant::now();
    let r =
        place(problem, &BasicEnv).map_err(|e| e.errors.iter().map(|i| i.code.clone()).collect());
    assert!(t.elapsed().as_secs() < secs, "took {:?}", t.elapsed());
    r
}

/// A country that reaches far beyond the view of a zoomed-in map.
#[test]
fn an_area_far_larger_than_the_canvas() {
    for side in [1e5, 1e7, 1e17] {
        let problem = json!({
            "canvas": {"width": 400, "height": 300},
            "items": [{"id": "country",
                       "anchor": {"type": "area", "polygon": [[0, 0], [side, 0], [side, side], [0, side]]},
                       "label": {"type": "text", "text": "Country"}}],
        });
        let r = solve(&problem, 20).expect("a valid problem");
        assert_eq!(r["placements"].as_array().unwrap().len(), 1);
    }
}

/// A band with one end far away ("open to the right", or the NODATA value of a raster).
#[test]
fn an_area_with_a_far_end() {
    for end in [1e14, 3.4e38, 1e200] {
        let problem = json!({
            "items": [{"id": "band",
                       "anchor": {"type": "area", "polygon": [[40, 40], [end, 40], [end, 180], [40, 180]]},
                       "label": {"type": "text", "text": "Band"}}],
        });
        let r = solve(&problem, 20).expect("a valid problem");
        assert_eq!(r["placements"].as_array().unwrap().len(), 1);
    }
}

/// A line to a coordinate whose square is not a number any more: every cost overflows.
#[test]
fn a_line_with_a_far_end() {
    let problem = json!({
        "items": [point("a", 100.0, 100.0), point("b", 104.0, 102.0)],
        "obstacles": {"vector": [{"class": "line", "polylines": [[[0, 50], [1e200, 60]]]}]},
    });
    let r = solve(&problem, 20).expect("a valid problem");
    assert_eq!(r["placements"].as_array().unwrap().len(), 2);
}

/// Coordinates and sizes in metres: as many labels as in kilometres, without an index of
/// millions of buckets.
#[test]
fn coordinates_in_metres() {
    let placed = |unit: f64| {
        let at = |k: usize, f: f64| (k as f64 * f).fract() * 600.0 * unit;
        let items: Vec<Value> = (0..200)
            .map(|k| point(&format!("Town {k}"), at(k, 0.618_034), at(k, 0.414_214)))
            .collect();
        let problem = json!({"defaults": {"font": {"size": 10.0 * unit}}, "items": items});
        solve(&problem, 20).expect("a valid problem")["stats"]["placed"].as_u64()
    };
    assert_eq!(placed(1000.0), placed(1.0));
}

/// A point far from the drawing, whose leaders would cross the region map.
#[test]
fn a_leader_from_far_away() {
    let problem = json!({
        "preset": "illustration",
        "canvas": {"width": 400, "height": 300},
        "items": [point("a", 100.0, -1e10), point("b", 200.0, 100.0)],
        "obstacles": {"vector": [{"region": "east", "rects": [[150, 0, 250, 300]]}]},
    });
    let r = solve(&problem, 20).expect("a valid problem");
    assert_eq!(r["placements"][1]["placed"], true);
}

/// `k` nearest neighbours of two points.
#[test]
fn more_neighbours_than_points() {
    for k in [1_000_000_000_000_000_000u64, 2_000_000_000_000_000_000] {
        let problem = json!({
            "canvas": {"width": 400, "height": 300},
            "items": [point("a", 100.0, 100.0), point("b", 104.0, 102.0)],
            "priority": {"terms": [{"builtin": "outlierness", "k": k}]},
        });
        assert_eq!(
            solve(&problem, 20).expect("a valid problem")["stats"]["placed"],
            2
        );
    }
}

/// Sizes beyond what a double holds: the costs of the fan pass are infinite.
#[test]
fn labels_too_large_for_numbers() {
    let problem = json!({
        "canvas": {"width": 400, "height": 300},
        "defaults": {"font": {"size": 1e160}},
        "items": [point("a", 100.0, 100.0), point("b", 104.0, 102.0)],
    });
    let _ = solve(&problem, 20);
}

/// Counts the format limits: an error, not a billion candidates.
#[test]
fn counts_beyond_their_limits() {
    for (section, key, value) in [
        ("defaults", "wrap", json!({"max_lines": 1e9})),
        ("defaults", "font", json!({"weight": 1e9})),
    ] {
        let mut problem = json!({
            "canvas": {"width": 400, "height": 300},
            "items": [point("a", 100.0, 100.0)],
        });
        problem[section] = json!({ key: value });
        assert_eq!(solve(&problem, 5).unwrap_err(), ["range"], "{key}");
    }
}
