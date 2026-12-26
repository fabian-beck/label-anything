//! Polygon utilities: area, containment, hull, distances, intersection tests, polylabel.
//!
//! A polygon is a list of rings (`Vec<Vec<P>>`); rings are implicitly closed. With the
//! non-zero rule the first ring is usually the outer boundary and the rest are holes
//! (their orientation does not matter for even-odd). Queries take [`Rings`].

use super::{
    bbox_of, closest_on_seg, dist2_point_seg, dist2_seg_rect, dist2_seg_seg, dist2_seg_sides,
    dist_point_seg, orient, seg_cross_proper, seg_misses, Rect, EPS, P,
};
use crate::math::{maxf, minf};

/// Most edges of a [`Run`].
const RUN: usize = 8;

/// The rings of a polygon with the bounding boxes of runs of neighboring edges, so that a
/// query passes over the parts of a long outline that are far away.
#[derive(Clone, Debug)]
pub struct Rings {
    rings: Vec<Vec<P>>,
    /// How often the rings of `runs` occur: 2 when the second half of `rings` repeats the
    /// first, as the stroke of an SVG element repeats its fill.
    times: usize,
    runs: Vec<Run>,
}

/// The edges of a ring that start at its vertices `start..end`.
#[derive(Clone, Copy, Debug)]
struct Run {
    /// Their bounding box, grown by `EPS`: what lies outside is apart from the edges in
    /// spite of rounding.
    bbox: Rect,
    ring: u32,
    start: u32,
    end: u32,
}

/// Vertex `i` of a closed ring, `i` at most its length.
#[inline]
fn next(ring: &[P], i: usize) -> P {
    ring[if i < ring.len() { i } else { 0 }]
}

impl From<Vec<Vec<P>>> for Rings {
    fn from(rings: Vec<Vec<P>>) -> Rings {
        let (half, rest) = rings.split_at(rings.len() / 2);
        let times = 1 + usize::from(!half.is_empty() && half == rest);
        let mut all = Rings {
            rings,
            times,
            runs: Vec::new(),
        };
        let count = all.distinct().iter().map(|r| r.len().div_ceil(RUN));
        let mut runs = Vec::with_capacity(count.sum());
        for (k, r) in all.distinct().iter().enumerate() {
            for start in (0..r.len()).step_by(RUN) {
                let end = (start + RUN).min(r.len());
                let bbox = bbox_of(&r[start..end]).add_point(next(r, end));
                runs.push(Run {
                    bbox: bbox.inflate(EPS),
                    ring: k as u32,
                    start: start as u32,
                    end: end as u32,
                });
            }
        }
        all.runs = runs;
        all
    }
}

impl std::ops::Deref for Rings {
    type Target = [Vec<P>];
    fn deref(&self) -> &[Vec<P>] {
        &self.rings
    }
}

impl Rings {
    /// The rings without those that repeat others.
    pub fn distinct(&self) -> &[Vec<P>] {
        &self.rings[..self.rings.len() / self.times]
    }
    /// The edges of a run.
    #[inline]
    fn edges(&self, run: &Run) -> impl Iterator<Item = (P, P)> + '_ {
        let ring = &self.rings[run.ring as usize];
        let mut a = ring[run.start as usize];
        (run.start as usize + 1..run.end as usize + 1).map(move |i| {
            let b = next(ring, i);
            (std::mem::replace(&mut a, b), b)
        })
    }
    /// The first and the last vertex of a run.
    #[inline]
    fn ends(&self, run: &Run) -> (P, P) {
        let ring = &self.rings[run.ring as usize];
        (ring[run.start as usize], next(ring, run.end as usize))
    }
    /// How often the edges of a run pass `p` on its right upwards, less how often downwards.
    #[inline]
    fn turns(&self, run: &Run, even_odd: bool, p: P) -> i32 {
        let bb = &run.bbox;
        if p.y < bb.y0 || p.y > bb.y1 || p.x > bb.x1 {
            return 0;
        }
        if p.x < bb.x0 {
            // all of the run is on the right: its edges pass `p` like one from end to end
            let (a, b) = self.ends(run);
            return rises(a, b, p);
        }
        self.edges(run).map(|(a, b)| turn(a, b, even_odd, p)).sum()
    }
    /// A point with the winding number `w` of the distinct rings lies in the polygon.
    #[inline]
    pub fn covers(&self, even_odd: bool, w: i32) -> bool {
        if even_odd {
            w % 2 != 0 && self.times == 1
        } else {
            w != 0
        }
    }
    /// The edges of a run come as near to `p` as `d`.
    #[inline]
    fn comes_near(&self, run: &Run, p: P, d: f64) -> bool {
        let at = Rect::from_center(p, d + EPS, d + EPS);
        let near = |(a, b): (P, P)| !seg_misses(a, b, &at) && dist_point_seg(p, a, b) <= d;
        run.bbox.touches(&at) && self.edges(run).any(near)
    }
    /// The smallest square of a distance that `edge` finds between an edge and something with
    /// the bounding box `r`, but `m2` at most; `edge` gets the smallest so far. It starts
    /// with the run nearest to `r`, so that most others can be passed over.
    #[inline]
    fn nearest(&self, r: &Rect, m2: f64, edge: impl Fn(P, P, f64) -> f64) -> f64 {
        let of = |run: &Run, m2: f64| {
            let edges = self.edges(run);
            edges.fold(m2, |m2, (a, b)| minf(m2, edge(a, b, m2)))
        };
        let (mut first, mut d2) = (0, f64::INFINITY);
        if self.runs.len() > 1 {
            for (k, run) in self.runs.iter().enumerate() {
                let g = run.bbox.dist2_rect(r);
                if g < d2 {
                    (first, d2) = (k, g);
                }
            }
        }
        let mut m2 = self.runs.get(first).map_or(m2, |run| of(run, m2));
        for (k, run) in self.runs.iter().enumerate() {
            if k != first && run.bbox.dist2_rect(r) <= m2 {
                m2 = of(run, m2);
            }
        }
        m2
    }
}

/// Signed area (shoelace), positive for counter-clockwise rings in math orientation
/// (clockwise on screen with y down).
pub fn signed_area(ring: &[P]) -> f64 {
    let n = ring.len();
    if n < 3 {
        return 0.0;
    }
    let mut s = 0.0;
    for i in 0..n {
        let a = ring[i];
        let b = ring[(i + 1) % n];
        s += a.x * b.y - b.x * a.y;
    }
    s * 0.5
}

/// Turns every hole (ring after the first) against the outer ring, so that the non-zero
/// rule cuts it out whichever way it was given (spec §3.2).
pub fn orient_holes(rings: &mut [Vec<P>]) {
    let Some((outer, holes)) = rings.split_first_mut() else {
        return;
    };
    let outer = signed_area(outer);
    for h in holes {
        if signed_area(h) * outer > 0.0 {
            h.reverse();
        }
    }
}

/// Turns the rings of a polygon so that the non-zero rule fills what the polygon's own rule
/// fills, wound positively: the rings of several polygons taken together then fill their
/// union.
pub fn orient_rings(rings: &mut [Vec<P>], even_odd: bool) {
    if !even_odd {
        let sum: f64 = rings.iter().map(|r| signed_area(r)).sum();
        if sum < 0.0 {
            rings.iter_mut().for_each(|r| r.reverse());
        }
        return;
    }
    // a hole lies in an odd number of the other rings
    let holes: Vec<bool> = (0..rings.len())
        .map(|i| {
            let p = rings[i][0];
            let around = |&(k, r): &(usize, &Vec<P>)| k != i && winding(r, p) % 2 != 0;
            rings.iter().enumerate().filter(around).count() % 2 == 1
        })
        .collect();
    for (r, hole) in rings.iter_mut().zip(holes) {
        if (signed_area(r) < 0.0) != hole {
            r.reverse();
        }
    }
}

/// The outline of a line drawn with a round pen of radius `r`, as rings for the non-zero
/// rule: one around an open line, one along each side of a closed one. Its bends and ends
/// are round within the larger of 0.25 px and 1 % of `r`.
pub fn stroke_rings(line: &[P], r: f64, closed: bool) -> Vec<Vec<P>> {
    let mut walk = line.to_vec();
    walk.dedup();
    if closed && walk.len() > 1 && walk.first() == walk.last() {
        walk.pop();
    }
    match walk.len() {
        0 => return Vec::new(),
        1 => walk.push(walk[0] + P::new(EPS, 0.0)), // a dot
        _ => {}
    }
    let back: Vec<P> = walk.iter().rev().copied().collect();
    if closed {
        return vec![left_side(&walk, r), left_side(&back, r)];
    }
    walk.extend(&back[1..back.len() - 1]);
    vec![left_side(&walk, r)]
}

/// The left side (on screen) of a closed walk drawn with a round pen of radius `r`.
fn left_side(walk: &[P], r: f64) -> Vec<P> {
    let tol = maxf(0.25, 0.01 * r);
    let n = walk.len();
    let mut out = Vec::with_capacity(n);
    for i in 0..n {
        let p = walk[i];
        let (e0, e1) = (p - walk[(i + n - 1) % n], walk[(i + 1) % n] - p);
        let (d0, d1) = (e0.norm(), e1.norm());
        // the points beside `p` on the two edges
        let (a, b) = (P::new(d0.y, -d0.x) * r, P::new(d1.y, -d1.x) * r);
        let left = d0.cross(d1) < 0.0;
        let k = 1.0 + d0.dot(d1);
        // The sides of the two edges meet at `r/cos` of half the turn from `p`; in a left
        // turn that shortens both by `r·tan` of it.
        let meet = if left {
            -d0.cross(d1) * r < 0.5 * minf(e0.len(), e1.len()) * k
        } else {
            2.0 * r * r < (r + tol) * (r + tol) * k
        };
        if meet {
            out.push(p + (a + b) * (1.0 / k));
        } else if left {
            // too short for it: by way of `p`, both keep a half that is wound positively
            out.extend([p + a, p, p + b]);
        } else {
            let m = (d0 - d1).norm() * r;
            out.push(p + a);
            arc(p, a, m, tol, &mut out);
            out.push(p + m);
            arc(p, m, b, tol, &mut out);
            out.push(p + b);
        }
    }
    out
}

/// The points between `c + a` and `c + b` that keep the arc around `c` within `tol`.
fn arc(c: P, a: P, b: P, tol: f64, out: &mut Vec<P>) {
    let r = a.len();
    let s = a + b;
    if r - 0.5 * s.len() > tol {
        let m = s.norm() * r;
        arc(c, a, m, tol, out);
        out.push(c + m);
        arc(c, m, b, tol, out);
    }
}

/// Winding number of `p` with respect to one ring.
pub fn winding(ring: &[P], p: P) -> i32 {
    let n = ring.len();
    (0..n).map(|i| passes(ring[i], ring[(i + 1) % n], p)).sum()
}

/// How the edge `ab` passes `p` on its right: upwards 1, downwards −1, not at all 0.
#[inline]
fn passes(a: P, b: P, p: P) -> i32 {
    let up = rises(a, b, p);
    if (up > 0 && orient(a, b, p) > 0.0) || (up < 0 && orient(a, b, p) < 0.0) {
        up
    } else {
        0
    }
}

/// [`passes`] with the arithmetic of the even-odd rule or of the non-zero rule.
#[inline]
fn turn(a: P, b: P, even_odd: bool, p: P) -> i32 {
    if !even_odd {
        return passes(a, b, p);
    }
    let up = rises(a, b, p);
    if up != 0 && p.x < a.x + (p.y - a.y) / (b.y - a.y) * (b.x - a.x) {
        up
    } else {
        0
    }
}

/// How a way from `a` to `b` passes the height of `p`: upwards 1, downwards −1, else 0.
#[inline]
fn rises(a: P, b: P, p: P) -> i32 {
    i32::from(b.y > p.y) - i32::from(a.y > p.y)
}

/// How often edges from `a` to `b` in the box `bb` (grown by `EPS`) pass a point of `r` on
/// its right, if they are apart from `r` and all its points are alike.
#[inline]
fn turns_all(a: P, b: P, bb: &Rect, r: &Rect) -> Option<i32> {
    if r.y1 < bb.y0 || r.y0 > bb.y1 || r.x0 > bb.x1 {
        return Some(0);
    }
    let alike = |a: P| (a.y > r.y0) == (a.y > r.y1);
    (r.x1 < bb.x0 && alike(a) && alike(b)).then(|| rises(a, b, P::new(r.x0, r.y0)))
}

/// Point-in-polygon for multi-ring polygons with the non-zero or even-odd rule.
pub fn contains(rings: &Rings, even_odd: bool, p: P) -> bool {
    let w = rings.runs.iter().map(|run| rings.turns(run, even_odd, p));
    rings.covers(even_odd, w.sum())
}

/// The polygon's boundary comes as near to `p` as `d` ([`dist_boundary`] is at most `d`).
pub fn near_boundary(rings: &Rings, p: P, d: f64) -> bool {
    rings.runs.iter().any(|run| rings.comes_near(run, p, d))
}

/// How far the polygon (closed) goes from `o`, a point in it, in direction `d`: a bisection
/// between 0 and `far` for a place where it ends.
pub fn reach(rings: &Rings, even_odd: bool, o: P, d: P, far: f64) -> f64 {
    let (mut lo, mut hi) = (0.0, far);
    // the runs, and once they are few their edges, that are not alike to all points between
    // `lo` and `hi`, and the winding number that the others give each of these points
    let (mut runs, mut edges, mut w) = (rings.runs.clone(), Vec::new(), 0);
    for _ in 0..48 {
        if !runs.is_empty() || edges.len() > 1 {
            let way = bbox_of(&[o + d * lo, o + d * hi]);
            let mut differs = |a: P, b: P, bb: &Rect| {
                let turns = turns_all(a, b, bb, &way);
                w += turns.unwrap_or(0);
                turns.is_none()
            };
            runs.retain(|run| {
                let (a, b) = rings.ends(run);
                differs(a, b, &run.bbox)
            });
            if runs.len() < 3 {
                edges.extend(runs.iter().flat_map(|run| rings.edges(run)));
                runs.clear();
            }
            edges.retain(|&(a, b)| differs(a, b, &bbox_of(&[a, b]).inflate(EPS)));
        }
        let mid = (lo + hi) * 0.5;
        let p = o + d * mid;
        let by_run = runs.iter().map(|run| rings.turns(run, even_odd, p));
        let by_edge = edges.iter().map(|&(a, b)| turn(a, b, even_odd, p));
        if rings.covers(even_odd, w + by_run.chain(by_edge).sum::<i32>())
            || runs.iter().any(|run| rings.comes_near(run, p, 0.0))
            || edges.iter().any(|&(a, b)| dist2_point_seg(p, a, b) <= 0.0)
        {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    lo
}

/// The edges of `rings`.
pub fn edges(rings: &[Vec<P>]) -> impl Iterator<Item = (P, P)> + '_ {
    let ring = |r| (0..Vec::len(r)).map(move |i| (r[i], next(r, i + 1)));
    rings.iter().flat_map(ring)
}

/// Where the ray from `o` along the unit vector `d` crosses the boundary for the last time
/// or, if it misses the polygon, the boundary point nearest to `o`.
pub fn last_crossing(rings: &[Vec<P>], o: P, d: P) -> P {
    let mut far = -1.0;
    for (a, b) in edges(rings) {
        // on which side of the ray's line the ends lie
        let (u, v) = (d.cross(a - o), d.cross(b - o));
        if (u > 0.0) != (v > 0.0) {
            far = maxf(far, d.dot(a + (b - a) * (u / (u - v)) - o));
        }
    }
    if far >= 0.0 {
        o + d * far
    } else {
        closest_point(rings, o)
    }
}

/// The point of the boundary nearest to `p`.
pub fn closest_point(rings: &[Vec<P>], p: P) -> P {
    let (mut best, mut near) = (f64::INFINITY, p);
    for (a, b) in edges(rings) {
        let c = closest_on_seg(p, a, b);
        if p.dist(c) < best {
            (best, near) = (p.dist(c), c);
        }
    }
    near
}

/// Distance from `p` to the polygon boundary (unsigned).
pub fn dist_boundary(rings: &Rings, p: P) -> f64 {
    let at = Rect::new(p.x, p.y, p.x, p.y);
    let edge = |a, b, _| dist2_point_seg(p, a, b);
    rings.nearest(&at, f64::INFINITY, edge).sqrt()
}

/// Convex hull (Andrew's monotone chain). Returns vertices counter-clockwise in math
/// orientation, without collinear points. Deterministic for identical input.
pub fn convex_hull(points: &[P]) -> Vec<P> {
    let mut pts: Vec<P> = points.iter().copied().filter(|p| p.is_finite()).collect();
    crate::sort::sort_by(&mut pts, |a, b| {
        crate::math::cmp_f64(a.x, b.x).then(crate::math::cmp_f64(a.y, b.y))
    });
    pts.dedup();
    if pts.len() < 3 {
        return pts;
    }
    let mut lower: Vec<P> = Vec::with_capacity(pts.len());
    for &p in &pts {
        while lower.len() >= 2 && orient(lower[lower.len() - 2], lower[lower.len() - 1], p) <= 0.0 {
            lower.pop();
        }
        lower.push(p);
    }
    let mut upper: Vec<P> = Vec::with_capacity(pts.len());
    for &p in pts.iter().rev() {
        while upper.len() >= 2 && orient(upper[upper.len() - 2], upper[upper.len() - 1], p) <= 0.0 {
            upper.pop();
        }
        upper.push(p);
    }
    lower.pop();
    upper.pop();
    lower.extend(upper);
    lower
}

/// The open rectangle `r` intersects the polygon's interior (overlap > `EPS`).
pub fn overlaps_rect(rings: &Rings, even_odd: bool, bbox: &Rect, r: &Rect) -> bool {
    if !bbox.overlaps(r) {
        return false;
    }
    let inner = r.inflate(-EPS);
    if inner.is_empty() {
        return false;
    }
    // 1. A polygon edge passes through the rectangle interior.
    let mut corner = false;
    for run in &rings.runs {
        if !run.bbox.touches(&inner) {
            continue;
        }
        for (a, b) in rings.edges(run) {
            if !seg_misses(a, b, &inner) && super::seg_overlaps_rect(a, b, &inner) {
                return true;
            }
        }
        corner |= run.start == 0 && inner.contains_point(rings[run.ring as usize][0]);
    }
    // 2. No edge enters the rectangle: either the polygon is inside the rectangle (then a
    //    vertex of a ring is), or the rectangle is inside the polygon or disjoint.
    corner || contains(rings, even_odd, inner.center())
}

/// Rectangle `r` lies completely inside the polygon (with clearance `pad` from the
/// boundary).
pub fn contains_rect(rings: &Rings, even_odd: bool, r: &Rect, pad: f64) -> bool {
    let rr = r.inflate(pad);
    let rc = rr.corners();
    if !rc.iter().all(|&c| contains(rings, even_odd, c)) {
        return false;
    }
    let near = rings.runs.iter().filter(|run| run.bbox.touches(&rr));
    for (a, b) in near.flat_map(|run| rings.edges(run)) {
        if seg_misses(a, b, &rr) {
            continue;
        }
        // Any boundary edge entering the rectangle invalidates containment.
        if super::seg_overlaps_rect(a, b, &rr) {
            return false;
        }
        for i in 0..4 {
            if seg_cross_proper(a, b, rc[i], rc[(i + 1) % 4]) {
                return false;
            }
        }
    }
    true
}

/// Distance between the polygon (as an area) and a rectangle; 0 if they overlap or touch.
pub fn dist_rect(rings: &Rings, even_odd: bool, bbox: &Rect, r: &Rect) -> f64 {
    if overlaps_rect(rings, even_odd, bbox, r) {
        return 0.0;
    }
    let edge = |a, b, m2| {
        if apart(a, b, r, m2) {
            m2
        } else {
            dist2_seg_sides(a, b, r)
        }
    };
    rings.nearest(r, f64::INFINITY, edge).sqrt()
}

/// Distance between the polygon (as an area) and the segment `ab`; 0 if they touch.
pub fn dist_segment(rings: &Rings, even_odd: bool, a: P, b: P) -> f64 {
    if contains(rings, even_odd, a) || contains(rings, even_odd, b) {
        return 0.0;
    }
    let bb = bbox_of(&[a, b]);
    let edge = |p, q, m2| {
        if apart(p, q, &bb, m2) {
            m2
        } else {
            dist2_seg_seg(a, b, p, q)
        }
    };
    rings.nearest(&bb, f64::INFINITY, edge).sqrt()
}

/// The bounding box of the edge `ab` is farther from `r` than the square root of `m2`,
/// beyond rounding.
#[inline]
fn apart(a: P, b: P, r: &Rect, m2: f64) -> bool {
    bbox_of(&[a, b]).inflate(EPS).dist2_rect(r) > m2
}

/// Starting cells of [`polylabel`] at most (beyond, the cells grow; normal shapes have
/// far fewer: one per `min(w, h)` square of the bounding box).
pub const POLYLABEL_START_CELLS: f64 = 4096.0;

/// Refinement iterations of [`polylabel`] at most: `clamp(POLYLABEL_EDGE_WORK / edges,
/// 256, 100 000)`, so that huge polygons stay fast (polygons of up to 500 edges get the
/// full 100 000).
pub const POLYLABEL_EDGE_WORK: usize = 50_000_000;

/// Polylabel: the pole of inaccessibility (point inside the polygon farthest from its
/// boundary), with the given precision. Returns the point and its distance.
///
/// Deterministic: the queue is ordered by (potential, insertion index).
pub fn polylabel(rings: &Rings, even_odd: bool, precision: f64) -> (P, f64) {
    polylabel_without(rings, even_odd, &[], precision)
}

/// Refinement iterations of [`polylabel_without`] at most where polygons are cut out. What
/// is left around a smaller polygon is a ring, as far from its sides all around: the search
/// has a place on it long before it has seen that there is no better one.
pub const OWN_PART_STEPS: usize = 128;

/// [`polylabel`] of the polygon without the polygons `cut` (non-zero fill): the point of
/// that part farthest from its boundary (spec §6.5), as far as [`OWN_PART_STEPS`] find it.
/// The distance is 0 when nothing is left.
pub fn polylabel_without(
    rings: &Rings,
    even_odd: bool,
    cut: &[&Rings],
    precision: f64,
) -> (P, f64) {
    let bb = bbox_of(rings.first().map(|r| r.as_slice()).unwrap_or(&[]));
    if bb.is_empty() {
        return (P::new(0.0, 0.0), 0.0);
    }
    let w = bb.w();
    let h = bb.h();
    let mut cell = minf(w, h);
    if cell <= 0.0 {
        return (bb.center(), 0.0);
    }
    // at most about POLYLABEL_START_CELLS starting cells (extreme aspect ratios); a
    // cell larger than the short side leaves one row of max(w, h) / cell cells
    if (w / cell) * (h / cell) > POLYLABEL_START_CELLS {
        cell = maxf(
            (w * h / POLYLABEL_START_CELLS).sqrt(),
            maxf(w, h) / POLYLABEL_START_CELLS,
        );
    }
    #[derive(Clone, Copy)]
    struct Cell {
        c: P,
        h: f64,
        d: f64,
        max: f64,
        seq: u64,
    }
    impl PartialEq for Cell {
        fn eq(&self, o: &Self) -> bool {
            self.seq == o.seq
        }
    }
    impl Eq for Cell {}
    impl PartialOrd for Cell {
        fn partial_cmp(&self, o: &Self) -> Option<std::cmp::Ordering> {
            Some(self.cmp(o))
        }
    }
    impl Ord for Cell {
        // Max-heap on potential; ties: lower sequence number first.
        fn cmp(&self, o: &Self) -> std::cmp::Ordering {
            crate::math::cmp_f64(self.max, o.max).then(o.seq.cmp(&self.seq))
        }
    }
    let sqrt2 = std::f64::consts::SQRT_2;
    let mk = |c: P, h: f64, d: f64, seq: u64| Cell {
        c,
        h,
        d,
        max: d + h * sqrt2,
        seq,
    };
    let boxes: Vec<Rect> = (cut.iter()).map(|k| bbox_of(k.iter().flatten())).collect();
    // (the largest first: a point in a smaller one is mostly deeper in a larger one)
    let cuts = || cut.iter().zip(&boxes).rev();
    // the signed distance of a point in polygons that are cut out from the boundary of what
    // is left: it is as far outside as it is deep in the one it is deepest in, whatever the
    // polygon and the other ones are (where provinces fill a country, no point is elsewhere)
    let deep = |c: P| {
        let depth = |m: Option<f64>, (k, bb): (&&Rings, &Rect)| {
            if bb.contains_point(c) && contains(k, false, c) {
                let d = -dist_boundary(k, c);
                Some(m.map_or(d, |m| minf(m, d)))
            } else {
                m
            }
        };
        cuts().fold(None, depth)
    };
    // what `m`, the distance of a point in none of them from the boundary of what is left
    // of the polygon so far, becomes without `k` too: an edge of `k` counts only when nearer
    // (so one whose bounding box is as far away changes nothing)
    let beside = |m: f64, (k, bb): (&&Rings, &Rect), c: P| {
        let at = Rect::new(c.x, c.y, c.x, c.y);
        if m > 0.0 && bb.dist2_rect(&at) < m * m {
            let d2 = k.nearest(&at, m * m, |a, b, _| dist2_point_seg(c, a, b));
            if d2 < m * m {
                return d2.sqrt();
            }
        }
        m
    };
    // Initial best: centroid, then bbox center.
    let place = |c: P| {
        let d = dist_boundary(rings, c);
        let own = || cuts().fold(d, |m, k| beside(m, k, c));
        let d = match contains(rings, even_odd, c) {
            true => deep(c).unwrap_or_else(own),
            false => -d,
        };
        mk(c, 0.0, d, u64::MAX)
    };
    let mut best = place(ring_centroid(&rings[0]));
    let bc = place(bb.center());
    if bc.d > best.d {
        best = bc;
    }
    // no point in a ring is farther from it than the middle of a box is from its sides
    let m = bb.center();
    let most = minf(
        minf(m.x - bb.x0, bb.x1 - m.x),
        minf(m.y - bb.y0, bb.y1 - m.y),
    );
    if rings.distinct().len() == 1 && best.d >= most {
        return (best.c, best.d);
    }
    // Cells that can neither win nor be refined are not queued: `best` only gets better.
    let useful = |c: P, h: f64, seq: u64, best: &Cell| {
        let useful = |d: f64| {
            Some(mk(c, h, d, seq)).filter(|c| !(c.d <= best.d && c.max - best.d <= precision))
        };
        // (a point in polygons that are cut out is not measured against the polygon)
        let inside = !cut.is_empty() && contains(rings, even_odd, c);
        if let Some(d) = inside.then(|| deep(c)).flatten() {
            return useful(d);
        }
        // (one that is useless inside the polygon is as useless outside)
        let d = dist_boundary(rings, c);
        let cell = useful(d)?;
        if !(inside || cut.is_empty() && contains(rings, even_odd, c)) {
            return useful(-d);
        }
        // (what is left of a useless cell is not looked at)
        cuts().try_fold(cell, |cell, k| useful(beside(cell.d, k, c)))
    };
    let mut seq = 0u64;
    let mut queue = std::collections::BinaryHeap::new();
    let half = cell * 0.5;
    let mut y = bb.y0;
    while y < bb.y1 {
        let mut x = bb.x0;
        while x < bb.x1 {
            queue.extend(useful(P::new(x + half, y + half), half, seq, &best));
            seq += 1;
            x += cell;
        }
        y += cell;
    }
    // bounded work: each iteration evaluates 4 cells, each O(edges)
    let edges: usize = rings.iter().map(|r| r.len()).sum();
    let max_iterations = match cut {
        [] => (POLYLABEL_EDGE_WORK / edges.max(1)).clamp(256, 100_000),
        _ => OWN_PART_STEPS,
    };
    let mut iterations = 0usize;
    while let Some(c) = queue.pop() {
        iterations += 1;
        if iterations > max_iterations {
            break;
        }
        if c.d > best.d {
            best = c;
        }
        if c.max - best.d <= precision {
            continue;
        }
        let h2 = c.h * 0.5;
        for (dx, dy) in [(-1.0, -1.0), (1.0, -1.0), (-1.0, 1.0), (1.0, 1.0)] {
            let q = P::new(c.c.x + dx * h2, c.c.y + dy * h2);
            queue.extend(useful(q, h2, seq, &best));
            seq += 1;
        }
    }
    (best.c, maxf(best.d, 0.0))
}

/// Area centroid of a ring (falls back to the vertex mean for degenerate rings).
pub fn ring_centroid(ring: &[P]) -> P {
    let n = ring.len();
    if n == 0 {
        return P::new(0.0, 0.0);
    }
    let mut a = 0.0;
    let mut cx = 0.0;
    let mut cy = 0.0;
    for i in 0..n {
        let p = ring[i];
        let q = ring[(i + 1) % n];
        let f = p.x * q.y - q.x * p.y;
        a += f;
        cx += (p.x + q.x) * f;
        cy += (p.y + q.y) * f;
    }
    if a.abs() < 1e-12 {
        let mut s = P::new(0.0, 0.0);
        for &p in ring {
            s = s + p;
        }
        return s * (1.0 / n as f64);
    }
    P::new(cx / (3.0 * a), cy / (3.0 * a))
}

/// The main axis of a polygon with oppositely wound holes (spec §6.5): the direction of
/// its largest second moment of area about its centroid, as an angle in degrees in
/// (−90, 90], clockwise on screen from the x axis. `None` for a polygon without one: a
/// degenerate polygon, or one whose larger principal moment is less than
/// [`MAIN_AXIS_RATIO`] times the smaller. The moments are taken about `origin` (a point
/// near the polygon, which keeps the sums small) and moved to the centroid.
pub fn main_axis(rings: &[Vec<P>], origin: P) -> Option<f64> {
    let (mut a, mut cx, mut cy) = (0.0, 0.0, 0.0);
    let (mut ixx, mut iyy, mut ixy) = (0.0, 0.0, 0.0);
    for ring in rings {
        let n = ring.len();
        for i in 0..n {
            let p = ring[i] - origin;
            let q = ring[(i + 1) % n] - origin;
            let f = p.x * q.y - q.x * p.y;
            a += f;
            cx += (p.x + q.x) * f;
            cy += (p.y + q.y) * f;
            ixx += (p.x * p.x + p.x * q.x + q.x * q.x) * f;
            iyy += (p.y * p.y + p.y * q.y + q.y * q.y) * f;
            ixy += (p.x * q.y + 2.0 * p.x * p.y + 2.0 * q.x * q.y + q.x * p.y) * f;
        }
    }
    if a.is_nan() || a.abs() <= 1e-12 {
        return None;
    }
    // area = a / 2; first moments / 6, second moments / 12 (the mixed one / 24)
    let (cx, cy) = (cx / (3.0 * a), cy / (3.0 * a));
    let mxx = ixx / (6.0 * a) - cx * cx;
    let myy = iyy / (6.0 * a) - cy * cy;
    let mxy = ixy / (12.0 * a) - cx * cy;
    let d = mxx - myy;
    let t = (d * d + 4.0 * mxy * mxy).sqrt();
    let (hi, lo) = ((mxx + myy + t) * 0.5, (mxx + myy - t) * 0.5);
    if !(hi.is_finite() && lo > 0.0 && hi >= MAIN_AXIS_RATIO * lo) {
        return None;
    }
    Some(0.5 * la_expr::det_math::atan2_deg(2.0 * mxy, d))
}

/// A polygon has a main axis when its larger principal moment is at least this many times
/// the smaller (an axis ratio of about 1.41).
pub const MAIN_AXIS_RATIO: f64 = 2.0;

/// A ring cut to a rectangle (Sutherland–Hodgman: against the left, right, top and bottom
/// side in this order; a vertex on a side counts as inside). Where the ring leaves the
/// rectangle, the result runs along its sides instead: inside the rectangle the polygon
/// covers the same points, with the same winding, and its boundary is the same (spec
/// §6.5). Empty when nothing of the ring is left.
pub fn clip_ring(ring: &[P], r: &Rect) -> Vec<P> {
    let mut pts: Vec<P> = ring.to_vec();
    for side in 0..4 {
        if pts.is_empty() {
            break;
        }
        let inside = |p: P| match side {
            0 => p.x >= r.x0,
            1 => p.x <= r.x1,
            2 => p.y >= r.y0,
            _ => p.y <= r.y1,
        };
        let cut = |a: P, b: P| match side {
            0 => P::new(r.x0, a.y + (b.y - a.y) * (r.x0 - a.x) / (b.x - a.x)),
            1 => P::new(r.x1, a.y + (b.y - a.y) * (r.x1 - a.x) / (b.x - a.x)),
            2 => P::new(a.x + (b.x - a.x) * (r.y0 - a.y) / (b.y - a.y), r.y0),
            _ => P::new(a.x + (b.x - a.x) * (r.y1 - a.y) / (b.y - a.y), r.y1),
        };
        let n = pts.len();
        let mut out = Vec::with_capacity(n + 4);
        for i in 0..n {
            let a = pts[(i + n - 1) % n];
            let b = pts[i];
            if inside(b) {
                if !inside(a) {
                    out.push(cut(a, b));
                }
                out.push(b);
            } else if inside(a) {
                out.push(cut(a, b));
            }
        }
        pts = out;
    }
    pts
}

/// The room of rectangle `r` inside the polygon: its distance from the polygon's boundary
/// (0 when an edge touches or crosses it), but `cap` at most. For a rectangle inside the
/// polygon.
pub fn room_rect_within(rings: &Rings, r: &Rect, cap: f64) -> f64 {
    let edge = |a, b, m2| {
        if apart(a, b, r, m2) {
            m2
        } else {
            dist2_seg_rect(a, b, r)
        }
    };
    // (a little more than `cap`, which is exact for a room that is not smaller)
    let far = cap + EPS;
    minf(cap, rings.nearest(r, far * far, edge).sqrt())
}

/// Total absolute area of a multi-ring polygon under its fill rule, approximated by the
/// signed-area sum for non-zero (outer minus holes when holes are oppositely oriented)
/// and by |outer| − Σ|holes| for even-odd.
pub fn area(rings: &[Vec<P>], even_odd: bool) -> f64 {
    if rings.is_empty() {
        return 0.0;
    }
    if even_odd {
        let mut a = signed_area(&rings[0]).abs();
        for r in &rings[1..] {
            a -= signed_area(r).abs();
        }
        maxf(a, 0.0)
    } else {
        let mut s = 0.0;
        for r in rings {
            s += signed_area(r);
        }
        s.abs()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::geom::seg_seg_dist;

    fn square(x: f64, y: f64, s: f64) -> Vec<P> {
        vec![
            P::new(x, y),
            P::new(x + s, y),
            P::new(x + s, y + s),
            P::new(x, y + s),
        ]
    }

    /// A `w` × `h` rectangle around (`cx`, `cy`), turned by `deg` (clockwise on screen).
    fn slab(cx: f64, cy: f64, w: f64, h: f64, deg: f64) -> Vec<P> {
        let (sin, cos) = crate::math::sin_cos_deg(deg);
        [(-w, -h), (w, -h), (w, h), (-w, h)]
            .iter()
            .map(|&(x, y)| P::new(cx, cy) + P::new(x * 0.5, y * 0.5).rotate(cos, sin))
            .collect()
    }

    #[test]
    fn a_cut_polygon_holds_the_same_boxes_in_view() {
        // a star with a hole that runs out of the view on every side
        let view = Rect::new(0.0, 0.0, 400.0, 300.0);
        let star = (0..14).map(|i| {
            let (sin, cos) = crate::math::sin_cos_deg(i as f64 * 360.0 / 14.0);
            let r = if i % 2 == 0 { 400.0 } else { 130.0 };
            P::new(230.0, 160.0) + P::new(r * cos, r * sin)
        });
        let mut rings = vec![star.collect(), square(180.0, 120.0, 60.0)];
        orient_holes(&mut rings);
        let cut: Vec<Vec<P>> = rings.iter().map(|r| clip_ring(r, &view)).collect();
        let (rings, cut) = (Rings::from(rings), Rings::from(cut));
        let mut seen = [0, 0];
        for k in 0..36 * 29 {
            let (x, y) = ((k % 36) as f64 * 10.0, (k / 36) as f64 * 10.0);
            let r = Rect::xywh(x + 0.5, y + 0.5, 48.0, 8.0);
            let inside = contains_rect(&rings, false, &r, 0.0);
            assert_eq!(contains_rect(&cut, false, &r, 0.0), inside, "{r:?}");
            seen[usize::from(inside)] += 1;
        }
        assert!(seen.iter().all(|&n| n > 100), "{seen:?}");
    }

    #[test]
    fn stroke_rings_cover_what_the_pen_does() {
        // bends both ways, edges shorter than the pen is wide, a way back, a crossing
        let line: Vec<P> = [
            (40, 40),
            (90, 40),
            (90, 90),
            (94, 90),
            (94, 60),
            (140, 60),
            (110, 60),
            (110, 110),
            (30, 70),
        ]
        .iter()
        .map(|&(x, y)| P::new(x as f64, y as f64))
        .collect();
        for r in [0.5, 6.0, 40.0] {
            for closed in [false, true] {
                let rings = Rings::from(stroke_rings(&line, r, closed));
                assert_eq!(rings.len(), if closed { 2 } else { 1 });
                for k in 0..90 * 80 {
                    let p = P::new((k % 90) as f64 * 2.0 + 0.7, (k / 90) as f64 * 2.0 + 0.3);
                    let edges = line.windows(2).map(|e| (e[0], e[1]));
                    let last = closed.then_some((line[8], line[0]));
                    let d = edges
                        .chain(last)
                        .map(|(a, b)| dist_point_seg(p, a, b))
                        .fold(f64::INFINITY, minf);
                    if (d - r).abs() > maxf(0.25, 0.01 * r) {
                        assert_eq!(contains(&rings, false, p), d < r, "{p:?} {r} {closed}");
                    }
                }
            }
        }
        // a dot, and nothing
        let dot = Rings::from(stroke_rings(&[P::new(5.0, 5.0); 2], 3.0, true));
        assert!(contains(&dot, false, P::new(7.0, 6.0)));
        assert!(!contains(&dot, false, P::new(7.5, 7.5)));
        assert!(stroke_rings(&[], 3.0, false).is_empty());
        // no edge crosses the inside of a band that bends gently: a label fits in
        let bow: Vec<P> = (0..=20)
            .map(|k| P::new(10.0 * k as f64, 0.05 * (k * k) as f64))
            .collect();
        let band = Rings::from(stroke_rings(&bow, 12.0, false));
        assert_eq!(band[0].len(), 2 * 19 + 2 * 9);
        assert!(contains_rect(
            &band,
            false,
            &Rect::new(20.0, -8.0, 80.0, 8.0),
            0.0
        ));
    }

    #[test]
    fn oriented_rings_add_up() {
        let back = |mut r: Vec<P>| {
            r.reverse();
            r
        };
        // even-odd: a hole wound like its ring, with an island in it
        let mut target = vec![
            back(square(0.0, 0.0, 90.0)),
            back(square(10.0, 10.0, 70.0)),
            back(square(30.0, 30.0, 30.0)),
        ];
        orient_rings(&mut target, true);
        // non-zero: a frame wound the other way
        let mut frame = vec![back(square(60.0, 0.0, 40.0)), square(70.0, 10.0, 20.0)];
        orient_rings(&mut frame, false);
        let both = Rings::from([target, frame].concat());
        let inside = |x: f64, y: f64| contains(&both, false, P::new(x, y));
        assert!(inside(5.0, 20.0)); // the target's ring
        assert!(!inside(20.0, 20.0)); // its hole
        assert!(inside(45.0, 45.0)); // its island
        assert!(inside(65.0, 20.0)); // the frame, in the hole of the target
        assert!(!inside(75.0, 20.0)); // the hole of both
        assert!(inside(85.0, 20.0)); // the target's ring, in the hole of the frame
        assert!(inside(95.0, 20.0)); // the frame alone
    }

    #[test]
    fn main_axis_follows_the_long_side() {
        let o = P::new(0.0, 0.0);
        for deg in [-60.0, -35.0, 0.0, 20.0, 45.0, 80.0] {
            let a = main_axis(&[slab(300.0, 200.0, 200.0, 40.0, deg)], o).unwrap();
            assert!((a - deg).abs() < 1e-9, "{deg}: {a}");
        }
        // an upright strip: 90°, whichever way it is wound
        let mut up = slab(10.0, 10.0, 20.0, 300.0, 0.0);
        assert_eq!(main_axis(std::slice::from_ref(&up), o), Some(90.0));
        up.reverse();
        assert_eq!(main_axis(&[up], o), Some(90.0));
        // compact and degenerate polygons have none
        assert_eq!(main_axis(&[square(5.0, 5.0, 40.0)], o), None);
        assert_eq!(main_axis(&[slab(0.0, 0.0, 50.0, 40.0, 30.0)], o), None);
        assert_eq!(
            main_axis(&[vec![o, P::new(10.0, 0.0), P::new(20.0, 0.0)]], o),
            None
        );
        assert_eq!(main_axis(&[], o), None);
        // a hole (wound the other way) counts: two blocks side by side have an axis
        let outer = slab(0.0, 0.0, 100.0, 80.0, 0.0);
        let mut hole = slab(0.0, 0.0, 30.0, 76.0, 0.0);
        hole.reverse();
        assert_eq!(main_axis(std::slice::from_ref(&outer), o), None);
        let a = main_axis(&[outer, hole], o).unwrap();
        assert!(a.abs() < 1e-9, "{a}");
    }

    #[test]
    fn room_rect_is_the_distance_from_the_boundary() {
        let sq = Rings::from(vec![square(0.0, 0.0, 100.0)]);
        assert_eq!(
            room_rect_within(&sq, &Rect::new(40.0, 45.0, 60.0, 55.0), f64::INFINITY),
            40.0
        );
        assert_eq!(
            room_rect_within(&sq, &Rect::new(10.0, 45.0, 60.0, 55.0), f64::INFINITY),
            10.0
        );
        assert_eq!(
            room_rect_within(&sq, &Rect::new(0.0, 45.0, 60.0, 55.0), f64::INFINITY),
            0.0
        );
        // a hole counts
        let holed = Rings::from(vec![square(0.0, 0.0, 100.0), square(70.0, 40.0, 10.0)]);
        assert_eq!(
            room_rect_within(&holed, &Rect::new(40.0, 45.0, 60.0, 55.0), f64::INFINITY),
            10.0
        );
    }

    #[test]
    fn containment_rules() {
        let outer = square(0.0, 0.0, 10.0);
        let hole = square(3.0, 3.0, 4.0);
        let rings = Rings::from(vec![outer.clone(), hole.clone()]);
        assert!(contains(&rings, true, P::new(1.0, 1.0)));
        assert!(!contains(&rings, true, P::new(5.0, 5.0)));
        // non-zero with same orientation: hole is filled
        assert!(contains(&rings, false, P::new(5.0, 5.0)));
        let mut rev = hole;
        rev.reverse();
        assert!(!contains(&vec![outer, rev].into(), false, P::new(5.0, 5.0)));
    }

    #[test]
    fn hull_square_with_inner_points() {
        let mut pts = square(0.0, 0.0, 10.0);
        pts.push(P::new(5.0, 5.0));
        pts.push(P::new(5.0, 0.0));
        let h = convex_hull(&pts);
        assert_eq!(h.len(), 4);
    }

    #[test]
    fn rect_tests() {
        let poly = Rings::from(vec![square(0.0, 0.0, 10.0)]);
        let bb = Rect::xywh(0.0, 0.0, 10.0, 10.0);
        assert!(overlaps_rect(
            &poly,
            false,
            &bb,
            &Rect::xywh(5.0, 5.0, 10.0, 10.0)
        ));
        assert!(!overlaps_rect(
            &poly,
            false,
            &bb,
            &Rect::xywh(10.0, 0.0, 5.0, 5.0)
        ));
        assert!(overlaps_rect(
            &poly,
            false,
            &bb,
            &Rect::xywh(2.0, 2.0, 1.0, 1.0)
        ));
        assert!(contains_rect(
            &poly,
            false,
            &Rect::xywh(2.0, 2.0, 3.0, 3.0),
            0.5
        ));
        assert!(!contains_rect(
            &poly,
            false,
            &Rect::xywh(8.0, 2.0, 3.0, 3.0),
            0.0
        ));
        assert!(
            (dist_rect(&poly, false, &bb, &Rect::xywh(13.0, 0.0, 2.0, 2.0)) - 3.0).abs() < 1e-12
        );
    }

    /// All edges of a multi-ring polygon as segment pairs.
    fn edges(rings: &[Vec<P>]) -> Vec<(P, P)> {
        let of = |r: &Vec<P>| {
            (0..r.len())
                .map(|i| (r[i], next(r, i + 1)))
                .collect::<Vec<_>>()
        };
        rings.iter().flat_map(of).collect()
    }

    /// Passing over far runs, edges and sides leaves the answers as they are, bit for bit:
    /// against every edge and side, for any coordinates and for ones that line up and touch.
    #[test]
    fn queries_answer_like_every_edge() {
        let mut rng = la_expr::det_math::Pcg32::new(3);
        let (mut within, mut apart) = (0, 0);
        for t in 0..20_000 {
            // one ring of 5 vertices up to three of 30 (many runs), each around a place
            let (n, size) = ([5, 9, 30][t / 2 % 3], [12.0, 40.0][t / 6 % 2]);
            let mut v = |size: f64| {
                let x = rng.next_f64() * size;
                if t % 2 == 0 {
                    x
                } else {
                    x.floor()
                }
            };
            let mut ring = |_| {
                let c = P::new(v(size), v(size));
                (0..n).map(|_| c + P::new(v(12.0), v(12.0))).collect()
            };
            let mut rings: Vec<Vec<P>> = (0..1 + t % 3).map(&mut ring).collect();
            if t % 4 == 1 {
                rings.extend(rings.clone()); // a stroke that repeats the fill
            }
            let rings = Rings::from(rings);
            let edges = edges(&rings);
            let nearest = |d: &dyn Fn(P, P) -> f64| {
                edges
                    .iter()
                    .fold(f64::INFINITY, |m, &(a, b)| minf(m, d(a, b)))
            };
            let same = |got: f64, want: f64, what: &str| {
                assert_eq!(
                    got.to_bits(),
                    want.to_bits(),
                    "{what} {t}: {got} for {want}"
                );
            };
            let (x, y) = (v(size), v(size));
            let r = Rect::new(x, y, x + 0.5 * v(12.0), y + 0.5 * v(12.0));
            let (p, q, k) = (P::new(x, y), P::new(v(size), v(size)), r.corners());
            for even_odd in [false, true] {
                let inside = |p: P| {
                    if even_odd {
                        let right =
                            |a: P, b: P| p.x < a.x + (p.y - a.y) / (b.y - a.y) * (b.x - a.x);
                        let passes = |&&(a, b): &&(P, P)| (a.y > p.y) != (b.y > p.y) && right(a, b);
                        edges.iter().filter(passes).count() % 2 == 1
                    } else {
                        rings.iter().map(|r| winding(r, p)).sum::<i32>() != 0
                    }
                };
                assert_eq!(contains(&rings, even_odd, p), inside(p), "{t}: {p:?}");
                if t % 5 == 0 {
                    let d = (q - p).norm();
                    let on = |p: P| edges.iter().any(|&(a, b)| dist_point_seg(p, a, b) <= 0.0);
                    let (mut lo, mut hi) = (0.0, 40.0);
                    for _ in 0..48 {
                        let mid = (lo + hi) * 0.5;
                        let c = p + d * mid;
                        (lo, hi) = if inside(c) || on(c) {
                            (mid, hi)
                        } else {
                            (lo, mid)
                        };
                    }
                    same(reach(&rings, even_odd, p, d, 40.0), lo, "reach");
                }
                let bbox = bbox_of(rings.iter().flatten());
                let inner = r.inflate(-EPS);
                let enters = |&(a, b): &(P, P)| crate::geom::seg_overlaps_rect(a, b, &inner);
                let over = bbox.overlaps(&r)
                    && !inner.is_empty()
                    && (edges.iter().any(enters)
                        || inside(inner.center())
                        || rings.iter().any(|r| inner.contains_point(r[0])));
                assert_eq!(
                    overlaps_rect(&rings, even_odd, &bbox, &r),
                    over,
                    "{t}: {r:?}"
                );
                let gap = nearest(&|a, b| {
                    let side = |i: usize| seg_seg_dist(a, b, k[i], k[(i + 1) % 4]);
                    let d = (0..4).map(side).fold(f64::INFINITY, minf);
                    same(dist2_seg_sides(a, b, &r).sqrt(), d, "sides");
                    d
                });
                let gap = if over { 0.0 } else { gap };
                same(dist_rect(&rings, even_odd, &bbox, &r), gap, "rectangle");
                let leader = if inside(p) || inside(q) {
                    0.0
                } else {
                    nearest(&|a, b| seg_seg_dist(p, q, a, b))
                };
                same(dist_segment(&rings, even_odd, p, q), leader, "segment");
                let small = Rect::from_center(p, 0.25, 0.25);
                let pad = small.inflate(0.25);
                let crosses = |&(a, b): &(P, P)| {
                    let c = pad.corners();
                    crate::geom::seg_overlaps_rect(a, b, &pad)
                        || (0..4).any(|i| seg_cross_proper(a, b, c[i], c[(i + 1) % 4]))
                };
                let fits = pad.corners().into_iter().all(inside) && !edges.iter().any(crosses);
                assert_eq!(
                    contains_rect(&rings, even_odd, &small, 0.25),
                    fits,
                    "{t}: {p:?}"
                );
                within += usize::from(fits);
                apart += usize::from(gap > 0.0);
            }
            let d = nearest(&|a, b| dist_point_seg(p, a, b));
            same(dist_boundary(&rings, p), d, "point");
            for near in [0.0, 0.5] {
                assert_eq!(near_boundary(&rings, p, near), d <= near, "{t}: {p:?}");
            }
            let room = nearest(&|a, b| crate::geom::dist_seg_rect(a, b, &r));
            same(room_rect_within(&rings, &r, 3.0), minf(room, 3.0), "room");
        }
        assert!(within > 200 && apart > 5000, "{within} {apart}");
    }

    #[test]
    fn polylabel_square_center() {
        let (p, d) = polylabel(&vec![square(0.0, 0.0, 10.0)].into(), false, 0.1);
        assert!((p.x - 5.0).abs() < 0.2 && (p.y - 5.0).abs() < 0.2);
        assert!((d - 5.0).abs() < 0.2);
    }

    #[test]
    fn polylabel_l_shape() {
        let l = vec![
            P::new(0.0, 0.0),
            P::new(100.0, 0.0),
            P::new(100.0, 20.0),
            P::new(20.0, 20.0),
            P::new(20.0, 100.0),
            P::new(0.0, 100.0),
        ];
        let l = Rings::from(vec![l]);
        let (p, d) = polylabel(&l, false, 0.5);
        assert!(contains(&l, false, p));
        assert!(d >= 9.0);
    }
}
