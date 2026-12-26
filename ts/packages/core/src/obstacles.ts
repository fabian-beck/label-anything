/**
 * Obstacle preparation (spec §4): class policies, coverage grids with SATs, exact
 * primitive indexes and the distance transform of the static hard classes; port of
 * `rust/crates/la-core/src/obstacles.rs`.
 *
 * @module
 */

import {
  EPS,
  P,
  Rect,
  dirOf,
  distPointSegXY,
  distSegRectXY,
  rectDistPointXY,
  SAMPLES,
  sampleRangeInRect,
  segOverlapsRectXY,
  segSegDistXY,
} from "./geom/index.js";
import * as polygon from "./geom/polygon.js";
import { distanceTransform, dtMaxima, type Seed } from "./grid/dt.js";
import { Backdrop, GridSpec, Sat } from "./grid/index.js";
import { Occupancy } from "./grid/occupancy.js";
import { type RegionFill, RegionMap, type SplitScratch, regionsAt } from "./grid/regions.js";
import { MaskRaster } from "./grid/raster.js";
import { fmtF64, get, parseRustF64 } from "./json.js";
import { clampf, cmpF64, cmpStr, len2d, maxf, minf, toIndex } from "./math.js";
import { type Shape, touchCenter } from "./geom/shape.js";
import type { Variant } from "./labels.js";
import { BuildError, type Item, type Model, type Prim, type RasterSrc, RegionMode, SeedMode, labelText, primBboxInto } from "./model/index.js";
import { IdList, StaticIndex } from "./spatial.js";

/**
 * How far the rule of the own mark nearest holds against the unlabeled points for an item
 * (spec §4.4, {@link Obstacles.setPointsRule}; Rust `enum PointsRule`). `Off`: the points
 * around the mark are a dense field ({@link POINTS_FIELD}, {@link POINTS_CROWD}), no rule.
 * `Nearer`: no place beside the mark keeps clear of the points by the margin, the rule
 * without the margin, which a label on a leader meets where no place beside the mark does.
 * `Clear`: some place keeps clear of the points by the margin, the rule in full.
 */
export const PointsRule = { Off: 0, Nearer: 1, Clear: 2 } as const;
export type PointsRule = (typeof PointsRule)[keyof typeof PointsRule];

/**
 * The most unlabeled points around an item's mark, within the margin of its fixed positions,
 * for which the rule against them can hold when no fixed position keeps clear (spec §4.4):
 * a denser field is one where no place beside the mark could meet it (Rust `POINTS_FIELD`).
 */
export const POINTS_FIELD = 64;

/**
 * The most unlabeled points per em² within the reach of an item's leaders for which a leader
 * can end clear of them (spec §4.4): where more lie there and more than {@link POINTS_FIELD}
 * around the mark, no place for a label of the item could meet the rule (Rust `POINTS_CROWD`).
 */
export const POINTS_CROWD = 1;

/**
 * The unlabeled points per cell of a grid of 8 × 8 grid cells (spec §4.4), as a summed-area
 * table: how many lie within the reach of an item's leaders (Rust `struct PointCounts`).
 */
class PointCounts {
  private readonly grid: GridSpec;
  /** `(rows + 1) × (cols + 1)` prefix sums, row-major. */
  private readonly sums: Uint32Array;

  constructor(g: GridSpec, boxes: Float64Array, points: readonly number[]) {
    const grid = new GridSpec(g.ox, g.oy, 8 * g.cell, Math.ceil(g.cols / 8), Math.ceil(g.rows / 8));
    const w = grid.cols + 1;
    const sums = new Uint32Array(w * (grid.rows + 1));
    for (const k of points) {
      // each in the cell of its centre; none outside the grid
      const u = ((boxes[4 * k]! + boxes[4 * k + 2]!) * 0.5 - grid.ox) / grid.cell;
      const v = ((boxes[4 * k + 1]! + boxes[4 * k + 3]!) * 0.5 - grid.oy) / grid.cell;
      if (u >= 0 && v >= 0 && u < grid.cols && v < grid.rows) {
        const i = (Math.floor(v) + 1) * w + Math.floor(u) + 1;
        sums[i] = sums[i]! + 1;
      }
    }
    for (let r = 1; r <= grid.rows; r++) {
      for (let c = 1; c <= grid.cols; c++) {
        sums[r * w + c] = sums[r * w + c]! + sums[(r - 1) * w + c]! + sums[r * w + c - 1]! - sums[(r - 1) * w + c - 1]!;
      }
    }
    this.grid = grid;
    this.sums = sums;
  }

  /** The points in the cells that `r` overlaps, and the area of those cells. */
  within(r: Rect): [number, number] {
    const [c0, c1, r0, r1] = this.grid.cellRange(r);
    const w = this.grid.cols + 1;
    const s = this.sums;
    const n = s[r1 * w + c1]! - s[r0 * w + c1]! - (s[r1 * w + c0]! - s[r0 * w + c0]!);
    return [n, (c1 - c0) * (r1 - r0) * this.grid.cell * this.grid.cell];
  }
}

export const AvoidKind = { Hard: 0, Ignore: 1, Soft: 2 } as const;
export type AvoidKind = (typeof AvoidKind)[keyof typeof AvoidKind];

/** Interaction policy of one class with labels or leaders (Rust `enum AvoidW`). */
export class AvoidW {
  private constructor(
    readonly kind: AvoidKind,
    /** The weight of `Soft(w)` (0 otherwise). */
    readonly w: number,
  ) {}

  static readonly HARD = new AvoidW(AvoidKind.Hard, 0);
  static readonly IGNORE = new AvoidW(AvoidKind.Ignore, 0);
  static soft(w: number): AvoidW {
    return new AvoidW(AvoidKind.Soft, w);
  }

  /** `AvoidW::parse` (`undefined`: absent). */
  static parse(v: unknown): AvoidW | null {
    if (v === "hard") return AvoidW.HARD;
    if (v === "ignore") return AvoidW.IGNORE;
    if (typeof v === "number") return v > 0 ? AvoidW.soft(v) : AvoidW.IGNORE;
    return null;
  }

  isHard(): boolean {
    return this.kind === AvoidKind.Hard;
  }

  /** Whether both are the same policy (Rust `==`). */
  equals(o: AvoidW): boolean {
    return this.kind === o.kind && this.w === o.w;
  }

  isIgnore(): boolean {
    return this.kind === AvoidKind.Ignore;
  }
}

/** Own-mark policy for external labels. */
export type OwnMark = { kind: "hard" } | { kind: "ignore" } | { kind: "partial"; f: number };

/** A static obstacle class. */
export interface Class {
  name: string;
  label: AvoidW;
  leader: AvoidW;
  /** Coverage grid (absent when the class never costs anything on the grid). */
  sat: Sat | null;
  /** Exact primitives exist (vector classes). */
  hasPrims: boolean;
  /** Raster coverage contributes (hard tests must use the grid). */
  hasRaster: boolean;
}

/** Policies of the reserved dynamic classes. */
export interface Dynamic {
  labelLabels: AvoidW;
  labelItems: AvoidW;
  /** Labels vs. the marks of items of lower priority key (`avoid.label.lower_items`, else `items`). */
  labelLower: AvoidW;
  labelEdge: AvoidW;
  leaderLeaders: AvoidW;
  leaderLabels: AvoidW;
  leaderItems: AvoidW;
  /** Leaders vs. the marks of items of lower priority key (`avoid.leader.lower_items`, else `items`). */
  leaderLower: AvoidW;
  /**
   * `avoid.label.lower_items` is given and not hard: a label covering the mark of a less
   * important item conflicts with that item's label.
   */
  lowerCover: boolean;
  ownMark: OwnMark;
}

/**
 * The model's vector primitives that are kept as exact obstacles: their positions in
 * `model.vector` and their class indices (see {@link Obstacles.prim}).
 */
export interface PrimSource {
  vector: readonly Prim[];
  at: Int32Array;
  cls: Int32Array;
  n: number;
  extent: Rect;
}

/** The distance between the centre of box `k` of `boxes` (`[x0, y0, x1, y1]` each) and `p`. */
function centerDist(boxes: Float64Array, k: number, p: P): number {
  const x = (boxes[4 * k]! + boxes[4 * k + 2]!) * 0.5;
  const y = (boxes[4 * k + 1]! + boxes[4 * k + 3]!) * 0.5;
  return len2d(x - p.x, y - p.y);
}

/** Prepared static obstacles. */
/**
 * The largest share of a label that may lie in other items' regions where it names a region
 * by where it lies (spec §4.8).
 */
export const MAX_FOREIGN = 0.25;

/** Output of the `areas` of {@link readsAsOwn}. */
let BOX_ALL = 0;
let BOX_OWN = 0;
let BOX_FOREIGN = 0;

/**
 * Whether a label box `r` outside its area reads as that area's (spec §4.8), and its share in
 * other regions: that is at most a quarter. Unless half of the label lies at home, no other
 * region is as near as the home region: there is no more of them than of that within `offset`
 * of the box, and less within 1 em. `areas` writes a box's area on the map, at home and in
 * other regions to {@link BOX_ALL}, {@link BOX_OWN} and {@link BOX_FOREIGN}.
 */
function readsAsOwn(r: Rect, offset: number, em: number, areas: (r: Rect) => void): number | null {
  areas(r);
  const all = BOX_ALL;
  const foreign = BOX_FOREIGN;
  if (foreign > MAX_FOREIGN * all) return null;
  if (BOX_OWN < 0.5 * all) {
    areas(r.inflate(offset));
    if (BOX_FOREIGN > BOX_OWN) return null;
    areas(r.inflate(em));
    if (BOX_FOREIGN >= BOX_OWN) return null;
  }
  return all > 0 ? foreign / all : 0;
}

export class Obstacles {
  /** The boxes of the exact primitives and their index once built. */
  private boxes: Float64Array | null = null;
  private primIx: StaticIndex | null = null;
  /** {@link points} once found, and the index of their boxes. */
  private pointList: number[] | null = null;
  private pointIx: StaticIndex | null = null;
  /**
   * Per item, how far the rule holds against the unlabeled points: as far as one of the
   * places beside the mark of its first variant can meet it ({@link setPointsRule}).
   */
  pointsRule: PointsRule[] = [];
  /**
   * Per item, whether the rule holds against the marks of less important items that its
   * labels may cover: one of the fixed positions of its first variant hides or keeps clear
   * of them ({@link setLowerRule}). Empty when labels may not cover such marks, or without
   * `placement.own_nearest`.
   */
  lowerRule: boolean[] = [];
  /**
   * Without a region map: the polygons of the area items as its regions (area item `i` at home
   * in region `i + 1`), for the labels outside their areas; built on first use
   * (`undefined`: not yet).
   */
  private areas: RegionMap | null | undefined = undefined;
  /** {@link itemsSat} and {@link own} once built. */
  private itemsSatCache: Sat | null = null;
  private ownCache: ([GridSpec, Sat] | null)[] | null = null;

  constructor(
    public grid: GridSpec,
    public classes: Class[],
    public dynamic: Dynamic,
    /** The exact vector primitives ({@link prim}). */
    private readonly primSource: PrimSource,
    /**
     * The items with a line anchor, each with the bounding box of its line's stroke and the
     * text of its label (spec §6.5a, other lines).
     */
    public lineItems: [number, Rect, string][],
    /** Item marks. */
    public itemIndex: StaticIndex,
    /**
     * Cells inside item marks, when labels may overlap no mark at all (`label_items` and
     * the own-mark policy hard): quick, exact rejection of non-internal label boxes during
     * candidate generation.
     */
    public itemOcc: Occupancy | null,
    /** The item shapes (for {@link itemsSat}, {@link own} and {@link points}). */
    private readonly itemShapes: readonly Shape[],
    /** The items without a mark ({@link Item.bare}). */
    private readonly bare: readonly boolean[],
    /** `placement.own_nearest: true` (whether there are {@link points}). */
    private readonly ownNearestPoints: boolean,
    /** Computes the free space ({@link dt}, {@link seeds}, {@link seedIndex}). */
    private readonly freeSource: () => FreeSpace,
    public labelArea: Rect | null,
    public leaderArea: Rect | null,
    public indexCell: number,
    /**
     * The luma behind labels, for the `contrast` cost term (`null` without rasters, with
     * `weights.contrast` 0, or when the backdrop is uniform).
     */
    public backdrop: Backdrop | null,
    /** The region map (`null` without regions, or when the region weights are all 0). */
    public regions: RegionMap | null,
    /** The home region of every item (0 = open; all 0 without a region map). */
    public home: Uint32Array,
  ) {}

  private free: FreeSpace | null = null;

  /**
   * The distance transform of the static hard obstacles, its maxima and their index:
   * only free-space seeds of distant candidates need them, so they are computed on first
   * use (Rust `Obstacles::free_space`).
   */
  private freeSpace(): FreeSpace {
    if (this.free === null) this.free = this.freeSource();
    return this.free;
  }

  /** Distance (px) from each cell center to the nearest static hard obstacle. */
  get dt(): Float64Array {
    return this.freeSpace().dt;
  }

  /** Local maxima of the distance transform: (cell center, clearance, col, row). */
  get seeds(): Seed[] {
    return this.freeSpace().seeds;
  }

  /** Index of {@link seeds}. */
  get seedIndex(): StaticIndex {
    return this.freeSpace().seedIndex;
  }

  /**
   * Whether distant candidates get free-space seeds (`placement.free_space_seeds`, spec
   * §4.7): always, never, or (`auto`) with a region map only, where the seeds lie in open
   * space.
   */
  freeSpaceSeeds(model: Model): boolean {
    const mode = model.placement.freeSpaceSeeds;
    return mode === SeedMode.On || (mode === SeedMode.Auto && this.regions !== null);
  }

  /** The `k`-th exact vector primitive, in model order. */
  prim(k: number): Prim {
    return this.primSource.vector[this.primSource.at[k]!]!;
  }

  /** The class index of {@link prim} `k`. */
  primClass(k: number): number {
    return this.primSource.cls[k]!;
  }

  /** The bounding boxes of the exact primitives, `[x0, y0, x1, y1]` each. */
  private primBoxes(): Float64Array {
    let b = this.boxes;
    if (b === null) {
      const n = this.primSource.n;
      b = new Float64Array(4 * n);
      for (let k = 0; k < n; k++) primBboxInto(this.prim(k), b, 4 * k);
      this.boxes = b;
    }
    return b;
  }

  /**
   * Index of the bounding boxes of the exact primitives (built on first use: only tests of
   * hard classes and the unlabeled points need it).
   */
  primIndex(): StaticIndex {
    this.primIx ??= new StaticIndex(this.primBoxes(), this.primSource.extent, this.indexCell);
    return this.primIx;
  }

  /**
   * The exact primitives that are unlabeled points, which a label beside its mark must not
   * stand nearer to than to its own mark (spec §4.4, own mark nearest): the discs of vector
   * layers and the closed shapes of class `points` (the circles and markers an SVG background
   * puts there), of classes labels do not ignore, whose centre lies at least 0.5 px from every
   * item's reference point (a point drawn under an item's mark is that mark). Empty without
   * any, or without `placement.own_nearest: true`. Built on first use (Rust
   * `Obstacles::points`, built up front).
   */
  points(): readonly number[] {
    let points = this.pointList;
    if (points === null) {
      points = [];
      if (this.ownNearestPoints) {
        const n = this.primSource.n;
        const f = new Uint8Array(n);
        let any = false;
        // per class: 0 no points, 1 its discs, 2 its closed shapes too
        const of = this.classes.map((cl) => (cl.label.isIgnore() ? 0 : cl.name === "points" ? 2 : 1));
        for (let k = 0; k < n; k++) {
          const c = of[this.primClass(k)]!;
          if (c === 0) continue;
          const kind = this.prim(k).kind;
          if (kind === "disc" || (c === 2 && kind !== "polyline")) {
            f[k] = 1;
            any = true;
          }
        }
        if (any) {
          // the points drawn at an item's reference point are its mark (items are fewer than
          // points)
          const ix = this.primIndex();
          const bx = this.primBoxes();
          const buf = new IdList();
          for (const shape of this.itemShapes) {
            const c = shape.reference();
            ix.query(Rect.fromCenter(c, 0.5, 0.5), buf);
            for (let q = 0; q < buf.len; q++) {
              const k = buf.get(q);
              if (f[k] === 1 && centerDist(bx, k, c) < 0.5) f[k] = 0;
            }
          }
          for (let k = 0; k < n; k++) if (f[k] === 1) points.push(k);
        }
      }
      this.pointList = points;
    }
    return points;
  }

  /** The boxes of {@link points} (Rust `Obstacles::point_index`, built up front). */
  private pointIndex(): StaticIndex {
    if (this.pointIx === null) {
      const points = this.points();
      if (points.length === this.primSource.n) this.pointIx = this.primIndex();
      else {
        const all = this.primBoxes();
        const bx = new Float64Array(4 * points.length);
        for (let i = 0; i < points.length; i++) {
          const o = 4 * points[i]!;
          for (let q = 0; q < 4; q++) bx[4 * i + q] = all[o + q]!;
        }
        this.pointIx = new StaticIndex(bx, this.primSource.extent, this.indexCell);
      }
    }
    return this.pointIx;
  }

  /**
   * The region map that says whose a label outside its area is, with the home region of item
   * `i` on it: the region map or, without one, the area items' polygons. `null`: labels are
   * not kept off other regions (`placement.regions`).
   */
  private territory(model: Model, i: number): [RegionMap, number] | null {
    if (model.placement.regions !== RegionMode.Strict) return null;
    if (this.regions !== null) return [this.regions, this.home[i]!];
    if (this.areas === undefined) this.areas = areaMap(model, this.grid);
    return this.areas === null ? null : [this.areas, i + 1];
  }

  /**
   * The share of the label box `r`, outside the area of item `i`, that lies in other regions;
   * `null` where the label does not read as the area's (spec §4.8).
   */
  foreignShare(model: Model, i: number, r: Rect, buf: SplitScratch): number | null {
    const t = this.territory(model, i);
    if (t === null) return 0;
    const [rm, home] = t;
    const it = model.items[i]!;
    const areas = (b: Rect): void => {
      const s = rm.split(b, home, buf);
      BOX_ALL = s.area;
      BOX_OWN = s.own;
      BOX_FOREIGN = s.foreign;
    };
    return readsAsOwn(r, it.len.offset, it.em(), areas);
  }

  /** {@link foreignShare} for the many boxes within `window`. */
  neighbourhood(model: Model, i: number, window: Rect): (r: Rect) => number | null {
    const t = this.territory(model, i);
    if (t === null) return () => 0;
    const [rm, home] = t;
    const it = model.items[i]!;
    const offset = it.len.offset;
    const em = it.em();
    const g = rm.grid;
    const [c0, c1, r0, r1] = g.cellRange(window.inflate(maxf(offset, em)));
    const cols = c1 - c0;
    const rows = r1 - r0;
    const grid = new GridSpec(g.ox + c0 * g.cell, g.oy + r0 * g.cell, g.cell, cols, rows);
    const ownCov = new Uint8Array(cols * rows);
    const foreignCov = new Uint8Array(cols * rows);
    for (let row = r0, k = 0; row < r1; row++) {
      for (let q = row * g.cols + c0, e = row * g.cols + c1; q < e; q++, k++) {
        const id = rm.ids[q]!;
        if (id === home) ownCov[k] = 255;
        else if (id !== 0) foreignCov[k] = 255;
      }
    }
    const own = Sat.fromCoverage(cols, rows, ownCov);
    const foreign = Sat.fromCoverage(cols, rows, foreignCov);
    const extent = grid.extent();
    const areas = (b: Rect): void => {
      BOX_ALL = extent.overlapArea(b);
      BOX_OWN = own.coveredArea(grid, b);
      BOX_FOREIGN = foreign.coveredArea(grid, b);
    };
    return (r) => readsAsOwn(r, offset, em, areas);
  }

  /**
   * Whether a rectangular label of item `i` in the box `r`, not an internal one, covers a mark
   * that it may not cover: the first of the rules a candidate is tested against (spec §4.4),
   * for a box without a candidate yet.
   */
  coversMark(model: Model, i: number, r: Rect): boolean {
    const dy = this.dynamic;
    const items = dy.labelItems.isHard();
    const lower = dy.labelLower.isHard();
    const own = dy.ownMark.kind === "hard";
    const ix = this.itemIndex;
    ix.scanStart(r);
    for (let j = ix.scanNext(); j >= 0; j = ix.scanNext()) {
      const hard = j === i ? own : items === lower ? items : model.isLower(i, j) ? lower : items;
      if (hard && model.items[j]!.shape.overlapsRect(r)) return true;
    }
    return false;
  }

  /**
   * The class of the first unlabeled point that the label `v` of `item` with the box `r`
   * does not hide and that comes nearer to it than its own mark (`dOwn`) plus `clear`, at
   * most the distance between the point's centre and the own mark's reference point (spec
   * §4.4); `null` if there is none (Rust `Obstacles::point_nearer`).
   */
  pointNearer(item: Item, v: Variant, r: Rect, dOwn: number, clear: number): number | null {
    const points = this.points();
    const bx = this.primBoxes();
    const ownRef = item.shape.reference();
    const ix = this.pointIndex();
    ix.scanStart(r, dOwn + clear);
    for (let i = ix.scanNext(); i >= 0; i = ix.scanNext()) {
      const k = points[i]!;
      const o = 4 * k;
      // a point entirely under the label is hidden, not a competitor
      if (bx[o]! >= r.x0 - EPS && bx[o + 2]! <= r.x1 + EPS && bx[o + 1]! >= r.y0 - EPS && bx[o + 3]! <= r.y1 + EPS) {
        if (v.hides(r, new Rect(bx[o]!, bx[o + 1]!, bx[o + 2]!, bx[o + 3]!))) continue;
      }
      const sep = clear > 0 ? minf(clear, centerDist(bx, k, ownRef)) : 0;
      if (primDistRect(this.prim(k), r) < dOwn + sep - EPS) return this.primClass(k);
    }
    return null;
  }

  /**
   * How far the rule holds against the unlabeled points, per item (spec §4.4): in full when
   * one of the 8 fixed positions (spec §6.1) of the item's first variant keeps clear of them
   * by its margin. Where none does, its slider positions (spec §6.2) count as well: in full
   * when one of them keeps clear, else without the margin, which a label on a leader meets
   * where no place beside the mark does. In a dense field, more than {@link POINTS_FIELD}
   * points around the mark and more than {@link POINTS_CROWD} per em² within the reach of its
   * leaders, where a leader would end among as many points, the item's labels follow the
   * rule for items' marks only. `sliders` gives the boxes of an item's slider positions
   * (`sliderBoxes` of `generate.ts`; Rust `Obstacles::set_points_rule`).
   */
  setPointsRule(
    model: Model,
    variants: readonly (readonly Variant[])[],
    sliders: (item: Item, v: Variant) => Rect[],
  ): void {
    const points = this.points();
    if (points.length === 0) return;
    // the points per cell, counted at the first item in a dense field
    let field: PointCounts | null = null;
    this.pointsRule = model.items.map((it, i) => {
      const v = variants[i]?.[0];
      if (v === undefined) return PointsRule.Off;
      const hw = 0.5 * v.w;
      const hh = 0.5 * v.h;
      const margin = it.len.margin;
      const fixed: Rect[] = [];
      const dOwn: number[] = [];
      for (let k = 0; k < 8; k++) {
        const b = Rect.fromCenter(touchCenter(it.shape, it.len.offset, dirOf(45 * k), hw, hh), hw, hh);
        const d = it.shape.distRect(b);
        if (this.pointNearer(it, v, b, d, margin) === null) return PointsRule.Clear;
        fixed.push(b);
        dOwn.push(d);
      }
      // no fixed position is clear. In a field too dense for another place to be, that
      // settles it: more points than `POINTS_FIELD` within the margin of one, and more than
      // `POINTS_CROWD` per em² within the reach of its leaders, where a leader would end
      // among as many
      let reach = Rect.EMPTY;
      for (let k = 0; k < 8; k++) reach = reach.union(fixed[k]!.inflate(dOwn[k]! + margin));
      let n = 0;
      const dense = this.pointIndex().find(reach, () => ++n > POINTS_FIELD);
      if (dense >= 0) {
        field ??= new PointCounts(this.grid, this.primBoxes(), points);
        const leaders = Rect.fromCenter(it.shape.reference(), it.len.leaderMax + hw, it.len.leaderMax + hh);
        const [m, area] = field.within(leaders);
        const em = it.font.size;
        if (m * em * em > POINTS_CROWD * area) return PointsRule.Off;
      }
      // the item's slider positions: made only here
      const clear = sliders(it, v).some((b) => this.pointNearer(it, v, b, it.shape.distRect(b), margin) === null);
      // beside the mark where a place is nearer to it than to every point, else on a leader:
      // never beside a neighbour's point as if it were its label
      return clear ? PointsRule.Clear : PointsRule.Nearer;
    });
  }

  /**
   * Whether the mark of a less important item (not of the item's group) that the label `v` of
   * `item` with the box `r` does not hide comes nearer to it than its own mark (`dOwn`) plus
   * `clear`, at most the distance between the two marks' reference points (spec §4.4; Rust
   * `Obstacles::lower_nearer`).
   */
  lowerNearer(model: Model, item: Item, v: Variant, r: Rect, dOwn: number, clear: number): boolean {
    const i = item.index;
    const ownRef = item.shape.reference();
    const hit = this.itemIndex.find(r.inflate(dOwn + clear), (j) => {
      if (j === i || !model.isLower(i, j) || model.groupRep(j) === i) return false;
      const sj = model.items[j]!.shape;
      // a mark entirely under the label is hidden, not a competitor
      if (v.hides(r, sj.bbox()) && sj.overlapsRect(r)) return false;
      const sep = clear > 0 ? minf(clear, sj.reference().dist(ownRef)) : 0;
      return sj.distRect(r) < dOwn + sep - EPS;
    });
    return hit >= 0;
  }

  /**
   * Whether the rule holds against the marks of less important items that labels may cover
   * (`avoid.label.lower_items` given and not hard), per item (spec §4.4): when one of the 8
   * fixed positions (spec §6.1) of the item's first variant hides or keeps clear of them by
   * its margin. Among marks so dense that none does, no place beside the mark could, and the
   * item's labels follow the rule for the marks they may not cover only (Rust
   * `Obstacles::set_lower_rule`).
   */
  setLowerRule(model: Model, variants: readonly (readonly Variant[])[]): void {
    if (!this.dynamic.lowerCover || !model.placement.ownNearest) return;
    this.lowerRule = model.items.map((it, i) => {
      const v = variants[i]?.[0];
      if (v === undefined) return false;
      const hw = 0.5 * v.w;
      const hh = 0.5 * v.h;
      for (let k = 0; k < 8; k++) {
        const c = touchCenter(it.shape, it.len.offset, dirOf(45 * k), hw, hh);
        const b = Rect.fromCenter(c, hw, hh);
        if (!this.lowerNearer(model, it, v, b, it.shape.distRect(b), it.len.margin)) return true;
      }
      return false;
    });
  }

  /**
   * Coverage of all item marks. Only soft `items` costs use it (and
   * {@link own}), so it is built on first use.
   */
  itemsSat(): Sat {
    let s = this.itemsSatCache;
    if (s === null) {
      const g = this.grid;
      const allItems = new MaskRaster(g);
      for (let i = 0; i < this.itemShapes.length; i++) if (!this.bare[i]) allItems.shape(this.itemShapes[i]!);
      s = allItems.intoSat();
      this.itemsSatCache = s;
    }
    return s;
  }

  /**
   * Coverage of item `i`'s own mark on a local grid aligned with {@link grid} (to exclude
   * the own mark from `items` costs); built on first use.
   */
  own(i: number): [GridSpec, Sat] {
    let all = this.ownCache;
    if (all === null) {
      all = new Array<[GridSpec, Sat] | null>(this.itemShapes.length).fill(null);
      this.ownCache = all;
    }
    let o = all[i]!;
    if (o === null) {
      const grid = this.grid;
      const cell = grid.cell;
      const sh = this.itemShapes[i]!;
      const cr = grid.cellRange(sh.bbox().inflate(cell));
      const c0 = cr[0];
      const c1 = cr[1];
      const r0 = cr[2];
      const r1 = cr[3];
      const local = new GridSpec(grid.ox + c0 * cell, grid.oy + r0 * cell, cell, c1 - c0 > 1 ? c1 - c0 : 1, r1 - r0 > 1 ? r1 - r0 : 1);
      const m = new MaskRaster(local);
      m.shape(sh);
      o = [local, m.intoSat()];
      all[i] = o;
    }
    return o;
  }

  /** Covered area (px²) of `r` by the mark of item `j`. */
  ownCovered(j: number, r: Rect): number {
    const own = this.own(j);
    return own[1].coveredArea(own[0], r);
  }

  /** Covered area (px²) of `r` by the marks of all items except `i`. */
  otherItemsCovered(i: number, r: Rect): number {
    const all = this.itemsSat().coveredArea(this.grid, r);
    if (all <= 0) return 0;
    const own = this.own(i);
    return maxf(all - own[1].coveredArea(own[0], r), 0);
  }

  /**
   * Mean class coverage (0..1) sampled along segment `ab` once per cell length, times the
   * length.
   */
  coveredLen(sat: Sat, a: P, b: P): number {
    return coveredLen(this.grid, sat, a, b);
  }

  /**
   * How much of the segment `ab` lies over cells the class covers at all, sampled once per
   * cell length.
   */
  touchedLen(sat: Sat, a: P, b: P): number {
    const g = this.grid;
    const len = a.dist(b);
    const nc = toIndex(Math.ceil(len / g.cell));
    const n = nc > 1 ? nc : 1;
    let hits = 0;
    for (let k = 0; k < n; k++) {
      const p = a.lerp(b, (k + 0.5) / n);
      const u = (p.x - g.ox) / g.cell;
      const v = (p.y - g.oy) / g.cell;
      if (u >= 0 && v >= 0 && u < g.cols && v < g.rows && sat.cell(toIndex(u), toIndex(v)) > 0) hits += 1;
    }
    return (len * hits) / n;
  }
}

/** {@link Obstacles.coveredLen} for the table `sat` of a class on the grid `g`. */
export function coveredLen(g: GridSpec, sat: Sat, a: P, b: P): number {
  const len = a.dist(b);
  if (len <= 0 || !sat.nonempty) return 0;
  const step = g.cell;
  const nc = toIndex(Math.ceil(len / step));
  const n = nc > 1 ? nc : 1;
  // only the samples that can fall on the grid (the others never count; the margin of
  // one cell absorbs rounding)
  sampleRangeInRect(a, b, n, g.extent(), step);
  const k0 = SAMPLES[0]!;
  const k1 = SAMPLES[1]!;
  const cols = g.cols;
  const rows = g.rows;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  let acc = 0;
  let k = k0;
  let run = maxf(k1 - k0, COVER_RUN);
  while (k < k1) {
    // A run of samples: each coordinate goes one way along the segment, so the run
    // stays in the cells between its first and its last sample. Where the class
    // covers none of them (or they are off the grid), the run adds nothing.
    const end = k + run < k1 ? k + run : k1;
    if (end - k > 2) {
      const ta = (k + 0.5) / n;
      const tb = (end - 1 + 0.5) / n;
      const ua = (a.x + dx * ta - g.ox) / g.cell;
      const va = (a.y + dy * ta - g.oy) / g.cell;
      const ub = (a.x + dx * tb - g.ox) / g.cell;
      const vb = (a.y + dy * tb - g.oy) / g.cell;
      const u0 = minf(ua, ub);
      const u1 = maxf(ua, ub);
      const v0 = minf(va, vb);
      const v1 = maxf(va, vb);
      if (Number.isFinite(u0) && Number.isFinite(u1) && Number.isFinite(v0) && Number.isFinite(v1)) {
        const off = u1 < 0 || v1 < 0 || u0 >= cols || v0 >= rows;
        if (
          off ||
          sat.block(
            toIndex(maxf(u0, 0)),
            (u1 < cols ? toIndex(u1) : cols - 1) + 1,
            toIndex(maxf(v0, 0)),
            (v1 < rows ? toIndex(v1) : rows - 1) + 1,
          ) === 0
        ) {
          k = end;
          run *= 2;
          continue;
        }
      }
      if (run > COVER_RUN) {
        run = maxf(run >> 1, COVER_RUN);
        continue;
      }
    }
    for (; k < end; k++) {
      const t = (k + 0.5) / n;
      const u = (a.x + dx * t - g.ox) / g.cell;
      const v = (a.y + dy * t - g.oy) / g.cell;
      if (u >= 0 && v >= 0 && u < cols && v < rows) acc += sat.cell(toIndex(u), toIndex(v)) / 255;
    }
  }
  return (acc * len) / n;
}

/**
 * Most grid cells (spec §4.1): enough for any practical canvas, and SAT sums of `u8`
 * coverage stay exact (below 2³² / 255 ≈ 16.8 M cells).
 */
const MAX_GRID_CELLS = 16_000_000;

/** Most cells of the grids of all classes together: tables of 256 MB. */
const MAX_CLASS_CELLS = 64_000_000;

/** Names that are no class with a grid of its own. */
const NO_CLASS: readonly string[] = ["ignore", "items", "labels", "leaders", "canvas_edge"];

/**
 * {@link Obstacles.coveredLen} tests all samples at once for cells without coverage, half as
 * many after a run with some, down to this many, and twice as many after one without any.
 */
const COVER_RUN = 8;

/**
 * The grid over the working extent (spec §4.1): cells of `solver.grid_cell`, else of
 * `clamp(min_font / 4, 1, 4)` grown (by factors of 1.25) until the grids of `n` classes
 * have few enough cells. Throws where they cannot.
 */
function gridOf(model: Model, minFont: number, n: number): GridSpec {
  const w = model.extent.w();
  const h = model.extent.h();
  if (!(Number.isFinite(w) && Number.isFinite(h))) {
    throw new BuildError("", "limit", `the working extent (${fmtF64(w)} × ${fmtF64(h)} px) is not finite`);
  }
  const most = minf(MAX_GRID_CELLS, MAX_CLASS_CELLS / maxf(n, 1));
  const cells = (c: number) => maxf(Math.ceil(w / c), 1) * maxf(Math.ceil(h / c), 1);
  let c = model.gridCell;
  if (c !== null && cells(c) > most) {
    const of = most < MAX_GRID_CELLS ? ` for each of ${n} obstacle classes` : "";
    const message = `the grid would have ${fmtF64(cells(c))} cells (at most ${fmtF64(Math.floor(most))}${of}): use a larger solver.grid_cell`;
    throw new BuildError("/solver/grid_cell", "limit", message);
  }
  if (c === null) {
    c = clampf(minFont / 4, 1, 4);
    if (cells(c) > most) {
      c = maxf(c, Math.sqrt((w * h) / most));
      while (cells(c) > most) c *= 1.25;
    }
  }
  return GridSpec.covering(model.extent, c);
}

/** The classes that a raster can give (`ignore` is none). */
function rasterClasses({ opts: { mode, class: cls } }: RasterSrc): readonly string[] {
  if (mode.kind !== "classmap") return [cls];
  const named = mode.palette.map(([, c]) => c);
  return mode.unmatchedInk ? [...named, "ink"] : named;
}

/**
 * The obstacles of a model whose smallest font has `minFont` px. Throws a
 * {@link BuildError} where the grid would be too large.
 */
export function prepare(model: Model, minFont: number): Obstacles {
  const INDEX_CELLS = 262_144;
  // class names
  const nameSet = new Set<string>();
  const vector = model.vector;
  for (let k = 0; k < vector.length; k++) nameSet.add(vector[k]!.cls);
  const possible = new Set([...nameSet, ...model.rasters.flatMap(rasterClasses)]);
  for (const k of NO_CLASS) possible.delete(k);
  const grid = gridOf(model, minFont, possible.size);
  // (of several rasters in a class, the largest coverage)
  const rasterCov = new Map<string, Uint8Array>();
  const rgrid = { originX: grid.ox, originY: grid.oy, cell: grid.cell, cols: grid.cols, rows: grid.rows };
  for (const r of model.rasters) {
    const place = { scale: r.opts.scale, offset: [r.opts.offset.x, r.opts.offset.y] as const };
    for (const cc of model.backends.raster!.process(r.img, r.opts.mode, r.opts.class, place, rgrid)) {
      if (cc.coverage.length !== grid.cells()) continue;
      nameSet.add(cc.class);
      const all = rasterCov.get(cc.class);
      if (all === undefined) rasterCov.set(cc.class, cc.coverage);
      else cc.coverage.forEach((b, i) => all[i]! < b && (all[i] = b));
    }
  }
  let backdrop: Backdrop | null = null;
  if (model.weights.contrast > 0 && model.rasters.length > 0) {
    const bg = Backdrop.gridOf(grid);
    const layers = model.rasters.map(
      (r) => [r.img, { scale: r.opts.scale, offset: [r.opts.offset.x, r.opts.offset.y] as const }] as const,
    );
    const bgrid = { originX: bg.ox, originY: bg.oy, cell: bg.cell, cols: bg.cols, rows: bg.rows };
    backdrop = Backdrop.of(bg, model.backends.raster!.backdropLuma(layers, model.background, bgrid));
  }
  // the region map and the home of every item (spec §4.8)
  const regions = model.placement.regions !== RegionMode.Off ? RegionMap.of(grid, model.regionFills) : null;
  const home = new Uint32Array(model.items.length);
  if (regions !== null) {
    const at = model.items.map((it) => it.shape.reference());
    const under = regionsAt(model.regionFills, at, regions.grid.extent());
    model.items.forEach((it, i) => {
      const r = it.region === null ? undefined : model.regionIds.get(it.region);
      home[i] = r !== undefined ? r : regions.home(under[i]!, at[i]!, it.shape.bbox());
    });
  }
  for (const k of NO_CLASS) nameSet.delete(k);
  const names = Array.from(nameSet).sort(cmpStr);
  const pol = (map: Record<string, unknown>, k: string): AvoidW =>
    AvoidW.parse(get(map, k)) ?? AvoidW.parse(get(map, "*")) ?? AvoidW.soft(1);
  const classes: Class[] = names.map((n) => ({
    name: n,
    label: pol(model.avoidLabel, n),
    leader: pol(model.avoidLeader, n),
    sat: null,
    hasPrims: false,
    hasRaster: false,
  }));
  const classIndex = new Map<string, number>();
  names.forEach((n, i) => classIndex.set(n, i));
  // rasterize vector primitives per class into masks, collect exact prims
  const masks: (MaskRaster | null)[] = classes.map(() => null);
  // the exact primitives, as positions in `vector`
  const primAt = new Int32Array(vector.length);
  const primCls = new Int32Array(vector.length);
  let nPrims = 0;
  for (let k = 0; k < vector.length; k++) {
    const prim = vector[k]!;
    const ci = classIndex.get(prim.cls);
    if (ci === undefined) continue;
    const c = classes[ci]!;
    if (c.label.isIgnore() && c.leader.isIgnore()) continue;
    let m = masks[ci]!;
    if (m === null) {
      m = new MaskRaster(grid);
      masks[ci] = m;
    }
    rasterizePrim(m, prim);
    primAt[nPrims] = k;
    primCls[nPrims] = ci;
    nPrims++;
  }
  masks.forEach((m, ci) => {
    if (m !== null) {
      classes[ci]!.hasPrims = true;
      classes[ci]!.sat = m.intoSat();
    }
  });
  // merge raster coverage (max with vector coverage)
  for (const [cname, cov] of rasterCov) {
    const ci = classIndex.get(cname);
    if (ci === undefined) continue;
    const cl = classes[ci]!;
    cl.hasRaster = true;
    let merged: Uint8Array;
    const s = cl.sat;
    if (s !== null) {
      merged = new Uint8Array(grid.cells());
      for (let i = 0; i < merged.length; i++) {
        const a = s.cell(i % grid.cols, Math.trunc(i / grid.cols));
        const b = cov[i]!;
        merged[i] = a > b ? a : b;
      }
    } else merged = cov;
    cl.sat = Sat.fromCoverage(grid.cols, grid.rows, merged);
  }
  // dynamic/reserved policies
  const om = get(model.avoidLabel, "own_mark");
  let ownMark: OwnMark = { kind: "hard" };
  if (om === "ignore") ownMark = { kind: "ignore" };
  else if (typeof om === "string" && om.startsWith("partial:")) ownMark = { kind: "partial", f: parseRustF64(om.slice(8)) ?? 0 };
  // lower_items: the policy for the marks of less important items, `items` when not given
  const lower = (map: Record<string, unknown>): AvoidW => AvoidW.parse(get(map, "lower_items")) ?? pol(map, "items");
  const lowerGiven = AvoidW.parse(get(model.avoidLabel, "lower_items"));
  const dynamic: Dynamic = {
    labelLabels: pol(model.avoidLabel, "labels"),
    labelItems: pol(model.avoidLabel, "items"),
    labelLower: lower(model.avoidLabel),
    labelEdge: model.labelArea !== null ? pol(model.avoidLabel, "canvas_edge") : AvoidW.IGNORE,
    leaderLeaders: pol(model.avoidLeader, "leaders"),
    leaderLabels: pol(model.avoidLeader, "labels"),
    leaderItems: pol(model.avoidLeader, "items"),
    leaderLower: lower(model.avoidLeader),
    lowerCover: lowerGiven !== null && !lowerGiven.isHard(),
    ownMark,
  };
  // indexes
  const nItems = model.items.length > 1 ? model.items.length : 1;
  const extArea = maxf(model.extent.area(), 1);
  // canvases far larger than any picture (coordinates in metres): at most `INDEX_CELLS`
  // buckets or so, and labels that lie in a few of them, not in thousands
  const indexCell = maxf(
    clampf(Math.sqrt(extArea / nItems), 16, 128),
    maxf(Math.sqrt(extArea / INDEX_CELLS), minFont / 4),
  );
  const itemIndex = new StaticIndex(
    model.items.map((it) => it.mark()?.bbox() ?? Rect.EMPTY),
    model.extent,
    indexCell,
  );
  // items coverage (global and per item): Obstacles.itemsSat and Obstacles.own, on demand
  let itemOcc: Occupancy | null = null;
  if (dynamic.labelItems.isHard() && dynamic.labelLower.isHard() && dynamic.ownMark.kind === "hard") {
    const occ = new Occupancy(model.extent);
    for (const it of model.items) {
      const s = it.mark();
      if (s !== null) occ.markShape(s);
    }
    // static from here on: O(1) window queries
    occ.freeze();
    itemOcc = occ.isEmpty() ? null : occ;
  }
  // distance transform of static hard obstacles (incl. items and outside the label area),
  // computed on first use
  const freeSource = (): FreeSpace => freeSpace(model, grid, classes, dynamic, indexCell, regions);
  return new Obstacles(
    grid,
    classes,
    dynamic,
    { vector, at: primAt, cls: primCls, n: nPrims, extent: model.extent },
    model.items
      .filter((it) => it.line !== null)
      .map((it): [number, Rect, string] => [it.index, it.line!.bbox().inflate(0.5 * it.line!.width), labelText(it.label)]),
    itemIndex,
    itemOcc,
    model.items.map((it) => it.shape),
    model.items.map((it) => it.bare),
    model.placement.ownNearestPoints,
    freeSource,
    model.labelArea,
    model.leaderArea,
    indexCell,
    backdrop,
    regions,
    home,
  );
}

/** The polygons of the area items as a region map, the smaller ones on top. */
function areaMap(model: Model, grid: GridSpec): RegionMap | null {
  const fills: [number, RegionFill][] = [];
  for (const it of model.items) {
    const s = it.area?.shape;
    if (s === undefined || s.kind !== "polygon") continue;
    const rings = s.poly.rings.list;
    fills.push([polygon.area(rings, false), { region: it.index + 1, rings, evenOdd: false }]);
  }
  // stable, as Rust's sort
  fills.sort((a, b) => cmpF64(b[0], a[0]));
  return RegionMap.of(
    grid,
    fills.map((f) => f[1]),
  );
}

/** The distance transform, its maxima and their index (Rust `free_space`). */
interface FreeSpace {
  dt: Float64Array;
  seeds: Seed[];
  seedIndex: StaticIndex;
}

function freeSpace(
  model: Model,
  grid: GridSpec,
  classes: Class[],
  dynamic: Dynamic,
  indexCell: number,
  regions: RegionMap | null,
): FreeSpace {
  const hardMask = new MaskRaster(grid);
  if (dynamic.labelItems.isHard()) {
    for (const it of model.items) {
      const s = it.mark();
      if (s !== null) hardMask.shape(s);
    }
  }
  const hardCov = hardMask.intoCoverage();
  const hardSats: Sat[] = [];
  for (const c of classes) if (c.label.isHard() && c.sat !== null) hardSats.push(c.sat);
  const la = model.labelArea;
  const cols = grid.cols;
  // on a region map, the free space is the open space (spec §4.8): seeds lie in the sea
  const ids = regions !== null ? regions.ids : null;
  const dt = distanceTransform(grid, (i) => {
    if (hardCov[i]! > 0 || (ids !== null && ids[i] !== 0)) return true;
    const c = i % cols;
    const r = Math.trunc(i / cols);
    for (let k = 0; k < hardSats.length; k++) if (hardSats[k]!.cell(c, r) > 0) return true;
    if (la === null) return false;
    // !la.contains_point(grid.cell_center(c, r))
    const x = grid.ox + (c + 0.5) * grid.cell;
    const y = grid.oy + (r + 0.5) * grid.cell;
    return !(x >= la.x0 && x <= la.x1 && y >= la.y0 && y <= la.y1);
  });
  const seeds = dtMaxima(grid, dt, model.defaultEm * 0.4);
  const seedIndex = new StaticIndex(
    seeds.map((s) => Rect.fromCenter(s[0], 0, 0)),
    model.extent,
    indexCell * 2,
  );
  return { dt, seeds, seedIndex };
}

/**
 * Whether a primitive rasterized into `sat` can overlap or touch `r`: no exact test is
 * needed when none does. Every point of a primitive in the grid has a cell that the
 * primitive covers or touches less than half a cell away.
 */
export function mayMeet(grid: GridSpec, sat: Sat, r: Rect): boolean {
  // (`r.inflate(grid.cell)`)
  const x0 = r.x0 - grid.cell;
  const y0 = r.y0 - grid.cell;
  const x1 = r.x1 + grid.cell;
  const y1 = r.y1 + grid.cell;
  const e = grid.extent();
  const within = x0 >= e.x0 - EPS && x1 <= e.x1 + EPS && y0 >= e.y0 - EPS && y1 <= e.y1 + EPS;
  return !within || sat.anyXY(grid, x0, y0, x1, y1);
}

/** Set the samples of `p` in the mask of its class. */
export function rasterizePrim(m: MaskRaster, p: Prim): void {
  switch (p.kind) {
    case "disc":
      m.disc(p.c, p.r);
      break;
    case "rect":
      m.rect(p.rect.x0, p.rect.y0, p.rect.x1, p.rect.y1);
      break;
    case "polygon":
      m.polygon(p.rings.list, p.evenOdd);
      break;
    case "polyline": {
      const pts = p.points;
      const n = pts.length;
      if (n === 1) m.disc(pts[0]!, p.hw);
      for (let i = 0; i + 1 < n; i++) m.capsule(pts[i]!, pts[i + 1]!, p.hw);
      if (p.closed && n > 2) m.capsule(pts[n - 1]!, pts[0]!, p.hw);
      break;
    }
    case "shape":
      m.shape(p.shape);
      break;
  }
}

/** `Prim::overlaps_rect`: the open rectangle overlaps the primitive's interior. */
export function primOverlapsRect(p: Prim, r: Rect): boolean {
  switch (p.kind) {
    case "disc": {
      const c = p.c;
      if (p.r <= EPS) {
        // r.inflate(-EPS).contains_point(c)
        const d = -EPS;
        return c.x >= r.x0 - d && c.x <= r.x1 + d && c.y >= r.y0 - d && c.y <= r.y1 + d;
      }
      return rectDistPointXY(r.x0, r.y0, r.x1, r.y1, c.x, c.y) < p.r - EPS;
    }
    case "rect":
      return p.rect.overlaps(r);
    case "polygon":
      return polygon.overlapsRect(p.rings, p.evenOdd, p.bbox, r);
    case "polyline": {
      const pts = p.points;
      const n = pts.length;
      const hw = p.hw;
      const segs = (n > 0 ? n - 1 : 0) + (p.closed && n > 2 ? 1 : 0);
      for (let i = 0; i < segs; i++) {
        const a = pts[i]!;
        const b = pts[(i + 1) % n]!;
        if (hw <= EPS) {
          if (segOverlapsRectXY(a.x, a.y, b.x, b.y, r.x0, r.y0, r.x1, r.y1)) return true;
        } else if (distSegRectXY(a.x, a.y, b.x, b.y, r.x0, r.y0, r.x1, r.y1) < hw - EPS) return true;
      }
      return n === 1 && r.distPoint(pts[0]!) < hw - EPS;
    }
    case "shape":
      return p.shape.overlapsRect(r);
  }
}

/** `Prim::dist_rect`: distance between the rectangle and the primitive (0 if they overlap or touch). */
export function primDistRect(p: Prim, r: Rect): number {
  switch (p.kind) {
    case "disc":
      return maxf(rectDistPointXY(r.x0, r.y0, r.x1, r.y1, p.c.x, p.c.y) - p.r, 0);
    case "rect":
      return p.rect.distRect(r);
    case "polygon":
      return polygon.distRect(p.rings, p.evenOdd, p.bbox, r);
    case "polyline": {
      const pts = p.points;
      const n = pts.length;
      const segs = (n > 0 ? n - 1 : 0) + (p.closed && n > 2 ? 1 : 0);
      let m = n === 1 ? r.distPoint(pts[0]!) : Infinity;
      for (let i = 0; i < segs; i++) {
        const a = pts[i]!;
        const b = pts[(i + 1) % n]!;
        m = minf(m, distSegRectXY(a.x, a.y, b.x, b.y, r.x0, r.y0, r.x1, r.y1));
      }
      return maxf(m - p.hw, 0);
    }
    case "shape":
      return p.shape.distRect(r);
  }
}

/** `Prim::dist_segment`: distance between segment `ab` and the primitive (0 if they intersect). */
export function primDistSegment(p: Prim, a: P, b: P): number {
  switch (p.kind) {
    case "disc":
      return maxf(distPointSegXY(p.c.x, p.c.y, a.x, a.y, b.x, b.y) - p.r, 0);
    case "rect":
      return distSegRectXY(a.x, a.y, b.x, b.y, p.rect.x0, p.rect.y0, p.rect.x1, p.rect.y1);
    case "polygon":
      return polygon.distSegmentXY(p.rings, p.evenOdd, a.x, a.y, b.x, b.y);
    case "polyline": {
      const pts = p.points;
      const n = pts.length;
      const segs = (n > 0 ? n - 1 : 0) + (p.closed && n > 2 ? 1 : 0);
      let m = Infinity;
      for (let i = 0; i < segs; i++) {
        const q = pts[i]!;
        const s = pts[(i + 1) % n]!;
        m = minf(m, segSegDistXY(a.x, a.y, b.x, b.y, q.x, q.y, s.x, s.y));
      }
      if (n === 1) m = distPointSegXY(pts[0]!.x, pts[0]!.y, a.x, a.y, b.x, b.y);
      return maxf(m - p.hw, 0);
    }
    case "shape":
      return p.shape.distSegment(a, b);
  }
}
