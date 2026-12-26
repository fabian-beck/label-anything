/**
 * The resolved model: a validated problem with presets, defaults, units and coordinates
 * applied, backgrounds loaded and item geometry built; port of
 * `rust/crates/la-core/src/model/mod.rs`.
 *
 * @module
 */

import { RasterError, parseHexColor } from "@label-anything/raster";
import type { FontSpec } from "../api.js";
import { type Backends, NO_BACKENDS } from "../backends.js";
import {
  type Env,
  type Geom,
  type RasterOpts,
  type RgbaImage,
  type SvgDoc,
  SvgRuleError,
  docRegions,
  envRasterOverride,
  envReadFile,
  envSvg,
} from "../env.js";
import { Affine, P, Rect, bboxOf, clipSegRect, closestOnSeg, distSegRect, segInRect } from "../geom/index.js";
import { type CurvePoints, MAX_CURVE_POINTS, PathError, flatten } from "../geom/path.js";
import {
  Rings,
  area as polygonArea,
  clipRing,
  contains,
  convexHull,
  mainAxis,
  orientHoles,
  orientRings,
  polylabel,
  polylabelWithout,
  strokeRings,
} from "../geom/polygon.js";
import { Shape } from "../geom/shape.js";
import type { RegionFill } from "../grid/regions.js";
import { asArray, asBool, asF64, asI64, asStr, asU64, at, errorMessage, get, isObject, items as itemsOf, parseRustF64 } from "../json.js";
import { clampf, cmpF64, len2d, maxf, minf, sinCosDeg } from "../math.js";
import { Opts, lookup, sourceOpt } from "../options.js";
import { Length } from "../units.js";
import { Issue, sourceClasses, unknownClass } from "../validate.js";
import {
  Attach,
  DegradeOpts,
  type InternalPolicy,
  LeaderOpts,
  LeaderStyle,
  Models,
  Omission,
  OutputOpts,
  PlacementOpts,
  type Pos,
  SolverOpts,
  type Step,
  type Ties,
  Weights,
  internalPolicyParse,
  leaderStyleName,
  positionOrder,
  stepParse,
} from "./opts.js";

export * from "./opts.js";

/** Shape of a fixed-size label (icon, box), relative to its box. */
export type LabelShape =
  | { kind: "rect" }
  | { kind: "rounded"; r: number }
  | { kind: "circle" }
  /** Polygon relative to the box's top-left corner. */
  | { kind: "polygon"; pts: P[] };

/** `LabelShape::parse`. */
export function labelShapeParse(s: string | null, polygon: unknown): LabelShape {
  if (s === "circle") return { kind: "circle" };
  if (s === "polygon") return { kind: "polygon", pts: pointsOf(polygon === undefined ? null : polygon) };
  if (s !== null && s.startsWith("rounded:")) return { kind: "rounded", r: parseRustF64(s.slice(8)) ?? 0 };
  return { kind: "rect" };
}

export type Truncate = "none" | "end" | "middle";

function truncateParse(s: string): Truncate {
  return s === "end" ? "end" : s === "middle" ? "middle" : "none";
}

/** How the lines of a text label align within its box (`label.align`, `defaults.align`; spec §5.1). */
export type TextAlign = "start" | "center" | "end";

function textAlignParse(s: string): TextAlign {
  return s === "start" ? "start" : s === "end" ? "end" : "center";
}

/** `TextAlign::factor`: the share of the space left of a line, by which it stands in from the left edge. */
export function textAlignFactor(a: TextAlign): number {
  return a === "start" ? 0 : a === "end" ? 1 : 0.5;
}

/** Resolved font of a label. */
export class FontSel {
  constructor(
    public family: string,
    public weight: number,
    public italic: boolean,
    public size: number,
    public lineHeight: number,
    /** Font file (data URL or path) to register for this family/weight/style. */
    public file: string | null,
  ) {}

  clone(): FontSel {
    return new FontSel(this.family, this.weight, this.italic, this.size, this.lineHeight, this.file);
  }

  spec(scale: number): FontSpec {
    return { family: this.family, weight: this.weight, italic: this.italic, size: this.size * scale };
  }
}

export interface WrapSpec {
  maxWidth: number | null;
  /** `null`: as many as `max_width` needs, or 1 with `truncate` (spec §5.3). */
  maxLines: number | null;
  balance: boolean;
  /** Shortens a text that needs more lines than `max_lines`. */
  truncate: Truncate;
}

export interface TextSpec {
  text: string;
  alternatives: string[];
  wrap: WrapSpec | null;
  /** Host-measured `(width, height, lines)`. */
  explicit: [number, number, string[]] | null;
  align: TextAlign;
  font: FontSel;
}

export const FixedKind = { Icon: 0, Box: 1 } as const;
export type FixedKind = (typeof FixedKind)[keyof typeof FixedKind];

export type PartSpec =
  | { kind: "text"; spec: TextSpec }
  | { kind: "fixed"; fixed: FixedKind; w: number; h: number; shape: LabelShape };

export type LabelSpec =
  | { kind: "text"; spec: TextSpec }
  | { kind: "fixed"; fixed: FixedKind; w: number; h: number; shape: LabelShape }
  /** `gap` is resolved against the item's font size where it is used. */
  | { kind: "composite"; row: boolean; gap: Length; align: string; parts: PartSpec[] };

/** `LabelSpec::text`: the label's main text (for expressions and debug output). */
export function labelText(l: LabelSpec): string {
  switch (l.kind) {
    case "text":
      return l.spec.text;
    case "fixed":
      return "";
    case "composite": {
      const t: string[] = [];
      for (const p of l.parts) if (p.kind === "text") t.push(p.spec.text);
      return t.join(" ");
    }
  }
}

const BLANK = /^\p{White_Space}*$/u;

/**
 * Whether the label of the problem `label` has nothing to draw (spec §5.1): blank texts only
 * (empty or white space), none of a size given by the host.
 */
function isBlankLabel(label: unknown): boolean {
  const blank = (t: unknown): boolean => {
    const text = get(t, "text");
    const sized = typeof get(t, "width") === "number" && typeof get(t, "height") === "number";
    return get(t, "type") === "text" && !sized && typeof text === "string" && BLANK.test(text);
  };
  const parts = get(label, "parts");
  return Array.isArray(parts) ? parts.every(blank) : blank(label);
}

/** An area anchor's polygon. */
export interface Area {
  shape: Shape;
  pole: P;
  poleDist: number;
  /**
   * The pole of the item's own part, what the smaller areas leave of the polygon, with its
   * distance from the own part's boundary (spec §6.5). null: the pole is no smaller one's,
   * or the own part has no room for the dot.
   */
  own: [pole: P, dist: number] | null;
  /**
   * Half the diagonal of the polygon's bounding box: the scale of a label's distance from
   * the pole (spec §6.5).
   */
  radius: number;
  /** The frame of labels turned along the polygon's main axis (null: horizontal labels only). */
  turn: AreaTurn | null;
  /** A label is turned at most this far (degrees). */
  maxRotation: number;
  /**
   * The part in view of a polygon that runs out of it (spec §6.5): where the labels are
   * placed. Null: in the whole polygon.
   */
  part: Area | null;
}

/**
 * The frame of an area's turned labels (spec §6.5): the polygon turned back about the
 * pole by the labels' angle, in which such a label is an upright box.
 */
export interface AreaTurn {
  /** Degrees, clockwise on screen. */
  angle: number;
  cos: number;
  sin: number;
  shape: Shape;
}

/**
 * The radius of an area's dot (px): the areas it would cover have one, and an own part has
 * its pole when a point of it is this far inside (spec §6.5).
 */
export const AREA_DOT = 2;

/** A main axis less than this far from the horizontal turns no label (degrees). */
export const AREA_TURN_MIN = 10.0;

/**
 * Smaller polygons that the searches for the poles of own parts cut out in all, per area
 * item (spec §6.5): areas that lie in one another by the hundred would each be cut out of
 * every larger one.
 */
export const OWN_PART_WORK = 32;

/**
 * An area item's polygon (oriented, in px), its pole with the pole's distance from the
 * boundary, and the pole of its own part with its distance from the own part's boundary.
 */
type Poled = [rings: Rings, pole: P, dist: number, own: [P, number] | null];

/**
 * The polygons of the area items among `items` with their poles (spec §6.5). A pole in the
 * polygon of a smaller one would point at that item: such an item has an own part, what
 * the smaller ones leave of it, when the dot has room there, in sight: `sight` gives where
 * the dot of the item with this pole is seen and reached, its view or else the canvas.
 * The searches have a work budget.
 */
function areaPoles(items: readonly unknown[], toPx: Affine, sight: (pole: P | null) => Rect | null): (Poled | null)[] {
  const areas = items.map((it): Poled | null => {
    const a = get(it, "anchor") ?? null;
    if (asStr(get(a, "type")) !== "area") return null;
    const pv = get(a, "polygon");
    const outline: P[][] = [pointsOf(pv === undefined ? null : pv).map((p) => toPx.apply(p))];
    for (const h of itemsOf(get(a, "holes"))) outline.push(pointsOf(h).map((p) => toPx.apply(p)));
    orientHoles(outline);
    const rings = new Rings(outline);
    return [rings, ...polylabel(rings, false, 0.5), null];
  });
  // the areas from the smallest: the smaller ones come first
  const order: [size: number, item: number, bb: Rect][] = [];
  areas.forEach((a, i) => {
    if (a !== null) order.push([polygonArea(a[0].list, false), i, bboxOf(a[0].list.flat())]);
  });
  order.sort((a, b) => cmpF64(a[0], b[0]));
  let work = OWN_PART_WORK * order.length;
  order.forEach(([size, i, bb], at) => {
    const area = areas[i]!;
    const [rings, pole] = area;
    let smaller = at;
    while (smaller > 0 && !(order[smaller - 1]![0] < size)) smaller--;
    let holds = false;
    for (let r = 0; r < smaller && !holds; r++) {
      const k = order[r]!;
      holds = k[2].containsPoint(pole) && contains(areas[k[1]]![0], false, pole);
    }
    if (!holds) return;
    const cut: Rings[] = [];
    for (let r = 0; r < smaller; r++) {
      const k = order[r]!;
      if (k[2].touches(bb)) cut.push(areas[k[1]]![0]);
    }
    if (cut.length > work) return;
    work -= cut.length;
    const own = polylabelWithout(rings, false, cut, 0.5);
    // (a view that cuts the polygon may cut off that pole, and so may the canvas: the dot
    // or the leader's end would be out of sight, and beyond the canvas no leader would
    // reach it)
    const seen = sight(pole);
    const dot = Rect.fromCenter(own[0], AREA_DOT, AREA_DOT);
    if (own[1] >= AREA_DOT && (seen === null || seen.containsRect(dot))) area[3] = own;
  });
  return areas;
}

/** `Area::new`. */
export function newArea(outline: P[][], maxRotation: number): Area {
  const rings = new Rings(outline);
  const [pole, poleDist] = polylabel(rings, false, 0.5);
  return poledArea(rings, pole, poleDist, null, maxRotation);
}

/**
 * `Area::poled`: the area of a polygon with its pole and the pole's distance from the
 * boundary, and with the pole of its own part and that one's distance from its boundary
 * (spec §6.5).
 */
function poledArea(rings: Rings, pole: P, poleDist: number, own: [P, number] | null, maxRotation: number): Area {
  const outline = rings.list;
  const angle = areaAngle(mainAxis(outline, pole), maxRotation);
  const turn = angle !== null ? newAreaTurn(outline, pole, angle) : null;
  const shape = Shape.polygon(rings, false, pole);
  const bb = shape.bbox();
  return { radius: 0.5 * len2d(bb.w(), bb.h()), shape, pole, poleDist, own, turn, maxRotation, part: null };
}

/** `AreaTurn::new`. */
function newAreaTurn(rings: P[][], pole: P, angle: number): AreaTurn {
  const [sin, cos] = sinCosDeg(angle);
  const turned = rings.map((r) => r.map((q) => pole.add(q.sub(pole).unrotate(cos, sin))));
  return { angle, cos, sin, shape: Shape.polygon(turned, false, pole) };
}

/**
 * `Area::part_in`: the part of the polygon of `a` inside `view` (spec §6.5), without rings
 * where nothing of it is; null for a polygon that lies in `view`.
 */
function partIn(a: Area, view: Rect): Area | null {
  if (a.shape.kind !== "polygon" || view.containsRect(a.shape.bbox())) return null;
  const rings = a.shape.poly.rings.list.map((r) => clipRing(r, view)).filter((r) => r.length >= 3);
  // the polygon's largest circle is the part's, too, while it lies in view: a label at the
  // pole keeps its place while the view cuts the rest of the polygon
  let part: Area;
  if (view.containsRect(Rect.fromCenter(a.pole, a.poleDist, a.poleDist))) {
    const turn = a.turn !== null ? newAreaTurn(rings, a.pole, a.turn.angle) : null;
    part = { ...a, turn, shape: Shape.polygon(rings, false, a.pole), part: null };
  } else {
    part = newArea(rings, a.maxRotation);
  }
  // so is that of its own part
  part.own = a.own !== null && view.containsRect(Rect.fromCenter(a.own[0], a.own[1], a.own[1])) ? a.own : null;
  return part;
}

/** `Area::spot`: the item's reference point (spec §6.5): the pole of its own part, else its pole. */
export function areaSpot(area: Area): P {
  return area.own === null ? area.pole : area.own[0];
}

/**
 * `Area::center`: the pole of a label that needs `room` above and below its middle (spec
 * §6.5): the own part's where that is as far from the own part's boundary, else the
 * polygon's.
 */
export function areaCenter(area: Area, room: number): P {
  return area.own !== null && area.own[1] >= room ? area.own[0] : area.pole;
}

/**
 * The angle of an area's turned labels (spec §6.5): the main axis, read upwards when it is
 * vertical, none when it is less than {@link AREA_TURN_MIN} from the horizontal, and at
 * most `max` degrees.
 */
export function areaAngle(axis: number | null, max: number): number | null {
  if (axis === null) return null;
  const a = axis >= 90.0 ? -90.0 : axis;
  if (!(max > 0.0) || !(Math.abs(a) >= AREA_TURN_MIN)) return null;
  return a > max ? max : a < -max ? -max : a;
}

/**
 * A line anchor's polyline (spec §6.5a): an edge of a node-link diagram, a street, a
 * river.
 */
export class Line {
  /** The points in canvas px (consecutive duplicates dropped). */
  pts: P[] = [];
  /** The arc length up to each point. */
  cum: number[] = [];
  len: number;
  /** The stroke width (px). */
  width: number;
  /** The point halfway along the line: the item's reference point. */
  mid: P;
  /** A label is turned along a stretch at most this far from the horizontal (degrees). */
  maxRotation: number;

  constructor(points: readonly P[], width: number, maxRotation: number) {
    for (const q of points) {
      const last = this.pts.length > 0 ? this.pts[this.pts.length - 1]! : null;
      if (last === null || !(last.x === q.x && last.y === q.y)) this.pts.push(q);
    }
    for (let k = 0; k < this.pts.length; k++) this.cum.push(k === 0 ? 0.0 : this.cum[k - 1]! + this.pts[k - 1]!.dist(this.pts[k]!));
    this.len = this.cum.length > 0 ? this.cum[this.cum.length - 1]! : 0.0;
    this.width = Number.isFinite(width) && width > 0.0 ? width : 0.0;
    this.maxRotation = maxRotation;
    this.mid = new P(0.0, 0.0);
    this.mid = this.at(0.5 * this.len)[1];
  }

  /**
   * The point at arc length `s` (clamped to the line) and the index of its segment: the
   * first whose end lies at `s` or beyond.
   */
  at(s: number): [number, P] {
    const n = this.pts.length;
    if (n < 2) return [0, n > 0 ? this.pts[0]! : new P(0.0, 0.0)];
    let i = 0;
    while (i + 2 < n && this.cum[i + 1]! < s) i += 1;
    const l = this.cum[i + 1]! - this.cum[i]!;
    const t = l > 0.0 ? clampf((s - this.cum[i]!) / l, 0.0, 1.0) : 0.0;
    return [i, this.pts[i]!.lerp(this.pts[i + 1]!, t)];
  }

  /** The arc length of the point of the line nearest to `p` (the first on ties). */
  project(p: P): number {
    let bestD = Infinity;
    let bestS = 0.0;
    for (let k = 0; k + 1 < this.pts.length; k++) {
      const a = this.pts[k]!;
      const q = closestOnSeg(p, a, this.pts[k + 1]!);
      const d = p.dist(q);
      if (d < bestD) {
        bestD = d;
        bestS = this.cum[k]! + a.dist(q);
      }
    }
    return bestS;
  }

  /**
   * The least and the largest offset from `o` along `n` of the stretch between the arc
   * lengths `s0` and `s1`: of its two ends and the points between them.
   */
  deviation(s0: number, s1: number, o: P, n: P): [number, number] {
    const [ia, a] = this.at(s0);
    const [ib, b] = this.at(s1);
    const da = a.sub(o).dot(n);
    const db = b.sub(o).dot(n);
    let lo = minf(da, db);
    let hi = maxf(da, db);
    for (let k = ia + 1; k <= ib; k++) {
      const d = this.pts[k]!.sub(o).dot(n);
      lo = minf(lo, d);
      hi = maxf(hi, d);
    }
    return [lo, hi];
  }

  /**
   * The arc lengths of the longest piece of the line inside `view` (spec §6.5a; the first on
   * ties).
   */
  pieceIn(view: Rect): [number, number] | null {
    let best: [number, number] | null = null;
    let cur: [number, number] | null = null;
    const longer = (c: [number, number] | null, b: [number, number] | null): [number, number] | null =>
      c !== null && (b === null || c[1] - c[0] > b[1] - b[0]) ? c : b;
    for (let k = 0; k + 1 < this.pts.length; k++) {
      const l = this.cum[k + 1]! - this.cum[k]!;
      const t = clipSegRect(this.pts[k]!, this.pts[k + 1]!, view);
      if (t !== null) {
        const x0 = this.cum[k]! + t[0] * l;
        const x1 = this.cum[k]! + t[1] * l;
        if (cur !== null && x0 <= cur[1] + 1e-9) cur = [cur[0], x1];
        else {
          best = longer(cur, best);
          cur = [x0, x1];
        }
      } else {
        best = longer(cur, best);
        cur = null;
      }
    }
    return longer(cur, best);
  }

  /**
   * Whether the label box of half size (`hw`, `hh`) around `c`, turned by (`cos`, `sin`),
   * keeps `need` px from the line.
   */
  clear(c: P, hw: number, hh: number, cos: number, sin: number, need: number): boolean {
    if (this.pts.length === 0) return true;
    const r = new Rect(-hw, -hh, hw, hh);
    const rx = hw + need;
    const ry = hh + need;
    let a = this.pts[0]!.sub(c).unrotate(cos, sin);
    for (let k = 1; k < this.pts.length; k++) {
      const b = this.pts[k]!.sub(c).unrotate(cos, sin);
      const away = (a.x < -rx && b.x < -rx) || (a.x > rx && b.x > rx) || (a.y < -ry && b.y < -ry) || (a.y > ry && b.y > ry);
      if (!away && distSegRect(a, b, r) < need) return false;
      a = b;
    }
    return true;
  }

  /**
   * How near the line comes to the label box of half size (`hw`, `hh`) around `c`, turned
   * by (`cos`, `sin`): its distance (`reach` for a line at least that far away), and how
   * far along the text its parts within `near` of the box run.
   */
  nearLabel(c: P, hw: number, hh: number, cos: number, sin: number, reach: number, near: number): [number, number] {
    if (this.pts.length === 0) return [reach, 0.0];
    const r = new Rect(-hw, -hh, hw, hh);
    const rx = hw + reach;
    const ry = hh + reach;
    const nx = hw + near;
    const ny = hh + near;
    let best = reach;
    let lo = hw;
    let hi = -hw;
    let a = this.pts[0]!.sub(c).unrotate(cos, sin);
    for (let k = 1; k < this.pts.length; k++) {
      const b = this.pts[k]!.sub(c).unrotate(cos, sin);
      const away = (a.x < -rx && b.x < -rx) || (a.x > rx && b.x > rx) || (a.y < -ry && b.y < -ry) || (a.y > ry && b.y > ry);
      if (!away) {
        best = minf(best, distSegRect(a, b, r));
        const t = clipSeg(a, b, nx, ny);
        if (t !== null) {
          const x0 = a.x + t[0] * (b.x - a.x);
          const x1 = a.x + t[1] * (b.x - a.x);
          lo = minf(lo, minf(x0, x1));
          hi = maxf(hi, maxf(x0, x1));
        }
      }
      a = b;
    }
    const run = minf(hi, hw) - maxf(lo, -hw);
    return [best, maxf(run, 0.0)];
  }

  /** The parts of the line's segments inside `r`. */
  inside(r: Rect): [P, P][] {
    const out: [P, P][] = [];
    for (let k = 1; k < this.pts.length; k++) {
      const s = segInRect(this.pts[k - 1]!, this.pts[k]!, r);
      if (s !== null) out.push(s);
    }
    return out;
  }

  bbox(): Rect {
    return bboxOf(this.pts);
  }
}

/** Per-item resolved lengths (px). */
export interface ItemLengths {
  padding: number;
  /** `defaults.margin`: the space the label keeps from other items' marks. */
  margin: number;
  offset: number;
  innerPadding: number;
  maxDistance: number;
  minDistance: number;
  leaderMin: number;
  leaderMax: number;
  anchorGap: number;
  /** The space the label's leader keeps from other marks and leaders (spec §7). */
  clearance: number;
  boundaryMargin: number;
  /** `placement.stub_length` and `placement.stub_reach` (spec §6.9). */
  stubLength: number;
  stubReach: number;
}

/** `ItemLengths::label_gap`: the space the label keeps from other labels (spec §4.4). */
export function labelGap(l: ItemLengths): number {
  return 2 * l.margin;
}

/** Per-item lengths before resolution against the item's font size. */
export interface ItemLengthSpec {
  padding: Length;
  margin: Length;
  offset: Length;
  innerPadding: Length;
  maxDistance: Length;
  minDistance: Length;
  leaderMin: Length;
  leaderMax: Length;
  anchorGap: Length;
  boundaryMargin: Length;
  stubLength: Length;
  stubReach: Length;
}

/** `ItemLengthSpec::resolve`: the lengths in px for a font size of `em` px. */
export function resolveLengths(l: ItemLengthSpec, em: number): ItemLengths {
  const margin = l.margin.px(em);
  return {
    padding: l.padding.px(em),
    margin,
    offset: l.offset.px(em),
    innerPadding: l.innerPadding.px(em),
    maxDistance: l.maxDistance.px(em),
    // (no ring lies beyond the largest distance)
    minDistance: minf(l.minDistance.px(em), l.maxDistance.px(em)),
    leaderMin: l.leaderMin.px(em),
    leaderMax: l.leaderMax.px(em),
    anchorGap: l.anchorGap.px(em),
    // (not the margin's: with less, leaders crowd; with more, labels are lost)
    clearance: 0.4 * em,
    boundaryMargin: l.boundaryMargin.px(em),
    stubLength: l.stubLength.px(em),
    stubReach: l.stubReach.px(em),
  };
}

/**
 * Where a font class ends in the priority order (`first`): a number of items or a share
 * of all items (Rust `enum ClassEnd`).
 */
export type ClassEnd = { kind: "count"; n: number } | { kind: "share"; f: number };

/**
 * A font class (`priority.font_classes`, spec §9.4): the items up to rank `first`
 * (cumulative; `null` = all the rest) that no earlier class took get their label's text
 * scaled by `scale`, in `weight` when given.
 */
export interface FontClass {
  first: ClassEnd | null;
  scale: number;
  weight: number | null;
}

/** `FontClass::from_value`: parse one class object; `null` for invalid input. */
export function fontClassFrom(v: unknown): FontClass | null {
  let first: ClassEnd | null = null;
  const fv = get(v, "first");
  if (fv === undefined || fv === null) first = null;
  else if (typeof fv === "number") first = { kind: "count", n: Math.trunc(Math.max(fv, 0)) };
  else if (typeof fv === "string") {
    if (!fv.endsWith("%")) return null;
    const num = fv.slice(0, -1);
    if (!RUST_F64_PCT.test(num)) return null;
    first = { kind: "share", f: Number(num) / 100 };
  } else return null;
  let scale = 1;
  const sv = get(v, "scale");
  if (sv !== undefined) {
    if (typeof sv !== "number") return null;
    scale = sv;
  }
  let weight: number | null = null;
  const wv = get(v, "weight");
  if (wv !== undefined) {
    weight = weightOf(wv);
    if (weight === null) return null;
  }
  return { first, scale, weight };
}

/** The decimal numbers the schema's share pattern admits (`25`, `2.5`, `.5`, `25.`). */
const RUST_F64_PCT = /^([0-9]+\.?[0-9]*|\.[0-9]+)$/;

/** `keep_with` membership. */
export type KeepWith = { kind: "set"; name: string } | { kind: "ids"; ids: string[] };

/** A resolved item. */
export class Item {
  constructor(
    public index: number,
    public id: string,
    /** Reference point in canvas px. */
    public anchor: P,
    /**
     * The labeled mark (for area anchors: the dot at the pole, unless `bare`; for line
     * anchors: the one halfway along the line).
     */
    public shape: Shape,
    public area: Area | null,
    /**
     * An area without a dot: it is large enough to see, so the area itself is the mark (spec
     * §6.5). `shape` is then where its leaders end, no mark that others avoid.
     */
    public bare: boolean,
    public line: Line | null,
    /** Leaders attach at the tip (icon marks). */
    public tip: boolean,
    public label: LabelSpec,
    public font: FontSel,
    public len: ItemLengths,
    /** The lengths before resolution (resolved again when a font class rescales the item). */
    public lenSpec: ItemLengthSpec,
    public models: Models,
    public internal: InternalPolicy,
    /**
     * An area or a line anchor whose label has no place in the area or along the line
     * becomes a point (`placement.fallback`: `point`); `false`: it
     * gets no label.
     */
    public fallback: boolean,
    public positions: Pos[],
    public attrs: unknown,
    public explicitPriority: number | null,
    public explicitTier: number | null,
    public required: boolean,
    public group: string | null,
    public keepWith: KeepWith | null,
    /** `region`: the name of the item's home region (spec §4.8), else found on the map. */
    public region: string | null,
    /** Its place in the problem's `items`: beyond `index` after items without a label. */
    public readonly input = index,
  ) {}

  /** Cache of {@link pole}. */
  private poleCache: P | null = null;

  /**
   * The representative of a group: its own anchor, mark and `tip`. `anchor`, `shape` and
   * `tip` are the group's.
   */
  own: readonly [P, Shape, boolean] | null = null;

  /** The view that the area or the line runs out of (spec §2.3): the label goes in it. */
  view: Rect | null = null;

  /** The scale of the item's font class (1 without one). */
  classScale = 1;

  em(): number {
    return this.font.size;
  }

  /**
   * An area or a line anchor: the label belongs to a polygon or a polyline, and `shape` is
   * at most the dot of a label that fits nowhere in or along it.
   */
  extended(): boolean {
    return this.area !== null || this.line !== null;
  }

  /**
   * An area or a line anchor whose label lies in the area or along the line or nowhere
   * (`placement.fallback`: `none`).
   */
  ownOnly(): boolean {
    return this.extended() && !this.fallback;
  }

  /** The mark that others keep off: `null` for an area without a dot. */
  mark(): Shape | null {
    return this.bare ? null : this.shape;
  }

  /**
   * The distance of the label box `r` from what the item is on the drawing: its mark, or the
   * area itself where that has none.
   */
  distRect(r: Rect): number {
    return this.bare ? this.area!.shape.distRect(r) : this.shape.distRect(r);
  }

  /**
   * Scale the label's text by `f` (font sizes, host-measured text sizes, wrap widths), in
   * `weight` when given (a font class, spec §9.4). The item's font size scales with it, and
   * so do its lengths given in em; lengths in px, icons and boxes keep their size.
   */
  rescale(f: number, weight: number | null): void {
    // new font objects: the Measurer caches the resolved font of each one
    const text = (t: TextSpec): void => {
      t.font = t.font.clone();
      t.font.size *= f;
      if (weight !== null) t.font.weight = weight;
      if (t.wrap !== null && t.wrap.maxWidth !== null) t.wrap.maxWidth *= f;
      if (t.explicit !== null) {
        t.explicit[0] *= f;
        t.explicit[1] *= f;
      }
    };
    this.font = this.font.clone();
    this.font.size *= f;
    if (weight !== null) this.font.weight = weight;
    const l = this.label;
    if (l.kind === "text") text(l.spec);
    else if (l.kind === "composite") {
      for (const p of l.parts) if (p.kind === "text") text(p.spec);
    }
    this.len = resolveLengths(this.lenSpec, this.font.size);
    this.classScale *= f;
  }

  /**
   * The point that a label of the item is reported with and that it moves with on a warm
   * start (spec §11): the reference point. A label that is not `tied` to it by a leader or
   * by the item's dot goes with the polygon, in the area, over its edge or beside its
   * outline: where an own part has the reference point, which the smaller areas move, such
   * a label has the polygon's pole.
   */
  reported(tied: boolean): P {
    const a = this.area;
    return a !== null && !tied && a.own !== null && this.own === null ? a.pole : this.shape.reference();
  }

  /**
   * The pole of inaccessibility of the mark (polygon marks; the reference point of other
   * shapes), computed once.
   */
  pole(): P {
    let p = this.poleCache;
    if (p === null) {
      const s = this.shape;
      p = s.kind === "polygon" ? polylabel(s.poly.rings, s.poly.evenOdd, 0.5)[0] : s.reference();
      this.poleCache = p;
    }
    return p;
  }
}

/** A vector obstacle primitive in canvas px, of class `cls`. */
export type Prim =
  | { kind: "disc"; cls: string; c: P; r: number }
  | { kind: "rect"; cls: string; rect: Rect }
  | { kind: "polygon"; cls: string; rings: Rings; evenOdd: boolean; bbox: Rect }
  | { kind: "polyline"; cls: string; points: P[]; hw: number; closed: boolean }
  | { kind: "shape"; cls: string; shape: Shape };

/** `Prim::bbox`. */
export function primBbox(p: Prim): Rect {
  switch (p.kind) {
    case "disc":
      return Rect.fromCenter(p.c, p.r, p.r);
    case "rect":
      return p.rect;
    case "polygon":
      return p.bbox;
    case "polyline":
      return bboxOf(p.points).inflate(p.hw);
    case "shape":
      return p.shape.bbox();
  }
}

/** The sides `[x0, y0, x1, y1]` of {@link primBbox} into `out`, from position `o` on. */
export function primBboxInto(p: Prim, out: Float64Array, o: number): void {
  if (p.kind === "disc") {
    out[o] = p.c.x - p.r;
    out[o + 1] = p.c.y - p.r;
    out[o + 2] = p.c.x + p.r;
    out[o + 3] = p.c.y + p.r;
    return;
  }
  const b = primBbox(p);
  out[o] = b.x0;
  out[o + 1] = b.y0;
  out[o + 2] = b.x1;
  out[o + 3] = b.y1;
}

/** A decoded raster source with its options. */
export interface RasterSrc {
  img: RgbaImage;
  opts: RasterOpts;
}

/**
 * The leader that a warm-start label came with (spec §6.7): a stub; that of a boundary label,
 * by the side of its column (`sideCode`); those of a group's label, one to each member, which
 * follow from the box; or one of the style in use, moved like the box, with the control points
 * of a curved one.
 */
export type WarmLeader =
  | { kind: "stub" }
  | { kind: "column"; side: number }
  | { kind: "members" }
  | { kind: "line"; pts: P[]; curve: [P, P, P] | null; underline: boolean; fan: boolean };

/** The leader of the warm-start placement `p` with the box `b`; that of a group's label by `leaders`. */
function warmLeaderOf(p: unknown, b: Rect, style: LeaderStyle): WarmLeader | null {
  const model = asStr(get(p, "model"));
  if (model !== "boundary" && itemsOf(get(p, "leaders")).length > 0) return { kind: "members" };
  const leader = get(p, "leader");
  if (leader === undefined) return null;
  if (get(leader, "stub") === true) return { kind: "stub" };
  const pts = pointsOf(get(leader, "points"));
  if (pts.length < 2) return null;
  const port = pts[pts.length - 1]!;
  if (model === "boundary") {
    // (a leader comes through the side of the box that faces the picture, and goes on to the
    // edge of a round label)
    const d = port.sub(b.center());
    const side = Math.abs(d.x) * b.h() >= Math.abs(d.y) * b.w() ? (d.x > 0 ? 0 : 1) : d.y > 0 ? 2 : 3;
    return { kind: "column", side };
  }
  if (asStr(get(leader, "style")) !== leaderStyleName(style)) return null;
  const c = pointsOf(get(leader, "curve"));
  const curve: [P, P, P] | null = c.length === 3 ? [c[0]!, c[1]!, c[2]!] : null;
  const underline = pointsOf(get(leader, "underline")).length === 2;
  return { kind: "line", pts, curve, underline, fan: model === "fan" };
}

/** The resolved problem. */
export class Model {
  /** What the entry point of the solve brings along. */
  backends: Backends = NO_BACKENDS;
  canvas: Rect | null = null;
  /** Labels must stay inside (canvas or region minus padding); null = unbounded. */
  labelArea: Rect | null = null;
  /** Leaders must stay inside (the canvas); null = unbounded. */
  leaderArea: Rect | null = null;
  /** Extent of the grid: the canvas, grown by `canvas.overscan` in a window (spec §2.3). */
  extent: Rect = new Rect(0, 0, 1, 1);
  /** The canvas is a window on a larger drawing (`canvas.overscan`, spec §2.3). */
  window = false;
  /**
   * In a window, the point items whose mark lies entirely beyond the working extent: they
   * are not labeled, their marks count (spec §2.3).
   */
  beyond: boolean[] = [];
  items: Item[] = [];
  /** The items without a label (spec §5.1): not labeled, and no obstacles as items. */
  unlabeled: Item[] = [];
  /** Vector obstacles (problem vector layers and SVG geometry). */
  vector: Prim[] = [];
  rasters: RasterSrc[] = [];
  /** The fills of the region map in paint order (spec §4.8). */
  regionFills: RegionFill[] = [];
  /** The named regions: name → region number. */
  regionIds = new Map<string, number>();
  /** `canvas.background`: the backdrop where no raster lies. */
  background: [number, number, number] = [255, 255, 255];
  avoidLabel: Record<string, unknown> = {};
  avoidLeader: Record<string, unknown> = {};
  placement!: PlacementOpts;
  leaders!: LeaderOpts;
  weights!: Weights;
  solver!: SolverOpts;
  ladder: Step[] = [];
  degrade!: DegradeOpts;
  output!: OutputOpts;
  omission: Omission = Omission.Strict;
  ties: Ties = "input_order";
  maxLabels: number | null = null;
  /** `priority.font_classes`. */
  fontClasses: FontClass[] = [];
  /** The font class of each item (set once the priorities are known). */
  fontClass: (number | null)[] = [];
  /** Priority key level of every item (spec §9.1; 0 = the most important), set with the font classes. */
  keyLevel: number[] = [];
  /** Input coordinates to canvas px (spec §2.2). */
  toPx: Affine = Affine.IDENTITY;
  priorityValue: unknown = null;
  /** `auto` preset: (crowded fraction, models when crowded) unless the user set models. */
  autoCrowded: [number, Models] | null = null;
  gridCell: number | null = null;
  defaultEm = 12;
  shaping = "auto";
  warm: Map<string, Rect | null> = new Map();
  /** `warm_start.pin`: labels keep their warm-start boxes exactly where they still can (spec §10.1). */
  warmPin = false;
  /**
   * `warm_start.pin: "yield"`: pinned labels give way to more important items, and the
   * `regions` class applies to them (spec §10.1).
   */
  warmYield = false;
  /** The items whose warm-start placement says `pin: false`: warm-started, not pinned. */
  warmFree: Set<string> = new Set();
  /** The leader of each warm-start box (the entry's `leader`; spec §6.7). */
  warmLeaders: Map<string, WarmLeader> = new Map();
  /**
   * The items whose warm-start label came neither inside its area nor along its line (the
   * entry's `model` is another one than `internal`; spec §6.7).
   */
  warmApart: Set<string> = new Set();
  /** The rotation of each turned warm-start box (degrees, not 0). */
  warmRotation: Map<string, number> = new Map();
  warnings: Issue[] = [];
  /** Groups of items sharing one label: (representative, members incl. the representative). */
  groups: [number, number[]][] = [];
  /** For each item: the representative of its group (itself for representatives). */
  groupOf: (number | null)[] = [];

  /**
   * Whether item `i` lies beyond the working extent of a window: it gets no label (reason
   * `outside`), its mark counts (spec §2.3).
   */
  isBeyond(i: number): boolean {
    return this.beyond[i] === true;
  }

  /** Whether the warm start has a label for item `i`: a placed one, with its box. */
  hadLabel(i: number): boolean {
    const b = this.warm.get(this.items[i]!.id);
    return b !== undefined && b !== null;
  }

  /**
   * Whether item `i` keeps its warm-start box in this solve (spec §10.1): `warm_start.pin`,
   * and its placement does not say `pin: false`.
   */
  pins(i: number): boolean {
    return this.warmPin && !this.warmFree.has(this.items[i]!.id);
  }

  /**
   * Whether item `i` is free to take a better place than its warm-start box in a pinned solve
   * (spec §10.1): its placement says `pin: false`.
   */
  frees(i: number): boolean {
    return this.warmPin && this.warmFree.has(this.items[i]!.id);
  }

  /**
   * Whether item `j` has a lower priority key than item `i` (spec §9.1): the `lower_items`
   * policy applies to its mark for the labels and leaders of `i`.
   */
  isLower(i: number, j: number): boolean {
    return this.keyLevel.length > 0 && this.keyLevel[j]! > this.keyLevel[i]!;
  }

  /**
   * The representative of the group of item `j` (itself for a representative); `null` for
   * an item without a group.
   */
  groupRep(j: number): number | null {
    return this.groupOf[j] ?? null;
  }

  /**
   * Whether another item represents the group of item `i`: its representative's label is
   * its label.
   */
  isGroupMember(i: number): boolean {
    const r = this.groupOf[i];
    return r !== undefined && r !== null && r !== i;
  }

  /** Members of the group represented by `rep` (empty if `rep` is not a representative). */
  groupMembers(rep: number): readonly number[] {
    for (const g of this.groups) if (g[0] === rep) return g[1];
    return NO_MEMBERS;
  }

  /**
   * The anchor, the mark and the `tip` that a leader of item `i` belongs to: those of the
   * group's `member` it goes to, or the item's.
   */
  leaderMark(i: number, member: number | null): readonly [P, Shape, boolean] {
    const it = this.items[member ?? i]!;
    return member !== null && it.own !== null ? it.own : [it.anchor, it.shape, it.tip];
  }

  /**
   * Whether the item's leaders start inside its mark, at the reference point (`attach:
   * center` of a mark that is no icon, and every area without a dot): the first segment
   * crosses the mark.
   */
  startsInside(item: Item): boolean {
    return !item.tip && (item.bare || this.leaders.attach === Attach.Center);
  }
}

const NO_MEMBERS: readonly number[] = [];

/** A model-building failure (the problem passed validation but cannot be solved). */
export class BuildError extends Error {
  readonly pointer: string;
  readonly code: string;
  constructor(pointer: string, code: string, message: string) {
    super(message);
    this.name = "BuildError";
    this.pointer = pointer;
    this.code = code;
  }
}

function err(pointer: string, code: string, message: string): BuildError {
  return new BuildError(pointer, code, message);
}

/** `points_of`: `[[x, y], …]` (entries that are not two numbers are skipped). */
export function pointsOf(v: unknown): P[] {
  const out: P[] = [];
  if (!Array.isArray(v)) return out;
  for (const q of v) {
    const x = asF64(at(q, 0));
    const y = asF64(at(q, 1));
    if (x !== null && y !== null) out.push(new P(x, y));
  }
  return out;
}

export function pointsOfSingle(v: unknown): P | null {
  const x = asF64(at(v, 0));
  const y = asF64(at(v, 1));
  return x !== null && y !== null ? new P(x, y) : null;
}

function weightOf(v: unknown): number | null {
  if (typeof v === "number") return Math.trunc(clampf(v, 1, 1000));
  if (v === "bold") return 700;
  if (v === "normal") return 400;
  return null;
}

/** Whether two names of font families are the same: their case does not count. */
export function sameFamily(a: string, b: string): boolean {
  const lower = (s: string): string => s.replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 32));
  return a.length === b.length && lower(a) === lower(b);
}

/** Merge a font object over a base font. */
function fontOver(base: FontSel, v: unknown): FontSel {
  const f = base.clone();
  if (isObject(v)) {
    const family = asStr(get(v, "family"));
    if (family !== null) {
      if (!sameFamily(family, f.family)) f.file = null; // the other family's
      f.family = family;
    }
    const size = asF64(get(v, "size"));
    if (size !== null) f.size = size;
    const w = get(v, "weight");
    const weight = w === undefined ? null : weightOf(w);
    if (weight !== null) f.weight = weight;
    const style = asStr(get(v, "style"));
    if (style !== null) f.italic = style === "italic";
    const lh = asF64(get(v, "line_height"));
    if (lh !== null) f.lineHeight = lh;
    const file = get(v, "file");
    if (typeof file === "string") f.file = file;
    else if (file === null) f.file = null;
  }
  return f;
}

function asList(v: unknown): unknown[] {
  if (Array.isArray(v)) return v;
  if (isObject(v)) return [v];
  return [];
}

/** Decode `data:` URLs (base64 or percent-encoded) into bytes. */
export function dataUrlBytes(s: string): Uint8Array | null {
  if (!s.startsWith("data:")) return null;
  const rest = s.slice(5);
  const comma = rest.indexOf(",");
  if (comma < 0) return null;
  const meta = rest.slice(0, comma);
  const data = rest.slice(comma + 1);
  return meta.endsWith(";base64") ? base64Decode(data) : percentDecode(data);
}

/** The byte of the two hex digits at `i`, or -1. */
function hexByte(b: Uint8Array, i: number): number {
  const h = (c: number): number =>
    c >= 0x30 && c <= 0x39 ? c - 0x30 : c >= 0x61 && c <= 0x66 ? c - 0x57 : c >= 0x41 && c <= 0x46 ? c - 0x37 : -1;
  const x = h(b[i]!);
  const y = h(b[i + 1]!);
  return x < 0 || y < 0 ? -1 : x * 16 + y;
}

function percentDecode(s: string): Uint8Array {
  const b = new TextEncoder().encode(s);
  const out: number[] = [];
  let i = 0;
  while (i < b.length) {
    if (b[i] === 0x25 && i + 2 < b.length) {
      const v = hexByte(b, i + 1);
      if (v >= 0) {
        out.push(v);
        i += 3;
        continue;
      }
    }
    out.push(b[i]!);
    i += 1;
  }
  return Uint8Array.from(out);
}

/** Minimal base64 decoder (standard and URL-safe alphabets, whitespace ignored). */
export function base64Decode(s: string): Uint8Array | null {
  const out: number[] = [];
  let buf = 0;
  let bits = 0;
  for (let k = 0; k < s.length; k++) {
    const c = s.charCodeAt(k);
    let v: number;
    if (c >= 0x41 && c <= 0x5a) v = c - 0x41;
    else if (c >= 0x61 && c <= 0x7a) v = c - 0x61 + 26;
    else if (c >= 0x30 && c <= 0x39) v = c - 0x30 + 52;
    else if (c === 0x2b || c === 0x2d) v = 62;
    else if (c === 0x2f || c === 0x5f) v = 63;
    else if (c === 0x3d) break;
    else if (c === 0x20 || c === 0x0a || c === 0x0d || c === 0x09) continue;
    else return null;
    buf = ((buf << 6) | v) >>> 0;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((buf >>> bits) & 0xff);
    }
  }
  return Uint8Array.from(out);
}

/**
 * Build the model. `problem` must have passed `validate`.
 *
 * `overlay`: for the debug overlay of a result, which draws no images and so needs none. Only
 * the size of the first one counts, where the problem has no `canvas`: that is the canvas then.
 */
export function build(problem: unknown, env: Env, implementation: "ts" | "rust", backends: Backends, overlay = false): Model {
  const m = buildRaw(problem, env, implementation, backends, overlay);
  m.backends = backends;
  resolveGroups(m);
  return m;
}

/** The groups of two items or more: (representative, members incl. the representative), by representative. */
function groupsOf(items: readonly Item[]): [number, number[]][] {
  const byName = new Map<string, number[]>();
  for (const it of items) {
    if (it.group === null) continue;
    const v = byName.get(it.group);
    if (v === undefined) byName.set(it.group, [it.index]);
    else v.push(it.index);
  }
  const groups: [number, number[]][] = [];
  for (const v of byName.values()) if (v.length >= 2) groups.push([v[0]!, v]);
  return groups.sort((a, b) => a[0] - b[0]);
}

/**
 * The items to label, renumbered, and those without a label (spec §5.1): with a blank label,
 * and in a group when every member's is blank. `items` were built from `problem`.
 */
function splitUnlabeled(problem: unknown, items: Item[]): [labeled: Item[], unlabeled: Item[]] {
  const raw = itemsOf(get(problem, "items"));
  const blank = items.map((it) => isBlankLabel(get(raw[it.input], "label")));
  if (!blank.includes(true)) return [items, []];
  for (const [, members] of groupsOf(items)) {
    const all = members.every((k) => blank[k]);
    for (const k of members) blank[k] = all;
  }
  const unlabeled = items.filter((_, k) => blank[k]);
  const labeled = items.filter((_, k) => !blank[k]);
  labeled.forEach((it, k) => (it.index = k));
  return [labeled, unlabeled];
}

/** The anchor of a group's label: the mean of its members' anchors. */
function centroidOf(items: readonly Item[], members: readonly number[]): P {
  let sum = new P(0, 0);
  for (const k of members) sum = sum.add(items[k]!.anchor);
  return sum.mul(1 / members.length);
}

/**
 * Merge items sharing a `group` id into one label (docs/reference/problem.md): the first member
 * (input order) represents the group; its mark becomes the convex hull of all member
 * marks, its anchor their centroid, and its text lists the distinct member texts.
 */
function resolveGroups(m: Model): void {
  const n = m.items.length;
  m.groupOf = new Array<number | null>(n).fill(null);
  const groups = groupsOf(m.items);
  for (const [rep, members] of groups) {
    const pts: P[] = [];
    for (const k of members) {
      for (const q of m.items[k]!.shape.outline()) pts.push(q);
      m.groupOf[k] = rep;
    }
    const centroid = centroidOf(m.items, members);
    const hull = convexHull(pts);
    const shape = hull.length >= 3 ? Shape.polygon([hull], false, centroid) : Shape.circle(centroid, 2);
    const texts: string[] = [];
    for (const k of members) {
      const s = labelText(m.items[k]!.label);
      if (!BLANK.test(s) && !texts.includes(s)) texts.push(s);
    }
    const r = m.items[rep]!;
    r.own = [r.anchor, r.shape, r.tip];
    r.anchor = centroid;
    r.shape = shape;
    r.tip = false;
    if (r.label.kind === "text") {
      const t = r.label.spec;
      // (a representative without a text of its own takes the others')
      if (texts.length > 0 && !(texts.length === 1 && texts[0] === t.text) && t.explicit === null) {
        t.text = texts.join(", ");
        t.alternatives = [];
      }
    }
  }
  m.groups = groups;
}

function rasterErr(at: string, e: unknown): BuildError {
  if (e instanceof RasterError) {
    return err(at, e.code === "unsupported" ? "unsupported" : "invalid_value", `${e.message} (${e.code})`);
  }
  throw e;
}

type SvgEntry = [doc: SvgDoc, src: unknown, ptr: string];

function buildRaw(problem: unknown, env: Env, implementation: "ts" | "rust", backends: Backends, overlay: boolean): Model {
  const o = new Opts(problem);
  o.implementation = implementation;
  const warnings: Issue[] = [];
  const dw = o.get("defaults.font.weight");
  const defaultFont = new FontSel(
    o.string("defaults.font.family"),
    weightOf(dw) ?? 400,
    o.string("defaults.font.style") === "italic",
    o.f64("defaults.font.size"),
    o.f64("defaults.font.line_height"),
    asStr(o.get("defaults.font.file")),
  );
  const defaultEm = defaultFont.size;

  // --- rasters (decoded first: they may define the canvas) ---
  const rasters: RasterSrc[] = [];
  let rasterList = asList(lookup(problem, "obstacles.raster"));
  let overrideImg = envRasterOverride(env);
  // (an image of the host's that the problem does not mention: with the default options)
  const bare = overrideImg !== null && rasterList.length === 0;
  if (bare) rasterList = [{}];
  if (overlay) rasterList = rasterList.slice(0, get(problem, "canvas") === undefined ? 1 : 0);
  const rasterIsArray = Array.isArray(lookup(problem, "obstacles.raster"));
  const { raster } = backends;
  if (raster === null && rasterList.length > 0) {
    throw err("/obstacles/raster", "unsupported", "raster backgrounds are not part of @label-anything/core/lean: use @label-anything/core");
  }
  for (let i = 0; i < rasterList.length; i++) {
    const src = rasterList[i];
    if (overrideImg !== null) {
      const img = overrideImg;
      overrideImg = null;
      rasters.push({ img, opts: rasterOpts(src, "/obstacles/raster") });
      continue;
    }
    const ptr = `/obstacles/raster${rasterIsArray ? `/${i}` : ""}`;
    let img: RgbaImage;
    const rgba = get(src, "rgba");
    if (rgba !== undefined) {
      const w = (asU64(get(rgba, "width")) ?? 0) % 4294967296;
      const h = (asU64(get(rgba, "height")) ?? 0) % 4294967296;
      try {
        img = overlay ? { width: w, height: h, data: new Uint8Array() } : raster!.rgbaFromBase64(w, h, asStr(get(rgba, "data")) ?? "");
      } catch (e) {
        throw rasterErr(`${ptr}/rgba/data`, e);
      }
    } else {
      const s = asStr(get(src, "source")) ?? "";
      if (s.startsWith("data:") || isBase64(s)) {
        try {
          img = raster!.decodeSource(s);
        } catch (e) {
          throw rasterErr(`${ptr}/source`, e);
        }
      } else {
        let bytes: Uint8Array;
        try {
          bytes = envReadFile(env, s);
        } catch (e) {
          throw err(`${ptr}/source`, "invalid_value", errorMessage(e));
        }
        try {
          img = raster!.decode(bytes);
        } catch (e) {
          throw rasterErr(`${ptr}/source`, e);
        }
      }
    }
    rasters.push({ img, opts: rasterOpts(src, ptr) });
  }

  // --- canvas ---
  const cv = get(problem, "canvas");
  let canvas: Rect | null =
    cv !== undefined ? new Rect(0, 0, asF64(get(cv, "width")) ?? 0, asF64(get(cv, "height")) ?? 0) : null;
  if (canvas === null && rasters.length > 0) {
    const r = rasters[0]!;
    canvas = new Rect(0, 0, r.img.width / r.opts.scale, r.img.height / r.opts.scale);
  }

  // --- SVG documents ---
  const svgs: SvgEntry[] = [];
  const svgList = asList(lookup(problem, "obstacles.svg"));
  const svgIsArray = Array.isArray(lookup(problem, "obstacles.svg"));
  for (let i = 0; i < svgList.length; i++) {
    const src = svgList[i];
    const ptr = `/obstacles/svg${svgIsArray ? `/${i}` : ""}`;
    const backend = envSvg(env, backends.svg);
    if (backend === null) {
      throw err(ptr, "unsupported", "SVG backgrounds need an SVG backend (not available in this build)");
    }
    const source = asStr(get(src, "source"));
    const path = asStr(get(src, "path"));
    const at = `${ptr}/${source === null && path !== null ? "path" : "source"}`;
    let markup: string;
    if (source !== null) markup = source;
    else if (path !== null) {
      let b: Uint8Array;
      try {
        b = envReadFile(env, path);
      } catch (e) {
        throw err(at, "invalid_value", errorMessage(e));
      }
      markup = new TextDecoder("utf-8", { ignoreBOM: true }).decode(b);
    } else markup = "";
    const tol = asF64(sourceOpt(src, "obstacles.svg", "tolerance")) ?? 0.25;
    // SVG text is measured with the bundled fonts (simple shaping); its boxes span their
    // ascender and descender (the same for every bundled font), like label boxes
    const book = backends.fontBook();
    const measure = (t: string, size: number, fam: string, w: number): number =>
      book.font(book.resolve(fam, w, false)).width(t, size);
    const font = book.font(book.resolve("default", 400, false));
    const upm = font.unitsPerEm;
    const ascent = font.ascender / upm;
    const descent = -font.descender / upm;
    let doc: SvgDoc;
    try {
      doc = backend.load(markup, canvas !== null ? [canvas.w(), canvas.h()] : null, tol, measure, ascent, descent);
    } catch (e) {
      throw err(at, "invalid_value", errorMessage(e));
    }
    // each once: an icon that is missing may be used a thousand times
    const told = new Set<string>();
    for (const w of doc.warnings?.() ?? []) {
      if (!told.has(w.message)) warnings.push(new Issue(at, w.code, w.message));
      told.add(w.message);
    }
    if (canvas === null) {
      const [w, h] = doc.size();
      canvas = new Rect(0, 0, w, h);
    }
    svgs.push([doc, src, ptr]);
  }

  // --- coordinates ---
  let toPx = Affine.IDENTITY;
  const tr = get(problem, "transform");
  if (Array.isArray(tr) && tr.length === 6) {
    const v = tr.map((x) => asF64(x) ?? 0);
    toPx = new Affine([v[0]!, v[1]!, v[2]!, v[3]!, v[4]!, v[5]!]);
  }
  if (o.string("y_axis") === "up") {
    const h = canvas !== null ? canvas.h() : 0;
    toPx = toPx.then(new Affine([1, 0, 0, -1, 0, h]));
  }

  // --- label area and views ---
  // a window (spec §2.3): the canvas shows part of a larger drawing, and the working
  // extent reaches `canvas.overscan` beyond its edges
  const overscanLen = get(problem, "canvas") !== undefined ? Length.fromValue(o.get("canvas.overscan")) : null;
  const overscan = overscanLen === null ? null : maxf(overscanLen.px(defaultEm), 0);
  const around = canvas !== null ? canvas.inflate(overscan ?? 0) : null;
  const allowOutside = o.bool("canvas.allow_outside");
  const pad = o.length("canvas.padding").px(defaultEm);
  let region: Rect | null = null;
  const rv = asArray(get(get(problem, "canvas"), "region"));
  if (rv !== null) {
    const v = rv.filter((x): x is number => typeof x === "number");
    if (v.length === 4) region = Rect.xywh(v[0]!, v[1]!, v[2]!, v[3]!);
  }
  // the canvas bounds the labels and the leaders, unless it is a window: then only a
  // region bounds the labels (the drawing's own bounds)
  const window = overscan !== null;
  let labelArea: Rect | null = null;
  if (canvas !== null && !allowOutside) {
    if (window) labelArea = region !== null ? region.inflate(-pad) : null;
    else labelArea = (region ?? canvas).inflate(-pad);
  }
  const leaderArea = allowOutside || window ? null : canvas;
  // the view that an area with this pole or a line runs out of (spec §2.3)
  const bounds = get(o.map("avoid.label"), "canvas_edge") === "hard" ? labelArea : null;
  const viewOf = (pole: P | null): Rect | null => {
    const near = around !== null && pole !== null && around.containsPoint(pole);
    const shown = !window ? null : near ? around : canvas;
    return shown !== null && bounds !== null ? shown.intersection(bounds) : (shown ?? bounds);
  };

  // --- items ---
  const itemsJson = itemsOf(get(problem, "items"));
  const globalModels = Models.fromNames(o.strings("placement.models"));
  const userSetModels = lookup(problem, "placement.models") !== undefined;
  const allItems: Item[] = [];
  const usedSvgIds: string[] = [];
  const curvePoints: CurvePoints = { left: MAX_CURVE_POINTS };
  const autoMarks = svgList.some((s) => asBool(sourceOpt(s, "obstacles.svg", "auto_mark_items")) ?? false);
  const defs = itemDefaults(o);
  const areas = areaPoles(itemsJson, toPx, (pole) => viewOf(pole) ?? canvas);
  for (let i = 0; i < itemsJson.length; i++) {
    allItems.push(
      buildItem(i, itemsJson[i], areas[i]!, `/items/${i}`, defs, defaultFont, toPx, svgs, autoMarks, usedSvgIds, globalModels, curvePoints, warnings),
    );
  }
  const [items, unlabeled] = splitUnlabeled(problem, allItems);

  // --- vector obstacles ---
  const vector: Prim[] = [];
  for (const layer of itemsOf(lookup(problem, "obstacles.vector"))) {
    // a region layer without a class only paints the region map
    const cls = asStr(get(layer, "class"));
    if (cls === null) continue;
    const r = asF64(sourceOpt(layer, "obstacles.vector", "r")) ?? 2;
    const width = asF64(sourceOpt(layer, "obstacles.vector", "width")) ?? 1;
    const evenOdd = asStr(sourceOpt(layer, "obstacles.vector", "fill_rule")) === "evenodd";
    const pv = get(layer, "points");
    // pointsOf(pv) mapped through toPx, without the intermediate points
    if (Array.isArray(pv)) {
      for (const q of pv) {
        const x = asF64(at(q, 0));
        const y = asF64(at(q, 1));
        if (x !== null && y !== null) vector.push({ kind: "disc", cls, c: toPx.applyXY(x, y), r });
      }
    }
    for (const c of itemsOf(get(layer, "circles"))) {
      const x = asF64(at(c, 0)) ?? 0;
      const y = asF64(at(c, 1)) ?? 0;
      const cr = asF64(at(c, 2)) ?? 0;
      vector.push({ kind: "disc", cls, c: toPx.applyXY(x, y), r: cr });
    }
    for (const pl of itemsOf(get(layer, "polylines"))) {
      const pts = pointsOf(pl).map((p) => toPx.apply(p));
      vector.push({ kind: "polyline", cls, points: pts, hw: width * 0.5, closed: false });
    }
    for (const pg of itemsOf(get(layer, "polygons"))) {
      const ring = pointsOf(pg).map((p) => toPx.apply(p));
      const bbox = bboxOf(ring);
      vector.push({ kind: "polygon", cls, rings: new Rings([ring]), evenOdd, bbox });
    }
    for (const rc of itemsOf(get(layer, "rects"))) {
      const v = itemsOf(rc).map((x) => asF64(x) ?? 0);
      if (v.length === 4) {
        const a = toPx.apply(new P(v[0]!, v[1]!));
        const b = toPx.apply(new P(v[0]! + v[2]!, v[1]! + v[3]!));
        if (toPx.m[1] === 0 && toPx.m[2] === 0) {
          vector.push({ kind: "rect", cls, rect: new Rect(minf(a.x, b.x), minf(a.y, b.y), maxf(a.x, b.x), maxf(a.y, b.y)) });
        } else {
          const ring = [
            new P(v[0]!, v[1]!),
            new P(v[0]! + v[2]!, v[1]!),
            new P(v[0]! + v[2]!, v[1]! + v[3]!),
            new P(v[0]!, v[1]! + v[3]!),
          ].map((p) => toPx.apply(p));
          const bbox = bboxOf(ring);
          vector.push({ kind: "polygon", cls, rings: new Rings([ring]), evenOdd: false, bbox });
        }
      }
    }
    for (const sh of itemsOf(get(layer, "shapes"))) {
      const atp = toPx.apply(new P(asF64(get(sh, "x")) ?? 0, asF64(get(sh, "y")) ?? 0));
      const [shape] = markShape(sh, atp, toPx, [], curvePoints, warnings, "/obstacles/vector");
      vector.push({ kind: "shape", cls, shape });
    }
  }
  // SVG geometry
  const presetRules: [string, string][] = [];
  for (const r of itemsOf(o.preset !== null ? get(o.preset, "svg_classes") : undefined)) {
    const sel = asStr(get(r, "selector"));
    const c = asStr(get(r, "class"));
    if (sel !== null && c !== null) presetRules.push([sel, c]);
  }
  // the marks of the items without a label (spec §5.1)
  for (const it of unlabeled) if (!it.extended()) vector.push({ kind: "shape", cls: "points", shape: it.shape });
  // `points`, `ink` and `text`: not every background has them (an image has no points)
  const given = isObject(problem) ? sourceClasses(problem) : new Set<string>();
  if (bare) given.add("ink");
  const background = rasters.length > 0 || svgs.length > 0;
  for (const section of ["label", "leader"]) {
    for (const cls of ["points", "ink", "text"]) {
      if (!background || given.has(cls) || (cls === "points" && unlabeled.length > 0)) continue;
      const value = lookup(problem, `avoid.${section}.${cls}`);
      if (value !== undefined && value !== "ignore") warnings.push(unknownClass(section, cls, given));
    }
  }
  for (const [doc, src, ptr] of svgs) {
    const classes = asArray(get(src, "classes"));
    let rules: [string, string][];
    if (classes !== null) {
      rules = [];
      for (const r of classes) {
        const sel = asStr(get(r, "selector"));
        const c = asStr(get(r, "class"));
        if (sel !== null && c !== null) rules.push([sel, c]);
      }
    } else rules = presetRules.slice();
    let geoms: [string, Geom][];
    try {
      geoms = doc.classify(rules, usedSvgIds);
    } catch (e) {
      if (e instanceof SvgRuleError) throw err(`${ptr}/classes/${e.rule}/selector`, "pattern", e.message);
      throw e;
    }
    for (const [cls, g] of geoms) vector.push(geomToPrim(cls, g));
  }

  // --- regions (spec §4.8): the SVG sources, then the vector layers, in paint order ---
  const regions = new Regions();
  for (let si = 0; si < svgs.length; si++) {
    const [doc, src, ptr] = svgs[si]!;
    const [rules, rulePtr] = regionRules(get(src, "regions"), ptr);
    if (rules.length === 0) continue;
    const selectors = rules.map((r) => r[0]);
    let fills;
    try {
      fills = docRegions(doc, selectors);
    } catch (e) {
      if (e instanceof SvgRuleError) throw err(rulePtr(e.rule), "pattern", e.message);
      throw e;
    }
    for (const f of fills) {
      const kind = rules[f.rule]![1];
      let region: number;
      if (kind.kind === "none") continue;
      else if (kind.kind === "open") region = 0;
      else if (kind.kind === "named") region = regions.named(kind.name);
      else region = f.id !== null ? regions.named(f.id) : regions.element(si, f.element);
      regions.fills.push({ region, rings: f.rings, evenOdd: f.evenOdd });
    }
  }
  for (const layer of itemsOf(lookup(problem, "obstacles.vector"))) {
    const r = asStr(get(layer, "region"));
    if (r === null) continue;
    const kind = regionKindParse(r);
    const evenOdd = asStr(sourceOpt(layer, "obstacles.vector", "fill_rule")) === "evenodd";
    const fills: [P[][], boolean][] = [];
    for (const pg of itemsOf(get(layer, "polygons"))) {
      const ring = pointsOf(pg).map((p) => toPx.apply(p));
      fills.push([[ring], evenOdd]);
    }
    for (const rc of itemsOf(get(layer, "rects"))) {
      const v = itemsOf(rc).map((x) => asF64(x) ?? 0);
      if (v.length === 4) {
        const ring = [
          new P(v[0]!, v[1]!),
          new P(v[0]! + v[2]!, v[1]!),
          new P(v[0]! + v[2]!, v[1]! + v[3]!),
          new P(v[0]!, v[1]! + v[3]!),
        ].map((p) => toPx.apply(p));
        fills.push([[ring], false]);
      }
    }
    for (const c of itemsOf(get(layer, "circles"))) {
      const atp = toPx.apply(new P(asF64(at(c, 0)) ?? 0, asF64(at(c, 1)) ?? 0));
      fills.push([Shape.circle(atp, asF64(at(c, 2)) ?? 0).outlineRings(), false]);
    }
    for (const sh of itemsOf(get(layer, "shapes"))) {
      const atp = toPx.apply(new P(asF64(get(sh, "x")) ?? 0, asF64(get(sh, "y")) ?? 0));
      // (its warnings were reported with the layer's obstacles, if it has a class)
      const [shape] = markShape(sh, atp, toPx, [], curvePoints, [], "/obstacles/vector");
      fills.push([shape.outlineRings(), shape.kind === "polygon" && shape.poly.evenOdd]);
    }
    const named = kind.kind === "named" ? regions.named(kind.name) : 0;
    for (const [rings, eo] of fills) {
      let region: number;
      if (kind.kind === "none") continue;
      else if (kind.kind === "open") region = 0;
      else if (kind.kind === "named") region = named;
      else region = regions.anonymous();
      regions.fills.push({ region, rings, evenOdd: eo });
    }
  }
  // an item's home region by name must exist
  for (const it of items) {
    const name = it.region;
    if (name !== null && !regions.ids.has(name)) {
      warnings.push(
        new Issue(`/items/${it.input}/region`, "unknown_region", `no region is named '${name}': the item's home is the region at its anchor`),
      );
    }
  }

  // --- extent ---
  // the outer rings of the ladder's `distant:f` steps reach f times as far (spec §6.4)
  let reach = 1;
  for (const s of o.strings("degrade")) {
    const st = stepParse(s);
    if (st !== null && st.kind === "far") reach = maxf(reach, st.f);
  }
  const maxDistGlobal = o.length("placement.max_distance").px(defaultEm) * reach;
  let extent: Rect;
  if (around !== null) extent = around;
  else {
    let bb = Rect.EMPTY;
    for (const it of items) {
      bb = bb.union(it.shape.bbox());
      if (it.area !== null) bb = bb.union(it.area.shape.bbox());
      if (it.line !== null) bb = bb.union(it.line.bbox());
    }
    for (const p of vector) bb = bb.union(primBbox(p));
    if (bb.isEmpty()) bb = new Rect(0, 0, 1, 1);
    const grow = maxf(maxDistGlobal, 20 * defaultEm);
    extent = bb.inflate(grow);
  }

  // --- the views that areas and lines run out of (spec §2.3) ---
  for (const it of items) {
    const view = viewOf(it.area !== null ? it.area.pole : null);
    if (view === null) continue;
    if (it.area !== null) it.area.part = partIn(it.area, view);
    const runsOut = it.area !== null ? it.area.part !== null : it.line !== null && !view.containsRect(it.line.bbox());
    if (runsOut) it.view = view;
  }

  // --- priority options ---
  const omission = o.string("priority.omission") === "prefix" ? Omission.Prefix : Omission.Strict;
  const tiesS = o.string("priority.ties");
  const solver = SolverOpts.from(o);
  const ties: Ties = tiesS === "id" || tiesS === "anchor_x" ? tiesS : "input_order";

  // --- ladder ---
  const ladder: Step[] = [];
  for (const s of o.strings("degrade")) {
    const st = stepParse(s);
    if (st !== null) ladder.push(st);
    // (`omit` gives up: no step after it runs)
    if (st !== null && st.kind === "omit") break;
  }

  // --- auto preset ---
  let autoCrowded: [number, Models] | null = null;
  if (o.presetName === "auto" && !userSetModels && o.preset !== null) {
    const a = get(o.preset, "auto");
    if (a !== undefined) {
      const f = asF64(get(a, "crowded_fraction")) ?? 0.3;
      const names: string[] = [];
      for (const s of itemsOf(get(a, "crowded_models"))) if (typeof s === "string") names.push(s);
      autoCrowded = [f, Models.fromNames(names)];
    }
  }

  // --- warm start ---
  // a box that comes with the anchor it was placed for moves with the item's anchor
  // (spec §6.7): the previous result can be passed as it is. A label that neither a leader
  // nor the item's dot ties to the reference point is reported with another point where
  // the item has an own part
  const refs = new Map<string, P>();
  const free = new Map<string, P>();
  for (const it of items) {
    const tied = it.shape.reference();
    const p = it.reported(false);
    refs.set(it.id, tied);
    if (!p.eq(tied)) free.set(it.id, p);
  }
  // (a group's label is placed for, and reported with, the middle of its members)
  for (const [rep, members] of groupsOf(items)) refs.set(items[rep]!.id, centroidOf(items, members));
  const leaders = LeaderOpts.from(o);
  const warm = new Map<string, Rect | null>();
  const warmLeaders = new Map<string, WarmLeader>();
  const warmRotation = new Map<string, number>();
  const warmFree = new Set<string>();
  const warmApart = new Set<string>();
  for (const p of itemsOf(lookup(problem, "warm_start.placements"))) {
    const id = asStr(get(p, "id"));
    if (id === null) continue;
    const placed = asBool(get(p, "placed")) ?? true;
    const b = get(p, "box");
    let rect: Rect | null = null;
    if (b !== undefined) {
      const x = asF64(get(b, "x"));
      const y = asF64(get(b, "y"));
      const w = asF64(get(b, "w"));
      const h = asF64(get(b, "h"));
      if (x !== null && y !== null && w !== null && h !== null) rect = Rect.xywh(x, y, w, h);
    }
    const leader = rect === null ? null : warmLeaderOf(p, rect, leaders.style);
    const model = asStr(get(p, "model"));
    const lv = get(p, "leader");
    const tied = (lv !== undefined && lv !== null) || get(p, "dot") === true;
    const av = get(p, "anchor");
    const a = av === undefined ? null : pointsOfSingle(av);
    const r = (tied ? undefined : free.get(id)) ?? refs.get(id);
    if (rect !== null && a !== null && r !== undefined) {
      let d = r.sub(a);
      if (Number.isFinite(d.x) && Number.isFinite(d.y)) {
        // (a column stays in its margin: its labels move along it)
        if (leader?.kind === "column") d = leader.side <= 1 ? new P(0, d.y) : new P(d.x, 0);
        rect = rect.translate(d);
        if (leader?.kind === "line") {
          leader.pts = leader.pts.map((q) => q.add(d));
          const c = leader.curve;
          if (c !== null) leader.curve = [c[0].add(d), c[1].add(d), c[2].add(d)];
        }
      }
    }
    if (placed && leader !== null) warmLeaders.set(id, leader);
    const rot = asF64(get(p, "rotation"));
    if (placed && rect !== null && rot !== null && rot !== 0 && Math.abs(rot) <= 100.0) warmRotation.set(id, rot);
    if (get(p, "pin") === false) warmFree.add(id);
    if (model !== null && model !== "internal") warmApart.add(id);
    warm.set(id, placed ? rect : null);
  }

  const m = new Model();
  m.canvas = canvas;
  m.labelArea = labelArea;
  m.leaderArea = leaderArea;
  m.extent = extent;
  m.window = window;
  m.items = items;
  m.unlabeled = unlabeled;
  m.vector = vector;
  m.rasters = rasters;
  m.regionFills = regions.fills;
  m.regionIds = regions.ids;
  m.background = parseHexColor(o.string("canvas.background")) ?? [255, 255, 255];
  m.avoidLabel = o.map("avoid.label");
  m.avoidLeader = o.map("avoid.leader");
  m.placement = PlacementOpts.from(o);
  m.leaders = leaders;
  m.weights = Weights.from(o);
  m.solver = solver;
  m.ladder = ladder;
  m.degrade = DegradeOpts.from(o);
  m.output = OutputOpts.from(o);
  m.omission = omission;
  m.ties = ties;
  m.maxLabels = asU64(o.get("priority.budget.max_labels"));
  m.fontClasses = [];
  for (const c of itemsOf(o.get("priority.font_classes"))) {
    const fc = fontClassFrom(c);
    if (fc !== null) m.fontClasses.push(fc);
  }
  m.toPx = toPx;
  m.priorityValue = o.get("priority");
  m.autoCrowded = autoCrowded;
  m.gridCell = asF64(o.get("solver.grid_cell"));
  m.defaultEm = defaultEm;
  m.shaping = o.string("text.shaping");
  m.warm = warm;
  // in a window, a point beyond the working extent is a mark only (spec §2.3), unless the
  // label it comes with still shows: that one is not taken away
  m.beyond = items.map((it) => {
    if (overscan === null || it.extended() || extent.touches(it.shape.bbox())) return false;
    const b = warm.get(it.id);
    return !(b !== undefined && b !== null && canvas !== null && canvas.touches(b));
  });
  const pin = lookup(problem, "warm_start.pin");
  m.warmPin = pin === true || pin === "yield";
  m.warmYield = pin === "yield";
  m.warmLeaders = warmLeaders;
  m.warmApart = warmApart;
  m.warmRotation = warmRotation;
  m.warmFree = warmFree;
  m.warnings = warnings;
  return m;
}

/**
 * Bare base64, not a path (spec §4.6): it starts as a PNG, JPEG or WebP image does, or it is
 * longer than any path.
 */
function isBase64(s: string): boolean {
  return s.length > 4096 || /^[\t\n\f\r ]*(iVBORw0KGgo|\/9j\/|_9j_|UklGR)/.test(s);
}

function rasterOpts(src: unknown, ptr: string): RasterOpts {
  const g = (k: string): unknown => sourceOpt(src, "obstacles.raster", k);
  const mode = asStr(g("mode")) ?? "ink";
  const bgs = asStr(g("ink.background"));
  const background = bgs !== null ? parseHexColor(bgs) : null;
  const inkThreshold = asF64(g("ink.threshold")) ?? 0.12;
  let m: RasterOpts["mode"];
  switch (mode) {
    case "alpha":
      m = { kind: "alpha", threshold: asF64(g("alpha.threshold")) ?? 0.1 };
      break;
    case "cost":
      m = { kind: "cost", invert: asBool(g("cost.invert")) ?? false };
      break;
    case "saliency":
      m = { kind: "saliency" };
      break;
    case "classmap": {
      const palette: [[number, number, number], string][] = [];
      const cm = get(src, "classmap");
      if (isObject(cm)) {
        for (const k of Object.keys(cm)) {
          const v = cm[k];
          if (v === undefined) continue;
          const c = parseHexColor(k);
          if (c === null) throw err(`${ptr}/classmap`, "pattern", `invalid colour ${k}`);
          palette.push([c, asStr(v) ?? "ink"]);
        }
      }
      m = {
        kind: "classmap",
        palette,
        tolerance: asF64(g("classmap_tolerance")) ?? 0.08,
        unmatchedInk: asStr(g("unmatched")) !== "ignore",
        background,
        inkThreshold,
      };
      break;
    }
    default:
      m = { kind: "ink", background, threshold: inkThreshold, dilate: (asU64(g("ink.dilate")) ?? 1) % 4294967296 };
  }
  const off = g("offset");
  return {
    mode: m,
    class: asStr(g("class")) ?? "ink",
    scale: asF64(g("scale")) ?? 1,
    offset: new P(asF64(at(off, 0)) ?? 0, asF64(at(off, 1)) ?? 0),
  };
}

function geomToPrim(cls: string, g: Geom): Prim {
  switch (g.kind) {
    case "polygon": {
      let bbox = Rect.EMPTY;
      for (const r of g.rings) bbox = bbox === Rect.EMPTY ? bboxOf(r) : bbox.union(bboxOf(r));
      return { kind: "polygon", cls, rings: new Rings(g.rings), evenOdd: g.evenOdd, bbox };
    }
    case "polyline":
      return { kind: "polyline", cls, points: g.points, hw: g.width * 0.5, closed: g.closed };
    case "rect":
      return { kind: "rect", cls, rect: g.rect };
  }
}

/** The union of the shapes of an SVG outline, as rings for the non-zero rule. */
function outlineRings(geoms: readonly Geom[]): P[][] {
  const out: P[][] = [];
  for (const g of geoms) {
    switch (g.kind) {
      case "polygon":
        orientRings(g.rings, g.evenOdd);
        for (const r of g.rings) out.push(r);
        break;
      case "polyline":
        out.push(...strokeRings(g.points, g.width * 0.5, g.closed));
        break;
      case "rect":
        out.push(g.rect.corners());
        break;
    }
  }
  return out;
}

/** What a region rule or a region layer makes of its geometry (spec §4.8; Rust `RegionKind`). */
type RegionKind = { kind: "each" } | { kind: "open" } | { kind: "none" } | { kind: "named"; name: string };

function regionKindParse(s: string): RegionKind {
  switch (s) {
    case "each":
      return { kind: "each" };
    case "open":
      return { kind: "open" };
    case "none":
      return { kind: "none" };
    default:
      return { kind: "named", name: s };
  }
}

/**
 * The region rules of an SVG source (`regions`: a selector, or a list of rules
 * `{selector, region}`) and the pointer of rule `k`'s selector.
 */
function regionRules(v: unknown, ptr: string): [[string, RegionKind][], (k: number) => string] {
  if (typeof v === "string") return [[[v, { kind: "each" }]], () => `${ptr}/regions`];
  const rules = asArray(v);
  if (rules !== null) {
    return [
      rules.map((r) => [asStr(get(r, "selector")) ?? "", regionKindParse(asStr(get(r, "region")) ?? "each")]),
      (k) => `${ptr}/regions/${k}/selector`,
    ];
  }
  return [[], () => `${ptr}/regions`];
}

/** The regions being built: their names and fills, in paint order (Rust `Regions`). */
class Regions {
  /** The number of regions so far (they are numbered 1, 2, …). */
  private count = 0;
  /** Named regions: name → region. */
  ids = new Map<string, number>();
  fills: RegionFill[] = [];
  /** Unnamed regions of SVG elements: `source:element` → region. */
  private elements = new Map<string, number>();

  /** The region of this name (new at its first use). */
  named(name: string): number {
    const r = this.ids.get(name);
    if (r !== undefined) return r;
    const n = this.anonymous();
    this.ids.set(name, n);
    return n;
  }

  /** A new unnamed region. */
  anonymous(): number {
    this.count += 1;
    return this.count;
  }

  /** The unnamed region of element `e` of SVG source `si`. */
  element(si: number, e: number): number {
    const key = `${si}:${e}`;
    const r = this.elements.get(key);
    if (r !== undefined) return r;
    const n = this.anonymous();
    this.elements.set(key, n);
    return n;
  }
}

/**
 * Warns of an absolute polygon or path mark around the origin instead of its anchor: its
 * points were most likely meant as offsets from the anchor.
 */
function warnOffAnchor(rings: readonly P[][], anchor: P, toPx: Affine, ptr: string, warnings: Issue[]): void {
  const bb = bboxOf(rings.flat());
  if (bb.containsPoint(toPx.apply(new P(0, 0))) && !bb.containsPoint(anchor)) {
    const message =
      "the mark lies around the origin, not around its anchor: its points are " +
      'absolute; as offsets from the anchor they need "relative": true';
    warnings.push(new Issue(ptr, "mark_off_anchor", message));
  }
}

/**
 * Build a mark shape from a mark JSON object placed at `at` (canvas px): `[shape, tip]`. The
 * curves of a path take their points from `curvePoints`.
 */
export function markShape(
  m: unknown,
  atp: P,
  toPx: Affine,
  svgs: readonly SvgEntry[],
  curvePoints: CurvePoints,
  warnings: Issue[],
  ptr: string,
): [Shape, boolean] {
  const f = (k: string): number => asF64(get(m, k)) ?? 0;
  const shape = asStr(get(m, "shape")) ?? "circle";
  switch (shape) {
    case "ellipse":
      return [Shape.ellipse(atp, f("rx"), f("ry"), f("rotation")), false];
    case "rect":
      return [Shape.rect(atp, f("w"), f("h"), f("corner_radius"), f("rotation")), false];
    case "polygon": {
      const rel = asBool(get(m, "relative")) ?? false;
      const map = (p: P): P => (rel ? atp.add(p) : toPx.apply(p));
      const pv = get(m, "points");
      const rings: P[][] = [pointsOf(pv === undefined ? null : pv).map(map)];
      for (const h of itemsOf(get(m, "holes"))) rings.push(pointsOf(h).map(map));
      if (!rel) warnOffAnchor(rings, atp, toPx, ptr, warnings);
      orientHoles(rings);
      return [Shape.polygon(rings, false, atp), false];
    }
    case "path": {
      const rel = asBool(get(m, "relative")) ?? false;
      const d = asStr(get(m, "d")) ?? "";
      let subs;
      try {
        // 0.25 px on the canvas
        subs = flatten(d, 0.25 / (rel ? 1 : toPx.maxScale()), curvePoints);
      } catch (e) {
        if (e instanceof PathError) throw err(`${ptr}/d`, e.code, `invalid path data at ${e.offset}: ${e.message}`);
        throw e;
      }
      const rings: P[][] = [];
      for (const s of subs) {
        if (s.points.length >= 3) rings.push(s.points.map((p) => (rel ? atp.add(p) : toPx.apply(p))));
      }
      if (rings.length === 0) {
        warnings.push(new Issue(ptr, "ignored", "path mark has no area; using a point"));
        return [Shape.circle(atp, 0), false];
      }
      if (!rel) warnOffAnchor(rings, atp, toPx, ptr, warnings);
      return [Shape.polygon(rings, false, atp), false];
    }
    case "icon": {
      const w = f("w");
      const h = f("h");
      const tv = get(m, "tip");
      const tip = (tv !== undefined ? pointsOfSingle(tv) : null) ?? new P(w * 0.5, h);
      const tl = atp.sub(tip);
      const sil = get(m, "silhouette");
      const ring =
        sil !== undefined
          ? pointsOf(sil).map((p) => tl.add(p))
          : [tl, tl.add(new P(w, 0)), tl.add(new P(w, h)), tl.add(new P(0, h))];
      return [Shape.polygon([ring], false, atp), true];
    }
    case "from_svg": {
      const id = asStr(get(m, "svg_id"));
      const sel = asStr(get(m, "selector")) ?? "";
      let known = false;
      const geoms: Geom[] = [];
      for (const [doc] of svgs) {
        if (id !== null) {
          const g = doc.geometryById(id);
          if (g !== null) {
            known = true;
            geoms.push(...g);
          }
        } else {
          try {
            geoms.push(...doc.geometryBySelector(sel));
          } catch (e) {
            throw err(`${ptr}/selector`, "pattern", errorMessage(e));
          }
        }
      }
      const rings = outlineRings(geoms);
      if (rings.length === 0) {
        let why = `nothing drawn in the SVG matches '${sel}'`;
        if (id !== null) why = known ? `the SVG element '${id}' draws nothing` : `no SVG element has the id '${id}'`;
        warnings.push(new Issue(ptr, "ignored", `${why}; using a point`));
        return [Shape.circle(atp, 2), false];
      }
      return [Shape.polygon(rings, false, atp), false];
    }
    default:
      return [Shape.circle(atp, f("r")), false];
  }
}

function wrapSpecOf(w: Record<string, unknown>, f: FontSel): WrapSpec {
  const mw = get(w, "max_width");
  const l = mw === undefined ? null : Length.fromValue(mw);
  const ml = asU64(get(w, "max_lines"));
  return {
    maxWidth: l !== null ? l.px(f.size) : null,
    maxLines: ml !== null ? (ml > 1 ? ml : 1) : null,
    balance: asBool(get(w, "balance")) ?? true,
    truncate: truncateParse(asStr(get(w, "truncate")) ?? "none"),
  };
}

/**
 * The problem-wide item options (spec §2.4), resolved once: every item falls back to them
 * unless it sets its own (looking them up per item cost 3 % of a 2,000-item solve).
 */
interface ItemDefaults {
  len: ItemLengthSpec;
  mark: unknown;
  wrap: unknown;
  align: string;
  internal: string;
  positionOrder: unknown;
  rotation: number | null;
  fallback: string;
}

function itemDefaults(o: Opts): ItemDefaults {
  return {
    len: {
      padding: o.length("defaults.padding"),
      margin: o.length("defaults.margin"),
      offset: o.length("placement.offset"),
      innerPadding: o.length("placement.inner_padding"),
      maxDistance: o.length("placement.max_distance"),
      minDistance: o.length("placement.min_distance"),
      leaderMin: o.length("leaders.min_length"),
      leaderMax: o.length("leaders.max_length"),
      anchorGap: o.length("leaders.anchor_gap"),
      boundaryMargin: o.length("placement.boundary.margin"),
      stubLength: o.length("placement.stub_length"),
      stubReach: o.length("placement.stub_reach"),
    },
    mark: o.get("defaults.mark"),
    wrap: o.get("defaults.wrap"),
    align: o.string("defaults.align"),
    internal: o.string("placement.internal"),
    positionOrder: o.get("placement.position_order"),
    rotation: asF64(o.get("placement.rotation")),
    fallback: o.string("placement.fallback"),
  };
}

function buildItem(
  i: number,
  it: unknown,
  poled: Poled | null,
  ptr: string,
  defs: ItemDefaults,
  defaultFont: FontSel,
  toPx: Affine,
  svgs: readonly SvgEntry[],
  autoMarks: boolean,
  usedSvgIds: string[],
  globalModels: Models,
  curvePoints: CurvePoints,
  warnings: Issue[],
): Item {
  const id = asStr(get(it, "id")) ?? String(i);
  const anchorV = get(it, "anchor") ?? null;
  const labelV = get(it, "label") ?? null;
  // font: defaults ← label.font
  const font = fontOver(defaultFont, get(labelV, "font"));
  const em = font.size;
  const own = (v: unknown, dflt: Length): Length => (v === undefined ? null : Length.fromValue(v)) ?? dflt;
  const ip = get(it, "placement");
  const lenSpec: ItemLengthSpec = {
    ...defs.len,
    padding: own(get(labelV, "padding"), defs.len.padding),
    offset: own(get(ip, "offset"), defs.len.offset),
  };
  const len = resolveLengths(lenSpec, em);
  // anchor + mark
  const svgId = asStr(get(it, "svg_id"));
  let anchor: P;
  let shape: Shape;
  let area: Area | null = null;
  let line: Line | null = null;
  let tip = false;
  // how far an area's or a line's label may be turned (spec §6.5, §6.5a)
  const rotation = asF64(get(ip, "rotation")) ?? defs.rotation;
  if (poled !== null) {
    area = poledArea(poled[0], poled[1], poled[2], poled[3], rotation ?? 45);
    const pole = areaSpot(area);
    const dotV = get(anchorV, "dot");
    const dot = dotV !== undefined ? markShape(dotV, pole, toPx, svgs, curvePoints, warnings, `${ptr}/anchor/dot`)[0] : Shape.circle(pole, AREA_DOT);
    anchor = pole;
    shape = dot;
  } else if (asStr(get(anchorV, "type")) === "line") {
    const pv = get(anchorV, "points");
    const pts = pointsOf(pv === undefined ? null : pv).map((p) => toPx.apply(p));
    line = new Line(pts, asF64(get(anchorV, "width")) ?? 1.0, rotation ?? 90);
    const mid = line.mid;
    const dotV = get(anchorV, "dot");
    const dot = dotV !== undefined ? markShape(dotV, mid, toPx, svgs, curvePoints, warnings, `${ptr}/anchor/dot`)[0] : Shape.circle(mid, 2);
    anchor = mid;
    shape = dot;
  } else {
    const atp = toPx.apply(new P(asF64(get(anchorV, "x")) ?? 0, asF64(get(anchorV, "y")) ?? 0));
    const markV = get(anchorV, "mark");
    let mark: unknown = markV !== undefined ? markV : defs.mark;
    if (autoMarks && svgId !== null && markV === undefined) mark = { shape: "from_svg", svg_id: svgId };
    if (asStr(get(mark, "shape")) === "from_svg") {
      const sid = asStr(get(mark, "svg_id"));
      if (sid !== null) usedSvgIds.push(sid);
    }
    const [s, t] = markShape(mark, atp, toPx, svgs, curvePoints, warnings, `${ptr}/anchor/mark`);
    anchor = atp;
    shape = s;
    tip = t;
  }
  // label
  const textSpec = (v: unknown, f: FontSel): TextSpec => {
    let wrap: WrapSpec | null;
    const wv = get(v, "wrap");
    if (isObject(wv)) wrap = wrapSpecOf(wv, f);
    else if (wv === null) wrap = null;
    else {
      const dw = defs.wrap;
      wrap = isObject(dw) ? wrapSpecOf(dw, f) : null;
    }
    let explicit: [number, number, string[]] | null = null;
    const ew = asF64(get(v, "width"));
    const eh = asF64(get(v, "height"));
    if (ew !== null && eh !== null) {
      const la = asArray(get(v, "lines"));
      const lines = la !== null ? la.filter((s): s is string => typeof s === "string") : [asStr(get(v, "text")) ?? ""];
      explicit = [ew, eh, lines];
    }
    const alts = asArray(get(v, "alternatives"));
    return {
      text: asStr(get(v, "text")) ?? "",
      alternatives: alts !== null ? alts.filter((s): s is string => typeof s === "string") : [],
      wrap,
      explicit,
      align: textAlignParse(asStr(get(v, "align")) ?? defs.align),
      font: f.clone(),
    };
  };
  const fixed = (v: unknown): [FixedKind, number, number, LabelShape] => [
    asStr(get(v, "type")) === "box" ? FixedKind.Box : FixedKind.Icon,
    asF64(get(v, "width")) ?? 0,
    asF64(get(v, "height")) ?? 0,
    labelShapeParse(asStr(get(v, "shape")), get(v, "polygon")),
  ];
  let label: LabelSpec;
  const ltype = asStr(get(labelV, "type"));
  if (ltype === "icon" || ltype === "box") {
    const [fk, w, h, sh] = fixed(labelV);
    label = { kind: "fixed", fixed: fk, w, h, shape: sh };
  } else if (ltype === "composite") {
    const cfont = font.clone();
    const parts: PartSpec[] = [];
    for (const p of itemsOf(get(labelV, "parts"))) {
      if (asStr(get(p, "type")) === "text") parts.push({ kind: "text", spec: textSpec(p, fontOver(cfont, get(p, "font"))) });
      else {
        const [fk, w, h, sh] = fixed(p);
        parts.push({ kind: "fixed", fixed: fk, w, h, shape: sh });
      }
    }
    const gv = get(labelV, "gap");
    const gl = gv === undefined ? null : Length.fromValue(gv);
    label = {
      kind: "composite",
      row: asStr(get(labelV, "direction")) !== "column",
      gap: gl ?? Length.Px(0),
      align: asStr(get(labelV, "align")) ?? "center",
      parts,
    };
  } else {
    label = { kind: "text", spec: textSpec(labelV, font) };
  }
  // per-item placement
  const mv = asArray(get(ip, "models"));
  const models = mv !== null ? Models.fromNames(mv.filter((s): s is string => typeof s === "string")) : globalModels;
  const internal = internalPolicyParse(asStr(get(ip, "internal")) ?? defs.internal);
  const fallback = (asStr(get(ip, "fallback")) ?? defs.fallback) !== "none";
  const pov = get(ip, "position_order");
  const positions = positionOrder(pov !== undefined ? pov : defs.positionOrder);
  const kw = get(it, "keep_with");
  let keepWith: KeepWith | null = null;
  if (typeof kw === "string") keepWith = { kind: "set", name: kw };
  else if (Array.isArray(kw)) keepWith = { kind: "ids", ids: kw.filter((s): s is string => typeof s === "string") };
  const attrs = get(it, "attrs");
  const group = asStr(get(it, "group"));
  // an area that its dot would not cover needs none, nor does one that is labeled inside or
  // not at all
  const bare = area !== null && get(anchorV, "dot") === undefined && group === null && (!fallback || area.poleDist >= AREA_DOT);
  return new Item(
    i,
    id,
    anchor,
    shape,
    area,
    bare,
    line,
    tip,
    label,
    font,
    len,
    lenSpec,
    models,
    internal,
    fallback,
    positions,
    attrs !== undefined ? attrs : {},
    asF64(get(it, "priority")),
    asI64(get(it, "tier")),
    asBool(get(it, "required")) ?? false,
    group,
    keepWith,
    asStr(get(it, "region")),
  );
}

/**
 * The part of the segment `a`–`b` inside the box of half size (`x`, `y`) around the origin,
 * as its two parameters along the segment.
 */
function clipSeg(a: P, b: P, x: number, y: number): [number, number] | null {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  let t0 = 0.0;
  let t1 = 1.0;
  const ps = [-dx, dx, -dy, dy];
  const qs = [a.x + x, x - a.x, a.y + y, y - a.y];
  for (let k = 0; k < 4; k++) {
    const p = ps[k]!;
    const q = qs[k]!;
    if (p === 0.0) {
      if (q < 0.0) return null;
      continue;
    }
    const t = q / p;
    if (p < 0.0) {
      if (t > t1) return null;
      if (t > t0) t0 = t;
    } else {
      if (t < t0) return null;
      if (t < t1) t1 = t;
    }
  }
  return [t0, t1];
}
