/**
 * Label measurement and label variants (spec §5.1–5.4); port of
 * `rust/crates/la-core/src/labels.rs`.
 *
 * TypeScript has no full OpenType shaping (spec §5.2): texts that would need it are
 * measured with simple shaping unless the host measures them.
 *
 * @module
 */

import {
  type Font,
  FontBook,
  type FontMeasure,
  type Measure,
  type TextVariant,
  balancedWrap,
  extraWrapVariants,
  isInvisible,
  needsComplexShaping,
  SOFT_HYPHEN,
  truncateEnd,
  truncateMiddle,
  wrapVariants,
  type WrapOptions,
} from "@label-anything/text";
import type { Backends } from "./backends.js";
import { type Env, envHasMeasureCallback, envReadFile } from "./env.js";
import { P, Rect } from "./geom/index.js";
import { closestPoint, convexHull, lastCrossing } from "./geom/polygon.js";
import { errorMessage, fmtFixed, get, items as itemsOf } from "./json.js";
import { clampf, maxf, minf, signEps } from "./math.js";
import {
  FixedKind,
  type FontSel,
  type Item,
  type LabelShape,
  type LabelSpec,
  type Model,
  type PartSpec,
  type Step,
  type TextAlign,
  type TextSpec,
  type WrapSpec,
  dataUrlBytes,
  sameFamily,
  textAlignFactor,
} from "./model/index.js";
import type { DegradeOpts } from "./model/opts.js";
import { Issue } from "./validate.js";

/** A font-loading failure: the pointer of the font file and a message. */
export class FontError extends Error {
  readonly pointer: string;
  constructor(pointer: string, message: string) {
    super(message);
    this.name = "FontError";
    this.pointer = pointer;
  }
}

/**
 * Load the font files referenced by the items into a font book (bundled fonts first).
 * Returns null when no item references a font file. Font families named `default` that
 * carry a file are renamed so they never shadow the bundled font for other labels.
 * `problem`: the problem of the model, for the pointers of errors. Throws {@link FontError}.
 */
export function userFonts(model: Model, problem: unknown, env: Env, backends: Backends): FontBook | null {
  let book: FontBook | null = null;
  const items = itemsOf(get(problem, "items"));
  const loaded: [file: string, family: string][] = [];
  for (const item of model.items) {
    for (const f of [item.font, ...texts(item.label).map((t) => t.font)]) {
      const file = f.file;
      if (file === null) continue;
      const unnamed = sameFamily(f.family, "default");
      const known = loaded.find(([fl, fam]) => fl === file && (unnamed || sameFamily(fam, f.family)));
      if (known !== undefined) {
        f.family = known[1];
        continue;
      }
      const ptr = fontPtr(items[item.input], item.input, "file", file);
      let bytes: Uint8Array;
      if (file.startsWith("data:")) {
        const b = dataUrlBytes(file);
        if (b === null) throw new FontError(ptr, "invalid data URL");
        bytes = b;
      } else {
        try {
          bytes = envReadFile(env, file);
        } catch (e) {
          throw new FontError(ptr, errorMessage(e));
        }
      }
      const family = unnamed ? `user-font-${loaded.length}` : f.family;
      book ??= backends.fontBook();
      try {
        book.register(family, f.weight, f.italic, bytes);
      } catch (e) {
        throw new FontError(ptr, errorMessage(e));
      }
      f.family = family;
      loaded.push([file, family]);
    }
  }
  return book;
}

/**
 * Where `item`, number `i`, gets a font from whose field `key` is `value`: the `font` of its
 * label or of a composite part, else `defaults.font`.
 */
function fontPtr(item: unknown, i: number, key: string, value: string): string {
  const field = (v: unknown, k: string): unknown =>
    typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>)[k] : undefined;
  const names = (v: unknown): boolean => field(field(v, "font"), key) === value;
  const label = field(item, "label");
  if (names(label)) return `/items/${i}/label/font/${key}`;
  const parts = field(label, "parts");
  const part = Array.isArray(parts) ? parts.findIndex(names) : -1;
  return part >= 0 ? `/items/${i}/label/parts/${part}/font/${key}` : `/defaults/font/${key}`;
}

/** What leaders keep from the letters of other labels, in em of the label (spec §7). */
const INK_GAP = 0.05;

/** Text measurement with the host callback first, then the font book. */
export class Measurer {
  /** The resolved font of each `FontSel` (fonts are resolved after `userFonts`). */
  private readonly resolved = new Map<FontSel, Font>();

  constructor(
    readonly fonts: FontBook,
    readonly env: Env,
    /** "auto" | "simple" | "full" (full shaping is not available in TypeScript). */
    readonly shaping: string,
  ) {}

  private fontOf(font: FontSel): Font {
    let f = this.resolved.get(font);
    if (f === undefined) {
      if (this.fonts.isEmpty()) {
        throw new FontError("/defaults/font", "no font to measure text with: @label-anything/core/lean has no bundled fonts; pass options.measure (it must not return null) or set font.file");
      }
      f = this.fonts.font(this.fonts.resolve(font.family, font.weight, font.italic));
      this.resolved.set(font, f);
    }
    return f;
  }

  /** Whether the host measures `text`: every line of it, as the layout asks for them. */
  byHost(font: FontSel, text: string): boolean {
    const spec = font.spec(1);
    const lines = text.split("\n").map((line) => line.trim()).filter((line) => line !== "");
    return lines.every((line) => (this.env.measure?.(line, spec) ?? null) !== null);
  }

  width(font: FontSel, scale: number, text: string): number {
    const size = font.size * scale;
    if (this.env.measure) {
      const m = this.env.measure(text, font.spec(scale));
      if (m !== null && m !== undefined) return m.width;
    }
    return this.fontOf(font).width(text, size);
  }

  /**
   * The measure for wrapping and truncating a text: `width`, a callback over
   * {@link Measurer.width}, unless that measures every string they produce with simple
   * shaping, i.e. without a host measurement (TypeScript has no full shaping, so the shaping
   * mode and the text do not matter, unlike in Rust). Then the font itself, which measures
   * each candidate line in constant time with identical widths (ADR text/measurement).
   */
  wrapMeasure(font: FontSel, scale: number, width: Measure): Measure | FontMeasure {
    if (envHasMeasureCallback(this.env)) return width;
    return { font: this.fontOf(font), size: font.size * scale };
  }

  /**
   * The ink of `text` in px (spec §5.2): how far its glyphs reach above and below the
   * baseline, when its font has glyph bounds and a glyph of it has an outline; else null. For
   * boxes whose vertical metrics are the font's, not the host's. (Where Rust takes the glyphs
   * of the shaper, these are the font's own for the characters, as for the width.)
   */
  ink(font: FontSel, scale: number, text: string): [number, number] | null {
    const size = font.size * scale;
    const f = this.fontOf(font);
    const ink = f.inkUnits(text);
    if (ink === null) return null;
    const upm = f.unitsPerEm;
    return [(ink[1] * size) / upm, (-ink[0] * size) / upm];
  }

  /**
   * The outline of a text for leaders (spec §7), relative to its box's top left: the convex
   * hull of the cells of the glyphs of its `lines` (`Font.inkCells`), each line from its start
   * (`xOffsets`) on its baseline (`baselines`), grown by {@link INK_GAP}. Null when a line is
   * measured with full shaping, the font has no glyph bounds, or no glyph has an outline. For
   * text the fonts measure, not the host.
   */
  textOutline(
    font: FontSel,
    scale: number,
    lines: readonly string[],
    baselines: readonly number[],
    xOffsets: readonly number[],
  ): Ink | null {
    for (const line of lines) {
      if (this.shaping === "full" || (this.shaping === "auto" && needsComplexShaping(line))) return null;
    }
    const size = font.size * scale;
    const f = this.fontOf(font);
    let found: readonly P[] | null | undefined;
    return () => {
      if (found === undefined) found = outline(f, size, lines, baselines, xOffsets);
      return found;
    };
  }

  /** `[ascent, descent]` in px, both positive, and whether the host measured them. */
  vmetrics(font: FontSel, scale: number): [number, number, boolean] {
    const size = font.size * scale;
    if (this.env.measure) {
      const m = this.env.measure("", font.spec(scale));
      if (m !== null && m !== undefined) return [m.ascent, m.descent, true];
    }
    const f = this.fontOf(font);
    const upm = f.unitsPerEm;
    return [(f.ascender * size) / upm, (-f.descender * size) / upm, false];
  }
}

/**
 * The outline of a text ({@link Measurer.textOutline}), found when it is first asked for: few
 * labels have a leader through their box. Null: the text has none.
 */
export type Ink = () => readonly P[] | null;

function outline(
  f: Font,
  size: number,
  lines: readonly string[],
  baselines: readonly number[],
  xOffsets: readonly number[],
): readonly P[] | null {
  const gap = INK_GAP * size;
  const corners: P[] = [];
  const n = Math.min(lines.length, baselines.length, xOffsets.length);
  for (let i = 0; i < n; i++) {
    const cells = f.inkCells(lines[i]!, size);
    if (cells === null) return null;
    const base = baselines[i]!;
    const x = xOffsets[i]!;
    for (const [x0, x1, up, down] of cells) {
      const c = new Rect(x + x0, base - up, x + x1, base + down).inflate(gap);
      const k = corners.length;
      if (k > 0 && corners[k - 2]!.x === x + x0 + gap) {
        // where two cells meet, only the corners of the taller one count
        if (c.y0 < corners[k - 2]!.y) corners[k - 2] = new P(c.x0, c.y0);
        if (c.y1 > corners[k - 1]!.y) corners[k - 1] = new P(c.x0, c.y1);
      } else {
        corners.push(new P(c.x0, c.y0), new P(c.x0, c.y1));
      }
      corners.push(new P(c.x1, c.y0), new P(c.x1, c.y1));
    }
  }
  const hull = convexHull(corners);
  return hull.length >= 3 ? hull : null;
}

/** Resolved text of a variant. */
export interface TextLayout {
  lines: string[];
  widths: number[];
  /** Baseline of each line relative to the box top. */
  baselines: number[];
  /** The left edge of the text block relative to the box's left edge (the padding). */
  xOffset: number;
  /**
   * Where each line starts relative to the box's left edge: aligned per `align` within the
   * widest line (spec §5.1).
   */
  xOffsets: number[];
  align: TextAlign;
  fontSize: number;
  scale: number;
  /** "original", "alternative:N", "truncated", "group" */
  used: string;
  truncated: boolean;
}

/** Rust's derived `PartialEq` of `TextLayout`. */
export function textLayoutEq(a: TextLayout, b: TextLayout): boolean {
  return (
    arrEq(a.lines, b.lines) &&
    arrEq(a.widths, b.widths) &&
    arrEq(a.baselines, b.baselines) &&
    a.xOffset === b.xOffset &&
    arrEq(a.xOffsets, b.xOffsets) &&
    a.align === b.align &&
    a.fontSize === b.fontSize &&
    a.scale === b.scale &&
    a.used === b.used &&
    a.truncated === b.truncated
  );
}

function arrEq<T>(a: readonly T[], b: readonly T[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export const PartKind = { Text: 0, Icon: 1, Box: 2 } as const;
export type PartKind = (typeof PartKind)[keyof typeof PartKind];

const PART_NAMES = ["text", "icon", "box"] as const;

/** `PartKind::name`. */
export function partKindName(k: PartKind): string {
  return PART_NAMES[k];
}

/** A part of a composite label, relative to the label box's top-left corner. */
export interface PartLayout {
  kind: PartKind;
  rect: Rect;
  text: TextLayout | null;
}

/**
 * How a label lies inside its mark or on its line (spec §6.3): the same for every text
 * of a font and size, whatever its letters.
 */
export interface Inner {
  /**
   * Half the height of its text's capitals, from those of the first line to the last
   * baseline, with the padding; of any other label half the height of its box.
   */
  readonly half: number;
  /** How far a `p` reaches below the baseline (0 without text). */
  readonly depth: number;
  /** How far the middle of the box is below the middle of the capitals (0 without text). */
  readonly drop: number;
}

/** One concrete label shape (spec §5.4). */
export class Variant {
  constructor(
    /** Box size including padding. */
    public w: number,
    public h: number,
    /** Degradation level: 0 = normal, k = created by ladder step k-1. */
    public level: number,
    /** Shape penalty (multiplied by `weights.shape`). */
    public penalty: number,
    public text: TextLayout | null,
    public parts: PartLayout[],
    public shape: LabelShape,
    /**
     * The outline of its text that leaders keep out of (spec §7), relative to the box's top
     * left ({@link Measurer.textOutline}); null: they keep out of the whole box.
     */
    public ink: Ink | null,
    /** Degradation steps this variant embodies (for `degrade_steps`). */
    public steps: string[],
    public scale: number,
    public inner: Inner = { half: h * 0.5, depth: 0, drop: 0 },
  ) {}

  /**
   * Half the height of the label's inner box, which has to lie inside its mark with
   * `pad` to spare (spec §6.3): that of its capitals, or more where a descender or the
   * label's box reaches farther than that.
   */
  innerHalf(pad: number): number {
    const { half, depth, drop } = this.inner;
    return maxf(half + maxf(depth - pad, 0), this.h * 0.5 + Math.abs(drop) - pad);
  }

  lines(): number {
    return this.text !== null ? this.text.lines.length : 1;
  }

  /**
   * The radius of the corners of the label's shape, and half the width and height of the box
   * of their centers (a circle is all corner).
   */
  private corners(): [number, number, number] {
    const hw = this.w * 0.5;
    const hh = this.h * 0.5;
    const { shape } = this;
    if (shape.kind === "circle") return [minf(hw, hh), 0, 0];
    const r = shape.kind === "rounded" ? clampf(shape.r, 0, minf(hw, hh)) : 0;
    return [r, hw - r, hh - r];
  }

  /**
   * The way from the `nearest` port of a leader in direction `(dx, dy)` to the middle of the
   * label's box, into `out`. The port is a corner of the box (a round one is met squarely) or
   * the middle of a side; on a circle or a polygon it is on the line to the middle.
   */
  fromPort(dx: number, dy: number, out: Float64Array): void {
    const { shape } = this;
    const sx = signEps(dx, 1e-9);
    const sy = signEps(dy, 1e-9);
    if (shape.kind === "rect") {
      // (what the last case gives, without allocating)
      out[0] = sx * (this.w * 0.5);
      out[1] = sy * (this.h * 0.5);
    } else if (shape.kind === "polygon" && shape.pts.length >= 3) {
      const m = new P(this.w * 0.5, this.h * 0.5);
      const c = m.sub(lastCrossing([shape.pts], m, new P(-dx, -dy)));
      out[0] = c.x;
      out[1] = c.y;
    } else {
      const [r, cw, ch] = this.corners();
      out[0] = dx * r + sx * cw;
      out[1] = dy * r + sy * ch;
    }
  }

  /** The point of the label's shape in the box `rect` that is closest to `p` outside it. */
  closestPoint(rect: Rect, p: P): P {
    const { shape } = this;
    if (shape.kind === "polygon" && shape.pts.length >= 3) {
      const o = new P(rect.x0, rect.y0);
      return o.add(closestPoint([shape.pts], p.sub(o)));
    }
    const [r, cw, ch] = this.corners();
    if (r === 0) return rect.closestPoint(p);
    const q = Rect.fromCenter(rect.center(), cw, ch).closestPoint(p);
    return q.add(p.sub(q).norm().mul(r));
  }

  /**
   * Whether the label with the box `r` hides what lies in `b` (spec §4.4): `b` is in the box,
   * and under each line of a text whose row it touches. Beside a shorter line it stays in
   * view.
   */
  hides(r: Rect, b: Rect): boolean {
    if (!r.containsRect(b)) return false;
    const t = this.text;
    if (t === null || t.lines.length < 2) return true;
    // where the row of line `k` ends: between its descenders and the next line's capitals
    const end = (k: number): number => r.y0 + (0.7 * t.baselines[k]! + 0.3 * t.baselines[k + 1]!);
    return t.lines.every((_, k) => {
      const x0 = r.x0 + (t.xOffsets[k]! - t.xOffset);
      const under = new Rect(x0, r.y0, x0 + (t.widths[k]! + 2 * t.xOffset), r.y1);
      return (k > 0 && b.y1 <= end(k - 1)) || (k + 1 < t.lines.length && b.y0 >= end(k)) || under.containsRect(b);
    });
  }
}

/**
 * The variant that shrunk variant `vi` was made from by the ladder's `shrink` step: the
 * first at scale 1 with the same text (lines, origin and truncation), or the first at scale
 * 1 of a label without text; `vi` itself when it is not shrunk (spec §6.6, §6.8).
 */
export function fullSize(variants: readonly Variant[], vi: number): number {
  const v = variants[vi]!;
  if (v.scale >= 1) return vi;
  const sameText = (e: Variant): boolean => {
    const a = e.text;
    const b = v.text;
    if (a === null || b === null) return a === b;
    return (
      a.used === b.used &&
      a.truncated === b.truncated &&
      a.lines.length === b.lines.length &&
      a.lines.every((l, k) => l === b.lines[k])
    );
  };
  for (let k = 0; k < variants.length; k++) {
    const e = variants[k]!;
    if (e.scale === 1 && sameText(e)) return k;
  }
  return vi;
}

const RECT_SHAPE: LabelShape = { kind: "rect" };

/** Build a text variant from lines. */
function textVariant(
  m: Measurer,
  spec: TextSpec,
  pad: number,
  scale: number,
  lines: string[],
  used: string,
  truncated: boolean,
): Variant {
  const [asc, desc, host] = m.vmetrics(spec.font, scale);
  // the box fits the ink: from the top of the first line's glyphs to the bottom of the last
  // line's, where their bounds are known and the font gives the vertical metrics (spec §5.2)
  const ink = (l: string | undefined): [number, number] | null =>
    l === undefined || host ? null : m.ink(spec.font, scale, l);
  const first = ink(lines[0]);
  const last = lines.length > 1 ? ink(lines[lines.length - 1]) : first;
  const top = first !== null ? first[0] : asc;
  const bottom = last !== null ? last[1] : desc;
  const p = pad * scale;
  const [w, h, text] = textBlock(m, spec, scale, lines, [top, bottom], p);
  text.used = used;
  text.truncated = truncated;
  const outline = host ? null : m.textOutline(spec.font, scale, lines, text.baselines, text.xOffsets);
  const v = new Variant(w + 2 * p, h + 2 * p, 0, 0, text, [], RECT_SHAPE, outline, [], scale);
  const cap = first !== null && last !== null ? m.ink(spec.font, scale, "H") : null;
  const low = cap !== null ? m.ink(spec.font, scale, "p") : null;
  if (cap !== null && low !== null) {
    const base = text.baselines[text.baselines.length - 1]!;
    const half = 0.5 * (cap[0] + base - text.baselines[0]!);
    v.inner = { half: half + p, depth: low[1], drop: v.h * 0.5 - (base - half) };
  }
  return v;
}

/**
 * `text_block`: the size of the block of `lines`, which reaches `top` above its first and
 * `bottom` below its last baseline (spec §5.2), and its layout in a box with padding `p`. The
 * soft hyphens that lines break at do not show, and are left out (spec §5.3).
 */
function textBlock(
  m: Measurer,
  spec: TextSpec,
  scale: number,
  broken: readonly string[],
  [top, bottom]: [number, number],
  p: number,
): [number, number, TextLayout] {
  const lines = broken.map((l) => l.replaceAll(SOFT_HYPHEN, ""));
  const size = spec.font.size * scale;
  const pitch = spec.font.lineHeight * size;
  const widths = lines.map((l) => m.width(spec.font, scale, l));
  let wmax = 0;
  for (const w of widths) wmax = maxf(wmax, w);
  const n = lines.length > 1 ? lines.length : 1;
  const baselines: number[] = [];
  for (let i = 0; i < n; i++) baselines.push(p + top + i * pitch);
  const text = {
    lines,
    widths,
    baselines,
    xOffset: p,
    xOffsets: lineOffsets(widths, wmax, p, spec.align),
    align: spec.align,
    fontSize: size,
    scale,
    used: "original",
    truncated: false,
  };
  return [wmax, top + bottom + (n - 1) * pitch, text];
}

/** `host_block`: {@link textBlock} of a text whose size the host gives, null for any other. */
function hostBlock(spec: TextSpec, scale: number, p: number): [number, number, TextLayout] | null {
  if (spec.explicit === null) return null;
  const [w, h, lines] = spec.explicit;
  const n = lines.length > 1 ? lines.length : 1;
  const lineH = (h * scale) / n;
  const baselines: number[] = [];
  for (let i = 0; i < n; i++) baselines.push(p + lineH * (i + 0.8));
  const text = {
    lines: lines.slice(),
    widths: new Array<number>(n).fill(w * scale),
    baselines,
    xOffset: p,
    // host-measured lines all have the block's width
    xOffsets: new Array<number>(n).fill(p),
    align: spec.align,
    fontSize: spec.font.size * scale,
    scale,
    used: "original",
    truncated: false,
  };
  return [w * scale, h * scale, text];
}

/**
 * `line_offsets`: where lines of `widths` start in a box with padding `p`, aligned per `align`
 * within the widest line, `wmax` (spec §5.1).
 */
function lineOffsets(widths: readonly number[], wmax: number, p: number, align: TextAlign): number[] {
  const f = textAlignFactor(align);
  return widths.map((w) => p + (wmax - w) * f);
}

/**
 * `max_lines` of a text with wrap settings (spec §5.3): without one, a text that is
 * truncated at a width has one line, any other as many as it needs (`null`).
 */
function maxLines(w: WrapSpec): number | null {
  return w.maxLines ?? (w.maxWidth !== null && w.truncate !== "none" ? 1 : null);
}

/** The normal wrap variants of a text with wrap settings (spec §5.3). */
function normalWraps(spec: TextSpec, text: string, opts: WrapOptions, measure: Measure | FontMeasure): TextVariant[] {
  const out = wrapVariants(text, opts, measure);
  // without max_lines, no more lines than the width needs
  return spec.wrap !== null && maxLines(spec.wrap) === null ? out.slice(0, 1) : out;
}

function toWrapOpts(spec: TextSpec, scale: number): WrapOptions | null {
  const w = spec.wrap;
  if (w === null) return null;
  return {
    maxWidth: w.maxWidth !== null ? w.maxWidth * scale : null,
    maxLines: maxLines(w) ?? Infinity,
    balance: w.balance,
    truncate: w.truncate,
  };
}

/**
 * The lines of a text broken by line feeds (hard breaks, spec §5.3; a `\r` before a line
 * feed is dropped), or `null` when it has none.
 */
function hardLines(text: string): string[] | null {
  if (!text.includes("\n")) return null;
  return text.split("\n").map((l) => (l.endsWith("\r") ? l.slice(0, -1) : l));
}

/**
 * Narrowest line of a text that need not be broken into so many lines, in em of the
 * label's font: `France / 3` strands the 3 (spec §5.3).
 */
const MIN_WRAP_LINE_EM = 1.5;

/**
 * Whether breaking `text` into `lines` of these `widths` strands a few letters: a line is too
 * narrow, and not a first word that white space ends (`La / Paz`; not `Up / Set`).
 */
function stranded(spec: TextSpec, scale: number, text: string, lines: readonly string[], widths: readonly number[]): boolean {
  const minLine = MIN_WRAP_LINE_EM * spec.font.size * scale;
  return widths.some((w, k) => w < minLine && !(k === 0 && endsWord(text, lines)));
}

/**
 * Whether white space ends the first of the `lines` of `text`: neither does the second one
 * follow it directly, nor a hyphen end it.
 */
function endsWord(text: string, lines: readonly string[]): boolean {
  if (lines.length < 2) return false;
  const shown = text.replaceAll(SOFT_HYPHEN, "");
  const at = shown.indexOf(lines[0]!);
  return at >= 0 && !shown.startsWith(lines[1]!, at + lines[0]!.length);
}

/** Normal-level variants of one text (original or alternative). */
function textVariants(m: Measurer, spec: TextSpec, text: string, pad: number, scale: number, used: string): Variant[] {
  const p = pad * scale;
  const host = hostBlock(spec, scale, p);
  if (host !== null) {
    const [w, h, layout] = host;
    layout.used = used;
    return [new Variant(w + 2 * p, h + 2 * p, 0, 0, layout, [], RECT_SHAPE, null, [], scale)];
  }
  const hard = hardLines(text);
  // the author's lines: never wrapped or truncated
  if (hard !== null) return [textVariant(m, spec, pad, scale, hard, used, false)];
  const measure = (s: string): number => m.width(spec.font, scale, s);
  const opts = toWrapOpts(spec, scale);
  if (opts === null) return [textVariant(m, spec, pad, scale, [text], used, false)];
  const variants = normalWraps(spec, text, opts, m.wrapMeasure(spec.font, scale, measure));
  return variants.filter((tv, k) => k === 0 || !stranded(spec, scale, text, tv.lines, tv.widths)).map((tv) => {
    const u = tv.truncated ? "truncated" : used;
    const v = textVariant(m, spec, pad, scale, tv.lines, u, tv.truncated);
    v.penalty += 0.25 * (v.lines() - 1) + (tv.truncated ? 1 : 0);
    if (v.lines() > 1) v.steps.push("wrap");
    if (tv.truncated) v.steps.push("truncate");
    return v;
  });
}

function sameLines(v: Variant, lines: readonly string[]): boolean {
  return v.text !== null && arrEq(v.text.lines, lines);
}

/** The most lines the `wrap` ladder step gives a text without `max_lines` (spec §5.3). */
const WRAP_LINES = 3;

/** Variants for the `wrap` ladder step. */
function extraWrap(
  m: Measurer,
  spec: TextSpec,
  text: string,
  pad: number,
  scale: number,
  used: string,
): Variant[] {
  if (spec.explicit !== null || text.includes("\n")) return [];
  const width = (s: string): number => m.width(spec.font, scale, s);
  const measure = m.wrapMeasure(spec.font, scale, width);
  let normalMax: number;
  const w = spec.wrap;
  if (w !== null) {
    // lines beyond the normal variants, up to max_lines (or as without settings)
    const opts = toWrapOpts(spec, scale)!;
    const normal = normalWraps(spec, text, opts, measure);
    let have = 1;
    if (normal.length > 0) {
      have = 0;
      for (const v of normal) if (v.lines.length > have) have = v.lines.length;
    }
    const out: Variant[] = [];
    const last = maxLines(w) ?? WRAP_LINES;
    for (let n = have + 1; n <= last; n++) {
      const lines = balancedWrap(text, n, opts.maxWidth, measure);
      if (lines.length > have && !out.some((v) => sameLines(v, lines))) {
        const v = textVariant(m, spec, pad, scale, lines, used, false);
        if (stranded(spec, scale, text, lines, v.text!.widths)) continue;
        v.penalty += 0.25 * (v.lines() - 1);
        v.steps.push("wrap");
        out.push(v);
      }
    }
    return out;
  } else normalMax = WRAP_LINES;
  return extraWrapVariants(text, normalMax, measure)
    .filter((tv) => !stranded(spec, scale, text, tv.lines, tv.widths))
    .map((tv) => {
      const v = textVariant(m, spec, pad, scale, tv.lines, used, tv.truncated);
      v.penalty += 0.25 * (v.lines() - 1);
      v.steps.push("wrap");
      return v;
    });
}

/** Truncated single-line variants for the `truncate` ladder step. */
function truncated(m: Measurer, spec: TextSpec, text: string, pad: number, scale: number): Variant[] {
  if (spec.explicit !== null || text.includes("\n")) return [];
  const measure = (s: string): number => m.width(spec.font, scale, s);
  const full = measure(text);
  const mw = spec.wrap !== null ? spec.wrap.maxWidth : null;
  const target = mw !== null ? mw * scale : full * 0.6;
  if (target >= full) return [];
  const wrapMeasure = m.wrapMeasure(spec.font, scale, measure);
  const out: Variant[] = [];
  const candidates = [[truncateEnd(text, target, wrapMeasure)], truncateMiddle(text, target, 1, wrapMeasure)];
  for (const lines of candidates) {
    if (!out.some((v) => sameLines(v, lines))) {
      const v = textVariant(m, spec, pad, scale, lines, "truncated", true);
      v.penalty += 1;
      v.steps.push("truncate");
      out.push(v);
    }
  }
  return out;
}

function fixedVariant(kind: FixedKind, w: number, h: number, shape: LabelShape, p: number): Variant {
  // The collision shape is relative to the padded box: a circle icon becomes the
  // circle inscribed in the box, a rounded box keeps its radius grown by the padding.
  let s = shape;
  if (s.kind === "polygon") s = { kind: "polygon", pts: s.pts.map((q) => q.add(new P(p, p))) };
  else if (s.kind === "rounded") s = { kind: "rounded", r: s.r + p };
  return new Variant(
    w + 2 * p,
    h + 2 * p,
    0,
    0,
    null,
    [{ kind: kind === FixedKind.Icon ? PartKind.Icon : PartKind.Box, rect: new Rect(p, p, p + w, p + h), text: null }],
    s,
    null,
    [],
    1,
  );
}

/** `part_block`: {@link textBlock} of a composite's part, in the box of the part (spec §5.1). */
function partBlock(m: Measurer, spec: TextSpec, scale: number): [number, number, TextLayout] {
  const host = hostBlock(spec, scale, 0);
  if (host !== null) return host;
  const [asc, desc] = m.vmetrics(spec.font, scale);
  return textBlock(m, spec, scale, hardLines(spec.text) ?? [spec.text], [asc, desc], 0);
}

function compositeVariant(
  m: Measurer,
  row: boolean,
  gap: number,
  align: string,
  parts: readonly PartSpec[],
  pad: number,
  scale: number,
): Variant {
  // measure parts
  const sizes = parts.map((part): [number, number, TextLayout | null] =>
    part.kind === "text" ? partBlock(m, part.spec, scale) : [part.w * scale, part.h * scale, null],
  );
  const g = gap * scale;
  const p = pad * scale;
  let main = 0;
  let cross = 0;
  for (let i = 0; i < sizes.length; i++) {
    const [w, h] = sizes[i]!;
    const a = row ? w : h;
    const b = row ? h : w;
    main += a + (i > 0 ? g : 0);
    cross = maxf(cross, b);
  }
  const outParts: PartLayout[] = [];
  let cursor = 0;
  for (let i = 0; i < sizes.length; i++) {
    const [w, h, text] = sizes[i]!;
    const spec = parts[i]!;
    if (i > 0) cursor += g;
    const a = row ? w : h;
    const b = row ? h : w;
    const off = align === "start" ? 0 : align === "end" ? cross - b : (cross - b) * 0.5;
    const x = row ? p + cursor : p + off;
    const y = row ? p + off : p + cursor;
    const rect = new Rect(x, y, x + w, y + h);
    if (text !== null) {
      text.xOffset += x;
      text.xOffsets = text.xOffsets.map((dx) => dx + x);
      text.baselines = text.baselines.map((dy) => dy + y);
    }
    const kind = spec.kind === "text" ? PartKind.Text : spec.fixed === FixedKind.Icon ? PartKind.Icon : PartKind.Box;
    outParts.push({ kind, rect, text });
    cursor += a;
  }
  const w = row ? main : cross;
  const h = row ? cross : main;
  return new Variant(w + 2 * p, h + 2 * p, 0, 0, null, outParts, RECT_SHAPE, null, [], scale);
}

/** The variants of the text label's alternative `k`. */
function alternativeVariants(m: Measurer, spec: TextSpec, k: number, pad: number): Variant[] {
  const out = textVariants(m, spec, spec.alternatives[k]!, pad, 1, `alternative:${k}`);
  for (const a of out) {
    a.penalty += 0.5 * (k + 1);
    a.steps.unshift("alternatives");
  }
  return out;
}

/**
 * Normal (level-0) variants of an item. A text that would be truncated gives way to its
 * first alternative that is not (spec §5.3).
 */
export function baseVariants(m: Measurer, item: Item): Variant[] {
  const pad = item.len.padding;
  const label = item.label;
  switch (label.kind) {
    case "text": {
      const spec = label.spec;
      const truncated = (vs: readonly Variant[]): boolean => vs.some((v) => v.text !== null && v.text.truncated);
      const own = textVariants(m, spec, spec.text, pad, 1, "original");
      if (!truncated(own)) return own;
      for (let k = 0; k < spec.alternatives.length; k++) {
        const vs = alternativeVariants(m, spec, k, pad);
        if (!truncated(vs)) return vs;
      }
      return own;
    }
    case "fixed":
      return [fixedVariant(label.fixed, label.w, label.h, label.shape, pad)];
    case "composite":
      return [compositeVariant(m, label.row, label.gap.px(item.em()), label.align, label.parts, pad, 1)];
  }
}

/** Variants added by one ladder step, given the variants that exist so far. */
export function ladderVariants(
  m: Measurer,
  item: Item,
  step: Step,
  existing: readonly Variant[],
  options: DegradeOpts,
): Variant[] {
  const pad = item.len.padding;
  const dedup = (out: Variant[]): Variant[] => {
    const res: Variant[] = [];
    const isDup = (e: Variant, v: Variant): boolean =>
      e.text !== null && v.text !== null && textLayoutEq(e.text, v.text) && e.w === v.w && e.h === v.h;
    for (const v of out) {
      if (!existing.some((e) => isDup(e, v)) && !res.some((e) => isDup(e, v))) res.push(v);
    }
    return res;
  };
  const label = item.label;
  switch (step.kind) {
    case "alternatives": {
      if (label.kind !== "text") return [];
      const spec = label.spec;
      return dedup(spec.alternatives.flatMap((_, k) => alternativeVariants(m, spec, k, pad)));
    }
    case "wrap": {
      if (label.kind !== "text") return [];
      const spec = label.spec;
      const out = extraWrap(m, spec, spec.text, pad, 1, "original");
      spec.alternatives.forEach((alt, k) => {
        const used = `alternative:${k}`;
        if (existing.some((e) => e.text !== null && e.text.used === used)) {
          for (const a of extraWrap(m, spec, alt, pad, 1, used)) {
            a.penalty += 0.5 * (k + 1);
            a.steps.unshift("alternatives");
            out.push(a);
          }
        }
      });
      return dedup(out);
    }
    case "truncate": {
      if (label.kind !== "text") return [];
      return dedup(truncated(m, label.spec, label.spec.text, pad, 1));
    }
    case "shrink": {
      const f = step.f;
      const size = smallestFont(item.label);
      if (size === null) return []; // a label without a text keeps its size
      // no text below minFontSize: em of its size before a smaller font class, or px (spec §9.4)
      const min = options.minFontSize;
      const floor = min.kind === "Em" ? min.value / minf(item.classScale, 1) : min.value / size;
      const out: Variant[] = [];
      const shrink = (s: number): void => {
        for (const e of existing) {
          if (e.scale !== 1) continue;
          const v = rescale(m, item, e, s);
          if (v !== null) {
            v.penalty = e.penalty + 2 * (1 - s);
            v.steps = e.steps.slice();
            v.steps.push(`shrink:${trimFloat(s)}`);
            out.push(v);
          }
        }
      };
      let s = f;
      let last = 1;
      let k = 0;
      while (s >= floor - 1e-12 && s < 1 && k < 8) {
        shrink(s);
        last = s;
        s *= f;
        k += 1;
      }
      // the smallest size itself, where the next factor would pass it
      if (k < 8 && s < 1 && floor < last - 1e-12) shrink(floor);
      return dedup(out);
    }
    default:
      return [];
  }
}

/** The texts of a label. */
export function texts(label: LabelSpec): TextSpec[] {
  switch (label.kind) {
    case "text":
      return [label.spec];
    case "composite":
      return label.parts.flatMap((p) => (p.kind === "text" ? [p.spec] : []));
    default:
      return [];
  }
}

/** The smallest font size (px) in a label, `null` without text. */
function smallestFont(label: LabelSpec): number | null {
  let min: number | null = null;
  for (const t of texts(label)) min = min === null ? t.font.size : minf(min, t.font.size);
  return min;
}

/** The visible code points of `text` that `font` has no glyph for. */
function missingFrom(font: Font, text: string): number[] {
  const absent: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const cp = text.codePointAt(i)!;
    if (cp > 0xffff) i++;
    if (!font.hasGlyph(cp) && !isInvisible(cp)) absent.push(cp);
  }
  return absent;
}

/**
 * The warnings for font families the engine does not have, one for each, where the first
 * label in it gets it from (spec §5.2): the texts are measured with the bundled font, while
 * whatever draws them may have the family. None for texts whose size the host gives, nor
 * for a family when the host measures the first text in it. `problem`: the problem of the
 * items, for the pointers.
 */
export function unknownFonts(m: Measurer, problem: unknown, items: readonly Item[]): Issue[] {
  if (m.fonts.isEmpty()) return []; // the lean entry: the host measures every text
  const seen = new Set<string>();
  const out: Issue[] = [];
  for (const item of items) {
    for (const t of texts(item.label)) {
      const family = t.font.family;
      if (t.explicit !== null || m.fonts.has(family) || seen.has(family)) continue;
      seen.add(family);
      if (m.byHost(t.font, t.text)) continue;
      out.push(
        new Issue(
          fontPtr(itemsOf(get(problem, "items"))[item.input], item.input, "family", family),
          "unknown_font",
          `the engine has no font '${family}': its texts are measured with the bundled Noto Sans, and the label boxes may be too narrow or too wide; set font.file, pass a measure callback, or give the texts a width and height`,
        ),
      );
    }
  }
  return out;
}

/** Most characters the message of `missing_glyphs` lists. */
const MAX_LISTED_CHARS = 12;

/**
 * The warning for labels with characters their font has no glyph for, unless the host
 * measures them or gives the text's size (spec §5.2): such characters are measured with
 * the width of the font's empty glyph, and whatever draws them takes another font.
 */
export function missingGlyphs(m: Measurer, items: readonly Item[]): Issue | null {
  if (m.fonts.isEmpty()) return null; // the lean entry: the host measures every text
  const chars = new Set<string>();
  const labels: number[] = [];
  for (const item of items) {
    let found = false;
    for (const t of texts(item.label)) {
      if (t.explicit !== null) continue;
      const font = m.fonts.font(m.fonts.resolve(t.font.family, t.font.weight, t.font.italic));
      for (const text of [t.text, ...t.alternatives]) {
        const absent = missingFrom(font, text);
        if (absent.length === 0 || m.byHost(t.font, text)) continue;
        found = true;
        for (const cp of absent) chars.add(String.fromCodePoint(cp));
      }
    }
    if (found) labels.push(item.input);
  }
  if (labels.length === 0) return null;
  const list = [...chars].slice(0, MAX_LISTED_CHARS).join("") + (chars.size > MAX_LISTED_CHARS ? "…" : "");
  return new Issue(
    `/items/${labels[0]}/label`,
    "missing_glyphs",
    `the font has no glyph for ${list} (${labels.length} label${labels.length === 1 ? "" : "s"}): the label boxes may be too narrow or too wide; set font.file to a font with these characters, or measure the text in the host`,
  );
}

/**
 * The warning for texts of scripts that need full shaping, which only the Rust engine has,
 * unless the host measures them or gives their size (spec §5.2).
 */
export function simplyShaped(m: Measurer, items: readonly Item[]): Issue | null {
  if (m.fonts.isEmpty() || m.shaping === "simple") return null;
  const unshaped = (t: TextSpec) =>
    t.explicit === null && [t.text, ...t.alternatives].some((text) => needsComplexShaping(text) && !m.byHost(t.font, text));
  const labels = items.filter((item) => texts(item.label).some(unshaped));
  if (labels.length === 0) return null;
  return new Issue(
    `/items/${labels[0]!.input}/label`,
    "simple_shaping",
    `this engine measures scripts whose letters join or combine, such as Arabic, letter by letter (${labels.length} label${labels.length === 1 ? "" : "s"}): the label boxes may be too wide; measure the text in the host, or solve with the Rust engine (@label-anything/wasm)`,
  );
}

const TRIMMED = new Map<number, string>();

/** `format!("{:.4}")` without trailing zeros and point (memoized: few distinct scales). */
function trimFloat(x: number): string {
  let s = TRIMMED.get(x);
  if (s === undefined) {
    s = fmtFixed(x, 4).replace(/0+$/, "").replace(/\.$/, "");
    if (TRIMMED.size < 4096) TRIMMED.set(x, s);
  }
  return s;
}

/** The same variant at another font scale. */
function rescale(m: Measurer, item: Item, v: Variant, s: number): Variant | null {
  const pad = item.len.padding;
  const label = item.label;
  switch (label.kind) {
    case "text": {
      const t = v.text;
      if (t === null) return null;
      const spec = label.spec;
      if (spec.explicit !== null) return textVariants(m, spec, spec.text, pad, s, t.used)[0] ?? null;
      return textVariant(m, spec, pad, s, t.lines.slice(), t.used, t.truncated);
    }
    case "fixed":
      return null;
    case "composite":
      return compositeVariant(m, label.row, label.gap.px(item.em()), label.align, label.parts, pad, s);
  }
}

/** Label area in em² of the first variant (priority term `label_size`). */
export function labelSizeEm2(item: Item, variants: readonly Variant[]): number {
  const em = item.em();
  const v = variants[0];
  return v !== undefined ? (v.w * v.h) / (em * em) : 0;
}
