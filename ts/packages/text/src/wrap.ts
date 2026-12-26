// Wrapping, balancing and truncation of text labels (spec §5.3), identical to the Rust
// crate `label-anything-text`.
//
// Every function takes a measure: simple shaping with a font at a size (a `FontMeasure`,
// `{ font, size }`), or a callback that returns the width of a string (a host measurement such
// as canvas `measureText`, …), so the algorithms work with any font and size. With a
// `FontMeasure` a text is prepared once (`MeasuredText`) and every candidate line is measured
// in constant time, with results bit-identical to the callback `(s) => font.width(s, size)`; a
// callback is called once per distinct line. Positions are code point indices. A line [s..e]
// is the text from code point s to e without trailing white space and without soft hyphens,
// but with a hyphen if it ends at the break after a soft hyphen; the next line starts after e,
// skipping white space and soft hyphens. Blank texts produce a single empty line.
//
// Searches assume that extending a line never makes it narrower, but for the hyphen it may end
// in. They start where a line of average characters would end and move away from there in
// doubling steps, so wrapping measures a few lines of about the right length, however long the
// text is.
import { breaksOf } from "./breaks.js";
import type { Font } from "./font.js";
import { MeasuredText } from "./measured.js";
import { codePoints, isMark, isSoftHyphen, isTrimmed, SOFT_HYPHEN } from "./unicode.js";

const ELLIPSIS = "…";

/** Measures the width of a string. */
export type Measure = (text: string) => number;

/**
 * Simple shaping with a font at a size, {@link Font.width}: the wrapping functions prepare
 * each text once ({@link MeasuredText}) and measure every candidate line in constant time,
 * with the same results as the callback `(s) => font.width(s, size)`.
 */
export interface FontMeasure {
  readonly font: Font;
  /** The font size in px. */
  readonly size: number;
}

/** The width of `text` with a measure. */
function widthOf(measure: Measure | FontMeasure, text: string): number {
  return typeof measure === "function" ? measure(text) : measure.font.width(text, measure.size);
}

/** How text that does not fit in `maxLines` lines of `maxWidth` is shortened. */
export type Truncate = "none" | "end" | "middle";

/** Wrap settings of a text label (`wrap` and `truncate` of the problem). */
export interface WrapOptions {
  /** Maximum line width; `null`/absent wraps only when `maxLines > 1` asks for it. */
  maxWidth?: number | null;
  /** Maximum number of lines (default: unlimited; values below 1 count as 1). */
  maxLines?: number;
  /** Offer balanced variants (default `true`; otherwise only the greedy wrap). */
  balance?: boolean;
  /** What happens when the text needs more than `maxLines` lines (default `"none"`). */
  truncate?: Truncate;
}

/** One way of laying out a text label. */
export interface TextVariant {
  /** The lines, top to bottom. */
  lines: string[];
  /** `measure(line)` of every line. */
  widths: number[];
  /** Whether text was replaced by `…`. */
  truncated: boolean;
}

/** A line as [first, last] code point indices (before trimming). */
type Span = readonly [number, number];

/** UTF-16 offset of every code point, plus the total length. */
function utf16Offsets(cps: readonly number[]): number[] {
  const offsets = [0];
  for (const cp of cps) offsets.push(offsets[offsets.length - 1] + (cp > 0xffff ? 2 : 1));
  return offsets;
}

/** A text prepared for wrapping: code points, break opportunities and line widths. */
class Wrapper {
  private readonly cps: number[];
  /** UTF-16 offset of every code point, plus `text.length`. */
  private readonly offsets: number[];
  private readonly breaks: number[];
  /** The prepared text of a {@link FontMeasure} (with its size), else `null`. */
  private readonly measured: MeasuredText | null;
  private readonly size: number;
  /** The widths of lines that the prepared text does not have, by span. */
  private readonly widths = new Map<number, number>();
  /** The mean width of a code point. */
  private readonly mean: number;

  constructor(
    private readonly text: string,
    private readonly measure: Measure | FontMeasure,
  ) {
    this.cps = codePoints(text);
    this.offsets = utf16Offsets(this.cps);
    this.breaks = breaksOf(this.cps);
    if (typeof measure === "function") {
      this.measured = null;
      this.size = 0;
    } else {
      this.measured = new MeasuredText(measure.font, text);
      this.size = measure.size;
    }
    const [line] = this.singleLine();
    this.mean = line === undefined ? 0 : this.width(line[0], line[1]) / this.cps.length;
  }

  get length(): number {
    return this.cps.length;
  }

  /** The first code point at or after `i` that a line can start with. */
  skipSpaces(i: number): number {
    while (i < this.cps.length && isTrimmed(this.cps[i])) i++;
    return i;
  }

  /** The end (exclusive) of line [s..e] without trailing white space and soft hyphens. */
  private lineEnd(s: number, e: number): number {
    let end = e + 1;
    while (end > s && isTrimmed(this.cps[end - 1])) end--;
    return end;
  }

  /** Whether a line that ends after code point `e` shows a hyphen. */
  private hyphenated(e: number): boolean {
    return isSoftHyphen(this.cps[e]) && this.breaks[this.firstBreak(e)] === e;
  }

  /** The text of line [s..e]. */
  line(s: number, e: number): string {
    const text = withoutSoftHyphens(this.text.slice(this.offsets[s], this.offsets[this.lineEnd(s, e)]));
    return this.hyphenated(e) ? `${text}-` : text;
  }

  /** The width of line [s..e]. */
  private width(s: number, e: number): number {
    if (this.measured !== null && !this.hyphenated(e)) return this.measured.width(s, this.lineEnd(s, e), this.size);
    const key = s * (this.cps.length + 1) + e;
    let w = this.widths.get(key);
    if (w === undefined) {
      w = widthOf(this.measure, this.line(s, e));
      this.widths.set(key, w);
    }
    return w;
  }

  /** The width of line [s..e] without a hyphen that it ends in. */
  private bareWidth(s: number, e: number): number {
    return this.width(s, this.hyphenated(e) ? e - 1 : e);
  }

  /** Index of the first break opportunity `>= s`. */
  private firstBreak(s: number): number {
    let lo = 0;
    let hi = this.breaks.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.breaks[mid] < s) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  /** Where a line may end: at break opportunity `i`, or (after the last one) with the text. */
  private end(i: number): number {
    return i < this.breaks.length ? this.breaks[i] : this.cps.length - 1;
  }

  /** Where a line of width `w` from `s` would end if all code points were equally wide. */
  private guess(s: number, w: number): number {
    const n = w / this.mean;
    return n >= 1 ? s + Math.floor(n) : s;
  }

  /**
   * Whether the line [s..e] is at most `w` wide, not counting a hyphen it ends in. Of a line
   * far longer than that, only a part about twice as wide is measured.
   */
  private lineFits(s: number, e: number, w: number): boolean {
    const part = this.guess(s, 2 * w);
    return (part >= e || this.bareWidth(s, part) <= w) && this.bareWidth(s, e) <= w;
  }

  /**
   * Of the ends from `first` on (see {@link end}) of a line from `s`: one after the last at
   * which it is at most `w` wide (`first` if none is), and the first at which it is wider even
   * without a hyphen (one after the last end if the rest of the text fits).
   */
  private lastFitting(s: number, first: number, w: number): [number, number] {
    const guess = this.firstBreak(this.guess(s, w));
    const tooWide = firstUnfit(first, this.breaks.length + 1, guess, (i) => this.lineFits(s, this.end(i), w));
    let i = tooWide;
    while (i > first && this.hyphenated(this.end(i - 1)) && this.width(s, this.end(i - 1)) > w) i--;
    return [i, tooWide];
  }

  /**
   * Greedy wrap at width `w`: every line ends at the last end that fits, else at an
   * emergency break. Stops after `limit` lines.
   */
  greedy(w: number, limit: number): Span[] {
    const lines: Span[] = [];
    let s = this.skipSpaces(0);
    while (s < this.cps.length && lines.length < limit) {
      const first = this.firstBreak(s);
      const [i] = this.lastFitting(s, first, w);
      const e = i > first ? this.end(i - 1) : this.emergency(s, w);
      lines.push([s, e]);
      s = this.skipSpaces(e + 1);
    }
    return lines;
  }

  /** Whether a line may end after code point `e` without splitting off combining marks. */
  private canEnd(e: number): boolean {
    return e + 1 >= this.cps.length || !isMark(this.cps[e + 1]);
  }

  /**
   * Emergency break inside the segment starting at `s` (no break opportunity fits): the last
   * end before the segment's end that fits, else the shortest line.
   */
  private emergency(s: number, w: number): number {
    const segmentEnd = this.end(this.firstBreak(s));
    const unfit = firstUnfit(s, segmentEnd, this.guess(s, w), (e) => this.width(s, e) <= w);
    for (let e = unfit - 1; e >= s; e--) if (this.canEnd(e)) return e;
    for (let e = unfit; e < segmentEnd; e++) if (this.canEnd(e)) return e;
    return segmentEnd;
  }

  /** Whether `greedy(w)` needs at most `n` lines. */
  fits(w: number, n: number): boolean {
    const lines = this.greedy(w, n - 1);
    const s = this.skipSpaces(lines.length > 0 ? lines[lines.length - 1][1] + 1 : 0);
    const last = this.cps.length - 1;
    // the rest is one more line if it fits, or if no line is shorter
    if (s > last || this.lineFits(s, last, w)) return true;
    for (let e = s; e < last; e++) if (this.canEnd(e)) return false;
    return true;
  }

  /**
   * The greedy wrap at width `w` and the width of its widest line, if it has at most `n`
   * lines and no emergency break; else the least width above `w` at which that can change.
   */
  private within(w: number, n: number): { lines: Span[]; widest: number } | number {
    const lines: Span[] = [];
    let widest = 0;
    let next = Infinity;
    let s = this.skipSpaces(0);
    while (s < this.cps.length) {
      // the last line has to end with the text
      const first = lines.length + 1 < n ? this.firstBreak(s) : this.breaks.length;
      const [i, tooWide] = this.lastFitting(s, first, w);
      for (let end = i; end <= Math.min(tooWide, this.breaks.length); end++) {
        let width = this.bareWidth(s, this.end(end));
        if (width <= w) width = this.width(s, this.end(end));
        if (width > w && width < next) next = width;
      }
      if (i === first) return next;
      const e = this.end(i - 1);
      const width = this.width(s, e);
      if (width > widest) widest = width;
      lines.push([s, e]);
      s = this.skipSpaces(e + 1);
    }
    return { lines, widest };
  }

  /**
   * Balanced wrap into at most `n` lines (spec §5.3): the greedy wrap at the smallest width
   * that needs no more lines and no emergency break, at `maxWidth` if none does.
   */
  balanced(n: number, maxWidth: number | null): Span[] {
    n = Math.max(1, Math.floor(n));
    let lines = maxWidth === null ? this.singleLine() : this.greedy(maxWidth, Infinity);
    if (lines.length > n || !this.atBreaks(lines)) return lines;
    let widest = 0;
    let total = 0;
    for (const [s, e] of lines) {
      const width = this.width(s, e);
      total += width;
      if (width > widest) widest = width;
    }
    // The smallest width lies in [lo, hi], and `lines` is the wrap at hi. Start a little
    // above lines of even width and move away from there in doubling steps, then halve the
    // interval.
    let lo = 0;
    let hi = widest;
    const segment = total / (this.breaks.length + 1);
    let step = 0.0625 * segment;
    let w = total / n + 0.5 * segment;
    if (w >= hi) w = hi - step;
    while (lo < hi) {
      const narrower = this.within(lo <= w && w < hi ? w : lo, n);
      if (typeof narrower === "number") lo = narrower;
      else hi = narrower.widest;
      const half = 0.5 * (hi - lo);
      const reach = step < half ? step : half;
      step *= 2;
      w = lo + reach;
      if (typeof narrower !== "number") {
        lines = narrower.lines;
        w = hi - reach;
      }
    }
    return lines;
  }

  /** The whole text as one line. */
  singleLine(): Span[] {
    const first = this.skipSpaces(0);
    return first < this.cps.length ? [[first, this.cps.length - 1]] : [];
  }

  /**
   * Whether every line ends at a break opportunity or at the end of the text (none at an
   * emergency break).
   */
  atBreaks(lines: readonly Span[]): boolean {
    return lines.every(([, e]) => {
      if (e + 1 >= this.cps.length) return true;
      const i = this.firstBreak(e);
      return i < this.breaks.length && this.breaks[i] === e;
    });
  }

  /** The lines as strings; a blank text is one empty line. */
  strings(lines: readonly Span[]): string[] {
    return lines.length === 0 ? [""] : this.texts(lines);
  }

  texts(lines: readonly Span[]): string[] {
    return lines.map(([s, e]) => this.line(s, e));
  }

  variant(lines: string[], truncated: boolean): TextVariant {
    return { lines, widths: lines.map((line) => widthOf(this.measure, line)), truncated };
  }

  /** The variant of the lines `spans` (not truncated; `lines` are their strings). */
  spansVariant(spans: readonly Span[], lines: string[]): TextVariant {
    if (spans.length === 0) return this.variant(lines, false);
    return { lines, widths: spans.map(([s, e]) => this.width(s, e)), truncated: false };
  }
}

const withoutSoftHyphens = (text: string): string => text.replaceAll(SOFT_HYPHEN, "");

const sameLines = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((line, i) => line === b[i]);

/**
 * The first index of `lo..hi` that does not fit (`hi` if all do), when all before a fitting
 * one fit. Starts at `guess` and moves away from it in doubling steps, then halves what is
 * left: a good guess takes two calls.
 */
function firstUnfit(lo: number, hi: number, guess: number, fits: (i: number) => boolean): number {
  let i = guess;
  let step = 0;
  while (lo < hi) {
    i = Math.min(Math.max(i, lo), hi - 1);
    const fit = fits(i);
    if (fit) lo = i + 1;
    else hi = i;
    step = Math.min(step, Math.max(hi - lo - 1, 0) >> 1);
    i = fit ? lo + step : hi - step - 1;
    step = 2 * step + 1;
  }
  return lo;
}

/**
 * Greedy wrap: every line takes the rest of the text if it fits `maxWidth`, else extends to
 * the last break opportunity that fits; a segment wider than `maxWidth` is broken at the last
 * code point position that fits (never before a combining mark, at least one code point).
 */
export function greedyWrap(text: string, maxWidth: number, measure: Measure | FontMeasure): string[] {
  const wrapper = new Wrapper(text, measure);
  return wrapper.strings(wrapper.greedy(maxWidth, Infinity));
}

/**
 * Balanced wrap into at most `nLines` lines: `greedyWrap` at the smallest width (up to
 * `maxWidth`) that needs at most `nLines` lines, all of which end at break opportunities. If
 * even `maxWidth` needs more lines or breaks a segment, the result is
 * `greedyWrap(text, maxWidth)`.
 */
export function balancedWrap(
  text: string,
  nLines: number,
  maxWidth: number | null | undefined,
  measure: Measure | FontMeasure,
): string[] {
  const wrapper = new Wrapper(text, measure);
  return wrapper.strings(wrapper.balanced(nLines, maxWidth ?? null));
}

/**
 * Shortens `text` with a trailing `…` to fit `maxWidth`: the longest code point prefix (not
 * separated from its combining marks, trailing white space removed) such that `prefix + "…"`
 * fits; `"…"` if none does. A text that fits is returned unchanged, but for its soft hyphens,
 * which are left out.
 */
export function truncateEnd(text: string, maxWidth: number, measure: Measure | FontMeasure): string {
  text = withoutSoftHyphens(text);
  const full = widthOf(measure, text);
  if (full <= maxWidth) return text;
  const cps = codePoints(text);
  const offsets = utf16Offsets(cps);
  const shortened = (keep: number): string => {
    while (keep > 0 && isTrimmed(cps[keep - 1])) keep--;
    return text.slice(0, offsets[keep]) + ELLIPSIS;
  };
  const guess = maxWidth / (full / cps.length);
  const unfit = firstUnfit(
    1,
    cps.length,
    guess >= 1 ? Math.floor(guess) : 0,
    (keep) => widthOf(measure, shortened(keep)) <= maxWidth,
  );
  let keep = unfit - 1;
  while (keep > 0 && isMark(cps[keep])) keep--;
  return shortened(keep);
}

/** `text` without white space and soft hyphens at its start and end. */
function trimSpaces(text: string): string {
  const cps = codePoints(text);
  const offsets = utf16Offsets(cps);
  let start = 0;
  let end = cps.length;
  while (start < end && isTrimmed(cps[start])) start++;
  while (end > start && isTrimmed(cps[end - 1])) end--;
  return text.slice(offsets[start], offsets[end]);
}

/**
 * Replaces the middle of `text` (trimmed) with `…` so that its greedy wrap at `maxWidth` has
 * at most `maxLines` lines, removing the fewest code points `r >= 1` (binary search): the
 * left part keeps `ceil((n - r) / 2)` code points, the right part `floor((n - r) / 2)`, both
 * shrunk so that no base is separated from its combining marks, with the white space next to
 * `…` removed. Returns the wrapped lines; a text that fits is only wrapped.
 */
export function truncateMiddle(
  text: string,
  maxWidth: number,
  maxLines: number,
  measure: Measure | FontMeasure,
): string[] {
  maxLines = Math.max(1, Math.floor(maxLines));
  const trimmed = trimSpaces(text);
  const full = new Wrapper(trimmed, measure);
  if (full.fits(maxWidth, maxLines)) return full.strings(full.greedy(maxWidth, Infinity));
  const cps = codePoints(trimmed);
  const offsets = utf16Offsets(cps);
  const n = cps.length;
  const candidate = (removed: number): string => {
    const keep = n - removed;
    let left = Math.ceil(keep / 2);
    while (left > 0 && isMark(cps[left])) left--;
    let right = n - Math.floor(keep / 2);
    while (right < n && isMark(cps[right])) right++;
    while (left > 0 && isTrimmed(cps[left - 1])) left--;
    while (right < n && isTrimmed(cps[right])) right++;
    return trimmed.slice(0, offsets[left]) + ELLIPSIS + trimmed.slice(offsets[right]);
  };
  let lo = 1;
  let hi = n;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (new Wrapper(candidate(mid), measure).fits(maxWidth, maxLines)) hi = mid;
    else lo = mid + 1;
  }
  return greedyWrap(candidate(lo), maxWidth, measure);
}

/**
 * The layout variants of a text label with wrap settings (spec §5.3 "Variants").
 *
 * `L_min` is the line count of the greedy wrap at `maxWidth` (1 without `maxWidth`). If
 * `L_min <= maxLines`: the balanced wraps into `L_min ..= min(L_min + 2, maxLines)` lines
 * (only the greedy wrap if `balance` is false), without duplicates. Otherwise the text is
 * truncated: `"end"` keeps the first `maxLines - 1` greedy lines and shortens the rest of
 * the text into the last line ({@link truncateEnd}), `"middle"` uses {@link truncateMiddle},
 * and `"none"` keeps the whole text in the balanced wrap into `maxLines` lines without a
 * width limit (lines may exceed `maxWidth`; `truncated: false`).
 */
export function wrapVariants(text: string, opts: WrapOptions, measure: Measure | FontMeasure): TextVariant[] {
  const wrapper = new Wrapper(text, measure);
  const maxWidth = opts.maxWidth ?? null;
  const maxLines = Math.max(1, Math.floor(opts.maxLines ?? Infinity));
  const truncate = opts.truncate ?? "none";
  const greedy = maxWidth === null ? wrapper.singleLine() : wrapper.greedy(maxWidth, maxLines + 1);
  const lMin = Math.max(greedy.length, 1);
  if (lMin <= maxLines) {
    if (opts.balance === false) return [wrapper.spansVariant(greedy, wrapper.strings(greedy))];
    const variants: TextVariant[] = [];
    for (let n = lMin; n <= Math.min(lMin + 2, maxLines); n++) {
      const spans = wrapper.balanced(n, maxWidth);
      const lines = wrapper.strings(spans);
      if (variants.every((v) => !sameLines(v.lines, lines))) variants.push(wrapper.spansVariant(spans, lines));
    }
    return variants;
  }
  if (maxWidth === null || truncate === "none") {
    // keep the text, give up the width: the narrowest wrap into maxLines lines
    const spans = wrapper.balanced(maxLines, null);
    return [wrapper.spansVariant(spans, wrapper.strings(spans))];
  }
  let lines: string[];
  if (truncate === "end") {
    lines = wrapper.texts(greedy.slice(0, maxLines - 1));
    const restStart = greedy[maxLines - 1][0];
    lines.push(truncateEnd(wrapper.line(restStart, wrapper.length - 1), maxWidth, measure));
  } else {
    lines = truncateMiddle(text, maxWidth, maxLines, measure);
  }
  return [wrapper.variant(lines, true)];
}

/**
 * Extra variants for the `wrap` ladder step of labels without wrap settings: the balanced
 * wraps into `2 ..= maxLines` lines, without duplicates, single-line results and results
 * with a line that ends inside a word (an emergency break: more lines than the break
 * opportunities allow).
 */
export function extraWrapVariants(text: string, maxLines: number, measure: Measure | FontMeasure): TextVariant[] {
  const wrapper = new Wrapper(text, measure);
  const variants: TextVariant[] = [];
  // No wrap has more lines than code points, so larger counts only repeat variants.
  for (let n = 2; n <= Math.min(maxLines, wrapper.length); n++) {
    const spans = wrapper.balanced(n, null);
    if (spans.length < 2 || !wrapper.atBreaks(spans)) continue;
    const lines = wrapper.strings(spans);
    if (variants.every((v) => !sameLines(v.lines, lines))) variants.push(wrapper.spansVariant(spans, lines));
  }
  return variants;
}
