//! Runs the `place` cases of `conformance/` (format: `conformance/README.md`) against the
//! native implementation, with an independent re-check of the hard guarantees the
//! runner can verify on its own (label overlaps, canvas bounds, leader crossings).
//! `validate` cases are run by `label-anything-core`'s own test; `text`, `expr`, `math`,
//! `raster` and `svg` cases by their crates.
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

fn conformance_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../conformance")
}

fn load(p: &Path) -> Value {
    serde_json::from_str(
        &std::fs::read_to_string(p).unwrap_or_else(|e| panic!("{}: {e}", p.display())),
    )
    .unwrap_or_else(|e| panic!("{}: {e}", p.display()))
}

fn placement<'a>(r: &'a Value, id: &str) -> Option<&'a Value> {
    r["placements"].as_array()?.iter().find(|p| p["id"] == id)
}

fn px(v: &Value, em: f64) -> f64 {
    match v {
        Value::Number(n) => n.as_f64().unwrap_or(0.0),
        Value::String(s) => {
            let s = s.trim();
            let (num, mul) = if let Some(n) = s.strip_suffix("px") {
                (n, 1.0)
            } else if let Some(n) = s.strip_suffix("pt") {
                (n, 4.0 / 3.0)
            } else if let Some(n) = s.strip_suffix("em") {
                (n, em)
            } else {
                (s, 1.0)
            };
            num.parse::<f64>().unwrap_or(0.0) * mul
        }
        _ => 0.0,
    }
}

struct BoxR {
    x0: f64,
    y0: f64,
    x1: f64,
    y1: f64,
}

/// The rotation of a placed label (degrees; 0: not turned).
fn rotation_of(p: &Value) -> f64 {
    p.get("rotation").and_then(|v| v.as_f64()).unwrap_or(0.0)
}

/// The corners of a placed label: its box, turned by its rotation about its center.
fn corners_of(p: &Value) -> Option<[(f64, f64); 4]> {
    let b = box_of(p)?;
    let (cx, cy) = ((b.x0 + b.x1) / 2.0, (b.y0 + b.y1) / 2.0);
    let (s, c) = rotation_of(p).to_radians().sin_cos();
    let t = |x: f64, y: f64| {
        (
            cx + (x - cx) * c - (y - cy) * s,
            cy + (x - cx) * s + (y - cy) * c,
        )
    };
    Some([t(b.x0, b.y0), t(b.x1, b.y0), t(b.x1, b.y1), t(b.x0, b.y1)])
}

/// The bounding box of a placed label (of its turned box).
fn bounds_of(p: &Value) -> Option<BoxR> {
    if rotation_of(p) == 0.0 {
        return box_of(p);
    }
    let q = corners_of(p)?;
    Some(BoxR {
        x0: q.iter().map(|v| v.0).fold(f64::INFINITY, f64::min),
        y0: q.iter().map(|v| v.1).fold(f64::INFINITY, f64::min),
        x1: q.iter().map(|v| v.0).fold(f64::NEG_INFINITY, f64::max),
        y1: q.iter().map(|v| v.1).fold(f64::NEG_INFINITY, f64::max),
    })
}

/// Whether two convex quadrilaterals overlap by more than `e` along every separating
/// axis of their sides.
fn quads_overlap(a: &[(f64, f64); 4], b: &[(f64, f64); 4], e: f64) -> bool {
    for q in [a, b] {
        for i in 0..4 {
            let (p0, p1) = (q[i], q[(i + 1) % 4]);
            let (nx, ny) = (p1.1 - p0.1, p0.0 - p1.0);
            let len = (nx * nx + ny * ny).sqrt();
            if len == 0.0 {
                continue;
            }
            let span = |r: &[(f64, f64); 4]| {
                r.iter()
                    .map(|v| (v.0 * nx + v.1 * ny) / len)
                    .fold((f64::INFINITY, f64::NEG_INFINITY), |m, d| {
                        (m.0.min(d), m.1.max(d))
                    })
            };
            let ((a0, a1), (b0, b1)) = (span(a), span(b));
            if a1 - b0 <= e || b1 - a0 <= e {
                return false;
            }
        }
    }
    true
}

fn box_of(p: &Value) -> Option<BoxR> {
    let b = p.get("box")?;
    let (x, y, w, h) = (
        b["x"].as_f64()?,
        b["y"].as_f64()?,
        b["w"].as_f64()?,
        b["h"].as_f64()?,
    );
    Some(BoxR {
        x0: x,
        y0: y,
        x1: x + w,
        y1: y + h,
    })
}

fn seg_cross(a: [f64; 2], b: [f64; 2], c: [f64; 2], d: [f64; 2]) -> bool {
    let o = |p: [f64; 2], q: [f64; 2], r: [f64; 2]| {
        (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])
    };
    let (d1, d2, d3, d4) = (o(c, d, a), o(c, d, b), o(a, b, c), o(a, b, d));
    ((d1 > 1e-9 && d2 < -1e-9) || (d1 < -1e-9 && d2 > 1e-9))
        && ((d3 > 1e-9 && d4 < -1e-9) || (d3 < -1e-9 && d4 > 1e-9))
}

type Segment = ([f64; 2], [f64; 2]);

/// The leader has an underline (baseline port) that starts at the leader's end, on a
/// side edge of the box, runs horizontally inside the box below its vertical middle.
fn underline_at_port(p: &Value) -> bool {
    let l = &p["leader"];
    let (Some(pts), Some(u)) = (l["points"].as_array(), l["underline"].as_array()) else {
        return false;
    };
    let xy = |q: &Value| Some((q[0].as_f64()?, q[1].as_f64()?));
    let (Some(end), Some(a), Some(b)) = (
        pts.last().and_then(xy),
        u.first().and_then(xy),
        u.get(1).and_then(xy),
    ) else {
        return false;
    };
    let bx = &p["box"];
    let (x, y, w, h) = (
        bx["x"].as_f64().unwrap_or(f64::NAN),
        bx["y"].as_f64().unwrap_or(f64::NAN),
        bx["w"].as_f64().unwrap_or(f64::NAN),
        bx["h"].as_f64().unwrap_or(f64::NAN),
    );
    let near = |s: f64, t: f64| (s - t).abs() <= 1e-6;
    near(end.0, a.0)
        && near(end.1, a.1)
        && near(a.1, b.1)
        && (near(a.0, x) || near(a.0, x + w))
        && a.1 > y + h * 0.5
        && a.1 < y + h
        && b.0 >= x - 1e-6
        && b.0 <= x + w + 1e-6
}

/// The number of points of every leader of placement `p`.
fn leader_point_counts(p: &Value) -> Vec<usize> {
    let mut ls: Vec<&Value> = Vec::new();
    if let Some(l) = p.get("leader").filter(|l| !l.is_null()) {
        ls.push(l);
    }
    if let Some(a) = p.get("leaders").and_then(|v| v.as_array()) {
        ls.extend(a.iter());
    }
    ls.iter()
        .map(|l| l["points"].as_array().map(|a| a.len()).unwrap_or(0))
        .collect()
}

fn leader_segments(p: &Value) -> Vec<Segment> {
    let mut out = Vec::new();
    let mut ls: Vec<&Value> = Vec::new();
    if let Some(l) = p.get("leader").filter(|l| !l.is_null()) {
        ls.push(l);
    }
    if let Some(a) = p.get("leaders").and_then(|v| v.as_array()) {
        ls.extend(a.iter());
    }
    for l in ls {
        let pts: Vec<[f64; 2]> = l["points"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|q| Some([q[0].as_f64()?, q[1].as_f64()?]))
            .collect();
        for w in pts.windows(2) {
            out.push((w[0], w[1]));
        }
    }
    out
}

/// The gap between the leader of placement `p` and its mark: `gap` px from the leader's start
/// toward the item's reference point.
fn way_back(p: &Value, gap: f64) -> Option<Segment> {
    let xy = |v: &Value| Some([v[0].as_f64()?, v[1].as_f64()?]);
    let (s, a) = (xy(&p["leader"]["points"][0])?, xy(&p["anchor"])?);
    let d = (a[0] - s[0]).hypot(a[1] - s[1]);
    let to = |k: usize| s[k] + (a[k] - s[k]) * gap / d;
    (d > 1e-9).then(|| (s, [to(0), to(1)]))
}

/// Check one case; returns the list of failed expectations.
fn check_place(name: &str, problem: &Value, exp: &Value) -> Vec<String> {
    let mut f = Vec::new();
    let r = match label_anything::place(problem) {
        Ok(r) => r,
        Err(e) => return vec![format!("place failed: {e}")],
    };
    let st = &r["stats"];
    let placements = r["placements"].as_array().cloned().unwrap_or_default();
    let placed: Vec<&Value> = placements.iter().filter(|p| p["placed"] == true).collect();
    let mut num = |key: &str, actual: &Value| {
        if let Some(e) = exp.get(key) {
            if e != actual {
                f.push(format!("{key}: expected {e}, got {actual}"));
            }
        }
    };
    num("hard_violations", &st["hard_violations"]);
    num("leader_crossings", &st["leader_crossings"]);
    num("priority_inversions", &st["priority_inversions"]);
    num("placed", &st["placed"]);
    let n_placed = placed.len() as u64;
    if let Some(m) = exp.get("placed_min").and_then(|v| v.as_u64()) {
        if n_placed < m {
            f.push(format!("placed_min: {n_placed} < {m}"));
        }
    }
    if let Some(m) = exp.get("placed_max").and_then(|v| v.as_u64()) {
        if n_placed > m {
            f.push(format!("placed_max: {n_placed} > {m}"));
        }
    }
    for (key, want) in [("placed_ids", true), ("unplaced_ids", false)] {
        for id in exp
            .get(key)
            .and_then(|v| v.as_array())
            .into_iter()
            .flatten()
        {
            let id = id.as_str().unwrap_or("");
            match placement(&r, id) {
                Some(p) if (p["placed"] == true) == want => {}
                Some(_) => f.push(format!("{key}: {id} has placed = {}", !want)),
                None => f.push(format!("{key}: no placement for {id}")),
            }
        }
    }
    for (key, field) in [
        ("reasons", "reason"),
        ("blocking", "blocking"),
        ("anchor_side", "anchor_side"),
        ("model", "model"),
    ] {
        if let Some(Value::Object(m)) = exp.get(key) {
            for (id, want) in m {
                let got = placement(&r, id)
                    .map(|p| p[field].clone())
                    .unwrap_or(Value::Null);
                if &got != want {
                    f.push(format!("{key}.{id}: expected {want}, got {got}"));
                }
            }
        }
    }
    if let Some(e) = exp.get("omission_order") {
        if &st["omission_order"] != e {
            f.push(format!(
                "omission_order: expected {e}, got {}",
                st["omission_order"]
            ));
        }
    }
    if let Some(Value::Object(m)) = exp.get("has_leader") {
        for (id, want) in m {
            let got = placement(&r, id)
                .map(|p| !leader_segments(p).is_empty())
                .unwrap_or(false);
            if Some(got) != want.as_bool() {
                f.push(format!("has_leader.{id}: expected {want}, got {got}"));
            }
        }
    }
    if let Some(Value::Object(m)) = exp.get("dot") {
        for (id, want) in m {
            let got = placement(&r, id).is_some_and(|p| p["dot"] == Value::Bool(true));
            if Some(got) != want.as_bool() {
                f.push(format!("dot.{id}: expected {want}, got {got}"));
            }
        }
    }
    if let Some(Value::Object(m)) = exp.get("rotation") {
        for (id, want) in m {
            let got = placement(&r, id).map(rotation_of);
            let want = want.as_f64().unwrap_or(f64::NAN);
            if !got.is_some_and(|g| (g - want).abs() <= 0.01) {
                f.push(format!("rotation.{id}: expected {want}, got {got:?}"));
            }
        }
    }
    if let Some(Value::Object(m)) = exp.get("baseline") {
        for (id, want) in m {
            let p = placement(&r, id).cloned().unwrap_or(Value::Null);
            let got = p["box"]["y"].as_f64().unwrap_or(f64::NAN)
                + p["text"]["baseline_offsets"][0]
                    .as_f64()
                    .unwrap_or(f64::NAN);
            let want = want.as_f64().unwrap_or(f64::NAN);
            if (got - want).abs() > 0.01 || got.is_nan() || want.is_nan() {
                f.push(format!("baseline.{id}: expected {want}, got {got}"));
            }
        }
    }
    if let Some(Value::Object(m)) = exp.get("stub") {
        for (id, want) in m {
            let got = placement(&r, id).is_some_and(|p| p["leader"]["stub"] == true);
            if Some(got) != want.as_bool() {
                f.push(format!("stub.{id}: expected {want}, got {got}"));
            }
        }
    }
    if let Some(max) = exp.get("max_bends").and_then(|v| v.as_u64()) {
        for p in r["placements"].as_array().into_iter().flatten() {
            for n in leader_point_counts(p) {
                if n > max as usize + 2 {
                    f.push(format!(
                        "max_bends: a leader of {} bends {} times",
                        p["id"],
                        n - 2
                    ));
                }
            }
        }
    }
    if let Some(Value::Object(m)) = exp.get("underline") {
        for (id, want) in m {
            let got = placement(&r, id).is_some_and(underline_at_port);
            if Some(got) != want.as_bool() {
                f.push(format!("underline.{id}: expected {want}, got {got}"));
            }
        }
    }
    if let Some(want) = exp.get("warnings") {
        let warnings = r["warnings"].as_array().into_iter().flatten();
        let got: Vec<Value> = warnings
            .map(|w| json!({"pointer": w["pointer"], "code": w["code"]}))
            .collect();
        if &json!(got) != want {
            f.push(format!("warnings: expected {want}, got {}", json!(got)));
        }
    }
    if let Some(Value::Object(m)) = exp.get("text_lines") {
        for (id, want) in m {
            let got = placement(&r, id)
                .map(|p| p["text"]["lines"].clone())
                .unwrap_or(Value::Null);
            if &got != want {
                f.push(format!("text_lines.{id}: expected {want}, got {got}"));
            }
        }
    }
    if let Some(Value::Object(m)) = exp.get("text_align") {
        // every line starts where the alignment puts it (spec §5.1): centered in the box, or
        // flush with the text block's left (`start`) or right (`end`) edge
        for (id, want) in m {
            let p = placement(&r, id).cloned().unwrap_or(Value::Null);
            let t = &p["text"];
            if &t["align"] != want {
                f.push(format!(
                    "text_align.{id}: expected {want}, got {}",
                    t["align"]
                ));
                continue;
            }
            let w = p["box"]["w"].as_f64().unwrap_or(f64::NAN);
            let pad = t["x_offset"].as_f64().unwrap_or(f64::NAN);
            let xs = t["x_offsets"].as_array().cloned().unwrap_or_default();
            let ws = t["line_widths"].as_array().cloned().unwrap_or_default();
            if xs.len() != ws.len() || xs.is_empty() {
                f.push(format!(
                    "text_align.{id}: {} x_offsets for {} lines",
                    xs.len(),
                    ws.len()
                ));
            }
            for (k, (x, lw)) in xs.iter().zip(&ws).enumerate() {
                let x = x.as_f64().unwrap_or(f64::NAN);
                let lw = lw.as_f64().unwrap_or(f64::NAN);
                let off = match want.as_str() {
                    Some("start") => x - pad,
                    Some("end") => x + lw - (w - pad),
                    _ => x + lw / 2.0 - w / 2.0,
                };
                if off.is_nan() || off.abs() > 1e-6 {
                    f.push(format!("text_align.{id}: line {k} is {off} px off"));
                }
            }
        }
    }
    if let Some(Value::Object(m)) = exp.get("font") {
        for (id, want) in m {
            let p = placement(&r, id).cloned().unwrap_or(Value::Null);
            if let Some(size) = want.get("size").and_then(|v| v.as_f64()) {
                let got = p["text"]["font_size"].as_f64().unwrap_or(f64::NAN);
                if (got - size).abs() > 1e-6 || got.is_nan() {
                    f.push(format!("font.{id}.size: expected {size}, got {got}"));
                }
            }
            for key in ["weight", "family", "style"] {
                let got = &p["text"][format!("font_{key}")];
                if let Some(w) = want.get(key).filter(|w| *w != got) {
                    f.push(format!("font.{id}.{key}: expected {w}, got {got}"));
                }
            }
            if let Some(c) = want.get("class") {
                let got = &p["priority"]["font_class"];
                if got != c {
                    f.push(format!("font.{id}.class: expected {c}, got {got}"));
                }
            }
        }
    }
    if let Some(Value::Object(m)) = exp.get("box") {
        for (id, want) in m {
            let tol = want.get("tol").and_then(|v| v.as_f64()).unwrap_or(0.01);
            let got = placement(&r, id)
                .and_then(|p| p.get("box"))
                .cloned()
                .unwrap_or(Value::Null);
            for k in ["x", "y", "w", "h"] {
                let (a, b) = (
                    got[k].as_f64().unwrap_or(f64::NAN),
                    want[k].as_f64().unwrap_or(f64::NAN),
                );
                if (a - b).abs() > tol || a.is_nan() || b.is_nan() {
                    f.push(format!("box.{id}.{k}: expected {b} ± {tol}, got {a}"));
                }
            }
        }
    }
    // independent re-check: no two placed rectangular labels overlap (turned labels: as
    // their turned boxes)
    let boxes: Vec<(String, BoxR)> = placed
        .iter()
        .filter_map(|p| Some((p["id"].as_str()?.to_string(), bounds_of(p)?)))
        .collect();
    let quads: Vec<Option<[(f64, f64); 4]>> = placed
        .iter()
        .filter(|p| p["id"].is_string() && box_of(p).is_some())
        .map(|p| (rotation_of(p) != 0.0).then(|| corners_of(p)).flatten())
        .collect();
    let labels_hard = problem
        .pointer("/avoid/label/labels")
        .map(|v| v == "hard")
        .unwrap_or(true);
    if labels_hard {
        for i in 0..boxes.len() {
            for j in i + 1..boxes.len() {
                let (a, b) = (&boxes[i].1, &boxes[j].1);
                let e = 1e-6;
                let quad = |k: usize| {
                    let r = &boxes[k].1;
                    quads[k].unwrap_or([(r.x0, r.y0), (r.x1, r.y0), (r.x1, r.y1), (r.x0, r.y1)])
                };
                let turned = quads[i].is_some() || quads[j].is_some();
                if a.x0 < b.x1 - e
                    && b.x0 < a.x1 - e
                    && a.y0 < b.y1 - e
                    && b.y0 < a.y1 - e
                    && (!turned || quads_overlap(&quad(i), &quad(j), e))
                {
                    f.push(format!("labels {} and {} overlap", boxes[i].0, boxes[j].0));
                }
            }
        }
    }
    let em = problem
        .pointer("/defaults/font/size")
        .and_then(|v| v.as_f64())
        .unwrap_or(12.0);
    // independent re-check: no two leaders cross, and none passes between another and its
    // mark (when crossings are hard, the default)
    let leaders_hard = problem
        .pointer("/avoid/leader/leaders")
        .map(|v| v == "hard")
        .unwrap_or(true);
    if leaders_hard {
        let segs: Vec<Vec<Segment>> = placed.iter().map(|p| leader_segments(p)).collect();
        let gap = problem.pointer("/leaders/anchor_gap");
        let gap = gap.map_or(1.5, |v| px(v, em));
        let back: Vec<Option<Segment>> = placed.iter().map(|p| way_back(p, gap)).collect();
        for i in 0..segs.len() {
            for j in i + 1..segs.len() {
                let cuts = |s: &[Segment], t: &[Segment]| {
                    let meets = |&(a, b): &Segment| t.iter().any(|&(c, d)| seg_cross(a, b, c, d));
                    s.iter().any(meets)
                };
                if cuts(&segs[i], &segs[j])
                    || cuts(&segs[i], back[j].as_slice())
                    || cuts(&segs[j], back[i].as_slice())
                {
                    f.push(format!(
                        "leaders of {} and {} cross",
                        placed[i]["id"], placed[j]["id"]
                    ));
                }
            }
        }
    }
    if exp.get("inside_canvas") == Some(&Value::Bool(true)) {
        if let Some(c) = problem.get("canvas") {
            let pad = c.get("padding").map(|v| px(v, em)).unwrap_or(0.0);
            let (w, h) = (
                c["width"].as_f64().unwrap_or(0.0),
                c["height"].as_f64().unwrap_or(0.0),
            );
            for (id, b) in &boxes {
                let e = 1e-6;
                if b.x0 < pad - e || b.y0 < pad - e || b.x1 > w - pad + e || b.y1 > h - pad + e {
                    f.push(format!(
                        "inside_canvas: {id} at [{}, {}, {}, {}]",
                        b.x0, b.y0, b.x1, b.y1
                    ));
                }
            }
        }
    }
    if exp.get("prefix") == Some(&Value::Bool(true)) {
        let mut ranked: Vec<(u64, bool)> = placements
            .iter()
            .filter(|p| p["reason"] != "grouped" && p["reason"] != "keep_with")
            .filter_map(|p| Some((p["priority"]["rank"].as_u64()?, p["placed"] == true)))
            .collect();
        ranked.sort();
        if let Some(cut) = ranked.iter().position(|x| !x.1) {
            if ranked[cut..].iter().any(|x| x.1) {
                f.push("prefix: a placed item follows an omitted one in priority order".into());
            }
        }
    }
    if let Some(gap) = exp.get("touch_gap_max").and_then(|v| v.as_f64()) {
        // point anchors with circle marks: adjacent labels touch the mark inflated by offset
        let offset = problem
            .pointer("/placement/offset")
            .map(|v| px(v, em))
            .unwrap_or_else(|| {
                px(
                    &la_core::options::default_of("placement.offset", "rust"),
                    em,
                )
            });
        for it in problem["items"].as_array().into_iter().flatten() {
            let id = it["id"].as_str().unwrap_or("");
            // (a label with a stub stands farther out)
            let Some(p) = placement(&r, id)
                .filter(|p| p["model"] == "adjacent" && p["leader"]["stub"] != true)
            else {
                continue;
            };
            let Some(b) = box_of(p) else { continue };
            let (ax, ay) = (
                it["anchor"]["x"].as_f64().unwrap_or(0.0),
                it["anchor"]["y"].as_f64().unwrap_or(0.0),
            );
            let mark = it["anchor"].get("mark").cloned().unwrap_or_else(|| {
                problem
                    .pointer("/defaults/mark")
                    .cloned()
                    .unwrap_or_else(|| la_core::options::default_of("defaults.mark", "rust"))
            });
            if mark["shape"] != "circle" {
                continue;
            }
            let rr = mark["r"].as_f64().unwrap_or(0.0);
            let dx = (b.x0 - ax).max(ax - b.x1).max(0.0);
            let dy = (b.y0 - ay).max(ay - b.y1).max(0.0);
            let d = (dx * dx + dy * dy).sqrt() - rr - offset;
            if d > gap + 1e-9 || d < -1e-6 {
                f.push(format!("touch_gap_max: {id} gap {d}"));
            }
        }
    }
    if exp.get("own_nearest") == Some(&Value::Bool(true)) {
        // circle marks: no other item's mark is nearer to a label without a distant leader
        // (adjacent or slider, with or without a stub) than its own mark, unless the label
        // hides it entirely (the mark of a less important item under the label)
        let default_mark = problem
            .pointer("/defaults/mark")
            .cloned()
            .unwrap_or_else(|| la_core::options::default_of("defaults.mark", "rust"));
        let circles: Vec<(String, f64, f64, f64)> = problem["items"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|it| {
                let mark = it["anchor"].get("mark").unwrap_or(&default_mark);
                (mark["shape"] == "circle").then(|| {
                    (
                        it["id"].as_str().unwrap_or("").to_string(),
                        it["anchor"]["x"].as_f64().unwrap_or(0.0),
                        it["anchor"]["y"].as_f64().unwrap_or(0.0),
                        mark["r"].as_f64().unwrap_or(0.0),
                    )
                })
            })
            .collect();
        for (id, ax, ay, ar) in &circles {
            let Some(p) = placement(&r, id).filter(|p| {
                (p["model"] == "adjacent" || p["model"] == "slider")
                    && (p["leader"].is_null() || p["leader"]["stub"] == true)
            }) else {
                continue;
            };
            let Some(b) = box_of(p) else { continue };
            let dist = |x: f64, y: f64, rr: f64| {
                let dx = (b.x0 - x).max(x - b.x1).max(0.0);
                let dy = (b.y0 - y).max(y - b.y1).max(0.0);
                (dx * dx + dy * dy).sqrt() - rr
            };
            let own = dist(*ax, *ay, *ar);
            for (jd, x, y, rr) in &circles {
                let hidden = x - rr >= b.x0 && x + rr <= b.x1 && y - rr >= b.y0 && y + rr <= b.y1;
                let d = dist(*x, *y, *rr);
                if jd != id && !hidden && d < own - 1e-6 {
                    f.push(format!(
                        "own_nearest: {id} is {d} from {jd}, {own} from its mark"
                    ));
                }
            }
        }
    }
    if exp.get("deterministic") == Some(&Value::Bool(true)) {
        let r2 = label_anything::place(problem).unwrap();
        if r["placements"] != r2["placements"] {
            f.push("deterministic: two runs differ".into());
        }
    }
    let _ = name;
    f
}

#[test]
fn place_cases() {
    let dir = conformance_dir().join("place");
    let mut entries: Vec<_> = std::fs::read_dir(&dir)
        .unwrap()
        .map(|e| e.unwrap().path())
        .collect();
    entries.sort();
    let mut failures = Vec::new();
    let mut n = 0;
    for path in entries
        .into_iter()
        .filter(|p| p.extension().map(|e| e == "json").unwrap_or(false))
    {
        let case = load(&path);
        assert_eq!(case["kind"], "place", "{}", path.display());
        let problem = match (case.get("problem"), case.get("problem_file")) {
            (Some(p), _) => p.clone(),
            (None, Some(f)) => load(&dir.join(f.as_str().unwrap())),
            _ => panic!("{}: no problem", path.display()),
        };
        let name = path.file_stem().unwrap().to_string_lossy().into_owned();
        let fails = check_place(&name, &problem, &case["expect"]);
        if !fails.is_empty() {
            failures.push(format!("{name}: {}", fails.join("; ")));
        }
        n += 1;
    }
    assert!(n >= 20, "only {n} place cases");
    assert!(
        failures.is_empty(),
        "{} of {n} place cases failed:\n{}",
        failures.len(),
        failures.join("\n")
    );
}
