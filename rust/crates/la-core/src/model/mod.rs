//! The resolved model: a validated problem with presets, defaults, units and coordinates
//! applied, backgrounds loaded and item geometry built.

pub mod opts;

use std::sync::Arc;

use crate::env::{Env, FontSpec, Geom, RasterMode, RasterOpts, RgbaImage, SvgDoc};
use crate::geom::path;
use crate::geom::polygon::Rings;
use crate::geom::shape::Shape;
use crate::geom::{polygon, Affine, Rect, P};
use crate::grid::regions::RegionFill;
use crate::options::{lookup, source_opt, Opts};
use crate::units::{int, uint, Length};
use crate::validate::{source_classes, unknown_class, Issue};
use opts::*;
use serde_json::Value;
use std::collections::{BTreeMap, HashSet};

/// Shape of a fixed-size label (icon, box), relative to its box.
#[derive(Clone, Debug, PartialEq)]
pub enum LabelShape {
    Rect,
    Rounded(f64),
    Circle,
    /// Polygon relative to the box's top-left corner.
    Polygon(Vec<P>),
}

impl LabelShape {
    pub fn parse(s: Option<&str>, polygon: Option<&Value>) -> LabelShape {
        match s {
            Some("circle") => LabelShape::Circle,
            Some("polygon") => LabelShape::Polygon(points_of(polygon.unwrap_or(&Value::Null))),
            Some(x) if x.starts_with("rounded:") => {
                LabelShape::Rounded(x[8..].parse().unwrap_or(0.0))
            }
            _ => LabelShape::Rect,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Truncate {
    None,
    End,
    Middle,
}

impl Truncate {
    fn parse(s: &str) -> Truncate {
        match s {
            "end" => Truncate::End,
            "middle" => Truncate::Middle,
            _ => Truncate::None,
        }
    }
}

/// How the lines of a text label align within its box (`label.align`, `defaults.align`;
/// spec §5.1).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TextAlign {
    Start,
    Center,
    End,
}

impl TextAlign {
    fn parse(s: &str) -> TextAlign {
        match s {
            "start" => TextAlign::Start,
            "end" => TextAlign::End,
            _ => TextAlign::Center,
        }
    }
    pub fn name(self) -> &'static str {
        match self {
            TextAlign::Start => "start",
            TextAlign::Center => "center",
            TextAlign::End => "end",
        }
    }
    /// The share of the space left of a line, by which it stands in from the left edge.
    pub fn factor(self) -> f64 {
        match self {
            TextAlign::Start => 0.0,
            TextAlign::Center => 0.5,
            TextAlign::End => 1.0,
        }
    }
}

/// Resolved font of a label.
#[derive(Clone, Debug, PartialEq)]
pub struct FontSel {
    pub family: String,
    pub weight: u16,
    pub italic: bool,
    pub size: f64,
    pub line_height: f64,
    /// Font file (data URL or path) to register for this family/weight/style.
    /// A path or a data URL (shared: every item has its own copy of the default font).
    pub file: Option<Arc<str>>,
}

impl FontSel {
    pub fn spec(&self, scale: f64) -> FontSpec {
        FontSpec {
            family: self.family.clone(),
            weight: self.weight,
            italic: self.italic,
            size: self.size * scale,
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct WrapSpec {
    pub max_width: Option<f64>,
    /// `None`: as many as `max_width` needs, or 1 with `truncate` (spec §5.3).
    pub max_lines: Option<usize>,
    pub balance: bool,
    /// Shortens a text that needs more lines than `max_lines`.
    pub truncate: Truncate,
}

#[derive(Clone, Debug, PartialEq)]
pub struct TextSpec {
    pub text: String,
    pub alternatives: Vec<String>,
    pub wrap: Option<WrapSpec>,
    /// Host-measured `(width, height, lines)`.
    pub explicit: Option<(f64, f64, Vec<String>)>,
    pub align: TextAlign,
    pub font: FontSel,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FixedKind {
    Icon,
    Box,
}

#[derive(Clone, Debug, PartialEq)]
pub enum PartSpec {
    Text(TextSpec),
    Fixed {
        kind: FixedKind,
        w: f64,
        h: f64,
        shape: LabelShape,
    },
}

#[derive(Clone, Debug, PartialEq)]
pub enum LabelSpec {
    Text(TextSpec),
    Fixed {
        kind: FixedKind,
        w: f64,
        h: f64,
        shape: LabelShape,
    },
    Composite {
        row: bool,
        /// Resolved against the item's font size where it is used.
        gap: Length,
        align: String,
        parts: Vec<PartSpec>,
    },
}

impl LabelSpec {
    /// The label's main text (for expressions and debug output).
    pub fn text(&self) -> String {
        match self {
            LabelSpec::Text(t) => t.text.clone(),
            LabelSpec::Fixed { .. } => String::new(),
            LabelSpec::Composite { parts, .. } => parts
                .iter()
                .filter_map(|p| match p {
                    PartSpec::Text(t) => Some(t.text.clone()),
                    _ => None,
                })
                .collect::<Vec<_>>()
                .join(" "),
        }
    }
}

/// Whether the label of the problem `label` has nothing to draw (spec §5.1): blank texts
/// only (empty or white space), none of a size given by the host.
fn is_blank_label(label: &Value) -> bool {
    let blank = |t: &Value| {
        t["type"] == "text"
            && !(t["width"].is_number() && t["height"].is_number())
            && t["text"]
                .as_str()
                .is_some_and(|s| s.chars().all(char::is_whitespace))
    };
    match label["parts"].as_array() {
        Some(parts) => parts.iter().all(blank),
        None => blank(label),
    }
}

/// An area anchor's polygon.
#[derive(Clone, Debug)]
pub struct Area {
    pub shape: Shape,
    pub pole: P,
    pub pole_dist: f64,
    /// The pole of the item's own part, what the smaller areas leave of the polygon, with
    /// its distance from the own part's boundary (spec §6.5). `None`: the pole is no
    /// smaller one's, or the own part has no room for the dot.
    pub own: Option<(P, f64)>,
    /// Half the diagonal of the polygon's bounding box: the scale of a label's distance
    /// from the pole (spec §6.5).
    pub radius: f64,
    /// The frame of labels turned along the polygon's main axis (`None`: horizontal
    /// labels only).
    pub turn: Option<AreaTurn>,
    /// A label is turned at most this far (degrees).
    pub max_rotation: f64,
    /// The part in view of a polygon that runs out of it (spec §6.5): where the labels
    /// are placed. `None`: in the whole polygon.
    pub part: Option<Box<Area>>,
}

/// The frame of an area's turned labels (spec §6.5): the polygon turned back about the
/// pole by the labels' angle, in which such a label is an upright box.
#[derive(Clone, Debug)]
pub struct AreaTurn {
    /// Degrees, clockwise on screen.
    pub angle: f64,
    pub cos: f64,
    pub sin: f64,
    pub shape: Shape,
}

/// The radius of an area's dot (px): the areas it would cover have one, and an own part
/// has its pole when a point of it is this far inside (spec §6.5).
pub const AREA_DOT: f64 = 2.0;

/// A main axis less than this far from the horizontal turns no label (degrees).
pub const AREA_TURN_MIN: f64 = 10.0;

/// Smaller polygons that the searches for the poles of own parts cut out in all, per area
/// item (spec §6.5): areas that lie in one another by the hundred would each be cut out
/// of every larger one.
pub const OWN_PART_WORK: usize = 32;

/// An area item's polygon (oriented, in px), its pole with the pole's distance from the
/// boundary, and the pole of its own part with its distance from the own part's boundary.
type Poled = (Rings, P, f64, Option<(P, f64)>);

/// The polygons of the area items among `items` with their poles (spec §6.5). A pole in
/// the polygon of a smaller one would point at that item: such an item has an own part,
/// what the smaller ones leave of it, when the dot has room there, in sight: `sight` gives
/// where the dot of the item with this pole is seen and reached, its view or else the
/// canvas. The searches have a work budget.
fn area_poles(
    items: &[Value],
    to_px: &Affine,
    sight: &dyn Fn(Option<P>) -> Option<Rect>,
) -> Vec<Option<Poled>> {
    let ring = |v: &Value| -> Vec<P> { points_of(v).into_iter().map(|p| to_px.apply(p)).collect() };
    let mut areas: Vec<Option<Poled>> = (items.iter())
        .map(|it| {
            let a = &it["anchor"];
            (a["type"].as_str() == Some("area")).then(|| {
                let mut rings = vec![ring(&a["polygon"])];
                let holes = a.get("holes").and_then(|v| v.as_array());
                rings.extend(holes.into_iter().flatten().map(ring));
                polygon::orient_holes(&mut rings);
                let rings = Rings::from(rings);
                let (pole, dist) = polygon::polylabel(&rings, false, 0.5);
                (rings, pole, dist, None)
            })
        })
        .collect();
    // the areas from the smallest: the smaller ones come first
    type Sized = (f64, usize, Rect);
    let mut order: Vec<Sized> = (areas.iter().enumerate())
        .filter_map(|(i, a)| {
            let rings = &a.as_ref()?.0;
            let bb = crate::geom::bbox_of(rings.iter().flatten());
            Some((polygon::area(rings, false), i, bb))
        })
        .collect();
    crate::sort::sort_by(&mut order, |a, b| crate::math::cmp_f64(a.0, b.0));
    let rings_of = |k: &Sized| areas[k.1].as_ref().map(|a| &a.0);
    let mut own: Vec<(usize, P, f64)> = Vec::new();
    let mut work = OWN_PART_WORK * order.len();
    for (at, &(size, i, bb)) in order.iter().enumerate() {
        let Some((rings, pole, ..)) = areas[i].as_ref() else {
            continue;
        };
        let smaller = &order[..order[..at].partition_point(|k| k.0 < size)];
        let holds = |k: &Sized| rings_of(k).is_some_and(|r| polygon::contains(r, false, *pole));
        if !smaller
            .iter()
            .any(|k| k.2.contains_point(*pole) && holds(k))
        {
            continue;
        }
        let near = smaller.iter().filter(|k| k.2.touches(&bb));
        let cut: Vec<&Rings> = near.filter_map(rings_of).collect();
        if cut.len() > work {
            continue;
        }
        work -= cut.len();
        let (p, dist) = polygon::polylabel_without(rings, false, &cut, 0.5);
        // (a view that cuts the polygon may cut off that pole, and so may the canvas: the
        // dot or the leader's end would be out of sight, and beyond the canvas no leader
        // would reach it)
        let dot = Rect::from_center(p, AREA_DOT, AREA_DOT);
        if dist >= AREA_DOT && sight(Some(*pole)).is_none_or(|v| v.contains_rect(&dot)) {
            own.push((i, p, dist));
        }
    }
    for (i, p, dist) in own {
        if let Some(a) = areas[i].as_mut() {
            a.3 = Some((p, dist));
        }
    }
    areas
}

impl Area {
    pub fn new(rings: Vec<Vec<P>>, max_rotation: f64) -> Area {
        let rings = Rings::from(rings);
        let poles = polygon::polylabel(&rings, false, 0.5);
        Area::poled(rings, poles, None, max_rotation)
    }

    /// The area of a polygon with its pole and the pole's distance from the boundary, and
    /// with the pole of its own part and that one's distance from its boundary (spec §6.5).
    fn poled(
        rings: Rings,
        (pole, pole_dist): (P, f64),
        own: Option<(P, f64)>,
        max_rotation: f64,
    ) -> Area {
        let angle = area_angle(polygon::main_axis(&rings, pole), max_rotation);
        let turn = angle.map(|angle| AreaTurn::new(&rings, pole, angle));
        let shape = Shape::polygon(rings, false, pole);
        let bb = shape.bbox();
        Area {
            radius: 0.5 * crate::math::len2d(bb.w(), bb.h()),
            shape,
            pole,
            pole_dist,
            own,
            turn,
            max_rotation,
            part: None,
        }
    }

    /// The part of the polygon inside `view` (spec §6.5), without rings where nothing of
    /// it is; `None` for a polygon that lies in `view`.
    fn part_in(&self, view: &Rect) -> Option<Box<Area>> {
        let Shape::Polygon(p) = &self.shape else {
            return None;
        };
        if view.contains_rect(&p.bbox) {
            return None;
        }
        let rings: Vec<Vec<P>> = p
            .rings
            .iter()
            .map(|r| polygon::clip_ring(r, view))
            .filter(|r| r.len() >= 3)
            .collect();
        // the polygon's largest circle is the part's, too, while it lies in view: a label
        // at the pole keeps its place while the view cuts the rest of the polygon
        let pole = self.pole;
        let circle = Rect::from_center(pole, self.pole_dist, self.pole_dist);
        let part = if view.contains_rect(&circle) {
            let turn = self.turn.as_ref();
            Area {
                turn: turn.map(|t| AreaTurn::new(&rings, pole, t.angle)),
                shape: Shape::polygon(rings, false, pole),
                part: None,
                ..*self
            }
        } else {
            Area::new(rings, self.max_rotation)
        };
        // so is that of its own part
        let circle = |(p, d): &(P, f64)| view.contains_rect(&Rect::from_center(*p, *d, *d));
        let own = self.own.filter(circle);
        Some(Box::new(Area { own, ..part }))
    }

    /// The item's reference point (spec §6.5): the pole of its own part, else its pole.
    pub fn spot(&self) -> P {
        self.own.map_or(self.pole, |own| own.0)
    }

    /// The pole of a label that needs `room` above and below its middle (spec §6.5): the
    /// own part's where that is as far from the own part's boundary, else the polygon's.
    pub fn center(&self, room: f64) -> P {
        (self.own.filter(|own| own.1 >= room)).map_or(self.pole, |own| own.0)
    }
}

impl AreaTurn {
    fn new(rings: &[Vec<P>], pole: P, angle: f64) -> AreaTurn {
        let (sin, cos) = crate::math::sin_cos_deg(angle);
        let turned: Vec<Vec<P>> = rings
            .iter()
            .map(|r| {
                r.iter()
                    .map(|&q| pole + (q - pole).unrotate(cos, sin))
                    .collect()
            })
            .collect();
        AreaTurn {
            angle,
            cos,
            sin,
            shape: Shape::polygon(turned, false, pole),
        }
    }
}

/// The angle of an area's turned labels (spec §6.5): the main axis, read upwards when it
/// is vertical, none when it is less than [`AREA_TURN_MIN`] from the horizontal, and at
/// most `max` degrees.
pub fn area_angle(axis: Option<f64>, max: f64) -> Option<f64> {
    let a = axis?;
    let a = if a >= 90.0 { -90.0 } else { a };
    if max.is_nan() || max <= 0.0 || a.is_nan() || a.abs() < AREA_TURN_MIN {
        return None;
    }
    Some(if a > max {
        max
    } else if a < -max {
        -max
    } else {
        a
    })
}

/// A line anchor's polyline (spec §6.5a): an edge of a node-link diagram, a street, a
/// river.
#[derive(Clone, Debug)]
pub struct Line {
    /// The points in canvas px (consecutive duplicates dropped).
    pub pts: Vec<P>,
    /// The arc length up to each point.
    pub cum: Vec<f64>,
    pub len: f64,
    /// The stroke width (px).
    pub width: f64,
    /// The point halfway along the line: the item's reference point.
    pub mid: P,
    /// A label is turned along a stretch at most this far from the horizontal (degrees).
    pub max_rotation: f64,
}

impl Line {
    pub fn new(points: Vec<P>, width: f64, max_rotation: f64) -> Line {
        let mut pts: Vec<P> = Vec::with_capacity(points.len());
        for q in points {
            if pts.last() != Some(&q) {
                pts.push(q);
            }
        }
        let mut cum = vec![0.0; pts.len()];
        for k in 1..pts.len() {
            cum[k] = cum[k - 1] + pts[k - 1].dist(pts[k]);
        }
        let len = cum.last().copied().unwrap_or(0.0);
        let mut line = Line {
            pts,
            cum,
            len,
            width: if width.is_finite() && width > 0.0 {
                width
            } else {
                0.0
            },
            mid: P::new(0.0, 0.0),
            max_rotation,
        };
        line.mid = line.at(0.5 * len).1;
        line
    }

    /// The point at arc length `s` (clamped to the line) and the index of its segment:
    /// the first whose end lies at `s` or beyond.
    pub fn at(&self, s: f64) -> (usize, P) {
        let n = self.pts.len();
        if n < 2 {
            return (0, self.pts.first().copied().unwrap_or(P::new(0.0, 0.0)));
        }
        let mut i = 0;
        while i + 2 < n && self.cum[i + 1] < s {
            i += 1;
        }
        let l = self.cum[i + 1] - self.cum[i];
        let t = if l > 0.0 {
            crate::math::clampf((s - self.cum[i]) / l, 0.0, 1.0)
        } else {
            0.0
        };
        (i, self.pts[i].lerp(self.pts[i + 1], t))
    }

    /// The arc length of the point of the line nearest to `p` (the first on ties).
    pub fn project(&self, p: P) -> f64 {
        let mut best = (f64::INFINITY, 0.0);
        for k in 0..self.pts.len().saturating_sub(1) {
            let (a, b) = (self.pts[k], self.pts[k + 1]);
            let q = crate::geom::closest_on_seg(p, a, b);
            let d = p.dist(q);
            if d < best.0 {
                best = (d, self.cum[k] + a.dist(q));
            }
        }
        best.1
    }

    /// The least and the largest offset from `o` along `n` of the stretch between the arc
    /// lengths `s0` and `s1`: of its two ends and the points between them.
    pub fn deviation(&self, s0: f64, s1: f64, o: P, n: P) -> (f64, f64) {
        let (ia, a) = self.at(s0);
        let (ib, b) = self.at(s1);
        let da = (a - o).dot(n);
        let db = (b - o).dot(n);
        let (mut lo, mut hi) = (crate::math::minf(da, db), crate::math::maxf(da, db));
        for &q in self.pts.iter().take(ib + 1).skip(ia + 1) {
            let d = (q - o).dot(n);
            lo = crate::math::minf(lo, d);
            hi = crate::math::maxf(hi, d);
        }
        (lo, hi)
    }

    /// The arc lengths of the longest piece of the line inside `view` (spec §6.5a; the first
    /// on ties).
    pub fn piece_in(&self, view: &Rect) -> Option<(f64, f64)> {
        let mut best: Option<(f64, f64)> = None;
        let mut cur: Option<(f64, f64)> = None;
        let longer = |c: Option<(f64, f64)>, best: Option<(f64, f64)>| match (c, best) {
            (Some(c), Some(b)) if c.1 - c.0 > b.1 - b.0 => Some(c),
            (Some(c), None) => Some(c),
            (_, b) => b,
        };
        for k in 0..self.pts.len().saturating_sub(1) {
            let l = self.cum[k + 1] - self.cum[k];
            match crate::geom::clip_seg_rect(self.pts[k], self.pts[k + 1], view) {
                Some((t0, t1)) => {
                    let (x0, x1) = (self.cum[k] + t0 * l, self.cum[k] + t1 * l);
                    cur = match cur {
                        Some((c0, c1)) if x0 <= c1 + 1e-9 => Some((c0, x1)),
                        _ => {
                            best = longer(cur, best);
                            Some((x0, x1))
                        }
                    };
                }
                None => {
                    best = longer(cur, best);
                    cur = None;
                }
            }
        }
        longer(cur, best)
    }

    /// Whether the label box of half size (`hw`, `hh`) around `c`, turned by (`cos`,
    /// `sin`), keeps `need` px from the line.
    pub fn clear(&self, c: P, hw: f64, hh: f64, cos: f64, sin: f64, need: f64) -> bool {
        let r = Rect::new(-hw, -hh, hw, hh);
        let (rx, ry) = (hw + need, hh + need);
        let Some(&first) = self.pts.first() else {
            return true;
        };
        let mut a = (first - c).unrotate(cos, sin);
        for &q in &self.pts[1..] {
            let b = (q - c).unrotate(cos, sin);
            let away = (a.x < -rx && b.x < -rx)
                || (a.x > rx && b.x > rx)
                || (a.y < -ry && b.y < -ry)
                || (a.y > ry && b.y > ry);
            if !away && crate::geom::dist_seg_rect(a, b, &r) < need {
                return false;
            }
            a = b;
        }
        true
    }

    /// How near the line comes to the label box of half size (`hw`, `hh`) around `c`,
    /// turned by (`cos`, `sin`): its distance (`reach` for a line at least that far
    /// away), and how far along the text its parts within `near` of the box run.
    #[allow(clippy::too_many_arguments)]
    pub fn near_label(
        &self,
        c: P,
        hw: f64,
        hh: f64,
        cos: f64,
        sin: f64,
        reach: f64,
        near: f64,
    ) -> (f64, f64) {
        let r = Rect::new(-hw, -hh, hw, hh);
        let (rx, ry) = (hw + reach, hh + reach);
        let (nx, ny) = (hw + near, hh + near);
        let Some(&first) = self.pts.first() else {
            return (reach, 0.0);
        };
        let mut best = reach;
        let (mut lo, mut hi) = (hw, -hw);
        let mut a = (first - c).unrotate(cos, sin);
        for &q in &self.pts[1..] {
            let b = (q - c).unrotate(cos, sin);
            let away = (a.x < -rx && b.x < -rx)
                || (a.x > rx && b.x > rx)
                || (a.y < -ry && b.y < -ry)
                || (a.y > ry && b.y > ry);
            if !away {
                best = crate::math::minf(best, crate::geom::dist_seg_rect(a, b, &r));
                if let Some((t0, t1)) = clip_seg(a, b, nx, ny) {
                    let (x0, x1) = (a.x + t0 * (b.x - a.x), a.x + t1 * (b.x - a.x));
                    lo = crate::math::minf(lo, crate::math::minf(x0, x1));
                    hi = crate::math::maxf(hi, crate::math::maxf(x0, x1));
                }
            }
            a = b;
        }
        let run = crate::math::minf(hi, hw) - crate::math::maxf(lo, -hw);
        (best, crate::math::maxf(run, 0.0))
    }

    /// The parts of the line's segments inside `r`.
    pub fn inside(&self, r: &Rect) -> Vec<(P, P)> {
        let part = |s: &[P]| crate::geom::seg_in_rect(s[0], s[1], r);
        self.pts.windows(2).filter_map(part).collect()
    }

    pub fn bbox(&self) -> Rect {
        crate::geom::bbox_of(&self.pts)
    }
}

/// Per-item resolved lengths (px).
#[derive(Clone, Debug)]
pub struct ItemLengths {
    pub padding: f64,
    /// `defaults.margin`: the space the label keeps from other items' marks.
    pub margin: f64,
    pub offset: f64,
    pub inner_padding: f64,
    pub max_distance: f64,
    pub min_distance: f64,
    pub leader_min: f64,
    pub leader_max: f64,
    pub anchor_gap: f64,
    /// The space the label's leader keeps from other marks and leaders (spec §7).
    pub clearance: f64,
    pub boundary_margin: f64,
    /// `placement.stub_length` and `placement.stub_reach` (spec §6.9).
    pub stub_length: f64,
    pub stub_reach: f64,
}

impl ItemLengths {
    /// The space the label keeps from other labels (spec §4.4).
    pub fn label_gap(&self) -> f64 {
        2.0 * self.margin
    }
}

/// Per-item lengths before resolution against the item's font size.
#[derive(Clone, Debug)]
pub struct ItemLengthSpec {
    pub padding: Length,
    pub margin: Length,
    pub offset: Length,
    pub inner_padding: Length,
    pub max_distance: Length,
    pub min_distance: Length,
    pub leader_min: Length,
    pub leader_max: Length,
    pub anchor_gap: Length,
    pub boundary_margin: Length,
    pub stub_length: Length,
    pub stub_reach: Length,
}

impl ItemLengthSpec {
    /// The lengths in px for a font size of `em` px.
    pub fn resolve(&self, em: f64) -> ItemLengths {
        let margin = self.margin.px(em);
        let max_distance = self.max_distance.px(em);
        ItemLengths {
            padding: self.padding.px(em),
            margin,
            offset: self.offset.px(em),
            inner_padding: self.inner_padding.px(em),
            max_distance,
            // (no ring lies beyond the largest distance)
            min_distance: self.min_distance.px(em).min(max_distance),
            leader_min: self.leader_min.px(em),
            leader_max: self.leader_max.px(em),
            anchor_gap: self.anchor_gap.px(em),
            // (not the margin's: with less, leaders crowd; with more, labels are lost)
            clearance: 0.4 * em,
            boundary_margin: self.boundary_margin.px(em),
            stub_length: self.stub_length.px(em),
            stub_reach: self.stub_reach.px(em),
        }
    }
}

/// Where a font class ends in the priority order (`first`): a number of items or a
/// share of all items.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum ClassEnd {
    Count(usize),
    Share(f64),
}

/// A font class (`priority.font_classes`, spec §9.4): the items up to rank `first`
/// (cumulative; `None` = all the rest) that no earlier class took get their label's text
/// scaled by `scale`, in `weight` when given.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct FontClass {
    pub first: Option<ClassEnd>,
    pub scale: f64,
    pub weight: Option<u16>,
}

impl FontClass {
    /// Parse one class object; `None` for invalid input (rejected by validation).
    pub fn from_value(v: &Value) -> Option<FontClass> {
        let first = match v.get("first") {
            None | Some(Value::Null) => None,
            Some(Value::Number(n)) => Some(ClassEnd::Count(n.as_f64()?.max(0.0) as usize)),
            Some(Value::String(s)) => {
                let pct: f64 = s.strip_suffix('%')?.parse().ok()?;
                Some(ClassEnd::Share(pct / 100.0))
            }
            _ => return None,
        };
        let scale = match v.get("scale") {
            None => 1.0,
            Some(x) => x.as_f64()?,
        };
        let weight = match v.get("weight") {
            None => None,
            Some(w) => Some(weight_of(w)?),
        };
        Some(FontClass {
            first,
            scale,
            weight,
        })
    }
}

/// `keep_with` membership.
#[derive(Clone, Debug, PartialEq)]
pub enum KeepWith {
    Set(String),
    Ids(Vec<String>),
}

/// A resolved item.
#[derive(Clone, Debug)]
pub struct Item {
    pub index: usize,
    /// Its place in the problem's `items`: beyond `index` after items without a label.
    pub input: usize,
    pub id: String,
    /// Reference point in canvas px.
    pub anchor: P,
    /// The labeled mark (for area anchors: the dot at the pole, unless `bare`; for line
    /// anchors: the one halfway along the line).
    pub shape: Shape,
    pub area: Option<Area>,
    /// An area without a dot: it is large enough to see, so the area itself is the mark
    /// (spec §6.5). `shape` is then where its leaders end, no mark that others avoid.
    pub bare: bool,
    pub line: Option<Line>,
    /// The view that the area or the line runs out of (spec §2.3): the label goes in it.
    pub view: Option<Rect>,
    /// Leaders attach at the tip (icon marks).
    pub tip: bool,
    /// The representative of a group: its own anchor, mark and `tip`. The three above are
    /// the group's.
    pub own: Option<(P, Shape, bool)>,
    pub label: LabelSpec,
    pub font: FontSel,
    pub len: ItemLengths,
    /// The lengths before resolution (resolved again when a font class rescales the item).
    pub len_spec: ItemLengthSpec,
    /// The scale of the item's font class (1 without one).
    pub class_scale: f64,
    pub models: Models,
    pub internal: InternalPolicy,
    /// An area or a line anchor whose label has no place in the area or along the line
    /// becomes a point (`placement.fallback`: `point`); `false`: it
    /// gets no label.
    pub fallback: bool,
    pub positions: Vec<Pos>,
    pub attrs: Value,
    pub explicit_priority: Option<f64>,
    pub explicit_tier: Option<i64>,
    pub required: bool,
    pub group: Option<String>,
    pub keep_with: Option<KeepWith>,
    /// `region`: the name of the item's home region (spec §4.8), else found on the map.
    pub region: Option<String>,
    /// Pole of inaccessibility of a polygon mark (computed on first use).
    pub pole: std::sync::OnceLock<P>,
}

impl Item {
    pub fn em(&self) -> f64 {
        self.font.size
    }

    /// An area or a line anchor: the label belongs to a polygon or a polyline, and
    /// `shape` is at most the dot of a label that fits nowhere in or along it.
    pub fn extended(&self) -> bool {
        self.area.is_some() || self.line.is_some()
    }

    /// An area or a line anchor whose label lies in the area or along the line or nowhere
    /// (`placement.fallback`: `none`).
    pub fn own_only(&self) -> bool {
        self.extended() && !self.fallback
    }

    /// The mark that others keep off: `None` for an area without a dot.
    pub fn mark(&self) -> Option<&Shape> {
        (!self.bare).then_some(&self.shape)
    }

    /// The distance of the label box `r` from what the item is on the drawing: its mark, or
    /// the area itself where that has none.
    pub fn dist_rect(&self, r: &Rect) -> f64 {
        match &self.area {
            Some(a) if self.bare => a.shape.dist_rect(r),
            _ => self.shape.dist_rect(r),
        }
    }

    /// Scale the label's text by `f` (font sizes, host-measured text sizes, wrap widths),
    /// in `weight` when given (a font class, spec §9.4). The item's font size scales with
    /// it, and so do its lengths given in em; lengths in px, icons and boxes keep their
    /// size.
    pub fn rescale(&mut self, f: f64, weight: Option<u16>) {
        fn text(t: &mut TextSpec, f: f64, weight: Option<u16>) {
            t.font.size *= f;
            if let Some(w) = weight {
                t.font.weight = w;
            }
            if let Some(mw) = t.wrap.as_mut().and_then(|w| w.max_width.as_mut()) {
                *mw *= f;
            }
            if let Some((w, h, _)) = t.explicit.as_mut() {
                *w *= f;
                *h *= f;
            }
        }
        self.font.size *= f;
        if let Some(w) = weight {
            self.font.weight = w;
        }
        match &mut self.label {
            LabelSpec::Text(t) => text(t, f, weight),
            LabelSpec::Composite { parts, .. } => {
                for p in parts {
                    if let PartSpec::Text(t) = p {
                        text(t, f, weight);
                    }
                }
            }
            LabelSpec::Fixed { .. } => {}
        }
        self.len = self.len_spec.resolve(self.font.size);
        self.class_scale *= f;
    }

    /// The point that a label of the item is reported with and that it moves with on a
    /// warm start (spec §11): the reference point. A label that is not `tied` to it by a
    /// leader or by the item's dot goes with the polygon, in the area, over its edge or
    /// beside its outline: where an own part has the reference point, which the smaller
    /// areas move, such a label has the polygon's pole.
    pub fn reported(&self, tied: bool) -> P {
        match &self.area {
            Some(a) if !tied && a.own.is_some() && self.own.is_none() => a.pole,
            _ => self.shape.reference(),
        }
    }

    /// The pole of inaccessibility of the mark (polygon marks; the reference point of
    /// other shapes), computed once.
    pub fn pole(&self) -> P {
        *self.pole.get_or_init(|| match &self.shape {
            Shape::Polygon(p) => crate::geom::polygon::polylabel(&p.rings, p.even_odd, 0.5).0,
            s => s.reference(),
        })
    }
}

/// A vector obstacle primitive in canvas px.
#[derive(Clone, Debug)]
pub enum Prim {
    Disc {
        c: P,
        r: f64,
    },
    Rect(Rect),
    Polygon {
        rings: Rings,
        even_odd: bool,
        bbox: Rect,
    },
    Polyline {
        points: Vec<P>,
        hw: f64,
        closed: bool,
    },
    Shape(Shape),
}

impl Prim {
    pub fn bbox(&self) -> Rect {
        match self {
            Prim::Disc { c, r } => Rect::from_center(*c, *r, *r),
            Prim::Rect(r) => *r,
            Prim::Polygon { bbox, .. } => *bbox,
            Prim::Polyline { points, hw, .. } => crate::geom::bbox_of(points).inflate(*hw),
            Prim::Shape(s) => s.bbox(),
        }
    }
}

/// A decoded raster source with its options.
pub struct RasterSrc {
    pub img: RgbaImage,
    pub opts: RasterOpts,
}

/// The leader that a warm-start label came with (spec §6.7).
#[derive(Clone, Debug)]
pub enum WarmLeader {
    Stub,
    /// That of a boundary label, by the side of its column (`boundary::side_code`).
    Column(u8),
    /// Those of a group's label, one to each member: they follow from the box.
    Members,
    /// One of the style in use, moved like the box.
    Line {
        pts: Vec<P>,
        /// The control points of a curved leader.
        curve: Option<[P; 3]>,
        underline: bool,
        fan: bool,
    },
}

impl WarmLeader {
    /// The leader of the warm-start placement `p` with the box `b`; that of a group's label
    /// by `leaders`.
    fn of(p: &Value, b: &Rect, style: LeaderStyle) -> Option<WarmLeader> {
        let model = p.get("model").and_then(|v| v.as_str());
        let members = p.get("leaders").and_then(|v| v.as_array());
        if model != Some("boundary") && members.is_some_and(|l| !l.is_empty()) {
            return Some(WarmLeader::Members);
        }
        let leader = p.get("leader")?;
        let points = |key: &str| leader.get(key).map(points_of).unwrap_or_default();
        let pts = points("points");
        if leader.get("stub").and_then(|v| v.as_bool()) == Some(true) {
            return Some(WarmLeader::Stub);
        }
        let port = *pts.last().filter(|_| pts.len() >= 2)?;
        if model == Some("boundary") {
            // (a leader comes through the side of the box that faces the picture, and goes on
            // to the edge of a round label)
            let d = port - b.center();
            return Some(WarmLeader::Column(
                if d.x.abs() * b.h() >= d.y.abs() * b.w() {
                    u8::from(d.x <= 0.0)
                } else {
                    2 + u8::from(d.y <= 0.0)
                },
            ));
        }
        let same = leader.get("style").and_then(|v| v.as_str()) == Some(style.name());
        same.then(|| WarmLeader::Line {
            pts,
            curve: points("curve").try_into().ok(),
            underline: points("underline").len() == 2,
            fan: model == Some("fan"),
        })
    }
}

/// The resolved problem.
pub struct Model {
    pub canvas: Option<Rect>,
    /// Labels must stay inside (canvas or region minus padding); `None` = unbounded.
    pub label_area: Option<Rect>,
    /// Leaders must stay inside (the canvas); `None` = unbounded.
    pub leader_area: Option<Rect>,
    /// Extent of the grid: the canvas, grown by `canvas.overscan` in a window (spec §2.3).
    pub extent: Rect,
    /// The canvas is a window on a larger drawing (`canvas.overscan`, spec §2.3).
    pub window: bool,
    /// In a window, the point items whose mark lies entirely beyond the working extent:
    /// they are not labeled, their marks count (spec §2.3).
    pub beyond: Vec<bool>,
    pub items: Vec<Item>,
    /// The items without a label (spec §5.1): not labeled, and no obstacles as items.
    pub unlabeled: Vec<Item>,
    /// Vector obstacle primitives (problem vector layers and SVG geometry) with their
    /// class (names shared between primitives).
    pub vector: Vec<(Arc<str>, Prim)>,
    pub rasters: Vec<RasterSrc>,
    /// The fills of the region map in paint order (spec §4.8).
    pub region_fills: Vec<RegionFill>,
    /// The named regions: name → region number.
    pub region_ids: BTreeMap<String, u32>,
    /// `canvas.background`: the backdrop where no raster lies.
    pub background: [u8; 3],
    pub avoid_label: serde_json::Map<String, Value>,
    pub avoid_leader: serde_json::Map<String, Value>,
    pub placement: PlacementOpts,
    pub leaders: LeaderOpts,
    pub weights: Weights,
    pub solver: SolverOpts,
    pub ladder: Vec<Step>,
    pub degrade: DegradeOpts,
    pub output: OutputOpts,
    pub omission: Omission,
    pub ties: Ties,
    pub max_labels: Option<usize>,
    /// `priority.font_classes`.
    pub font_classes: Vec<FontClass>,
    /// The font class of each item (set once the priorities are known).
    pub font_class: Vec<Option<usize>>,
    /// Priority key level of every item (spec §9.1; 0 = the most important), set with the
    /// font classes; empty before priorities are computed.
    pub key_level: Vec<usize>,
    /// Input coordinates to canvas px (spec §2.2).
    pub to_px: Affine,
    pub priority_value: Value,
    /// `auto` preset: (crowded fraction, models when crowded) unless the user set models.
    pub auto_crowded: Option<(f64, Models)>,
    pub grid_cell: Option<f64>,
    pub default_em: f64,
    pub shaping: String,
    pub warm: BTreeMap<String, Option<Rect>>,
    /// `warm_start.pin`: labels keep their warm-start boxes exactly where they still can
    /// (spec §10.1).
    pub warm_pin: bool,
    /// `warm_start.pin: "yield"`: pinned labels give way to more important items, and
    /// the `regions` class applies to them (spec §10.1).
    pub warm_yield: bool,
    /// The items whose warm-start placement says `pin: false`: warm-started, not pinned.
    pub warm_free: std::collections::BTreeSet<String>,
    /// The leader of each warm-start box (the entry's `leader`; spec §6.7).
    pub warm_leaders: BTreeMap<String, WarmLeader>,
    /// The items whose warm-start label came neither inside its area nor along its line (the
    /// entry's `model` is another one than `internal`; spec §6.7).
    pub warm_apart: std::collections::BTreeSet<String>,
    /// The rotation of each turned warm-start box (degrees, not 0).
    pub warm_rotation: BTreeMap<String, f64>,
    pub warnings: Vec<Issue>,
    /// Groups of items sharing one label: (representative, members incl. the representative).
    pub groups: Vec<(usize, Vec<usize>)>,
    /// For each item: the representative of its group (itself for representatives).
    pub group_of: Vec<Option<usize>>,
}

impl Model {
    /// Whether item `i` lies beyond the working extent of a window: it gets no label
    /// (reason `outside`), its mark counts (spec §2.3).
    #[inline]
    pub fn is_beyond(&self, i: usize) -> bool {
        self.beyond.get(i).copied().unwrap_or(false)
    }

    /// Whether the warm start has a label for item `i`: a placed one, with its box.
    #[inline]
    pub fn had_label(&self, i: usize) -> bool {
        matches!(self.warm.get(&self.items[i].id), Some(Some(_)))
    }

    /// Whether item `i` keeps its warm-start box in this solve (spec §10.1):
    /// `warm_start.pin`, and its placement does not say `pin: false`.
    #[inline]
    pub fn pins(&self, i: usize) -> bool {
        self.warm_pin && !self.warm_free.contains(&self.items[i].id)
    }

    /// Whether item `i` is free to take a better place than its warm-start box in a pinned
    /// solve (spec §10.1): its placement says `pin: false`.
    #[inline]
    pub fn frees(&self, i: usize) -> bool {
        self.warm_pin && self.warm_free.contains(&self.items[i].id)
    }

    /// Whether item `j` has a lower priority key than item `i` (spec §9.1): the
    /// `lower_items` policy applies to its mark for the labels and leaders of `i`.
    pub fn is_lower(&self, i: usize, j: usize) -> bool {
        !self.key_level.is_empty() && self.key_level[j] > self.key_level[i]
    }

    /// The representative of the group of item `j` (itself for a representative); `None`
    /// for an item without a group.
    #[inline]
    pub fn group_rep(&self, j: usize) -> Option<usize> {
        self.group_of.get(j).copied().flatten()
    }

    /// Whether another item represents the group of item `i`: its representative's label
    /// is its label.
    #[inline]
    pub fn is_group_member(&self, i: usize) -> bool {
        matches!(self.group_of.get(i), Some(Some(r)) if *r != i)
    }

    /// Members of the group represented by `rep` (empty if `rep` is not a representative).
    pub fn group_members(&self, rep: usize) -> &[usize] {
        self.groups
            .iter()
            .find(|g| g.0 == rep)
            .map(|g| g.1.as_slice())
            .unwrap_or(&[])
    }

    /// The anchor, the mark and the `tip` that a leader of item `i` belongs to: those of the
    /// group's `member` it goes to, or the item's.
    pub fn leader_mark(&self, i: usize, member: Option<u32>) -> (P, &Shape, bool) {
        let it = &self.items[member.map_or(i, |m| m as usize)];
        match &it.own {
            Some((anchor, shape, tip)) if member.is_some() => (*anchor, shape, *tip),
            _ => (it.anchor, &it.shape, it.tip),
        }
    }

    /// Whether the item's leaders start inside its mark, at the reference point (`attach:
    /// center` of a mark that is no icon, and every area without a dot): the first segment
    /// crosses the mark.
    pub fn starts_inside(&self, item: &Item) -> bool {
        !item.tip && (item.bare || self.leaders.attach == Attach::Center)
    }
}

/// A model-building failure (the problem passed validation but cannot be solved).
#[derive(Clone, Debug)]
pub struct BuildError {
    pub pointer: String,
    pub code: String,
    pub message: String,
}

fn err(pointer: impl Into<String>, code: &str, message: impl Into<String>) -> BuildError {
    BuildError {
        pointer: pointer.into(),
        code: code.to_string(),
        message: message.into(),
    }
}

pub fn points_of(v: &Value) -> Vec<P> {
    v.as_array()
        .map(|a| {
            a.iter()
                .filter_map(|q| Some(P::new(q.get(0)?.as_f64()?, q.get(1)?.as_f64()?)))
                .collect()
        })
        .unwrap_or_default()
}

fn weight_of(v: &Value) -> Option<u16> {
    match v {
        Value::Number(n) => n.as_f64().map(|w| w.clamp(1.0, 1000.0) as u16),
        Value::String(s) if s == "bold" => Some(700),
        Value::String(s) if s == "normal" => Some(400),
        _ => None,
    }
}

/// Merge a font object over a base font.
fn font_over(base: &FontSel, v: Option<&Value>) -> FontSel {
    let mut f = base.clone();
    if let Some(Value::Object(o)) = v {
        if let Some(s) = o.get("family").and_then(|x| x.as_str()) {
            if !s.eq_ignore_ascii_case(&f.family) {
                f.file = None; // the other family's
            }
            f.family = s.to_string();
        }
        if let Some(s) = o.get("size").and_then(|x| x.as_f64()) {
            f.size = s;
        }
        if let Some(w) = o.get("weight").and_then(weight_of) {
            f.weight = w;
        }
        if let Some(s) = o.get("style").and_then(|x| x.as_str()) {
            f.italic = s == "italic";
        }
        if let Some(s) = o.get("line_height").and_then(|x| x.as_f64()) {
            f.line_height = s;
        }
        match o.get("file") {
            Some(Value::String(s)) => f.file = Some(s.as_str().into()),
            Some(Value::Null) => f.file = None,
            _ => {}
        }
    }
    f
}

fn as_list(v: Option<&Value>) -> Vec<&Value> {
    match v {
        Some(Value::Array(a)) => a.iter().collect(),
        Some(o @ Value::Object(_)) => vec![o],
        _ => vec![],
    }
}

/// Decode `data:` URLs (base64) into bytes.
pub fn data_url_bytes(s: &str) -> Option<Vec<u8>> {
    let rest = s.strip_prefix("data:")?;
    let comma = rest.find(',')?;
    let (meta, data) = (&rest[..comma], &rest[comma + 1..]);
    if meta.ends_with(";base64") {
        base64_decode(data)
    } else {
        Some(percent_decode(data))
    }
}

fn percent_decode(s: &str) -> Vec<u8> {
    let b = s.as_bytes();
    let hex = |i: usize| b.get(i).and_then(|&c| char::from(c).to_digit(16));
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        match (b[i], hex(i + 1), hex(i + 2)) {
            (b'%', Some(high), Some(low)) => {
                out.push((high * 16 + low) as u8);
                i += 3;
            }
            (c, ..) => {
                out.push(c);
                i += 1;
            }
        }
    }
    out
}

/// Minimal base64 decoder (standard and URL-safe alphabets, whitespace ignored).
pub fn base64_decode(s: &str) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(s.len() * 3 / 4);
    let mut buf = 0u32;
    let mut bits = 0;
    for c in s.bytes() {
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' | b'-' => 62,
            b'/' | b'_' => 63,
            b'=' => break,
            b' ' | b'\n' | b'\r' | b'\t' => continue,
            _ => return None,
        } as u32;
        buf = (buf << 6) | v;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((buf >> bits) as u8);
        }
    }
    Some(out)
}

/// Build the model. `problem` must have passed `validate`.
pub fn build(problem: &Value, env: &dyn Env) -> Result<Model, BuildError> {
    let mut m = build_raw(problem, env, false)?;
    resolve_groups(&mut m);
    Ok(m)
}

/// Build the model for the debug overlay, which draws no images and so needs none. Only the
/// size of the first one counts, where the problem has no `canvas`: that is the canvas then.
pub fn build_for_overlay(problem: &Value, env: &dyn Env) -> Result<Model, BuildError> {
    let mut m = build_raw(problem, env, true)?;
    resolve_groups(&mut m);
    Ok(m)
}

/// The groups of two items or more: (representative, members incl. the representative), by
/// representative.
fn groups_of(items: &[Item]) -> Vec<(usize, Vec<usize>)> {
    let mut by_name: BTreeMap<&str, Vec<usize>> = BTreeMap::new();
    for it in items {
        if let Some(g) = &it.group {
            by_name.entry(g.as_str()).or_default().push(it.index);
        }
    }
    let mut groups: Vec<(usize, Vec<usize>)> = by_name
        .into_values()
        .filter(|v| v.len() >= 2)
        .map(|v| (v[0], v))
        .collect();
    crate::sort::sort_by_key(&mut groups, |g| g.0);
    groups
}

/// The items to label, renumbered, and those without a label (spec §5.1): with a blank
/// label, and in a group when every member's is blank. `items` were built from `problem`.
fn split_unlabeled(problem: &Value, items: Vec<Item>) -> (Vec<Item>, Vec<Item>) {
    let mut blank: Vec<bool> = items
        .iter()
        .map(|it| is_blank_label(&problem["items"][it.input]["label"]))
        .collect();
    if !blank.contains(&true) {
        return (items, Vec::new());
    }
    for (_, members) in groups_of(&items) {
        let all = members.iter().all(|&k| blank[k]);
        for k in members {
            blank[k] = all;
        }
    }
    let (unlabeled, mut labeled): (Vec<Item>, Vec<Item>) =
        items.into_iter().partition(|it| blank[it.index]);
    for (k, it) in labeled.iter_mut().enumerate() {
        it.index = k;
    }
    (labeled, unlabeled)
}

/// The anchor of a group's label: the mean of its members' anchors.
fn centroid_of(items: &[Item], members: &[usize]) -> P {
    let sum = members
        .iter()
        .fold(P::new(0.0, 0.0), |c, &k| c + items[k].anchor);
    sum * (1.0 / members.len() as f64)
}

/// Merge items sharing a `group` id into one label (docs/reference/problem.md): the first member
/// (input order) represents the group; its mark becomes the convex hull of all member
/// marks, its anchor their centroid, and its text lists the distinct member texts.
fn resolve_groups(m: &mut Model) {
    let n = m.items.len();
    m.group_of = vec![None; n];
    let groups = groups_of(&m.items);
    for (rep, members) in &groups {
        let mut pts: Vec<P> = Vec::new();
        for &k in members {
            pts.extend(m.items[k].shape.outline());
            m.group_of[k] = Some(*rep);
        }
        let centroid = centroid_of(&m.items, members);
        let hull = polygon::convex_hull(&pts);
        let shape = if hull.len() >= 3 {
            Shape::polygon(vec![hull], false, centroid)
        } else {
            Shape::circle(centroid, 2.0)
        };
        let texts: Vec<String> = {
            let mut t: Vec<String> = Vec::new();
            for &k in members {
                let s = m.items[k].label.text();
                if !s.chars().all(char::is_whitespace) && !t.contains(&s) {
                    t.push(s);
                }
            }
            t
        };
        let r = &mut m.items[*rep];
        r.own = Some((r.anchor, std::mem::replace(&mut r.shape, shape), r.tip));
        r.anchor = centroid;
        r.tip = false;
        if let LabelSpec::Text(t) = &mut r.label {
            // (a representative without a text of its own takes the others')
            if !texts.is_empty() && texts != [t.text.as_str()] && t.explicit.is_none() {
                t.text = texts.join(", ");
                t.alternatives.clear();
            }
        }
    }
    m.groups = groups;
}

fn build_raw(problem: &Value, env: &dyn Env, overlay: bool) -> Result<Model, BuildError> {
    let o = Opts::new(problem);
    let mut warnings = Vec::new();
    let default_font = FontSel {
        family: o.string("defaults.font.family"),
        weight: weight_of(&o.get("defaults.font.weight")).unwrap_or(400),
        italic: o.string("defaults.font.style") == "italic",
        size: o.f64("defaults.font.size"),
        line_height: o.f64("defaults.font.line_height"),
        file: o.get("defaults.font.file").as_str().map(Arc::from),
    };
    let default_em = default_font.size;

    // --- rasters (decoded first: they may define the canvas) ---
    let mut rasters = Vec::new();
    let empty_src = Value::Object(Default::default());
    let mut raster_list = as_list(lookup(problem, "obstacles.raster"));
    let mut override_img = env.raster_override();
    // (an image of the host's that the problem does not mention: with the default options)
    let bare = override_img.is_some() && raster_list.is_empty();
    if bare {
        raster_list.push(&empty_src);
    }
    if overlay {
        raster_list.truncate(usize::from(problem.get("canvas").is_none()));
    }
    for (i, src) in raster_list.iter().enumerate() {
        if let Some(img) = override_img.take() {
            let opts = raster_opts(src, "/obstacles/raster")?;
            rasters.push(RasterSrc { img, opts });
            continue;
        }
        let ptr = format!(
            "/obstacles/raster{}",
            if problem
                .pointer("/obstacles/raster")
                .map(|v| v.is_array())
                .unwrap_or(false)
            {
                format!("/{i}")
            } else {
                String::new()
            }
        );
        // decoding errors keep the raster crate's code when it is `unsupported`
        let raster_err = |at: String, e: la_raster::RasterError| {
            let code = if e.kind == la_raster::RasterErrorKind::Unsupported {
                "unsupported"
            } else {
                "invalid_value"
            };
            err(at, code, format!("{} ({})", e.message, e.code()))
        };
        let img = if let Some(rgba) = src.get("rgba") {
            let w = uint(&rgba["width"]).unwrap_or(0) as u32;
            let h = uint(&rgba["height"]).unwrap_or(0) as u32;
            if overlay {
                RgbaImage {
                    width: w,
                    height: h,
                    data: Vec::new(),
                }
            } else {
                la_raster::rgba_from_base64(w, h, rgba["data"].as_str().unwrap_or(""))
                    .map_err(|e| raster_err(format!("{ptr}/rgba/data"), e))?
            }
        } else {
            let s = src["source"].as_str().unwrap_or("");
            if s.starts_with("data:") || is_base64(s) {
                la_raster::decode_source(s).map_err(|e| raster_err(format!("{ptr}/source"), e))?
            } else {
                let bytes = env
                    .read_file(s)
                    .map_err(|m| err(format!("{ptr}/source"), "invalid_value", m))?;
                la_raster::decode(&bytes).map_err(|e| raster_err(format!("{ptr}/source"), e))?
            }
        };
        let opts = raster_opts(src, &ptr)?;
        rasters.push(RasterSrc { img, opts });
    }

    // --- canvas ---
    let mut canvas: Option<Rect> = problem.get("canvas").map(|c| {
        Rect::new(
            0.0,
            0.0,
            c["width"].as_f64().unwrap_or(0.0),
            c["height"].as_f64().unwrap_or(0.0),
        )
    });
    if canvas.is_none() {
        if let Some(r) = rasters.first() {
            canvas = Some(Rect::new(
                0.0,
                0.0,
                r.img.width as f64 / r.opts.scale,
                r.img.height as f64 / r.opts.scale,
            ));
        }
    }

    // --- SVG documents ---
    let mut svgs: Vec<(Box<dyn SvgDoc>, &Value, String)> = Vec::new();
    let svg_list = as_list(lookup(problem, "obstacles.svg"));
    let svg_is_array = problem
        .pointer("/obstacles/svg")
        .map(|v| v.is_array())
        .unwrap_or(false);
    for (i, src) in svg_list.iter().enumerate() {
        let ptr = format!(
            "/obstacles/svg{}",
            if svg_is_array {
                format!("/{i}")
            } else {
                String::new()
            }
        );
        let Some(backend) = env.svg() else {
            return Err(err(
                ptr,
                "unsupported",
                "SVG backgrounds need an SVG backend (not available in this build)",
            ));
        };
        let (markup, at) = match (
            src.get("source").and_then(|s| s.as_str()),
            src.get("path").and_then(|s| s.as_str()),
        ) {
            (None, Some(p)) => {
                let at = format!("{ptr}/path");
                let b = env
                    .read_file(p)
                    .map_err(|m| err(at.clone(), "invalid_value", m))?;
                (String::from_utf8_lossy(&b).into_owned(), at)
            }
            (s, _) => (s.unwrap_or("").to_string(), format!("{ptr}/source")),
        };
        let tol = source_opt(src, "obstacles.svg", "tolerance")
            .as_f64()
            .unwrap_or(0.25);
        // SVG text is measured with the bundled fonts (simple shaping); its boxes span their
        // ascender and descender (the same for every bundled font), like label boxes
        let book = crate::fonts::bundled_fonts();
        let measure = |t: &str, size: f64, fam: &str, w: u16| {
            book.font(book.resolve(fam, w, false)).width(t, size)
        };
        let font = book.font(book.resolve("default", 400, false));
        let upm = f64::from(font.units_per_em());
        let (ascent, descent) = (
            f64::from(font.ascender()) / upm,
            -f64::from(font.descender()) / upm,
        );
        let doc = backend
            .load(
                &markup,
                canvas.map(|c| (c.w(), c.h())),
                tol,
                &measure,
                ascent,
                descent,
            )
            .map_err(|m| err(at.clone(), "invalid_value", m))?;
        // each once: an icon that is missing may be used a thousand times
        let mut told = HashSet::new();
        for (code, message) in doc.warnings() {
            if told.insert(message.clone()) {
                warnings.push(Issue::new(at.clone(), &code, message));
            }
        }
        if canvas.is_none() {
            let (w, h) = doc.size();
            canvas = Some(Rect::new(0.0, 0.0, w, h));
        }
        svgs.push((doc, *src, ptr));
    }

    // --- coordinates ---
    let mut to_px = match problem.get("transform").and_then(|t| t.as_array()) {
        Some(t) if t.len() == 6 => {
            let v: Vec<f64> = t.iter().map(|x| x.as_f64().unwrap_or(0.0)).collect();
            Affine([v[0], v[1], v[2], v[3], v[4], v[5]])
        }
        _ => Affine::IDENTITY,
    };
    if o.string("y_axis") == "up" {
        let h = canvas.map(|c| c.h()).unwrap_or(0.0);
        to_px = to_px.then(&Affine([1.0, 0.0, 0.0, -1.0, 0.0, h]));
    }

    // --- label area and views ---
    // a window (spec §2.3): the canvas shows part of a larger drawing, and the working
    // extent reaches `canvas.overscan` beyond its edges
    let overscan = match problem.get("canvas") {
        Some(_) => Length::from_value(&o.get("canvas.overscan"))
            .map(|l| crate::math::maxf(l.px(default_em), 0.0)),
        None => None,
    };
    let around = canvas.map(|c| c.inflate(overscan.unwrap_or(0.0)));
    let allow_outside = o.bool("canvas.allow_outside");
    let pad = o.length("canvas.padding").px(default_em);
    let region = problem
        .pointer("/canvas/region")
        .and_then(|r| r.as_array())
        .and_then(|r| {
            let v: Vec<f64> = r.iter().filter_map(|x| x.as_f64()).collect();
            (v.len() == 4).then(|| Rect::xywh(v[0], v[1], v[2], v[3]))
        });
    // the canvas bounds the labels and the leaders, unless it is a window: then only a
    // region bounds the labels (the drawing's own bounds)
    let window = overscan.is_some();
    let label_area = match (canvas, allow_outside) {
        (Some(_), false) if window => region.map(|r| r.inflate(-pad)),
        (Some(c), false) => {
            let base = region.unwrap_or(c);
            Some(base.inflate(-pad))
        }
        _ => None,
    };
    let leader_area = if allow_outside || window {
        None
    } else {
        canvas
    };
    // the view that an area with this pole or a line runs out of (spec §2.3)
    let hard_edge = o.map("avoid.label").get("canvas_edge") == Some(&Value::from("hard"));
    let bounds = label_area.filter(|_| hard_edge);
    let view_of = |pole: Option<P>| -> Option<Rect> {
        let near = around.filter(|e| pole.is_some_and(|p| e.contains_point(p)));
        match (near.or(canvas).filter(|_| window), bounds) {
            (Some(s), Some(b)) => Some(s.intersection(&b)),
            (Some(r), None) | (None, Some(r)) => Some(r),
            (None, None) => None,
        }
    };

    // --- items ---
    let mut curve_points = path::MAX_CURVE_POINTS;
    let items_json: &[Value] = problem
        .get("items")
        .and_then(|v| v.as_array())
        .map(|v| v.as_slice())
        .unwrap_or(&[]);
    let global_models = Models::from_names(&o.strings("placement.models"));
    let user_set_models = lookup(problem, "placement.models").is_some();
    let mut items = Vec::with_capacity(items_json.len());
    let mut used_svg_ids: Vec<String> = Vec::new();
    let auto_marks = svg_list.iter().any(|s| {
        source_opt(s, "obstacles.svg", "auto_mark_items")
            .as_bool()
            .unwrap_or(false)
    });
    let item_defaults = ItemDefaults::new(&o);
    let areas = area_poles(items_json, &to_px, &|pole| view_of(pole).or(canvas));
    for (i, (it, area)) in items_json.iter().zip(areas).enumerate() {
        let ptr = format!("/items/{i}");
        let item = build_item(
            i,
            it,
            area,
            &ptr,
            &item_defaults,
            &default_font,
            &to_px,
            &svgs,
            auto_marks,
            &mut used_svg_ids,
            global_models,
            &mut curve_points,
            &mut warnings,
        )?;
        items.push(item);
    }
    let (mut items, unlabeled) = split_unlabeled(problem, items);

    // --- vector obstacles ---
    let mut vector: Vec<(Arc<str>, Prim)> = Vec::new();
    // one shared name per class (primitives come by the thousand)
    let mut class_names: Vec<Arc<str>> = Vec::new();
    let mut intern = |name: &str| -> Arc<str> {
        if let Some(a) = class_names.iter().find(|a| &***a == name) {
            return a.clone();
        }
        let a: Arc<str> = Arc::from(name);
        class_names.push(a.clone());
        a
    };
    for layer in lookup(problem, "obstacles.vector")
        .and_then(|v| v.as_array())
        .into_iter()
        .flatten()
    {
        // a region layer without a class only paints the region map
        let Some(class) = layer.get("class").and_then(|c| c.as_str()) else {
            continue;
        };
        let class = intern(class);
        let r = source_opt(layer, "obstacles.vector", "r")
            .as_f64()
            .unwrap_or(2.0);
        let width = source_opt(layer, "obstacles.vector", "width")
            .as_f64()
            .unwrap_or(1.0);
        let even_odd =
            source_opt(layer, "obstacles.vector", "fill_rule").as_str() == Some("evenodd");
        for p in points_of(layer.get("points").unwrap_or(&Value::Null)) {
            vector.push((
                class.clone(),
                Prim::Disc {
                    c: to_px.apply(p),
                    r,
                },
            ));
        }
        for c in layer
            .get("circles")
            .and_then(|v| v.as_array())
            .into_iter()
            .flatten()
        {
            let (x, y, cr) = (
                c[0].as_f64().unwrap_or(0.0),
                c[1].as_f64().unwrap_or(0.0),
                c[2].as_f64().unwrap_or(0.0),
            );
            vector.push((
                class.clone(),
                Prim::Disc {
                    c: to_px.apply(P::new(x, y)),
                    r: cr,
                },
            ));
        }
        for pl in layer
            .get("polylines")
            .and_then(|v| v.as_array())
            .into_iter()
            .flatten()
        {
            let pts: Vec<P> = points_of(pl).into_iter().map(|p| to_px.apply(p)).collect();
            vector.push((
                class.clone(),
                Prim::Polyline {
                    points: pts,
                    hw: width * 0.5,
                    closed: false,
                },
            ));
        }
        for pg in layer
            .get("polygons")
            .and_then(|v| v.as_array())
            .into_iter()
            .flatten()
        {
            let ring: Vec<P> = points_of(pg).into_iter().map(|p| to_px.apply(p)).collect();
            let bbox = crate::geom::bbox_of(&ring);
            vector.push((
                class.clone(),
                Prim::Polygon {
                    rings: vec![ring].into(),
                    even_odd,
                    bbox,
                },
            ));
        }
        for rc in layer
            .get("rects")
            .and_then(|v| v.as_array())
            .into_iter()
            .flatten()
        {
            let v: Vec<f64> = rc
                .as_array()
                .into_iter()
                .flatten()
                .map(|x| x.as_f64().unwrap_or(0.0))
                .collect();
            if v.len() == 4 {
                let a = to_px.apply(P::new(v[0], v[1]));
                let b = to_px.apply(P::new(v[0] + v[2], v[1] + v[3]));
                if to_px.0[1] == 0.0 && to_px.0[2] == 0.0 {
                    vector.push((
                        class.clone(),
                        Prim::Rect(Rect::new(
                            a.x.min(b.x),
                            a.y.min(b.y),
                            a.x.max(b.x),
                            a.y.max(b.y),
                        )),
                    ));
                } else {
                    let ring: Vec<P> = [
                        P::new(v[0], v[1]),
                        P::new(v[0] + v[2], v[1]),
                        P::new(v[0] + v[2], v[1] + v[3]),
                        P::new(v[0], v[1] + v[3]),
                    ]
                    .iter()
                    .map(|p| to_px.apply(*p))
                    .collect();
                    let bbox = crate::geom::bbox_of(&ring);
                    vector.push((
                        class.clone(),
                        Prim::Polygon {
                            rings: vec![ring].into(),
                            even_odd: false,
                            bbox,
                        },
                    ));
                }
            }
        }
        for sh in layer
            .get("shapes")
            .and_then(|v| v.as_array())
            .into_iter()
            .flatten()
        {
            let at = to_px.apply(P::new(
                sh["x"].as_f64().unwrap_or(0.0),
                sh["y"].as_f64().unwrap_or(0.0),
            ));
            let (shape, _) = mark_shape(
                sh,
                at,
                &to_px,
                &[],
                &mut curve_points,
                &mut warnings,
                "/obstacles/vector",
            )?;
            vector.push((class.clone(), Prim::Shape(shape)));
        }
    }
    // SVG geometry
    let preset_rules: Vec<(String, String)> = o
        .preset
        .and_then(|p| p.get("svg_classes"))
        .and_then(|v| v.as_array())
        .map(|a| {
            a.iter()
                .filter_map(|r| {
                    Some((
                        r.get("selector")?.as_str()?.to_string(),
                        r.get("class")?.as_str()?.to_string(),
                    ))
                })
                .collect()
        })
        .unwrap_or_default();
    // the marks of the items without a label (spec §5.1)
    for it in unlabeled.iter().filter(|it| !it.extended()) {
        vector.push((intern("points"), Prim::Shape(it.shape.clone())));
    }
    // `points`, `ink` and `text`: not every background has them (an image has no points)
    let root = problem.as_object();
    let mut given = root.map(source_classes).unwrap_or_default();
    if bare {
        given.insert("ink".into());
    }
    let background = !rasters.is_empty() || !svgs.is_empty();
    for section in ["label", "leader"] {
        for class in ["points", "ink", "text"] {
            let blank = class == "points" && !unlabeled.is_empty();
            if !background || given.contains(class) || blank {
                continue;
            }
            let value = problem.pointer(&format!("/avoid/{section}/{class}"));
            if value.is_some_and(|v| v != "ignore") {
                warnings.push(unknown_class(section, class, &given));
            }
        }
    }
    for (doc, src, ptr) in &svgs {
        let rules: Vec<(String, String)> = match src.get("classes").and_then(|v| v.as_array()) {
            Some(a) => a
                .iter()
                .filter_map(|r| {
                    Some((
                        r.get("selector")?.as_str()?.to_string(),
                        r.get("class")?.as_str()?.to_string(),
                    ))
                })
                .collect(),
            None => preset_rules.clone(),
        };
        let geoms = doc
            .classify(&rules, &used_svg_ids)
            .map_err(|(ri, m)| err(format!("{ptr}/classes/{ri}/selector"), "pattern", m))?;
        for (class, g) in geoms {
            vector.push((intern(&class), geom_to_prim(g)));
        }
    }

    // --- regions (spec §4.8): the SVG sources, then the vector layers, in paint order ---
    let mut regions = Regions::default();
    for (si, (doc, src, ptr)) in svgs.iter().enumerate() {
        let (rules, rule_ptr) = region_rules(src.get("regions"), ptr);
        if rules.is_empty() {
            continue;
        }
        let selectors: Vec<String> = rules.iter().map(|r| r.0.clone()).collect();
        let fills = doc
            .regions(&selectors)
            .map_err(|(ri, m)| err(rule_ptr(ri), "pattern", m))?;
        for f in fills {
            let region = match &rules[f.rule].1 {
                RegionKind::None => continue,
                RegionKind::Open => 0,
                RegionKind::Named(n) => regions.named(n),
                RegionKind::Each => match &f.id {
                    Some(id) => regions.named(id),
                    None => regions.element(si, f.element),
                },
            };
            regions.fills.push(RegionFill {
                region,
                rings: f.rings,
                even_odd: f.even_odd,
            });
        }
    }
    for layer in lookup(problem, "obstacles.vector")
        .and_then(|v| v.as_array())
        .into_iter()
        .flatten()
    {
        let kind = match layer.get("region").and_then(|r| r.as_str()) {
            Some(r) => RegionKind::parse(r),
            None => continue,
        };
        let even_odd =
            source_opt(layer, "obstacles.vector", "fill_rule").as_str() == Some("evenodd");
        let mut fills: Vec<(Vec<Vec<P>>, bool)> = Vec::new();
        for pg in layer
            .get("polygons")
            .and_then(|v| v.as_array())
            .into_iter()
            .flatten()
        {
            let ring: Vec<P> = points_of(pg).into_iter().map(|p| to_px.apply(p)).collect();
            fills.push((vec![ring], even_odd));
        }
        for rc in layer
            .get("rects")
            .and_then(|v| v.as_array())
            .into_iter()
            .flatten()
        {
            let v: Vec<f64> = rc
                .as_array()
                .into_iter()
                .flatten()
                .map(|x| x.as_f64().unwrap_or(0.0))
                .collect();
            if v.len() == 4 {
                let ring: Vec<P> = [
                    P::new(v[0], v[1]),
                    P::new(v[0] + v[2], v[1]),
                    P::new(v[0] + v[2], v[1] + v[3]),
                    P::new(v[0], v[1] + v[3]),
                ]
                .iter()
                .map(|p| to_px.apply(*p))
                .collect();
                fills.push((vec![ring], false));
            }
        }
        for c in layer
            .get("circles")
            .and_then(|v| v.as_array())
            .into_iter()
            .flatten()
        {
            let at = to_px.apply(P::new(
                c[0].as_f64().unwrap_or(0.0),
                c[1].as_f64().unwrap_or(0.0),
            ));
            let shape = Shape::circle(at, c[2].as_f64().unwrap_or(0.0));
            fills.push((shape.outline_rings(), false));
        }
        for sh in layer
            .get("shapes")
            .and_then(|v| v.as_array())
            .into_iter()
            .flatten()
        {
            let at = to_px.apply(P::new(
                sh["x"].as_f64().unwrap_or(0.0),
                sh["y"].as_f64().unwrap_or(0.0),
            ));
            // (its warnings were reported with the layer's obstacles, if it has a class)
            let (shape, _) = mark_shape(
                sh,
                at,
                &to_px,
                &[],
                &mut curve_points,
                &mut Vec::new(),
                "/obstacles/vector",
            )?;
            let eo = matches!(&shape, Shape::Polygon(p) if p.even_odd);
            fills.push((shape.outline_rings(), eo));
        }
        let named = match &kind {
            RegionKind::Named(n) => Some(regions.named(n)),
            _ => None,
        };
        for (rings, even_odd) in fills {
            let region = match &kind {
                RegionKind::None => continue,
                RegionKind::Open => 0,
                RegionKind::Named(_) => named.unwrap_or(0),
                RegionKind::Each => regions.anonymous(),
            };
            regions.fills.push(RegionFill {
                region,
                rings,
                even_odd,
            });
        }
    }
    // an item's home region by name must exist
    for it in &items {
        if let Some(name) = &it.region {
            if !regions.ids.contains_key(name) {
                warnings.push(Issue::new(
                    format!("/items/{}/region", it.input),
                    "unknown_region",
                    format!(
                        "no region is named '{name}': the item's home is the region at its anchor"
                    ),
                ));
            }
        }
    }

    // --- extent ---
    // the outer rings of the ladder's `distant:f` steps reach f times as far (spec §6.4)
    let reach = o
        .strings("degrade")
        .iter()
        .filter_map(|s| match Step::parse(s) {
            Some(Step::Far(f)) => Some(f),
            _ => None,
        })
        .fold(1.0, crate::math::maxf);
    let max_dist_global = o.length("placement.max_distance").px(default_em) * reach;
    let extent = match around {
        Some(e) => e,
        None => {
            let mut bb = Rect::EMPTY;
            for it in &items {
                bb = bb.union(&it.shape.bbox());
                if let Some(a) = &it.area {
                    bb = bb.union(&a.shape.bbox());
                }
                if let Some(l) = &it.line {
                    bb = bb.union(&l.bbox());
                }
            }
            for (_, p) in &vector {
                bb = bb.union(&p.bbox());
            }
            if bb.is_empty() {
                bb = Rect::new(0.0, 0.0, 1.0, 1.0);
            }
            let grow = max_dist_global.max(20.0 * default_em);
            bb.inflate(grow)
        }
    };

    // --- the views that areas and lines run out of (spec §2.3) ---
    for it in &mut items {
        let Some(view) = view_of(it.area.as_ref().map(|a| a.pole)) else {
            continue;
        };
        if let Some(a) = &mut it.area {
            a.part = a.part_in(&view);
        }
        let runs_out = match (&it.area, &it.line) {
            (Some(a), _) => a.part.is_some(),
            (_, Some(l)) => !view.contains_rect(&l.bbox()),
            _ => false,
        };
        it.view = runs_out.then_some(view);
    }

    // --- priority options ---
    let omission = match o.string("priority.omission").as_str() {
        "prefix" => Omission::Prefix,
        _ => Omission::Strict,
    };
    let ties_s = o.string("priority.ties");
    let solver = SolverOpts::from(&o);
    let ties = match ties_s.as_str() {
        "id" => Ties::Id,
        "anchor_x" => Ties::AnchorX,
        _ => Ties::InputOrder,
    };

    // --- ladder ---
    let mut ladder: Vec<Step> = o
        .strings("degrade")
        .iter()
        .filter_map(|s| Step::parse(s))
        .collect();
    // (`omit` gives up: no step after it runs)
    if let Some(end) = ladder.iter().position(|s| *s == Step::Omit) {
        ladder.truncate(end + 1);
    }

    // --- auto preset ---
    let auto_crowded = if o.preset_name == "auto" && !user_set_models {
        o.preset.and_then(|p| p.get("auto")).map(|a| {
            let f = a
                .get("crowded_fraction")
                .and_then(|v| v.as_f64())
                .unwrap_or(0.3);
            let names: Vec<String> = a
                .get("crowded_models")
                .and_then(|v| v.as_array())
                .map(|x| {
                    x.iter()
                        .filter_map(|s| s.as_str().map(str::to_string))
                        .collect()
                })
                .unwrap_or_default();
            (f, Models::from_names(&names))
        })
    } else {
        None
    };

    // --- warm start ---
    // a box that comes with the anchor it was placed for moves with the item's anchor
    // (spec §6.7): the previous result can be passed as it is. A label that neither a
    // leader nor the item's dot ties to the reference point is reported with another point
    // where the item has an own part. (Inserted one by one: a map that is collected sorts
    // with a copy of the standard sort of its own.)
    let mut refs: BTreeMap<&str, P> = BTreeMap::new();
    let mut free: BTreeMap<&str, P> = BTreeMap::new();
    for it in &items {
        let (tied, p) = (it.shape.reference(), it.reported(false));
        refs.insert(&it.id, tied);
        if p != tied {
            free.insert(&it.id, p);
        }
    }
    // (a group's label is placed for, and reported with, the middle of its members)
    for (rep, members) in groups_of(&items) {
        refs.insert(&items[rep].id, centroid_of(&items, &members));
    }
    let leaders = LeaderOpts::from(&o);
    let mut warm = BTreeMap::new();
    let mut warm_leaders = BTreeMap::new();
    let mut warm_rotation = BTreeMap::new();
    let mut warm_free = std::collections::BTreeSet::new();
    let mut warm_apart = std::collections::BTreeSet::new();
    for p in lookup(problem, "warm_start.placements")
        .and_then(|v| v.as_array())
        .into_iter()
        .flatten()
    {
        if let Some(id) = p.get("id").and_then(|v| v.as_str()) {
            let placed = p.get("placed").and_then(|v| v.as_bool()).unwrap_or(true);
            let b = p.get("box").and_then(|b| {
                Some(Rect::xywh(
                    b.get("x")?.as_f64()?,
                    b.get("y")?.as_f64()?,
                    b.get("w")?.as_f64()?,
                    b.get("h")?.as_f64()?,
                ))
            });
            let mut leader = b.and_then(|b| WarmLeader::of(p, &b, leaders.style));
            let model = p.get("model").and_then(|v| v.as_str());
            let tied = p.get("leader").is_some_and(|l| !l.is_null())
                || p.get("dot").and_then(|v| v.as_bool()) == Some(true);
            let shift = p
                .get("anchor")
                .and_then(points_of_single)
                .zip(free.get(id).filter(|_| !tied).or(refs.get(id)))
                .map(|(a, r)| *r - a)
                .filter(|d| d.x.is_finite() && d.y.is_finite())
                // (a column stays in its margin: its labels move along it)
                .map(|d| match leader {
                    Some(WarmLeader::Column(0 | 1)) => P::new(0.0, d.y),
                    Some(WarmLeader::Column(_)) => P::new(d.x, 0.0),
                    _ => d,
                });
            let b = match (b, shift) {
                (Some(b), Some(d)) => Some(b.translate(d)),
                (b, _) => b,
            };
            if let (Some(WarmLeader::Line { pts, curve, .. }), Some(d)) = (&mut leader, shift) {
                for q in pts.iter_mut().chain(curve.iter_mut().flatten()) {
                    *q = *q + d;
                }
            }
            if let (true, Some(l)) = (placed, leader) {
                warm_leaders.insert(id.to_string(), l);
            }
            if let (true, Some(_), Some(r)) =
                (placed, b, p.get("rotation").and_then(|v| v.as_f64()))
            {
                // (a label along a steep line reads upwards, up to 100° back)
                if r != 0.0 && r.abs() <= 100.0 {
                    warm_rotation.insert(id.to_string(), r);
                }
            }
            if p.get("pin").and_then(|v| v.as_bool()) == Some(false) {
                warm_free.insert(id.to_string());
            }
            if model.is_some_and(|m| m != "internal") {
                warm_apart.insert(id.to_string());
            }
            warm.insert(id.to_string(), if placed { b } else { None });
        }
    }

    // in a window, a point beyond the working extent is a mark only (spec §2.3), unless
    // the label it comes with still shows: that one is not taken away
    let beyond: Vec<bool> = items
        .iter()
        .map(|it| {
            let shows = || match (warm.get(&it.id), canvas) {
                (Some(Some(b)), Some(c)) => c.touches(b),
                _ => false,
            };
            overscan.is_some() && !it.extended() && !extent.touches(&it.shape.bbox()) && !shows()
        })
        .collect();

    let grid_cell = o.get("solver.grid_cell").as_f64();

    Ok(Model {
        canvas,
        label_area,
        leader_area,
        window,
        beyond,
        extent,
        items,
        unlabeled,
        vector,
        rasters,
        region_fills: regions.fills,
        region_ids: regions.ids,
        background: la_raster::parse_hex_color(&o.string("canvas.background"))
            .unwrap_or([255, 255, 255]),
        avoid_label: o.map("avoid.label"),
        avoid_leader: o.map("avoid.leader"),
        placement: PlacementOpts::from(&o),
        leaders,
        weights: Weights::from(&o),
        solver,
        ladder,
        degrade: DegradeOpts::from(&o),
        output: OutputOpts::from(&o),
        omission,
        ties,
        max_labels: uint(&o.get("priority.budget.max_labels")).map(|v| v as usize),
        font_classes: o
            .get("priority.font_classes")
            .as_array()
            .map(|a| a.iter().filter_map(FontClass::from_value).collect())
            .unwrap_or_default(),
        font_class: Vec::new(),
        key_level: Vec::new(),
        to_px,
        priority_value: o.get("priority"),
        auto_crowded,
        grid_cell,
        default_em,
        shaping: o.string("text.shaping"),
        warm,
        warm_pin: lookup(problem, "warm_start.pin")
            .is_some_and(|v| v.as_bool() == Some(true) || v.as_str() == Some("yield")),
        warm_yield: lookup(problem, "warm_start.pin").is_some_and(|v| v.as_str() == Some("yield")),
        warm_free,
        warm_leaders,
        warm_apart,
        warm_rotation,
        warnings,
        groups: Vec::new(),
        group_of: Vec::new(),
    })
}

pub(crate) fn points_of_single(v: &Value) -> Option<P> {
    Some(P::new(v.get(0)?.as_f64()?, v.get(1)?.as_f64()?))
}

/// Bare base64, not a path (spec §4.6): it starts as a PNG, JPEG or WebP image does, or it
/// is longer than any path.
fn is_base64(s: &str) -> bool {
    let start = s.trim_ascii_start();
    s.len() > 4096
        || ["iVBORw0KGgo", "/9j/", "_9j_", "UklGR"]
            .iter()
            .any(|p| start.starts_with(p))
}

fn raster_opts(src: &Value, ptr: &str) -> Result<RasterOpts, BuildError> {
    let get = |k: &str| source_opt(src, "obstacles.raster", k);
    let mode = get("mode").as_str().unwrap_or("ink").to_string();
    let background = get("ink.background")
        .as_str()
        .and_then(la_raster::parse_hex_color);
    let ink_threshold = get("ink.threshold").as_f64().unwrap_or(0.12);
    let mode = match mode.as_str() {
        "alpha" => RasterMode::Alpha {
            threshold: get("alpha.threshold").as_f64().unwrap_or(0.1),
        },
        "cost" => RasterMode::Cost {
            invert: get("cost.invert").as_bool().unwrap_or(false),
        },
        "saliency" => RasterMode::Saliency,
        "classmap" => {
            let mut palette = Vec::new();
            if let Some(Value::Object(m)) = src.get("classmap") {
                for (k, v) in m {
                    let c = la_raster::parse_hex_color(k).ok_or_else(|| {
                        err(
                            format!("{ptr}/classmap"),
                            "pattern",
                            format!("invalid colour {k}"),
                        )
                    })?;
                    palette.push((c, v.as_str().unwrap_or("ink").to_string()));
                }
            }
            RasterMode::ClassMap {
                palette,
                tolerance: get("classmap_tolerance").as_f64().unwrap_or(0.08),
                unmatched_ink: get("unmatched").as_str() != Some("ignore"),
                background,
                ink_threshold,
            }
        }
        _ => RasterMode::Ink {
            background,
            threshold: ink_threshold,
            dilate: uint(&get("ink.dilate")).unwrap_or(1) as u32,
        },
    };
    let off = get("offset");
    Ok(RasterOpts {
        mode,
        class: get("class").as_str().unwrap_or("ink").to_string(),
        scale: get("scale").as_f64().unwrap_or(1.0),
        offset: P::new(
            off.get(0).and_then(|v| v.as_f64()).unwrap_or(0.0),
            off.get(1).and_then(|v| v.as_f64()).unwrap_or(0.0),
        ),
    })
}

fn geom_to_prim(g: Geom) -> Prim {
    match g {
        Geom::Polygon { rings, even_odd } => {
            let bbox = crate::geom::bbox_of(rings.iter().flatten());
            Prim::Polygon {
                rings: rings.into(),
                even_odd,
                bbox,
            }
        }
        Geom::Polyline {
            points,
            width,
            closed,
        } => Prim::Polyline {
            points,
            hw: width * 0.5,
            closed,
        },
        Geom::Rect(r) => Prim::Rect(r),
    }
}

/// The union of the shapes of an SVG outline, as rings for the non-zero rule.
fn outline_rings(geoms: Vec<Geom>) -> Vec<Vec<P>> {
    let mut out = Vec::new();
    for g in geoms {
        match g {
            Geom::Polygon {
                mut rings,
                even_odd,
            } => {
                polygon::orient_rings(&mut rings, even_odd);
                out.extend(rings);
            }
            Geom::Polyline {
                points,
                width,
                closed,
            } => out.extend(polygon::stroke_rings(&points, width * 0.5, closed)),
            Geom::Rect(r) => out.push(r.corners().to_vec()),
        }
    }
    out
}

/// Warns of an absolute polygon or path mark around the origin instead of its anchor: its
/// points were most likely meant as offsets from the anchor.
fn warn_off_anchor(
    rings: &[Vec<P>],
    anchor: P,
    to_px: &Affine,
    ptr: &str,
    warnings: &mut Vec<Issue>,
) {
    let bb = crate::geom::bbox_of(&rings.iter().flatten().copied().collect::<Vec<_>>());
    if bb.contains_point(to_px.apply(P::new(0.0, 0.0))) && !bb.contains_point(anchor) {
        let message = "the mark lies around the origin, not around its anchor: its points are \
                       absolute; as offsets from the anchor they need \"relative\": true";
        warnings.push(Issue::new(ptr, "mark_off_anchor", message));
    }
}

/// Build a mark shape from a mark JSON object placed at `at` (canvas px). The curves of a path
/// take their points from `curve_points`.
pub fn mark_shape(
    m: &Value,
    at: P,
    to_px: &Affine,
    svgs: &[(Box<dyn SvgDoc>, &Value, String)],
    curve_points: &mut usize,
    warnings: &mut Vec<Issue>,
    ptr: &str,
) -> Result<(Shape, bool), BuildError> {
    let f = |k: &str| m.get(k).and_then(|v| v.as_f64()).unwrap_or(0.0);
    let shape = m.get("shape").and_then(|s| s.as_str()).unwrap_or("circle");
    Ok(match shape {
        "ellipse" => (Shape::ellipse(at, f("rx"), f("ry"), f("rotation")), false),
        "rect" => (
            Shape::rect(at, f("w"), f("h"), f("corner_radius"), f("rotation")),
            false,
        ),
        "polygon" => {
            let rel = m.get("relative").and_then(|v| v.as_bool()).unwrap_or(false);
            let map = |p: P| if rel { at + p } else { to_px.apply(p) };
            let mut rings = vec![points_of(&m["points"])
                .into_iter()
                .map(map)
                .collect::<Vec<_>>()];
            for h in m
                .get("holes")
                .and_then(|v| v.as_array())
                .into_iter()
                .flatten()
            {
                rings.push(points_of(h).into_iter().map(map).collect());
            }
            if !rel {
                warn_off_anchor(&rings, at, to_px, ptr, warnings);
            }
            polygon::orient_holes(&mut rings);
            (Shape::polygon(rings, false, at), false)
        }
        "path" => {
            let rel = m.get("relative").and_then(|v| v.as_bool()).unwrap_or(false);
            let d = m.get("d").and_then(|v| v.as_str()).unwrap_or("");
            // 0.25 px on the canvas
            let scale = if rel { 1.0 } else { to_px.max_scale() };
            let subs = path::flatten(d, 0.25 / scale, curve_points).map_err(|e| {
                err(
                    format!("{ptr}/d"),
                    e.code,
                    format!("invalid path data at {}: {}", e.offset, e.message),
                )
            })?;
            let rings: Vec<Vec<P>> = subs
                .into_iter()
                .filter(|s| s.points.len() >= 3)
                .map(|s| {
                    s.points
                        .into_iter()
                        .map(|p| if rel { at + p } else { to_px.apply(p) })
                        .collect()
                })
                .collect();
            if rings.is_empty() {
                warnings.push(Issue::new(
                    ptr,
                    "ignored",
                    "path mark has no area; using a point",
                ));
                (Shape::circle(at, 0.0), false)
            } else {
                if !rel {
                    warn_off_anchor(&rings, at, to_px, ptr, warnings);
                }
                (Shape::polygon(rings, false, at), false)
            }
        }
        "icon" => {
            let w = f("w");
            let h = f("h");
            let tip = m
                .get("tip")
                .and_then(points_of_single)
                .unwrap_or(P::new(w * 0.5, h));
            let tl = at - tip;
            let ring = match m.get("silhouette") {
                Some(s) => points_of(s).into_iter().map(|p| tl + p).collect(),
                None => vec![
                    tl,
                    tl + P::new(w, 0.0),
                    tl + P::new(w, h),
                    tl + P::new(0.0, h),
                ],
            };
            (Shape::polygon(vec![ring], false, at), true)
        }
        "from_svg" => {
            let id = m.get("svg_id").and_then(|v| v.as_str());
            let sel = m.get("selector").and_then(|v| v.as_str()).unwrap_or("");
            let mut known = false;
            let mut geoms = Vec::new();
            for (doc, _, _) in svgs {
                if let Some(id) = id {
                    if let Some(g) = doc.geometry_by_id(id) {
                        known = true;
                        geoms.extend(g);
                    }
                } else {
                    geoms.extend(
                        doc.geometry_by_selector(sel)
                            .map_err(|e| err(format!("{ptr}/selector"), "pattern", e))?,
                    );
                }
            }
            let rings = outline_rings(geoms);
            if rings.is_empty() {
                let why = match id {
                    Some(id) if known => format!("the SVG element '{id}' draws nothing"),
                    Some(id) => format!("no SVG element has the id '{id}'"),
                    None => format!("nothing drawn in the SVG matches '{sel}'"),
                };
                warnings.push(Issue::new(ptr, "ignored", format!("{why}; using a point")));
                (Shape::circle(at, 2.0), false)
            } else {
                (Shape::polygon(rings, false, at), false)
            }
        }
        _ => (Shape::circle(at, f("r")), false),
    })
}

/// What a region rule or a region layer makes of its geometry (spec §4.8).
#[derive(Clone, Debug, PartialEq)]
enum RegionKind {
    /// Every element (vector: every primitive) is a region of its own.
    Each,
    /// Open space: it erases the regions below.
    Open,
    /// Not part of the region map.
    None,
    /// The region of this name.
    Named(String),
}

impl RegionKind {
    fn parse(s: &str) -> RegionKind {
        match s {
            "each" => RegionKind::Each,
            "open" => RegionKind::Open,
            "none" => RegionKind::None,
            n => RegionKind::Named(n.to_string()),
        }
    }
}

/// The JSON pointer of a region rule's selector, by the rule's index.
type RulePointer<'p> = Box<dyn Fn(usize) -> String + 'p>;

/// The region rules of an SVG source (`regions`: a selector, or a list of rules
/// `{selector, region}`) and the pointer of rule `k`'s selector.
fn region_rules<'p>(
    v: Option<&Value>,
    ptr: &'p str,
) -> (Vec<(String, RegionKind)>, RulePointer<'p>) {
    match v {
        Some(Value::String(sel)) => (
            vec![(sel.clone(), RegionKind::Each)],
            Box::new(move |_| format!("{ptr}/regions")),
        ),
        Some(Value::Array(rules)) => (
            rules
                .iter()
                .map(|r| {
                    (
                        r.get("selector")
                            .and_then(|s| s.as_str())
                            .unwrap_or("")
                            .to_string(),
                        RegionKind::parse(
                            r.get("region").and_then(|s| s.as_str()).unwrap_or("each"),
                        ),
                    )
                })
                .collect(),
            Box::new(move |k| format!("{ptr}/regions/{k}/selector")),
        ),
        _ => (Vec::new(), Box::new(move |_| format!("{ptr}/regions"))),
    }
}

/// The regions being built: their numbers and fills, in paint order.
#[derive(Default)]
struct Regions {
    /// The number of regions so far (they are numbered 1, 2, …).
    count: u32,
    /// Named regions: name → region.
    ids: BTreeMap<String, u32>,
    fills: Vec<RegionFill>,
    /// Unnamed regions of SVG elements: (source, element) → region.
    elements: BTreeMap<(usize, usize), u32>,
}

impl Regions {
    /// The region of this name (new at its first use).
    fn named(&mut self, name: &str) -> u32 {
        if let Some(&r) = self.ids.get(name) {
            return r;
        }
        let r = self.anonymous();
        self.ids.insert(name.to_string(), r);
        r
    }
    /// A new unnamed region.
    fn anonymous(&mut self) -> u32 {
        self.count += 1;
        self.count
    }
    /// The unnamed region of element `e` of SVG source `si`.
    fn element(&mut self, si: usize, e: usize) -> u32 {
        if let Some(&r) = self.elements.get(&(si, e)) {
            return r;
        }
        let r = self.anonymous();
        self.elements.insert((si, e), r);
        r
    }
}

/// The problem-wide item options (spec §2.4), resolved once: every item falls back to
/// them unless it sets its own (looking them up per item cost 3 % of a 2,000-item solve).
struct ItemDefaults {
    len: ItemLengthSpec,
    mark: Value,
    wrap: Value,
    align: String,
    internal: String,
    position_order: Value,
    rotation: Option<f64>,
    fallback: String,
}

impl ItemDefaults {
    fn new(o: &Opts) -> ItemDefaults {
        ItemDefaults {
            len: ItemLengthSpec {
                padding: o.length("defaults.padding"),
                margin: o.length("defaults.margin"),
                offset: o.length("placement.offset"),
                inner_padding: o.length("placement.inner_padding"),
                max_distance: o.length("placement.max_distance"),
                min_distance: o.length("placement.min_distance"),
                leader_min: o.length("leaders.min_length"),
                leader_max: o.length("leaders.max_length"),
                anchor_gap: o.length("leaders.anchor_gap"),
                boundary_margin: o.length("placement.boundary.margin"),
                stub_length: o.length("placement.stub_length"),
                stub_reach: o.length("placement.stub_reach"),
            },
            mark: o.get("defaults.mark"),
            wrap: o.get("defaults.wrap"),
            align: o.string("defaults.align"),
            internal: o.string("placement.internal"),
            position_order: o.get("placement.position_order"),
            rotation: o.get("placement.rotation").as_f64(),
            fallback: o.string("placement.fallback"),
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn build_item(
    i: usize,
    it: &Value,
    area: Option<Poled>,
    ptr: &str,
    defs: &ItemDefaults,
    default_font: &FontSel,
    to_px: &Affine,
    svgs: &[(Box<dyn SvgDoc>, &Value, String)],
    auto_marks: bool,
    used_svg_ids: &mut Vec<String>,
    global_models: Models,
    curve_points: &mut usize,
    warnings: &mut Vec<Issue>,
) -> Result<Item, BuildError> {
    let id = it
        .get("id")
        .and_then(|v| v.as_str())
        .map(str::to_string)
        .unwrap_or_else(|| i.to_string());
    let anchor_v = &it["anchor"];
    let label_v = &it["label"];
    // font: defaults ← label.font
    let font = font_over(default_font, label_v.get("font"));
    let em = font.size;
    let ip = it.get("placement");
    let own =
        |v: Option<&Value>, default: Length| v.and_then(Length::from_value).unwrap_or(default);
    let len_spec = ItemLengthSpec {
        padding: own(label_v.get("padding"), defs.len.padding),
        offset: own(ip.and_then(|p| p.get("offset")), defs.len.offset),
        ..defs.len.clone()
    };
    let len = len_spec.resolve(em);
    // anchor + mark
    let svg_id = it
        .get("svg_id")
        .and_then(|v| v.as_str())
        .map(str::to_string);
    // how far an area's or a line's label may be turned (spec §6.5, §6.5a)
    let rotation = ip
        .and_then(|p| p.get("rotation"))
        .and_then(|v| v.as_f64())
        .or(defs.rotation);
    let (anchor, shape, area, line, tip) = match (anchor_v["type"].as_str(), area) {
        (Some("area"), Some((rings, pole, pole_dist, own))) => {
            let area = Area::poled(rings, (pole, pole_dist), own, rotation.unwrap_or(45.0));
            let spot = area.spot();
            let dot = match anchor_v.get("dot") {
                Some(m) => {
                    let ptr = format!("{ptr}/anchor/dot");
                    mark_shape(m, spot, to_px, svgs, curve_points, warnings, &ptr)?.0
                }
                None => Shape::circle(spot, AREA_DOT),
            };
            (spot, dot, Some(area), None, false)
        }
        (Some("line"), _) => {
            let pts = points_of(&anchor_v["points"])
                .into_iter()
                .map(|p| to_px.apply(p))
                .collect::<Vec<_>>();
            let width = anchor_v
                .get("width")
                .and_then(|v| v.as_f64())
                .unwrap_or(1.0);
            let line = Line::new(pts, width, rotation.unwrap_or(90.0));
            let mid = line.mid;
            let dot = match anchor_v.get("dot") {
                Some(m) => {
                    let ptr = format!("{ptr}/anchor/dot");
                    mark_shape(m, mid, to_px, svgs, curve_points, warnings, &ptr)?.0
                }
                None => Shape::circle(mid, 2.0),
            };
            (mid, dot, None, Some(line), false)
        }
        _ => {
            let at = to_px.apply(P::new(
                anchor_v["x"].as_f64().unwrap_or(0.0),
                anchor_v["y"].as_f64().unwrap_or(0.0),
            ));
            let from_svg;
            let mark = match (anchor_v.get("mark"), &svg_id) {
                (Some(mark), _) => mark,
                (None, Some(id)) if auto_marks => {
                    from_svg = serde_json::json!({"shape": "from_svg", "svg_id": id});
                    &from_svg
                }
                _ => &defs.mark,
            };
            if mark.get("shape").and_then(|s| s.as_str()) == Some("from_svg") {
                if let Some(sid) = mark.get("svg_id").and_then(|v| v.as_str()) {
                    used_svg_ids.push(sid.to_string());
                }
            }
            let (s, tip) = mark_shape(
                mark,
                at,
                to_px,
                svgs,
                curve_points,
                warnings,
                &format!("{ptr}/anchor/mark"),
            )?;
            (at, s, None, None, tip)
        }
    };
    // label
    let text_spec = |v: &Value, f: &FontSel| -> TextSpec {
        let wrap = match v.get("wrap").unwrap_or(&defs.wrap) {
            Value::Object(w) => Some(WrapSpec {
                max_width: w
                    .get("max_width")
                    .and_then(Length::from_value)
                    .map(|l| l.px(f.size)),
                max_lines: w.get("max_lines").and_then(uint).map(|n| n.max(1) as usize),
                balance: w.get("balance").and_then(|x| x.as_bool()).unwrap_or(true),
                truncate: Truncate::parse(
                    w.get("truncate").and_then(|t| t.as_str()).unwrap_or("none"),
                ),
            }),
            _ => None,
        };
        let explicit = match (
            v.get("width").and_then(|x| x.as_f64()),
            v.get("height").and_then(|x| x.as_f64()),
        ) {
            (Some(w), Some(h)) => {
                let lines = v
                    .get("lines")
                    .and_then(|l| l.as_array())
                    .map(|a| {
                        a.iter()
                            .filter_map(|s| s.as_str().map(str::to_string))
                            .collect()
                    })
                    .unwrap_or_else(|| {
                        vec![v
                            .get("text")
                            .and_then(|t| t.as_str())
                            .unwrap_or("")
                            .to_string()]
                    });
                Some((w, h, lines))
            }
            _ => None,
        };
        TextSpec {
            text: v
                .get("text")
                .and_then(|t| t.as_str())
                .unwrap_or("")
                .to_string(),
            alternatives: v
                .get("alternatives")
                .and_then(|a| a.as_array())
                .map(|a| {
                    a.iter()
                        .filter_map(|s| s.as_str().map(str::to_string))
                        .collect()
                })
                .unwrap_or_default(),
            wrap,
            explicit,
            align: TextAlign::parse(
                v.get("align")
                    .and_then(|a| a.as_str())
                    .unwrap_or(&defs.align),
            ),
            font: f.clone(),
        }
    };
    let fixed = |v: &Value| -> (FixedKind, f64, f64, LabelShape) {
        let kind = if v["type"].as_str() == Some("box") {
            FixedKind::Box
        } else {
            FixedKind::Icon
        };
        (
            kind,
            v["width"].as_f64().unwrap_or(0.0),
            v["height"].as_f64().unwrap_or(0.0),
            LabelShape::parse(v.get("shape").and_then(|s| s.as_str()), v.get("polygon")),
        )
    };
    let label = match label_v["type"].as_str() {
        Some("icon") | Some("box") => {
            let (kind, w, h, shape) = fixed(label_v);
            LabelSpec::Fixed { kind, w, h, shape }
        }
        Some("composite") => {
            let cfont = font.clone();
            let parts = label_v["parts"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|p| match p["type"].as_str() {
                    Some("text") => PartSpec::Text(text_spec(p, &font_over(&cfont, p.get("font")))),
                    _ => {
                        let (kind, w, h, shape) = fixed(p);
                        PartSpec::Fixed { kind, w, h, shape }
                    }
                })
                .collect();
            LabelSpec::Composite {
                row: label_v.get("direction").and_then(|d| d.as_str()) != Some("column"),
                gap: label_v
                    .get("gap")
                    .and_then(Length::from_value)
                    .unwrap_or(Length::Px(0.0)),
                align: label_v
                    .get("align")
                    .and_then(|a| a.as_str())
                    .unwrap_or("center")
                    .to_string(),
                parts,
            }
        }
        _ => LabelSpec::Text(text_spec(label_v, &font)),
    };
    // per-item placement
    let models = ip
        .and_then(|p| p.get("models"))
        .and_then(|m| m.as_array())
        .map(|a| {
            Models::from_names(
                &a.iter()
                    .filter_map(|s| s.as_str().map(str::to_string))
                    .collect::<Vec<_>>(),
            )
        })
        .unwrap_or(global_models);
    let internal = InternalPolicy::parse(
        ip.and_then(|p| p.get("internal"))
            .and_then(|v| v.as_str())
            .unwrap_or(&defs.internal),
    );
    let fallback = ip
        .and_then(|p| p.get("fallback"))
        .and_then(|v| v.as_str())
        .unwrap_or(&defs.fallback)
        != "none";
    let positions = position_order(
        ip.and_then(|p| p.get("position_order"))
            .unwrap_or(&defs.position_order),
    );
    let keep_with = match it.get("keep_with") {
        Some(Value::String(s)) => Some(KeepWith::Set(s.clone())),
        Some(Value::Array(a)) => Some(KeepWith::Ids(
            a.iter()
                .filter_map(|s| s.as_str().map(str::to_string))
                .collect(),
        )),
        _ => None,
    };
    let group = it.get("group").and_then(|v| v.as_str()).map(str::to_string);
    // an area that its dot would not cover needs none, nor does one that is labeled inside
    // or not at all
    let bare = anchor_v.get("dot").is_none()
        && group.is_none()
        && (area.as_ref()).is_some_and(|a| !fallback || a.pole_dist >= AREA_DOT);
    Ok(Item {
        index: i,
        input: i,
        id,
        anchor,
        shape,
        area,
        bare,
        line,
        view: None,
        tip,
        own: None,
        label,
        font,
        len,
        len_spec,
        class_scale: 1.0,
        models,
        internal,
        fallback,
        positions,
        attrs: it
            .get("attrs")
            .cloned()
            .unwrap_or(Value::Object(Default::default())),
        explicit_priority: it.get("priority").and_then(|v| v.as_f64()),
        explicit_tier: it.get("tier").and_then(int),
        required: it
            .get("required")
            .and_then(|v| v.as_bool())
            .unwrap_or(false),
        group,
        keep_with,
        region: it
            .get("region")
            .and_then(|v| v.as_str())
            .map(str::to_string),
        pole: std::sync::OnceLock::new(),
    })
}

/// The part of the segment `a`–`b` inside the box of half size (`x`, `y`) around the
/// origin, as its two parameters along the segment.
fn clip_seg(a: P, b: P, x: f64, y: f64) -> Option<(f64, f64)> {
    let (dx, dy) = (b.x - a.x, b.y - a.y);
    let (mut t0, mut t1) = (0.0, 1.0);
    for (p, q) in [(-dx, a.x + x), (dx, x - a.x), (-dy, a.y + y), (dy, y - a.y)] {
        if p == 0.0 {
            if q < 0.0 {
                return None;
            }
            continue;
        }
        let t = q / p;
        if p < 0.0 {
            if t > t1 {
                return None;
            }
            if t > t0 {
                t0 = t;
            }
        } else {
            if t < t0 {
                return None;
            }
            if t < t1 {
                t1 = t;
            }
        }
    }
    Some((t0, t1))
}
