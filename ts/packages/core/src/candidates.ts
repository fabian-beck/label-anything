/**
 * Candidates (spec §6): a label box of an item with its leaders. They are generated in
 * `generate.ts` (adjacent, slider, internal), `leaders.ts` (distant) and `boundary.ts`;
 * port of `rust/crates/la-core/src/candidates.rs`.
 *
 * @module
 */

import { EPS, P, Rect, bboxOf, distSegRect, segOverlapsConvexXY, segOverlapsRect } from "./geom/index.js";
import { RoundRectShape, Shape, shapesOverlap } from "./geom/shape.js";
import type { Ink, Variant } from "./labels.js";
import { ceilFast, clampf, minf } from "./math.js";
import { type LabelShape, LeaderStyle, Pos, posName } from "./model/index.js";

/** Candidate model. */
export const Kind = { Adjacent: 0, Slider: 1, Internal: 2, Distant: 3, Boundary: 4, Fan: 5 } as const;
export type Kind = (typeof Kind)[keyof typeof Kind];

const KIND_NAMES = ["adjacent", "slider", "internal", "distant", "boundary", "fan"] as const;

/** `Kind::name`. */
export function kindName(k: Kind): string {
  return KIND_NAMES[k];
}

/** Whether such labels stand in a column (`Kind::in_column`). */
export function inColumn(k: Kind): boolean {
  return k === Kind.Boundary || k === Kind.Fan;
}

/**
 * How near its start, in clearances, a leader of such a label may pass another start or mark
 * closer than the clearance (spec §7). At 45°, the steepest that most leaders of columns are,
 * one passes what is √2 clearances from its start at one clearance (`Kind::start_reach`).
 */
export function startReach(k: Kind): number {
  return inColumn(k) ? Math.SQRT2 : 1;
}

/**
 * Reported anchor side (Rust `enum Side`): a {@link Pos} (0–7), or one of
 * {@link SIDE_INTERNAL}, {@link SIDE_DISTANT}, {@link SIDE_BOUNDARY}, {@link SIDE_FAN}.
 */
export type Side = number;
export const SIDE_INTERNAL: Side = 8;
export const SIDE_DISTANT: Side = 9;
export const SIDE_BOUNDARY: Side = 10;
export const SIDE_FAN: Side = 11;

/** `Side::name`. */
export function sideName(s: Side): string {
  if (s === SIDE_INTERNAL) return "internal";
  if (s === SIDE_DISTANT) return "distant";
  if (s === SIDE_BOUNDARY) return "boundary";
  if (s === SIDE_FAN) return "fan";
  return posName(s as Pos);
}

/**
 * Why a candidate is infeasible (Rust `enum Block`): a static obstacle class index (≥ 0)
 * or one of the reserved negative codes.
 */
export type Block = number;
export const BLOCK_EDGE: Block = -1;
export const BLOCK_ITEMS: Block = -2;
export const BLOCK_LABELS: Block = -3;
export const BLOCK_LEADERS: Block = -4;
/** A label too much in other items' regions (`placement.regions`). */
export const BLOCK_REGIONS: Block = -5;

/** A leader polyline from the item to the label's port. */
export class Leader {
  /** From the item (boundary + gap, or tip) to the port. */
  pts: P[];
  port: P;
  style: LeaderStyle;
  bends: number;
  len: number;
  /** Underline below the first text line (port = baseline). */
  underline: [P, P] | null = null;
  /** Quadratic Bézier control points for curved leaders: (start, control, end). */
  curve: [P, P, P] | null = null;
  /** For fan leaders: which member the leader points to. */
  member: number | null = null;
  /** A stub (spec §6.9): the short leader of an adjacent or slider label near other marks. */
  stub = false;

  constructor(pts: P[], style: LeaderStyle) {
    let len = 0;
    for (let i = 0; i + 1 < pts.length; i++) len += pts[i]!.dist(pts[i + 1]!);
    this.pts = pts;
    this.port = pts.length > 0 ? pts[pts.length - 1]! : new P(0, 0);
    this.style = style;
    this.bends = pts.length > 2 ? (pts.length - 2) & 0xff : 0;
    this.len = len;
  }

  /** Number of segments including the underline. */
  segCount(): number {
    return (this.pts.length > 0 ? this.pts.length - 1 : 0) + (this.underline !== null ? 1 : 0);
  }

  /** Start of segment `k` (see {@link segCount}). */
  segA(k: number): P {
    return k < this.pts.length - 1 ? this.pts[k]! : this.underline![0];
  }

  /** End of segment `k`. */
  segB(k: number): P {
    return k < this.pts.length - 1 ? this.pts[k + 1]! : this.underline![1];
  }

  /** Segments including the underline. */
  segments(): [P, P][] {
    const out: [P, P][] = [];
    for (let k = 0; k < this.segCount(); k++) out.push([this.segA(k), this.segB(k)]);
    return out;
  }

  /**
   * Goes straight on from the port on the label's box `rect` to its shape `s` (up to 0.01 px).
   * A straight leader that would miss the shape turns to its nearest point; one in a given
   * direction (`angles`) stays on the box.
   */
  reach(s: Shape, v: Variant, rect: Rect): void {
    const was = this.port;
    const d = was.sub(this.pts[this.pts.length - 2]!).norm();
    let on = 0;
    for (let k = 0; k < 64; k++) {
      const p = was.add(d.mul(on));
      const left = s.signedDistance(p);
      if (left <= 0.01) return this.endAt(p);
      on += left;
    }
    if (this.pts.length === 2 && this.style !== LeaderStyle.Angles) this.endAt(v.closestPoint(rect, was));
  }

  private endAt(p: P): void {
    const n = this.pts.length;
    this.len += this.pts[n - 2]!.dist(p) - this.pts[n - 2]!.dist(this.port);
    this.pts[n - 1] = p;
    this.port = p;
    this.bb = null;
  }

  /** Cache of {@link bbox} (computed on first use, once the underline is set). */
  private bb: Rect | null = null;

  bbox(): Rect {
    let r = this.bb;
    if (r === null) {
      r = bboxOf(this.pts);
      if (this.underline !== null) r = r.addPoint(this.underline[0]).addPoint(this.underline[1]);
      this.bb = r;
    }
    return r;
  }
}

/**
 * Whether leader `l` hits the label box `r`: passes through it, or, for a stub, comes closer
 * than `gap` (the space two labels keep, spec §6.9).
 */
export function leaderHitsLabel(l: Leader, r: Rect, gap: number): boolean {
  const n = l.segCount();
  if (l.stub && gap > EPS) {
    for (let k = 0; k < n; k++) if (distSegRect(l.segA(k), l.segB(k), r) < gap - EPS) return true;
    return false;
  }
  for (let k = 0; k < n; k++) if (segOverlapsRect(l.segA(k), l.segB(k), r)) return true;
  return false;
}

/**
 * The share of `defaults.margin` a label needs to keep its warm-start place (spec §4.4):
 * from another label that keeps its own, and from other marks. A label takes a new place
 * only with the whole margin but leaves its old one only when its neighbours come closer
 * than half of it.
 */
export const WARM_MARGIN = 0.5;

/**
 * A turned label: the label of an area anchor along the polygon's main axis (spec §6.5) or
 * of a line anchor along the line (spec §6.5a).
 */
export interface Turn {
  /** Degrees, clockwise on screen. */
  angle: number;
  /** The label box before it is turned about its center (the reported box). */
  upright: Rect;
  /**
   * The cover: the bounding boxes of the pieces the label is cut into along its length,
   * which stand for it in the tests against upright boxes.
   */
  cover: Rect[];
}

/** Most pieces of a turned label's cover. */
const COVER_MAX = 32.0;

/**
 * `Turn::of`: the label of half size (`hw`, `hh`) around `c`, turned by `angle` (its `cos`
 * and `sin`): its bounding box, the turn and its exact shape.
 */
export function turnOf(c: P, hw: number, hh: number, angle: number, cos: number, sin: number): [Rect, Turn, Shape] {
  const ac = Math.abs(cos);
  const asn = Math.abs(sin);
  const bbox = Rect.fromCenter(c, hw * ac + hh * asn, hw * asn + hh * ac);
  const n = hh > 0.0 ? clampf(ceilFast(hw / hh), 1.0, COVER_MAX) : COVER_MAX;
  const phw = hw / n;
  const ex = phw * ac + hh * asn;
  const ey = phw * asn + hh * ac;
  const cover: Rect[] = [];
  for (let k = 0; k < n; k++) {
    const t = ((k + 0.5) / n - 0.5) * 2.0 * hw;
    cover.push(Rect.fromCenter(c.add(new P(t, 0.0).rotate(cos, sin)), ex, ey));
  }
  const shape = new RoundRectShape(c, hw, hh, 0.0, cos, sin);
  return [bbox, { angle, upright: Rect.fromCenter(c, hw, hh), cover }, shape];
}

/** A label candidate. */
export class Cand {
  leaders: Leader[] = [];
  /** A turned label (`lshape` is then the turned box). */
  turn: Turn | null = null;
  /**
   * A label inside its area: the room it lacks and its distance from the pole (spec §6.5;
   * cost term `w_distance · inside`).
   */
  inside = 0;
  /** Static cost (valid when `feasible`). */
  cost = 0;
  /** Statically feasible: no hard constraint rejects the candidate. */
  feasible = true;
  /** The first hard constraint that rejected the candidate. */
  blocked: Block | null = null;
  /**
   * Static cost and feasibility are computed (ladder candidates are evaluated lazily, only
   * once they are free of placed labels).
   */
  evaluated = false;
  /** Boundary side (0 left, 1 right, 2 top, 3 bottom) of boundary candidates. */
  bside = 255;
  /**
   * Exact label shape for non-rectangular labels (icons with circle, rounded or polygon
   * shapes); null = the box itself.
   */
  lshape: Shape | null = null;
  /**
   * The outline of the label's text relative to the box's top-left corner
   * ({@link Variant.ink}); other labels' leaders may cross the box outside it. Null: the box
   * itself.
   */
  ink: Ink | null = null;
  /**
   * A warm-start candidate: the previous box (at any size) or a nudge of it; it keeps
   * {@link WARM_MARGIN} of the margin.
   */
  warm = false;
  /**
   * The previous box itself in a pinned solve (`warm_start.pin`, spec §10.1): the
   * `regions` rule and `placement.own_nearest` do not reject it.
   */
  pin = false;
  /**
   * A candidate of the fallback search for an item without a place: a pass of the refined
   * search or the ladder's `distant:f` step (spec §6.4).
   */
  fallback = false;

  constructor(
    public item: number,
    public variant: number,
    public level: number,
    public kind: Kind,
    public side: Side,
    /** Position rank (cost term `w_position · rank / 8`). */
    public rank: number,
    /** The label box; of a turned label its bounding box. */
    public rect: Rect,
  ) {}

  /** Cache of {@link bbox} (computed on first use, once the leaders are complete). */
  private bb: Rect | null = null;

  /** Whether two candidates of an item are the same place for the same label. */
  samePlace(o: Cand): boolean {
    if (this.variant !== o.variant || !this.rect.eq(o.rect) || this.kind !== o.kind || this.side !== o.side || this.rank !== o.rank) return false;
    const [t, u] = [this.turn, o.turn];
    if (t !== u && (t === null || u === null || t.angle !== u.angle || !t.upright.eq(u.upright))) return false;
    if (this.leaders.length !== o.leaders.length) return false;
    for (let k = 0; k < this.leaders.length; k++) {
      const a = this.leaders[k]!;
      const b = o.leaders[k]!;
      if (a.member !== b.member || a.stub !== b.stub || a.pts.length !== b.pts.length) return false;
      for (let i = 0; i < a.pts.length; i++) if (!a.pts[i]!.eq(b.pts[i]!)) return false;
    }
    return true;
  }

  /** The label has a stub (spec §6.9). */
  hasStub(): boolean {
    return this.leaders.length > 0 && this.leaders[0]!.stub;
  }

  /** Bounding box of label and leaders. */
  bbox(): Rect {
    let r = this.bb;
    if (r === null) {
      r = this.rect;
      for (const l of this.leaders) r = r.union(l.bbox());
      this.bb = r;
    }
    return r;
  }

  /** Interiors of the two labels overlap (exact for non-rectangular labels). */
  labelOverlaps(other: Cand): boolean {
    if (!this.rect.overlaps(other.rect)) return false;
    const a = this.lshape;
    const b = other.lshape;
    if (a === null) return b === null ? true : b.overlapsRect(this.rect);
    return b === null ? a.overlapsRect(other.rect) : shapesOverlap(a, b);
  }

  /**
   * The labels overlap or, with `gap > EPS`, their boxes come closer than `gap`
   * ({@link WARM_MARGIN} of it when both are warm-start candidates). Boxes `gap` apart up to
   * rounding (stacked columns) keep it.
   */
  labelOverlapsGap(other: Cand, gap: number): boolean {
    const g = this.warm && other.warm ? WARM_MARGIN * gap : gap;
    if (!(g > EPS)) return this.labelOverlaps(other);
    if (!(this.rect.distRect(other.rect) < g - EPS)) return false;
    if (this.turn === null && other.turn === null) return true;
    // a turned label keeps the gap with every box of its cover
    const as = this.boxes();
    const bs = other.boxes();
    for (let i = 0; i < as.length; i++) {
      for (let j = 0; j < bs.length; j++) {
        if (as[i]!.distRect(bs[j]!) < g - EPS) return true;
      }
    }
    return false;
  }

  /** Cache of the one-box list of {@link boxes}. */
  private own: Rect[] | null = null;

  /** The upright boxes that stand for the label: its box, or the cover of a turned label. */
  boxes(): readonly Rect[] {
    if (this.turn !== null) return this.turn.cover;
    if (this.own === null || this.own[0] !== this.rect) this.own = [this.rect];
    return this.own;
  }

  /** The label box as reported: before a turned label is turned. */
  upright(): Rect {
    return this.turn !== null ? this.turn.upright : this.rect;
  }

  /** The rotation of the label (degrees, clockwise on screen; 0 when it is not turned). */
  angle(): number {
    return this.turn !== null ? this.turn.angle : 0.0;
  }

  /** The distance between the label (its boxes) and shape `s`. */
  distShape(s: Shape): number {
    if (this.turn === null) return s.distRect(this.rect);
    let d = Infinity;
    for (const b of this.turn.cover) d = minf(d, s.distRect(b));
    return d;
  }

  /**
   * Whether leader `l` of another label hits the label: passes through the outline of its
   * text or, without one, through its boxes; a stub comes closer than `gap` to its boxes
   * ({@link leaderHitsLabel}).
   */
  leaderHits(l: Leader, gap: number): boolean {
    if (this.turn === null) {
      const ink = this.ink;
      if (ink !== null && !(l.stub && gap > EPS)) {
        const r = this.rect;
        for (let k = 0; k < l.segCount(); k++) {
          const a = l.segA(k);
          const b = l.segB(k);
          if (!segOverlapsRect(a, b, r)) continue;
          // (the outline is found for the first leader through the box)
          const hull = ink();
          if (hull === null || segOverlapsConvexXY(a.x - r.x0, a.y - r.y0, b.x - r.x0, b.y - r.y0, hull)) return true;
        }
        return false;
      }
      return leaderHitsLabel(l, this.rect, gap);
    }
    for (const b of this.turn.cover) if (leaderHitsLabel(l, b, gap)) return true;
    return false;
  }

  /**
   * Take the label's exact shape, on which its leaders end, and text outline from its variant
   * `v` (a turned label keeps its own shape and has no outline).
   */
  setVariantShape(v: Variant): void {
    if (this.turn === null) {
      this.lshape = labelShape(this.rect, v.shape);
      this.ink = v.ink;
      if (this.lshape !== null) for (const l of this.leaders) l.reach(this.lshape, v, this.rect);
    }
  }

  /** The label's interior overlaps shape `s`. */
  labelOverlapsShape(s: Shape): boolean {
    return this.lshape === null ? s.overlapsRect(this.rect) : shapesOverlap(this.lshape, s);
  }

  /** A shallow copy with its own leader list (Rust `Clone`; leaders are not mutated). */
  clone(): Cand {
    const c = new Cand(this.item, this.variant, this.level, this.kind, this.side, this.rank, this.rect);
    c.leaders = this.leaders.slice();
    c.cost = this.cost;
    c.feasible = this.feasible;
    c.blocked = this.blocked;
    c.evaluated = this.evaluated;
    c.bside = this.bside;
    c.lshape = this.lshape;
    c.ink = this.ink;
    c.warm = this.warm;
    c.pin = this.pin;
    c.fallback = this.fallback;
    c.turn = this.turn;
    c.inside = this.inside;
    return c;
  }
}

/** Whether labels of this shape are their box ({@link labelShape} gives null). */
export function isRectShape(shape: LabelShape): boolean {
  switch (shape.kind) {
    case "rect":
      return true;
    case "rounded":
      return shape.r <= 0;
    case "circle":
      return false;
    case "polygon":
      return shape.pts.length < 3;
  }
}

/** The exact shape of a label box with the given label shape (null for rectangles). */
export function labelShape(rect: Rect, shape: LabelShape): Shape | null {
  switch (shape.kind) {
    case "rect":
      return null;
    case "rounded":
      return shape.r <= 0 ? null : Shape.rect(rect.center(), rect.w(), rect.h(), shape.r, 0);
    case "circle":
      return Shape.circle(rect.center(), minf(rect.w(), rect.h()) * 0.5);
    case "polygon": {
      if (shape.pts.length < 3) return null;
      const o = new P(rect.x0, rect.y0);
      return Shape.polygon([shape.pts.map((q) => q.add(o))], false, rect.center());
    }
  }
}

/**
 * Decides whether the label box in {@link KEEP_BOX} of variant `vi` is created (the
 * candidate filter of `Solve.generateMode`; see there).
 */
export type KeepFn = (vi: number) => boolean;

/**
 * The label box `[x0, y0, x1, y1]` a {@link KeepFn} decides on; the generators write it
 * before each call. (A typed array instead of arguments: coordinates passed to a call
 * that is not inlined would be boxed, one allocation each.)
 */
export const KEEP_BOX = new Float64Array(4);
