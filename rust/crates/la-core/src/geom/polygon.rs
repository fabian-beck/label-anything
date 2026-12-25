//! Polygon utilities: area, containment, hull, distances, intersection tests, polylabel.
//!
//! A polygon is a list of rings (`Vec<Vec<P>>`); rings are implicitly closed. With the
//! non-zero rule the first ring is usually the outer boundary and the rest are holes
//! (their orientation does not matter for even-odd).

use super::{
    closest_on_seg, dist_point_seg, dist_seg_sides, orient, seg_cross_proper, seg_misses, Rect,
    EPS, P,
};
use crate::math::{maxf, minf};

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
    let mut w = 0;
    for i in 0..n {
        w += turn(ring[i], ring[(i + 1) % n], false, p);
    }
    w
}

/// What the edge `ab` adds to the winding number of `p`: ±1 when it passes the row of `p` on
/// one side of it (with the even-odd rule, which only counts edges, always 1).
#[inline]
fn turn(a: P, b: P, even_odd: bool, p: P) -> i32 {
    if even_odd {
        let passes = (a.y > p.y) != (b.y > p.y);
        i32::from(passes && p.x < a.x + (p.y - a.y) / (b.y - a.y) * (b.x - a.x))
    } else if a.y <= p.y {
        i32::from(b.y > p.y && orient(a, b, p) > 0.0)
    } else {
        -i32::from(b.y <= p.y && orient(a, b, p) < 0.0)
    }
}

/// Whether a point with the winding number `w` (even-odd: the number of edges) is inside.
#[inline]
pub fn fills(w: i32, even_odd: bool) -> bool {
    if even_odd {
        w % 2 != 0
    } else {
        w != 0
    }
}

/// Point-in-polygon for multi-ring polygons with the non-zero or even-odd rule.
pub fn contains(rings: &[Vec<P>], even_odd: bool, p: P) -> bool {
    let w = edges(rings).map(|(a, b)| turn(a, b, even_odd, p)).sum();
    fills(w, even_odd)
}

/// How far the ray from `o`, a point of the polygon, runs along the unit vector `d` until it
/// leaves it: 48 halvings of `0..far` for a point that is inside or on an edge.
pub fn exit_ray(rings: &[Vec<P>], even_odd: bool, o: P, d: P, far: f64) -> f64 {
    let (mut lo, mut hi) = (0.0, far);
    // The edges that can still tell points of `lo..hi` apart, and what the others add to the
    // winding number of all of them.
    let mut open: Vec<(P, P)> = edges(rings).collect();
    let mut rest = 0;
    for _ in 0..48 {
        let mid = (lo + hi) * 0.5;
        let p = o + d * mid;
        let w = open
            .iter()
            .map(|&(a, b)| turn(a, b, even_odd, p))
            .sum::<i32>()
            + rest;
        if fills(w, even_odd) || open.iter().any(|&(a, b)| dist_point_seg(p, a, b) == 0.0) {
            lo = mid;
        } else {
            hi = mid;
        }
        let (p, q) = (o + d * lo, o + d * hi);
        open.retain(|&(a, b)| {
            // no point of `lo..hi` is on the edge's line, nor in the row of one of its ends
            let (u, v, tol) = (orient(a, b, p), orient(a, b, q), EPS * a.dist(b));
            let settled = (minf(u, v) > tol || maxf(u, v) < -tol)
                && (a.y > p.y) == (a.y > q.y)
                && (b.y > p.y) == (b.y > q.y);
            if settled {
                rest += turn(a, b, even_odd, p);
            }
            !settled
        });
    }
    lo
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
pub fn dist_boundary(rings: &[Vec<P>], p: P) -> f64 {
    let mut m = f64::INFINITY;
    for r in rings {
        let n = r.len();
        for i in 0..n {
            m = minf(m, dist_point_seg(p, r[i], r[(i + 1) % n]));
        }
    }
    m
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

/// All edges of a multi-ring polygon as segment pairs.
pub fn edges(rings: &[Vec<P>]) -> impl Iterator<Item = (P, P)> + '_ {
    rings.iter().flat_map(|r| {
        let n = r.len();
        (0..n).map(move |i| (r[i], r[(i + 1) % n]))
    })
}

/// The open rectangle `r` intersects the polygon's interior (overlap > `EPS`).
pub fn overlaps_rect(rings: &[Vec<P>], even_odd: bool, bbox: &Rect, r: &Rect) -> bool {
    if !bbox.overlaps(r) {
        return false;
    }
    let inner = r.inflate(-EPS);
    if inner.is_empty() {
        return false;
    }
    // 1. A polygon edge passes through the rectangle interior.
    for (a, b) in edges(rings) {
        if !seg_misses(a, b, &inner) && super::seg_overlaps_rect(a, b, &inner) {
            return true;
        }
    }
    // 2. No edge enters the rectangle: either the rectangle is inside the polygon or
    //    disjoint (or the polygon is inside the rectangle).
    if contains(rings, even_odd, inner.center()) {
        return true;
    }
    // 3. Polygon inside rectangle: any vertex strictly inside.
    for ring in rings {
        if let Some(&v) = ring.first() {
            if inner.contains_point(v) {
                return true;
            }
        }
    }
    false
}

/// Rectangle `r` lies completely inside the polygon (with clearance `pad` from the
/// boundary).
pub fn contains_rect(rings: &[Vec<P>], even_odd: bool, r: &Rect, pad: f64) -> bool {
    let rr = r.inflate(pad);
    for c in rr.corners() {
        if !contains(rings, even_odd, c) {
            return false;
        }
    }
    let rc = rr.corners();
    for (a, b) in edges(rings) {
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
pub fn dist_rect(rings: &[Vec<P>], even_odd: bool, bbox: &Rect, r: &Rect) -> f64 {
    if overlaps_rect(rings, even_odd, bbox, r) {
        return 0.0;
    }
    let mut m = f64::INFINITY;
    for (a, b) in edges(rings) {
        // (an edge farther than the nearest so far, beyond rounding, cannot be nearer)
        if !seg_misses(a, b, &r.inflate(m * (1.0 + 1e-9))) {
            m = minf(m, dist_seg_sides(a, b, r));
        }
    }
    m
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
pub fn polylabel(rings: &[Vec<P>], even_odd: bool, precision: f64) -> (P, f64) {
    let bb = super::bbox_of(rings.first().map(|r| r.as_slice()).unwrap_or(&[]));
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
    let sdist = |p: P| -> f64 {
        let d = dist_boundary(rings, p);
        if contains(rings, even_odd, p) {
            d
        } else {
            -d
        }
    };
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
    let mk = |c: P, h: f64, seq: u64| -> Cell {
        let d = sdist(c);
        Cell {
            c,
            h,
            d,
            max: d + h * sqrt2,
            seq,
        }
    };
    let mut seq = 0u64;
    let mut queue = std::collections::BinaryHeap::new();
    let half = cell * 0.5;
    let mut y = bb.y0;
    while y < bb.y1 {
        let mut x = bb.x0;
        while x < bb.x1 {
            queue.push(mk(P::new(x + half, y + half), half, seq));
            seq += 1;
            x += cell;
        }
        y += cell;
    }
    // Initial best: centroid, then bbox center.
    let centroid = ring_centroid(&rings[0]);
    let mut best = mk(centroid, 0.0, u64::MAX);
    let bc = mk(bb.center(), 0.0, u64::MAX);
    if bc.d > best.d {
        best = bc;
    }
    // bounded work: each iteration evaluates 4 cells, each O(edges)
    let edges: usize = rings.iter().map(|r| r.len()).sum();
    let max_iterations = (POLYLABEL_EDGE_WORK / edges.max(1)).clamp(256, 100_000);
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
            queue.push(mk(P::new(c.c.x + dx * h2, c.c.y + dy * h2), h2, seq));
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
/// (0 when an edge touches or crosses it), but `cap` at most: the edges farther away than
/// the room that counts are skipped by their bounding boxes. For a rectangle inside the
/// polygon.
pub fn room_rect_within(rings: &[Vec<P>], r: &Rect, cap: f64) -> f64 {
    let mut m = cap;
    for (a, b) in edges(rings) {
        // an edge whose bounding box is no nearer than the nearest edge so far is skipped
        let dx = maxf(maxf(r.x0 - maxf(a.x, b.x), minf(a.x, b.x) - r.x1), 0.0);
        let dy = maxf(maxf(r.y0 - maxf(a.y, b.y), minf(a.y, b.y) - r.y1), 0.0);
        if dx * dx + dy * dy >= m * m {
            continue;
        }
        m = minf(m, super::dist_seg_rect(a, b, r));
    }
    m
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
                let rings = stroke_rings(&line, r, closed);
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
        let dot = stroke_rings(&[P::new(5.0, 5.0); 2], 3.0, true);
        assert!(contains(&dot, false, P::new(7.0, 6.0)));
        assert!(!contains(&dot, false, P::new(7.5, 7.5)));
        assert!(stroke_rings(&[], 3.0, false).is_empty());
        // no edge crosses the inside of a band that bends gently: a label fits in
        let bow: Vec<P> = (0..=20)
            .map(|k| P::new(10.0 * k as f64, 0.05 * (k * k) as f64))
            .collect();
        let band = stroke_rings(&bow, 12.0, false);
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
        let both = [target, frame].concat();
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
        let sq = [square(0.0, 0.0, 100.0)];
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
        let holed = [square(0.0, 0.0, 100.0), square(70.0, 40.0, 10.0)];
        assert_eq!(
            room_rect_within(&holed, &Rect::new(40.0, 45.0, 60.0, 55.0), f64::INFINITY),
            10.0
        );
    }

    #[test]
    fn containment_rules() {
        let outer = square(0.0, 0.0, 10.0);
        let hole = square(3.0, 3.0, 4.0);
        let rings = vec![outer.clone(), hole.clone()];
        assert!(contains(&rings, true, P::new(1.0, 1.0)));
        assert!(!contains(&rings, true, P::new(5.0, 5.0)));
        // non-zero with same orientation: hole is filled
        assert!(contains(&rings, false, P::new(5.0, 5.0)));
        let mut rev = hole;
        rev.reverse();
        assert!(!contains(&[outer, rev], false, P::new(5.0, 5.0)));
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
        let poly = vec![square(0.0, 0.0, 10.0)];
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

    /// Skipping far edges and sides leaves the distances as they are, bit for bit: against
    /// every edge and side, for any coordinates and for ones that line up and touch.
    #[test]
    fn dist_rect_is_the_nearest_of_every_edge_and_side() {
        let mut rng = la_expr::det_math::Pcg32::new(3);
        let mut apart = 0;
        for t in 0..20_000 {
            let mut v = || {
                let x = rng.next_f64() * 12.0;
                if t % 2 == 0 {
                    x
                } else {
                    x.floor()
                }
            };
            let ring: Vec<P> = (0..5).map(|_| P::new(v(), v())).collect();
            let (x, y) = (v(), v());
            let r = Rect::new(x, y, x + 0.5 * v(), y + 0.5 * v());
            let c = r.corners();
            let plain = |a: P, b: P| {
                let side = |i: usize| crate::geom::seg_seg_dist(a, b, c[i], c[(i + 1) % 4]);
                (0..4).map(side).fold(f64::INFINITY, minf)
            };
            let rings = [ring];
            for (a, b) in edges(&rings) {
                assert_eq!(dist_seg_sides(a, b, &r).to_bits(), plain(a, b).to_bits());
            }
            let bbox = crate::geom::bbox_of(&rings[0]);
            let want = if overlaps_rect(&rings, false, &bbox, &r) {
                0.0
            } else {
                edges(&rings).fold(f64::INFINITY, |m, (a, b)| minf(m, plain(a, b)))
            };
            let got = dist_rect(&rings, false, &bbox, &r);
            assert_eq!(got.to_bits(), want.to_bits(), "{rings:?} {r:?}");
            apart += usize::from(want > 0.0);
        }
        assert!(apart > 2000, "{apart}");
    }

    /// Edges that no longer count change nothing: against halvings that look at every edge,
    /// bit for bit, with both rules, for any coordinates and for ones that line up.
    #[test]
    fn exit_ray_is_the_bisection_on_containment() {
        let mut rng = la_expr::det_math::Pcg32::new(5);
        let mut inside = 0;
        for t in 0..6000 {
            let even_odd = t % 4 < 2;
            let mut v = || {
                let x = rng.next_f64() * 12.0;
                if t % 2 == 0 {
                    x
                } else {
                    x.floor()
                }
            };
            let rings: Vec<Vec<P>> = (0..2)
                .map(|_| (0..7).map(|_| P::new(v(), v())).collect())
                .collect();
            let (o, to) = (P::new(v(), v()), P::new(v(), v()));
            // a third of the rays along the axes
            let d = match t % 6 {
                0 | 1 => P::new(to.x - o.x, 0.0).norm(),
                2 => P::new(0.0, to.y - o.y).norm(),
                _ => (to - o).norm(),
            };
            let holds = |p: P| contains(&rings, even_odd, p) || dist_boundary(&rings, p) == 0.0;
            if !holds(o) {
                continue;
            }
            inside += 1;
            let (mut lo, mut hi) = (0.0, 18.0);
            for _ in 0..48 {
                let mid = (lo + hi) * 0.5;
                if holds(o + d * mid) {
                    lo = mid;
                } else {
                    hi = mid;
                }
            }
            let got = exit_ray(&rings, even_odd, o, d, 18.0);
            assert_eq!(got.to_bits(), f64::to_bits(lo), "{rings:?} {o:?} {d:?}");
        }
        assert!(inside > 1500, "{inside}");
    }

    #[test]
    fn polylabel_square_center() {
        let (p, d) = polylabel(&[square(0.0, 0.0, 10.0)], false, 0.1);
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
        let (p, d) = polylabel(std::slice::from_ref(&l), false, 0.5);
        assert!(contains(&[l], false, p));
        assert!(d >= 9.0);
    }
}
