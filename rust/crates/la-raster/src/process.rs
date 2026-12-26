//! Pixel modes (spec §4.6): per-pixel values in [0, 1], area-averaged into coverage grids.

use crate::color::{composite, estimate_background, oklab_distance, srgb_to_oklab};
use crate::grid::{dilate, quantize, Axis, GridSpec, RasterPlacement, Resampler};
use crate::rgba::Rgba;
use std::ops::Range;

/// How raster pixels become obstacle coverage (spec §4.6). All colour distances are
/// Euclidean OKLab distances ([`srgb_to_oklab`]).
///
/// Every mode first composites a pixel over a backdrop (the background colour for `Ink`
/// and `ClassMap`, white for `Cost` and `Saliency`), rounding each channel to 8 bits:
/// `c' = (c·a + bg·(255 − a) + 127) div 255`.
#[derive(Debug, Clone, PartialEq)]
pub enum Mode {
    /// 1 where the composited pixel differs from the background by more than `threshold`.
    Ink {
        /// Background colour; `None` estimates it ([`estimate_background`]).
        background: Option<[u8; 3]>,
        /// OKLab distance above which a pixel is ink (default 0.12).
        threshold: f64,
        /// 3×3 maximum filter applied this many times to the quantized grid (default 1).
        dilate: u32,
    },
    /// 1 where `alpha / 255 > threshold`.
    Alpha {
        /// Default 0.1.
        threshold: f64,
    },
    /// `1 − Y'` (or `Y'` with `invert`), `Y'` the Rec. 709 luma of the pixel composited
    /// over white: `Y' = (2126·R + 7152·G + 722·B) / 2 550 000`.
    Cost {
        /// `false`: dark is costly; `true`: bright is costly.
        invert: bool,
    },
    /// Pixels are assigned to the class of the nearest palette colour.
    ClassMap {
        /// `(colour, class)` in document order; class `"ignore"` drops matching pixels.
        palette: Vec<([u8; 3], String)>,
        /// Max. OKLab distance of a match (default 0.08); ties go to the first entry.
        tolerance: f64,
        /// Unmatched non-background pixels go to class `"ink"` (`true`) or nowhere.
        unmatched_ink: bool,
        /// Background colour; `None` estimates it.
        background: Option<[u8; 3]>,
        /// Unmatched pixels within this OKLab distance of the background are background
        /// (the ink threshold, default 0.12).
        ink_threshold: f64,
    },
    /// Normalized Sobel gradient magnitude of the luma averaged with its local contrast.
    Saliency,
}

/// The coverage of one class: `rows × cols` cells, row-major, `0..=255` (spec §4.1).
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct ClassCoverage {
    /// The obstacle class.
    pub class: String,
    /// `grid.rows * grid.cols` quantized coverage values.
    pub coverage: Vec<u8>,
}

/// The class name that drops classmap pixels.
const IGNORE: &str = "ignore";
/// The class of unmatched classmap pixels.
const INK: &str = "ink";
/// "No class" label.
const NONE: u32 = u32::MAX;
/// `2126 + 7152 + 722 = 10000`, times 255.
const LUMA_DENOM: i32 = 2_550_000;

/// Validated geometry shared by all modes.
struct Setup {
    w: usize,
    h: usize,
    cols: Axis,
    rows: Axis,
    gcols: usize,
    grows: usize,
}

impl Setup {
    fn new(img: &Rgba, place: &RasterPlacement, grid: &GridSpec) -> Option<Self> {
        let finite = [
            place.scale,
            place.offset[0],
            place.offset[1],
            grid.cell,
            grid.origin_x,
            grid.origin_y,
        ]
        .iter()
        .all(|v| v.is_finite());
        let fits = |n: usize| u32::try_from(n).is_ok();
        if !img.is_valid()
            || !finite
            || place.scale <= 0.0
            || grid.cell <= 0.0
            || !fits(grid.cols)
            || !fits(grid.rows)
            || grid.cell_count().is_none()
        {
            return None;
        }
        let (w, h) = (img.width as usize, img.height as usize);
        Some(Self {
            w,
            h,
            cols: Axis::new(
                w,
                place.offset[0],
                place.scale,
                grid.origin_x,
                grid.cell,
                grid.cols,
            ),
            rows: Axis::new(
                h,
                place.offset[1],
                place.scale,
                grid.origin_y,
                grid.cell,
                grid.rows,
            ),
            gcols: grid.cols,
            grows: grid.rows,
        })
    }

    /// Runs `row(state, resampler, py, pixels)` for every raster row that touches the grid
    /// (its pixels in columns `cols.lo..cols.hi`), rows ascending, and returns the `k`
    /// quantized grids.
    fn run<S: Send>(
        &self,
        img: &Rgba,
        k: usize,
        init: impl Fn() -> S + Sync,
        row: impl Fn(&mut S, &mut Resampler<'_>, usize, &[[u8; 4]]) + Sync,
    ) -> Vec<Vec<u8>> {
        self.run_as(img, k, quantize, init, row).0
    }

    /// [`Self::run`] with cells of any kind, made of their coverages by `cell`. A large
    /// raster is processed in blocks of grid rows, each with a state of its own from `init`
    /// (no sum depends on them): returns these states as well.
    fn run_as<S: Send, T: Send>(
        &self,
        img: &Rgba,
        k: usize,
        cell: fn(f64) -> T,
        init: impl Fn() -> S + Sync,
        row: impl Fn(&mut S, &mut Resampler<'_, T>, usize, &[[u8; 4]]) + Sync,
    ) -> (Vec<Vec<T>>, Vec<S>) {
        let pixels = img.data.as_chunks::<4>().0;
        let blocks = parts(self.grows, self.w * self.h, |grid_rows| {
            let mut state = init();
            let mut res = Resampler::new(&self.cols, &self.rows, self.gcols, grid_rows, k, cell);
            for py in self.rows.lo..self.rows.hi {
                if res.begin_row(py) {
                    let at = py * self.w;
                    let pixels = &pixels[at + self.cols.lo..at + self.cols.hi];
                    row(&mut state, &mut res, py, pixels);
                    res.end_row(py);
                }
            }
            (res.finish(), state)
        });
        let (mut grids, mut states) = (Vec::new(), Vec::new());
        for (block, state) in blocks {
            states.push(state);
            if grids.is_empty() {
                grids = block;
            } else {
                for (grid, more) in grids.iter_mut().zip(block) {
                    grid.extend(more);
                }
            }
        }
        (grids, states)
    }
}

/// Rasters of this many pixels are processed in parallel (feature `parallel`).
#[cfg(feature = "parallel")]
const PARALLEL_PIXELS: usize = 1 << 18;

/// `f` of the parts of `0..n`, in order: of several, in parallel, for a raster of many
/// `pixels` (feature `parallel`), else of the whole range.
fn parts<T: Send>(n: usize, pixels: usize, f: impl Fn(Range<usize>) -> T + Sync) -> Vec<T> {
    #[cfg(feature = "parallel")]
    if pixels >= PARALLEL_PIXELS && n > 1 && rayon::current_num_threads() > 1 {
        use rayon::prelude::*;
        let len = n.div_ceil(4 * rayon::current_num_threads());
        let starts = (0..n).into_par_iter().step_by(len);
        return starts.map(|a| f(a..(a + len).min(n))).collect();
    }
    let _ = pixels;
    vec![f(0..n)]
}

/// A direct-mapped memo of per-colour results keyed by the packed RGBA value. It is a
/// pure cache: results are identical with or without it.
struct ColorMemo {
    /// `(key, value + 1)`; 0 = empty slot.
    slots: Vec<(u32, u32)>,
    /// The last slot used: runs of equal pixels are common.
    last: (u32, u32),
}

impl ColorMemo {
    const BITS: u32 = 16;

    fn new() -> Self {
        Self {
            slots: vec![(0, 0); 1 << Self::BITS],
            last: (0, 0),
        }
    }

    /// `compute(p)`.
    #[inline(always)]
    fn get(&mut self, p: &[u8; 4], compute: impl FnOnce(&[u8; 4]) -> u32) -> u32 {
        let key = u32::from_le_bytes(*p);
        if self.last.0 != key || self.last.1 == 0 {
            let slot = (key.wrapping_mul(0x9E37_79B1) >> (32 - Self::BITS)) as usize;
            let slot = &mut self.slots[slot];
            if slot.0 != key || slot.1 == 0 {
                *slot = (key, compute(p) + 1);
            }
            self.last = *slot;
        }
        self.last.1 - 1
    }
}

/// Composites a pixel over `bg` (8-bit result, see [`Mode`]).
#[inline(always)]
fn over(p: &[u8; 4], bg: [u8; 3]) -> [u8; 3] {
    let a = p[3];
    if a == 255 {
        [p[0], p[1], p[2]]
    } else {
        [
            composite(p[0], bg[0], a),
            composite(p[1], bg[1], a),
            composite(p[2], bg[2], a),
        ]
    }
}

/// `2126·R + 7152·G + 722·B` of the pixel composited over white (`0..=2 550 000`).
#[inline(always)]
fn luma_numerator(p: &[u8; 4]) -> i32 {
    let [r, g, b] = over(p, [255, 255, 255]).map(i32::from);
    2126 * r + 7152 * g + 722 * b
}

/// [`luma_numerator`] of every pixel.
fn luma_row(pixels: &[[u8; 4]], out: &mut [i32]) {
    if pixels.iter().fold(255, |a, p| a & p[3]) == 255 {
        // opaque, as most rasters are: nothing to composite
        for (n, &[r, g, b, _]) in out.iter_mut().zip(pixels) {
            *n = 2126 * i32::from(r) + 7152 * i32::from(g) + 722 * i32::from(b);
        }
    } else {
        for (n, p) in out.iter_mut().zip(pixels) {
            *n = luma_numerator(p);
        }
    }
}

/// Turns a raster into per-class coverage grids (spec §4.6).
///
/// * `Ink`, `Alpha`, `Cost`, `Saliency`: exactly one entry, for `class`.
/// * `ClassMap`: one entry per class with non-zero coverage somewhere, in palette order
///   of first occurrence, followed by `"ink"` (unmatched pixels) if `unmatched_ink` and
///   `"ink"` is not a palette class. `class` is not used.
///
/// Invalid input (an [`Rgba`] whose data does not match its size, a non-finite or
/// non-positive `scale` or `cell`, non-finite offsets or origins, or a grid with more
/// than `u32::MAX` rows or columns) produces all-zero coverage (no classmap entries),
/// never a panic. A grid whose cell count overflows `usize` yields empty coverage arrays.
pub fn process(
    img: &Rgba,
    mode: &Mode,
    class: &str,
    place: &RasterPlacement,
    grid: &GridSpec,
) -> Vec<ClassCoverage> {
    let Some(setup) = Setup::new(img, place, grid) else {
        return match mode {
            Mode::ClassMap { .. } => Vec::new(),
            _ => vec![ClassCoverage {
                class: class.to_owned(),
                coverage: vec![0; grid.cell_count().unwrap_or(0)],
            }],
        };
    };
    let single = |coverage: Vec<u8>| {
        vec![ClassCoverage {
            class: class.to_owned(),
            coverage,
        }]
    };
    match mode {
        Mode::Ink {
            background,
            threshold,
            dilate: times,
        } => {
            let mut grid_out = ink(
                &setup,
                img,
                background.unwrap_or_else(|| estimate_background(img)),
                *threshold,
            );
            dilate(&mut grid_out, setup.gcols, setup.grows, *times);
            single(grid_out)
        }
        Mode::Alpha { threshold } => {
            let mut table = [false; 256];
            for (a, t) in table.iter_mut().enumerate() {
                *t = (a as f64) / 255.0 > *threshold;
            }
            let add = |res: &mut Resampler<'_>, pixels: &[[u8; 4]]| {
                for (px, p) in (setup.cols.lo..).zip(pixels) {
                    if table[p[3] as usize] {
                        res.add(0, px, 1.0);
                    }
                }
            };
            single(take_first(setup.run(
                img,
                1,
                || (),
                |_, res, _, pixels| add(res, pixels),
            )))
        }
        Mode::Cost { invert } => {
            let (bright, sign) = if *invert { (0, 1) } else { (LUMA_DENOM, -1) };
            let cells = setup.cols.by_cell(setup.gcols);
            let width = setup.cols.hi - setup.cols.lo;
            let grids = setup.run(
                img,
                1,
                || (vec![0; width], vec![0.0; width]),
                |(luma, values), res, _, pixels| {
                    luma_row(pixels, luma);
                    for (v, &n) in values.iter_mut().zip(luma.iter()) {
                        *v = f64::from(bright + sign * n) / f64::from(LUMA_DENOM);
                    }
                    res.set_row(0, &cells, values);
                },
            );
            single(take_first(grids))
        }
        Mode::Saliency => single(saliency(&setup, img)),
        Mode::ClassMap {
            palette,
            tolerance,
            unmatched_ink,
            background,
            ink_threshold,
        } => classmap(
            &setup,
            img,
            palette,
            *tolerance,
            *unmatched_ink,
            background.unwrap_or_else(|| estimate_background(img)),
            *ink_threshold,
        ),
    }
}

fn take_first(mut grids: Vec<Vec<u8>>) -> Vec<u8> {
    grids.swap_remove(0)
}

fn ink(setup: &Setup, img: &Rgba, bg: [u8; 3], threshold: f64) -> Vec<u8> {
    let bg_lab = srgb_to_oklab(bg);
    let is_ink =
        |p: &[u8; 4]| u32::from(oklab_distance(&srgb_to_oklab(over(p, bg)), &bg_lab) > threshold);
    let grids = setup.run(img, 1, ColorMemo::new, |memo, res, _, pixels| {
        for (px, p) in (setup.cols.lo..).zip(pixels) {
            if memo.get(p, is_ink) == 1 {
                res.add(0, px, 1.0);
            }
        }
    });
    take_first(grids)
}

fn classmap(
    setup: &Setup,
    img: &Rgba,
    palette: &[([u8; 3], String)],
    tolerance: f64,
    unmatched_ink: bool,
    bg: [u8; 3],
    ink_threshold: f64,
) -> Vec<ClassCoverage> {
    /// Index of `name` in `classes`, appending it if new (first-occurrence order).
    fn index_of<'a>(classes: &mut Vec<&'a str>, name: &'a str) -> u32 {
        match classes.iter().position(|c| *c == name) {
            Some(i) => i as u32,
            None => {
                classes.push(name);
                (classes.len() - 1) as u32
            }
        }
    }
    let mut classes: Vec<&str> = Vec::new();
    let mut entry_class = Vec::with_capacity(palette.len());
    for (_, name) in palette {
        entry_class.push(if name == IGNORE {
            NONE
        } else {
            index_of(&mut classes, name.as_str())
        });
    }
    let unmatched = if unmatched_ink {
        index_of(&mut classes, INK)
    } else {
        NONE
    };
    if classes.is_empty() {
        return Vec::new();
    }
    let bg_lab = srgb_to_oklab(bg);
    let pal_lab: Vec<[f64; 3]> = palette.iter().map(|(rgb, _)| srgb_to_oklab(*rgb)).collect();
    let label_of = |p: &[u8; 4]| -> u32 {
        let lab = srgb_to_oklab(over(p, bg));
        let mut best = NONE;
        let mut best_d = 0.0;
        for (k, plab) in pal_lab.iter().enumerate() {
            let d = oklab_distance(&lab, plab);
            if d <= tolerance && (best == NONE || d < best_d) {
                best = k as u32;
                best_d = d;
            }
        }
        if best != NONE {
            entry_class[best as usize]
        } else if oklab_distance(&lab, &bg_lab) <= ink_threshold {
            NONE
        } else {
            unmatched
        }
    };
    // (`NONE + 1` would overflow the memo encoding; store labels shifted by one)
    let shifted = |p: &[u8; 4]| label_of(p).wrapping_add(1);
    let grids = setup.run(
        img,
        classes.len(),
        ColorMemo::new,
        |memo, res, _, pixels| {
            for (px, p) in (setup.cols.lo..).zip(pixels) {
                let label = memo.get(p, shifted).wrapping_sub(1);
                if label != NONE {
                    res.add(label as usize, px, 1.0);
                }
            }
        },
    );
    classes
        .iter()
        .zip(grids)
        .filter(|(_, g)| g.iter().any(|&q| q > 0))
        .map(|(c, coverage)| ClassCoverage {
            class: (*c).to_owned(),
            coverage,
        })
        .collect()
}

/// The sums of the saliency mode for one raster row after the other, on the integer luma
/// numerators, the pixels at the edge repeated beyond it. Every sum is an exact integer
/// (below 2³¹, the squares below 2⁵³), so the loop structure does not affect the result.
struct SaliencyRows<'a> {
    pixels: &'a [[u8; 4]],
    w: usize,
    h: usize,
    /// The numerators of the current row and of the two above and below, row `y` at
    /// `y % 5` (0 outside the raster), and the next row to load, once there is a first.
    lines: [Vec<i32>; 5],
    next: Option<usize>,
    loaded: Vec<i32>,
    /// Per column, with two more (0) at each end: the sum of the 5 `lines`.
    five: Vec<i32>,
    /// Per column, with one more at each end: the smoothed value and the difference of the
    /// rows above and below.
    smooth: Vec<i32>,
    diff: Vec<i32>,
    /// Per pixel: the number of pixels in its window; its Sobel gradient; its contrast, the
    /// distance from the mean of its window.
    k: Vec<i32>,
    g: Vec<f64>,
    c: Vec<f64>,
    /// The largest gradient and contrast of the rows so far.
    max_g: f64,
    max_c: f64,
}

impl<'a> SaliencyRows<'a> {
    fn new(pixels: &'a [[u8; 4]], w: usize, h: usize) -> Self {
        Self {
            pixels,
            w,
            h,
            lines: std::array::from_fn(|_| vec![0; w]),
            next: None,
            loaded: vec![0; w],
            five: vec![0; w + 4],
            smooth: vec![0; w + 2],
            diff: vec![0; w + 2],
            k: vec![0; w],
            g: vec![0.0; w],
            c: vec![0.0; w],
            max_g: 0.0,
            max_c: 0.0,
        }
    }

    /// Fills `g` and `c` for row `y`, which lies after the last one, and updates the maxima.
    fn compute(&mut self, y: usize) {
        let (w, h) = (self.w, self.h);
        for yy in self.next.unwrap_or(y.saturating_sub(2))..y + 3 {
            // a row takes the place of the fifth last one
            match self.pixels.get(yy * w..(yy + 1) * w) {
                Some(row) => luma_row(row, &mut self.loaded),
                None => self.loaded.fill(0),
            }
            let line = self.lines[yy % 5].iter_mut().zip(&self.loaded);
            for (s, (v, &n)) in self.five[2..].iter_mut().zip(line) {
                *s += n - *v;
                *v = n;
            }
        }
        self.next = Some(y + 3);
        let row = |yy: usize| &self.lines[yy % 5];
        let (up, mid, down) = (row(y.saturating_sub(1)), row(y), row((y + 1).min(h - 1)));
        let columns = self.smooth[1..=w].iter_mut().zip(&mut self.diff[1..=w]);
        for ((((s, d), &u), &m), &o) in columns.zip(up).zip(mid).zip(down) {
            *s = u + 2 * m + o;
            *d = o - u;
        }
        for v in [&mut self.smooth, &mut self.diff] {
            (v[0], v[w + 1]) = (v[1], v[w]);
        }
        let windows = self.smooth.windows(3).zip(self.diff.windows(3));
        for (g, (s, d)) in self.g.iter_mut().zip(windows) {
            let (gx, gy) = (f64::from(s[2] - s[0]), f64::from(d[0] + 2 * d[1] + d[2]));
            *g = (gx * gx + gy * gy).sqrt();
        }
        let around = |x: usize, n: usize| (x + 2).min(n - 1) - x.saturating_sub(2) + 1;
        let ky = around(y, h);
        if self.k[0] as usize != around(0, w) * ky {
            for (x, k) in self.k.iter_mut().enumerate() {
                *k = (around(x, w) * ky) as i32;
            }
        }
        let parts = self.k.iter().zip(self.five.windows(5)).zip(mid);
        for (c, ((&k, s), &m)) in self.c.iter_mut().zip(parts) {
            *c = f64::from((k * m - (s[0] + s[1] + s[2] + s[3] + s[4])).abs()) / f64::from(k);
        }
        self.max_g = largest(&self.g, self.max_g);
        self.max_c = largest(&self.c, self.max_c);
    }
}

/// The largest of `values` and `max` (without a NaN), four at a time.
fn largest(values: &[f64], max: f64) -> f64 {
    let (lanes, rest) = values.as_chunks::<4>();
    let mut most = [max; 4];
    for lane in lanes {
        for (m, &v) in most.iter_mut().zip(lane) {
            *m = if v > *m { v } else { *m };
        }
    }
    most.iter().chain(rest).fold(max, |m, &v| m.max(v))
}

/// Saliency (spec §4.6) on the integer luma numerators `n = 2126·R + 7152·G + 722·B`
/// (composited over white): all sums over pixels are exact integers. The gradients and the
/// contrasts are averaged on their own, so that one pass over the pixels is enough: their
/// maxima are known at its end.
fn saliency(setup: &Setup, img: &Rgba) -> Vec<u8> {
    let (w, h) = (setup.w, setup.h);
    let rows = || SaliencyRows::new(img.data.as_chunks::<4>().0, w, h);
    let cells = setup.cols.by_cell(setup.gcols);
    let columns = || setup.cols.lo..setup.cols.hi;
    let (grids, mut blocks) = setup.run_as(
        img,
        2,
        |cov| cov,
        rows,
        |rows, res, py, _| {
            rows.compute(py);
            res.set_row(0, &cells, &rows.g[columns()]);
            res.set_row(1, &cells, &rows.c[columns()]);
        },
    );
    // the maxima are those of the whole image, with the rows beyond the grid
    let mut beyond = rows();
    for y in (0..h).filter(|&y| setup.rows.misses(y)) {
        beyond.compute(y);
    }
    blocks.push(beyond);
    let max = |of: fn(&SaliencyRows) -> f64| match blocks.iter().map(of).fold(0.0, f64::max) {
        0.0 => 1.0, // all of them are 0
        max => max,
    };
    let (max_g, max_c) = (max(|b| b.max_g), max(|b| b.max_c));
    let cells = grids[0].iter().zip(&grids[1]);
    cells
        .map(|(g, c)| quantize((g / max_g + c / max_c) / 2.0))
        .collect()
}

#[cfg(all(test, feature = "parallel"))]
mod tests {
    use super::*;

    /// A large raster gives the same grids on one thread as in blocks on several, in every
    /// mode, and whatever part of it the grid covers.
    #[test]
    fn blocks_do_not_change_the_grids() {
        let (w, h) = (640u32, 480u32);
        let pixel = |i: u32| {
            let (x, y) = (i % w, i / w);
            let v = (x * y / 97 + x * x / 311) as u8;
            let alpha = if y < 200 { 255 } else { (x * 3 + y) as u8 };
            [v, (y / 2) as u8, 200 - v / 2, alpha]
        };
        let data = (0..w * h).flat_map(pixel).collect();
        let img = Rgba::new(w, h, data).unwrap();
        let palette = vec![([200, 60, 100], "a".into()), ([40, 120, 180], "b".into())];
        let modes = [
            Mode::Saliency,
            Mode::Cost { invert: false },
            Mode::Cost { invert: true },
            Mode::Alpha { threshold: 0.5 },
            Mode::Ink {
                background: None,
                threshold: 0.12,
                dilate: 1,
            },
            Mode::ClassMap {
                palette,
                tolerance: 0.3,
                unmatched_ink: true,
                background: None,
                ink_threshold: 0.12,
            },
        ];
        let on = |threads: usize, mode: &Mode, place: &RasterPlacement, grid: &GridSpec| {
            let pool = rayon::ThreadPoolBuilder::new().num_threads(threads).build();
            pool.unwrap()
                .install(|| process(&img, mode, "c", place, grid))
        };
        for (scale, cell, cols, rows) in
            [(2.0, 2.5, 140, 100), (0.7, 1.0, 900, 9), (1.0, 3.0, 5, 0)]
        {
            let place = RasterPlacement {
                scale,
                offset: [3.3, -20.5],
            };
            let grid = GridSpec {
                origin_x: 0.0,
                origin_y: 0.0,
                cell,
                cols,
                rows,
            };
            for mode in &modes {
                let one = on(1, mode, &place, &grid);
                assert!(rows == 0 || one.iter().any(|c| c.coverage.iter().any(|&q| q > 0)));
                assert_eq!(one, on(3, mode, &place, &grid), "{mode:?}");
            }
        }
    }
}
