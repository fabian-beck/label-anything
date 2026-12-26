//! Candidate generation (spec §6): adjacent, slider and internal candidates, the places of
//! area and line labels and warm-start candidates (distant and boundary candidates are made in
//! `leaders.rs` / `boundary.rs`).

use crate::candidates::{is_rect_shape, label_shape, Cand, Kind, Leader, Side, Turn};
use crate::geom::polygon;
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

/// The warm-start box of an item as candidates of variant `vi` (whose size must match), so
/// that an unchanged position costs no stability penalty (spec §6.7, §8), the first choice
/// first: with the leader it came with (see `warm_leader`, [`WarmLeader`]); inside its area or
/// along its line; beside its point or on a new leader (`warm_beside`).
pub fn warm(
    model: &crate::model::Model,
    item: &Item,
    vi: usize,
    v: &Variant,
    rect: Rect,
) -> Vec<Cand> {
    let members = crate::leaders::member_leaders(model, item, v, &rect);
    let came = model
        .warm_leaders
        .get(&item.id)
        .filter(|_| !item.own_only());
    // (the leaders of a group's label follow from the box, but for the one in a column)
    let own = |l: &&WarmLeader| members.is_empty() || matches!(l, WarmLeader::Column(_));
    if let Some(l) = came.filter(own) {
        if let Some(c) = warm_leader(model, item, vi, v, rect, l) {
            return vec![c];
        }
    }
    let on_leaders = matches!(came, Some(WarmLeader::Members | WarmLeader::Line { .. }));
    if on_leaders && !members.is_empty() {
        return Vec::from_iter(warm_spread(item, vi, v, rect, members));
    }
    let apart = model.warm_apart.contains(&item.id);
    let mut out = Vec::new();
    if let Some(area) = &item.area {
        out.extend(area_warm(model, item, area, vi, v, rect));
    }
    let mut along = false;
    if let Some(l) = &item.line {
        out.extend(line_warm(model, item, l, vi, v, rect));
        // pinned after a zoom: at the same place along the line, as the line now runs there
        if out.is_empty() && !apart && model.warm_yield && model.pins(item.index) {
            out.extend(line_reseat(item, l, vi, v, rect));
        }
        // a label that has left its line has no place there, unless it came beside the line's
        // point; one of which nothing is known stays there where the line has no places
        if out.is_empty() && !apart {
            let mut places = Vec::new();
            line(item, vi, v, &mut places);
            along = !places.is_empty();
        }
    }
    if (out.is_empty() && !along || apart) && !item.own_only() {
        out.extend(warm_beside(model, item, vi, v, rect, members));
    }
    out
}

/// The warm-start box of a group's label that came on leaders, with those from its members,
/// wherever it lies, but no farther from the group than a leader may be long.
fn warm_spread(
    item: &Item,
    vi: usize,
    v: &Variant,
    rect: Rect,
    members: Vec<Leader>,
) -> Option<Cand> {
    let gap = item.shape.dist_rect(&rect) - item.len.anchor_gap;
    if gap > item.len.leader_max + 1e-9 {
        return None;
    }
    Some(led(item, vi, v, rect, members))
}

/// The warm-start box `rect` as a distant candidate with `leaders`.
fn led(item: &Item, vi: usize, v: &Variant, rect: Rect, leaders: Vec<Leader>) -> Cand {
    let (it, vi) = (item.index as u32, vi as u16);
    let mut c = Cand::new(it, vi, v.level, Kind::Distant, Side::Distant, 8.0, rect);
    c.leaders = leaders;
    c
}

/// The warm-start box of an item as the label of a point: a slider-kind candidate on the
/// side its center points to when it touches the inflated mark (gap ≤ offset + 1 px) or came
/// with a stub, else a distant candidate with a straight leader (straight style, within the
/// leader length limits; for a group those from its `members`).
fn warm_beside(
    model: &crate::model::Model,
    item: &Item,
    vi: usize,
    v: &Variant,
    rect: Rect,
    members: Vec<Leader>,
) -> Option<Cand> {
    let it = item.index as u32;
    let came = model.warm_leaders.get(&item.id);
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
    let port = v.closest_point(&rect, refp);
    let start = crate::leaders::leader_start(model, item, port);
    let port = v.closest_point(&rect, start);
    let l = Leader::new(vec![start, port], model.leaders.style);
    if l.len < item.len.leader_min || l.len > item.len.leader_max + 1e-9 {
        return None;
    }
    let leaders = if members.is_empty() { vec![l] } else { members };
    Some(led(item, vi, v, rect, leaders))
}

/// cos 0.5°: the tolerance of a warm-start leader's direction.
const COS_HALF_DEGREE: f64 = 0.999_961_923_064_171_4;

/// A warm-start box as a candidate with the leader `came` that it came with. A boundary
/// label's leader is that of its column (§6.6). Another one is kept when it still starts
/// where the item's leaders start and ends on the label (both within 0.5 px) and keeps to
/// the length limits and, with the `angles` and `elbow` styles, to the allowed directions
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
        WarmLeader::Stub | WarmLeader::Members => return None,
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
            let l = crate::boundary::boundary_leader(model, item, v, &rect, *side, port);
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
    let on_box = rect.dist_point(port) <= 0.5 && inside <= 0.5;
    let on_shape = |s: Box<Shape>| s.signed_distance(port).abs() <= 0.5;
    if !on_box && !label_shape(&rect, &v.shape).is_some_and(on_shape) {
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
    c.leaders = vec![l];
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
/// moved `steps` px (each step forwards, then backwards; 0 is the box itself) along the
/// slider paths of the item's allowed gaps, as slider candidates (spec §6.7). For a box that
/// a small change blocked: a nudge instead of a jump. Empty when the box is not on a slider
/// path (it does not touch the mark, or the item has no slider model). Returns `(step index,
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
        for s in [step, -step]
            .into_iter()
            .take(if step > 0.0 { 2 } else { 1 })
        {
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
    // (room for all of them at once)
    let sliders = if models.has(Models::SLIDER) {
        8 * SLIDER_POSITIONS
    } else {
        0
    };
    out.reserve(item.positions.len() + sliders);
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

/// Circles take internal labels by themselves from this radius on, in label heights (of a
/// text: the height of its capitals with the padding, spec §6.3).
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
                    if *r >= INTERNAL_CIRCLE * (2.0 * v.inner.half) || models.has(Models::INTERNAL)
                    {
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
    pole: P,
    radius: f64,
    em: f64,
    hw: f64,
    hh: f64,
    pad: f64,
}

impl AreaFrame<'_> {
    fn fits(&self, c: P) -> bool {
        self.fits_less(c, 0.0)
    }
    /// Whether a label smaller by `d` on every side fits at `c`.
    fn fits_less(&self, c: P, d: f64) -> bool {
        let r = Rect::from_center(c, maxf(self.hw - d, 0.0), maxf(self.hh - d, 0.0));
        // (a box inside the polygon lies in its bounding box: the cheap test first)
        self.shape.bbox().contains_rect(&r.inflate(self.pad))
            && self.shape.contains_rect(&r, self.pad)
    }
    /// What the place `c` lacks (spec §6.5): the room the label lacks to 1 em from the
    /// polygon's boundary, in em, plus its distance from the pole relative to the
    /// polygon's size.
    fn lack(&self, c: P) -> f64 {
        self.tight(c) + self.off(c, self.pole)
    }
    /// The room the label lacks at `c` to 1 em from the polygon's boundary, in em.
    fn tight(&self, c: P) -> f64 {
        let Shape::Polygon(p) = self.shape else {
            return 0.0;
        };
        let r = Rect::from_center(c, self.hw, self.hh);
        // (room beyond 1 em lacks nothing: no need to measure it)
        let room = polygon::room_rect_within(&p.rings, &r, self.em);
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
    fn grid(&self, step: f64, mut f: impl FnMut(P)) {
        let bb = self.shape.bbox();
        let (hw, hh) = (self.hw, self.hh);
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
    }

    /// The places of a label that fits at no point of the grid with spacing `step` (spec
    /// §6.5, "Narrow places"): each square between the points is split in four, and again,
    /// where the label may still fit, until it fits at the middle of some.
    fn between(&self, step: f64) -> Vec<P> {
        let mut s = 0.5 * step;
        let mut squares: Vec<P> = Vec::new();
        self.grid(step, |c| squares.push(c + P::new(s, s)));
        while s >= 0.5 && !squares.is_empty() && squares.len() as f64 <= AREA_SAMPLES {
            // the label at a place in the square covers the smaller one at the middle
            squares.retain(|&m| self.fits_less(m, s));
            let places: Vec<P> = squares.iter().copied().filter(|&m| self.fits(m)).collect();
            if !places.is_empty() {
                return places;
            }
            s *= 0.5;
            squares = squares
                .iter()
                .flat_map(|&m| {
                    [(-s, -s), (s, -s), (-s, s), (s, s)].map(|(dx, dy)| m + P::new(dx, dy))
                })
                .collect();
        }
        Vec::new()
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
        if self.fits(self.pole) {
            pts.push(sample(self.pole));
        }
        let bb = self.shape.bbox();
        // an area far larger than any picture is sampled more coarsely, at about
        // `AREA_SAMPLES` places
        let step = maxf(
            maxf(2.0 * hh, 4.0),
            maxf(
                (bb.w() * bb.h() / AREA_SAMPLES).sqrt(),
                maxf(bb.w(), bb.h()) / AREA_SAMPLES,
            ),
        );
        let first = pts.len();
        self.grid(step, |c| {
            if self.fits(c) {
                pts.push(sample(c));
            }
        });
        let between = pts.is_empty();
        if between {
            pts = self.between(step).into_iter().map(sample).collect();
        }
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
        let rows = !between && gb.h() < 1.5 * step;
        let cols = !between && gb.w() < 1.5 * step;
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
                    if on && q.x <= x1 && q.y <= y1 && self.fits(q) {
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
            sb = sb.add_point(c);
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
/// the ones turned along the polygon's main axis; for a polygon that runs out of the view,
/// at places in its part in view or, without any, at its pole.
pub fn area(item: &Item, vi: usize, v: &Variant, rank: f64, out: &mut Vec<Cand>) {
    let Some(area) = &item.area else { return };
    let (hw, hh) = (v.w * 0.5, v.h * 0.5);
    let pad = item.len.inner_padding;
    let place = |a: &crate::model::Area, pole_only: bool, out: &mut Vec<Cand>| {
        // the label's pole (spec §6.5), and that pole in the frame of a direction
        let center = a.center(hh + pad);
        let places = |shape, pole: P| {
            let f = AreaFrame {
                shape,
                pole,
                radius: a.radius,
                em: item.em(),
                hw,
                hh,
                pad,
            };
            if !pole_only {
                f.places()
            } else if f.fits(pole) {
                vec![(pole, f.lack(pole))]
            } else {
                Vec::new()
            }
        };
        let cand = |rect: Rect, lack: f64| {
            let mut cd = Cand::new(
                item.index as u32,
                vi as u16,
                v.level,
                Kind::Internal,
                Side::Internal,
                rank,
                rect,
            );
            cd.inside = lack;
            cd
        };
        for (c, g) in places(&a.shape, center) {
            out.push(cand(Rect::from_center(c, hw, hh), g));
        }
        let Some(t) = a.turn.as_ref().filter(|_| can_turn(v)) else {
            return;
        };
        let back = a.pole + (center - a.pole).unrotate(t.cos, t.sin);
        for (c, g) in places(&t.shape, back) {
            let c = a.pole + (c - a.pole).rotate(t.cos, t.sin);
            let (bbox, turn, shape) = Turn::of(c, hw, hh, t.angle, t.cos, t.sin);
            let mut cd = cand(bbox, g);
            cd.turn = Some(Box::new(turn));
            cd.lshape = Some(Box::new(shape));
            out.push(cd);
        }
    };
    let start = out.len();
    place(area.part.as_deref().unwrap_or(area), false, out);
    if out.len() == start && area.part.is_some() {
        place(area, true, out);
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
        pole,
        radius: area.radius,
        em: item.em(),
        hw,
        hh,
        pad: item.len.inner_padding,
    };
    let pole = area.center(hh + item.len.inner_padding);
    if angle == 0.0 {
        let f = frame(&area.shape, pole);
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
            .collect::<Vec<_>>(),
        false,
        back(area.pole),
    );
    let f = frame(&turned, back(pole));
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

/// The chord of a stretch under a label is at least this share of the label's width, or of
/// a shorter line's length (spec §6.5a).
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
    /// The arc lengths of its ends.
    s0: f64,
    s1: f64,
    /// 1 where the line runs as the label reads, −1 where it runs the other way.
    along: f64,
    /// The length of the chord.
    chord: f64,
}

/// The stretch of `line` under a label of width `w` centered at arc length `s` (`None`:
/// its ends coincide): longer than the label where the line winds, so that its ends are
/// the label's width apart (spec §6.5a).
fn line_stretch(line: &crate::model::Line, s: f64, w: f64) -> Option<Stretch> {
    let ends = |t: f64| (maxf(s - t, 0.0), minf(s + t, line.len));
    let chord = |t: f64| {
        let (s0, s1) = ends(t);
        (line.at(s1).1 - line.at(s0).1).len()
    };
    let mut t = 0.5 * w;
    if chord(t) < 0.999 * w && chord(w) >= w {
        let mut lo = t;
        t = w;
        for _ in 0..12 {
            let mid = 0.5 * (lo + t);
            if chord(mid) < w {
                lo = mid;
            } else {
                t = mid;
            }
        }
    }
    let (s0, s1) = ends(t);
    let (a, b) = (line.at(s0).1, line.at(s1).1);
    let d = b - a;
    if d.len() <= 1e-9 {
        return None;
    }
    let mut u = d.norm();
    let mut along = 1.0;
    // text reads from left to right, and upwards on a vertical stretch
    if u.x < 0.0 || (u.x == 0.0 && u.y > 0.0) {
        u = -u;
        along = -along;
    }
    let mut angle = la_expr::det_math::atan2_deg(u.y, u.x);
    // and upwards on every steep stretch, whichever way it leans
    if angle > LINE_UP {
        angle -= 180.0;
        along = -along;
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
        s0,
        s1,
        along,
        chord: d.len(),
    })
}

/// The stretch of `line` that a label of width `w` with its center at `c` lies on or
/// beside, and the arc length it is centered at (spec §6.5a, "Warm start").
fn line_stretch_at(line: &crate::model::Line, c: P, w: f64) -> Option<(f64, Stretch)> {
    let place = |s: f64| {
        if line.len >= w {
            crate::math::clampf(s, 0.5 * w, line.len - 0.5 * w)
        } else {
            0.5 * line.len
        }
    };
    let s = place(line.project(c));
    let st = line_stretch(line, s, w)?;
    // where the line bends, the middle of the chord is not beside the line's nearest point
    let off = (c - st.m).dot(P::new(st.cos, st.sin));
    let s = place(s + st.along * off);
    Some((s, line_stretch(line, s, w)?))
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

/// The arc lengths between which the places of a label of variant `v` are spread along a
/// line (spec §6.5a): the whole line, or its longest piece in view that is long enough for
/// the label.
fn line_range(item: &Item, line: &crate::model::Line, v: &Variant) -> (f64, f64) {
    let whole = (0.0, line.len);
    let Some(view) = item.view else { return whole };
    let long = |r: &Rect| line.piece_in(r).filter(|p| p.1 - p.0 >= v.w);
    // the label beside a line that runs along the view's edge can be in view, too
    let reach = v.h + 0.5 * line.width + item.len.offset;
    long(&view)
        .or_else(|| long(&view.inflate(reach)))
        .unwrap_or(whole)
}

/// The arc lengths of the places of a label of size `w` × `h` on a line where they lie
/// between `ra` and `rb` (spec §6.5a): the middle, then pairs on either side of it, evenly
/// spread, at least a label height apart.
fn line_positions((ra, rb): (f64, f64), w: f64, h: f64) -> Vec<f64> {
    let (lo, hi) = (ra + 0.5 * w, rb - 0.5 * w);
    if hi <= lo || hi.is_nan() || lo.is_nan() {
        return vec![0.5 * (ra + rb)];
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
/// on it and beside it, turned along it.
pub fn line(item: &Item, vi: usize, v: &Variant, out: &mut Vec<Cand>) {
    let Some(line) = &item.line else { return };
    let range = line_range(item, line, v);
    let at = line_positions(range, v.w, v.h);
    line_at(item, line, vi, v, range, &at, out);
}

/// The candidates of [`line`] at the arc lengths `at`, for places that lie between `range`.
fn line_at(
    item: &Item,
    line: &crate::model::Line,
    vi: usize,
    v: &Variant,
    range: (f64, f64),
    at: &[f64],
    out: &mut Vec<Cand>,
) {
    let on = line_on_rank(item, line, v);
    let sides = line_sides(item);
    if (on.is_none() && sides.is_empty()) || line.pts.len() < 2 {
        return;
    }
    let (hw, hh) = (v.w * 0.5, v.h * 0.5);
    let it = item.index as u32;
    let turnable = can_turn(v);
    let need = 0.5 * line.width + item.len.offset;
    for &s in at {
        let Some(st) = line_stretch(line, s, v.w) else {
            continue;
        };
        let bend = st.hi - st.lo;
        // a label is straight: not where the line leaves it or folds under it
        if bend > v.h + 1e-9 || st.chord < LINE_CHORD * minf(v.w, st.s1 - st.s0) {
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
        let lack = line_lack(s, range, bend, st.s1 - st.s0, v.w, v.h);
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
            let down = if turned { n } else { P::new(0.0, 1.0) };
            out.push(cand(
                st.m + n * (0.5 * (st.lo + st.hi)) + down * v.inner.drop,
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
    let (s, st) = line_stretch_at(line, c, v.w)?;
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
    let (lo, hi) = line.deviation(st.s0, st.s1, c, n);
    let tol = 1.0 + 0.25 * v.h;
    let bend = hi - lo;
    // a turned label still goes along the line: within 5° (the same at ±90°), or where the
    // line bends, lying at it almost as well as the label turned by the chord's angle
    let off = (angle - st.angle).abs();
    let askew = turned && minf(off, 180.0 - off) > 5.0 && bend > st.hi - st.lo + tol;
    if askew || bend > v.h + tol {
        return None;
    }
    let need = 0.5 * line.width + item.len.offset;
    // on, above or below the line, whichever of the places the item has is the nearest
    let sides = line_sides(item);
    let side_of = |p: Pos| sides.iter().find(|s| s.0 == p).map(|s| (Side::Pos(p), s.1));
    let drop = v.inner.drop * if turned { 1.0 } else { n.y };
    let places = [
        (
            (0.5 * (lo + hi) + drop).abs(),
            line_on_rank(item, line, v).map(|r| (Side::Internal, r)),
        ),
        ((lo - (need + e)).abs(), side_of(Pos::Top)),
        ((hi + need + e).abs(), side_of(Pos::Bottom)),
    ];
    let mut near: Option<(f64, (Side, f64))> = None;
    for (off, place) in places {
        if let Some(p) = place.filter(|_| off <= tol && near.is_none_or(|n| off < n.0)) {
            near = Some((off, p));
        }
    }
    let (side, rank) = near?.1;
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
    let range = line_range(item, line, v);
    cd.inside = line_lack(s, range, bend, st.s1 - st.s0, v.w, v.h);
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
/// under the label runs and bends otherwise): of the places of [`line`] at the stretch that
/// the box lies at and up to two label heights along the line from it, the one whose center
/// is nearest to the box's (the first on ties).
fn line_reseat(
    item: &Item,
    line: &crate::model::Line,
    vi: usize,
    v: &Variant,
    rect: Rect,
) -> Option<Cand> {
    let c0 = rect.center();
    let (s, _) = line_stretch_at(line, c0, v.w)?;
    let (from, to) = (0.5 * v.w, line.len - 0.5 * v.w);
    let mut at = vec![s];
    for j in 1..=4 {
        let d = 0.5 * v.h * j as f64;
        at.extend([s + d, s - d].iter().filter(|&&s| s >= from && s <= to));
    }
    let mut near = Vec::new();
    line_at(item, line, vi, v, line_range(item, line, v), &at, &mut near);
    let mut best: Option<(f64, Cand)> = None;
    for cd in near {
        let d = cd.upright().center().dist(c0);
        if best.as_ref().is_none_or(|b| d < b.0) {
            best = Some((d, cd));
        }
    }
    best.map(|b| b.1)
}

/// Internal candidates of one variant (spec §6.3; area anchors: [`area`]).
pub fn internal(item: &Item, vi: usize, v: &Variant, rank: f64, out: &mut Vec<Cand>) {
    let hw = v.w * 0.5;
    let hh = v.h * 0.5;
    let pad = item.len.inner_padding;
    let inner = v.inner_half(pad);
    let it = item.index as u32;
    let push = |c: P, out: &mut Vec<Cand>| {
        let r = Rect::from_center(c + P::new(0.0, v.inner.drop), hw, hh);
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
        if shape.contains_rect(&Rect::from_center(c, hw, inner), pad) {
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
