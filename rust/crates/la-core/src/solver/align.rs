//! Leaders in keeping with their neighbours (spec §6.10).
//!
//! The search prices every label on its own, so the leaders of neighbours point anywhere,
//! which makes a picture look chaotic. This last pass moves the labels with leaders once
//! more, now also at the cost of what a leader and those next to it lack in common: the
//! direction, the length, and the line on which their labels begin or end.

use super::fan::{apply_unless_inverting, omitted, Plan};
use super::Solve;
use crate::boundary::slot_area;
use crate::candidates::{Cand, Kind, Leader, Side};
use crate::cost::Evaluator;
use crate::geom::{dir_of, Rect, EPS, P};
use crate::leaders::{attach_label, distant_dirs, keeps_to_positions, leader_start, ring_start};
use crate::math::{cmp_f64, maxf, minf};
use crate::model::opts::{LeaderStyle, Omission, Port};

/// A leader is compared with those of the nearest anchors within a reach in em.
const NEIGHBOURS: usize = 3;
const REACH_EM: f64 = 10.0;
/// Costs against each of them: of a direction 60° or more apart, of a length more than
/// twice or less than half as long, and of a label edge on another line.
const TURN: f64 = 1.5;
const LENGTH: f64 = 0.75;
const LINE: f64 = 0.75;
/// The places tried for a label: this many directions (`straight` leaders), and steps from
/// the least to the largest distance.
const DIRECTIONS: usize = 32;
const STEPS: usize = 8;
/// Rounds over the labels; after the first, over those with a neighbour that moved.
const ROUNDS: usize = 3;

/// A leader as its neighbours see it: direction, length, and the label edge it ends on, left
/// (`true`) or right, with its x (none for the middle of a top or bottom edge); on a round
/// label, the edge of the half it ends on.
#[derive(Clone, Copy)]
struct Ray {
    dir: P,
    len: f64,
    edge: Option<(bool, f64)>,
}

impl Ray {
    fn of(l: &Leader, r: &Rect) -> Ray {
        Ray::new(l.pts[0], l.port, l.len, r)
    }

    /// Of a leader of length `len` from `start` to `port` at the label `r`.
    fn new(start: P, port: P, len: f64, r: &Rect) -> Ray {
        let (x, m) = (port.x, r.center().x);
        let round = r.inflate(-EPS).contains_point(port);
        let edge = if (x - r.x0).abs() <= EPS || (round && x < m - EPS) {
            Some((true, r.x0))
        } else if (x - r.x1).abs() <= EPS || (round && x > m + EPS) {
            Some((false, r.x1))
        } else {
            None
        };
        Ray {
            dir: (port - start).norm(),
            len,
            edge,
        }
    }

    /// What this leader and a neighbour's lack in common.
    fn disorder(&self, o: &Ray, em: f64) -> f64 {
        let turn = minf(2.0 * (1.0 - self.dir.dot(o.dir)), 1.0);
        let q = (self.len - o.len) / (self.len + o.len);
        let aligned = match (self.edge, o.edge) {
            (Some(a), Some(b)) => a.0 == b.0 && (a.1 - b.1).abs() <= 0.05 * em,
            _ => false,
        };
        TURN * turn + LENGTH * minf(8.0 * q * q, 1.0) + if aligned { 0.0 } else { LINE }
    }
}

pub fn align_pass(s: &mut Solve) {
    let model = s.model;
    let dirs: Vec<P> = match model.leaders.style {
        LeaderStyle::Straight => (0..DIRECTIONS)
            .map(|k| dir_of(360.0 * k as f64 / DIRECTIONS as f64))
            .collect(),
        LeaderStyle::Angles => distant_dirs(model).into_iter().map(|d| d.1).collect(),
        _ => return,
    };
    if model.leaders.port == Port::Baseline
        || model.omission == Omission::Prefix
        || s.cancelled
        || s.time_guard_hit
    {
        return;
    }
    let Some(area) = slot_area(model, s.obs) else {
        return;
    };
    let items = &model.items;
    let n = items.len();
    let mut rays: Vec<Option<Ray>> = (0..n)
        .map(|i| {
            let c = &s.cands[s.state.placed[i]? as usize];
            let plain = c.kind == Kind::Distant && c.leaders.len() == 1 && c.turn.is_none();
            (plain && s.pri.set_of[i].is_none() && !items[i].extended())
                .then(|| Ray::of(&c.leaders[0], &c.rect))
        })
        .collect();
    let compared = neighbours(s, &rays);
    let order: Vec<usize> = (s.pri.order.iter().copied())
        .filter(|&i| !compared[i].is_empty())
        .collect();
    let mut ev = Evaluator::new(model, s.obs, s.env);
    // (the pass moves labels, so the same items stay without one)
    let mut omitted = omitted(s);
    let mut open = vec![true; n];
    for _ in 0..ROUNDS {
        for &i in &order {
            if !std::mem::take(&mut open[i]) {
                continue;
            }
            if s.poll_cancel() {
                return;
            }
            let near: Vec<Ray> = compared[i].iter().filter_map(|&j| rays[j]).collect();
            let Some(c) = better_place(s, &mut ev, i, &near, &dirs, &area) else {
                continue;
            };
            let ray = Ray::of(&c.leaders[0], &c.rect);
            let plan = Plan {
                cands: vec![(i, c)],
                added: Vec::new(),
                cost: 0.0,
            };
            if apply_unless_inverting(s, plan, &mut omitted) {
                rays[i] = Some(ray);
                for &j in &compared[i] {
                    open[j] = true;
                }
            }
        }
    }
}

/// The items each item with a leader is compared with: its nearest ones, and those it is
/// one of the nearest of.
fn neighbours(s: &Solve, rays: &[Option<Ray>]) -> Vec<Vec<usize>> {
    let items = &s.model.items;
    let at = |i: usize| items[i].anchor;
    let mut led: Vec<usize> = (0..items.len()).filter(|&i| rays[i].is_some()).collect();
    crate::sort::sort_by(&mut led, |&a, &b| cmp_f64(at(a).y, at(b).y).then(a.cmp(&b)));
    let mut out = vec![Vec::new(); items.len()];
    for &i in &led {
        let reach = REACH_EM * items[i].em();
        let from = led.partition_point(|&j| at(j).y < at(i).y - reach);
        let mut near: Vec<(f64, usize)> = led[from..]
            .iter()
            .take_while(|&&j| at(j).y <= at(i).y + reach)
            .map(|&j| (at(i).dist(at(j)), j))
            .filter(|&(d, j)| j != i && d <= reach)
            .collect();
        crate::sort::sort_by(&mut near, |a, b| cmp_f64(a.0, b.0).then(a.1.cmp(&b.1)));
        for &(_, j) in near.iter().take(NEIGHBOURS) {
            for (a, b) in [(i, j), (j, i)] {
                if !out[a].contains(&b) {
                    out[a].push(b);
                }
            }
        }
    }
    out
}

/// The place that lowers the cost of item `i` most, its disorder with the leaders `near` it
/// included: in each direction at evenly spaced distances, and where the edge of its label
/// comes to stand on a neighbour's line.
fn better_place<'a>(
    s: &mut Solve<'a>,
    ev: &mut Evaluator<'a>,
    i: usize,
    near: &[Ray],
    dirs: &[P],
    area: &Rect,
) -> Option<Cand> {
    let model = s.model;
    let (item, w) = (&model.items[i], &model.weights);
    let (em, len) = (item.em(), &item.len);
    let id = s.state.placed[i]?;
    let old = s.cands[id as usize].cost + s.dynamic_cost(i, id);
    let was = &s.cands[id as usize];
    let ray = Ray::of(&was.leaders[0], &was.rect);
    let disorder = |r: &Ray| near.iter().map(|o| r.disorder(o, em)).sum::<f64>();
    let v = &s.variants[i][was.variant as usize];
    let (variant, level) = (was.variant, was.level);
    // no farther than distant labels go, or than this one is
    let least = len.min_distance;
    let most = minf(maxf(len.max_distance, ray.len), len.leader_max);
    let mut limit = old + disorder(&ray) - 1e-6;
    // what every place tried here costs besides its leader: its position and its variant
    let fixed = maxf(w.position + w.shape * v.penalty, 0.0) - 1e-9;
    let mut best = None;
    let p = item.shape.reference();
    for &u in dirs {
        if !keeps_to_positions(item, u) {
            continue;
        }
        let start = leader_start(model, item, p + u);
        let from = ring_start(model, item, u);
        let steps = (0..=STEPS).map(|k| least + (most - least) * k as f64 / STEPS as f64);
        // (a leader ends inside the edges of the box of a round label)
        let (r, _) = attach_label(P::new(0.0, 0.0), u, v, model.leaders.port);
        let lines = near.iter().filter_map(|o| match o.edge {
            Some((left, x)) if left == (u.x > 0.0) => {
                let edge = if left { r.x0 } else { r.x1 };
                Some((x - edge - from.x) / u.x)
            }
            _ => None,
        });
        for run in steps.chain(lines) {
            if !(run > 0.0 && run >= least && run >= len.leader_min && run <= most + 1e-9) {
                continue;
            }
            let (rect, port) = attach_label(from + u * run, u, v, model.leaders.port);
            // the least the label costs there, whatever is around, without the disorder and
            // with it
            let length = start.dist(port);
            let lead = w.leader + w.leader_length * length / em;
            if length > len.leader_max + 1e-9
                || lead >= limit
                || lead + fixed >= limit
                || !area.contains_rect(&rect)
            {
                continue;
            }
            let extra = disorder(&Ray::new(start, port, length, &rect));
            if lead + extra >= limit || lead + fixed + extra >= limit {
                continue;
            }
            if s.state.box_taken(i, &rect, &s.cands, &s.obs.dynamic) {
                continue;
            }
            let mut c = Cand::new(
                i as u32,
                variant,
                level,
                Kind::Distant,
                Side::Distant,
                8.0,
                rect,
            );
            c.leaders = vec![Leader::new(vec![start, port], model.leaders.style)];
            c.set_variant_shape(v);
            if !s.state.is_free(&c, &s.cands, s.obs, i) {
                continue;
            }
            ev.eval_usable(&mut c, v);
            if !c.feasible || c.cost + extra >= limit {
                continue;
            }
            let soft = s.state.dynamic_cost(&c, &s.cands, s.obs, i) + s.state.cover_cost(&c);
            if c.cost + soft + extra < limit {
                limit = c.cost + soft + extra;
                best = Some(c);
            }
        }
    }
    best
}
