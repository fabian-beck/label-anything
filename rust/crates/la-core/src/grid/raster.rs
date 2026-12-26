//! Own vector rasterizer (spec §4.2): 4 × 4 supersampling per cell into sample bit masks,
//! union by OR, plus conservative "touch" marking along boundaries.
//!
//! Sample `(sx, sy)` of cell `(col, row)` sits at
//! `(ox + (4·col + sx + 0.5)·c/4, oy + (4·row + sy + 0.5)·c/4)` and maps to bit `4·sy + sx`.
//! Bit 16 marks a cell touched by geometry.

use super::{quantize, GridSpec, Sat};
use crate::geom::{shape::Shape, P};
use crate::math::{maxf, minf};

const TOUCH: u32 = 1 << 16;

/// [`MaskRaster::touch_segment`] clips segments to the grid grown by this many cells.
pub const TOUCH_MARGIN: f64 = 2.0;

/// Clip the segment `(c0, o0)–(c1, o1)` to the slab `lo <= c <= hi` of its first
/// coordinate; false when it lies outside. A clipped endpoint gets `c` exactly on the
/// bound and `o` interpolated from the unclipped endpoints, so precision is not lost for
/// endpoints far away (unlike clipping by a line parameter). Endpoints inside the slab
/// are left unchanged.
fn clip_slab(c0: &mut f64, o0: &mut f64, c1: &mut f64, o1: &mut f64, lo: f64, hi: f64) -> bool {
    let (a0, b0, a1, b1) = (*c0, *o0, *c1, *o1);
    if (a0 < lo && a1 < lo) || (a0 > hi && a1 > hi) {
        return false;
    }
    if a0 < lo {
        *o0 = b0 + (b1 - b0) * ((lo - a0) / (a1 - a0));
        *c0 = lo;
    } else if a0 > hi {
        *o0 = b0 + (b1 - b0) * ((hi - a0) / (a1 - a0));
        *c0 = hi;
    }
    if a1 < lo {
        *o1 = b1 + (b0 - b1) * ((lo - a1) / (a0 - a1));
        *c1 = lo;
    } else if a1 > hi {
        *o1 = b1 + (b0 - b1) * ((hi - a1) / (a0 - a1));
        *c1 = hi;
    }
    true
}

/// How near to the centre of a sample an edge of a slanted capsule may come where it is
/// stepped from row to row ([`MaskRaster::capsule`]), in samples and as a part of the
/// largest number that the sums and the divisions of the general way work with. Their
/// rounding is some 1e-15 of that number.
const STEADY_TOL: f64 = 1e-10;

/// The x range `(lo, hi)` of the capsule of half-width `hw` around `ab` at the height `y`
/// (`h2`: `hw²`, `u`: the direction of `ab`, `l`: its length); `hi <= lo` where it has none.
#[inline]
fn capsule_row(a: P, b: P, hw: f64, h2: f64, u: Option<P>, l: f64, y: f64) -> (f64, f64) {
    let mut lo = f64::INFINITY;
    let mut hi = f64::NEG_INFINITY;
    // end discs
    for e in [a, b] {
        let dy = y - e.y;
        let q = h2 - dy * dy;
        if q >= 0.0 {
            let s = q.sqrt();
            lo = min(lo, e.x - s);
            hi = max(hi, e.x + s);
        }
    }
    // the band |cross(p - a, u)| <= hw, 0 <= dot(p - a, u) <= l
    if let Some(u) = u {
        // p = (x, y): cross = (x-ax)*uy - (y-ay)*ux ; dot = (x-ax)*ux + (y-ay)*uy
        let ry = y - a.y;
        let mut xlo = f64::NEG_INFINITY;
        let mut xhi = f64::INFINITY;
        // |t*uy - ry*ux| <= hw with t = x - ax
        let across = ry * u.x;
        if u.y != 0.0 {
            let (t1, t2) = ((-hw + across) / u.y, (hw + across) / u.y);
            (xlo, xhi) = (min(t1, t2), max(t1, t2));
        } else if across.abs() > hw {
            xlo = 1.0;
            xhi = 0.0;
        }
        // 0 <= t*ux + ry*uy <= l
        let along = ry * u.y;
        if u.x != 0.0 {
            let (t1, t2) = ((0.0 - along) / u.x, (l - along) / u.x);
            xlo = max(xlo, min(t1, t2));
            xhi = min(xhi, max(t1, t2));
        } else if along < 0.0 || along > l {
            xlo = 1.0;
            xhi = 0.0;
        }
        if xhi >= xlo {
            lo = min(lo, xlo + a.x);
            hi = max(hi, xhi + a.x);
        }
    }
    (lo, hi)
}

/// [`minf`] and [`maxf`] of numbers (no NaN).
#[inline(always)]
fn min(a: f64, b: f64) -> f64 {
    if b < a {
        b
    } else {
        a
    }
}
#[inline(always)]
fn max(a: f64, b: f64) -> f64 {
    if b > a {
        b
    } else {
        a
    }
}

/// Accumulates the union of primitives of one class.
pub struct MaskRaster {
    pub spec: GridSpec,
    mask: Vec<u32>,
    /// Sample spacing in px.
    step: f64,
    /// The edges of a polygon, those that meet a row of samples, and where they do.
    edges: Vec<Edge>,
    active: Vec<usize>,
    xs: Vec<(f64, i32)>,
}

/// A polygon edge (see [`MaskRaster::polygon`]).
struct Edge {
    ymin: f64,
    ymax: f64,
    x_at_ymin: f64,
    slope: f64,
    dir: i32,
}

impl MaskRaster {
    pub fn new(spec: GridSpec) -> MaskRaster {
        MaskRaster {
            spec,
            mask: vec![0; spec.cells()],
            step: spec.cell / 4.0,
            edges: Vec::new(),
            active: Vec::new(),
            xs: Vec::new(),
        }
    }

    #[inline]
    fn sample_rows(&self) -> usize {
        self.spec.rows * 4
    }
    #[inline]
    fn sample_cols(&self) -> usize {
        self.spec.cols * 4
    }

    /// y of sample row `j`.
    #[inline]
    fn sample_y(&self, j: usize) -> f64 {
        self.spec.oy + (j as f64 + 0.5) * self.step
    }

    /// Range of sample rows whose y lies in `[y0, y1]`.
    fn sample_row_range(&self, y0: f64, y1: f64) -> (usize, usize) {
        let a = crate::math::ceil_fast((y0 - self.spec.oy) / self.step - 0.5);
        let b = crate::math::floor_fast((y1 - self.spec.oy) / self.step - 0.5);
        let n = self.sample_rows() as f64;
        let a = if a < 0.0 { 0.0 } else { a };
        let b = if b > n - 1.0 { n - 1.0 } else { b };
        if b < a {
            (1, 0)
        } else {
            (a as usize, b as usize)
        }
    }

    /// The samples of a row with x in `[xa, xb)`: the first, and the one after the last.
    #[inline]
    fn span_samples(&self, xa: f64, xb: f64) -> Option<(usize, usize)> {
        if xb <= xa {
            return None;
        }
        let sc = self.sample_cols() as f64;
        let mut k0 = crate::math::ceil_fast((xa - self.spec.ox) / self.step - 0.5);
        let mut k1 = crate::math::ceil_fast((xb - self.spec.ox) / self.step - 0.5); // exclusive
        if k0 < 0.0 {
            k0 = 0.0;
        }
        if k1 > sc {
            k1 = sc;
        }
        if k1 <= k0 {
            return None;
        }
        let (k0, k1) = (k0 as usize, k1 as usize);
        (k1 > k0).then_some((k0, k1))
    }

    /// Set the samples `k0..k1` of row `j` (`k0 < k1`).
    #[inline]
    fn fill(&mut self, j: usize, k0: usize, k1: usize) {
        let shift = 4 * (j % 4) as u32;
        let base = (j / 4) * self.spec.cols;
        // the bits from sample k0 on in the first cell, the bits up to sample k1 − 1 in the
        // last one, and all four in the cells between
        let (c0, c1) = (k0 / 4, (k1 - 1) / 4);
        let first = (0xF << (k0 % 4)) & 0xF;
        let last = 0xF >> (3 - (k1 - 1) % 4);
        if c0 == c1 {
            self.mask[base + c0] |= (first & last) << shift;
        } else {
            self.mask[base + c0] |= first << shift;
            for m in &mut self.mask[base + c0 + 1..base + c1] {
                *m |= 0xF << shift;
            }
            self.mask[base + c1] |= last << shift;
        }
    }

    /// Set the samples of row `j` with x in `[xa, xb)`.
    #[inline]
    fn span(&mut self, j: usize, xa: f64, xb: f64) {
        if let Some((k0, k1)) = self.span_samples(xa, xb) {
            self.fill(j, k0, k1);
        }
    }

    /// [`MaskRaster::span`] for a range given in samples, `(x - ox) / step - 0.5` of its
    /// two ends, that are known to `tol`. `false`, and nothing is set, where an end comes
    /// that near to the centre of a sample: which side of it the end is on is not known.
    #[inline]
    fn span_at(&mut self, j: usize, sa: f64, sb: f64, tol: f64) -> bool {
        let sc = self.sample_cols() as f64;
        let mut k0 = crate::math::ceil_fast(sa);
        let mut k1 = crate::math::ceil_fast(sb); // exclusive
        let clear = |k: f64, s: f64| k - s > tol && k - s < 1.0 - tol;
        if !(clear(k0, sa) && clear(k1, sb)) {
            return false;
        }
        if k0 < 0.0 {
            k0 = 0.0;
        }
        if k1 > sc {
            k1 = sc;
        }
        if k1 > k0 {
            self.fill(j, k0 as usize, k1 as usize);
        }
        true
    }

    /// Mark the cell containing `p` as touched.
    #[inline]
    fn touch_point(&mut self, p: P) {
        let (u, v) = self.spec.to_cell(p);
        if u >= 0.0 && v >= 0.0 && u < self.spec.cols as f64 && v < self.spec.rows as f64 {
            let i = v as usize * self.spec.cols + u as usize;
            self.mask[i] |= TOUCH;
        }
    }

    /// Mark all cells crossed by segment `ab` (supercover DDA).
    ///
    /// The walk visits every cell between the endpoints, so the parts of the segment more
    /// than [`TOUCH_MARGIN`] cells outside the grid are clipped off first (otherwise
    /// geometry far outside the grid would take unbounded time and overflow the cell
    /// coordinates). Segments with a non-finite endpoint touch nothing.
    pub fn touch_segment(&mut self, a: P, b: P) {
        let (mut u0, mut v0) = self.spec.to_cell(a);
        let (mut u1, mut v1) = self.spec.to_cell(b);
        if !(u0.is_finite() && v0.is_finite() && u1.is_finite() && v1.is_finite()) {
            return;
        }
        let lo = -TOUCH_MARGIN;
        let hx = self.spec.cols as f64 + TOUCH_MARGIN;
        let hy = self.spec.rows as f64 + TOUCH_MARGIN;
        if !clip_slab(&mut u0, &mut v0, &mut u1, &mut v1, lo, hx)
            || !clip_slab(&mut v0, &mut u0, &mut v1, &mut u1, lo, hy)
        {
            return;
        }
        let cols = self.spec.cols as i64;
        let rows = self.spec.rows as i64;
        let mut cx = crate::math::floor_fast(u0) as i64;
        let mut cy = crate::math::floor_fast(v0) as i64;
        let ex = crate::math::floor_fast(u1) as i64;
        let ey = crate::math::floor_fast(v1) as i64;
        let mut touch = |cx: i64, cy: i64| {
            if cx >= 0 && cy >= 0 && cx < cols && cy < rows {
                self.mask[cy as usize * self.spec.cols + cx as usize] |= TOUCH;
            }
        };
        // (most edges of small marks stay in one cell)
        if cx == ex && cy == ey {
            return touch(cx, cy);
        }
        let dx = u1 - u0;
        let dy = v1 - v0;
        let stepx: i64 = if dx > 0.0 {
            1
        } else if dx < 0.0 {
            -1
        } else {
            0
        };
        let stepy: i64 = if dy > 0.0 {
            1
        } else if dy < 0.0 {
            -1
        } else {
            0
        };
        let tdx = if dx != 0.0 {
            (1.0 / dx).abs()
        } else {
            f64::INFINITY
        };
        let tdy = if dy != 0.0 {
            (1.0 / dy).abs()
        } else {
            f64::INFINITY
        };
        let mut tmx = if dx > 0.0 {
            ((cx + 1) as f64 - u0) / dx
        } else if dx < 0.0 {
            (u0 - cx as f64) / -dx
        } else {
            f64::INFINITY
        };
        let mut tmy = if dy > 0.0 {
            ((cy + 1) as f64 - v0) / dy
        } else if dy < 0.0 {
            (v0 - cy as f64) / -dy
        } else {
            f64::INFINITY
        };
        let max_steps = (ex - cx).abs() + (ey - cy).abs() + 2;
        for _ in 0..=max_steps {
            touch(cx, cy);
            if cx == ex && cy == ey {
                break;
            }
            if tmx < tmy {
                tmx += tdx;
                cx += stepx;
            } else {
                tmy += tdy;
                cy += stepy;
            }
        }
    }

    /// Disc of radius `r` centered at `c`.
    pub fn disc(&mut self, c: P, r: f64) {
        self.touch_point(c);
        if r <= 0.0 {
            return;
        }
        let (j0, j1) = self.sample_row_range(c.y - r, c.y + r);
        let r2 = r * r;
        let mut j = j0;
        while j <= j1 {
            let dy = self.sample_y(j) - c.y;
            let h2 = r2 - dy * dy;
            if h2 >= 0.0 {
                let h = h2.sqrt();
                self.span(j, c.x - h, c.x + h);
            }
            j += 1;
        }
    }

    /// Axis-aligned rectangle.
    pub fn rect(&mut self, x0: f64, y0: f64, x1: f64, y1: f64) {
        self.touch_point(P::new((x0 + x1) * 0.5, (y0 + y1) * 0.5));
        self.touch_segment(P::new(x0, y0), P::new(x1, y0));
        self.touch_segment(P::new(x1, y0), P::new(x1, y1));
        self.touch_segment(P::new(x1, y1), P::new(x0, y1));
        self.touch_segment(P::new(x0, y1), P::new(x0, y0));
        let (j0, j1) = self.sample_row_range(y0, y1);
        // (the same samples in every row)
        let Some((k0, k1)) = self.span_samples(x0, x1) else {
            return;
        };
        let mut j = j0;
        while j <= j1 {
            let y = self.sample_y(j);
            if y >= y0 && y < y1 {
                self.fill(j, k0, k1);
            }
            j += 1;
        }
    }

    /// Capsule: all points within `hw` of segment `ab` (a stroked line segment).
    pub fn capsule(&mut self, a: P, b: P, hw: f64) {
        self.touch_segment(a, b);
        if hw <= 0.0 {
            return;
        }
        let y0 = minf(a.y, b.y) - hw;
        let y1 = maxf(a.y, b.y) + hw;
        let (j0, j1) = self.sample_row_range(y0, y1);
        let d = b - a;
        let l = d.len();
        let h2 = hw * hw;
        // its direction, unless it is a disc
        let u = (l > 0.0).then(|| P::new(d.x / l, d.y / l));
        // a vertical capsule, as the lines of a grid: between its ends every row has the
        // samples within `hw` of its x, as `capsule_row` finds them (the end discs reach no
        // farther, given that the root of `h2` is `hw`)
        let upright = match u {
            Some(u) if u.x == 0.0 && (u.y == 1.0 || u.y == -1.0) && h2.sqrt() == hw => {
                let (lo, hi) = (a.x - hw, a.x + hw);
                Some((u.y, (hi > lo).then(|| self.span_samples(lo, hi)).flatten()))
            }
            _ => None,
        };
        // a slanted capsule: in the rows between those that its end discs reach, its two
        // edges are `half` beside the middle line, which moves by `run` samples a row.
        // Where the edges are in samples, in row 0: what `capsule_row` and `span` divide
        // by for every row is divided once (the rows next to the discs go their way too).
        // The sums round differently from the divisions, by far less than `tol`: a row with
        // an edge that near to the centre of a sample goes the general way, so that the
        // samples are the same either way (lines at whole coordinates have such rows)
        let steady = match u {
            Some(u) if u.x != 0.0 && u.y != 0.0 => {
                let (ja, jb) = self.sample_row_range(minf(a.y, b.y) + hw, maxf(a.y, b.y) - hw);
                (jb > ja + 1).then(|| {
                    let run = u.x / u.y;
                    let half = hw / u.y.abs() / self.step;
                    let y0 = self.sample_y(0);
                    let mid = (a.x - self.spec.ox + (y0 - a.y) * run) / self.step;
                    let large = (a.x.abs() + b.x.abs() + self.spec.ox.abs()) / self.step
                        + ((a.y.abs() + b.y.abs() + y0.abs()) / self.step + jb as f64) * run.abs()
                        + half;
                    let tol = STEADY_TOL * (1.0 + large);
                    (ja + 1, jb - 1, run, mid - 0.5 - half, mid - 0.5 + half, tol)
                })
            }
            _ => None,
        };
        let mut j = j0;
        while j <= j1 {
            if let Some((ja, jb, run, lo, hi, tol)) = steady {
                if j >= ja && j <= jb {
                    let by = j as f64 * run;
                    if self.span_at(j, lo + by, hi + by, tol) {
                        j += 1;
                        continue;
                    }
                }
            }
            let y = self.sample_y(j);
            if let Some((uy, samples)) = upright {
                let along = (y - a.y) * uy;
                if !(along < 0.0 || along > l) {
                    if let Some((k0, k1)) = samples {
                        self.fill(j, k0, k1);
                    }
                    j += 1;
                    continue;
                }
            }
            let (lo, hi) = capsule_row(a, b, hw, h2, u, l, y);
            if hi > lo {
                self.span(j, lo, hi);
            }
            j += 1;
        }
    }

    /// Polygon fill (multi-ring, non-zero or even-odd) with an active edge list.
    pub fn polygon(&mut self, rings: &[Vec<P>], even_odd: bool) {
        // (their buffers serve one polygon after the other)
        let mut edges = std::mem::take(&mut self.edges);
        let mut active = std::mem::take(&mut self.active);
        let mut xs = std::mem::take(&mut self.xs);
        edges.clear();
        active.clear();
        let mut ylo = f64::INFINITY;
        let mut yhi = f64::NEG_INFINITY;
        for ring in rings {
            let n = ring.len();
            if n < 2 {
                if let Some(&p) = ring.first() {
                    self.touch_point(p);
                }
                continue;
            }
            for i in 0..n {
                let a = ring[i];
                let b = ring[(i + 1) % n];
                self.touch_segment(a, b);
                if a.y == b.y {
                    continue;
                }
                let (top, bot, dir) = if a.y < b.y { (a, b, 1) } else { (b, a, -1) };
                ylo = minf(ylo, top.y);
                yhi = maxf(yhi, bot.y);
                edges.push(Edge {
                    ymin: top.y,
                    ymax: bot.y,
                    x_at_ymin: top.x,
                    slope: (bot.x - top.x) / (bot.y - top.y),
                    dir,
                });
            }
        }
        crate::sort::sort_by(&mut edges, |p, q| crate::math::cmp_f64(p.ymin, q.ymin));
        let (j0, j1) = self.sample_row_range(ylo, yhi);
        let mut next = 0usize;
        let mut j = j0;
        while j <= j1 {
            let y = self.sample_y(j);
            while next < edges.len() && edges[next].ymin <= y {
                active.push(next);
                next += 1;
            }
            active.retain(|&e| edges[e].ymax > y);
            xs.clear();
            for &e in &active {
                let ed = &edges[e];
                if ed.ymin <= y && y < ed.ymax {
                    xs.push((ed.x_at_ymin + (y - ed.ymin) * ed.slope, ed.dir));
                }
            }
            crate::sort::sort_by(&mut xs, |p, q| {
                crate::math::cmp_f64(p.0, q.0).then(p.1.cmp(&q.1))
            });
            if even_odd {
                let mut k = 0;
                while k + 1 < xs.len() {
                    self.span(j, xs[k].0, xs[k + 1].0);
                    k += 2;
                }
            } else {
                let mut w = 0;
                let mut start = 0.0;
                for &(x, d) in &xs {
                    let before = w;
                    w += d;
                    if before == 0 && w != 0 {
                        start = x;
                    } else if before != 0 && w == 0 {
                        self.span(j, start, x);
                    }
                }
            }
            j += 1;
        }
        (self.edges, self.active, self.xs) = (edges, active, xs);
    }

    /// Rasterize a mark shape (its true geometry; curved shapes via their outline).
    pub fn shape(&mut self, s: &Shape) {
        match s {
            Shape::Circle { c, r } => self.disc(*c, *r),
            Shape::Polygon(p) => self.polygon(&p.rings, p.even_odd),
            _ => {
                let o = s.outline();
                self.polygon(&[o], false);
            }
        }
    }

    /// Adds everything rasterized into `o` (a raster of the same grid).
    pub fn or_from(&mut self, o: &MaskRaster) {
        debug_assert_eq!(self.mask.len(), o.mask.len());
        for (a, b) in self.mask.iter_mut().zip(&o.mask) {
            *a |= b;
        }
    }

    /// Final `u8` coverage (0..255; touched cells without samples get 1).
    pub fn into_coverage(self) -> Vec<u8> {
        let of = sample_coverage();
        let mut cov = vec![0u8; self.mask.len()];
        for (c, &m) in cov.iter_mut().zip(&self.mask) {
            *c = cell_coverage(m, &of);
        }
        cov
    }

    /// The summed-area table of the final coverage ([`Sat::from_coverage`] of
    /// [`MaskRaster::into_coverage`], without the coverage in between).
    pub fn into_sat(self) -> Sat {
        let of = sample_coverage();
        Sat::of_cells(self.spec.cols, self.spec.rows, &self.mask, |m| {
            cell_coverage(m, &of)
        })
    }
}

/// The coverage of a cell with 0..=16 samples set.
fn sample_coverage() -> [u8; 17] {
    let mut of = [0u8; 17];
    for (s, q) in of.iter_mut().enumerate().skip(1) {
        *q = quantize(s as f64 / 16.0);
    }
    of
}

/// The coverage of a cell with mask `m` (`of`: [`sample_coverage`]).
#[inline]
fn cell_coverage(m: u32, of: &[u8; 17]) -> u8 {
    if m == 0 {
        return 0;
    }
    match (m & 0xFFFF).count_ones() {
        // a touched cell without samples
        0 => 1,
        s => of[s as usize],
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn g(cols: usize, rows: usize, cell: f64) -> GridSpec {
        GridSpec {
            ox: 0.0,
            oy: 0.0,
            cell,
            cols,
            rows,
        }
    }

    fn total(cov: &[u8]) -> f64 {
        cov.iter().map(|&v| v as f64 / 255.0).sum()
    }

    #[test]
    fn rect_coverage_exact_on_cells() {
        let mut m = MaskRaster::new(g(10, 10, 2.0));
        m.rect(2.0, 2.0, 6.0, 4.0);
        let cov = m.into_coverage();
        assert_eq!(cov[11], 255);
        assert_eq!(cov[12], 255);
        assert_eq!(cov[10], 0);
        // area 8 px² = 2 cells
        assert!((total(&cov) - 2.0).abs() < 0.05, "{}", total(&cov));
    }

    #[test]
    fn disc_area_close() {
        let mut m = MaskRaster::new(g(40, 40, 1.0));
        m.disc(P::new(20.0, 20.0), 10.0);
        let cov = m.into_coverage();
        let a = total(&cov);
        let exact = std::f64::consts::PI * 100.0;
        assert!((a - exact).abs() / exact < 0.03, "{a} vs {exact}");
    }

    #[test]
    fn thin_line_is_touched() {
        let mut m = MaskRaster::new(g(10, 10, 4.0));
        m.capsule(P::new(0.5, 13.0), P::new(39.0, 13.3), 0.01);
        let cov = m.into_coverage();
        for c in 0..10 {
            assert!(cov[3 * 10 + c] >= 1, "col {c}");
        }
    }

    #[test]
    fn capsule_area() {
        let mut m = MaskRaster::new(g(60, 60, 1.0));
        m.capsule(P::new(10.0, 10.0), P::new(50.0, 40.0), 3.0);
        let a = total(&m.into_coverage());
        let exact = 50.0 * 6.0 + std::f64::consts::PI * 9.0;
        assert!((a - exact).abs() / exact < 0.05, "{a} vs {exact}");
    }

    /// The capsule around `ab` with every row the general way.
    fn plain_capsule(spec: GridSpec, a: P, b: P, hw: f64) -> MaskRaster {
        let mut plain = MaskRaster::new(spec);
        plain.touch_segment(a, b);
        let (j0, j1) = plain.sample_row_range(a.y.min(b.y) - hw, a.y.max(b.y) + hw);
        let (d, h2) = (b - a, hw * hw);
        let l = d.len();
        let u = (l > 0.0).then(|| P::new(d.x / l, d.y / l));
        let mut j = j0;
        while j <= j1 {
            let (lo, hi) = capsule_row(a, b, hw, h2, u, l, plain.sample_y(j));
            if hi > lo {
                plain.span(j, lo, hi);
            }
            j += 1;
        }
        plain
    }

    /// Numbers in `[0, 1)`, the same in every run.
    fn numbers() -> impl FnMut() -> f64 {
        let mut seed = 0x2545_f491_4f6c_dd1d_u64;
        move || {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            (seed >> 11) as f64 / (1u64 << 53) as f64
        }
    }

    /// A vertical capsule takes a shortcut between its ends: it sets the samples that the
    /// rows of any capsule get.
    #[test]
    fn vertical_capsule_as_any_other() {
        let grids = [g(40, 50, 1.0), g(37, 41, 2.25), g(64, 64, 0.5)];
        let mut next = numbers();
        for k in 0..600 {
            let spec = grids[k % grids.len()];
            let (w, h) = (spec.cols as f64 * spec.cell, spec.rows as f64 * spec.cell);
            // on and off the grid, either way up, thin and thick, some on sample centres
            let mut x = (next() * 1.4 - 0.2) * w;
            let (mut ya, mut yb) = ((next() * 1.4 - 0.2) * h, (next() * 1.4 - 0.2) * h);
            let mut hw = [0.5, 0.3, 1.0, 2.5, 7.0, 1e-9, 0.125][k % 7] * (0.5 + next());
            if k % 5 == 0 {
                let q = spec.cell / 8.0;
                (x, ya, yb, hw) = (
                    (x / q).round() * q,
                    (ya / q).round() * q,
                    (yb / q).round() * q,
                    (hw / q).round().max(1.0) * q,
                );
            }
            let (a, b) = (P::new(x, ya), P::new(x, yb));
            let mut fast = MaskRaster::new(spec);
            fast.capsule(a, b, hw);
            assert_eq!(
                fast.mask,
                plain_capsule(spec, a, b, hw).mask,
                "capsule {k}: x {x}, y {ya}..{yb}, hw {hw}"
            );
        }
    }

    /// So does a slanted capsule between the rows of its end discs, where its edges move
    /// by the same number of samples from row to row.
    #[test]
    fn slanted_capsule_as_any_other() {
        let grids = [
            g(40, 50, 1.0),
            g(37, 41, 2.25),
            g(64, 64, 0.5),
            g(90, 70, 2.5),
        ];
        let mut next = numbers();
        for k in 0..2000 {
            let spec = grids[k % grids.len()];
            let (w, h) = (spec.cols as f64 * spec.cell, spec.rows as f64 * spec.cell);
            // on and off the grid, any direction, steep and nearly flat, thin and thick
            let a = P::new((next() * 1.4 - 0.2) * w, (next() * 1.4 - 0.2) * h);
            let mut b = P::new((next() * 1.4 - 0.2) * w, (next() * 1.4 - 0.2) * h);
            match k % 6 {
                0 => b.x = a.x + (next() - 0.5) * 1e-3 * w,
                1 => b.y = a.y + (next() - 0.5) * 0.2 * h,
                2 => b.y = a.y + (b.x - a.x),
                _ => {}
            }
            let hw = [0.5, 0.3, 1.0, 2.5, 7.0, 1e-9, 0.125][k % 7] * (0.5 + next());
            let mut fast = MaskRaster::new(spec);
            fast.capsule(a, b, hw);
            assert_eq!(
                fast.mask,
                plain_capsule(spec, a, b, hw).mask,
                "capsule {k}: {a:?}..{b:?}, hw {hw}"
            );
        }
    }

    /// And where an edge of the capsule goes through the centres of samples, as those of
    /// lines between whole coordinates do: the stepped rows leave these to the general way.
    #[test]
    fn slanted_capsule_through_sample_centres() {
        let triples = [
            (3.0, 4.0),
            (5.0, 12.0),
            (8.0, 15.0),
            (20.0, 21.0),
            (7.0, 24.0),
        ];
        let mut next = numbers();
        let (mut ties, mut k) = (0, 0);
        for cell in [4.0, 2.0, 1.0] {
            let spec = g(60, 60, cell);
            let (w, h) = (spec.cols as f64 * spec.cell, spec.rows as f64 * spec.cell);
            for (p, q) in triples {
                for (dx, dy) in [(p, q), (q, p), (-p, q), (q, -p)] {
                    for hw in [0.5, 1.5, 0.25, 0.75, 1.0, 2.5] {
                        let n = (1.0 + next() * 6.0).floor();
                        let a = P::new((next() * w).floor(), (next() * h).floor());
                        let b = P::new(a.x + n * dx, a.y + n * dy);
                        let mut fast = MaskRaster::new(spec);
                        fast.capsule(a, b, hw);
                        let plain = plain_capsule(spec, a, b, hw);
                        assert_eq!(fast.mask, plain.mask, "capsule {a:?}..{b:?}, hw {hw}");
                        let (l, step) = ((b - a).len(), cell / 4.0);
                        let u = Some(P::new((b.x - a.x) / l, (b.y - a.y) / l));
                        let (j0, j1) = plain.sample_row_range(a.y.min(b.y), a.y.max(b.y));
                        let tie = (j0..=j1).any(|j| {
                            let y = plain.sample_y(j);
                            let (lo, hi) = capsule_row(a, b, hw, hw * hw, u, l, y);
                            [lo, hi].iter().any(|x| {
                                let s = (x - spec.ox) / step - 0.5;
                                (s - s.round()).abs() < 1e-9
                            })
                        });
                        ties += usize::from(tie);
                        k += 1;
                    }
                }
            }
        }
        assert!(
            ties * 4 > k,
            "{ties} of {k} capsules with edges through centres"
        );
    }

    #[test]
    fn polygon_rules() {
        let outer = vec![
            P::new(0.0, 0.0),
            P::new(20.0, 0.0),
            P::new(20.0, 20.0),
            P::new(0.0, 20.0),
        ];
        let hole = vec![
            P::new(5.0, 5.0),
            P::new(15.0, 5.0),
            P::new(15.0, 15.0),
            P::new(5.0, 15.0),
        ];
        let mut m = MaskRaster::new(g(20, 20, 1.0));
        m.polygon(&[outer.clone(), hole.clone()], true);
        let a = total(&m.into_coverage());
        assert!((a - 300.0).abs() < 25.0, "{a}");
        let mut rev = hole;
        rev.reverse();
        let mut m = MaskRaster::new(g(20, 20, 1.0));
        m.polygon(&[outer, rev], false);
        let a = total(&m.into_coverage());
        assert!((a - 300.0).abs() < 25.0, "{a}");
    }

    #[test]
    fn far_outside_segments_are_clipped() {
        // Segments reaching far outside the grid used to walk every cell up to their
        // endpoints (unbounded time, i64 overflow); now they are clipped first and touch
        // the same cells as their part near the grid.
        let touched = |segs: &[(P, P)]| {
            let mut m = MaskRaster::new(g(10, 10, 1.0));
            for &(a, b) in segs {
                m.touch_segment(a, b);
            }
            m.into_coverage()
        };
        let far = touched(&[
            (P::new(-1e15, 5.5), P::new(1e15, 5.5)),
            (P::new(3.5, -1e300), P::new(3.5, 1e300)),
            (P::new(-1e12, -1e12 + 0.5), P::new(1e12, 1e12 + 0.5)),
        ]);
        let near = touched(&[
            (P::new(-1.5, 5.5), P::new(11.5, 5.5)),
            (P::new(3.5, -1.5), P::new(3.5, 11.5)),
            (P::new(-1.75, -1.25), P::new(11.75, 12.25)),
        ]);
        assert_eq!(far, near);
        for c in 0..10 {
            assert_eq!(far[5 * 10 + c], 1, "col {c}");
            assert_eq!(far[c * 10 + 3], 1, "row {c}");
        }
        // entirely outside, or with a non-finite endpoint: nothing
        let none = touched(&[
            (P::new(-1e9, -5.0), P::new(1e9, -5.0)),
            (P::new(f64::NEG_INFINITY, 5.0), P::new(5.0, 5.0)),
            (P::new(f64::NAN, 5.0), P::new(5.0, 5.0)),
        ]);
        assert!(none.iter().all(|&v| v == 0));
    }

    #[test]
    fn sat_of_the_coverage() {
        // empty rows, touched cells without samples, partly and fully covered cells
        let fill = |m: &mut MaskRaster| {
            m.disc(P::new(11.0, 9.5), 4.3);
            m.capsule(P::new(2.0, 30.0), P::new(37.0, 33.0), 0.01);
            m.rect(20.0, 40.0, 36.0, 47.0);
        };
        let spec = g(20, 30, 2.0);
        let (mut a, mut b) = (MaskRaster::new(spec), MaskRaster::new(spec));
        fill(&mut a);
        fill(&mut b);
        let cov = a.into_coverage();
        assert!(cov.contains(&1) && cov.contains(&255) && cov[..20].iter().all(|&v| v == 0));
        let (sat, want) = (b.into_sat(), Sat::from_coverage(20, 30, &cov));
        for r in 0..30 {
            for c in 0..20 {
                assert_eq!(sat.cell(c, r), cov[r * 20 + c]);
                assert_eq!(
                    sat.block(0, c + 1, 0, r + 1),
                    want.block(0, c + 1, 0, r + 1)
                );
            }
        }
        assert!(!MaskRaster::new(spec).into_sat().nonempty);
    }

    #[test]
    fn union_is_or() {
        let mut m = MaskRaster::new(g(4, 4, 4.0));
        m.rect(0.0, 0.0, 2.0, 4.0);
        m.rect(2.0, 0.0, 4.0, 4.0);
        m.rect(0.0, 0.0, 4.0, 4.0);
        let cov = m.into_coverage();
        assert_eq!(cov[0], 255);
    }
}
