//! The places of an area's label outside the area: over its edge and beside its outline
//! (spec §6.5, ADR placement/areas). For an area that is its own mark ([`Item::bare`]).

use crate::candidates::{Cand, Kind, Side};
use crate::geom::polygon;
use crate::geom::{Rect, P};
use crate::grid::raster::MaskRaster;
use crate::grid::{GridSpec, Sat};
use crate::labels::Variant;
use crate::leaders::{keeps_to_positions, nearest_position};
use crate::math::{clampf, floor_fast, maxf, minf};
use crate::model::opts::InternalPolicy;
use crate::model::{Area, Item, Model};
use crate::obstacles::Obstacles;

/// The grid of places over an area's edge has about this many samples at most.
const SAMPLES: f64 = 4096.0;

/// The least share of a label over the edge that lies on its area.
const MIN_OWN: f64 = 0.25;

/// The largest share of its area that a label over the edge hides.
const MAX_HIDDEN: f64 = 0.5;

/// Most steps between the places along one side of an area.
const MAX_STEPS: f64 = 128.0;

/// The labels of one size outside an area.
struct Frame<'a> {
    item: &'a Item,
    area: &'a Area,
    hw: f64,
    hh: f64,
    /// The polygon's bounding box; in a window only as far as labels that touch the
    /// working extent can meet it.
    bb: Rect,
    /// Half the diagonal of the box all centers lie in: the scale of a label's distance from
    /// the pole.
    radius: f64,
}

impl<'a> Frame<'a> {
    fn new(item: &'a Item, area: &'a Area, v: &Variant, view: Option<Rect>) -> Frame<'a> {
        let (hw, hh, o) = (v.w * 0.5, v.h * 0.5, item.len.offset);
        let all = area.shape.bbox();
        let bb = match view {
            None => all,
            Some(e) => {
                let (gx, gy) = (v.w + o + 1.0, v.h + o + 1.0);
                all.intersection(&Rect::new(e.x0 - gx, e.y0 - gy, e.x1 + gx, e.y1 + gy))
            }
        };
        Frame {
            item,
            area,
            hw,
            hh,
            bb,
            radius: 0.5 * crate::math::len2d(all.w() + v.w + 2.0 * o, all.h() + v.h + 2.0 * o),
        }
    }

    fn rings(&self) -> &[Vec<P>] {
        match &self.area.shape {
            crate::geom::shape::Shape::Polygon(p) => &p.rings,
            _ => &[],
        }
    }

    fn rect(&self, c: P) -> Rect {
        Rect::from_center(c, self.hw, self.hh)
    }

    /// The distance of `c` from `p` relative to the area's size.
    fn far(&self, c: P, p: P) -> f64 {
        if self.radius > 0.0 {
            c.dist(p) / self.radius
        } else {
            0.0
        }
    }

    /// The distance of `c` from the pole relative to the area's size.
    fn off(&self, c: P) -> f64 {
        self.far(c, self.area.pole)
    }

    /// The part of the label at `c` that lies in the area (px²).
    fn own(&self, c: P) -> f64 {
        let r = self.rect(c);
        let cut: Vec<Vec<P>> = (self.rings().iter())
            .map(|ring| polygon::clip_ring(ring, &r))
            .collect();
        polygon::area(&cut, false)
    }

    /// The candidate at `c`, of which `own` px² lie in the area (0: beside it).
    fn cand(&self, vi: usize, v: &Variant, c: P, own: f64, foreign: f64) -> Option<Cand> {
        let (pos, rank) = nearest_position(self.item, c - self.area.pole)?;
        let (rank, share) = if own > 0.0 {
            (0.0, own / maxf(v.w * v.h, 1e-9))
        } else {
            (rank, 0.0)
        };
        let mut cd = Cand::new(
            self.item.index as u32,
            vi as u16,
            v.level,
            Kind::Adjacent,
            Side::Pos(pos),
            rank,
            self.rect(c),
        );
        cd.inside = maxf(1.0 - share, 0.0) + foreign + self.off(c);
        Some(cd)
    }

    /// The centers over the area's edge, the best first, with their share in other regions
    /// (spec §6.5): of the grid's samples that `foreign` accepts the one that lacks least,
    /// improved, and the best of each of the 3 × 3 cells of their bounding box.
    fn over(&self, step: f64, foreign: &dyn Fn(P) -> Option<f64>) -> Vec<(P, f64)> {
        let bb = self.bb;
        // the area's coverage, for the boxes of all samples
        let cell = maxf(
            maxf(0.5 * self.hh, 1.0),
            (bb.w() * bb.h() / (4.0 * SAMPLES)).sqrt(),
        );
        let grid = GridSpec::covering(&bb, cell);
        let mut mask = MaskRaster::new(grid);
        mask.polygon(self.rings(), false);
        let sat: Sat = mask.into_sat();
        let size = maxf(4.0 * self.hw * self.hh, 1e-9);
        let most = MAX_HIDDEN * polygon::area(self.rings(), false);
        let lack = |c: P| -> Option<f64> {
            let own = sat.covered_area(&grid, &self.rect(c));
            if own < MIN_OWN * size || own > most {
                return None;
            }
            Some(1.0 - own / size + foreign(c)? + self.off(c))
        };
        let mut pts: Vec<(P, f64)> = Vec::new();
        let mut sample = |c: P| {
            if let Some(g) = lack(c) {
                pts.push((c, g));
            }
        };
        sample(self.area.pole);
        let (x0, y0) = (bb.x0 - self.hw + step, bb.y0 - self.hh + step);
        let mut y = y0;
        while y < bb.y1 + self.hh {
            let mut x = x0;
            while x < bb.x1 + self.hw {
                sample(P::new(x, y));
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
        if pts.is_empty() {
            return Vec::new();
        }
        let mut best = 0;
        let mut sb = Rect::EMPTY;
        for (k, &(c, g)) in pts.iter().enumerate() {
            if g < pts[best].1 {
                best = k;
            }
            sb = sb.add_point(c);
        }
        let mut cells: [Option<(usize, f64)>; 9] = [None; 9];
        for (k, &(c, g)) in pts.iter().enumerate() {
            let (col, row) = (third(c.x, sb.x0, sb.x1), third(c.y, sb.y0, sb.y1));
            let mid = P::new(
                sb.x0 + (col as f64 + 0.5) / 3.0 * sb.w(),
                sb.y0 + (row as f64 + 0.5) / 3.0 * sb.h(),
            );
            let g = g - self.off(c) + self.far(c, mid);
            let q = 3 * row + col;
            if cells[q].is_none_or(|b| g < b.1) {
                cells[q] = Some((k, g));
            }
        }
        let mut rest: Vec<usize> = cells.iter().flatten().map(|b| b.0).collect();
        rest.retain(|&k| k != best);
        crate::sort::sort_by(&mut rest, |&a, &b| {
            crate::math::cmp_f64(pts[a].1, pts[b].1).then(a.cmp(&b))
        });
        let (mut c, mut g) = pts[best];
        let mut s = step * 0.5;
        while s.is_finite() && s >= 0.5 {
            for _ in 0..16 {
                let next = [(s, 0.0), (-s, 0.0), (0.0, s), (0.0, -s)]
                    .iter()
                    .map(|&(x, y)| c + P::new(x, y))
                    .find_map(|q| lack(q).filter(|&l| l < g - 1e-9).map(|l| (q, l)));
                let Some(n) = next else { break };
                (c, g) = n;
            }
            s *= 0.5;
        }
        let mut out = vec![c];
        out.extend(rest.into_iter().map(|k| pts[k].0));
        out.into_iter()
            .map(|c| (c, foreign(c).unwrap_or(0.0)))
            .collect()
    }

    /// The centers beside the outline (spec §6.5): above, below, left and right of what the
    /// area has across from the label, `offset` from it; of each side the best of each third
    /// that `foreign` accepts, by ascending lack, with their share in other regions.
    fn beside(&self, step: f64, foreign: &dyn Fn(P) -> Option<f64>) -> Vec<(P, f64)> {
        let bb = self.bb;
        let o = self.item.len.offset;
        // (in a window: the polygon cut to `bb`, which the labels that touch the working
        // extent see as the whole one)
        let whole = bb == self.area.shape.bbox();
        let cut: Vec<Vec<P>>;
        let rings = if whole {
            self.rings()
        } else {
            cut = (self.rings().iter())
                .map(|r| polygon::clip_ring(r, &bb))
                .collect();
            &cut
        };
        // (center, lack, share in other regions)
        let mut best: [Option<(P, f64, f64)>; 12] = [None; 12];
        for upright in [true, false] {
            // the places along a side: `t` is their coordinate along it
            let (lo, hi, half, across, pole) = if upright {
                let (lo, hi) = (bb.x0 - self.hw, bb.x1 + self.hw);
                (lo, hi, self.hw, self.hh, self.area.pole.x)
            } else {
                let (lo, hi) = (bb.y0 - self.hh, bb.y1 + self.hh);
                (lo, hi, self.hh, self.hw, self.area.pole.y)
            };
            let n = clampf(crate::math::ceil_fast((hi - lo) / step), 1.0, MAX_STEPS);
            let steps = (0..=n as usize).map(|k| lo + (hi - lo) * k as f64 / n);
            for t in std::iter::once(pole).chain(steps) {
                let Some((a, b)) = extent(rings, t - half - o, t + half + o, upright) else {
                    continue;
                };
                for (side, u) in [a - o - across, b + o + across].into_iter().enumerate() {
                    let c = if upright { P::new(t, u) } else { P::new(u, t) };
                    let off = self.off(c);
                    let q = if upright { 0 } else { 6 } + 3 * side + third(t, lo, hi);
                    if best[q].is_some_and(|b| off >= b.1)
                        || !keeps_to_positions(self.item, c - self.area.pole)
                    {
                        continue;
                    }
                    let Some(f) = foreign(c) else { continue };
                    if best[q].is_none_or(|b| f + off < b.1) {
                        best[q] = Some((c, f + off, f));
                    }
                }
            }
        }
        let mut out: Vec<(P, f64, f64)> = best.into_iter().flatten().collect();
        crate::sort::sort_by(&mut out, |a, b| crate::math::cmp_f64(a.1, b.1));
        out.into_iter().map(|p| (p.0, p.2)).collect()
    }
}

/// In which third of `lo`–`hi` the value `v` lies.
fn third(v: f64, lo: f64, hi: f64) -> usize {
    if hi > lo {
        clampf(floor_fast(3.0 * (v - lo) / (hi - lo)), 0.0, 2.0) as usize
    } else {
        0
    }
}

/// How far the polygon reaches up and down (`upright`; else to the left and right) between
/// `a` and `b`: the least and the largest y (x) of its edges there.
fn extent(rings: &[Vec<P>], a: f64, b: f64, upright: bool) -> Option<(f64, f64)> {
    let (mut lo, mut hi) = (f64::INFINITY, f64::NEG_INFINITY);
    let at = |p: P| if upright { (p.x, p.y) } else { (p.y, p.x) };
    for ring in rings {
        for (i, &p) in ring.iter().enumerate() {
            let q = ring[(i + 1) % ring.len()];
            let (mut p, mut q) = (at(p), at(q));
            if p.0 > q.0 {
                (p, q) = (q, p);
            }
            if q.0 < a || p.0 > b {
                continue;
            }
            let y = |t: f64| p.1 + (q.1 - p.1) * (t - p.0) / (q.0 - p.0);
            let u = if p.0 < a { y(a) } else { p.1 };
            let v = if q.0 > b { y(b) } else { q.1 };
            lo = minf(lo, minf(u, v));
            hi = maxf(hi, maxf(u, v));
        }
    }
    (lo <= hi).then_some((lo, hi))
}

/// The candidates of variant `vi` outside the area of `item`: over its edge, then beside its
/// outline, where it covers no mark that it may not, reads as the area's (spec §4.8) and, in
/// a window, touches the working extent.
pub fn places(
    model: &Model,
    obs: &Obstacles,
    item: &Item,
    vi: usize,
    v: &Variant,
    out: &mut Vec<Cand>,
) {
    let Some(area) = &item.area else { return };
    let view = model.area_view();
    let f = Frame::new(item, area, v, view);
    if f.bb.is_empty() {
        return;
    }
    let step = maxf(
        maxf(f.hh, 4.0),
        ((f.bb.w() + v.w) * (f.bb.h() + v.h) / SAMPLES).sqrt(),
    );
    let o = item.len.offset;
    let (gx, gy) = (v.w + o, v.h + o);
    let reach = Rect::new(f.bb.x0 - gx, f.bb.y0 - gy, f.bb.x1 + gx, f.bb.y1 + gy);
    let around = obs.neighbourhood(model, item.index, &reach);
    let usable = |c: P| {
        let r = f.rect(c);
        if view.is_none_or(|e| e.touches(&r)) && !obs.covers_mark(model, item.index, &r) {
            around.foreign_share(&r)
        } else {
            None
        }
    };
    if item.internal != InternalPolicy::Never {
        for (c, foreign) in f.over(step, &usable) {
            out.extend(f.cand(vi, v, c, f.own(c), foreign));
        }
    }
    for (c, foreign) in f.beside(step, &usable) {
        out.extend(f.cand(vi, v, c, 0.0, foreign));
    }
}

/// The warm-start box of an item as a place outside its area: where it lies over the area's
/// edge or at most `offset` + 1 px beside its outline.
pub fn warm(
    item: &Item,
    vi: usize,
    v: &Variant,
    rect: &Rect,
    foreign: &dyn Fn(&Rect) -> f64,
) -> Option<Cand> {
    let area = item.area.as_ref()?;
    let f = Frame::new(item, area, v, None);
    let c = rect.center();
    let own = f.own(c);
    if own > 0.0 || area.shape.dist_rect(&f.rect(c)) <= item.len.offset + 1.0 {
        f.cand(vi, v, c, own, foreign(rect))
    } else {
        None
    }
}
