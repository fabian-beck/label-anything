//! Obstacle preparation (spec §4): class policies, coverage grids with SATs, exact
//! primitive indexes and the distance transform of the static hard classes.

use crate::geom::shape::Shape;
use crate::geom::{dist_point_seg, dist_seg_rect, polygon, seg_overlaps_rect, Rect, EPS, P};
use crate::grid::dt::{distance_transform, dt_maxima};
use crate::grid::raster::MaskRaster;
use crate::grid::regions::{regions_at, RegionFill, RegionMap};
use crate::grid::{Backdrop, GridSpec, Sat};
use crate::index::StaticIndex;
use crate::labels::Variant;
use crate::math::{maxf, minf};
use crate::model::opts::{RegionMode, SeedMode};
use crate::model::{Item, Model, Prim, RasterSrc};
use crate::{env::RasterMode, Issue};
use serde_json::Value;
use std::collections::BTreeSet;
use std::sync::OnceLock;

/// How far the rule of the own mark nearest holds against the unlabeled points for an item
/// (spec §4.4, [`Obstacles::set_points_rule`]).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PointsRule {
    /// The points around the mark are a dense field ([`POINTS_FIELD`], [`POINTS_CROWD`]):
    /// no rule.
    Off,
    /// No place beside the mark keeps clear of the points by the margin: the rule without
    /// the margin, which a label on a leader meets where no place beside the mark does.
    Nearer,
    /// Some place keeps clear of the points by the margin: the rule in full.
    Clear,
}

/// The most unlabeled points around an item's mark, within the margin of its fixed
/// positions, for which the rule against them can hold when no fixed position keeps clear
/// (spec §4.4): a denser field is one where no place beside the mark could meet it.
pub const POINTS_FIELD: usize = 64;

/// The most unlabeled points per em² within the reach of an item's leaders for which a
/// leader can end clear of them (spec §4.4): where more lie there and more than
/// [`POINTS_FIELD`] around the mark, no place for a label of the item could meet the rule.
pub const POINTS_CROWD: f64 = 1.0;

/// The unlabeled points per cell of a grid of 8 × 8 grid cells (spec §4.4), as a
/// summed-area table: how many lie within the reach of an item's leaders.
struct PointCounts {
    grid: GridSpec,
    /// `(rows + 1) × (cols + 1)` prefix sums, row-major.
    sums: Vec<u32>,
}

impl PointCounts {
    fn new(obs: &Obstacles, model: &Model) -> PointCounts {
        let g = obs.grid;
        let grid = GridSpec {
            ox: g.ox,
            oy: g.oy,
            cell: 8.0 * g.cell,
            cols: g.cols.div_ceil(8),
            rows: g.rows.div_ceil(8),
        };
        let w = grid.cols + 1;
        let mut sums = vec![0u32; w * (grid.rows + 1)];
        for &k in &obs.points {
            // each in the cell of its centre; none outside the grid
            let (u, v) = grid.to_cell(obs.prim(model, k).1.bbox().center());
            if u >= 0.0 && v >= 0.0 && u < grid.cols as f64 && v < grid.rows as f64 {
                sums[(v as usize + 1) * w + u as usize + 1] += 1;
            }
        }
        for r in 1..=grid.rows {
            for c in 1..=grid.cols {
                sums[r * w + c] +=
                    sums[(r - 1) * w + c] + sums[r * w + c - 1] - sums[(r - 1) * w + c - 1];
            }
        }
        PointCounts { grid, sums }
    }

    /// The points in the cells that `r` overlaps, and the area of those cells.
    fn within(&self, r: &Rect) -> (u32, f64) {
        let (c0, c1, r0, r1) = self.grid.cell_range(r);
        let w = self.grid.cols + 1;
        let s = |c: usize, r: usize| self.sums[r * w + c];
        let n = (s(c1, r1) - s(c1, r0)) - (s(c0, r1) - s(c0, r0));
        let cells = ((c1 - c0) * (r1 - r0)) as f64;
        (n, cells * self.grid.cell * self.grid.cell)
    }
}

/// Interaction policy of one class with labels or leaders.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum AvoidW {
    Hard,
    Ignore,
    Soft(f64),
}

impl AvoidW {
    pub fn parse(v: Option<&Value>) -> Option<AvoidW> {
        match v? {
            Value::String(s) if s == "hard" => Some(AvoidW::Hard),
            Value::String(s) if s == "ignore" => Some(AvoidW::Ignore),
            Value::Number(n) => {
                let w = n.as_f64().unwrap_or(0.0);
                Some(if w > 0.0 {
                    AvoidW::Soft(w)
                } else {
                    AvoidW::Ignore
                })
            }
            _ => None,
        }
    }
    #[inline]
    pub fn is_hard(self) -> bool {
        self == AvoidW::Hard
    }
}

/// Own-mark policy for external labels.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum OwnMark {
    Hard,
    Ignore,
    Partial(f64),
}

/// A static obstacle class.
#[derive(Clone, Debug)]
pub struct Class {
    pub name: String,
    pub label: AvoidW,
    pub leader: AvoidW,
    /// Coverage grid (absent when the class never costs anything on the grid).
    pub sat: Option<Sat>,
    /// Exact primitives exist (vector classes).
    pub has_prims: bool,
    /// Raster coverage contributes (hard tests must use the grid).
    pub has_raster: bool,
}

/// Policies of the reserved dynamic classes.
#[derive(Clone, Copy, Debug)]
pub struct Dynamic {
    pub label_labels: AvoidW,
    pub label_items: AvoidW,
    /// Labels vs. the marks of items of lower priority key (`avoid.label.lower_items`, else
    /// `items`).
    pub label_lower: AvoidW,
    pub label_edge: AvoidW,
    pub leader_leaders: AvoidW,
    pub leader_labels: AvoidW,
    pub leader_items: AvoidW,
    /// Leaders vs. the marks of items of lower priority key (`avoid.leader.lower_items`,
    /// else `items`).
    pub leader_lower: AvoidW,
    /// `avoid.label.lower_items` is given and not hard: a label covering the mark of a
    /// less important item conflicts with that item's label.
    pub lower_cover: bool,
    pub own_mark: OwnMark,
}

/// Prepared static obstacles.
pub struct Obstacles {
    pub grid: GridSpec,
    pub classes: Vec<Class>,
    pub dynamic: Dynamic,
    /// Exact vector primitives: class index, index into [`Model::vector`].
    pub prims: Vec<(usize, usize)>,
    /// Their index, built on first use (see [`Obstacles::prim_index`]).
    prim_ix: OnceLock<StaticIndex>,
    /// The primitives that are unlabeled points, which a label beside its mark must not stand
    /// nearer to than to its own mark (spec §4.4, own mark nearest), and their boxes.
    points: Vec<u32>,
    point_index: StaticIndex,
    /// Per item, how far the rule holds against the unlabeled points: as far as one of the
    /// places beside the mark of its first variant can meet it ([`Obstacles::set_points_rule`]).
    pub points_rule: Vec<PointsRule>,
    /// Per item, whether the rule holds against the marks of less important items that its
    /// labels may cover: one of the fixed positions of its first variant hides or keeps
    /// clear of them ([`Obstacles::set_lower_rule`]). Empty when labels may not cover such
    /// marks, or without `placement.own_nearest`.
    pub lower_rule: Vec<bool>,
    /// The items with a line anchor, each with the bounding box of its line's stroke and the
    /// text of its label (spec §6.5a, other lines).
    pub line_items: Vec<(u32, Rect, String)>,
    /// Item marks.
    pub item_index: StaticIndex,
    /// Cells inside item marks, when labels may overlap no mark at all (`label_items`,
    /// `label_lower` and the own-mark policy hard): quick, exact rejection of non-internal label boxes
    /// during candidate generation.
    pub item_occ: Option<crate::grid::occupancy::Occupancy>,
    /// Coverage of all item marks, and of each item's own mark on an aligned local grid
    /// (to exclude the own mark from `items` costs). Only policies that let labels cover
    /// marks need them, so each is computed on first use.
    items_sat: OnceLock<Sat>,
    own: Vec<OnceLock<Box<(GridSpec, Sat)>>>,
    /// The luma behind labels, for the `contrast` cost term (`None` without rasters, with
    /// `weights.contrast` 0, or when the backdrop is uniform).
    pub backdrop: Option<Backdrop>,
    /// The region map (`None` without regions, or when the region weights are all 0).
    pub regions: Option<RegionMap>,
    /// The home region of every item (0 = open; all 0 without a region map).
    pub home: Vec<u32>,
    /// Without a region map: the polygons of the area items as its regions (area item `i` at
    /// home in region `i + 1`), for the labels outside their areas. Computed on first use.
    areas: OnceLock<Option<RegionMap>>,
    /// Free space, computed on first use (see [`Obstacles::free_space`]).
    free: OnceLock<FreeSpace>,
    pub label_area: Option<Rect>,
    pub leader_area: Option<Rect>,
    pub index_cell: f64,
}

/// The largest share of a label that may lie in other items' regions where it names a region
/// by where it lies (spec §4.8).
pub const MAX_FOREIGN: f64 = 0.25;

/// The regions around an area (see [`Obstacles::neighbourhood`]).
pub struct Neighbourhood {
    /// The cells of the home region and those of the others (`None`: all are alike).
    sats: Option<(GridSpec, Sat, Sat)>,
    offset: f64,
    em: f64,
}

impl Neighbourhood {
    /// The share of the label box `r` in other regions; `None` where the label does not read
    /// as the area's.
    pub fn foreign_share(&self, r: &Rect) -> Option<f64> {
        let Some((grid, own, foreign)) = &self.sats else {
            return Some(0.0);
        };
        let extent = grid.extent();
        reads_as_own(r, self.offset, self.em, |r| {
            let (own, foreign) = (own.covered_area(grid, r), foreign.covered_area(grid, r));
            (extent.overlap_area(r), own, foreign)
        })
    }
}

/// Whether a label box `r` outside its area reads as that area's (spec §4.8), and its share
/// in other regions: that is at most a quarter. Unless half of the label lies at home, no
/// other region is as near as the home region: there is no more of them than of that within
/// `offset` of the box, and less within 1 em. `areas` gives a box's area on the map, at home
/// and in other regions.
fn reads_as_own(
    r: &Rect,
    offset: f64,
    em: f64,
    mut areas: impl FnMut(&Rect) -> (f64, f64, f64),
) -> Option<f64> {
    let (all, own, foreign) = areas(r);
    if foreign > MAX_FOREIGN * all {
        return None;
    }
    if own < 0.5 * all {
        let (_, own, foreign) = areas(&r.inflate(offset));
        if foreign > own {
            return None;
        }
        let (_, own, foreign) = areas(&r.inflate(em));
        if foreign >= own {
            return None;
        }
    }
    Some(if all > 0.0 { foreign / all } else { 0.0 })
}

/// The distance transform of the static hard obstacles and its local maxima, the
/// free-space seeds of distant candidates.
pub struct FreeSpace {
    /// Distance (px) from each cell center to the nearest static hard obstacle.
    pub dt: Vec<f64>,
    /// Local maxima of the distance transform: (cell center, clearance, col, row).
    pub seeds: Vec<(P, f64, usize, usize)>,
    pub seed_index: StaticIndex,
}

impl Obstacles {
    /// The class index and the geometry of exact primitive `k`.
    pub fn prim<'m>(&self, model: &'m Model, k: u32) -> (usize, &'m Prim) {
        let (class, i) = self.prims[k as usize];
        (class, &model.vector[i].1)
    }

    /// The index of the exact primitives. Only hard classes and unlabeled points need it, so
    /// it is built on first use.
    pub fn prim_index(&self, model: &Model) -> &StaticIndex {
        self.prim_ix
            .get_or_init(|| prim_index(model, &self.prims, self.index_cell))
    }

    /// The region map that says whose a label outside its area is, with the home region of
    /// item `i` on it: the region map or, without one, the area items' polygons. `None`:
    /// labels are not kept off other regions (`placement.regions`).
    fn territory(&self, model: &Model, i: usize) -> Option<(&RegionMap, u32)> {
        if model.placement.regions != RegionMode::Strict {
            return None;
        }
        match &self.regions {
            Some(rm) => Some((rm, self.home[i])),
            None => {
                let rm = self.areas.get_or_init(|| area_map(model, self.grid));
                Some((rm.as_ref()?, i as u32 + 1))
            }
        }
    }

    /// The share of the label box `r`, outside the area of item `i`, that lies in other
    /// regions; `None` where the label does not read as the area's (spec §4.8).
    pub fn foreign_share(
        &self,
        model: &Model,
        i: usize,
        r: &Rect,
        buf: &mut Vec<(u32, f64)>,
    ) -> Option<f64> {
        let Some((rm, home)) = self.territory(model, i) else {
            return Some(0.0);
        };
        let it = &model.items[i];
        reads_as_own(r, it.len.offset, it.em(), |r| {
            let s = rm.split(r, home, buf);
            (s.area, s.own, s.foreign)
        })
    }

    /// [`Obstacles::foreign_share`] for the many boxes within `window`.
    pub fn neighbourhood(&self, model: &Model, i: usize, window: &Rect) -> Neighbourhood {
        let it = &model.items[i];
        let sats = self.territory(model, i).map(|(rm, home)| {
            let g = &rm.grid;
            let (c0, c1, r0, r1) = g.cell_range(&window.inflate(maxf(it.len.offset, it.em())));
            let local = GridSpec {
                ox: g.ox + c0 as f64 * g.cell,
                oy: g.oy + r0 as f64 * g.cell,
                cell: g.cell,
                cols: c1 - c0,
                rows: r1 - r0,
            };
            let cells = |test: &dyn Fn(u32) -> bool| {
                let mut cov = Vec::with_capacity(local.cells());
                for row in r0..r1 {
                    let ids = &rm.ids[row * g.cols + c0..row * g.cols + c1];
                    cov.extend(ids.iter().map(|&id| if test(id) { 255 } else { 0 }));
                }
                Sat::from_coverage(local.cols, local.rows, &cov)
            };
            let own = cells(&|id| id == home);
            let foreign = cells(&|id| id != 0 && id != home);
            (local, own, foreign)
        });
        Neighbourhood {
            sats,
            offset: it.len.offset,
            em: it.em(),
        }
    }

    /// Whether a rectangular label of item `i` in the box `r`, not an internal one, covers a
    /// mark that it may not cover: the first of the rules a candidate is tested against (spec
    /// §4.4), for a box without a candidate yet.
    pub fn covers_mark(&self, model: &Model, i: usize, r: &Rect) -> bool {
        let dy = &self.dynamic;
        let hard = |j: usize| {
            if j == i {
                dy.own_mark == OwnMark::Hard
            } else if model.is_lower(i, j) {
                dy.label_lower.is_hard()
            } else {
                dy.label_items.is_hard()
            }
        };
        let covers = |j: usize| hard(j) && model.items[j].shape.overlaps_rect(r);
        self.item_index.find(r, |j| covers(j as usize)).is_some()
    }

    /// The class of the first unlabeled point that the label `v` of `item` with the box `r`
    /// does not hide and that comes nearer to it than its own mark (`d_own`) plus `clear`, at
    /// most the distance between the point's centre and the own mark's reference point (spec
    /// §4.4).
    pub fn point_nearer(
        &self,
        model: &Model,
        item: &Item,
        v: &Variant,
        r: &Rect,
        d_own: f64,
        clear: f64,
    ) -> Option<usize> {
        let own_ref = item.shape.reference();
        let prim = |k: u32| self.prim(model, self.points[k as usize]);
        self.point_index
            .find(&r.inflate(d_own + clear), |k| {
                let prim = prim(k).1;
                let b = prim.bbox();
                // a point entirely under the label is hidden, not a competitor
                if v.hides(r, &b) {
                    return false;
                }
                let sep = if clear > 0.0 {
                    minf(clear, b.center().dist(own_ref))
                } else {
                    0.0
                };
                prim.dist_rect(r) < d_own + sep - EPS
            })
            .map(|k| prim(k).0)
    }

    /// How far the rule holds against the unlabeled points, per item (spec §4.4): in full
    /// when one of the 8 fixed positions (spec §6.1) of the item's first variant keeps clear
    /// of them by its margin. Where none does, its slider positions (spec §6.2) count as
    /// well: in full when one of them keeps clear, else without the margin, which a label
    /// on a leader meets where no place beside the mark does. In a dense field, more than
    /// [`POINTS_FIELD`] points around the mark and more than [`POINTS_CROWD`] per em² within
    /// the reach of its leaders, where a leader would end among as many points, the item's
    /// labels follow the rule for items' marks only. `sliders` gives the boxes of an item's
    /// slider positions ([`crate::generate::slider_boxes`]).
    pub fn set_points_rule(
        &mut self,
        model: &Model,
        variants: &[Vec<Variant>],
        sliders: impl Fn(&Item, &Variant) -> Vec<Rect>,
    ) {
        if self.points.is_empty() {
            return;
        }
        // the points per cell, counted at the first item in a dense field
        let mut field: Option<PointCounts> = None;
        let rule = model
            .items
            .iter()
            .zip(variants)
            .map(|(it, vs)| {
                let Some(v) = vs.first() else {
                    return PointsRule::Off;
                };
                let (hw, hh) = (0.5 * v.w, 0.5 * v.h);
                let margin = it.len.margin;
                let mut fixed = [(Rect::EMPTY, 0.0); 8];
                for (k, f) in fixed.iter_mut().enumerate() {
                    let d = crate::geom::dir_of(45.0 * k as f64);
                    let c = crate::geom::shape::touch_center(&it.shape, it.len.offset, d, hw, hh);
                    let b = Rect::from_center(c, hw, hh);
                    let d_own = it.shape.dist_rect(&b);
                    if self.point_nearer(model, it, v, &b, d_own, margin).is_none() {
                        return PointsRule::Clear;
                    }
                    *f = (b, d_own);
                }
                // no fixed position is clear. In a field too dense for another place to be,
                // that settles it: more points than `POINTS_FIELD` within the margin of one,
                // and more than `POINTS_CROWD` per em² within the reach of its leaders, where
                // a leader would end among as many
                let reach = fixed
                    .iter()
                    .fold(Rect::EMPTY, |r, (b, d)| r.union(&b.inflate(d + margin)));
                let mut n = 0;
                let dense = self.point_index.find(&reach, |_| {
                    n += 1;
                    n > POINTS_FIELD
                });
                if dense.is_some() {
                    let counts = field.get_or_insert_with(|| PointCounts::new(self, model));
                    let leaders = Rect::from_center(
                        it.shape.reference(),
                        it.len.leader_max + hw,
                        it.len.leader_max + hh,
                    );
                    let (n, area) = counts.within(&leaders);
                    let em = it.font.size;
                    if f64::from(n) * em * em > POINTS_CROWD * area {
                        return PointsRule::Off;
                    }
                }
                // the item's slider positions: made only here
                let clear = sliders(it, v).iter().any(|b| {
                    self.point_nearer(model, it, v, b, it.shape.dist_rect(b), margin)
                        .is_none()
                });
                if clear {
                    PointsRule::Clear
                } else {
                    // beside the mark where a place is nearer to it than to every point, else
                    // on a leader: never beside a neighbour's point as if it were its label
                    PointsRule::Nearer
                }
            })
            .collect();
        self.points_rule = rule;
    }

    /// Whether the mark of a less important item (not of the item's group) that the label
    /// `v` of `item` with the box `r` does not hide comes nearer to it than its own mark
    /// (`d_own`) plus `clear`, at most the distance between the two marks' reference points
    /// (spec §4.4).
    pub fn lower_nearer(
        &self,
        model: &Model,
        item: &Item,
        v: &Variant,
        r: &Rect,
        d_own: f64,
        clear: f64,
    ) -> bool {
        let i = item.index;
        let own_ref = item.shape.reference();
        self.item_index
            .find(&r.inflate(d_own + clear), |j| {
                let j = j as usize;
                if j == i || !model.is_lower(i, j) || model.group_rep(j) == Some(i) {
                    return false;
                }
                let sj = &model.items[j].shape;
                // a mark entirely under the label is hidden, not a competitor
                if v.hides(r, &sj.bbox()) && sj.overlaps_rect(r) {
                    return false;
                }
                let sep = if clear > 0.0 {
                    minf(clear, sj.reference().dist(own_ref))
                } else {
                    0.0
                };
                sj.dist_rect(r) < d_own + sep - EPS
            })
            .is_some()
    }

    /// Whether the rule holds against the marks of less important items that labels may
    /// cover (`avoid.label.lower_items` given and not hard), per item (spec §4.4): when one
    /// of the 8 fixed positions (spec §6.1) of the item's first variant hides or keeps clear
    /// of them by its margin. Among marks so dense that none does, no place beside the mark
    /// could, and the item's labels follow the rule for the marks they may not cover only.
    pub fn set_lower_rule(&mut self, model: &Model, variants: &[Vec<Variant>]) {
        if !self.dynamic.lower_cover || !model.placement.own_nearest {
            return;
        }
        let rule = model
            .items
            .iter()
            .zip(variants)
            .map(|(it, vs)| {
                let Some(v) = vs.first() else {
                    return false;
                };
                let (hw, hh) = (0.5 * v.w, 0.5 * v.h);
                (0..8).any(|k| {
                    let d = crate::geom::dir_of(45.0 * k as f64);
                    let c = crate::geom::shape::touch_center(&it.shape, it.len.offset, d, hw, hh);
                    let b = Rect::from_center(c, hw, hh);
                    let d_own = it.shape.dist_rect(&b);
                    !self.lower_nearer(model, it, v, &b, d_own, it.len.margin)
                })
            })
            .collect();
        self.lower_rule = rule;
    }

    /// Whether distant candidates get free-space seeds (`placement.free_space_seeds`,
    /// spec §4.7): always, never, or (`auto`) with a region map only, where the seeds lie
    /// in open space.
    pub fn free_space_seeds(&self, model: &Model) -> bool {
        match model.placement.free_space_seeds {
            SeedMode::On => true,
            SeedMode::Off => false,
            SeedMode::Auto => self.regions.is_some(),
        }
    }

    /// The free space of the obstacles prepared from `model`. Only free-space seeds of
    /// distant candidates need it, so it is computed on first use.
    pub fn free_space(&self, model: &Model) -> &FreeSpace {
        self.free.get_or_init(|| free_space(model, self))
    }
}

/// Most grid cells (spec §4.1): enough for any practical canvas, and SAT sums of `u8`
/// coverage stay exact (below 2³² / 255 ≈ 16.8 M cells).
const MAX_GRID_CELLS: f64 = 16_000_000.0;

/// Most cells of the grids of all classes together: tables of 256 MB.
const MAX_CLASS_CELLS: f64 = 64_000_000.0;

/// Names that are no class with a grid of its own.
const NO_CLASS: [&str; 5] = ["ignore", "items", "labels", "leaders", "canvas_edge"];

/// [`Obstacles::covered_len`] tests all samples at once for cells without coverage, half as
/// many after a run with some, down to this many, and twice as many after one without any.
const COVER_RUN: usize = 8;

/// The grid over the working extent (spec §4.1): cells of `solver.grid_cell`, else of
/// `clamp(min_font / 4, 1, 4)` grown (by factors of 1.25) until the grids of `n` classes
/// have few enough cells. An error where they cannot.
fn grid_of(model: &Model, min_font: f64, n: usize) -> Result<GridSpec, Issue> {
    let (w, h) = (model.extent.w(), model.extent.h());
    if !(w.is_finite() && h.is_finite()) {
        let message = format!("the working extent ({w} × {h} px) is not finite");
        return Err(Issue::new("", "limit", message));
    }
    let most = minf(MAX_GRID_CELLS, MAX_CLASS_CELLS / n.max(1) as f64);
    let cells = |c: f64| maxf((w / c).ceil(), 1.0) * maxf((h / c).ceil(), 1.0);
    let cell = match model.grid_cell {
        Some(c) if cells(c) > most => {
            let of = match most < MAX_GRID_CELLS {
                true => format!(" for each of {n} obstacle classes"),
                false => String::new(),
            };
            let message = format!(
                "the grid would have {} cells (at most {}{of}): use a larger solver.grid_cell",
                cells(c),
                most.floor()
            );
            return Err(Issue::new("/solver/grid_cell", "limit", message));
        }
        Some(c) => c,
        None => {
            let mut c = (min_font / 4.0).clamp(1.0, 4.0);
            if cells(c) > most {
                c = maxf(c, (w * h / most).sqrt());
                while cells(c) > most {
                    c *= 1.25;
                }
            }
            c
        }
    };
    Ok(GridSpec::covering(&model.extent, cell))
}

/// The classes that a raster can give (`ignore` is none).
fn raster_classes(r: &RasterSrc) -> Vec<&str> {
    match &r.opts.mode {
        RasterMode::ClassMap {
            palette,
            unmatched_ink,
            ..
        } => {
            let ink = unmatched_ink.then_some("ink");
            palette.iter().map(|(_, c)| &**c).chain(ink).collect()
        }
        _ => vec![&r.opts.class],
    }
}

/// The obstacles of a model whose smallest font has `min_font` px. An error where the grid
/// would be too large.
pub fn prepare(model: &Model, min_font: f64) -> Result<Obstacles, Issue> {
    const INDEX_CELLS: f64 = 262_144.0;
    // class names: a grid for each that the sources can give
    let has_grid = |c: &&str| !NO_CLASS.contains(c);
    let mut names: BTreeSet<&str> = BTreeSet::new();
    names.extend(model.vector.iter().map(|(c, _)| &**c).filter(has_grid));
    let mut possible = names.clone();
    possible.extend((model.rasters.iter().flat_map(raster_classes)).filter(has_grid));
    let grid = grid_of(model, min_font, possible.len())?;
    // (of several rasters in a class, the largest coverage)
    let mut raster_cov: Vec<(String, Vec<u8>)> = Vec::new();
    let rgrid = la_raster::GridSpec {
        origin_x: grid.ox,
        origin_y: grid.oy,
        cell: grid.cell,
        cols: grid.cols,
        rows: grid.rows,
    };
    for r in &model.rasters {
        let place = la_raster::RasterPlacement {
            scale: r.opts.scale,
            offset: [r.opts.offset.x, r.opts.offset.y],
        };
        for cc in la_raster::process(&r.img, &r.opts.mode, &r.opts.class, &place, &rgrid) {
            if cc.coverage.len() != grid.cells() || !has_grid(&&*cc.class) {
                continue;
            }
            match raster_cov.iter_mut().find(|(c, _)| *c == cc.class) {
                Some((_, all)) => {
                    let all = all.iter_mut().zip(cc.coverage);
                    all.for_each(|(a, b)| *a = b.max(*a));
                }
                None => raster_cov.push((cc.class, cc.coverage)),
            }
        }
    }
    let backdrop = if model.weights.contrast > 0.0 && !model.rasters.is_empty() {
        let layers: Vec<(&la_raster::Rgba, la_raster::RasterPlacement)> = model
            .rasters
            .iter()
            .map(|r| {
                (
                    &r.img,
                    la_raster::RasterPlacement {
                        scale: r.opts.scale,
                        offset: [r.opts.offset.x, r.opts.offset.y],
                    },
                )
            })
            .collect();
        let bg = Backdrop::grid_of(&grid);
        let bgrid = la_raster::GridSpec {
            origin_x: bg.ox,
            origin_y: bg.oy,
            cell: bg.cell,
            cols: bg.cols,
            rows: bg.rows,
        };
        Backdrop::new(
            bg,
            &la_raster::backdrop_luma(&layers, model.background, &bgrid),
        )
    } else {
        None
    };
    // the region map and the home of every item (spec §4.8)
    let regions = if model.placement.regions != RegionMode::Off {
        RegionMap::new(grid, &model.region_fills)
    } else {
        None
    };
    let home: Vec<u32> = match &regions {
        Some(rm) => {
            let at: Vec<P> = model.items.iter().map(|it| it.shape.reference()).collect();
            let under = regions_at(&model.region_fills, &at, &rm.grid.extent());
            let own = |(i, it): (usize, &crate::model::Item)| {
                let named = it.region.as_ref().and_then(|n| model.region_ids.get(n));
                named.map_or_else(|| rm.home(under[i], at[i], &it.shape.bbox()), |&r| r)
            };
            model.items.iter().enumerate().map(own).collect()
        }
        None => vec![0; model.items.len()],
    };
    names.extend(raster_cov.iter().map(|(c, _)| &**c));
    let pol = |map: &serde_json::Map<String, Value>, k: &str| -> AvoidW {
        AvoidW::parse(map.get(k))
            .or_else(|| AvoidW::parse(map.get("*")))
            .unwrap_or(AvoidW::Soft(1.0))
    };
    let mut classes: Vec<Class> = names
        .iter()
        .map(|n| Class {
            name: n.to_string(),
            label: pol(&model.avoid_label, n),
            leader: pol(&model.avoid_leader, n),
            sat: None,
            has_prims: false,
            has_raster: false,
        })
        .collect();
    let class_of = |n: &str, classes: &[Class]| classes.iter().position(|c| c.name == n);
    // collect the exact primitives of the classes that matter, then rasterize them per
    // class into masks
    let mut prims = Vec::new();
    // consecutive primitives mostly share their class (and its name)
    let mut last: Option<(&std::sync::Arc<str>, Option<usize>)> = None;
    for (k, (cname, _)) in model.vector.iter().enumerate() {
        let ci = match last {
            Some((n, ci)) if std::sync::Arc::ptr_eq(n, cname) => ci,
            _ => class_of(cname, &classes),
        };
        last = Some((cname, ci));
        let Some(ci) = ci else {
            continue;
        };
        let c = &classes[ci];
        if c.label == AvoidW::Ignore && c.leader == AvoidW::Ignore {
            continue;
        }
        prims.push((ci, k));
    }
    for (ci, m) in rasterize_classes(grid, classes.len(), model, &prims)
        .into_iter()
        .enumerate()
    {
        if let Some(m) = m {
            classes[ci].has_prims = true;
            classes[ci].sat = Some(m.into_sat());
        }
    }
    // merge raster coverage (max with vector coverage)
    for (cname, cov) in raster_cov {
        let Some(ci) = class_of(&cname, &classes) else {
            continue;
        };
        classes[ci].has_raster = true;
        let merged: Vec<u8> = match &classes[ci].sat {
            Some(s) => (0..grid.cells())
                .map(|i| s.cell(i % grid.cols, i / grid.cols).max(cov[i]))
                .collect(),
            None => cov,
        };
        classes[ci].sat = Some(Sat::from_coverage(grid.cols, grid.rows, &merged));
    }
    // dynamic/reserved policies
    let own_mark = match model.avoid_label.get("own_mark") {
        Some(Value::String(s)) if s == "ignore" => OwnMark::Ignore,
        Some(Value::String(s)) if s.starts_with("partial:") => {
            OwnMark::Partial(s[8..].parse().unwrap_or(0.0))
        }
        _ => OwnMark::Hard,
    };
    // lower_items: the policy for the marks of less important items, `items` when not given
    let lower = |map: &serde_json::Map<String, Value>| -> AvoidW {
        AvoidW::parse(map.get("lower_items")).unwrap_or_else(|| pol(map, "items"))
    };
    let dynamic = Dynamic {
        label_labels: pol(&model.avoid_label, "labels"),
        label_items: pol(&model.avoid_label, "items"),
        label_lower: lower(&model.avoid_label),
        label_edge: if model.label_area.is_some() {
            pol(&model.avoid_label, "canvas_edge")
        } else {
            AvoidW::Ignore
        },
        leader_leaders: pol(&model.avoid_leader, "leaders"),
        leader_labels: pol(&model.avoid_leader, "labels"),
        leader_items: pol(&model.avoid_leader, "items"),
        leader_lower: lower(&model.avoid_leader),
        lower_cover: !matches!(
            AvoidW::parse(model.avoid_label.get("lower_items")),
            None | Some(AvoidW::Hard)
        ),
        own_mark,
    };
    // indexes
    let n_items = model.items.len().max(1) as f64;
    let ext_area = maxf(model.extent.area(), 1.0);
    let index_cell = (ext_area / n_items).sqrt().clamp(16.0, 128.0);
    // canvases far larger than any picture (coordinates in metres): at most `INDEX_CELLS`
    // buckets or so, and labels that lie in a few of them, not in thousands
    let index_cell = maxf(
        index_cell,
        maxf((ext_area / INDEX_CELLS).sqrt(), min_font / 4.0),
    );
    let prim_ix = OnceLock::new();
    let item_index = StaticIndex::new(
        (model.items.iter())
            .map(|it| it.mark().map_or(Rect::EMPTY, Shape::bbox))
            .collect(),
        &model.extent,
        index_cell,
    );
    let points = unlabeled_points(model, &classes, &prims, || {
        prim_ix.get_or_init(|| prim_index(model, &prims, index_cell))
    });
    let point_index = StaticIndex::new(
        points
            .iter()
            .map(|&k| model.vector[prims[k as usize].1].1.bbox())
            .collect(),
        &model.extent,
        index_cell,
    );
    let item_occ = if dynamic.label_items.is_hard()
        && dynamic.label_lower.is_hard()
        && dynamic.own_mark == OwnMark::Hard
    {
        let mut occ = crate::grid::occupancy::Occupancy::new(&model.extent);
        for s in model.items.iter().filter_map(Item::mark) {
            occ.mark_shape(s);
        }
        // static from here on: O(1) window queries
        occ.freeze();
        (!occ.is_empty()).then_some(occ)
    } else {
        None
    };
    Ok(Obstacles {
        grid,
        classes,
        dynamic,
        prims,
        prim_ix,
        points,
        point_index,
        points_rule: Vec::new(),
        lower_rule: Vec::new(),
        line_items: model
            .items
            .iter()
            .filter_map(|it| {
                let l = it.line.as_ref()?;
                let bb = l.bbox().inflate(0.5 * l.width);
                Some((it.index as u32, bb, it.label.text()))
            })
            .collect(),
        item_index,
        item_occ,
        items_sat: OnceLock::new(),
        own: (0..model.items.len()).map(|_| OnceLock::new()).collect(),
        backdrop,
        regions,
        home,
        areas: OnceLock::new(),
        free: OnceLock::new(),
        label_area: model.label_area,
        leader_area: model.leader_area,
        index_cell,
    })
}

/// The polygons of the area items as a region map, the smaller ones on top.
fn area_map(model: &Model, grid: GridSpec) -> Option<RegionMap> {
    // (item, its polygon, the size of that)
    let areas: Vec<_> = (model.items.iter())
        .filter_map(|it| match &it.area.as_ref()?.shape {
            Shape::Polygon(p) => Some((it.index, p, polygon::area(&p.rings, false))),
            _ => None,
        })
        .collect();
    let mut order: Vec<usize> = (0..areas.len()).collect();
    crate::sort::sort_by(&mut order, |&a, &b| {
        crate::math::cmp_f64(areas[b].2, areas[a].2)
    });
    let fills = order.into_iter().map(|k| RegionFill {
        region: areas[k].0 as u32 + 1,
        rings: areas[k].1.rings.to_vec(),
        even_odd: false,
    });
    RegionMap::new(grid, &fills.collect::<Vec<_>>())
}

fn prim_index(model: &Model, prims: &[(usize, usize)], cell: f64) -> StaticIndex {
    let boxes = prims.iter().map(|&(_, i)| model.vector[i].1.bbox());
    StaticIndex::new(boxes.collect(), &model.extent, cell)
}

/// The primitives that are unlabeled points (spec §4.4, own mark nearest): the discs of vector
/// layers and the closed shapes of class `points` (the circles and markers an SVG background
/// puts there), of classes labels do not ignore, whose centre lies at least 0.5 px from every
/// item's reference point (a point drawn under an item's mark is that mark). Empty without
/// any, or without `placement.own_nearest: true`.
fn unlabeled_points<'i>(
    model: &Model,
    classes: &[Class],
    prims: &[(usize, usize)],
    index: impl FnOnce() -> &'i StaticIndex,
) -> Vec<u32> {
    if !model.placement.own_nearest_points {
        return Vec::new();
    }
    let mut flag: Vec<bool> = prims
        .iter()
        .map(|&(ci, i)| {
            let class = &classes[ci];
            class.label != AvoidW::Ignore
                && match &model.vector[i].1 {
                    Prim::Disc { .. } => true,
                    Prim::Polygon { .. } | Prim::Rect(_) | Prim::Shape(_) => class.name == "points",
                    Prim::Polyline { .. } => false,
                }
        })
        .collect();
    if !flag.iter().any(|&f| f) {
        return Vec::new();
    }
    // the points drawn at an item's reference point are its mark (items are fewer than points)
    let index = index();
    let mut buf = Vec::new();
    for it in &model.items {
        let c = it.shape.reference();
        index.query(&Rect::from_center(c, 0.5, 0.5), &mut buf);
        for &k in &buf {
            let k = k as usize;
            if flag[k] && model.vector[prims[k].1].1.bbox().center().dist(c) < 0.5 {
                flag[k] = false;
            }
        }
    }
    let points = (0u32..).zip(flag).filter(|&(_, f)| f);
    points.map(|(k, _)| k).collect()
}

/// Distance transform of the static hard obstacles (incl. item marks when labels must
/// avoid them, and the outside of the label area) and its local maxima.
fn free_space(model: &Model, obs: &Obstacles) -> FreeSpace {
    let (grid, classes, dynamic, index_cell) =
        (obs.grid, &obs.classes, &obs.dynamic, obs.index_cell);
    let mut hard_mask = MaskRaster::new(grid);
    if dynamic.label_items.is_hard() {
        for s in model.items.iter().filter_map(Item::mark) {
            hard_mask.shape(s);
        }
    }
    let hard_cov = hard_mask.into_coverage();
    let hard_classes: Vec<usize> = (0..classes.len())
        .filter(|&i| classes[i].label.is_hard())
        .collect();
    let la = model.label_area;
    // on a region map, the free space is the open space (spec §4.8): seeds lie in the sea
    let regions = obs.regions.as_ref().map(|rm| &rm.ids);
    let dt = distance_transform(&grid, |i| {
        if hard_cov[i] > 0 || regions.is_some_and(|ids| ids[i] != 0) {
            return true;
        }
        let (c, r) = (i % grid.cols, i / grid.cols);
        for &k in &hard_classes {
            if let Some(s) = &classes[k].sat {
                if s.cell(c, r) > 0 {
                    return true;
                }
            }
        }
        match la {
            Some(a) => !a.contains_point(grid.cell_center(c, r)),
            None => false,
        }
    });
    let seeds = dt_maxima(&grid, &dt, model.default_em * 0.4);
    let seed_index = StaticIndex::new(
        seeds
            .iter()
            .map(|s| Rect::from_center(s.0, 0.0, 0.0))
            .collect(),
        &model.extent,
        index_cell * 2.0,
    );
    FreeSpace {
        dt,
        seeds,
        seed_index,
    }
}

/// Masks of the classes `0..n_classes` from their primitives (`None` for a class without
/// any). Rasterizing only sets bits, so chunks of primitives are rasterized into masks of
/// their own (in parallel with the `parallel` feature) and merged by bitwise or: the
/// result does not depend on the split.
fn rasterize_classes(
    grid: GridSpec,
    n_classes: usize,
    model: &Model,
    prims: &[(usize, usize)],
) -> Vec<Option<MaskRaster>> {
    let chunks = match prims.len() / 2048 {
        0 | 1 => 1,
        n => crate::par::threads().min(n),
    };
    let len = prims.len().div_ceil(chunks).max(1);
    let parts = crate::par::map(chunks, 2, |k| {
        let mut masks: Vec<Option<MaskRaster>> = (0..n_classes).map(|_| None).collect();
        for &(ci, i) in &prims[(k * len).min(prims.len())..((k + 1) * len).min(prims.len())] {
            let mask = masks[ci].get_or_insert_with(|| MaskRaster::new(grid));
            rasterize_prim(mask, &model.vector[i].1);
        }
        masks
    });
    let mut out: Vec<Option<MaskRaster>> = (0..n_classes).map(|_| None).collect();
    for part in parts {
        for (ci, m) in part.into_iter().enumerate() {
            if let Some(m) = m {
                match &mut out[ci] {
                    Some(o) => o.or_from(&m),
                    None => out[ci] = Some(m),
                }
            }
        }
    }
    out
}

/// Whether a primitive rasterized into `sat` can overlap or touch `r`: no exact test is needed
/// when none does. Every point of a primitive in the grid has a cell that the primitive covers
/// or touches less than half a cell away.
pub fn may_meet(grid: &GridSpec, sat: &Sat, r: &Rect) -> bool {
    let around = r.inflate(grid.cell);
    !grid.extent().contains_rect(&around) || sat.any(grid, &around)
}

fn rasterize_prim(m: &mut MaskRaster, p: &Prim) {
    match p {
        Prim::Disc { c, r } => m.disc(*c, *r),
        Prim::Rect(r) => m.rect(r.x0, r.y0, r.x1, r.y1),
        Prim::Polygon {
            rings, even_odd, ..
        } => m.polygon(rings, *even_odd),
        Prim::Polyline { points, hw, closed } => {
            let n = points.len();
            if n == 1 {
                m.disc(points[0], *hw);
            }
            for i in 0..n.saturating_sub(1) {
                m.capsule(points[i], points[i + 1], *hw);
            }
            if *closed && n > 2 {
                m.capsule(points[n - 1], points[0], *hw);
            }
        }
        Prim::Shape(s) => m.shape(s),
    }
}

impl Prim {
    /// The open rectangle overlaps the primitive's interior.
    pub fn overlaps_rect(&self, r: &Rect) -> bool {
        match self {
            Prim::Disc { c, r: rad } => {
                if *rad <= EPS {
                    r.inflate(-EPS).contains_point(*c)
                } else {
                    r.dist_point(*c) < rad - EPS
                }
            }
            Prim::Rect(b) => b.overlaps(r),
            Prim::Polygon {
                rings,
                even_odd,
                bbox,
            } => polygon::overlaps_rect(rings, *even_odd, bbox, r),
            Prim::Polyline { points, hw, closed } => {
                let n = points.len();
                let segs = n.saturating_sub(1) + if *closed && n > 2 { 1 } else { 0 };
                for i in 0..segs {
                    let a = points[i];
                    let b = points[(i + 1) % n];
                    if *hw <= EPS {
                        if seg_overlaps_rect(a, b, r) {
                            return true;
                        }
                    } else if dist_seg_rect(a, b, r) < hw - EPS {
                        return true;
                    }
                }
                n == 1 && r.dist_point(points[0]) < hw - EPS
            }
            Prim::Shape(s) => s.overlaps_rect(r),
        }
    }

    /// Distance between the rectangle and the primitive (0 if they overlap or touch).
    pub fn dist_rect(&self, r: &Rect) -> f64 {
        match self {
            Prim::Disc { c, r: rad } => maxf(r.dist_point(*c) - rad, 0.0),
            Prim::Rect(b) => b.dist_rect(r),
            Prim::Polygon {
                rings,
                even_odd,
                bbox,
            } => polygon::dist_rect(rings, *even_odd, bbox, r),
            Prim::Polyline { points, hw, closed } => {
                let n = points.len();
                let segs = n.saturating_sub(1) + if *closed && n > 2 { 1 } else { 0 };
                let mut m = if n == 1 {
                    r.dist_point(points[0])
                } else {
                    f64::INFINITY
                };
                for i in 0..segs {
                    m = minf(m, dist_seg_rect(points[i], points[(i + 1) % n], r));
                }
                maxf(m - hw, 0.0)
            }
            Prim::Shape(s) => s.dist_rect(r),
        }
    }

    /// Distance between segment `ab` and the primitive (0 if they intersect).
    pub fn dist_segment(&self, a: P, b: P) -> f64 {
        match self {
            Prim::Disc { c, r } => maxf(dist_point_seg(*c, a, b) - r, 0.0),
            Prim::Rect(rect) => dist_seg_rect(a, b, rect),
            Prim::Polygon {
                rings, even_odd, ..
            } => polygon::dist_segment(rings, *even_odd, a, b),
            Prim::Polyline { points, hw, closed } => {
                let n = points.len();
                let segs = n.saturating_sub(1) + if *closed && n > 2 { 1 } else { 0 };
                let mut m = f64::INFINITY;
                for i in 0..segs {
                    m = minf(
                        m,
                        crate::geom::seg_seg_dist(a, b, points[i], points[(i + 1) % n]),
                    );
                }
                if n == 1 {
                    m = dist_point_seg(points[0], a, b);
                }
                maxf(m - hw, 0.0)
            }
            Prim::Shape(s) => s.dist_segment(a, b),
        }
    }
}

impl Obstacles {
    /// Covered area (px²) of `r` by the marks of all `items` except `i`.
    pub fn other_items_covered(&self, items: &[Item], i: usize, r: &Rect) -> f64 {
        let sat = self.items_sat.get_or_init(|| {
            let mut m = MaskRaster::new(self.grid);
            for s in items.iter().filter_map(Item::mark) {
                m.shape(s);
            }
            m.into_sat()
        });
        let all = sat.covered_area(&self.grid, r);
        if all <= 0.0 {
            return 0.0;
        }
        maxf(all - self.own_covered(items, i, r), 0.0)
    }

    /// Covered area (px²) of `r` by the mark of item `j` of `items`.
    pub fn own_covered(&self, items: &[Item], j: usize, r: &Rect) -> f64 {
        let own = self.own[j].get_or_init(|| {
            let (grid, cell) = (&self.grid, self.grid.cell);
            let shape = &items[j].shape;
            let (c0, c1, r0, r1) = grid.cell_range(&shape.bbox().inflate(cell));
            let local = GridSpec {
                ox: grid.ox + c0 as f64 * cell,
                oy: grid.oy + r0 as f64 * cell,
                cell,
                cols: (c1 - c0).max(1),
                rows: (r1 - r0).max(1),
            };
            let mut m = MaskRaster::new(local);
            m.shape(shape);
            Box::new((local, m.into_sat()))
        });
        own.1.covered_area(&own.0, r)
    }

    /// Mean class coverage (0..1) sampled along segment `ab` once per cell length, times
    /// the length.
    pub fn covered_len(&self, sat: &Sat, a: P, b: P) -> f64 {
        covered_len(&self.grid, sat, a, b)
    }

    /// How much of the segment `ab` lies over cells the class covers at all, sampled once
    /// per cell length.
    pub fn touched_len(&self, sat: &Sat, a: P, b: P) -> f64 {
        let grid = &self.grid;
        let (cols, rows) = (grid.cols as f64, grid.rows as f64);
        let len = a.dist(b);
        let n = ((len / grid.cell).ceil() as usize).max(1);
        let hits = (0..n)
            .filter(|&k| {
                let (u, v) = grid.to_cell(a.lerp(b, (k as f64 + 0.5) / n as f64));
                u >= 0.0 && v >= 0.0 && u < cols && v < rows && sat.cell(u as usize, v as usize) > 0
            })
            .count();
        len * hits as f64 / n as f64
    }
}

/// [`Obstacles::covered_len`] for the table `sat` of a class on `grid`.
fn covered_len(grid: &GridSpec, sat: &Sat, a: P, b: P) -> f64 {
    let len = a.dist(b);
    if len <= 0.0 || !sat.nonempty {
        return 0.0;
    }
    let step = grid.cell;
    let n = ((len / step).ceil() as usize).max(1);
    // only the samples that can fall on the grid (the others never count; the margin
    // of one cell absorbs rounding)
    let area = grid.extent().inflate(step);
    let (k0, k1) = crate::geom::sample_range_in_rect(a, b, n, &area);
    let (cols, rows) = (grid.cols as f64, grid.rows as f64);
    let cell_at = |k: usize| grid.to_cell(a.lerp(b, (k as f64 + 0.5) / n as f64));
    let mut acc = 0.0;
    let mut k = k0;
    let mut run = (k1.saturating_sub(k0)).max(COVER_RUN);
    while k < k1 {
        // A run of samples: each coordinate goes one way along the segment, so the run
        // stays in the cells between its first and its last sample. Where the class
        // covers none of them (or they are off the grid), the run adds nothing.
        let end = (k + run).min(k1);
        if end - k > 2 {
            let ((ua, va), (ub, vb)) = (cell_at(k), cell_at(end - 1));
            let (u0, u1, v0, v1) = (minf(ua, ub), maxf(ua, ub), minf(va, vb), maxf(va, vb));
            if u0.is_finite() && u1.is_finite() && v0.is_finite() && v1.is_finite() {
                let off = u1 < 0.0 || v1 < 0.0 || u0 >= cols || v0 >= rows;
                if off
                    || sat.block(
                        maxf(u0, 0.0) as usize,
                        (u1 as usize).min(grid.cols - 1) + 1,
                        maxf(v0, 0.0) as usize,
                        (v1 as usize).min(grid.rows - 1) + 1,
                    ) == 0
                {
                    k = end;
                    run *= 2;
                    continue;
                }
            }
            if run > COVER_RUN {
                run = (run / 2).max(COVER_RUN);
                continue;
            }
        }
        while k < end {
            let (u, v) = cell_at(k);
            if u >= 0.0 && v >= 0.0 && u < cols && v < rows {
                acc += sat.cell(u as usize, v as usize) as f64 / 255.0;
            }
            k += 1;
        }
    }
    acc * len / n as f64
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::geom::shape::Shape;
    use la_expr::det_math::Pcg32;

    /// The coverage around a rectangle tells of every primitive that the exact tests find in it.
    #[test]
    fn may_meet_misses_no_primitive() {
        let mut rng = Pcg32::new(11);
        let mut any =
            |lo: f64, hi: f64| lo + (hi - lo) * f64::from(rng.next_below(1 << 20)) / 1048576.0;
        let (mut met, mut spared) = (0, 0);
        for k in 0..1500 {
            let grid = GridSpec {
                ox: -3.0,
                oy: 2.0,
                cell: any(1.0, 4.0),
                cols: 40,
                rows: 30,
            };
            // from hairlines and dots to shapes of many cells, some beyond the grid
            let size = [0.0, 0.05, 0.4, 2.0, 15.0][k % 5];
            let c = P::new(any(-20.0, 140.0), any(-20.0, 110.0));
            let mut points = |n: usize, d: f64| -> Vec<P> {
                (0..n).map(|_| c + P::new(any(-d, d), any(-d, d))).collect()
            };
            let prim = match k % 7 {
                0 => Prim::Disc { c, r: size },
                1 => Prim::Rect(Rect::from_center(c, size, 0.3)),
                2 => Prim::Polyline {
                    points: points(1 + k % 4, 30.0),
                    hw: size,
                    closed: k % 2 == 0,
                },
                3 | 4 => {
                    let ring = points(3 + k % 5, 0.1 + 2.0 * size);
                    Prim::Polygon {
                        bbox: crate::geom::bbox_of(&ring),
                        rings: vec![ring].into(),
                        even_odd: k % 2 == 0,
                    }
                }
                5 => Prim::Shape(Shape::ellipse(
                    c,
                    0.1 + 3.0 * size,
                    0.1 + size,
                    any(0.0, 180.0),
                )),
                _ => Prim::Shape(Shape::rect(
                    c,
                    0.1 + size,
                    0.2 + 2.0 * size,
                    0.3 * size,
                    any(0.0, 90.0),
                )),
            };
            let mut mask = MaskRaster::new(grid);
            rasterize_prim(&mut mask, &prim);
            let sat = mask.into_sat();
            for _ in 0..40 {
                let at = c + P::new(any(-30.0, 30.0), any(-30.0, 30.0));
                let r = Rect::from_center(at, any(0.1, 12.0), any(0.1, 6.0));
                let hit = prim.overlaps_rect(&r) || prim.dist_rect(&r) <= 0.0;
                if may_meet(&grid, &sat, &r) {
                    met += usize::from(hit);
                } else {
                    assert!(!hit, "{prim:?} in {r:?}, cell {}", grid.cell);
                    spared += 1;
                }
            }
        }
        assert!(met > 5000 && spared > 5000, "{met} {spared}");
    }

    /// Every sample of the segment, one by one.
    fn covered_len_ref(grid: &GridSpec, sat: &Sat, a: P, b: P) -> f64 {
        let len = a.dist(b);
        if len <= 0.0 {
            return 0.0;
        }
        let n = ((len / grid.cell).ceil() as usize).max(1);
        let mut acc = 0.0;
        for k in 0..n {
            let (u, v) = grid.to_cell(a.lerp(b, (k as f64 + 0.5) / n as f64));
            if u >= 0.0 && v >= 0.0 && u < grid.cols as f64 && v < grid.rows as f64 {
                acc += sat.cell(u as usize, v as usize) as f64 / 255.0;
            }
        }
        acc * len / n as f64
    }

    /// Skipping the runs of samples in cells without coverage leaves the sum as it is, bit
    /// for bit: on sparse and dense coverage, for segments along the axes and across, on
    /// the grid, through its edges and off it.
    #[test]
    fn covered_len_sums_every_sample() {
        let grid = GridSpec {
            ox: -3.0,
            oy: 2.0,
            cell: 2.5,
            cols: 60,
            rows: 40,
        };
        let mut rng = Pcg32::new(5);
        for filled in [12, 300, 2400] {
            let mut cov = vec![0u8; 60 * 40];
            for _ in 0..filled {
                cov[rng.next_below(2400) as usize] = 1 + rng.next_below(255) as u8;
            }
            let sat = Sat::from_coverage(60, 40, &cov);
            let mut hits = 0;
            for t in 0..3000 {
                let mut p = || P::new(rng.next_f64() * 230.0 - 40.0, rng.next_f64() * 170.0 - 30.0);
                let (a, mut b) = (p(), p());
                match t % 4 {
                    0 => b.x = a.x,
                    1 => b.y = a.y,
                    _ => {}
                }
                let (got, want) = (
                    covered_len(&grid, &sat, a, b),
                    covered_len_ref(&grid, &sat, a, b),
                );
                assert_eq!(
                    got.to_bits(),
                    want.to_bits(),
                    "{a:?} {b:?}: {got} vs {want}"
                );
                hits += usize::from(want > 0.0);
            }
            assert!(
                hits > 100 && (filled > 12 || hits < 2900),
                "{filled}: {hits}"
            );
        }
    }
}
