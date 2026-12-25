//! Candidate generation (spec §6): adjacent, slider and internal candidates, the places of
//! area and line labels and warm-start candidates (distant and boundary candidates are made in
//! `leaders.rs` / `boundary.rs`).

use crate::candidates::{is_rect_shape, Cand, Kind, Leader, Side, Turn};
use crate::geom::shape::{sign_dir, touch_center, Shape};
use crate::geom::{dir_of, dist_point_seg, Rect, P};
use crate::labels::Variant;
use crate::math::{maxf, minf, sin_cos_deg};
use crate::model::opts::{InternalPolicy, LeaderStyle, Models, Pos};
use crate::model::{Item, WarmLeader};
use std::sync::OnceLock;

/// [`touch_center`] from the support point `s = shape.support_inflated(d, o)`.
#[inline]
fn touch_from_support(s: P, d: P, hw: f64, hh: f64) -> P {
    let (sx, sy) = sign_dir(d);
    P::new(s.x + sx * hw, s.y + sy * hh)
}

/// Support points of an item's inflated mark (`S ⊕ o`) in the directions of the fixed
/// positions and of the gap tables. They do not depend on the label size, so all
/// variants of the item share them (`support_table`).
#[derive(Clone, Debug)]
pub struct SupportTable {
    /// By angular index of the fixed positions.
    pos: [P; 8],
    /// Per gap `k`: at `gap_table(k).dirs[j]` and at `gap_table(k).mids[j]`.
    dirs: [[P; MAX_GAP_VERTS]; 8],
    mids: [[P; MAX_GAP_VERTS]; 8],
}

/// The support table of an item, computed on first use: one per item of a solve.
pub type Supports = OnceLock<Box<SupportTable>>;

/// The support table of an item (computed once, into `cache`).
fn support_table<'a>(item: &Item, cache: &'a Supports) -> &'a SupportTable {
    cache.get_or_init(|| {
        let (shape, o) = (&item.shape, item.len.offset);
        let zero = P::new(0.0, 0.0);
        let mut t = Box::new(SupportTable {
            pos: [zero; 8],
            dirs: [[zero; MAX_GAP_VERTS]; 8],
            mids: [[zero; MAX_GAP_VERTS]; 8],
        });
        for k in 0..8 {
            t.pos[k] = shape.support_inflated(pos_dirs()[k], o);
            let g = gap_table(k);
            for (j, &d) in g.dirs.iter().enumerate() {
                t.dirs[k][j] = shape.support_inflated(d, o);
            }
            for (j, &d) in g.mids.iter().enumerate() {
                t.mids[k][j] = shape.support_inflated(d, o);
            }
        }
        t
    })
}

/// For concave polygons, labels placed against the convex hull are pushed toward the
/// true shape until they touch it (spec §4.5 rule 1: "a final push-out so the label clears
/// the inflated shape exactly").
fn push_in(shape: &Shape, o: f64, c: P, hw: f64, hh: f64) -> P {
    let Shape::Polygon(p) = shape else { return c };
    if p.rings.len() == 1 && p.rings[0].len() == p.hull.len() {
        return c; // convex
    }
    let gap = shape.dist_rect(&Rect::from_center(c, hw, hh)) - o;
    if gap <= 0.25 {
        return c;
    }
    let d = (c - shape.reference()).norm();
    if d.len2() == 0.0 {
        return c;
    }
    let (mut lo, mut hi) = (0.0, gap + hw.max(hh));
    for _ in 0..30 {
        let mid = (lo + hi) * 0.5;
        let r = Rect::from_center(c - d * mid, hw, hh);
        if shape.dist_rect(&r) >= o - 1e-9 && !shape.overlaps_rect(&r) {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    c - d * lo
}

/// The warm-start box of an item as a candidate of variant `vi` (whose size must match),
/// so that an unchanged position costs no stability penalty (spec §8): with the leader or
/// stub it came with (see [`warm_leader`], [`WarmLeader`]); without one, a slider-kind
/// candidate on the side its center points to when it touches the inflated mark (gap
/// ≤ offset + 1 px), else a distant candidate with a straight leader (straight style, within
/// the leader length limits). `None` when neither applies.
pub fn warm(
    model: &crate::model::Model,
    item: &Item,
    vi: usize,
    v: &Variant,
    rect: Rect,
) -> Option<Cand> {
    let it = item.index as u32;
    let members = crate::leaders::member_leaders(model, item, &rect);
    let came = model.warm_leaders.get(&item.id);
    // (the leaders of a group's label follow from the box, but for the one in a column)
    let own = |l: &&WarmLeader| members.is_empty() || matches!(l, WarmLeader::Column(_));
    if let Some(l) = came.filter(own).filter(|_| !item.own_only()) {
        if let Some(c) = warm_leader(model, item, vi, v, rect, l) {
            return Some(c);
        }
    }
    if let Some(area) = &item.area {
        // inside the area: an internal candidate, turned as it was
        if let Some(c) = area_warm(model, item, area, vi, v, rect) {
            return Some(c);
        }
        if item.own_only() {
            return None;
        }
    }
    if let Some(l) = &item.line {
        // along the line: an internal candidate, turned as it was
        if let Some(c) = line_warm(model, item, l, vi, v, rect) {
            return Some(c);
        }
        // pinned after a zoom: at the same place along the line, as the line now runs there
        if model.warm_yield && model.pins(item.index) {
            if let Some(c) = line_reseat(item, l, vi, v, rect, model.area_view()) {
                return Some(c);
            }
        }
        // a box that has left the line of a label that goes along it is no place: only
        // the label beside the dot of a line without places keeps one
        let mut places = Vec::new();
        line(item, vi, v, model.area_view(), &mut places);
        if !places.is_empty() || item.own_only() {
            return None;
        }
    }
    let gap = item.shape.dist_rect(&rect);
    if gap < -1e-6 || item.shape.overlaps_rect(&rect) {
        return None; // on the own mark: internal candidates cover that
    }
    let refp = item.shape.reference();
    // (the stub of a box follows from the box)
    let stub = came
        .filter(|l| matches!(l, WarmLeader::Stub) && model.placement.stubs)
        .and_then(|_| crate::leaders::stub_leader(item, &rect));
    if gap <= item.len.offset + 1.0 || stub.is_some() {
        let d = rect.center() - refp;
        if d.len2() == 0.0 {
            return None;
        }
        // nearest of the item's allowed positions by direction
        let mut best: Option<(f64, Pos, f64)> = None;
        for (rank, &p) in item.positions.iter().enumerate() {
            let pd = pos_dirs()[p.angular_index()];
            let dot = (pd.x * d.x + pd.y * d.y) / d.len2().sqrt();
            if best.map(|b| dot > b.0).unwrap_or(true) {
                best = Some((dot, p, rank as f64));
            }
        }
        let (_, pos, rank) = best?;
        let mut c = Cand::new(
            it,
            vi as u16,
            v.level,
            Kind::Slider,
            Side::Pos(pos),
            rank + 0.25,
            rect,
        );
        c.leaders.extend(stub);
        return Some(c);
    }
    if model.leaders.style != LeaderStyle::Straight && members.is_empty() {
        return None;
    }
    let port = rect.closest_point(refp);
    let start = crate::leaders::leader_start(model, item, port);
    let port = rect.closest_point(start);
    let l = Leader::new(vec![start, port], model.leaders.style);
    if l.len < item.len.leader_min || l.len > item.len.leader_max + 1e-9 {
        return None;
    }
    let mut c = Cand::new(
        it,
        vi as u16,
        v.level,
        Kind::Distant,
        Side::Distant,
        8.0,
        rect,
    );
    c.leaders = members;
    if c.leaders.is_empty() {
        c.leaders.push(l);
    }
    Some(c)
}

/// cos 0.5°: the tolerance of a warm-start leader's direction.
const COS_HALF_DEGREE: f64 = 0.999_961_923_064_171_4;

/// A warm-start box as a candidate with the leader `came` that it came with. A boundary
/// label's leader is that of its column (§6.6). Another one is kept when it still starts
/// where the item's leaders start and ends on the box (both within 0.5 px) and keeps to the
/// length limits and, with the `angles` and `elbow` styles, to the allowed directions
/// (within 0.5°); that of a fan label may be short and take any direction.
fn warm_leader(
    model: &crate::model::Model,
    item: &Item,
    vi: usize,
    v: &Variant,
    rect: Rect,
    came: &WarmLeader,
) -> Option<Cand> {
    let make = |kind, side, rank| {
        let (it, vi) = (item.index as u32, vi as u16);
        Cand::new(it, vi, v.level, kind, side, rank, rect)
    };
    let (pts, curve, underline, fan) = match came {
        WarmLeader::Stub => return None,
        WarmLeader::Column(side) => {
            let m = rect.center();
            let port = match side {
                0 => P::new(rect.x1, m.y),
                1 => P::new(rect.x0, m.y),
                2 => P::new(m.x, rect.y1),
                _ => P::new(m.x, rect.y0),
            };
            let mut c = make(Kind::Boundary, Side::Boundary, 9.0);
            c.bside = *side;
            let l = crate::boundary::boundary_leader(model, item, *side, port);
            if l.len > 0.0 {
                c.leaders.push(l);
            }
            return Some(c);
        }
        WarmLeader::Line {
            pts,
            curve,
            underline,
            fan,
        } => (pts, *curve, *underline, *fan),
    };
    let style = model.leaders.style;
    let (s0, port) = (pts[0], pts[pts.len() - 1]);
    // (seen from a reference point outside the mark, a start is not in the direction it was
    // made for: that of the port or of the leader)
    let ahead = item.shape.reference() + (pts[1] - s0);
    let starts = |toward| s0.dist(crate::leaders::leader_start(model, item, toward)) <= 0.5;
    if ![s0, port, ahead].into_iter().any(starts) {
        return None;
    }
    let inside = minf(
        minf(port.x - rect.x0, rect.x1 - port.x),
        minf(port.y - rect.y0, rect.y1 - port.y),
    );
    if rect.dist_point(port) > 0.5 || inside > 0.5 {
        return None;
    }
    if !fan && matches!(style, LeaderStyle::Angles | LeaderStyle::Elbow) {
        let d = (pts[1] - s0).norm();
        if !crate::leaders::distant_dirs(model)
            .iter()
            .any(|&(_, u)| d.dot(u) >= COS_HALF_DEGREE)
        {
            return None;
        }
    }
    let mut l = Leader::new(pts.clone(), style);
    if !fan && l.len < item.len.leader_min - 1e-9 || l.len > item.len.leader_max + 1e-9 {
        return None;
    }
    if curve.is_some() {
        l.curve = curve;
        l.bends = 0;
    }
    // the `baseline` port's underline, for this variant's text (as `leaders::distant`)
    let baseline = model.leaders.port == crate::model::opts::Port::Baseline;
    if let (true, Some(t)) = (underline && baseline, &v.text) {
        let x0 = rect.x0 + t.x_offsets[0];
        let far = if port.x <= rect.center().x {
            x0 + t.widths[0]
        } else {
            x0
        };
        l.underline = Some((port, P::new(far, port.y)));
    }
    let mut c = if fan {
        make(Kind::Fan, Side::Fan, 8.0)
    } else {
        make(Kind::Distant, Side::Distant, 8.0)
    };
    c.leaders.push(l);
    Some(c)
}

/// Label centers along the slider paths of an item's allowed gaps (the C-space paths of
/// [`adjacent`], whose curved stretches are followed by their chords between vertices
/// 9° apart), chained into runs of consecutive allowed gaps; a run that goes all around
/// the mark is closed (its last point is its first).
fn slider_runs(item: &Item, supports: &Supports, hw: f64, hh: f64) -> Vec<Vec<P>> {
    let mut allowed_pos = [false; 8];
    for p in &item.positions {
        allowed_pos[p.angular_index()] = true;
    }
    let allowed = |k: usize| allowed_pos[k % 8] && allowed_pos[(k + 1) % 8];
    let st = support_table(item, supports);
    let (shape, o) = (&item.shape, item.len.offset);
    // start after a gap that is not allowed, so that no run is split at the start
    let start = (0..8).find(|&k| allowed(k) && !allowed(k + 7)).unwrap_or(0);
    let mut runs: Vec<Vec<P>> = Vec::new();
    let mut cur: Vec<P> = Vec::new();
    let mut path = [CVertex::ZERO; MAX_GAP_VERTS];
    for j in 0..8 {
        let k = (start + j) % 8;
        if !allowed(k) {
            if cur.len() >= 2 {
                runs.push(std::mem::take(&mut cur));
            }
            cur.clear();
            continue;
        }
        let n = cspace_path(shape, o, hw, hh, k, Some(st), &mut path);
        for v in &path[..n] {
            if cur.last().is_some_and(|q| q.dist(v.p) < 1e-9) {
                continue;
            }
            cur.push(v.p);
        }
    }
    if cur.len() >= 2 {
        runs.push(cur);
    }
    runs
}

/// The point `s` px (signed) along `run` from the point at parameter `t` of segment
/// `seg`; a closed run wraps around, an open one ends (`None` past its ends).
fn walk_run(run: &[P], seg: usize, t: f64, s: f64) -> Option<P> {
    let n = run.len();
    let mut cum = vec![0.0; n];
    for i in 1..n {
        cum[i] = cum[i - 1] + run[i - 1].dist(run[i]);
    }
    let total = cum[n - 1];
    if total <= 1e-9 {
        return None;
    }
    let closed = run[0].dist(run[n - 1]) < 1e-9;
    let mut target = cum[seg] + (cum[seg + 1] - cum[seg]) * t + s;
    if closed {
        target = target.rem_euclid(total);
    } else if !(0.0..=total).contains(&target) {
        return None;
    }
    let mut i = 0;
    while i + 2 < n && cum[i + 1] < target {
        i += 1;
    }
    let len = cum[i + 1] - cum[i];
    let u = if len > 0.0 {
        (target - cum[i]) / len
    } else {
        0.0
    };
    Some(run[i].lerp(run[i + 1], u))
}

/// Candidates of variant `vi` near a warm-start box that touches the mark: its center
/// moved `steps` px (each step forwards, then backwards) along the slider paths of the
/// item's allowed gaps, as slider candidates (spec §6.7). For a box that a small change
/// blocked: a nudge instead of a jump. Empty when the box is not on a slider path (it
/// does not touch the mark, or the item has no slider model). Returns `(step index,
/// candidate)` pairs.
pub fn warm_nudges(
    item: &Item,
    supports: &Supports,
    vi: usize,
    v: &Variant,
    rect: Rect,
    steps: &[f64],
    models: Models,
) -> Vec<(usize, Cand)> {
    if !models.has(Models::SLIDER) {
        return Vec::new();
    }
    let (hw, hh) = (v.w * 0.5, v.h * 0.5);
    let runs = slider_runs(item, supports, hw, hh);
    let c0 = rect.center();
    // the nearest point of the paths: (distance, run, segment, parameter)
    let mut near: Option<(f64, usize, usize, f64)> = None;
    for (r, run) in runs.iter().enumerate() {
        for k in 0..run.len() - 1 {
            let (a, b) = (run[k], run[k + 1]);
            let ab = b - a;
            let l2 = ab.len2();
            let t = if l2 > 0.0 {
                (((c0 - a).x * ab.x + (c0 - a).y * ab.y) / l2).clamp(0.0, 1.0)
            } else {
                0.0
            };
            let d = c0.dist(a.lerp(b, t));
            if near.map(|n| d < n.0).unwrap_or(true) {
                near = Some((d, r, k, t));
            }
        }
    }
    let Some((d, r, k, t)) = near else {
        return Vec::new();
    };
    if d > 0.75 {
        return Vec::new();
    }
    let refp = item.shape.reference();
    let it = item.index as u32;
    let mut out = Vec::new();
    for (si, &step) in steps.iter().enumerate() {
        for s in [step, -step] {
            let Some(c) = walk_run(&runs[r], k, t, s) else {
                continue;
            };
            let c = push_in(&item.shape, item.len.offset, c, hw, hh);
            let dd = c - refp;
            if dd.len2() == 0.0 {
                continue;
            }
            // the nearest of the item's allowed positions by direction, as for `warm`
            let mut best: Option<(f64, Pos, f64)> = None;
            for (rank, &p) in item.positions.iter().enumerate() {
                let pd = pos_dirs()[p.angular_index()];
                let dot = (pd.x * dd.x + pd.y * dd.y) / dd.len2().sqrt();
                if best.map(|b| dot > b.0).unwrap_or(true) {
                    best = Some((dot, p, rank as f64));
                }
            }
            let Some((_, pos, rank)) = best else {
                continue;
            };
            out.push((
                si,
                Cand::new(
                    it,
                    vi as u16,
                    v.level,
                    Kind::Slider,
                    Side::Pos(pos),
                    rank + 0.25,
                    Rect::from_center(c, hw, hh),
                ),
            ));
        }
    }
    out
}

/// Slider positions between two fixed ones (spec §6.2).
const SLIDER_POSITIONS: usize = 4;

/// Adjacent and slider candidates of one variant. With `stubs`, a candidate that another
/// item's mark comes near is replaced by the same position `stub_length` farther out, with a
/// stub, where the stub meets a side of the label squarely and the candidate is statically
/// feasible (spec §6.9).
#[allow(clippy::too_many_arguments)]
pub fn adjacent(
    item: &Item,
    supports: &Supports,
    vi: usize,
    v: &Variant,
    models: Models,
    stubs: Option<&crate::leaders::Stubs>,
    out: &mut Vec<Cand>,
) {
    let hw = v.w * 0.5;
    let hh = v.h * 0.5;
    let o = item.len.offset;
    // the offset of labels with a stub
    let os = o + item.len.stub_length;
    let shape = &item.shape;
    // rank of each fixed position by angular index (its first occurrence in the order)
    let mut rank_at = [None; 8];
    for (r, p) in item.positions.iter().enumerate() {
        rank_at[p.angular_index()].get_or_insert(r as f64);
    }
    let it = item.index as u32;
    let st = support_table(item, supports);
    if models.has(Models::ADJACENT) {
        for (r, &p) in item.positions.iter().enumerate() {
            let a = p.angular_index();
            let c = touch_from_support(st.pos[a], pos_dirs()[a], hw, hh);
            let c = push_in(shape, o, c, hw, hh);
            let cand = |rect| {
                Cand::new(
                    it,
                    vi as u16,
                    v.level,
                    Kind::Adjacent,
                    Side::Pos(p),
                    r as f64,
                    rect,
                )
            };
            let plain = cand(Rect::from_center(c, hw, hh));
            let stubbed = match stubs {
                Some(s) if s.ambiguous(item, &plain.rect) => {
                    let mut c = touch_center(shape, os, pos_dirs()[a], hw, hh);
                    if matches!(p, Pos::Left | Pos::Right) {
                        // the stub meets the middle of the label's side
                        c.y = shape.reference().y;
                    }
                    let c = push_in(shape, os, c, hw, hh);
                    s.stubbed(item, v, cand(Rect::from_center(c, hw, hh)))
                }
                _ => None,
            };
            out.push(stubbed.unwrap_or(plain));
        }
    }
    if !models.has(Models::SLIDER) {
        return;
    }
    let mut path = [CVertex::ZERO; MAX_GAP_VERTS];
    for k in 0..8 {
        let a = Pos::from_angular_index(k);
        let b = Pos::from_angular_index(k + 1);
        let (Some(ra), Some(rb)) = (rank_at[k], rank_at[(k + 1) % 8]) else {
            continue;
        };
        let cand = |j: usize, c: P| {
            let t = (j + 1) as f64 / (SLIDER_POSITIONS + 1) as f64;
            let rank = ra + (rb - ra) * t + 0.25;
            let side = if t < 0.5 { a } else { b };
            Cand::new(
                it,
                vi as u16,
                v.level,
                Kind::Slider,
                Side::Pos(side),
                rank,
                Rect::from_center(c, hw, hh),
            )
        };
        let n = cspace_path(shape, o, hw, hh, k, Some(st), &mut path);
        let Some(s) = stubs else {
            sample_path(&path[..n], SLIDER_POSITIONS, shape, o, hw, hh, |j, c| {
                out.push(cand(j, push_in(shape, o, c, hw, hh)))
            });
            continue;
        };
        let mut samples: Vec<P> = Vec::with_capacity(SLIDER_POSITIONS);
        sample_path(&path[..n], SLIDER_POSITIONS, shape, o, hw, hh, |_, c| {
            samples.push(push_in(shape, o, c, hw, hh))
        });
        // the boxes another mark comes near, and the samples of the path of labels with
        // a stub (made only when needed)
        let near: Vec<bool> = samples
            .iter()
            .map(|&c| s.ambiguous(item, &Rect::from_center(c, hw, hh)))
            .collect();
        let mut far: Vec<P> = Vec::new();
        if near.contains(&true) {
            let n = cspace_path(shape, os, hw, hh, k, None, &mut path);
            sample_path(&path[..n], SLIDER_POSITIONS, shape, os, hw, hh, |_, c| {
                far.push(push_in(shape, os, c, hw, hh))
            });
        }
        for (j, &c) in samples.iter().enumerate() {
            let stubbed = match far.get(j) {
                Some(&cf) if near[j] => s.stubbed(item, v, cand(j, cf)),
                _ => None,
            };
            out.push(stubbed.unwrap_or_else(|| cand(j, c)));
        }
    }
}

/// The boxes of the slider positions of `item` for the variant `v` (spec §6.2): none for an
/// item without the `slider` model.
pub fn slider_boxes(item: &Item, v: &Variant) -> Vec<Rect> {
    let mut out = Vec::new();
    adjacent(
        item,
        &Supports::new(),
        0,
        v,
        Models(item.models.0 & Models::SLIDER),
        None,
        &mut out,
    );
    out.iter().map(|c| c.rect).collect()
}

/// A vertex of the configuration-space boundary: position, angle, and whether the
/// segment to the next vertex is straight (exact) or curved (re-evaluate by angle).
#[derive(Clone, Copy, Debug)]
struct CVertex {
    p: P,
    phi: f64,
    straight_next: bool,
}

impl CVertex {
    const ZERO: CVertex = CVertex {
        p: P { x: 0.0, y: 0.0 },
        phi: 0.0,
        straight_next: false,
    };
}

/// Most vertices of the C-space path of one gap (see `gap_table`: the two fixed
/// positions, the samples between them every `SAMPLE_STEP_DEG`, and the offsets next
/// to axis directions).
const MAX_GAP_VERTS: usize = 10;

const SAMPLE_STEP_DEG: f64 = 9.0;
const EPS_DEG: f64 = 1e-4;

#[inline]
fn c_at(shape: &Shape, o: f64, hw: f64, hh: f64, phi: f64) -> P {
    touch_center(shape, o, dir_of(phi), hw, hh)
}

fn is_axis(phi: f64) -> bool {
    let r = phi.rem_euclid(90.0);
    r < 1e-9 || 90.0 - r < 1e-9
}

/// Unit directions (`dir_of`) of the 8 fixed positions by angular index (computed once).
fn pos_dirs() -> &'static [P; 8] {
    static D: std::sync::OnceLock<[P; 8]> = std::sync::OnceLock::new();
    D.get_or_init(|| std::array::from_fn(|k| dir_of(45.0 * k as f64)))
}

/// Vertex angles of the C-space path of gap `k` (between the fixed positions `k` and
/// `k + 1` in angular order), with their directions and the directions of the angle
/// midpoints between consecutive vertices. These depend only on `k`, so the
/// trigonometry is done once per process.
struct GapTable {
    phis: Vec<f64>,
    dirs: Vec<P>,
    mids: Vec<P>,
}

fn gap_table(k: usize) -> &'static GapTable {
    static T: std::sync::OnceLock<Vec<GapTable>> = std::sync::OnceLock::new();
    &T.get_or_init(|| {
        (0..8)
            .map(|k| {
                let fa = 45.0 * k as f64;
                let fb = if k == 7 { 360.0 } else { 45.0 * (k + 1) as f64 };
                let mut phis: Vec<f64> = vec![fa];
                if is_axis(fa) {
                    phis.push(fa + EPS_DEG);
                }
                let n = ((fb - fa) / SAMPLE_STEP_DEG).ceil().max(1.0) as usize;
                for j in 1..n {
                    phis.push(fa + (fb - fa) * j as f64 / n as f64);
                }
                if is_axis(fb) {
                    phis.push(fb - EPS_DEG);
                }
                phis.push(fb);
                assert!(phis.len() <= MAX_GAP_VERTS);
                let dirs = phis.iter().map(|&phi| dir_of(phi)).collect();
                let mids = phis
                    .windows(2)
                    .map(|w| dir_of((w[0] + w[1]) * 0.5))
                    .collect();
                GapTable { phis, dirs, mids }
            })
            .collect()
    })[k]
}

/// Boundary of `(S ⊕ o) ⊕ (−B)` over gap `k` (between two fixed positions), written to
/// `verts`; returns the number of vertices.
fn cspace_path(
    shape: &Shape,
    o: f64,
    hw: f64,
    hh: f64,
    k: usize,
    supports: Option<&SupportTable>,
    verts: &mut [CVertex; MAX_GAP_VERTS],
) -> usize {
    let t = gap_table(k);
    let mut n = 0;
    // table index of every kept vertex
    let mut idx = [0usize; MAX_GAP_VERTS];
    for (j, &phi) in t.phis.iter().enumerate() {
        let p = match supports {
            Some(st) => touch_from_support(st.dirs[k][j], t.dirs[j], hw, hh),
            None => touch_center(shape, o, t.dirs[j], hw, hh),
        };
        if n > 0 && verts[n - 1].p.dist(p) < 1e-12 {
            continue;
        }
        verts[n] = CVertex {
            p,
            phi,
            straight_next: true,
        };
        idx[n] = j;
        n += 1;
    }
    for i in 0..n.saturating_sub(1) {
        let (a, b) = (verts[i], verts[i + 1]);
        let mid = if idx[i + 1] == idx[i] + 1 {
            let d = t.mids[idx[i]];
            match supports {
                Some(st) => touch_from_support(st.mids[k][idx[i]], d, hw, hh),
                None => touch_center(shape, o, d, hw, hh),
            }
        } else {
            touch_center(shape, o, dir_of((a.phi + b.phi) * 0.5), hw, hh)
        };
        verts[i].straight_next = dist_point_seg(mid, a.p, b.p) <= 1e-9;
    }
    n
}

/// `k` samples at equal arc length, excluding the endpoints: `emit(j, point)` for
/// `j` in `0..k` (none for degenerate paths).
fn sample_path(
    path: &[CVertex],
    k: usize,
    shape: &Shape,
    o: f64,
    hw: f64,
    hh: f64,
    mut emit: impl FnMut(usize, P),
) {
    if path.len() < 2 {
        return;
    }
    let mut cum = [0.0; MAX_GAP_VERTS];
    for i in 1..path.len() {
        cum[i] = cum[i - 1] + path[i - 1].p.dist(path[i].p);
    }
    let total = cum[path.len() - 1];
    if total <= 1e-9 {
        return;
    }
    let mut seg = 0;
    for j in 1..=k {
        let target = total * j as f64 / (k + 1) as f64;
        while seg + 1 < path.len() - 1 && cum[seg + 1] < target {
            seg += 1;
        }
        let a = path[seg];
        let b = path[seg + 1];
        let len = cum[seg + 1] - cum[seg];
        let t = if len > 0.0 {
            (target - cum[seg]) / len
        } else {
            0.0
        };
        emit(
            j - 1,
            if a.straight_next {
                a.p.lerp(b.p, t)
            } else {
                c_at(shape, o, hw, hh, a.phi + (b.phi - a.phi) * t)
            },
        );
    }
}

/// Circles take internal labels by themselves from this radius on, in label heights
/// (spec §6.3).
const INTERNAL_CIRCLE: f64 = 1.5;

/// Whether internal candidates apply to this item, and their rank.
pub fn internal_rank(item: &Item, v: &Variant, models: Models) -> Option<f64> {
    // prefer: ahead of every external position; allow: on par with the best one (the
    // distance term then favours the label that sits on its mark)
    let prefer = Some(-1.0);
    let allow = Some(0.0);
    match item.internal {
        InternalPolicy::Never => None,
        InternalPolicy::Prefer => prefer,
        InternalPolicy::Allow => allow,
        InternalPolicy::Auto => {
            if item.area.is_some() {
                return prefer;
            }
            if item.tip {
                return None;
            }
            match &item.shape {
                Shape::Circle { r, .. } => {
                    if *r >= INTERNAL_CIRCLE * v.h || models.has(Models::INTERNAL) {
                        allow
                    } else {
                        None
                    }
                }
                _ => prefer,
            }
        }
    }
}

/// The grid of an area anchor's internal candidates has about this many samples at most
/// (spec §6.5).
const AREA_SAMPLES: f64 = 65536.0;

/// Whether the labels of variant `v` may be turned (spec §6.5): text in a rectangular
/// box.
pub fn can_turn(v: &Variant) -> bool {
    v.text.is_some() && v.parts.is_empty() && is_rect_shape(&v.shape)
}

/// The rank of an area anchor's internal candidates (`None`: it has none).
pub fn area_rank(item: &Item) -> Option<f64> {
    match item.internal {
        InternalPolicy::Never => None,
        InternalPolicy::Allow => Some(0.0),
        InternalPolicy::Prefer | InternalPolicy::Auto => Some(-1.0),
    }
}

/// The frame of an area's labels of one direction: the polygon as the labels see it (for
/// turned labels: turned back), with the label size.
struct AreaFrame<'a> {
    shape: &'a Shape,
    /// In a window (spec §6.5): the view, which the label box of a grid sample touches, and
    /// the polygon cut to the view's surroundings, for the tests of boxes that touch it.
    near: Option<(Rect, Vec<Vec<P>>)>,
    pole: P,
    radius: f64,
    em: f64,
    hw: f64,
    hh: f64,
    pad: f64,
}

impl AreaFrame<'_> {
    /// The view and the polygon near it, for labels of this frame's size: the polygon cut
    /// to the view grown by the label's size twice, 1 em, the inner padding and 1 px. A
    /// box that touches the view is as much inside the cut polygon as inside the whole
    /// one, and has the same room up to 1 em (spec §6.5).
    fn near(shape: &Shape, view: Rect, hw: f64, hh: f64, em: f64, pad: f64) -> (Rect, Vec<Vec<P>>) {
        let Shape::Polygon(p) = shape else {
            return (view, Vec::new());
        };
        let (gx, gy) = (2.0 * hw + em + pad + 1.0, 2.0 * hh + em + pad + 1.0);
        let cut = Rect::new(view.x0 - gx, view.y0 - gy, view.x1 + gx, view.y1 + gy);
        let rings = p
            .rings
            .iter()
            .map(|r| crate::geom::polygon::clip_ring(r, &cut))
            .filter(|r| r.len() >= 3)
            .collect();
        (view, rings)
    }
    /// The rings to test the box `r` against: the polygon cut to the view's surroundings
    /// for a box that touches the view, else the whole polygon.
    fn rings(&self, r: &Rect) -> Option<&[Vec<P>]> {
        match (&self.near, self.shape) {
            (Some((view, cut)), _) if view.touches(r) => Some(cut),
            (_, Shape::Polygon(p)) => Some(&p.rings),
            _ => None,
        }
    }
    fn fits(&self, c: P) -> bool {
        let r = Rect::from_center(c, self.hw, self.hh);
        // (a box inside the polygon lies in its bounding box: the cheap test first)
        if !self.shape.bbox().contains_rect(&r.inflate(self.pad)) {
            return false;
        }
        match (self.rings(&r), self.shape) {
            (Some(rings), Shape::Polygon(p)) => {
                crate::geom::polygon::contains_rect(rings, p.even_odd, &r, self.pad)
            }
            _ => self.shape.contains_rect(&r, self.pad),
        }
    }
    /// What the place `c` lacks (spec §6.5): the room the label lacks to 1 em from the
    /// polygon's boundary, in em, plus its distance from the pole relative to the
    /// polygon's size.
    fn lack(&self, c: P) -> f64 {
        self.tight(c) + self.off(c, self.pole)
    }
    /// The room the label lacks at `c` to 1 em from the polygon's boundary, in em.
    fn tight(&self, c: P) -> f64 {
        let r = Rect::from_center(c, self.hw, self.hh);
        let Some(rings) = self.rings(&r) else {
            return 0.0;
        };
        // (room beyond 1 em lacks nothing: no need to measure it)
        let room = crate::geom::polygon::room_rect_within(rings, &r, self.em);
        maxf(0.0, 1.0 - room / self.em)
    }
    /// The distance of `c` from `from` relative to the polygon's size.
    fn off(&self, c: P, from: P) -> f64 {
        if self.radius > 0.0 {
            c.dist(from) / self.radius
        } else {
            0.0
        }
    }

    /// The points of the sampling grid with spacing `step`, row by row from the top
    /// (spec §6.5): from the bounding box's top-left corner plus half the label size.
    /// In a window: its rows and columns from the last before the view to the last whose
    /// label boxes can touch it, however large the area is.
    fn grid(&self, step: f64, mut f: impl FnMut(P)) {
        let bb = self.shape.bbox();
        let (hw, hh) = (self.hw, self.hh);
        let Some((view, _)) = &self.near else {
            let mut y = bb.y0 + hh;
            while y <= bb.y1 - hh + 1e-9 {
                let mut x = bb.x0 + hw;
                while x <= bb.x1 - hw + 1e-9 {
                    f(P::new(x, y));
                    // coordinates so large that a step no longer changes them
                    if x + step <= x {
                        break;
                    }
                    x += step;
                }
                if y + step <= y {
                    break;
                }
                y += step;
            }
            return;
        };
        let (x0, y0) = (bb.x0 + hw, bb.y0 + hh);
        // the last row and column before the view (the first of the grid at least)
        let first = |lo: f64, o: f64| maxf(crate::math::floor_fast((lo - o) / step), 0.0);
        let (xl, yl) = (
            minf(bb.x1 - hw, view.x1 + hw) + 1e-9,
            minf(bb.y1 - hh, view.y1 + hh) + 1e-9,
        );
        let mut j = first(view.y0 - hh, y0);
        let mut y = y0 + j * step;
        while y <= yl {
            let mut i = first(view.x0 - hw, x0);
            let mut x = x0 + i * step;
            while x <= xl {
                f(P::new(x, y));
                i += 1.0;
                // coordinates so large that a step no longer changes them
                if x0 + i * step <= x {
                    break;
                }
                x = x0 + i * step;
            }
            j += 1.0;
            if y0 + j * step <= y {
                break;
            }
            y = y0 + j * step;
        }
    }
    /// Whether the label box at `c` touches the view of a window (elsewhere: always).
    fn shown(&self, c: P) -> bool {
        self.near
            .as_ref()
            .is_none_or(|(view, _)| view.touches(&Rect::from_center(c, self.hw, self.hh)))
    }

    /// The places of the area's labels in this frame with what they lack (spec §6.5):
    /// the best sample, improved, then one sample of each of the 3 × 3 cells of the
    /// samples' bounding box (the one that lacks least as seen from the cell's middle),
    /// in ascending order.
    fn places(&self) -> Vec<(P, f64)> {
        let (hw, hh) = (self.hw, self.hh);
        // (center, lack, room lacking)
        let mut pts: Vec<(P, f64, f64)> = Vec::new();
        let sample = |c: P| {
            let t = self.tight(c);
            (c, t + self.off(c, self.pole), t)
        };
        // (in a window: a pole beyond the view is a place, but not one of the view's)
        let mut far_pole = false;
        if self.fits(self.pole) {
            pts.push(sample(self.pole));
            far_pole = self
                .near
                .as_ref()
                .is_some_and(|(view, _)| !view.touches(&Rect::from_center(self.pole, hw, hh)));
        }
        let bb = self.shape.bbox();
        // an area far larger than any picture is sampled more coarsely, at about
        // `AREA_SAMPLES` places; in a window the grid keeps to the view instead
        let step = match &self.near {
            None => maxf(
                maxf(2.0 * hh, 4.0),
                maxf(
                    (bb.w() * bb.h() / AREA_SAMPLES).sqrt(),
                    maxf(bb.w(), bb.h()) / AREA_SAMPLES,
                ),
            ),
            Some(_) => maxf(2.0 * hh, 4.0),
        };
        let first = pts.len();
        self.grid(step, |c| {
            if self.shown(c) && self.fits(c) {
                pts.push(sample(c));
            }
        });
        if pts.is_empty() {
            return Vec::new();
        }
        // where the label fits only narrowly, the grid's samples lie in fewer than three
        // rows (columns), and the cells below would have no places above and below
        // (beside) each other: the points half a spacing below (right of, and with both
        // below and right of) the grid's points are sampled too
        let mut gb = Rect::EMPTY;
        for &(c, _, _) in &pts[first..] {
            gb = gb.add_point(c);
        }
        let rows = gb.h() < 1.5 * step;
        let cols = gb.w() < 1.5 * step;
        if rows || cols {
            let s = step * 0.5;
            let (x1, y1) = (bb.x1 - hw + 1e-9, bb.y1 - hh + 1e-9);
            let shifts = [
                (rows, P::new(0.0, s)),
                (cols, P::new(s, 0.0)),
                (rows && cols, P::new(s, s)),
            ];
            self.grid(step, |c| {
                for &(on, d) in &shifts {
                    let q = c + d;
                    if on && q.x <= x1 && q.y <= y1 && self.shown(q) && self.fits(q) {
                        pts.push(sample(q));
                    }
                }
            });
        }
        let mut best = 0;
        let mut sb = Rect::EMPTY;
        for (k, &(c, g, _)) in pts.iter().enumerate() {
            if g < pts[best].1 {
                best = k;
            }
            if !(far_pole && k == 0) {
                sb = sb.add_point(c);
            }
        }
        // one sample of each cell: near the cell's middle, where the label has room
        let cell = |v: f64, lo: f64, hi: f64| {
            if hi > lo {
                crate::math::clampf(
                    crate::math::floor_fast(3.0 * (v - lo) / (hi - lo)),
                    0.0,
                    2.0,
                ) as usize
            } else {
                0
            }
        };
        let mid = |k: usize, lo: f64, hi: f64| lo + (k as f64 + 0.5) * (hi - lo) / 3.0;
        let mut cells: [Option<(usize, f64)>; 9] = [None; 9];
        for (k, &(c, _, t)) in pts.iter().enumerate() {
            let (qx, qy) = (cell(c.x, sb.x0, sb.x1), cell(c.y, sb.y0, sb.y1));
            let m = P::new(mid(qx, sb.x0, sb.x1), mid(qy, sb.y0, sb.y1));
            let g = t + self.off(c, m);
            let q = 3 * qy + qx;
            if cells[q].is_none_or(|b| g < b.1) {
                cells[q] = Some((k, g));
            }
        }
        let mut rest: Vec<usize> = cells
            .iter()
            .flatten()
            .map(|b| b.0)
            .filter(|&k| k != best)
            .collect();
        crate::sort::sort_by(&mut rest, |&a, &b| {
            crate::math::cmp_f64(pts[a].1, pts[b].1).then(a.cmp(&b))
        });
        // the best sample moves, by half the grid spacing and then by half of that again
        // and again down to 0.5 px, to where it lacks less
        let (mut c, mut g) = (pts[best].0, pts[best].1);
        let mut s = step * 0.5;
        while s.is_finite() && s >= 0.5 {
            for _ in 0..16 {
                let mut moved = false;
                for d in [
                    P::new(s, 0.0),
                    P::new(-s, 0.0),
                    P::new(0.0, s),
                    P::new(0.0, -s),
                ] {
                    let q = c + d;
                    if !self.fits(q) {
                        continue;
                    }
                    let gq = self.lack(q);
                    if gq < g - 1e-9 {
                        (c, g) = (q, gq);
                        moved = true;
                        break;
                    }
                }
                if !moved {
                    break;
                }
            }
            s *= 0.5;
        }
        let mut out = vec![(c, g)];
        out.extend(rest.into_iter().map(|k| (pts[k].0, pts[k].1)));
        out
    }
}

/// Internal candidates of an area anchor for one variant (spec §6.5): upright ones, then
/// the ones turned along the polygon's main axis. `view`: in a window, the working
/// extent, where the grid's places are looked for.
pub fn area(
    item: &Item,
    vi: usize,
    v: &Variant,
    rank: f64,
    view: Option<Rect>,
    out: &mut Vec<Cand>,
) {
    let Some(area) = &item.area else { return };
    let (hw, hh) = (v.w * 0.5, v.h * 0.5);
    let it = item.index as u32;
    let (em, pad) = (item.em(), item.len.inner_padding);
    let frame = |shape, view: Option<Rect>| AreaFrame {
        shape,
        near: view.map(|view| AreaFrame::near(shape, view, hw, hh, em, pad)),
        pole: area.pole,
        radius: area.radius,
        em,
        hw,
        hh,
        pad,
    };
    let cand = |rect| {
        Cand::new(
            it,
            vi as u16,
            v.level,
            Kind::Internal,
            Side::Internal,
            rank,
            rect,
        )
    };
    for (c, g) in frame(&area.shape, view).places() {
        let mut cd = cand(Rect::from_center(c, hw, hh));
        cd.inside = g;
        out.push(cd);
    }
    let Some(t) = area.turn.as_ref().filter(|_| can_turn(v)) else {
        return;
    };
    // the view in the frame of the turned labels: the bounding box of the view turned back
    let turned_view = view.map(|view| {
        view.corners().iter().fold(Rect::EMPTY, |bb, &q| {
            bb.add_point(area.pole + (q - area.pole).unrotate(t.cos, t.sin))
        })
    });
    for (c, g) in frame(&t.shape, turned_view).places() {
        let c = area.pole + (c - area.pole).rotate(t.cos, t.sin);
        let (bbox, turn, shape) = Turn::of(c, hw, hh, t.angle, t.cos, t.sin);
        let mut cd = cand(bbox);
        cd.inside = g;
        cd.turn = Some(Box::new(turn));
        cd.lshape = Some(Box::new(shape));
        out.push(cd);
    }
}

/// The warm-start box of an area item as an internal candidate of variant `vi`, where it
/// lies inside the polygon (with the inner padding), turned by the rotation it came with.
fn area_warm(
    model: &crate::model::Model,
    item: &Item,
    area: &crate::model::Area,
    vi: usize,
    v: &Variant,
    rect: Rect,
) -> Option<Cand> {
    let rank = area_rank(item)?;
    let (hw, hh) = (v.w * 0.5, v.h * 0.5);
    let c = rect.center();
    let angle = model.warm_rotation.get(&item.id).copied().unwrap_or(0.0);
    let mut cd = Cand::new(
        item.index as u32,
        vi as u16,
        v.level,
        Kind::Internal,
        Side::Internal,
        rank,
        Rect::from_center(c, hw, hh),
    );
    let frame = |shape, pole| AreaFrame {
        shape,
        near: None,
        pole,
        radius: area.radius,
        em: item.em(),
        hw,
        hh,
        pad: item.len.inner_padding,
    };
    if angle == 0.0 {
        let f = frame(&area.shape, area.pole);
        if !f.fits(c) {
            return None;
        }
        cd.inside = f.lack(c);
        return Some(cd);
    }
    if !can_turn(v) {
        return None;
    }
    // the polygon turned back about the label's center
    let Shape::Polygon(p) = &area.shape else {
        return None;
    };
    let (sin, cos) = sin_cos_deg(angle);
    let back = |q: P| c + (q - c).unrotate(cos, sin);
    let turned = Shape::polygon(
        p.rings
            .iter()
            .map(|r| r.iter().map(|&q| back(q)).collect())
            .collect(),
        false,
        back(area.pole),
    );
    let f = frame(&turned, back(area.pole));
    if !f.fits(c) {
        return None;
    }
    let (bbox, turn, shape) = Turn::of(c, hw, hh, angle, cos, sin);
    cd.rect = bbox;
    cd.inside = f.lack(c);
    cd.turn = Some(Box::new(turn));
    cd.lshape = Some(Box::new(shape));
    Some(cd)
}

/// Most pairs of places on either side of the middle one that a line anchor's labels
/// have along the line (spec §6.5a).
const LINE_PAIRS: f64 = 4.0;

/// The chord of a stretch under a label is at least this share of the stretch's length
/// (spec §6.5a).
const LINE_CHORD: f64 = 0.9;

/// A stretch steeper than this reads upwards (degrees from the horizontal, spec §6.5a).
const LINE_UP: f64 = 80.0;

/// How far a direction is from the horizontal (degrees, 0–90).
fn steepness(angle: f64) -> f64 {
    let a = angle.abs();
    minf(a, 180.0 - a)
}

/// The rank of a line anchor's label on the line (spec §6.5a; `None`: it has none): with
/// `internal: auto`, a label goes on a line at least as wide as its type is high.
pub fn line_on_rank(item: &Item, line: &crate::model::Line, v: &Variant) -> Option<f64> {
    match item.internal {
        InternalPolicy::Never => None,
        InternalPolicy::Allow => Some(0.0),
        InternalPolicy::Prefer => Some(-1.0),
        InternalPolicy::Auto => {
            // a line as wide as the type is high carries the text: the font size per line
            // of text (the padded box of a label is higher), the height of any other label
            let need = match &v.text {
                Some(t) if v.parts.is_empty() => t.font_size * t.lines.len() as f64,
                _ => v.h,
            };
            (line.width >= need).then_some(-1.0)
        }
    }
}

/// The sides of a line its labels may stand on (spec §6.5a), in the order of the item's
/// positions: `top` (above the line as the label reads, −1) and `bottom` (+1), with
/// their ranks 0 and 1.
fn line_sides(item: &Item) -> Vec<(Pos, f64, f64)> {
    let mut out: Vec<(Pos, f64, f64)> = Vec::new();
    for &p in &item.positions {
        let sign = match p {
            Pos::Top => -1.0,
            Pos::Bottom => 1.0,
            _ => continue,
        };
        if out.iter().all(|s| s.0 != p) {
            out.push((p, out.len() as f64, sign));
        }
    }
    out
}

/// A stretch of a line under a label (spec §6.5a).
struct Stretch {
    /// The middle of the chord between the stretch's ends.
    m: P,
    /// The chord's direction as text reads: degrees clockwise on screen, in (−100°, 80°].
    angle: f64,
    cos: f64,
    sin: f64,
    /// The least and the largest offset of the stretch from the chord, along the normal
    /// (−sin, cos): below the line as the label reads.
    lo: f64,
    hi: f64,
    /// The length of the stretch.
    span: f64,
    /// The length of the chord.
    chord: f64,
}

/// The stretch of `line` under a label of width `w` centered at arc length `s` (`None`:
/// its ends coincide).
fn line_stretch(line: &crate::model::Line, s: f64, w: f64) -> Option<Stretch> {
    let s0 = maxf(s - 0.5 * w, 0.0);
    let s1 = minf(s + 0.5 * w, line.len);
    let (a, b) = (line.at(s0).1, line.at(s1).1);
    let d = b - a;
    if d.len() <= 1e-9 {
        return None;
    }
    let mut u = d.norm();
    // text reads from left to right, and upwards on a vertical stretch
    if u.x < 0.0 || (u.x == 0.0 && u.y > 0.0) {
        u = -u;
    }
    let mut angle = la_expr::det_math::atan2_deg(u.y, u.x);
    // and upwards on every steep stretch, whichever way it leans
    if angle > LINE_UP {
        angle -= 180.0;
    }
    let (sin, cos) = sin_cos_deg(angle);
    let (lo, hi) = line.deviation(s0, s1, a, P::new(-sin, cos));
    Some(Stretch {
        m: a.lerp(b, 0.5),
        angle,
        cos,
        sin,
        lo,
        hi,
        span: s1 - s0,
        chord: d.len(),
    })
}

/// What a label of size `w` × `h` lacks at arc length `s` of a line whose places lie
/// between `ra` and `rb` (spec §6.5a): its distance from the middle, the bend of the line
/// under it and the length the line is shorter than the label.
fn line_lack(s: f64, (ra, rb): (f64, f64), bend: f64, span: f64, w: f64, h: f64) -> f64 {
    let off = if rb > ra {
        2.0 * (s - 0.5 * (ra + rb)).abs() / (rb - ra)
    } else {
        0.0
    };
    let bent = if h > 0.0 { bend / h } else { 0.0 };
    let short = if w > 0.0 {
        maxf(0.0, 1.0 - span / w)
    } else {
        0.0
    };
    off + bent + short
}

/// The arc lengths of the places of a label of size `w` × `h` on a line of length `len`
/// whose places lie between `ra` and `rb` (spec §6.5a): the middle, then pairs on either
/// side of it, evenly spread, at least a label height apart.
fn line_positions(len: f64, (ra, rb): (f64, f64), w: f64, h: f64) -> Vec<f64> {
    let (lo, hi) = (ra + 0.5 * w, rb - 0.5 * w);
    if hi <= lo || hi.is_nan() || lo.is_nan() {
        let mid = 0.5 * (ra + rb);
        return vec![if len >= w {
            crate::math::clampf(mid, 0.5 * w, len - 0.5 * w)
        } else {
            0.5 * len
        }];
    }
    let mid = 0.5 * (lo + hi);
    let pairs = minf(
        crate::math::floor_fast((hi - lo) / (2.0 * maxf(h, 4.0))),
        LINE_PAIRS,
    );
    let mut out = vec![mid];
    if pairs >= 1.0 {
        let d = 0.5 * (hi - lo) / pairs;
        for j in 1..=pairs as usize {
            out.push(mid + j as f64 * d);
            out.push(mid - j as f64 * d);
        }
    }
    out
}

/// Candidates of a line anchor for one variant (spec §6.5a): at places along the line,
/// on it and beside it, turned along it. `view`: in a window, the working extent, on
/// whose piece of the line the places lie.
pub fn line(item: &Item, vi: usize, v: &Variant, view: Option<Rect>, out: &mut Vec<Cand>) {
    let Some(line) = &item.line else { return };
    let on = line_on_rank(item, line, v);
    let sides = line_sides(item);
    if (on.is_none() && sides.is_empty()) || line.pts.len() < 2 {
        return;
    }
    let (hw, hh) = (v.w * 0.5, v.h * 0.5);
    let it = item.index as u32;
    let turnable = can_turn(v);
    let need = 0.5 * line.width + item.len.offset;
    let range = line.range(view);
    for s in line_positions(line.len, range, v.w, v.h) {
        let Some(st) = line_stretch(line, s, v.w) else {
            continue;
        };
        let bend = st.hi - st.lo;
        // a label is straight: not where the line leaves it or folds under it
        if bend > v.h + 1e-9 || st.chord < LINE_CHORD * st.span {
            continue;
        }
        let turned = turnable && st.angle != 0.0 && steepness(st.angle) <= line.max_rotation;
        let n = P::new(-st.sin, st.cos);
        // how far the label reaches from its center towards the line
        let e = if turned {
            hh
        } else {
            hw * n.x.abs() + hh * n.y.abs()
        };
        let (cos, sin) = if turned { (st.cos, st.sin) } else { (1.0, 0.0) };
        let lack = line_lack(s, range, bend, st.span, v.w, v.h);
        let cand = |c: P, side: Side, rank: f64| {
            let mut cd = Cand::new(
                it,
                vi as u16,
                v.level,
                Kind::Internal,
                side,
                rank,
                Rect::from_center(c, hw, hh),
            );
            cd.inside = lack;
            if turned {
                let (bbox, turn, shape) = Turn::of(c, hw, hh, st.angle, cos, sin);
                cd.rect = bbox;
                cd.turn = Some(Box::new(turn));
                cd.lshape = Some(Box::new(shape));
            }
            cd
        };
        if let Some(rank) = on {
            out.push(cand(
                st.m + n * (0.5 * (st.lo + st.hi)),
                Side::Internal,
                rank,
            ));
        }
        for &(p, rank, sign) in &sides {
            let d = if sign < 0.0 {
                st.lo - need - e
            } else {
                st.hi + need + e
            };
            let c = st.m + n * d;
            // not where the line comes back to the label beyond the stretch
            if line.clear(c, hw, hh, cos, sin, need - 1e-6) {
                out.push(cand(c, Side::Pos(p), rank));
            }
        }
    }
}

/// The warm-start box of a line item as a candidate of variant `vi`, where it still lies
/// on or beside the line as the labels of [`line`] do (within 1 px and a quarter of the
/// label's height), turned by the rotation it came with.
fn line_warm(
    model: &crate::model::Model,
    item: &Item,
    line: &crate::model::Line,
    vi: usize,
    v: &Variant,
    rect: Rect,
) -> Option<Cand> {
    if line.pts.len() < 2 {
        return None;
    }
    let (hw, hh) = (v.w * 0.5, v.h * 0.5);
    let c = rect.center();
    let angle = model.warm_rotation.get(&item.id).copied().unwrap_or(0.0);
    let turned = angle != 0.0;
    if turned && !can_turn(v) {
        return None;
    }
    let s = line.project(c);
    let s = if line.len >= v.w {
        crate::math::clampf(s, hw, line.len - hw)
    } else {
        0.5 * line.len
    };
    let st = line_stretch(line, s, v.w)?;
    // a turned label still goes along the line (within 5°, the same at ±90°)
    let off = (angle - st.angle).abs();
    if turned && minf(off, 180.0 - off) > 5.0 {
        return None;
    }
    let (sin, cos) = if turned {
        sin_cos_deg(angle)
    } else {
        (0.0, 1.0)
    };
    let n = if turned {
        P::new(-sin, cos)
    } else {
        P::new(-st.sin, st.cos)
    };
    let e = if turned {
        hh
    } else {
        hw * n.x.abs() + hh * n.y.abs()
    };
    let (lo, hi) = line.deviation(maxf(s - hw, 0.0), minf(s + hw, line.len), c, n);
    let tol = 1.0 + 0.25 * v.h;
    let bend = hi - lo;
    if bend > v.h + tol {
        return None;
    }
    let need = 0.5 * line.width + item.len.offset;
    let sides = line_sides(item);
    let side_of = |p: Pos| sides.iter().find(|s| s.0 == p).map(|s| (Side::Pos(p), s.1));
    let (side, rank) = if (0.5 * (lo + hi)).abs() <= tol {
        (Side::Internal, line_on_rank(item, line, v)?)
    } else if (lo - (need + e)).abs() <= tol {
        side_of(Pos::Top)?
    } else if (hi + need + e).abs() <= tol {
        side_of(Pos::Bottom)?
    } else {
        return None;
    };
    if side != Side::Internal && !line.clear(c, hw, hh, cos, sin, maxf(need - tol, 0.0)) {
        return None;
    }
    let mut cd = Cand::new(
        item.index as u32,
        vi as u16,
        v.level,
        Kind::Internal,
        side,
        rank,
        Rect::from_center(c, hw, hh),
    );
    cd.inside = line_lack(s, line.range(model.area_view()), bend, st.span, v.w, v.h);
    if turned {
        let (bbox, turn, shape) = Turn::of(c, hw, hh, angle, cos, sin);
        cd.rect = bbox;
        cd.turn = Some(Box::new(turn));
        cd.lshape = Some(Box::new(shape));
    }
    Some(cd)
}

/// With `warm_start.pin: "yield"` (spec §10.1), the warm-start box of a line item that no
/// longer lies along the line as [`line_warm`] wants it (the view was zoomed: the stretch
/// under the label runs and bends otherwise): the label of [`line`] at the point of the
/// line nearest to the box's center, on the line, above or below it, whichever of these
/// places has its center nearest across the line to the box's (the first on ties).
fn line_reseat(
    item: &Item,
    line: &crate::model::Line,
    vi: usize,
    v: &Variant,
    rect: Rect,
    view: Option<Rect>,
) -> Option<Cand> {
    let on = line_on_rank(item, line, v);
    let sides = line_sides(item);
    if (on.is_none() && sides.is_empty()) || line.pts.len() < 2 {
        return None;
    }
    let (hw, hh) = (v.w * 0.5, v.h * 0.5);
    let c0 = rect.center();
    let s = line.project(c0);
    let s = if line.len >= v.w {
        crate::math::clampf(s, hw, line.len - hw)
    } else {
        0.5 * line.len
    };
    let st = line_stretch(line, s, v.w)?;
    let bend = st.hi - st.lo;
    if bend > v.h + 1e-9 || st.chord < LINE_CHORD * st.span {
        return None;
    }
    let turned = can_turn(v) && st.angle != 0.0 && steepness(st.angle) <= line.max_rotation;
    let n = P::new(-st.sin, st.cos);
    let e = if turned {
        hh
    } else {
        hw * n.x.abs() + hh * n.y.abs()
    };
    let (cos, sin) = if turned { (st.cos, st.sin) } else { (1.0, 0.0) };
    let need = 0.5 * line.width + item.len.offset;
    // the places of this stretch, by their offset across the line, as `line` makes them
    let mut places: Vec<(f64, Side, f64)> = Vec::new();
    if let Some(rank) = on {
        places.push((0.5 * (st.lo + st.hi), Side::Internal, rank));
    }
    for &(p, rank, sign) in &sides {
        let d = if sign < 0.0 {
            st.lo - need - e
        } else {
            st.hi + need + e
        };
        if line.clear(st.m + n * d, hw, hh, cos, sin, need - 1e-6) {
            places.push((d, Side::Pos(p), rank));
        }
    }
    let d0 = (c0 - st.m).dot(n);
    let mut best: Option<(f64, Side, f64)> = None;
    for pl in places {
        if best.is_none_or(|b| (pl.0 - d0).abs() < (b.0 - d0).abs()) {
            best = Some(pl);
        }
    }
    let (d, side, rank) = best?;
    let c = st.m + n * d;
    let mut cd = Cand::new(
        item.index as u32,
        vi as u16,
        v.level,
        Kind::Internal,
        side,
        rank,
        Rect::from_center(c, hw, hh),
    );
    cd.inside = line_lack(s, line.range(view), bend, st.span, v.w, v.h);
    if turned {
        let (bbox, turn, shape) = Turn::of(c, hw, hh, st.angle, cos, sin);
        cd.rect = bbox;
        cd.turn = Some(Box::new(turn));
        cd.lshape = Some(Box::new(shape));
    }
    Some(cd)
}

/// Internal candidates of one variant (spec §6.3; area anchors: [`area`]).
pub fn internal(item: &Item, vi: usize, v: &Variant, rank: f64, out: &mut Vec<Cand>) {
    let hw = v.w * 0.5;
    let hh = v.h * 0.5;
    let pad = item.len.inner_padding;
    let it = item.index as u32;
    let push = |c: P, out: &mut Vec<Cand>| {
        let r = Rect::from_center(c, hw, hh);
        let dup = out.iter().any(|x| {
            x.item == it && x.variant == vi as u16 && x.kind == Kind::Internal && x.rect == r
        });
        if !dup {
            out.push(Cand::new(
                it,
                vi as u16,
                v.level,
                Kind::Internal,
                Side::Internal,
                rank,
                r,
            ));
        }
    };
    let shape = &item.shape;
    let mut centers = vec![shape.reference()];
    match shape {
        Shape::Polygon(_) => centers.insert(0, item.pole()),
        _ => centers.insert(0, shape.bbox().center()),
    }
    for c in centers {
        if shape.contains_rect(&Rect::from_center(c, hw, hh), pad) {
            push(c, out);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::geom::shape::Shape;

    fn gap_to(shape: &Shape, r: &Rect, o: f64) -> f64 {
        shape.dist_rect(r) - o
    }

    /// An outline with bays and capes around (`cx`, `cy`), `n` vertices.
    fn coast(cx: f64, cy: f64, rx: f64, ry: f64, n: usize) -> Vec<P> {
        (0..n)
            .map(|i| {
                let a = i as f64 / n as f64 * std::f64::consts::TAU;
                let w = 1.0 + 0.25 * (7.0 * a).sin() + 0.1 * (23.0 * a + 1.0).sin();
                P::new(cx + rx * w * a.cos(), cy + ry * w * a.sin())
            })
            .collect()
    }

    /// In a window, a box that touches the view is tested against the polygon cut to the
    /// view's surroundings (spec §6.5): it fits there exactly when it fits in the whole
    /// polygon, and lacks the same.
    #[test]
    fn the_polygon_cut_to_the_view_serves_the_boxes_that_touch_it() {
        let mut rng = la_expr::det_math::Pcg32::new(7);
        let mut unit = move || f64::from(rng.next_u32()) / 4294967296.0;
        let (mut inside, mut tight) = (0, 0);
        for round in 0..40 {
            // an area several times the view, the view over its middle, a coast or a corner
            let outer = coast(
                300.0 + 900.0 * unit(),
                200.0 + 600.0 * unit(),
                500.0 + 900.0 * unit(),
                300.0 + 500.0 * unit(),
                240,
            );
            let lake = coast(250.0, 180.0, 40.0, 25.0, 24);
            let mut rings = vec![outer, lake];
            crate::geom::polygon::orient_holes(&mut rings);
            let pole = P::new(300.0, 200.0);
            let shape = Shape::polygon(rings, false, pole);
            let view = Rect::new(-48.0, -48.0, 448.0, 348.0);
            let (hw, hh) = (10.0 + 40.0 * unit(), 5.0 + 6.0 * unit());
            let (em, pad) = (12.0, if round % 2 == 0 { 2.4 } else { 0.0 });
            let frame = |near| AreaFrame {
                shape: &shape,
                near,
                pole,
                radius: 800.0,
                em,
                hw,
                hh,
                pad,
            };
            let whole = frame(None);
            let cut = frame(Some(AreaFrame::near(&shape, view, hw, hh, em, pad)));
            for _ in 0..400 {
                // centers whose boxes touch the view, up to its very edge
                let c = P::new(
                    view.x0 - hw + (view.w() + 2.0 * hw) * unit(),
                    view.y0 - hh + (view.h() + 2.0 * hh) * unit(),
                );
                assert!(view.touches(&Rect::from_center(c, hw, hh)));
                assert_eq!(whole.fits(c), cut.fits(c), "round {round}: fits at {c:?}");
                if whole.fits(c) {
                    inside += 1;
                    let (a, b) = (whole.tight(c), cut.tight(c));
                    assert!(
                        (a - b).abs() < 1e-9,
                        "round {round}: lacks {a} and {b} at {c:?}"
                    );
                    tight += usize::from(a > 0.0);
                }
            }
        }
        // the test saw both: boxes with room to spare and boxes near the boundary
        assert!(
            inside > 2000 && tight > 200,
            "{inside} inside, {tight} tight"
        );
    }

    #[test]
    fn adjacent_touch_circle_tangent() {
        let s = Shape::circle(P::new(100.0, 100.0), 10.0);
        let o = 2.0;
        for k in 0..8 {
            let p = Pos::from_angular_index(k);
            let c = touch_center(&s, o, dir_of(p.angle()), 20.0, 8.0);
            let r = Rect::from_center(c, 20.0, 8.0);
            let g = gap_to(&s, &r, o);
            assert!(g.abs() < 1e-9, "{p:?}: gap {g}");
        }
    }

    #[test]
    fn adjacent_rect_matches_bbox_positions() {
        let s = Shape::rect(P::new(0.0, 0.0), 40.0, 20.0, 0.0, 0.0);
        let c = touch_center(&s, 0.0, dir_of(45.0), 10.0, 5.0);
        assert!(
            (c.x - 30.0).abs() < 1e-12 && (c.y + 15.0).abs() < 1e-12,
            "{c:?}"
        );
        let c = touch_center(&s, 0.0, dir_of(90.0), 10.0, 5.0);
        assert!(c.x.abs() < 1e-12 && (c.y + 15.0).abs() < 1e-12, "{c:?}");
    }

    #[test]
    fn slider_samples_touch_the_shape() {
        for shape in [
            Shape::circle(P::new(0.0, 0.0), 12.0),
            Shape::ellipse(P::new(0.0, 0.0), 20.0, 8.0, 25.0),
            Shape::rect(P::new(0.0, 0.0), 30.0, 12.0, 3.0, 17.0),
            Shape::polygon(
                vec![vec![
                    P::new(-20.0, -10.0),
                    P::new(20.0, -15.0),
                    P::new(5.0, 0.0),
                    P::new(25.0, 12.0),
                    P::new(-15.0, 10.0),
                ]],
                false,
                P::new(0.0, 0.0),
            ),
        ] {
            for k in 0..8 {
                let mut path = [CVertex::ZERO; MAX_GAP_VERTS];
                let n = cspace_path(&shape, 2.0, 15.0, 6.0, k, None, &mut path);
                let mut samples = Vec::new();
                sample_path(&path[..n], 6, &shape, 2.0, 15.0, 6.0, |_, c| {
                    samples.push(c)
                });
                assert_eq!(samples.len(), 6);
                for c in samples {
                    let c = push_in(&shape, 2.0, c, 15.0, 6.0);
                    let r = Rect::from_center(c, 15.0, 6.0);
                    let g = shape.dist_rect(&r) - 2.0;
                    // touches the inflated shape (hull for concave) within tolerance
                    assert!(g > -1e-6 && g < 0.5, "{shape:?} k={k}: gap {g}");
                }
            }
        }
    }
}
