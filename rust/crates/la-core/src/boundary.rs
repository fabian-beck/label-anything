//! Boundary labeling (spec §6.6): labels stacked in the canvas margins with leaders.
//!
//! Candidates are generated per item and side: the label is placed in the margin at the
//! height of its anchor (the joint assignment of slots happens in the solver's boundary
//! pass, which re-packs labels on each side without crossings).

use crate::candidates::{Cand, Kind, Leader, Side};
use crate::geom::{dir_of, Rect, P};
use crate::labels::Variant;
use crate::model::opts::LeaderStyle;
use crate::model::{Item, LabelShape, Model};
use crate::obstacles::Obstacles;

pub fn side_code(side: &str) -> u8 {
    match side {
        "left" => 0,
        "right" => 1,
        "top" => 2,
        _ => 3,
    }
}

/// The label area used for boundary slots.
pub fn slot_area(model: &Model, obs: &Obstacles) -> Option<Rect> {
    obs.label_area.or(model.canvas)
}

/// Build the leader of a label of variant `v` with the box `rect` in a column along `side`.
/// Its port `port` is the middle of the side of the box that faces the picture; on a label
/// with a shape, a leader without a bend ends where the way from there straight into the
/// label meets the shape.
pub fn boundary_leader(
    model: &Model,
    item: &Item,
    v: &Variant,
    rect: &Rect,
    side: u8,
    port: P,
) -> Leader {
    let start = crate::leaders::leader_start(model, item, port);
    let horizontal = side <= 1;
    // the parts of a way into the label and along its side
    let split = |d: P| if horizontal { (d.x, d.y) } else { (d.y, d.x) };
    let (into, along) = split(port - start);
    // how far the first segment goes into the picture's margin on its way to the row (left,
    // right) or column (top, bottom) of the label; the second goes straight into the label
    let mut run = None;
    if along.abs() >= 1e-9 {
        match model.leaders.style {
            LeaderStyle::Orthogonal => run = Some(0.0),
            LeaderStyle::Elbow => {
                for &a in &model.leaders.angles {
                    let (di, da) = split(dir_of(a));
                    let r = along * (di / da);
                    let fits = da * along > 0.0 && r * into > 0.0 && r.abs() < into.abs() - 1e-9;
                    if fits && run.is_none_or(|best: f64| r.abs() > best.abs()) {
                        run = Some(r);
                    }
                }
            }
            _ => {}
        }
    }
    let pts = match (run, &v.shape) {
        (Some(r), _) if horizontal => vec![start, P::new(start.x + r, port.y), port],
        (Some(r), _) => vec![start, P::new(port.x, start.y + r), port],
        (None, LabelShape::Circle | LabelShape::Polygon(_)) => {
            let into = [(-1.0, 0.0), (1.0, 0.0), (0.0, -1.0), (0.0, 1.0)][side as usize];
            let port = rect.center() - v.from_port(P::new(into.0, into.1));
            vec![crate::leaders::leader_start(model, item, port), port]
        }
        _ => vec![start, port],
    };
    Leader::new(pts, model.leaders.style)
}

/// The port of a label in a column along `side` whose label center coordinate along the
/// side is `pos` (y for left/right, x for top/bottom), and whose labels reach `depth` into
/// the margin (the widest label for left and right, the tallest for top and bottom): on the
/// column's line facing the picture, `margin + depth` from the edge.
pub fn column_port(area: &Rect, item: &Item, side: u8, pos: f64, depth: f64) -> P {
    let d = item.len.boundary_margin + depth;
    match side {
        0 => P::new(area.x0 + d, pos),
        1 => P::new(area.x1 - d, pos),
        2 => P::new(pos, area.y0 + d),
        _ => P::new(pos, area.y1 - d),
    }
}

/// A label of variant `vi` in a column along `side` (spec §6.6), at `pos` along the side and
/// aligned on the column's line facing the picture (see [`column_port`]), so that every
/// leader of the column ends on that line.
#[allow(clippy::too_many_arguments)]
pub fn column_candidate(
    model: &Model,
    area: &Rect,
    item: &Item,
    vi: usize,
    v: &Variant,
    side: u8,
    pos: f64,
    depth: f64,
    rank: f64,
) -> Cand {
    let (hw, hh) = (v.w * 0.5, v.h * 0.5);
    let port = column_port(area, item, side, pos, depth);
    let rect = match side {
        0 => Rect::new(port.x - v.w, pos - hh, port.x, pos + hh),
        1 => Rect::new(port.x, pos - hh, port.x + v.w, pos + hh),
        2 => Rect::new(pos - hw, port.y - v.h, pos + hw, port.y),
        _ => Rect::new(pos - hw, port.y, pos + hw, port.y + v.h),
    };
    let mut c = Cand::new(
        item.index as u32,
        vi as u16,
        v.level,
        Kind::Boundary,
        Side::Boundary,
        rank,
        rect,
    );
    c.bside = side;
    let l = boundary_leader(model, item, v, &rect, side, port);
    if l.len > 0.0 {
        c.leaders = vec![l];
    }
    c
}

/// Boundary candidates for the given variants. Label boxes for which `keep(vi, box)` is
/// false are skipped before their leaders are built.
pub fn boundary_candidates(
    model: &Model,
    obs: &Obstacles,
    item: &Item,
    variants: &[Variant],
    vis: &[usize],
    keep: &impl Fn(usize, &Rect) -> bool,
    out: &mut Vec<Cand>,
) {
    let Some(area) = slot_area(model, obs) else {
        return;
    };
    let margin = item.len.boundary_margin;
    let it = item.index as u32;
    for &vi in vis {
        let v = &variants[vi];
        let (hw, hh) = (v.w * 0.5, v.h * 0.5);
        for side in &model.placement.boundary.sides {
            // a label longer than the side cannot be stacked along it
            let vertical = side == "left" || side == "right";
            if (vertical && v.h > area.h()) || (!vertical && v.w > area.w()) {
                continue;
            }
            // candidate rows: at the anchor height and a few offsets (for packing)
            let offsets = [0.0, -1.0, 1.0, -2.0, 2.0, -3.0, 3.0];
            for (k, &off) in offsets.iter().enumerate() {
                let (rect, port) = match side.as_str() {
                    "left" | "right" => {
                        let y = crate::math::clampf(
                            item.anchor.y + off * v.h,
                            area.y0 + hh,
                            area.y1 - hh,
                        );
                        if side == "left" {
                            let x0 = area.x0 + margin;
                            (Rect::new(x0, y - hh, x0 + v.w, y + hh), P::new(x0 + v.w, y))
                        } else {
                            let x1 = area.x1 - margin;
                            (Rect::new(x1 - v.w, y - hh, x1, y + hh), P::new(x1 - v.w, y))
                        }
                    }
                    _ => {
                        let x = crate::math::clampf(
                            item.anchor.x + off * v.w,
                            area.x0 + hw,
                            area.x1 - hw,
                        );
                        if side == "top" {
                            let y0 = area.y0 + margin;
                            (Rect::new(x - hw, y0, x + hw, y0 + v.h), P::new(x, y0 + v.h))
                        } else {
                            let y1 = area.y1 - margin;
                            (Rect::new(x - hw, y1 - v.h, x + hw, y1), P::new(x, y1 - v.h))
                        }
                    }
                };
                if !keep(vi, &rect) {
                    continue;
                }
                let mut c = Cand::new(
                    it,
                    vi as u16,
                    v.level,
                    Kind::Boundary,
                    Side::Boundary,
                    9.0 + k as f64 * 0.25,
                    rect,
                );
                c.bside = side_code(side);
                let l = boundary_leader(model, item, v, &rect, c.bside, port);
                if l.len > 0.0 {
                    c.leaders = vec![l];
                }
                out.push(c);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use crate::geom::{dir_of, P};
    use serde_json::json;

    #[test]
    fn elbows_bend_at_the_listed_angle_next_to_their_direction() {
        let eighths: Vec<f64> = (0..8).map(|k| 45.0 * k as f64).collect();
        let mut bent = 0;
        for (sides, angles) in [
            (["left", "right"], &eighths[..]),
            (["left", "right"], &[30.0, 150.0, 210.0, 330.0]),
            (
                ["left", "right"],
                &[20.0, 70.0, 110.0, 160.0, 200.0, 250.0, 290.0, 340.0],
            ),
            (["top", "bottom"], &eighths[..]),
        ] {
            let items: Vec<_> = (0..12)
                .map(|k| {
                    json!({
                        "anchor": {"type": "point", "x": 150 + 37 * k % 200, "y": 100 + 23 * k % 100},
                        "label": {"type": "box", "width": 40, "height": 14}
                    })
                })
                .collect();
            let p = json!({
                "canvas": {"width": 500, "height": 300},
                "placement": {"models": ["boundary"], "boundary": {"sides": sides}},
                "leaders": {"style": "elbow", "angles": angles},
                "items": items
            });
            let r = crate::place(&p, &crate::env::BasicEnv).unwrap();
            for q in r["placements"].as_array().unwrap() {
                let Some(pts) = q["leader"]["points"].as_array() else {
                    continue;
                };
                let at =
                    |k: usize| P::new(pts[k][0].as_f64().unwrap(), pts[k][1].as_f64().unwrap());
                let slope = |d: P| {
                    if sides[0] == "left" {
                        (d.y / d.x).abs()
                    } else {
                        (d.x / d.y).abs()
                    }
                };
                let need = at(pts.len() - 1) - at(0);
                let next = angles
                    .iter()
                    .map(|&a| dir_of(a))
                    .filter(|u| {
                        u.x * need.x > 1e-9 && u.y * need.y > 1e-9 && slope(*u) > slope(need)
                    })
                    .map(slope)
                    .fold(f64::INFINITY, f64::min);
                if next == f64::INFINITY || slope(need) < 1e-9 {
                    assert_eq!(pts.len(), 2, "{sides:?} {angles:?}: {q}");
                } else {
                    assert_eq!(pts.len(), 3, "{sides:?} {angles:?}: {q}");
                    assert!(
                        (slope(at(1) - at(0)) - next).abs() < 1e-6,
                        "{sides:?} {angles:?}: {q}"
                    );
                    bent += 1;
                }
            }
        }
        assert!(bent > 20, "only {bent} leaders have a bend");
    }
}
