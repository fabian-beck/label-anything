//! The debug overlay of an existing result: what it needs of the problem, and its errors.

use label_anything::{place, render_svg, NativeEnv, PlaceError};
use serde_json::{json, Value};

fn problem() -> Value {
    json!({
        "canvas": {"width": 80, "height": 60},
        "items": [{"id": "a", "anchor": {"type": "point", "x": 40, "y": 30}, "label": {"type": "text", "text": "A"}}]
    })
}

fn overlay(problem: &Value) -> Result<String, PlaceError> {
    let mut result = place(&self::problem()).unwrap();
    result["stats"]["runtime_ms"] = json!(0);
    render_svg(problem, &result, &NativeEnv::new())
}

#[test]
fn it_needs_no_images() {
    let mut p = problem();
    let plain = overlay(&p).unwrap();
    // the pixels came from the host; the files are gone
    for raster in [
        json!({"source": "host"}),
        json!([{"source": "a.png"}, {"source": "b.png"}]),
    ] {
        p["obstacles"] = json!({ "raster": raster });
        assert_eq!(overlay(&p).unwrap(), plain);
    }
    // without a canvas, the size of the first one is the canvas
    p.as_object_mut().unwrap().remove("canvas");
    assert_eq!(
        overlay(&p).unwrap_err().errors[0].pointer,
        "/obstacles/raster/0/source"
    );
    p["obstacles"]["raster"][0] =
        json!({"rgba": {"width": 160, "height": 120, "data": ""}, "scale": 2});
    assert_eq!(overlay(&p).unwrap(), plain);
}

#[test]
fn its_errors_are_those_of_place() {
    for (key, value) in [
        ("obstacles", json!({"svg": {"path": "missing.svg"}})),
        ("obstacles", json!({"svg": {"source": "no svg"}})),
        ("items", json!([{"anchor": {"type": "point", "x": 40}}])),
    ] {
        let mut p = problem();
        p[key] = value;
        let expected = place(&p).unwrap_err().to_string();
        assert_eq!(overlay(&p).unwrap_err().to_string(), expected);
    }
}

#[test]
fn it_reads_no_result_of_another_format_version() {
    let mut result = place(&problem()).unwrap();
    for version in [json!("2"), Value::Null] {
        result["version"] = version;
        let e = render_svg(&problem(), &result, &NativeEnv::new()).unwrap_err();
        assert_eq!(e.errors[0].pointer, "/version");
        assert_eq!(e.errors[0].code, "const");
    }
}
