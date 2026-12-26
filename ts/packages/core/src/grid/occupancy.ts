/**
 * Occupancy grids for quick, exact rejection of label boxes (placed labels, item marks);
 * port of `rust/crates/la-core/src/grid/occupancy.rs`.
 *
 * The row bitsets use 32-bit words (Rust: 64-bit); the set of occupied cells and every
 * answer are the same.
 *
 * @module
 */

import { EPS, Rect, distPointSegXY } from "../geom/index.js";
import * as polygon from "../geom/polygon.js";
import type { PolyShape, Shape } from "../geom/shape.js";
import { clampf, maxf, minf, toIndex } from "../math.js";

/**
 * Margin of the quick rejection test (2 × `EPS`, so that a hit implies an overlap in the
 * sense of `Rect.overlaps`).
 */
export const OCC_MARGIN = 2 * EPS;

/** Output of {@link Occupancy.span}: `[start, end)`. */
const SPAN = new Int32Array(2);

/** A query window `[c0, c1, r0, r1]` (cell index ranges `c0..c1` × `r0..r1`). */
export type Window = Int32Array;

/** A new {@link Window} buffer. */
export function newWindow(): Window {
  return new Int32Array(4);
}

/** The bits of word `w` among the cells `c0..c1` (words `w0..=w1`). */
function spanMask(w: number, w0: number, w1: number, c0: number, c1: number): number {
  const lo = w === w0 ? c0 & 31 : 0;
  const hi = w === w1 ? ((c1 - 1) & 31) + 1 : 32;
  return hi - lo === 32 ? -1 : ((1 << (hi - lo)) - 1) << lo;
}

/**
 * Fine grid counting, per cell, the placed rectangular labels whose interior contains the
 * cell center, mirrored in a per-row bitset of non-zero cells. A candidate box whose
 * interior contains an occupied cell center (with margin) overlaps a placed label: an
 * exact rejection test (placed labels in `State.occupancy`, item marks in
 * `Obstacles.itemOcc`) that misses only overlaps thinner than a cell.
 */
export class Occupancy {
  private readonly ox: number;
  private readonly oy: number;
  private readonly cell: number;
  private readonly invCell: number;
  private readonly cols: number;
  private readonly rows: number;
  private readonly count: Uint16Array;
  /**
   * `words` 32-bit words per row; bit `c % 32` of word `c / 32` of row `r` =
   * `count[r * cols + c] > 0` (an `Int32Array`, so that the JIT keeps the word arithmetic
   * in 32-bit integers).
   */
  private readonly bits: Int32Array;
  private readonly words: number;
  /**
   * For grids that no longer change ({@link freeze}): summed-area table of the occupied
   * cells, `(cols + 1) × (rows + 1)`, so that a window query is O(1).
   */
  private sat: Int32Array | null = null;
  /** Scratch window of {@link blocked}. */
  private readonly win = newWindow();
  /** Scratch box of {@link blocked} and {@link window}. */
  private readonly box = new Float64Array(4);

  constructor(extent: Rect) {
    // about 1M cells at most, and never finer than 2 px
    const area = maxf(extent.w() * extent.h(), 1);
    const cell = maxf(2, Math.sqrt(area / 1.0e6));
    const cols = clampCount(toIndex(Math.ceil(extent.w() / cell)));
    const rows = clampCount(toIndex(Math.ceil(extent.h() / cell)));
    const words = (cols + 31) >>> 5;
    this.ox = extent.x0;
    this.oy = extent.y0;
    this.cell = cell;
    this.invCell = 1 / cell;
    this.cols = cols;
    this.rows = rows;
    this.count = new Uint16Array(cols * rows);
    this.bits = new Int32Array(words * rows);
    this.words = words;
  }

  /**
   * Cells `k` (along one axis) whose centers `o + (k + 0.5)·cell` lie inside `(a, b)`
   * shrunk by the margin, as a half-open index range in {@link SPAN}. Mark and query use
   * the same computation; its rounding error (~1e-13 px) is far below the margin, so a
   * cell center counted inside both a placed label and a candidate implies an overlap.
   */
  private span(o: number, n: number, a: number, b: number): void {
    // t0 < k < t1: k from floor(t0) + 1 to ceil(t1) (exclusive), clamped to 0..n.
    // Integer arithmetic on values clamped to ±4.5e15 (< 2^52, where floor and ceil are
    // exact; anything beyond lies off the grid either way). A NaN converts to 0.
    const t0 = clampf((a + OCC_MARGIN - o) * this.invCell - 0.5, -4.5e15, 4.5e15);
    const t1 = clampf((b - OCC_MARGIN - o) * this.invCell - 0.5, -4.5e15, 4.5e15);
    const i0 = t0 === t0 ? Math.trunc(t0) : 0;
    const fr = i0 - (i0 > t0 ? 1 : 0) + 1;
    const f = fr > 0 ? fr : 0;
    const i1 = t1 === t1 ? Math.trunc(t1) : 0;
    const lr = i1 + (i1 < t1 ? 1 : 0);
    const l = lr < n ? lr : n;
    if (l <= f) {
      SPAN[0] = 0;
      SPAN[1] = 0;
      return;
    }
    SPAN[0] = f;
    SPAN[1] = l;
  }

  /** Builds the summed-area table of a grid that will not change any more (marking again drops it). */
  freeze(): void {
    const w = this.cols + 1;
    // at most 4096 × 4096 cells: the sums fit in an Int32Array
    const sat = new Int32Array(w * (this.rows + 1));
    const { cols, words, bits, count } = this;
    for (let r = 0; r < this.rows; r++) {
      const prev = r * w;
      const cur = (r + 1) * w;
      // a row without occupied cells repeats the sums of the row above
      let k = 0;
      while (k < words && bits[r * words + k] === 0) k++;
      if (k === words) {
        sat.copyWithin(cur + 1, prev + 1, prev + w);
        continue;
      }
      let run = 0;
      for (let c = 0; c < cols; c++) {
        run += count[r * cols + c]! > 0 ? 1 : 0;
        sat[cur + c + 1] = sat[prev + c + 1]! + run;
      }
    }
    this.sat = sat;
  }

  /** Add (or remove) a rectangle: cells whose centers lie strictly inside it. */
  mark(r: Rect, add: boolean): void {
    this.sat = null;
    this.span(this.ox, this.cols, r.x0, r.x1);
    const c0 = SPAN[0]!;
    const c1 = SPAN[1]!;
    this.span(this.oy, this.rows, r.y0, r.y1);
    const r0 = SPAN[0]!;
    const r1 = SPAN[1]!;
    if (c0 >= c1) return;
    const count = this.count;
    const bits = this.bits;
    // the bits of the span, word by word
    const w0 = c0 >>> 5;
    const w1 = (c1 - 1) >>> 5;
    for (let row = r0; row < r1; row++) {
      const base = row * this.cols;
      const wbase = row * this.words;
      if (add) {
        for (let c = c0; c < c1; c++) {
          const v = count[base + c]!;
          if (v < 65535) count[base + c] = v + 1;
        }
        for (let w = w0; w <= w1; w++) bits[wbase + w] |= spanMask(w, w0, w1, c0, c1);
        continue;
      }
      let left = 0;
      for (let c = c0; c < c1; c++) {
        const v = count[base + c]!;
        const nv = v > 0 ? v - 1 : 0;
        count[base + c] = nv;
        left |= nv;
      }
      for (let w = w0; w <= w1; w++) {
        const m = spanMask(w, w0, w1, c0, c1);
        if (left === 0) {
          bits[wbase + w] &= ~m;
          continue;
        }
        // another label still covers some cells of this word
        let free = 0;
        const hi = Math.min((w + 1) << 5, c1);
        for (let c = Math.max(w << 5, c0); c < hi; c++) if (count[base + c] === 0) free |= 1 << (c & 31);
        bits[wbase + w] &= ~(m & free);
      }
    }
  }

  /** Whether any occupied cell center lies strictly inside `r`. */
  blocked(r: Rect): boolean {
    const b = this.box;
    b[0] = r.x0;
    b[1] = r.y0;
    b[2] = r.x1;
    b[3] = r.y1;
    return this.windowBox(b, this.win) && this.blockedIn(this.win);
  }

  /** {@link blocked} of the box `[b[0], b[2]] × [b[1], b[3]]`. */
  blockedBox(b: Float64Array): boolean {
    return this.windowBox(b, this.win) && this.blockedIn(this.win);
  }

  /**
   * The cells whose centers lie strictly inside `r`, into `w`; false if there are none.
   * Grids with the same cells ({@link sameCells}) can share a window.
   */
  window(r: Rect, w: Window): boolean {
    const b = this.box;
    b[0] = r.x0;
    b[1] = r.y0;
    b[2] = r.x1;
    b[3] = r.y1;
    return this.windowBox(b, w);
  }

  /**
   * {@link window} of the box `[b[0], b[2]] × [b[1], b[3]]`. The box comes in a typed
   * array (hot callers: the candidate filter) and the spans of {@link span} are computed
   * inline, so that no coordinate is passed as a (boxed) argument.
   */
  windowBox(b: Float64Array, w: Window): boolean {
    // The spans of `span`: first = floor(t0) + 1 (1 for a NaN, as `trunc` of 0 there),
    // end = ceil(t1) (0 for a NaN), both on the clamped values, so exact.
    const inv = this.invCell;
    // columns: span(ox, cols, b[0], b[2])
    const tx0 = clampf((b[0]! + OCC_MARGIN - this.ox) * inv - 0.5, -4.5e15, 4.5e15);
    const tx1 = clampf((b[2]! - OCC_MARGIN - this.ox) * inv - 0.5, -4.5e15, 4.5e15);
    const fx = tx0 === tx0 ? Math.floor(tx0) + 1 : 1;
    const c0 = fx > 0 ? fx : 0;
    const lx = tx1 === tx1 ? Math.ceil(tx1) : 0;
    const c1 = lx < this.cols ? lx : this.cols;
    if (c1 <= c0) return false;
    // rows: span(oy, rows, b[1], b[3])
    const ty0 = clampf((b[1]! + OCC_MARGIN - this.oy) * inv - 0.5, -4.5e15, 4.5e15);
    const ty1 = clampf((b[3]! - OCC_MARGIN - this.oy) * inv - 0.5, -4.5e15, 4.5e15);
    const fy = ty0 === ty0 ? Math.floor(ty0) + 1 : 1;
    const r0 = fy > 0 ? fy : 0;
    const ly = ty1 === ty1 ? Math.ceil(ty1) : 0;
    const r1 = ly < this.rows ? ly : this.rows;
    if (r1 <= r0) return false;
    w[0] = c0;
    w[1] = c1;
    w[2] = r0;
    w[3] = r1;
    return true;
  }

  /** Whether the two grids have the same cells. */
  sameCells(o: Occupancy): boolean {
    return this.ox === o.ox && this.oy === o.oy && this.cell === o.cell && this.cols === o.cols && this.rows === o.rows;
  }

  /** Whether any cell of the window is occupied. */
  blockedIn(win: Window): boolean {
    const c0 = win[0]!;
    const c1 = win[1]!;
    const r0 = win[2]!;
    const r1 = win[3]!;
    const w0 = c0 >>> 5;
    const w1 = (c1 - 1) >>> 5;
    const sat = this.sat;
    // The summed-area table answers in O(1), but its four reads in a table of several MB
    // miss the cache: for windows of a few words (label boxes) the bitset scan is faster
    // in V8. Both give the same answer.
    if (sat !== null && (r1 - r0) * (w1 - w0 + 1) > 24) {
      const s = this.cols + 1;
      const n = sat[r1 * s + c1]! - sat[r0 * s + c1]! - (sat[r1 * s + c0]! - sat[r0 * s + c0]!);
      return n !== 0;
    }
    const stride = this.words;
    const bits = this.bits;
    // bits c0 % 32 .. 31 of the first word and 0 .. (c1 - 1) % 32 of the last one
    const first = -1 << (c0 & 31);
    const last = (-1 >>> (31 - ((c1 - 1) & 31))) | 0;
    if (w0 === w1) {
      // the common case: the window lies in one word of every row
      const m = first & last;
      for (let k = r0 * stride + w0; k < r1 * stride; k += stride) if ((bits[k]! & m) !== 0) return true;
      return false;
    }
    for (let row = r0; row < r1; row++) {
      const base = row * stride;
      if ((bits[base + w0]! & first) !== 0 || (bits[base + w1]! & last) !== 0) return true;
      for (let k = base + w0 + 1; k < base + w1; k++) if (bits[k] !== 0) return true;
    }
    return false;
  }

  /** Add a shape: cells whose centers lie strictly inside it (by more than the margin). */
  markShape(s: Shape): void {
    this.sat = null;
    const bb = s.bbox();
    this.span(this.ox, this.cols, bb.x0, bb.x1);
    const c0 = SPAN[0]!;
    const c1 = SPAN[1]!;
    this.span(this.oy, this.rows, bb.y0, bb.y1);
    const r0 = SPAN[0]!;
    const r1 = SPAN[1]!;
    if (s.kind === "polygon") {
      this.markPolygon(s.poly, c0, c1, r0, r1);
      return;
    }
    const cell = this.cell;
    for (let row = r0; row < r1; row++) {
      const y = this.oy + (row + 0.5) * cell;
      for (let c = c0; c < c1; c++) {
        const x = this.ox + (c + 0.5) * cell;
        if (s.containsByXY(x, y, OCC_MARGIN)) this.markCell(c, row);
      }
    }
  }

  /**
   * {@link markShape} of a polygon with the cells `c0..c1` × `r0..r1` in its bounding box,
   * edge by edge: the winding number of a cell center is the sum of the crossings left of it
   * in its row.
   */
  private markPolygon(p: PolyShape, c0: number, c1: number, r0: number, r1: number): void {
    const { ox, oy, cell } = this;
    const cols = c1 - c0;
    const turns = new Int32Array(cols * (r1 - r0));
    // the centers on the outline, or closer to it than the margin
    const edge = new Uint8Array(turns.length);
    for (const ring of p.rings.distinct()) {
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i]!;
        const b = ring[(i + 1) % ring.length]!;
        const near = 3 * OCC_MARGIN;
        this.span(ox, this.cols, minf(a.x, b.x) - near, maxf(a.x, b.x) + near);
        const k0 = Math.max(SPAN[0]!, c0);
        const k1 = Math.min(SPAN[1]!, c1);
        this.span(oy, this.rows, minf(a.y, b.y) - near, maxf(a.y, b.y) + near);
        const end = Math.min(SPAN[1]!, r1);
        for (let row = Math.max(SPAN[0]!, r0); row < end; row++) {
          const start = (row - r0) * cols;
          const y = oy + (row + 0.5) * cell;
          for (let c = k0; c < k1; c++) {
            if (distPointSegXY(ox + (c + 0.5) * cell, y, a.x, a.y, b.x, b.y) <= OCC_MARGIN) edge[start + c - c0] = 1;
          }
          if (a.y > y !== b.y > y) {
            this.span(ox, this.cols, a.x + ((y - a.y) / (b.y - a.y)) * (b.x - a.x), Infinity);
            const c = Math.max(SPAN[0]!, c0);
            if (c < Math.min(SPAN[1]!, c1)) turns[start + c - c0]! += b.y > a.y ? 1 : -1;
          }
        }
      }
    }
    for (let row = r0; row < r1; row++) {
      let sum = 0;
      for (let c = c0; c < c1; c++) {
        const k = (row - r0) * cols + c - c0;
        sum += turns[k]!;
        if (edge[k] === 0 && polygon.covers(p.rings, p.evenOdd, sum)) this.markCell(c, row);
      }
    }
  }

  private markCell(c: number, row: number): void {
    const k = row * this.cols + c;
    const v = this.count[k]!;
    this.count[k] = v < 65535 ? v + 1 : v;
    this.bits[row * this.words + (c >>> 5)] |= 1 << (c & 31);
  }

  /** Whether nothing is marked. */
  isEmpty(): boolean {
    for (let i = 0; i < this.bits.length; i++) if (this.bits[i] !== 0) return false;
    return true;
  }
}

function clampCount(n: number): number {
  return n < 1 ? 1 : n > 4096 ? 4096 : n;
}
