//! Distant candidates with leaders (spec §6.4, §7).

use crate::candidates::{Cand, Kind, Leader, Side};
use crate::geom::{dir_of, shape::Shape, Rect, P};
use crate::labels::Variant;
use crate::math::{maxf, minf};
use crate::model::opts::{Attach, Effort, LeaderStyle, Port, Pos};
use crate::model::{Item, Model};
use crate::obstacles::FreeSpace;

/// Leader start on the item for a leader toward `toward` (boundary + gap, center or tip; in an
/// area without a dot its middle).
pub fn leader_start(model: &Model, item: &Item, toward: P) -> P {
    if item.bare {
        return item.shape.reference();
    }
    start_at(model, &item.shape, item.tip, item.len.anchor_gap, toward)
}

/// [`leader_start`] at a mark, `gap` outside it.
fn start_at(model: &Model, mark: &Shape, tip: bool, gap: f64, toward: P) -> P {
    let at_ref = match model.leaders.attach {
        Attach::Auto => tip,
        Attach::Center => true,
        Attach::Boundary => false,
    };
    let refp = mark.reference();
    let d = (toward - refp).norm();
    if at_ref || d.len2() == 0.0 {
        return refp;
    }
    mark.boundary_point(d) + d * gap
}

/// The leaders of a group's distant label at `rect`: one per member, from its mark straight
/// to the nearest point of the label (spec §7). They follow from the box alone, so that a
/// warm start gives the same.
pub fn member_leaders(model: &Model, item: &Item, v: &Variant, rect: &Rect) -> Vec<Leader> {
    let leader = |&mi: &usize| {
        let (_, mark, tip) = model.leader_mark(item.index, Some(mi as u32));
        let toward = v.closest_point(rect, mark.reference());
        let s0 = start_at(model, mark, tip, model.items[mi].len.anchor_gap, toward);
        let mut l = Leader::new(vec![s0, v.closest_point(rect, s0)], model.leaders.style);
        l.member = Some(mi as u32);
        l
    };
    let members = model.group_members(item.index);
    members.iter().map(leader).collect()
}

/// Where the distance of a distant label in direction `d` is measured from: the mark's
/// boundary, also for a leader that starts inside the mark.
pub fn ring_start(model: &Model, item: &Item, d: P) -> P {
    if model.starts_inside(item) {
        item.shape.boundary_point(d) + d * item.len.anchor_gap
    } else {
        leader_start(model, item, item.shape.reference() + d)
    }
}

/// Stubs (spec §6.9): what an adjacent candidate needs to decide whether it stands farther
/// out with a stub.
pub struct Stubs<'a> {
    pub model: &'a Model,
    pub obs: &'a crate::obstacles::Obstacles,
    buf: std::cell::RefCell<Vec<u32>>,
    ev: std::cell::RefCell<crate::cost::Evaluator<'a>>,
}

impl<'a> Stubs<'a> {
    /// The stubs of a solve, when `placement.stubs` is `auto`.
    pub fn of(model: &'a Model, obs: &'a crate::obstacles::Obstacles) -> Option<Stubs<'a>> {
        model.placement.stubs.then(|| Stubs {
            model,
            obs,
            buf: std::cell::RefCell::new(Vec::new()),
            ev: std::cell::RefCell::new(crate::cost::Evaluator::new(
                model,
                obs,
                &crate::env::BasicEnv,
            )),
        })
    }
    /// Whether the label box `r` of `item` is ambiguous ([`crate::cost::crowded`]).
    pub fn ambiguous(&self, item: &Item, r: &Rect) -> bool {
        crate::cost::crowded(self.model, self.obs, item, r, &mut self.buf.borrow_mut())
    }
    /// The candidate `c` of variant `v` with its stub, when the stub meets a side of the
    /// label squarely and the candidate is statically feasible (spec §6.9); `None`
    /// otherwise.
    pub fn stubbed(&self, item: &Item, v: &Variant, mut c: Cand) -> Option<Cand> {
        c.leaders = vec![stub_leader(item, &c.rect)?];
        c.set_variant_shape(v);
        self.ev.borrow_mut().eval_usable(&mut c, v);
        // evaluated again with the item's other candidates
        c.evaluated = false;
        c.feasible.then_some(c)
    }
}

/// The stub of an item's label box `r` (spec §6.9): horizontal or vertical, from the mark
/// (`anchor_gap` outside its boundary, or the tip of an icon mark) to the box side facing
/// it, which it meets at a right angle: a left or right side in its middle (the box
/// centered on the mark's reference point vertically), a top or bottom side within its
/// middle half. `None` when the box is not beside, above or below the mark's reference
/// point in that way, or the mark not in its direction.
pub fn stub_leader(item: &Item, r: &Rect) -> Option<Leader> {
    let refp = item.shape.reference();
    let m = r.center();
    let beside = (refp.y - m.y).abs() <= crate::geom::EPS;
    let over = (refp.x - m.x).abs() <= 0.25 * r.w();
    let (port, d) = if beside && refp.x < r.x0 {
        (P::new(r.x0, refp.y), P::new(1.0, 0.0))
    } else if beside && refp.x > r.x1 {
        (P::new(r.x1, refp.y), P::new(-1.0, 0.0))
    } else if over && refp.y < r.y0 {
        (P::new(refp.x, r.y0), P::new(0.0, 1.0))
    } else if over && refp.y > r.y1 {
        (P::new(refp.x, r.y1), P::new(0.0, -1.0))
    } else {
        return None;
    };
    let start = if item.tip {
        refp
    } else {
        item.shape.boundary_point(d) + d * item.len.anchor_gap
    };
    if (start - refp).cross(d).abs() > crate::geom::EPS {
        return None;
    }
    let mut l = Leader::new(vec![start, port], LeaderStyle::Straight);
    l.stub = true;
    Some(l)
}

/// Place a label of variant `v` so that its port side faces direction `d` at `t`.
pub(crate) fn attach_label(t: P, d: P, v: &Variant, port: Port) -> (Rect, P) {
    let (hw, hh) = (v.w * 0.5, v.h * 0.5);
    let c = match port {
        Port::SideCenter | Port::Baseline => {
            if d.x.abs() >= d.y.abs() * 0.999 {
                P::new(t.x + crate::math::sign_eps(d.x, 1e-9) * hw, t.y)
            } else {
                P::new(t.x, t.y + crate::math::sign_eps(d.y, 1e-9) * hh)
            }
        }
        Port::Nearest => t + v.from_port(d),
    };
    (Rect::from_center(c, hw, hh), t)
}

/// The box (width `w`, height `h`) of a label whose leader ends at `t` on its `baseline`
/// port: on the side edge facing the leader (the left edge when the label lies to the
/// right of the anchor, `d.x ≥ 0`), at the height `u` of the underline (from the box top).
fn attach_baseline(t: P, d: P, w: f64, h: f64, u: f64) -> Rect {
    let x0 = if d.x >= 0.0 { t.x } else { t.x - w };
    Rect::new(x0, t.y - u, x0 + w, t.y - u + h)
}

/// Height of the underline of the `baseline` port below the box top: below the first
/// line's baseline, halfway into its descent (at most 0.25 em).
pub fn underline_offset(t: &crate::labels::TextLayout, h: f64, em: f64) -> f64 {
    t.baselines[0] + minf(h - t.baselines[0], em * 0.25) * 0.5
}

/// cos 22.5° (half the angle between neighbouring fixed positions), less a tolerance so
/// that a ray on the boundary of two octants belongs to both.
const COS_HALF_OCTANT: f64 = 0.923_879_532_511_286_7 - 1e-9;

/// Whether a distant label in direction `v` from its item keeps to the item's positions:
/// an explicit `position_order` with fewer than the 8 fixed positions allows only the
/// directions within 22.5° of a listed position's direction (spec §6.4), so that labels
/// restricted to the right of line ends do not move left over the lines.
pub fn keeps_to_positions(item: &Item, v: P) -> bool {
    if item.positions.len() >= 8 {
        return true;
    }
    let n = v.len();
    n == 0.0
        || item.positions.iter().any(|p| {
            let u = p.dir();
            v.dot(u) >= COS_HALF_OCTANT * n * u.len()
        })
}

/// Unit directions (`dir_of`) of the 8 fixed positions by angular index (computed once).
pub fn pos_dirs() -> &'static [P; 8] {
    static D: std::sync::OnceLock<[P; 8]> = std::sync::OnceLock::new();
    D.get_or_init(|| std::array::from_fn(|k| dir_of(45.0 * k as f64)))
}

/// The allowed position of an item that the direction `d` from its mark points to most
/// closely, with its rank.
pub fn nearest_position(item: &Item, d: P) -> Option<(Pos, f64)> {
    let mut best: Option<(f64, Pos, f64)> = None;
    let len = d.len2().sqrt();
    for (rank, &p) in item.positions.iter().enumerate() {
        let pd = pos_dirs()[p.angular_index()];
        let dot = if len > 0.0 {
            (pd.x * d.x + pd.y * d.y) / len
        } else {
            0.0
        };
        if best.is_none_or(|b| dot > b.0) {
            best = Some((dot, p, rank as f64));
        }
    }
    best.map(|(_, p, rank)| (p, rank))
}

/// Leader directions of distant candidates with their unit vectors (computed once per
/// solve; the trigonometry is the expensive part of candidate generation).
pub fn distant_dirs(model: &Model) -> Vec<(f64, P)> {
    directions(model)
        .into_iter()
        .map(|t| (t, dir_of(t)))
        .collect()
}

/// The rings of distant candidates from `min_distance` to `max_distance` (spec §6.4).
const RINGS: usize = 4;

/// Evenly spaced directions of `straight` and `curved` leaders (spec §6.4).
fn direction_count(model: &Model) -> usize {
    match model.solver.effort {
        Effort::High => 32,
        _ => 16,
    }
}

/// The directions of the refined search (spec §6.4): halfway between those of the first
/// one. None at an aggressiveness below `high`, and for the leader styles whose directions
/// are given (`angles`, `elbow`, `orthogonal`).
pub fn refined_dirs(model: &Model) -> Vec<(f64, P)> {
    let style = model.leaders.style;
    if !model.placement.refine || !matches!(style, LeaderStyle::Straight | LeaderStyle::Curved) {
        return Vec::new();
    }
    let n = direction_count(model);
    (0..n)
        .map(|k| {
            let t = 360.0 * (k as f64 + 0.5) / n as f64;
            (t, dir_of(t))
        })
        .collect()
}

fn directions(model: &Model) -> Vec<f64> {
    match model.leaders.style {
        LeaderStyle::Angles | LeaderStyle::Elbow => {
            if model.leaders.angles.is_empty() {
                (0..8).map(|k| 45.0 * k as f64).collect()
            } else {
                model.leaders.angles.clone()
            }
        }
        LeaderStyle::Orthogonal => (0..8).map(|k| 45.0 * k as f64).collect(),
        _ => {
            let n = direction_count(model);
            (0..n).map(|k| 360.0 * k as f64 / n as f64).collect()
        }
    }
}

/// Distant candidates of one variant. Label boxes for which `keep(vi, box)` is false are
/// skipped before their leaders are built. With `far` (the ladder's `distant:f` step), half
/// as many rings lie beyond `max_distance`, up to `f` times it.
#[allow(clippy::too_many_arguments)]
pub fn distant(
    model: &Model,
    seeds: &[NearSeed],
    item: &Item,
    vi: usize,
    v: &Variant,
    dirs: &[(f64, P)],
    far: Option<f64>,
    keep: &impl Fn(usize, &Rect) -> bool,
    out: &mut Vec<Cand>,
) {
    let hw = v.w * 0.5;
    let hh = v.h * 0.5;
    let em = item.em();
    let len = &item.len;
    // `distant:f`: half as many rings beyond `max_distance`
    let n = if far.is_some() { RINGS / 2 } else { RINGS };
    let style = model.leaders.style;
    let port = model.leaders.port;
    let it = item.index as u32;
    // baseline port (straight, angles and elbow leaders, and free-space seeds): the
    // leader ends on the box's side edge at the height of an underline below the first
    // text line, which continues it to the far end of that line (spec §7)
    let under = match (port, &v.text) {
        (Port::Baseline, Some(t)) => Some(underline_offset(t, v.h, em)),
        _ => None,
    };
    let push = |rect: Rect, pts: Vec<P>, ring: usize, underline: bool, out: &mut Vec<Cand>| {
        let mut l = Leader::new(pts, style);
        if l.len < len.leader_min || l.len > len.leader_max + 1e-9 {
            return;
        }
        if let (true, Some(t)) = (underline, &v.text) {
            let p = l.port;
            let x0 = rect.x0 + t.x_offsets[0];
            let far = if p.x <= rect.center().x {
                x0 + t.widths[0]
            } else {
                x0
            };
            l.underline = Some((p, P::new(far, p.y)));
        }
        let mut c = Cand::new(
            it,
            vi as u16,
            v.level,
            Kind::Distant,
            Side::Distant,
            8.0 + ring as f64 * 0.5,
            rect,
        );
        c.leaders = member_leaders(model, item, v, &rect);
        if c.leaders.is_empty() {
            c.leaders = vec![l];
        }
        out.push(c);
    };
    for &(_, d) in dirs {
        if !keeps_to_positions(item, d) {
            continue;
        }
        let start = leader_start(model, item, item.shape.reference() + d);
        let from = ring_start(model, item, d);
        for j in 0..n {
            let r = match far {
                // `distant:f`: the rings evenly spaced beyond `max_distance` to f times it
                Some(f) => {
                    len.max_distance + (f - 1.0) * len.max_distance * (j + 1) as f64 / n as f64
                }
                None => {
                    len.min_distance
                        + (len.max_distance - len.min_distance) * j as f64 / (RINGS - 1) as f64
                }
            };
            if r <= 0.0 {
                continue;
            }
            // the outer rings rank after the inner ones
            let k = if far.is_some() { RINGS + j } else { j };
            match style {
                LeaderStyle::Elbow => {
                    let e = from + d * r;
                    let run = 0.75 * em;
                    let sx = if d.x >= 0.0 { 1.0 } else { -1.0 };
                    let p = P::new(e.x + sx * run, e.y);
                    let rect = match under {
                        Some(u) => attach_baseline(p, d, v.w, v.h, u),
                        None => Rect::from_center(P::new(p.x + sx * hw, p.y), hw, hh),
                    };
                    if keep(vi, &rect) {
                        push(rect, vec![start, e, p], k, under.is_some(), out);
                    }
                }
                LeaderStyle::Orthogonal => {
                    let t = from + d * r;
                    let (rect, port_pt) = attach_label(t, d, v, Port::SideCenter);
                    if !keep(vi, &rect) {
                        continue;
                    }
                    if d.x.abs() < 1e-9 || d.y.abs() < 1e-9 {
                        push(rect, vec![start, port_pt], k, false, out);
                    } else {
                        // po: vertical then horizontal into the side-center port
                        let bend = P::new(start.x, port_pt.y);
                        push(rect, vec![start, bend, port_pt], k, false, out);
                    }
                }
                LeaderStyle::Curved => {
                    let t = from + d * r;
                    let (rect, _) = attach_label(t, d, v, port);
                    if !keep(vi, &rect) {
                        continue;
                    }
                    let port_pt = v.closest_point(&rect, start);
                    let s0 = leader_start(model, item, port_pt);
                    let port_pt = v.closest_point(&rect, s0);
                    // straight and two bows; the flattened curve is the collision geometry
                    for bow in [0.0, 0.3, -0.3] {
                        let pts = curve_points(s0, port_pt, bow);
                        let ctrl = curve_control(s0, port_pt, bow);
                        let mut c = out.len();
                        push(rect, pts, k, false, out);
                        if out.len() > c {
                            c = out.len() - 1;
                            // (the leaders of a group's label are straight)
                            if let [l] = out[c].leaders.as_mut_slice() {
                                l.curve = Some([s0, ctrl, port_pt]);
                                l.bends = 0;
                            }
                        }
                    }
                }
                _ => {
                    let t = from + d * r;
                    let (rect, mut port_pt) = match under {
                        Some(u) => (attach_baseline(t, d, v.w, v.h, u), t),
                        None => attach_label(t, d, v, port),
                    };
                    if !keep(vi, &rect) {
                        continue;
                    }
                    let mut s0 = start;
                    if style == LeaderStyle::Straight && port == Port::Nearest {
                        port_pt = v.closest_point(&rect, start);
                        s0 = leader_start(model, item, port_pt);
                        port_pt = v.closest_point(&rect, s0);
                    }
                    push(rect, vec![s0, port_pt], k, under.is_some(), out);
                }
            }
        }
    }
    // free-space seeds: local maxima of the distance transform near the item (none
    // unless the solve uses them, spec §4.7)
    for seed in free_space_seeds(seeds, hh) {
        let rect = Rect::from_center(seed, hw, hh);
        if !keeps_to_positions(item, seed - item.shape.reference()) || !keep(vi, &rect) {
            continue;
        }
        let start = leader_start(model, item, seed);
        let baseline = under.filter(|_| style != LeaderStyle::Orthogonal);
        let port_pt = match baseline {
            // the side edge facing the item, at the underline's height
            Some(u) => P::new(
                if start.x <= seed.x { rect.x0 } else { rect.x1 },
                rect.y0 + u,
            ),
            None => v.closest_point(&rect, start),
        };
        let start = leader_start(model, item, port_pt);
        let pts = match style {
            LeaderStyle::Orthogonal => {
                let bend = P::new(start.x, port_pt.y);
                if (bend.x - port_pt.x).abs() < 1e-9 || (bend.y - start.y).abs() < 1e-9 {
                    vec![start, port_pt]
                } else {
                    vec![start, bend, port_pt]
                }
            }
            _ => vec![start, port_pt],
        };
        if matches!(style, LeaderStyle::Angles | LeaderStyle::Elbow) {
            continue; // angle-restricted styles only use their rays
        }
        push(rect, pts, RINGS, baseline.is_some(), out);
    }
}

/// A local maximum of the distance transform near an item (see [`item_seeds`]).
#[derive(Clone, Copy, Debug)]
pub struct NearSeed {
    /// Ranking key: clearance − 0.01 × distance (higher first).
    key: f64,
    col: usize,
    row: usize,
    p: P,
    /// Clearance (px).
    v: f64,
    /// Distance from the item's reference point.
    dd: f64,
}

/// The local maxima of the distance transform within reach of the item (`max_distance`
/// plus half its mark), best first: the input of [`free_space_seeds`], the same for
/// all variants of the item.
pub fn item_seeds(fs: &FreeSpace, item: &Item) -> Vec<NearSeed> {
    if fs.dt.is_empty() {
        return Vec::new();
    }
    let bb = item.shape.bbox();
    let reach = item.len.max_distance + bb.w().max(bb.h()) * 0.5;
    let c = item.shape.reference();
    let mut ids = Vec::new();
    fs.seed_index
        .query(&Rect::from_center(c, reach, reach), &mut ids);
    let mut seeds: Vec<NearSeed> = Vec::new();
    for id in ids {
        let (p, v, col, row) = fs.seeds[id as usize];
        let dd = p.dist(c);
        if dd <= reach {
            seeds.push(NearSeed {
                key: v - 0.01 * dd,
                col,
                row,
                p,
                v,
                dd,
            });
        }
    }
    crate::sort::sort_by(&mut seeds, |a, b| {
        crate::math::cmp_f64(b.key, a.key)
            .then(a.row.cmp(&b.row))
            .then(a.col.cmp(&b.col))
    });
    seeds
}

/// Up to 8 local maxima of the distance transform within `max_distance` of the item
/// whose clearance is at least `hh` (and farther than `hh` from the item), best first;
/// `seeds` are the item's seeds ([`item_seeds`]).
pub fn free_space_seeds(seeds: &[NearSeed], hh: f64) -> impl Iterator<Item = P> + '_ {
    seeds
        .iter()
        .filter(move |s| s.v >= hh && s.dd > hh)
        .take(8)
        .map(|s| s.p)
}

/// Control point of a quadratic leader bowed by `bow × length` to the left of `a → b`.
pub fn curve_control(a: P, b: P, bow: f64) -> P {
    let m = a.lerp(b, 0.5);
    let d = b - a;
    m + P::new(-d.y, d.x) * bow
}

/// Flattened quadratic Bézier (8 segments; straight when `bow` is 0).
pub fn curve_points(a: P, b: P, bow: f64) -> Vec<P> {
    if bow == 0.0 {
        return vec![a, b];
    }
    let c = curve_control(a, b, bow);
    (0..=8)
        .map(|k| {
            let t = k as f64 / 8.0;
            let u = 1.0 - t;
            P::new(
                u * u * a.x + 2.0 * u * t * c.x + t * t * b.x,
                u * u * a.y + 2.0 * u * t * c.y + t * t * b.y,
            )
        })
        .collect()
}

/// Distant leaders that start close together differ in direction by at least this many
/// degrees (spec §7).
pub const MIN_ANGLE: f64 = 10.0;

/// Spacing rules between the leaders of two items (spec §7).
#[derive(Clone, Copy, Debug)]
pub struct Spacing<'a> {
    /// The larger clearance of the two items (`ItemLengths::clearance`).
    pub clr: f64,
    /// Distant leaders starting closer than this (the larger font size) must diverge.
    pub near: f64,
    /// Cosine of [`MIN_ANGLE`].
    pub cos_min: f64,
    /// The space two labels keep: the larger of the two items' label gaps.
    pub gap: f64,
    /// The [`roots`] of the leaders of every item.
    pub roots: &'a [[Root; 2]],
}

impl Spacing<'_> {
    /// The roots of leader `la` of candidate `a` and leader `lb` of candidate `b`.
    fn roots_of(&self, (a, la): (&Cand, &Leader), (b, lb): (&Cand, &Leader)) -> [Root; 2] {
        [(a, la), (b, lb)].map(|(c, l)| {
            self.roots[l.member.unwrap_or(c.item) as usize][usize::from(l.member.is_some())]
        })
    }
}

/// Where a leader leads from: the reference point of its mark, and how far outside the mark
/// it starts (`leaders.anchor_gap`), unless it starts at that point.
#[derive(Clone, Copy, Debug)]
pub struct Root {
    pub at: P,
    pub gap: f64,
}

impl Root {
    /// The way from the start of leader `l` back to its mark.
    fn way_back(self, l: &Leader) -> (P, P) {
        let start = l.pts[0];
        (start, start + (self.at - start).norm() * self.gap)
    }
}

/// The roots of the leaders of item `i`: of its own ones, and of the one that the label of its
/// group has to it.
pub fn roots(model: &Model, i: usize) -> [Root; 2] {
    let gap = model.items[i].len.anchor_gap;
    [None, Some(i as u32)].map(|member| Root {
        at: model.leader_mark(i, member).1.reference(),
        gap,
    })
}

/// Whether the leaders `a` and `b` with the given roots cross: a segment of one intersects a
/// segment of the other, or passes between the other and its mark.
fn crossing(a: &Leader, b: &Leader, [ra, rb]: [Root; 2]) -> bool {
    let cuts = |l: &Leader, (p, q): (P, P)| {
        l.segments()
            .any(|(r, t)| crate::geom::seg_cross_proper(p, q, r, t))
    };
    a.segments().any(|(p, q)| {
        b.segments()
            .any(|(r, t)| crate::geom::seg_intersects(p, q, r, t))
    }) || cuts(b, ra.way_back(a))
        || cuts(a, rb.way_back(b))
}

/// Whether two leaders of different labels conflict when `avoid.leader.leaders` is hard
/// (spec §7): they cross, or come closer than `clr` anywhere except where both start, at
/// most `near` apart (leaders of neighbouring marks start close together).
pub fn leaders_conflict(a: &Leader, b: &Leader, roots: [Root; 2], clr: f64, near: f64) -> bool {
    let reach = maxf(clr, maxf(roots[0].gap, roots[1].gap));
    a.bbox().inflate(reach).touches(&b.bbox())
        && (crossing(a, b, roots)
            || clr > 0.0 && (vertex_near(a, b, clr, near) || vertex_near(b, a, clr, near)))
}

/// Whether two leaders start closer than `near` and leave in directions less than
/// [`MIN_ANGLE`] apart (`cos_min` its cosine).
pub fn leaders_parallel(a: &Leader, b: &Leader, near: f64, cos_min: f64) -> bool {
    if a.pts.len() < 2 || b.pts.len() < 2 {
        return false;
    }
    let (a0, b0) = (a.pts[0], b.pts[0]);
    if a0.dist(b0) >= near {
        return false;
    }
    let (u, v) = (a.pts[1] - a0, b.pts[1] - b0);
    let (lu, lv) = (u.len(), v.len());
    lu > crate::geom::EPS && lv > crate::geom::EPS && u.dot(v) > cos_min * lu * lv
}

/// Hard leader conflict between two candidates of different items: their leaders
/// intersect or come too close, or (both distant) start close together in nearly the
/// same direction.
pub fn cand_leaders_conflict(a: &Cand, b: &Cand, sp: Spacing) -> bool {
    let angle = a.kind == Kind::Distant && b.kind == Kind::Distant;
    let near = sp.clr * minf(a.kind.start_reach(), b.kind.start_reach());
    a.leaders.iter().any(|la| {
        b.leaders.iter().any(|lb| {
            leaders_conflict(la, lb, sp.roots_of((a, la), (b, lb)), sp.clr, near)
                || (angle && leaders_parallel(la, lb, sp.near, sp.cos_min))
        })
    })
}

/// Whether a leader of `a` crosses one of `b`, whatever the policy on crossings.
pub fn leaders_cross(a: &Cand, b: &Cand, sp: Spacing) -> bool {
    a.leaders.iter().any(|la| {
        let mut others = b.leaders.iter();
        others.any(|lb| crossing(la, lb, sp.roots_of((a, la), (b, lb))))
    })
}

/// A vertex of `a` closer than `clr` to `b`, except `a`'s start when `b` starts within
/// `near` of it (leaders of neighbouring marks start close together; if they stay close,
/// their other vertices come close too). Leaders that do not intersect are closest at a
/// vertex of one of them.
fn vertex_near(a: &Leader, b: &Leader, clr: f64, near: f64) -> bool {
    let Some(&b0) = b.pts.first() else {
        return false;
    };
    let under = a.underline.iter().flat_map(|&(u, v)| [u, v]);
    for (k, p) in a.pts.iter().copied().chain(under).enumerate() {
        let mut d = f64::INFINITY;
        for (r, t) in b.segments() {
            d = minf(d, crate::geom::dist_point_seg(p, r, t));
        }
        if d < clr - crate::geom::EPS && !(k == 0 && p.dist(b0) <= near) {
            return true;
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::candidates::label_shape;

    fn leader(pts: &[(f64, f64)]) -> Leader {
        Leader::new(
            pts.iter().map(|&(x, y)| P::new(x, y)).collect(),
            LeaderStyle::Straight,
        )
    }

    /// A leader to the origin that starts `gap` px outside its mark.
    fn root(gap: f64) -> Root {
        Root {
            at: P::new(0.0, 0.0),
            gap,
        }
    }

    fn conflict(a: &Leader, b: &Leader, clr: f64) -> bool {
        leaders_conflict(a, b, [root(0.0); 2], clr, clr)
    }

    #[test]
    fn crossing_and_near_leaders_conflict() {
        let a = leader(&[(0.0, 0.0), (100.0, 0.0)]);
        // crossing
        assert!(conflict(&a, &leader(&[(50.0, -20.0), (50.0, 20.0)]), 0.0));
        // a port 2 px from the other leader reads as a crossing (T-junction)
        let t = leader(&[(50.0, 40.0), (50.0, 2.0)]);
        assert!(conflict(&a, &t, 4.8));
        assert!(conflict(&t, &a, 4.8));
        assert!(!conflict(&a, &t, 1.5));
        // a bend near the other leader counts too
        let bend = leader(&[(30.0, 40.0), (30.0, 3.0), (-20.0, 3.0)]);
        assert!(conflict(&a, &bend, 4.8));
    }

    #[test]
    fn neighbouring_starts_may_be_close() {
        // starts 3 px apart, leaving in different directions: no conflict
        let a = leader(&[(0.0, 0.0), (0.0, -50.0)]);
        let b = leader(&[(3.0, 0.0), (40.0, -40.0)]);
        assert!(!conflict(&a, &b, 4.8));
        // parallel at 3 px: the far ends are close as well
        let c = leader(&[(3.0, 0.0), (3.0, -50.0)]);
        assert!(conflict(&a, &c, 4.8));
        // a leader passing another leader's start is no start-start approach
        let d = leader(&[(-20.0, 2.0), (20.0, 2.0)]);
        assert!(conflict(&a, &d, 4.8));
    }

    #[test]
    fn steep_leaders_of_a_column_pass_the_starts_beside_them() {
        // starts 5 px apart: at 45 degrees the first passes the second's at 3.5 px
        let a = leader(&[(0.0, 0.0), (30.0, 30.0)]);
        let b = leader(&[(0.0, 5.0), (30.0, 50.0)]);
        assert!(conflict(&a, &b, 4.8));
        let near = 4.8 * Kind::Fan.start_reach();
        assert!(!leaders_conflict(&a, &b, [root(0.0); 2], 4.8, near));
    }

    #[test]
    fn no_leader_passes_between_another_and_its_mark() {
        // dots of radius 3 at the origin and beside it: the leaders start 1.5 px outside, the
        // first one goes up and then to the right
        let a = leader(&[(0.0, -4.5), (0.0, -30.0), (40.0, -30.0)]);
        let to = |x: f64, y: f64, gap: f64| Root {
            at: P::new(x, y),
            gap,
        };
        for (y, crosses) in [(-3.5, true), (-2.5, false)] {
            let b = leader(&[(3.0, y), (-60.0, y)]);
            let rb = to(7.5, y, 1.5);
            assert_eq!(leaders_conflict(&a, &b, [root(1.5), rb], 4.8, 4.8), crosses);
            assert_eq!(leaders_conflict(&b, &a, [rb, root(1.5)], 4.8, 4.8), crosses);
        }
        // the way back leads to the mark, whatever the direction of the first segment
        let bent = leader(&[(0.0, -4.5), (30.0, -4.5), (40.0, -30.0)]);
        let b = leader(&[(3.0, -3.5), (-60.0, -3.5)]);
        assert!(leaders_conflict(
            &bent,
            &b,
            [root(1.5), to(7.5, -3.5, 1.5)],
            4.8,
            4.8
        ));
        // a leader from the reference point has no such way
        let from = leader(&[(0.0, 0.0), (0.0, -30.0)]);
        let b = leader(&[(3.0, 1.0), (-60.0, 1.0)]);
        assert!(!leaders_conflict(
            &from,
            &b,
            [root(1.5), to(7.5, 1.0, 1.5)],
            4.8,
            4.8
        ));
        // a gap wider than the clearance counts all the same
        let high = leader(&[(0.0, -13.0), (0.0, -50.0)]);
        let b = leader(&[(40.0, -4.5), (-60.0, -4.5)]);
        let rb = to(44.5, -4.5, 1.5);
        assert!(!leaders_conflict(&high, &b, [root(1.5), rb], 4.8, 4.8));
        assert!(leaders_conflict(&high, &b, [root(10.0), rb], 4.8, 4.8));
    }

    #[test]
    fn underline_ends_count_as_vertices() {
        let a = leader(&[(0.0, 0.0), (100.0, 0.0)]);
        let mut u = leader(&[(60.0, 40.0), (60.0, 10.0)]);
        u.underline = Some((P::new(60.0, 10.0), P::new(80.0, 3.0)));
        assert!(conflict(&a, &u, 4.8));
        assert!(!conflict(&a, &u, 2.5));
    }

    #[test]
    fn diverging_leaders() {
        let cos10 = la_expr::det_math::cos_deg(10.0);
        let a = leader(&[(0.0, 0.0), (100.0, 0.0)]);
        let nearly = leader(&[(0.0, 7.0), (98.0, 10.0)]);
        let apart = leader(&[(0.0, 7.0), (78.0, 60.0)]);
        assert!(leaders_parallel(&a, &nearly, 12.0, cos10));
        assert!(!leaders_parallel(&a, &apart, 12.0, cos10));
        // starts farther apart than `near`, or the rule off
        assert!(!leaders_parallel(&a, &nearly, 6.0, cos10));
        assert!(!leaders_parallel(&a, &nearly, 12.0, 1.0));
    }

    #[test]
    fn a_group_label_has_a_leader_from_each_member() {
        let at = [(180.0, 150.0), (200.0, 120.0), (220.0, 150.0)];
        let items: Vec<_> = at
            .iter()
            .map(|(x, y)| {
                serde_json::json!({
                    "anchor": {"type": "point", "x": x, "y": y, "mark": {"shape": "circle", "r": 4}},
                    "label": {"type": "text", "text": "Three"},
                    "group": "g"
                })
            })
            .collect();
        let p = serde_json::json!({
            "canvas": {"width": 400, "height": 300},
            "placement": {"models": ["distant"]},
            "leaders": {"anchor_gap": 2},
            "items": items
        });
        let r = crate::place(&p, &crate::env::BasicEnv).unwrap();
        let leaders = r["placements"][0]["leaders"].as_array().unwrap();
        assert_eq!(leaders.len(), 3);
        for (l, (x, y)) in leaders.iter().zip(at) {
            let c = |k: usize| l["points"][0][k].as_f64().unwrap();
            let d = P::new(c(0), c(1)).dist(P::new(x, y));
            assert!((d - 6.0).abs() < 1e-6, "{d}");
        }
        // passed back, the label keeps them
        let mut again = p.clone();
        again["warm_start"] = r.clone();
        let again = crate::place(&again, &crate::env::BasicEnv).unwrap();
        assert_eq!(
            again["placements"][0]["leaders"],
            r["placements"][0]["leaders"]
        );
    }

    #[test]
    fn leaders_end_on_the_shape_of_their_label() {
        use crate::model::LabelShape;
        let triangle = vec![P::new(13.0, 0.0), P::new(26.0, 26.0), P::new(0.0, 26.0)];
        let shapes = [
            ("circle", LabelShape::Circle),
            ("rounded:6", LabelShape::Rounded(6.0)),
            ("polygon", LabelShape::Polygon(triangle)),
        ];
        let mut checked = 0;
        for (name, shape) in shapes {
            for style in ["straight", "orthogonal", "elbow", "curved"] {
                for placement in [
                    serde_json::json!({"models": ["distant"]}),
                    serde_json::json!({"models": ["boundary"]}),
                    serde_json::json!({"fan": "always", "position_order": ["right"]}),
                ] {
                    let items: Vec<_> = (0..6)
                        .map(|k| {
                            serde_json::json!({
                                "anchor": {"type": "point", "x": 150, "y": 90 + 4 * k},
                                "label": {"type": "box", "width": 26, "height": 26, "padding": 0,
                                    "shape": name, "polygon": [[13, 0], [26, 26], [0, 26]]}
                            })
                        })
                        .collect();
                    let p = serde_json::json!({
                        "canvas": {"width": 300, "height": 200},
                        "placement": placement,
                        "leaders": {"style": style},
                        "items": items
                    });
                    let r = crate::place(&p, &crate::env::BasicEnv).unwrap();
                    for q in r["placements"].as_array().unwrap() {
                        let Some(port) = q["leader"]["port"].as_array() else {
                            continue;
                        };
                        let c = |v: &serde_json::Value| v.as_f64().unwrap();
                        let (x, y) = (c(&q["box"]["x"]), c(&q["box"]["y"]));
                        let s = label_shape(&Rect::new(x, y, x + 26.0, y + 26.0), &shape).unwrap();
                        let d = s.signed_distance(P::new(c(&port[0]), c(&port[1])));
                        assert!(d.abs() < 0.02, "{name} {style} {placement}: {d} px in {q}");
                        checked += 1;
                    }
                }
            }
        }
        assert!(checked > 100, "only {checked} leaders");
    }
}
