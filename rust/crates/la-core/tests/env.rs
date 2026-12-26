//! What a host's environment has to implement, and what it may answer.
use label_anything_core::env::{Env, FontSpec, RgbaImage, TextMetrics};
use label_anything_core::geom::Rect;
use label_anything_core::place;
use serde_json::{json, Value};

/// Two points at one place, with room for the label of one of them: the problem prefers `a`.
fn problem() -> Value {
    let item = |id: &str, size: f64| {
        json!({"id": id, "anchor": {"type": "point", "x": 30, "y": 30}, "attrs": {"size": size},
               "label": {"type": "text", "text": "Alpha"}})
    };
    json!({"canvas": {"width": 60, "height": 38}, "items": [item("a", 2.0), item("b", 1.0)],
           "priority": {"terms": [{"attr": "size"}]}})
}

fn placed(env: &dyn Env) -> Vec<String> {
    let r = place(&problem(), env).unwrap();
    let placements = r["placements"].as_array().unwrap().iter();
    placements
        .filter(|p| p["placed"] == true)
        .map(|p| p["id"].as_str().unwrap().to_string())
        .collect()
}

#[test]
fn priority_is_all_a_host_needs_for_its_own_order() {
    /// The score of `b`, if the host has one.
    struct Host(Option<f64>);
    impl Env for Host {
        fn priority(&self, item: &Value, index: usize) -> Option<(Option<i64>, f64)> {
            assert_eq!(item["id"], ["a", "b"][index]);
            self.0.filter(|_| index == 1).map(|score| (None, score))
        }
    }
    assert_eq!(placed(&Host(Some(5.0))), ["b"]);
    // without any score of the host, the terms of the problem apply
    assert_eq!(placed(&Host(None)), ["a"]);
}

/// Answers every question with NaN.
struct NoNumbers {
    measure: bool,
    priority: bool,
    cost: bool,
}
impl Env for NoNumbers {
    fn measure(&self, _: &str, _: &FontSpec) -> Option<TextMetrics> {
        self.measure.then_some(TextMetrics {
            width: f64::NAN,
            ascent: 8.0,
            descent: 2.0,
        })
    }
    fn priority(&self, _: &Value, _: usize) -> Option<(Option<i64>, f64)> {
        self.priority.then_some((None, f64::NAN))
    }
    fn has_cost_callback(&self) -> bool {
        self.cost
    }
    fn extra_cost(&self, _: &str, _: &Rect, _: bool) -> f64 {
        f64::NAN
    }
}
const NONE: NoNumbers = NoNumbers {
    measure: false,
    priority: false,
    cost: false,
};

#[test]
#[should_panic(expected = "Env::measure: TextMetrics { width: NaN")]
fn a_width_that_is_no_number_is_named() {
    placed(&NoNumbers {
        measure: true,
        ..NONE
    });
}

#[test]
#[should_panic(expected = "Env::priority: NaN for item \"a\"")]
fn a_score_that_is_no_number_is_named() {
    placed(&NoNumbers {
        priority: true,
        ..NONE
    });
}

#[test]
#[should_panic(expected = "Env::extra_cost: NaN for item")]
fn a_cost_that_is_no_number_is_named() {
    placed(&NoNumbers { cost: true, ..NONE });
}

#[test]
fn costs_are_asked_for_only_on_request() {
    assert_eq!(placed(&NONE), ["a"]);
}

#[test]
fn the_pixels_of_a_host_have_the_class_of_an_image() {
    struct Host;
    impl Env for Host {
        fn raster_override(&self) -> Option<RgbaImage> {
            Some(RgbaImage {
                width: 60,
                height: 38,
                data: vec![255; 60 * 38 * 4],
            })
        }
    }
    let warnings = |class: &str| {
        let mut problem = problem();
        problem["avoid"] = json!({"label": {class: "hard"}});
        let r = place(&problem, &Host).unwrap();
        r["warnings"].as_array().map_or(0, Vec::len)
    };
    assert_eq!((warnings("ink"), warnings("points")), (0, 1));
}
