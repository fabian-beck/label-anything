//! Area averaging of per-pixel values into a coverage grid (spec §4.6), quantization and
//! dilation. The arithmetic is specified exactly and mirrored by the TypeScript code.
//!
//! Raster pixel `(px, py)` covers the canvas square
//! `[ox + px/s, ox + (px+1)/s) × [oy + py/s, oy + (py+1)/s)` and grid cell `(gx, gy)` the
//! square `[x0 + gx·c, x0 + (gx+1)·c) × [y0 + gy·c, y0 + (gy+1)·c)`. Along each axis the
//! weight of a (pixel, cell) pair is `overlap / c` with
//! `overlap = min(p1, g1) − max(p0, g0)`, kept only when `overlap > 0`. With per-pixel
//! values `v`, the coverage of a cell is the nested sum
//!
//! ```text
//! h[py][gx]   = Σ over px ascending:  h + v(px, py) · wx(px, gx)      (h starts at +0)
//! cov[gy][gx] = Σ over py ascending:  cov + wy(py, gy) · h[py][gx]    (cov starts at +0)
//! ```
//!
//! i.e. raster rows are first resampled horizontally, then accumulated vertically, both
//! in ascending pixel order (adding a zero term never changes a sum, so implementations
//! may skip zero values). It is quantized with [`quantize`].

use std::ops::Range;

/// The coverage grid geometry in canvas pixels: `cols × rows` square cells of size `cell`
/// whose top-left corner is `(origin_x, origin_y)`. Coverage arrays are row-major.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct GridSpec {
    /// Canvas x of the grid's left edge.
    pub origin_x: f64,
    /// Canvas y of the grid's top edge.
    pub origin_y: f64,
    /// Cell size in canvas pixels (> 0).
    pub cell: f64,
    /// Number of columns.
    pub cols: usize,
    /// Number of rows.
    pub rows: usize,
}

impl GridSpec {
    /// `cols * rows`, or `None` if the product overflows `usize`.
    pub fn cell_count(&self) -> Option<usize> {
        self.cols.checked_mul(self.rows)
    }
}

/// Where a raster lies on the canvas: `scale` raster pixels per canvas pixel (2 = HiDPI:
/// a 1600×1200 image covers an 800×600 canvas) and the canvas position of the raster's
/// top-left corner.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct RasterPlacement {
    /// Raster pixels per canvas pixel (> 0).
    pub scale: f64,
    /// Canvas position `[x, y]` of the raster's top-left corner.
    pub offset: [f64; 2],
}

impl Default for RasterPlacement {
    /// Scale 1 at the canvas origin (the spec defaults).
    fn default() -> Self {
        Self {
            scale: 1.0,
            offset: [0.0, 0.0],
        }
    }
}

/// `min` with plain comparisons (same result as the TypeScript code for every input).
#[inline]
fn fmin(a: f64, b: f64) -> f64 {
    if a < b {
        a
    } else {
        b
    }
}

/// `max` with plain comparisons (same result as the TypeScript code for every input).
#[inline]
fn fmax(a: f64, b: f64) -> f64 {
    if a > b {
        a
    } else {
        b
    }
}

/// Overlap weights between the pixels of one raster axis and the cells of one grid axis.
#[derive(Debug)]
pub(crate) struct Axis {
    /// `cells[offs[i]..offs[i + 1]]` (ascending) and `weights[..]` belong to pixel `i`.
    offs: Vec<usize>,
    cells: Vec<u32>,
    weights: Vec<f64>,
    /// Pixels `lo..hi` contain every pixel with at least one pair (`lo == hi`: none).
    pub(crate) lo: usize,
    pub(crate) hi: usize,
    /// Largest `last cell − first cell + 1` of any pixel.
    pub(crate) span: usize,
}

impl Axis {
    /// Builds the weights of `n_px` pixels starting at canvas coordinate `offset` with
    /// `scale` pixels per canvas pixel against `n_cells` cells of size `cell` from `origin`.
    /// All inputs must be finite, `scale > 0`, `cell > 0` and `n_cells ≤ u32::MAX`.
    pub(crate) fn new(
        n_px: usize,
        offset: f64,
        scale: f64,
        origin: f64,
        cell: f64,
        n_cells: usize,
    ) -> Self {
        let mut offs = Vec::with_capacity(n_px + 1);
        let mut cells = Vec::new();
        let mut weights = Vec::new();
        let (mut lo, mut hi, mut span) = (n_px, 0, 0);
        offs.push(0);
        for i in 0..n_px {
            let p0 = offset + (i as f64) / scale;
            let p1 = offset + ((i + 1) as f64) / scale;
            let start = cells.len();
            if n_cells > 0 {
                // A first candidate cell; it only affects speed, not the result.
                let t = ((p0 - origin) / cell).floor();
                let mut j = if t > 0.0 {
                    if t < (n_cells - 1) as f64 {
                        t as usize
                    } else {
                        n_cells - 1
                    }
                } else {
                    0
                };
                // Step back while the previous cell still ends after p0.
                while j > 0 && origin + (j as f64) * cell > p0 {
                    j -= 1;
                }
                while j < n_cells {
                    let g0 = origin + (j as f64) * cell;
                    if g0 >= p1 {
                        break;
                    }
                    let g1 = origin + ((j + 1) as f64) * cell;
                    let overlap = fmin(p1, g1) - fmax(p0, g0);
                    if overlap > 0.0 {
                        cells.push(j as u32);
                        weights.push(overlap / cell);
                    }
                    j += 1;
                }
            }
            if cells.len() > start {
                lo = lo.min(i);
                hi = i + 1;
                span = span.max((cells[cells.len() - 1] - cells[start]) as usize + 1);
            }
            offs.push(cells.len());
        }
        if hi == 0 {
            lo = 0;
        }
        Self {
            offs,
            cells,
            weights,
            lo,
            hi,
            span,
        }
    }

    /// The `(cell, weight)` index range of pixel `i`.
    #[inline]
    fn range(&self, i: usize) -> (usize, usize) {
        (self.offs[i], self.offs[i + 1])
    }

    /// Whether pixel `i` belongs to no cell.
    pub(crate) fn misses(&self, i: usize) -> bool {
        self.offs[i] == self.offs[i + 1]
    }

    /// The weights by cell, for `n_cells` cells.
    pub(crate) fn by_cell(&self, n_cells: usize) -> ByCell {
        let mut cells = vec![(0, 0, 0); n_cells];
        for &j in &self.cells {
            cells[j as usize].2 += 1;
        }
        let mut total = 0;
        for (_, start, end) in &mut cells {
            *start = total;
            total += *end;
            *end = *start;
        }
        let mut weights = vec![0.0; total];
        for i in self.lo..self.hi {
            let (a, b) = self.range(i);
            for (&j, &w) in self.cells[a..b].iter().zip(&self.weights[a..b]) {
                let (first, start, end) = &mut cells[j as usize];
                if start == end {
                    *first = i - self.lo;
                }
                weights[*end] = w;
                *end += 1;
            }
        }
        ByCell { cells, weights }
    }
}

/// The overlap weights of an [`Axis`] by grid cell: the pixels of a cell follow each other.
pub(crate) struct ByCell {
    /// Per cell: its first pixel (counted from `lo`) and the range of its `weights`.
    cells: Vec<(usize, usize, usize)>,
    weights: Vec<f64>,
}

/// Quantizes a coverage fraction: `q = floor(cov·255 + 1/2)` clamped to 255; a positive
/// coverage never quantizes to 0 (it becomes 1). (`t as u8` truncates, which equals
/// `floor` for `1 ≤ t < 255`.)
#[inline]
pub(crate) fn quantize(cov: f64) -> u8 {
    let t = cov * 255.0 + 0.5;
    if t >= 255.0 {
        255
    } else if t >= 1.0 {
        t as u8
    } else if cov > 0.0 {
        1
    } else {
        0
    }
}

/// Streams raster rows (ascending) into the rows `grid_rows` of `k` coverage grids with
/// exactly the summation order of the module documentation. Only the grid rows touched by
/// the current raster row are kept as `f64` accumulators (a ring of `rows.span` rows);
/// `cell` makes a cell of each coverage of a finished row ([`quantize`]).
pub(crate) struct Resampler<'a, T = u8> {
    cols: &'a Axis,
    rows: &'a Axis,
    gcols: usize,
    grid_rows: Range<usize>,
    k: usize,
    cap: usize,
    /// `cap × k × gcols` accumulators; slot `gy % cap` holds grid row `gy`.
    acc: Vec<f64>,
    /// `k × gcols` horizontal sums of the current raster row.
    h: Vec<f64>,
    cell: fn(f64) -> T,
    out: Vec<Vec<T>>,
    /// Grid rows below this one are final.
    next_final: usize,
}

impl<'a, T> Resampler<'a, T> {
    pub(crate) fn new(
        cols: &'a Axis,
        rows: &'a Axis,
        gcols: usize,
        grid_rows: Range<usize>,
        k: usize,
        cell: fn(f64) -> T,
    ) -> Self {
        let cap = rows.span.max(1);
        Self {
            cols,
            rows,
            gcols,
            k,
            cap,
            acc: vec![0.0; cap * k * gcols],
            h: vec![0.0; k * gcols],
            cell,
            out: (0..k)
                .map(|_| Vec::with_capacity(gcols * grid_rows.len()))
                .collect(),
            next_final: grid_rows.start,
            grid_rows,
        }
    }

    /// The index range of raster row `py`'s pairs with one of the grid rows.
    fn pairs(&self, py: usize) -> Range<usize> {
        let (a, b) = self.rows.range(py);
        let above = |end: usize| self.rows.cells[a..b].partition_point(|&gy| (gy as usize) < end);
        a + above(self.grid_rows.start)..a + above(self.grid_rows.end)
    }

    /// Starts raster row `py`; returns `false` (skip the row) if it touches no grid row.
    pub(crate) fn begin_row(&mut self, py: usize) -> bool {
        let pairs = self.pairs(py);
        if pairs.is_empty() {
            return false;
        }
        // Rows are monotone: grid rows above this row's first one receive nothing more.
        let first = self.rows.cells[pairs.start] as usize;
        while self.next_final < first {
            self.finalize(self.next_final);
            self.next_final += 1;
        }
        true
    }

    /// Adds value `v` of pixel `px` to class `class` (`h += v · w`).
    #[inline(always)]
    pub(crate) fn add(&mut self, class: usize, px: usize, v: f64) {
        let h = &mut self.h[class * self.gcols..(class + 1) * self.gcols];
        let (a, b) = self.cols.range(px);
        for (&cell, &w) in self.cols.cells[a..b].iter().zip(&self.cols.weights[a..b]) {
            h[cell as usize] += v * w;
        }
    }

    /// Adds the `values` of all pixels `cols.lo..cols.hi` of a row to class `class`, given
    /// the weights by cell.
    pub(crate) fn set_row(&mut self, class: usize, by: &ByCell, values: &[f64]) {
        let h = &mut self.h[class * self.gcols..(class + 1) * self.gcols];
        for (h, &(first, start, end)) in h.iter_mut().zip(&by.cells) {
            let mut sum = 0.0;
            for (&v, &w) in values[first..].iter().zip(&by.weights[start..end]) {
                sum += v * w;
            }
            *h = sum;
        }
    }

    /// Ends raster row `py`: `cov[gy][gx] += wy · h[gx]` for its grid rows, then clears `h`.
    pub(crate) fn end_row(&mut self, py: usize) {
        let pairs = self.pairs(py);
        let len = self.h.len();
        let weights = &self.rows.weights[pairs.clone()];
        for (&gy, &wy) in self.rows.cells[pairs].iter().zip(weights) {
            let base = gy as usize % self.cap * len;
            for (c, &v) in self.acc[base..base + len].iter_mut().zip(&self.h) {
                *c += wy * v;
            }
        }
        self.h.fill(0.0);
    }

    /// Makes the cells of grid row `gy` and frees its slot.
    fn finalize(&mut self, gy: usize) {
        let slot = gy % self.cap;
        for (class, out) in self.out.iter_mut().enumerate() {
            let base = (slot * self.k + class) * self.gcols;
            let acc = &mut self.acc[base..base + self.gcols];
            out.extend(acc.iter().map(|&c| (self.cell)(c)));
            acc.fill(0.0);
        }
    }

    /// Finalizes all remaining rows and returns the `k` grids.
    pub(crate) fn finish(mut self) -> Vec<Vec<T>> {
        while self.next_final < self.grid_rows.end {
            self.finalize(self.next_final);
            self.next_final += 1;
        }
        self.out
    }
}

/// Applies a 3×3 maximum filter `times` times (cells outside the grid are ignored): one
/// clamped `(2t+1)×(2t+1)` window maximum, whose radius grows from `rad` to `rad + d` with
/// the maxima `d` cells to either side (`d ≤ 2·rad + 1`, so that the windows meet).
pub(crate) fn dilate(grid: &mut [u8], cols: usize, rows: usize, times: u32) {
    if grid.is_empty() {
        return;
    }
    let r = (times as usize).min(cols.max(rows));
    let mut wide = grid.to_vec();
    let mut rad = 0;
    while rad < r {
        let d = (2 * rad + 1).min(r - rad);
        for (out, s) in wide.chunks_exact_mut(cols).zip(grid.chunks_exact(cols)) {
            for (x, o) in out.iter_mut().enumerate() {
                *o = s[x]
                    .max(s[x.saturating_sub(d)])
                    .max(s[(x + d).min(cols - 1)]);
            }
        }
        for (y, out) in grid.chunks_exact_mut(cols).enumerate() {
            let row = |y: usize| &wide[y * cols..(y + 1) * cols];
            let (above, here) = (row(y.saturating_sub(d)), row(y));
            let below = row((y + d).min(rows - 1));
            for (x, o) in out.iter_mut().enumerate() {
                *o = here[x].max(above[x]).max(below[x]);
            }
        }
        rad += d;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quantization() {
        assert_eq!(quantize(0.0), 0);
        assert_eq!(quantize(1e-12), 1);
        assert_eq!(quantize(0.5 / 255.0), 1);
        assert_eq!(quantize(1.4 / 255.0), 1);
        assert_eq!(quantize(1.5 / 255.0), 2);
        assert_eq!(quantize(0.5), 128);
        assert_eq!(quantize(1.0), 255);
        assert_eq!(quantize(1.0 + 1e-12), 255);
    }

    #[test]
    fn axis_weights_partition_pixels() {
        // Scale 2, offset 0.25, cell 1: pixel i covers [0.25 + i/2, 0.25 + (i+1)/2).
        let ax = Axis::new(5, 0.25, 2.0, 0.0, 1.0, 3);
        let pairs = |i: usize| {
            let (a, b) = ax.range(i);
            (a..b)
                .map(|t| (ax.cells[t], ax.weights[t]))
                .collect::<Vec<_>>()
        };
        assert_eq!(pairs(0), vec![(0, 0.5)]);
        assert_eq!(pairs(1), vec![(0, 0.25), (1, 0.25)]);
        assert_eq!(pairs(2), vec![(1, 0.5)]);
        assert_eq!(pairs(3), vec![(1, 0.25), (2, 0.25)]);
        assert_eq!(pairs(4), vec![(2, 0.5)]);
        assert_eq!((ax.lo, ax.hi, ax.span), (0, 5, 2));
        // Cells beyond the raster get nothing; the last cell is only partially covered.
        let short = Axis::new(3, 0.0, 1.0, 0.0, 2.0, 3);
        assert_eq!(short.range(2), (2, 3));
        assert_eq!((short.cells[2], short.weights[2]), (1, 0.5));
        // Nothing overlaps: raster entirely left of the grid.
        let none = Axis::new(4, -10.0, 1.0, 0.0, 1.0, 3);
        assert_eq!((none.lo, none.hi), (0, 0));
    }

    #[test]
    fn dilation_matches_naive() {
        let (cols, rows) = (7, 5);
        let mut state = 7u32;
        let grid: Vec<u8> = (0..cols * rows)
            .map(|_| {
                state = state.wrapping_mul(1664525).wrapping_add(1013904223);
                if state >> 28 == 0 {
                    (state >> 20) as u8
                } else {
                    0
                }
            })
            .collect();
        for times in [0, 1, 2, 3, 5, 8, 9, 12, 40] {
            let mut fast = grid.clone();
            dilate(&mut fast, cols, rows, times);
            let mut naive = grid.clone();
            for _ in 0..times {
                let prev = naive.clone();
                for y in 0..rows {
                    for x in 0..cols {
                        let mut m = 0;
                        for yy in y.saturating_sub(1)..=(y + 1).min(rows - 1) {
                            for xx in x.saturating_sub(1)..=(x + 1).min(cols - 1) {
                                m = m.max(prev[yy * cols + xx]);
                            }
                        }
                        naive[y * cols + x] = m;
                    }
                }
            }
            assert_eq!(fast, naive, "times={times}");
        }
    }
}
