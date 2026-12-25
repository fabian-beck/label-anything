//! End-to-end tests of the `label-anything` binary: exit codes, messages on stderr and the
//! files it reads and writes.

use serde_json::{json, Value};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

const BIN: &str = env!("CARGO_BIN_EXE_label-anything");

/// A fresh directory for one test, removed when dropped.
struct TempDir(PathBuf);

impl std::ops::Deref for TempDir {
    type Target = Path;
    fn deref(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn dir(name: &str) -> TempDir {
    let d = std::env::temp_dir().join(format!("la-cli-{}-{name}", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    TempDir(d)
}

/// Run the binary in `cwd` with `stdin`: (exit code, stdout, stderr).
fn run(cwd: &Path, args: &[&str], stdin: &str) -> (i32, String, String) {
    let mut child = Command::new(BIN)
        .args(args)
        .current_dir(cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    // fails when the program refuses its arguments, and ends, before it reads the input
    let _ = child.stdin.take().unwrap().write_all(stdin.as_bytes());
    let out = child.wait_with_output().unwrap();
    let text = |b: Vec<u8>| String::from_utf8(b).unwrap();
    (
        out.status.code().unwrap_or(-1),
        text(out.stdout),
        text(out.stderr),
    )
}

fn point(id: &str, x: f64, y: f64, text: &str) -> Value {
    json!({"id": id, "anchor": {"type": "point", "x": x, "y": y}, "label": {"type": "text", "text": text}})
}

fn write(d: &Path, name: &str, v: &Value) {
    std::fs::write(d.join(name), v.to_string()).unwrap();
}

#[test]
fn flags_on_sections_of_the_wrong_type_are_invalid_problems() {
    let d = dir("wrong-types");
    let cases = [
        (json!({"solver": "fast"}), "--time", "/solver [type]"),
        (json!({"output": true}), "--debug-svg", "/output [type]"),
        (
            json!({"obstacles": []}),
            "--background",
            "/obstacles [type]",
        ),
        (
            json!({"priority": {"budget": 3}}),
            "--max-labels",
            "/priority/budget [type]",
        ),
        (
            json!({"defaults": {"font": "Arial"}}),
            "--font-size",
            "/defaults/font [type]",
        ),
    ];
    for (mut p, flag, expected) in cases {
        p["items"] = json!([point("a", 10.0, 10.0, "A")]);
        write(&d, "p.json", &p);
        let value = match flag {
            "--debug-svg" => "out.svg",
            "--background" => "bg.svg",
            _ => "3",
        };
        let (code, out, err) = run(&d, &["place", "p.json", flag, value], "");
        assert_eq!(code, 1, "{flag}: {err}");
        assert!(out.is_empty() && err.contains(expected), "{flag}: {err}");
    }
}

#[test]
fn malformed_json_is_an_invalid_problem() {
    let d = dir("malformed");
    let (code, _, err) = run(&d, &["place", "-"], "{items: []}");
    assert_eq!(code, 1);
    assert!(err.starts_with("error   / [parse] invalid JSON"), "{err}");
}

#[test]
fn background_is_relative_to_the_working_directory() {
    let d = dir("background");
    std::fs::create_dir_all(d.join("sub")).unwrap();
    write(
        &d,
        "sub/p.json",
        &json!({"items": [point("a", 30.0, 30.0, "A")]}),
    );
    std::fs::write(
        d.join("bg.svg"),
        r#"<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect x="10" y="10" width="50" height="50"/></svg>"#,
    )
    .unwrap();
    let (code, out, err) = run(&d, &["place", "sub/p.json", "--background", "bg.svg"], "");
    assert_eq!(code, 0, "{err}");
    let r: Value = serde_json::from_str(&out).unwrap();
    assert_eq!(r["stats"]["grid"]["classes"], json!(["ink"]));
}

#[test]
fn canvas_flag_keeps_the_other_canvas_options() {
    let d = dir("canvas");
    let p = json!({"canvas": {"width": 100, "height": 100, "region": [0, 0, 300, 400]},
                   "items": [point("a", 295.0, 200.0, "Must stay left of x=300")]});
    write(&d, "p.json", &p);
    let (code, out, err) = run(&d, &["place", "p.json", "--canvas", "600x400"], "");
    assert_eq!(code, 0, "{err}");
    let r: Value = serde_json::from_str(&out).unwrap();
    let b = &r["placements"][0]["box"];
    assert!(
        b["x"].as_f64().unwrap() + b["w"].as_f64().unwrap() <= 300.0,
        "{b}"
    );
}

#[test]
fn place_prints_warnings_on_stderr() {
    let d = dir("warnings");
    let p = json!({"avoid": {"label": {"lnies": "hard"}}, "items": [point("a", 10.0, 10.0, "A")]});
    let (code, out, err) = run(&d, &["place", "-"], &p.to_string());
    assert_eq!(code, 0);
    assert_eq!(
        err,
        "warning /avoid/label/lnies [unknown_class] class 'lnies' is not produced by any obstacle source\n"
    );
    let r: Value = serde_json::from_str(&out).unwrap();
    assert_eq!(r["warnings"][0]["code"], "unknown_class");
}

#[test]
fn the_overlay_of_a_solve_goes_to_stdout() {
    let d = dir("debug-svg");
    let p = json!({"canvas": {"width": 80, "height": 60}, "items": [point("a", 40.0, 30.0, "A")]});
    let args = ["place", "-", "--debug-svg", "-", "-o", "r.json"];
    let (code, out, err) = run(&d, &args, &p.to_string());
    assert_eq!(code, 0, "{err}");
    assert!(out.starts_with("<svg"), "{out}");
    let r = std::fs::read_to_string(d.join("r.json")).unwrap();
    assert_eq!(r.parse::<Value>().unwrap()["debug_svg"], Value::Null);
    let (code, out, err) = run(&d, &args[..4], &p.to_string());
    assert_eq!((code, out.as_str()), (2, ""));
    assert!(err.contains("--debug-svg can go to stdout"), "{err}");
}

#[test]
fn render_checks_the_problem_and_the_result() {
    let d = dir("render");
    write(
        &d,
        "p.json",
        &json!({"canvas": {"width": 200, "height": 100}, "items": [point("a", 50.0, 50.0, "A")]}),
    );
    write(
        &d,
        "q.json",
        &json!({"items": [point("b", 50.0, 50.0, "B")]}),
    );
    write(
        &d,
        "bad.json",
        &json!({"items": [{"anchor": {"type": "point", "x": 1}}]}),
    );
    assert_eq!(run(&d, &["place", "p.json", "-o", "r.json"], "").0, 0);
    if cfg!(feature = "png") {
        assert_eq!(
            run(&d, &["render", "p.json", "r.json", "-o", "o.PNG"], "").0,
            0
        );
        assert!(std::fs::read(d.join("o.PNG"))
            .unwrap()
            .starts_with(b"\x89PNG"));
    }
    let (code, _, err) = run(&d, &["render", "bad.json", "r.json"], "");
    assert_eq!(code, 1);
    assert!(err.contains("/items/0/anchor/y [required]"), "{err}");
    let (code, out, err) = run(&d, &["render", "q.json", "r.json"], "");
    assert_eq!(code, 1);
    assert!(out.is_empty());
    assert_eq!(
        err,
        "label-anything: r.json is not a result of q.json: placement 0 is 'a', item 0 is 'b'\n"
    );
    write(&d, "r2.json", &json!({"version": "2", "placements": []}));
    let (code, _, err) = run(&d, &["render", "p.json", "r2.json"], "");
    assert_eq!(code, 1);
    assert_eq!(
        err,
        "label-anything: r2.json is not a result of p.json: its version must be \"1\", not \"2\"\n"
    );
}

#[test]
fn render_needs_the_svg_background_but_no_image() {
    let d = dir("render-background");
    let files = |obstacles: Value| json!({"canvas": {"width": 80, "height": 60}, "items": [], "obstacles": obstacles});
    write(&d, "svg.json", &files(json!({"svg": {"path": "gone.svg"}})));
    write(
        &d,
        "image.json",
        &files(json!({"raster": {"source": "gone.png"}})),
    );
    write(&d, "r.json", &json!({"version": "1", "placements": []}));
    let (code, _, err) = run(&d, &["render", "svg.json", "r.json", "-o", "o.svg"], "");
    assert_eq!(code, 2, "{err}");
    assert!(
        err.contains("/obstacles/svg/path") && err.contains("gone.svg"),
        "{err}"
    );
    assert!(!d.join("o.svg").exists());
    assert_eq!(run(&d, &["render", "image.json", "r.json"], "").0, 0);
}

#[test]
fn a_png_has_a_largest_size() {
    if !cfg!(feature = "png") {
        return;
    }
    let d = dir("png-size");
    let p = json!({"canvas": {"width": 40_000, "height": 30_000}, "items": []});
    write(&d, "p.json", &p);
    write(&d, "r.json", &json!({"version": "1", "placements": []}));
    let render = |output: &str| run(&d, &["render", "p.json", "r.json", "-o", output], "");
    let (code, _, err) = render("o.png");
    assert_eq!(code, 2, "{err}");
    assert!(
        err.contains("40000 x 30000") && err.contains(".svg"),
        "{err}"
    );
    assert_eq!(render("o.svg").0, 0);
}

#[test]
fn output_that_nobody_takes_ends_with_2() {
    let run = |stdout: Stdio, stderr: Stdio, problem: &[u8]| {
        let mut child = Command::new(BIN)
            .args(["validate", "--json", "-"])
            .stdin(Stdio::piped())
            .stdout(stdout)
            .stderr(stderr)
            .spawn()
            .unwrap();
        // the reader of a piped stdout goes before anything is written
        drop(child.stdout.take());
        child.stdin.take().unwrap().write_all(problem).unwrap();
        let out = child.wait_with_output().unwrap();
        (out.status.code(), String::from_utf8(out.stderr).unwrap())
    };
    let valid = br#"{"items": []}"#;
    let gone = run(Stdio::piped(), Stdio::piped(), valid);
    assert_eq!(gone, (Some(2), String::new()));
    let Ok(full) = std::fs::OpenOptions::new().write(true).open("/dev/full") else {
        return; // Linux only
    };
    let full = || Stdio::from(full.try_clone().unwrap());
    let (code, err) = run(full(), Stdio::piped(), valid);
    assert_eq!(code, Some(2));
    assert!(err.starts_with("label-anything: stdout: "), "{err}");
    // messages alone are no reason to fail
    assert_eq!(run(Stdio::null(), full(), b"{}").0, Some(1));
}

#[cfg(unix)]
#[test]
fn a_failed_write_leaves_no_part_of_the_file() {
    let d = dir("full-disk");
    let items: Vec<Value> = (0..5)
        .map(|k| point(&k.to_string(), 10.0 + 30.0 * k as f64, 50.0, "A"))
        .collect();
    let p = json!({"canvas": {"width": 200, "height": 100}, "items": items});
    write(&d, "p.json", &p);
    assert_eq!(run(&d, &["place", "p.json", "-o", "r.json"], "").0, 0);
    std::os::unix::fs::symlink("target.json", d.join("link.json")).unwrap();
    let mut commands = vec![
        "place p.json -o new.json",
        "place p.json -o link.json",
        "place p.json --debug-svg o.svg",
        "render p.json r.json -o o.svg",
    ];
    if cfg!(feature = "png") {
        commands.push("render p.json r.json -o o.png");
    }
    for command in commands {
        // no file grows beyond a block, as if the disk were full
        let script = format!("trap '' XFSZ; ulimit -f 1; exec '{BIN}' {command}");
        let out = Command::new("sh")
            .args(["-c", &script])
            .current_dir(&*d)
            .output()
            .unwrap();
        let err = String::from_utf8(out.stderr).unwrap();
        assert_eq!(out.status.code(), Some(2), "{command}: {err}");
        assert!(err.contains("too large"), "{command}: {err}");
    }
    let mut left: Vec<_> = std::fs::read_dir(&*d)
        .unwrap()
        .map(|f| f.unwrap().file_name().into_string().unwrap())
        .collect();
    left.sort();
    assert_eq!(left, ["link.json", "p.json", "r.json"]);
}

#[test]
fn csv_from_stdin_with_byte_order_mark() {
    let d = dir("csv");
    let csv = "\u{feff}name,x,y,pop\nA,10,10,5\n,20,20,7\nC,30,40,\n";
    let args = [
        "place",
        "--anchors",
        "-",
        "--labels-col",
        "name",
        "--priority-col",
        "pop",
    ];
    let (code, out, err) = run(&d, &args, csv);
    assert_eq!(code, 0, "{err}");
    let r: Value = serde_json::from_str(&out).unwrap();
    let ids: Vec<&str> = r["placements"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| p["id"].as_str().unwrap())
        .collect();
    assert_eq!(ids, ["0", "2"]); // the row without a label is an obstacle
    assert_eq!(r["stats"]["grid"]["classes"], json!(["points"]));
    for (csv, message) in [
        (
            "x,y,label,pop\n1,2,A,1\n3,NaN,B,1\n",
            "row 3, column 'y': 'NaN' is not a finite number",
        ),
        (
            "x,y,label,pop\n1e400,2,A,1\n",
            "row 2, column 'x': '1e400' is not a finite number",
        ),
        (
            "x,y,label,pop\n1,2,A,big\n",
            "row 2, column 'pop': 'big' is not a finite number",
        ),
        (
            "x,y,label,pop\n1,2,\"A,1\n3,4,B,1\n",
            "row 2: a quoted field is not closed, or text follows the closing quote",
        ),
        (
            "name,x,y,pop\n",
            "no column 'label' (columns: name, x, y, pop); choose one with --labels-col",
        ),
    ] {
        let (code, _, err) = run(
            &d,
            &["place", "--anchors", "-", "--priority-col", "pop"],
            csv,
        );
        assert_eq!(
            (code, err),
            (1, format!("label-anything: stdin: {message}\n"))
        );
    }
}

#[test]
fn json_with_byte_order_mark() {
    let d = dir("bom");
    let p = format!(
        "\u{feff}{}",
        json!({"items": [point("a", 10.0, 10.0, "A")]})
    );
    std::fs::write(d.join("p.json"), p).unwrap();
    assert_eq!(run(&d, &["validate", "p.json"], "").0, 0);
    assert_eq!(run(&d, &["place", "p.json"], "").0, 0);
}

#[test]
fn font_errors_point_at_the_font_file() {
    let d = dir("font");
    std::fs::write(d.join("notafont.ttf"), "not a font").unwrap();
    let p = json!({"defaults": {"font": {"file": "notafont.ttf"}}, "items": [point("a", 10.0, 10.0, "A")]});
    let (code, _, err) = run(&d, &["place", "-"], &p.to_string());
    assert_eq!(code, 2);
    assert_eq!(
        err,
        "label-anything: /defaults/font/file invalid_value: invalid font: not a TrueType/OpenType font\n"
    );
}

/// Upload stores and temporary files have names without an extension, all of characters
/// that base64 has too.
#[test]
fn a_background_without_an_extension_is_a_file() {
    let d = dir("no-extension");
    let png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
    let name = "078b8427-7930-4a4e-b6a5-1f0c";
    let p = |source: &str| {
        json!({
            "canvas": {"width": 40, "height": 40},
            "obstacles": {"raster": {"source": source}},
            "items": [point("a", 20.0, 20.0, "A")]
        })
        .to_string()
    };
    assert_eq!(run(&d, &["place", "-"], &p(png)).0, 0);
    let (code, _, err) = run(&d, &["place", "-"], &p(name));
    assert_eq!(code, 2, "{err}");
    assert!(err.contains("cannot read"), "{err}");
    let image = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../conformance/raster/images/g1.png"
    );
    std::fs::copy(image, d.join(name)).unwrap();
    assert_eq!(run(&d, &["place", "-"], &p(name)).0, 0);
}

#[test]
fn render_draws_the_labels_in_their_font() {
    if !cfg!(feature = "png") {
        return;
    }
    let d = dir("render-font");
    let font = concat!(env!("CARGO_MANIFEST_DIR"), "/assets/NotoSans-Bold.ttf");
    let p = json!({
        "canvas": {"width": 200, "height": 100},
        "defaults": {"font": {"file": font, "size": 20}},
        "items": [point("a", 100.0, 50.0, "Agfa")]
    });
    write(&d, "p.json", &p);
    assert_eq!(run(&d, &["place", "p.json", "-o", "r.json"], "").0, 0);
    let mut r: Value =
        serde_json::from_str(&std::fs::read_to_string(d.join("r.json")).unwrap()).unwrap();
    let text = &mut r["placements"][0]["text"];
    assert_eq!(text["font_family"], "user-font-0");
    text["font_family"] = json!("default");
    write(&d, "bundled.json", &r);
    let png = |result: &str| {
        let out = format!("{result}.png");
        assert_eq!(run(&d, &["render", "p.json", result, "-o", &out], "").0, 0);
        std::fs::read(d.join(out)).unwrap()
    };
    assert!(png("r.json") != png("bundled.json"));
}
