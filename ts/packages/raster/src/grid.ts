// Area averaging of per-pixel values into a coverage grid (spec §4.6), quantization and
// dilation — the same arithmetic, in the same order, as the Rust crate (grid.rs):
//
//   h[py][gx]   = Σ over px ascending:  h + v(px, py) · wx(px, gx)      (h starts at 0)
//   cov[gy][gx] = Σ over py ascending:  cov + wy(py, gy) · h[py][gx]    (cov starts at 0)
//
// with axis weights `overlap / cell`, `overlap = min(p1, g1) − max(p0, g0)` kept when > 0.

/** The coverage grid geometry in canvas pixels (row-major `cols × rows` square cells). */
export interface GridSpec {
  /** Canvas x of the grid's left edge. */
  readonly originX: number;
  /** Canvas y of the grid's top edge. */
  readonly originY: number;
  /** Cell size in canvas pixels (> 0). */
  readonly cell: number;
  /** Number of columns. */
  readonly cols: number;
  /** Number of rows. */
  readonly rows: number;
}

/**
 * Where a raster lies on the canvas: `scale` raster pixels per canvas pixel (2 = HiDPI)
 * and the canvas position `[x, y]` of the raster's top-left corner.
 */
export interface RasterPlacement {
  readonly scale: number;
  readonly offset: readonly [number, number];
}

function fmin(a: number, b: number): number {
  return a < b ? a : b;
}

function fmax(a: number, b: number): number {
  return a > b ? a : b;
}

/** Overlap weights between the pixels of one raster axis and the cells of one grid axis. */
export class Axis {
  /** `cells[offs[i]..offs[i + 1]]` (ascending) and `weights[..]` belong to pixel `i`. */
  readonly offs: Int32Array;
  readonly cells: Int32Array;
  readonly weights: Float64Array;
  /** Pixels `lo..hi` contain every pixel with at least one pair. */
  readonly lo: number;
  readonly hi: number;
  /** Largest `last cell − first cell + 1` of any pixel. */
  readonly span: number;

  constructor(nPx: number, offset: number, scale: number, origin: number, cell: number, nCells: number) {
    const offs = new Int32Array(nPx + 1);
    const cells: number[] = [];
    const weights: number[] = [];
    let lo = nPx;
    let hi = 0;
    let span = 0;
    for (let i = 0; i < nPx; i++) {
      const p0 = offset + i / scale;
      const p1 = offset + (i + 1) / scale;
      const start = cells.length;
      if (nCells > 0) {
        const t = Math.floor((p0 - origin) / cell);
        let j = t > 0 ? (t < nCells - 1 ? t : nCells - 1) : 0;
        while (j > 0 && origin + j * cell > p0) j--;
        while (j < nCells) {
          const g0 = origin + j * cell;
          if (g0 >= p1) break;
          const g1 = origin + (j + 1) * cell;
          const overlap = fmin(p1, g1) - fmax(p0, g0);
          if (overlap > 0) {
            cells.push(j);
            weights.push(overlap / cell);
          }
          j++;
        }
      }
      if (cells.length > start) {
        if (i < lo) lo = i;
        hi = i + 1;
        const s = cells[cells.length - 1]! - cells[start]! + 1;
        if (s > span) span = s;
      }
      offs[i + 1] = cells.length;
    }
    this.offs = offs;
    this.cells = Int32Array.from(cells);
    this.weights = Float64Array.from(weights);
    this.lo = hi === 0 ? 0 : lo;
    this.hi = hi;
    this.span = span;
  }
}

/** `floor(cov·255 + 1/2)` clamped to 255; a positive coverage never quantizes to 0. */
export function quantize(cov: number): number {
  const t = cov * 255 + 0.5;
  return t >= 255 ? 255 : t >= 1 ? t | 0 : cov > 0 ? 1 : 0;
}

/**
 * Streams raster rows (ascending) into `k` coverage grids with the summation order
 * above, keeping only the grid rows touched by the current raster row as accumulators.
 * The grids hold the quantized coverages, or, as `Float64Array`, the coverages themselves.
 */
export class Resampler<Grid extends Uint8Array | Float64Array = Uint8Array> {
  private readonly cap: number;
  /** `cap × k × gcols` accumulators; slot `gy % cap` holds grid row `gy`. */
  private readonly acc: Float64Array;
  /** `k × gcols` horizontal sums of the current raster row. */
  private readonly h: Float64Array;
  readonly out: Grid[];
  private nextFinal = 0;

  constructor(
    private readonly cols: Axis,
    private readonly rows: Axis,
    private readonly gcols: number,
    private readonly grows: number,
    private readonly k: number,
    grid: new (cells: number) => Grid,
  ) {
    this.cap = Math.max(rows.span, 1);
    this.acc = new Float64Array(this.cap * k * gcols);
    this.h = new Float64Array(k * gcols);
    this.out = [];
    for (let c = 0; c < k; c++) this.out.push(new grid(gcols * grows));
  }

  /** Starts raster row `py`; returns `false` (skip the row) if it touches no grid row. */
  beginRow(py: number): boolean {
    const a = this.rows.offs[py]!;
    if (a === this.rows.offs[py + 1]) return false;
    const first = this.rows.cells[a]!;
    while (this.nextFinal < first) this.finalize(this.nextFinal++);
    return true;
  }

  /** Adds value `v` of pixel `px` to class `cls` (`h += v · w`). */
  add(cls: number, px: number, v: number): void {
    const { offs, cells, weights } = this.cols;
    const base = cls * this.gcols;
    const b = offs[px + 1]!;
    for (let t = offs[px]!; t < b; t++) this.h[base + cells[t]!] += v * weights[t]!;
  }

  /** Adds the `values` of the pixels of a row, all of its columns, to class `cls`. */
  addRow(cls: number, values: Float64Array): void {
    const { lo, hi, offs, cells, weights } = this.cols;
    const { h } = this;
    const base = cls * this.gcols;
    for (let px = lo, t = offs[lo]!; px < hi; px++) {
      const v = values[px]!;
      for (const b = offs[px + 1]!; t < b; t++) h[base + cells[t]!] += v * weights[t]!;
    }
  }

  /** Ends raster row `py`: `cov[gy][gx] += wy · h[gx]` for its grid rows, then clears `h`. */
  endRow(py: number): void {
    const { offs, cells, weights } = this.rows;
    const { cap, acc, h } = this;
    const b = offs[py + 1]!;
    for (let t = offs[py]!; t < b; t++) {
      const base = (cells[t]! % cap) * h.length;
      const wy = weights[t]!;
      for (let i = 0; i < h.length; i++) acc[base + i] += wy * h[i]!;
    }
    h.fill(0);
  }

  /** Fills in grid row `gy` and frees its slot. */
  private finalize(gy: number): void {
    const slot = gy % this.cap;
    const { gcols, k, acc } = this;
    for (let cls = 0; cls < k; cls++) {
      const base = (slot * k + cls) * gcols;
      const out = this.out[cls]!;
      const o = gy * gcols;
      if (out instanceof Float64Array) out.set(acc.subarray(base, base + gcols), o);
      else for (let gx = 0; gx < gcols; gx++) out[o + gx] = quantize(acc[base + gx]!);
      acc.fill(0, base, base + gcols);
    }
  }

  /** Finalizes all remaining rows and returns the `k` grids. */
  finish(): Grid[] {
    while (this.nextFinal < this.grows) this.finalize(this.nextFinal++);
    return this.out;
  }
}

/**
 * Applies a 3×3 maximum filter `times` times in place (cells outside the grid ignored):
 * one clamped `(2t+1)²` window maximum, whose radius grows from `rad` to `rad + d` with the
 * maxima `d` cells to either side (`d ≤ 2·rad + 1`, so that the windows meet).
 */
export function dilate(grid: Uint8Array, cols: number, rows: number, times: number): void {
  const r = Math.min(times, Math.max(cols, rows));
  const wide = new Uint8Array(grid.length);
  let rad = 0;
  while (rad < r) {
    const d = Math.min(2 * rad + 1, r - rad);
    for (let y = 0; y < rows; y++) {
      const o = y * cols;
      for (let x = 0; x < cols; x++) {
        wide[o + x] = max3(grid[o + x]!, grid[o + Math.max(x - d, 0)]!, grid[o + Math.min(x + d, cols - 1)]!);
      }
    }
    for (let y = 0; y < rows; y++) {
      const o = y * cols;
      const above = Math.max(y - d, 0) * cols;
      const below = Math.min(y + d, rows - 1) * cols;
      for (let x = 0; x < cols; x++) grid[o + x] = max3(wide[o + x]!, wide[above + x]!, wide[below + x]!);
    }
    rad += d;
  }
}

function max3(a: number, b: number, c: number): number {
  const m = a > b ? a : b;
  return m > c ? m : c;
}
