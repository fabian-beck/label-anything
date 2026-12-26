//! Building the result JSON (spec §11, `result.v1.json`).

use crate::candidates::{Block, Cand, Kind, Leader};
use crate::cost::{Breakdown, Evaluator};
use crate::labels::{texts, TextLayout, Variant};
use crate::model::{FontSel, LabelSpec};
use crate::solver::verify::Verification;
use crate::solver::Solve;
use serde_json::{json, Map, Value};

fn pt(p: crate::geom::P) -> Value {
    json!([p.x, p.y])
}

/// Add a member to an object (not inlined, like what only some results have: a browser
/// compiles all of [`build`] before the first labels, and an insertion is much code).
#[inline(never)]
fn put(m: &mut Map<String, Value>, k: &str, v: Value) {
    m.insert(k.to_string(), v);
}

/// An object with these members (as `json!`, in one allocation of the right size).
fn object(members: &mut [(&str, Value)]) -> Value {
    let mut m = Map::with_capacity(members.len());
    for (k, v) in members {
        put(&mut m, k, v.take());
    }
    Value::Object(m)
}

fn box_json(r: &crate::geom::Rect) -> Value {
    object(&mut [
        ("x", json!(r.x0)),
        ("y", json!(r.y0)),
        ("w", json!(r.w())),
        ("h", json!(r.h())),
    ])
}

fn leader_json(l: &Leader, s: &Solve) -> Value {
    let mut m = Map::new();
    put(
        &mut m,
        "points",
        Value::Array(l.pts.iter().map(|p| pt(*p)).collect()),
    );
    put(&mut m, "style", json!(l.style.name()));
    put(&mut m, "port", pt(l.port));
    if let Some((a, b)) = l.underline {
        put(&mut m, "underline", json!([[a.x, a.y], [b.x, b.y]]));
    }
    if let Some(c) = l.curve {
        put(
            &mut m,
            "curve",
            json!([[c[0].x, c[0].y], [c[1].x, c[1].y], [c[2].x, c[2].y]]),
        );
    }
    if let Some(mem) = l.member {
        put(&mut m, "member", json!(s.model.items[mem as usize].id));
    }
    if l.stub {
        put(&mut m, "stub", json!(true));
    }
    Value::Object(m)
}

fn text_json(t: &TextLayout, font: &FontSel) -> Value {
    let mut text = object(&mut [
        ("lines", json!(t.lines)),
        ("used", json!(t.used)),
        ("truncated", json!(t.truncated)),
        ("baseline_offsets", json!(t.baselines)),
        ("line_widths", json!(t.widths)),
        ("x_offset", json!(t.x_offset)),
        ("x_offsets", json!(t.x_offsets)),
        ("align", json!(t.align.name())),
        ("font_size", json!(t.font_size)),
        ("font_family", json!(font.family)),
        ("font_weight", json!(font.weight)),
        ("scale", json!(t.scale)),
    ]);
    if font.italic {
        text["font_style"] = json!("italic");
    }
    text
}

fn parts_json(v: &Variant, c: &Cand, label: &LabelSpec) -> Value {
    let mut specs = texts(label).into_iter();
    Value::Array(
        v.parts
            .iter()
            .map(|p| {
                let r = p.rect.translate(crate::geom::P::new(c.rect.x0, c.rect.y0));
                let mut m = Map::new();
                put(&mut m, "type", json!(p.kind.name()));
                put(&mut m, "box", box_json(&r));
                if let Some(t) = &p.text {
                    let spec = specs.next().expect("a text part of the label");
                    let mut tj = text_json(t, &spec.font);
                    // the offsets are relative to the label box; report them relative to the part
                    if let Some(o) = tj.as_object_mut() {
                        let rel =
                            |v: &[f64], from: f64| v.iter().map(|x| json!(x - from)).collect();
                        put(o, "baseline_offsets", rel(&t.baselines, p.rect.y0));
                        put(o, "x_offset", json!(0.0));
                        put(o, "x_offsets", rel(&t.x_offsets, p.rect.x0));
                    }
                    put(&mut m, "text", tj);
                }
                Value::Object(m)
            })
            .collect(),
    )
}

fn block_name(s: &Solve, b: Block) -> String {
    match b {
        Block::Edge => "canvas_edge".into(),
        Block::Items => "items".into(),
        Block::Labels => "labels".into(),
        Block::Leaders => "leaders".into(),
        Block::Regions => "regions".into(),
        Block::Class(k) => s.obs.classes[k as usize].name.clone(),
    }
}

fn priority_json(s: &Solve, i: usize) -> Value {
    let p = &s.pri.prio[i];
    let mut terms = Map::new();
    for (n, v) in &p.terms {
        let e = terms.entry(n.clone()).or_insert(json!(0.0));
        *e = json!(e.as_f64().unwrap_or(0.0) + v);
    }
    let mut m = Map::new();
    if p.required {
        put(&mut m, "required", json!(true));
    }
    put(&mut m, "tier", json!(p.tier));
    if p.reserved {
        put(&mut m, "reserved", json!(true));
    }
    put(&mut m, "score", json!(p.score));
    put(&mut m, "rank", json!(p.rank));
    if let Some(Some(c)) = s.model.font_class.get(i) {
        put(&mut m, "font_class", json!(c));
    }
    if !terms.is_empty() {
        put(&mut m, "terms", Value::Object(terms));
    }
    Value::Object(m)
}

/// What is in the way of omitted item `i` (spec §9.3), given its `best` feasible candidates:
/// the hard classes that rejected candidates, most frequent first (`blocking`), and the
/// placed items that block those (`blocked_by`).
#[inline(never)]
fn in_the_way(s: &mut Solve, i: usize, best: &[Cand]) -> (Vec<String>, Vec<String>) {
    let model = s.model;
    let items = &model.items;
    let mut counts: std::collections::BTreeMap<String, usize> = std::collections::BTreeMap::new();
    for &id in &s.by_item[i] {
        if let Some(b) = s.cands[id as usize].blocked {
            *counts.entry(block_name(s, b)).or_insert(0) += 1;
        }
    }
    if s.static_dropped[i] > 0 {
        *counts.entry("items".into()).or_insert(0) += s.static_dropped[i] as usize;
    }
    let mut blockers: Vec<u32> = Vec::new();
    let mut buf = Vec::new();
    for c in best {
        s.state.conflicts(c, &s.cands, &s.obs.dynamic, i, &mut buf);
        for &j in &buf {
            let jc = &s.cands[s.state.placed[j as usize].unwrap() as usize];
            // the label itself, or one closer than the label gap (spec §4.4)
            let gap =
                crate::math::maxf(items[i].len.label_gap(), items[j as usize].len.label_gap());
            let key = if c.label_overlaps_gap(jc, gap) {
                "labels"
            } else {
                "leaders"
            };
            *counts.entry(key.into()).or_insert(0) += 1;
            if !blockers.contains(&j) {
                blockers.push(j);
            }
        }
    }
    let mut classes: Vec<(String, usize)> = counts.into_iter().collect();
    crate::sort::sort_by(&mut classes, |a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
    crate::sort::sort_by_key(&mut blockers, |&j| s.pri.prio[j as usize].rank);
    (
        classes.into_iter().map(|x| x.0).collect(),
        blockers
            .iter()
            .map(|&j| items[j as usize].id.clone())
            .collect(),
    )
}

/// Every candidate with its cost (`output.candidates`).
#[inline(never)]
fn candidates_json(s: &mut Solve) -> Value {
    // (the solve needs no cost of those that placed labels block)
    for id in 0..s.cands.len() as u32 {
        s.ensure_eval(id);
    }
    let one = |c: &Cand| {
        let mut m = Map::with_capacity(10);
        put(&mut m, "id", json!(s.model.items[c.item as usize].id));
        put(&mut m, "box", box_json(&c.upright()));
        put(&mut m, "model", json!(c.kind.name()));
        put(&mut m, "anchor_side", json!(c.side.name()));
        put(&mut m, "variant", json!(c.variant));
        put(&mut m, "level", json!(c.level));
        put(&mut m, "cost", json!(c.cost));
        put(&mut m, "feasible", json!(c.feasible));
        let leader = c.leaders.first().map(|l| leader_json(l, s));
        put(&mut m, "leader", leader.unwrap_or(Value::Null));
        if let Some(t) = &c.turn {
            put(&mut m, "rotation", json!(t.angle));
        }
        Value::Object(m)
    };
    s.cands.iter().map(one).collect()
}

/// Build the result JSON.
pub fn build(
    s: &mut Solve,
    ver: &Verification,
    phases: &[(&str, f64)],
    runtime_ms: f64,
    strategy: &str,
) -> Value {
    let model = s.model;
    let n = model.items.len();
    let mut placements = Vec::with_capacity(n + model.unlabeled.len());
    // the items without a label (spec §5.1), at their places in the input order
    let mut unlabeled = model.unlabeled.iter().map(|it| {
        let mut entry = json!({"id": it.id, "placed": false, "reason": "no_label"});
        if model.output.explanations {
            entry["blocking"] = json!([]);
            entry["blocked_by"] = json!([]);
        }
        (it.input, entry)
    });
    let mut next_unlabeled = unlabeled.next();
    let mut total_cost = 0.0;
    let mut degraded: std::collections::BTreeMap<&str, i64> = std::collections::BTreeMap::new();
    let mut flicker = (0i64, 0i64, 0i64, 0.0f64, 0usize);
    for i in 0..n {
        let item = &model.items[i];
        while let Some((_, entry)) = next_unlabeled.take_if(|u| u.0 < item.input) {
            placements.push(entry);
            next_unlabeled = unlabeled.next();
        }
        let mut m = Map::with_capacity(12);
        put(&mut m, "id", json!(item.id));
        match s.state.placed[i] {
            Some(cid) => {
                let c = &s.cands[cid as usize];
                let dynamic = s.state.dynamic_cost(c, &s.cands, s.obs, i);
                let v = &s.variants[i][c.variant as usize];
                put(&mut m, "placed", json!(true));
                put(&mut m, "box", box_json(&c.upright()));
                if let Some(t) = &c.turn {
                    put(&mut m, "rotation", json!(t.angle));
                }
                // (the dot of an area or a line shows only where the label is not on it)
                let dot = item.extended() && !item.bare && c.kind != Kind::Internal;
                let a = item.reported(dot || !c.leaders.is_empty());
                put(&mut m, "anchor", json!([a.x, a.y]));
                put(&mut m, "anchor_side", json!(c.side.name()));
                put(&mut m, "model", json!(c.kind.name()));
                if dot {
                    put(&mut m, "dot", json!(true));
                }
                if let Some(t) = &v.text {
                    put(&mut m, "text", text_json(t, &item.font));
                }
                if !v.parts.is_empty() {
                    put(&mut m, "parts", parts_json(v, c, &item.label));
                }
                match c.leaders.len() {
                    0 => {
                        put(&mut m, "leader", Value::Null);
                    }
                    1 => {
                        put(&mut m, "leader", leader_json(&c.leaders[0], s));
                    }
                    _ => {
                        put(&mut m, "leader", leader_json(&c.leaders[0], s));
                        put(
                            &mut m,
                            "leaders",
                            Value::Array(c.leaders.iter().map(|l| leader_json(l, s)).collect()),
                        );
                    }
                }
                let cost = c.cost + dynamic;
                total_cost += cost;
                put(&mut m, "cost", json!(cost));
                if model.output.cost_breakdown {
                    let mut bd: Breakdown = Vec::new();
                    let mut cc = c.clone();
                    Evaluator::new(model, s.obs, s.env).eval(&mut cc, v, Some(&mut bd));
                    let mut bm = Map::new();
                    for (k, val) in bd {
                        put(&mut bm, &k, json!(val));
                    }
                    if dynamic != 0.0 {
                        put(&mut bm, "dynamic", json!(dynamic));
                    }
                    put(&mut m, "cost_breakdown", Value::Object(bm));
                }
                let mut steps = v.steps.clone();
                if c.level > 0 {
                    let st = model.ladder[c.level as usize - 1].name();
                    if !steps.contains(&st) && (st.starts_with("distant") || st == "boundary") {
                        steps.push(st);
                    }
                }
                for st in &steps {
                    let k: &str = if st.starts_with("shrink") {
                        "shrunk"
                    } else if st.starts_with("distant") {
                        // the `distant` and `distant:f` steps
                        "distant"
                    } else {
                        match st.as_str() {
                            "wrap" => "wrapped",
                            "alternatives" => "alternative",
                            "truncate" => "truncated",
                            "boundary" => "boundary",
                            _ => "other",
                        }
                    };
                    *degraded.entry(k).or_insert(0) += 1;
                }
                if v.lines() > 1 && !steps.iter().any(|s| s == "wrap") {
                    *degraded.entry("wrapped").or_insert(0) += 1;
                }
                put(&mut m, "degrade_steps", json!(steps));
                put(&mut m, "priority", priority_json(s, i));
                let members = model.group_members(i);
                if members.len() >= 2 {
                    put(
                        &mut m,
                        "members",
                        json!(members
                            .iter()
                            .map(|&k| model.items[k].id.clone())
                            .collect::<Vec<_>>()),
                    );
                    if let Some(t) = m.get_mut("text") {
                        t["used"] = json!("group");
                    }
                }
                if model.output.item_shape {
                    let area = item.area.as_ref().filter(|_| item.bare);
                    let shape = area.map_or(&item.shape, |a| &a.shape);
                    put(&mut m, "item_shape", shape_json(shape));
                }
                if let Some(prev) = model.warm.get(&item.id) {
                    match prev {
                        Some(b) => {
                            let d = b.center().dist(c.rect.center());
                            put(&mut m, "displacement", json!(d));
                            if d > 0.5 {
                                flicker.0 += 1;
                            }
                            flicker.3 += d;
                            flicker.4 += 1;
                        }
                        None => flicker.1 += 1,
                    }
                } else if !model.warm.is_empty() {
                    flicker.1 += 1;
                }
            }
            None => {
                put(&mut m, "placed", json!(false));
                let (reason, best) = s.omission(i);
                put(&mut m, "reason", json!(reason.name()));
                if model.output.explanations {
                    let (blocking, blocked_by) = in_the_way(s, i, &best);
                    put(&mut m, "blocking", json!(blocking));
                    put(&mut m, "blocked_by", json!(blocked_by));
                }
                put(&mut m, "priority", priority_json(s, i));
                if !s.steps_tried[i].is_empty() {
                    put(&mut m, "degrade_steps", json!(s.steps_tried[i]));
                }
                if let Some(Some(_)) = model.warm.get(&item.id) {
                    flicker.2 += 1;
                }
            }
        }
        placements.push(Value::Object(m));
    }
    placements.extend(next_unlabeled.into_iter().chain(unlabeled).map(|u| u.1));
    // stats
    let placed = s.state.n_placed;
    let gain_all: f64 = s.pri.prio.iter().map(|p| p.gain).sum();
    let gain_placed: f64 = (0..n)
        .filter(|&i| s.state.placed[i].is_some())
        .map(|i| s.pri.prio[i].gain)
        .sum();
    let mut omitted: Vec<usize> = (0..n).filter(|&i| s.state.placed[i].is_none()).collect();
    crate::sort::sort_by_key(&mut omitted, |&i| std::cmp::Reverse(s.pri.prio[i].rank));
    let required_placed = (0..n)
        .filter(|&i| model.items[i].required)
        .all(|i| s.state.placed[i].is_some());
    let mut phases_m = Map::new();
    for (k, v) in phases {
        put(&mut phases_m, k, json!(v));
    }
    let grid = object(&mut [
        ("cell", json!(s.obs.grid.cell)),
        ("cols", json!(s.obs.grid.cols)),
        ("rows", json!(s.obs.grid.rows)),
        (
            "classes",
            (s.obs.classes.iter()).map(|c| c.name.clone()).collect(),
        ),
    ]);
    let share = if gain_all > 0.0 {
        gain_placed / gain_all
    } else {
        1.0
    };
    let mut stats = object(&mut [
        ("placed", json!(placed)),
        ("total", json!(n)),
        ("placed_weighted", json!(share)),
        ("required_placed", json!(required_placed)),
        ("hard_violations", json!(ver.hard_violations)),
        ("leader_crossings", json!(ver.leader_crossings)),
        ("runtime_ms", json!(runtime_ms)),
        ("phases_ms", Value::Object(phases_m)),
        ("strategy_used", json!(strategy)),
        ("iterations", json!(s.iterations)),
        ("time_guard_hit", json!(s.time_guard_hit)),
        ("cancelled", json!(s.cancelled)),
        ("candidates", json!(s.cands.len())),
        (
            "omission_order",
            (omitted.iter())
                .map(|&i| model.items[i].id.clone())
                .collect(),
        ),
        ("priority_inversions", json!(ver.priority_inversions)),
        ("total_cost", json!(total_cost)),
        ("degraded", json!(degraded)),
        ("grid", grid),
        (
            "implementation",
            json!(format!("rust/{}", env!("CARGO_PKG_VERSION"))),
        ),
    ]);
    if model.warm_pin {
        stats["pinned"] = json!(s.pinned.iter().filter(|&&p| p).count());
    }
    if !model.warm.is_empty() {
        stats["flicker"] = json!({
            "moved": flicker.0,
            "added": flicker.1,
            "removed": flicker.2,
            "mean_displacement": if flicker.4 > 0 { flicker.3 / flicker.4 as f64 } else { 0.0 },
        });
    }
    let mut out = object(&mut [
        ("version", json!("1")),
        ("placements", Value::Array(placements)),
        ("stats", stats),
        ("debug_svg", Value::Null),
    ]);
    if !model.warnings.is_empty() {
        out["warnings"] = json!(model.warnings);
    }
    if model.output.candidates {
        out["candidates"] = candidates_json(s);
    }
    out
}

/// Resolved item geometry for `item_shape` in `output.include`.
pub fn shape_json(s: &crate::geom::shape::Shape) -> Value {
    use crate::geom::shape::Shape;
    match s {
        Shape::Circle { c, r } => json!({"shape": "circle", "x": c.x, "y": c.y, "r": r}),
        Shape::Ellipse {
            c,
            rx,
            ry,
            cos,
            sin,
        } => {
            json!({"shape": "ellipse", "x": c.x, "y": c.y, "rx": rx, "ry": ry, "rotation": la_expr::det_math::atan2_deg(*sin, *cos)})
        }
        Shape::RoundRect {
            c,
            hw,
            hh,
            r,
            cos,
            sin,
        } => json!({
            "shape": "rect", "x": c.x, "y": c.y, "w": hw * 2.0, "h": hh * 2.0, "corner_radius": r,
            "rotation": la_expr::det_math::atan2_deg(*sin, *cos)
        }),
        Shape::Polygon(p) => json!({
            "shape": "polygon", "x": p.reference.x, "y": p.reference.y,
            "rings": p.rings.iter().map(|r| r.iter().map(|q| json!([q.x, q.y])).collect::<Vec<_>>()).collect::<Vec<_>>()
        }),
    }
}
