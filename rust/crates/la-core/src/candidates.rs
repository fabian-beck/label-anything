//! Candidates (spec §6): a label box of an item with its leaders. They are generated in
//! `generate.rs` (adjacent, slider, internal), `leaders.rs` (distant) and `boundary.rs`.

use crate::geom::shape::Shape;
use crate::geom::{Rect, P};
use crate::labels::{Ink, Variant};
use crate::math::minf;
use crate::model::opts::{LeaderStyle, Pos};
use std::sync::Arc;

/// Candidate model.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Adjacent,
    Slider,
    Internal,
    Distant,
    Boundary,
    Fan,
}

impl Kind {
    pub fn name(self) -> &'static str {
        match self {
            Kind::Adjacent => "adjacent",
            Kind::Slider => "slider",
            Kind::Internal => "internal",
            Kind::Distant => "distant",
            Kind::Boundary => "boundary",
            Kind::Fan => "fan",
        }
    }
    /// Whether such labels stand in a column.
    pub fn in_column(self) -> bool {
        matches!(self, Kind::Boundary | Kind::Fan)
    }
    /// How near its start, in clearances, a leader of such a label may pass another start or
    /// mark closer than the clearance (spec §7). At 45°, the steepest that most leaders of
    /// columns are, one passes what is √2 clearances from its start at one clearance.
    pub fn start_reach(self) -> f64 {
        if self.in_column() {
            std::f64::consts::SQRT_2
        } else {
            1.0
        }
    }
}

/// Reported anchor side.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Side {
    Pos(Pos),
    Internal,
    Distant,
    Boundary,
    Fan,
}

impl Side {
    pub fn name(self) -> &'static str {
        match self {
            Side::Pos(p) => p.name(),
            Side::Internal => "internal",
            Side::Distant => "distant",
            Side::Boundary => "boundary",
            Side::Fan => "fan",
        }
    }
}

/// Why a candidate is infeasible.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Block {
    Edge,
    Items,
    Labels,
    Leaders,
    /// A label too much in other items' regions (`placement.regions`).
    Regions,
    /// A static obstacle class (index into `Obstacles::classes`).
    Class(u16),
}

/// A leader polyline from the item to the label's port.
#[derive(Clone, Debug, PartialEq)]
pub struct Leader {
    /// From the item (boundary + gap, or tip) to the port.
    pub pts: Vec<P>,
    pub port: P,
    pub style: LeaderStyle,
    pub bends: u8,
    pub len: f64,
    /// Underline below the first text line (port = baseline).
    pub underline: Option<(P, P)>,
    /// Quadratic Bézier control points for curved leaders: (start, control, end).
    pub curve: Option<[P; 3]>,
    /// For fan leaders: which member the leader points to.
    pub member: Option<u32>,
    /// A stub (spec §6.9): the short leader of an adjacent or slider label near other
    /// marks.
    pub stub: bool,
}

impl Leader {
    pub fn new(pts: Vec<P>, style: LeaderStyle) -> Leader {
        let mut len = 0.0;
        for w in pts.windows(2) {
            len += w[0].dist(w[1]);
        }
        let bends = pts.len().saturating_sub(2) as u8;
        let port = *pts.last().unwrap_or(&P::new(0.0, 0.0));
        Leader {
            pts,
            port,
            style,
            bends,
            len,
            underline: None,
            curve: None,
            member: None,
            stub: false,
        }
    }
    /// Goes straight on from the port on the label's box `rect` to its shape `s` (up to
    /// 0.01 px). A straight leader that would miss the shape turns to its nearest point; one
    /// in a given direction (`angles`) stays on the box.
    fn reach(&mut self, s: &Shape, v: &Variant, rect: &Rect) {
        let from = self.pts[self.pts.len() - 2];
        let was = self.port;
        let d = (was - from).norm();
        let mut on = 0.0;
        for _ in 0..64 {
            let left = s.signed_distance(was + d * on);
            if left <= 0.01 {
                return self.end_at(was + d * on);
            }
            on += left;
        }
        if self.pts.len() == 2 && self.style != LeaderStyle::Angles {
            self.end_at(v.closest_point(rect, was));
        }
    }
    fn end_at(&mut self, p: P) {
        let n = self.pts.len();
        self.len += self.pts[n - 2].dist(p) - self.pts[n - 2].dist(self.port);
        self.pts[n - 1] = p;
        self.port = p;
    }
    /// Segments including the underline.
    pub fn segments(&self) -> impl Iterator<Item = (P, P)> + '_ {
        self.pts
            .windows(2)
            .map(|w| (w[0], w[1]))
            .chain(self.underline.iter().copied())
    }
    pub fn bbox(&self) -> Rect {
        let mut r = crate::geom::bbox_of(&self.pts);
        if let Some((a, b)) = self.underline {
            r = r.add_point(a).add_point(b);
        }
        r
    }
}

/// Whether leader `l` hits the label box `r`: passes through it, or, for a stub, comes
/// closer than `gap` (the space two labels keep, spec §6.9).
pub fn leader_hits_label(l: &Leader, r: &Rect, gap: f64) -> bool {
    if l.stub && gap > crate::geom::EPS {
        l.segments()
            .any(|(a, b)| crate::geom::dist_seg_rect(a, b, r) < gap - crate::geom::EPS)
    } else {
        l.segments()
            .any(|(a, b)| crate::geom::seg_overlaps_rect(a, b, r))
    }
}

/// A turned label: the label of an area anchor along the polygon's main axis (spec §6.5)
/// or of a line anchor along the line (spec §6.5a).
#[derive(Clone, Debug, PartialEq)]
pub struct Turn {
    /// Degrees, clockwise on screen.
    pub angle: f64,
    /// The label box before it is turned about its center (the reported box).
    pub upright: Rect,
    /// The cover: the bounding boxes of the pieces the label is cut into along its
    /// length, which stand for it in the tests against upright boxes.
    pub cover: Vec<Rect>,
}

/// Most pieces of a turned label's cover.
const COVER_MAX: f64 = 32.0;

impl Turn {
    /// The label of half size (`hw`, `hh`) around `c`, turned by `angle` (its `cos` and
    /// `sin`): its bounding box, the turn and its exact shape.
    pub fn of(c: P, hw: f64, hh: f64, angle: f64, cos: f64, sin: f64) -> (Rect, Turn, Shape) {
        let (ac, asn) = (cos.abs(), sin.abs());
        let bbox = Rect::from_center(c, hw * ac + hh * asn, hw * asn + hh * ac);
        let n = if hh > 0.0 {
            crate::math::clampf(crate::math::ceil_fast(hw / hh), 1.0, COVER_MAX)
        } else {
            COVER_MAX
        };
        let phw = hw / n;
        let (ex, ey) = (phw * ac + hh * asn, phw * asn + hh * ac);
        let cover = (0..n as usize)
            .map(|k| {
                let t = ((k as f64 + 0.5) / n - 0.5) * 2.0 * hw;
                Rect::from_center(c + P::new(t, 0.0).rotate(cos, sin), ex, ey)
            })
            .collect();
        let shape = Shape::RoundRect {
            c,
            hw,
            hh,
            r: 0.0,
            cos,
            sin,
        };
        let turn = Turn {
            angle,
            upright: Rect::from_center(c, hw, hh),
            cover,
        };
        (bbox, turn, shape)
    }
}

/// A label candidate.
#[derive(Clone, Debug)]
pub struct Cand {
    pub item: u32,
    pub variant: u16,
    pub level: u8,
    pub kind: Kind,
    pub side: Side,
    /// Position rank (cost term `w_position · rank / 8`).
    pub rank: f64,
    /// The label box; of a turned label its bounding box.
    pub rect: Rect,
    /// A turned label (`lshape` is then the turned box).
    pub turn: Option<Box<Turn>>,
    /// A label inside its area: the room it lacks and its distance from the pole (spec
    /// §6.5; cost term `w_distance · inside`).
    pub inside: f64,
    pub leaders: Vec<Leader>,
    /// Static cost (valid when `feasible`).
    pub cost: f64,
    /// Statically feasible: no hard constraint rejects the candidate.
    pub feasible: bool,
    /// The first hard constraint that rejected the candidate.
    pub blocked: Option<Block>,
    /// Static cost and feasibility are computed (ladder candidates are evaluated lazily,
    /// only once they are free of placed labels).
    pub evaluated: bool,
    /// Boundary side (0 left, 1 right, 2 top, 3 bottom) of boundary candidates.
    pub bside: u8,
    /// Exact label shape for non-rectangular labels (icons with circle, rounded or
    /// polygon shapes); `None` = the box itself.
    pub lshape: Option<Box<Shape>>,
    /// The outline of the label's text relative to the box's top-left corner
    /// ([`Variant::ink`]); other labels' leaders may cross the box outside it. `None`:
    /// the box itself.
    pub ink: Option<Arc<Ink>>,
    /// A warm-start candidate: the previous box (at any size) or a nudge of it; it keeps
    /// [`WARM_MARGIN`] of the margin.
    pub warm: bool,
    /// The previous box itself in a pinned solve (`warm_start.pin`, spec §10.1): the
    /// `regions` rule and `placement.own_nearest` do not reject it.
    pub pin: bool,
    /// A candidate of the fallback search for an item without a place: a pass of the
    /// refined search or the ladder's `distant:f` step (spec §6.4).
    pub fallback: bool,
}

/// The share of `defaults.margin` a label needs to keep its warm-start place (spec
/// §4.4): from another label that keeps its own, and from other marks. A label takes a
/// new place only with the whole margin but leaves its old one only when its neighbours
/// come closer than half of it.
pub const WARM_MARGIN: f64 = 0.5;

/// Whether labels of this shape are their box ([`label_shape`] gives `None`).
pub fn is_rect_shape(shape: &crate::model::LabelShape) -> bool {
    use crate::model::LabelShape;
    match shape {
        LabelShape::Rect => true,
        LabelShape::Rounded(r) => *r <= 0.0,
        LabelShape::Circle => false,
        LabelShape::Polygon(pts) => pts.len() < 3,
    }
}

/// The exact shape of a label box with the given label shape (`None` for rectangles).
pub fn label_shape(rect: &Rect, shape: &crate::model::LabelShape) -> Option<Box<Shape>> {
    use crate::model::LabelShape;
    match shape {
        LabelShape::Rect => None,
        LabelShape::Rounded(r) if *r <= 0.0 => None,
        LabelShape::Rounded(r) => Some(Box::new(Shape::rect(
            rect.center(),
            rect.w(),
            rect.h(),
            *r,
            0.0,
        ))),
        LabelShape::Circle => Some(Box::new(Shape::circle(
            rect.center(),
            rect.w().min(rect.h()) * 0.5,
        ))),
        LabelShape::Polygon(pts) if pts.len() >= 3 => {
            let o = P::new(rect.x0, rect.y0);
            Some(Box::new(Shape::polygon(
                vec![pts.iter().map(|q| *q + o).collect()],
                false,
                rect.center(),
            )))
        }
        _ => None,
    }
}

impl Cand {
    /// Whether two candidates of an item are the same place for the same label.
    pub fn same_place(&self, o: &Cand) -> bool {
        self.variant == o.variant
            && self.rect == o.rect
            && (self.kind, self.side, self.rank) == (o.kind, o.side, o.rank)
            && self.turn == o.turn
            && self.leaders == o.leaders
    }
    /// Interiors of the two labels overlap (exact for non-rectangular labels).
    pub fn label_overlaps(&self, other: &Cand) -> bool {
        if !self.rect.overlaps(&other.rect) {
            return false;
        }
        match (&self.lshape, &other.lshape) {
            (None, None) => true,
            (Some(a), None) => a.overlaps_rect(&other.rect),
            (None, Some(b)) => b.overlaps_rect(&self.rect),
            (Some(a), Some(b)) => crate::geom::shape::shapes_overlap(a, b),
        }
    }
    /// The labels overlap or, with `gap > EPS`, their boxes come closer than `gap`
    /// ([`WARM_MARGIN`] of it when both are warm-start candidates). Boxes `gap` apart up
    /// to rounding (stacked columns) keep it.
    pub fn label_overlaps_gap(&self, other: &Cand, gap: f64) -> bool {
        let gap = if self.warm && other.warm {
            WARM_MARGIN * gap
        } else {
            gap
        };
        if gap > crate::geom::EPS {
            if self.turn.is_none() && other.turn.is_none() {
                return self.rect.dist_rect(&other.rect) < gap - crate::geom::EPS;
            }
            // a turned label keeps the gap with every box of its cover
            self.rect.dist_rect(&other.rect) < gap - crate::geom::EPS
                && self.boxes().iter().any(|a| {
                    other
                        .boxes()
                        .iter()
                        .any(|b| a.dist_rect(b) < gap - crate::geom::EPS)
                })
        } else {
            self.label_overlaps(other)
        }
    }
    /// The upright boxes that stand for the label: its box, or the cover of a turned
    /// label.
    pub fn boxes(&self) -> &[Rect] {
        match &self.turn {
            Some(t) => &t.cover,
            None => std::slice::from_ref(&self.rect),
        }
    }
    /// The label box as reported: before a turned label is turned.
    pub fn upright(&self) -> Rect {
        match &self.turn {
            Some(t) => t.upright,
            None => self.rect,
        }
    }
    /// The rotation of the label (degrees, clockwise on screen; 0 when it is not turned).
    pub fn angle(&self) -> f64 {
        self.turn.as_ref().map_or(0.0, |t| t.angle)
    }
    /// The distance between the label (its boxes) and shape `s`.
    pub fn dist_shape(&self, s: &Shape) -> f64 {
        let mut d = f64::INFINITY;
        for b in self.boxes() {
            d = minf(d, s.dist_rect(b));
        }
        d
    }
    /// Whether leader `l` of another label hits the label: passes through the outline of
    /// its text or, without one, through its boxes; a stub comes closer than `gap` to
    /// its boxes ([`leader_hits_label`]).
    pub fn leader_hits(&self, l: &Leader, gap: f64) -> bool {
        if let (None, Some(ink)) = (&self.turn, &self.ink) {
            if !(l.stub && gap > crate::geom::EPS) {
                let o = P::new(self.rect.x0, self.rect.y0);
                // (the outline is found for the first leader through the box)
                return l.segments().any(|(a, b)| {
                    crate::geom::seg_overlaps_rect(a, b, &self.rect)
                        && ink
                            .as_deref()
                            .is_none_or(|ink| crate::geom::seg_overlaps_convex(a - o, b - o, ink))
                });
            }
        }
        self.boxes().iter().any(|b| leader_hits_label(l, b, gap))
    }
    /// Take the label's exact shape, on which its leaders end, and text outline from its
    /// variant `v` (a turned label keeps its own shape and has no outline).
    pub fn set_variant_shape(&mut self, v: &Variant) {
        if self.turn.is_none() {
            self.lshape = label_shape(&self.rect, &v.shape);
            self.ink = v.ink.clone();
            if let Some(s) = &self.lshape {
                for l in &mut self.leaders {
                    l.reach(s, v, &self.rect);
                }
            }
        }
    }
    /// The label's interior overlaps shape `s`.
    pub fn label_overlaps_shape(&self, s: &Shape) -> bool {
        match &self.lshape {
            None => s.overlaps_rect(&self.rect),
            Some(l) => crate::geom::shape::shapes_overlap(l, s),
        }
    }
}

impl Cand {
    pub fn new(
        item: u32,
        variant: u16,
        level: u8,
        kind: Kind,
        side: Side,
        rank: f64,
        rect: Rect,
    ) -> Cand {
        Cand {
            item,
            variant,
            level,
            kind,
            side,
            rank,
            rect,
            turn: None,
            inside: 0.0,
            leaders: Vec::new(),
            cost: 0.0,
            feasible: true,
            blocked: None,
            evaluated: false,
            bside: 255,
            lshape: None,
            ink: None,
            warm: false,
            pin: false,
            fallback: false,
        }
    }
    /// The label has a stub (spec §6.9).
    pub fn has_stub(&self) -> bool {
        self.leaders.first().is_some_and(|l| l.stub)
    }
    /// Bounding box of label and leaders.
    pub fn bbox(&self) -> Rect {
        let mut r = self.rect;
        for l in &self.leaders {
            r = r.union(&l.bbox());
        }
        r
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::math::sin_cos_deg;

    #[test]
    fn cover_of_a_turned_label() {
        for (hw, hh, deg) in [
            (40.0, 8.0, 30.0),
            (40.0, 8.0, -90.0),
            (5.0, 20.0, 45.0),
            (500.0, 2.0, 10.0),
        ] {
            let c = P::new(100.0, 50.0);
            let (sin, cos) = sin_cos_deg(deg);
            let (bbox, turn, shape) = Turn::of(c, hw, hh, deg, cos, sin);
            assert_eq!(turn.upright, Rect::from_center(c, hw, hh));
            assert!(turn.cover.len() as f64 == (hw / hh).ceil().clamp(1.0, 32.0));
            // the label lies in its cover, and the cover in the label's bounding box
            for k in 0..=40 {
                for j in 0..=4 {
                    let q = P::new(
                        -hw + 2.0 * hw * k as f64 / 40.0,
                        -hh + 2.0 * hh * j as f64 / 4.0,
                    );
                    let p = c + q.rotate(cos, sin);
                    assert!(
                        turn.cover.iter().any(|b| b.inflate(1e-9).contains_point(p)),
                        "{deg}: {p:?}"
                    );
                }
            }
            for b in &turn.cover {
                assert!(
                    bbox.inflate(1e-9).contains_rect(b),
                    "{deg}: {b:?} in {bbox:?}"
                );
            }
            let sb = shape.bbox();
            assert!((sb.x0 - bbox.x0).abs() < 1e-9 && (sb.y1 - bbox.y1).abs() < 1e-9);
        }
    }

    #[test]
    fn leaders_cross_a_label_where_its_text_leaves_the_box_empty() {
        let leader = |a: (f64, f64), b: (f64, f64), stub: bool| Leader {
            stub,
            ..Leader::new(
                vec![P::new(a.0, a.1), P::new(b.0, b.1)],
                LeaderStyle::Straight,
            )
        };
        // a capital at the left, lowercase letters to its right: the box's top right
        // corner is empty
        let r = Rect::xywh(100.0, 30.0, 40.0, 10.0);
        let mut c = Cand::new(0, 0, 0, Kind::Distant, Side::Distant, 0.0, r);
        let corner = leader((130.0, 25.0), (145.0, 40.0), false);
        let middle = leader((120.0, 25.0), (120.0, 45.0), false);
        assert!(c.leader_hits(&corner, 2.0) && c.leader_hits(&middle, 2.0));
        let cells = polygon_hull(&[
            (0.0, 0.0),
            (8.0, 0.0),
            (40.0, 6.0),
            (40.0, 10.0),
            (0.0, 10.0),
        ]);
        c.ink = Some(Arc::new(Ink::new(Box::new(|| Some(cells)))));
        assert!(!c.leader_hits(&corner, 2.0));
        assert!(c.leader_hits(&middle, 2.0));
        // a stub keeps the margin from the box
        assert!(c.leader_hits(&leader((141.0, 25.0), (141.0, 45.0), true), 2.0));
        assert!(!c.leader_hits(&leader((141.0, 25.0), (141.0, 45.0), false), 2.0));
    }

    fn polygon_hull(pts: &[(f64, f64)]) -> Box<[P]> {
        let pts: Vec<P> = pts.iter().map(|&(x, y)| P::new(x, y)).collect();
        crate::geom::polygon::convex_hull(&pts).into()
    }
}
