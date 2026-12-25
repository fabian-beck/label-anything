import { CharMap } from "./cmap.js";
import { TextError } from "./errors.js";
import { Kerning, type KerningRanges } from "./kern.js";
import { MeasuredText } from "./measured.js";
import { Malformed, Reader } from "./reader.js";
import { isIgnorable } from "./unicode.js";

const tag = (name: string): number =>
  ((name.charCodeAt(0) << 24) | (name.charCodeAt(1) << 16) | (name.charCodeAt(2) << 8) | name.charCodeAt(3)) >>> 0;

const invalid = (message: string): TextError => new TextError("invalid_font", message);

/** Runs `read`, turning a malformed read into an `invalid_font` error for table `name`. */
function readTable<T>(name: string, read: () => T): T {
  try {
    return read();
  } catch (error) {
    if (error instanceof Malformed) throw invalid(`malformed '${name}' table`);
    throw error;
  }
}

/** What `read` gives, `null` after a malformed read. */
function orNull<T>(read: () => T): T | null {
  try {
    return read();
  } catch (error) {
    if (error instanceof Malformed) return null;
    throw error;
  }
}

/** The table directory of an sfnt (TrueType, OpenType/CFF, or the first font of a collection). */
class Tables {
  private constructor(
    private readonly data: Reader,
    /** [tag, offset, length] */
    private readonly records: [number, number, number][],
  ) {}

  static parse(data: Reader): Tables {
    const tooShort = (): TextError => invalid("the data is too short to be a font");
    try {
      let start = 0;
      if (data.u32(0) === tag("ttcf")) {
        if (data.u32(8) === 0) throw invalid("the font collection is empty");
        start = data.u32(12);
      }
      const flavor = data.u32(start);
      if (flavor !== 0x00010000 && flavor !== tag("true") && flavor !== tag("OTTO")) {
        throw invalid("not a TrueType/OpenType font");
      }
      const count = data.u16(start + 4);
      data.checkArray(start + 12, count, 16);
      const records: [number, number, number][] = [];
      for (let i = 0; i < count; i++) {
        const at = start + 12 + 16 * i;
        records.push([data.u32(at), data.u32(at + 8), data.u32(at + 12)]);
      }
      return new Tables(data, records);
    } catch (error) {
      throw error instanceof Malformed ? tooShort() : error;
    }
  }

  /** The first table with this tag; `null` if absent or outside the data. */
  get(name: string): Reader | null {
    const record = this.records.find((r) => r[0] === tag(name));
    if (record === undefined) return null;
    try {
      return this.data.slice(record[1], record[2]);
    } catch {
      return null;
    }
  }

  required(name: string): Reader {
    const table = this.get(name);
    if (table === null) throw invalid(`missing '${name}' table`);
    return table;
  }
}

/**
 * A parsed font, holding everything simple shaping needs (spec §5.2).
 *
 * Parsing happens once in {@link Font.fromBytes}: advances, the character map and the
 * pair-kerning lookups are flattened into lookup tables, so measuring does not allocate.
 * Widths are bit-identical to the Rust crate `label-anything-text`. Full OpenType shaping
 * is not implemented (see {@link needsComplexShaping}).
 */
export class Font {
  /** Font design units per em (`head.unitsPerEm`). */
  readonly unitsPerEm: number;
  /** Ascender in font units: `hhea.ascender`, or `OS/2.sTypoAscender` with USE_TYPO_METRICS. */
  readonly ascender: number;
  /** Descender in font units, negative below the baseline (`hhea` or `OS/2` typo metrics). */
  readonly descender: number;
  /** Line gap in font units (`hhea.lineGap` or `OS/2.sTypoLineGap`). */
  readonly lineGap: number;
  private readonly advances: Uint16Array;
  /**
   * Vertical extent `[yMin, yMax]` of every glyph's outline (2 per glyph, spec §5.2); null
   * for a font that does not say it.
   */
  private readonly vbounds: Int16Array | null;
  private readonly cmap: CharMap;
  private readonly kerning: Kerning;
  private glyphs = new Uint16Array(64);

  private constructor(data: Uint8Array) {
    const tables = Tables.parse(Reader.of(data));
    const head = tables.required("head");
    const unitsPerEm = readTable("head", () => head.u16(18));
    if (unitsPerEm < 16 || unitsPerEm > 16384) throw invalid(`unitsPerEm ${unitsPerEm} is outside 16..=16384`);
    const maxp = tables.required("maxp");
    const numGlyphs = readTable("maxp", () => maxp.u16(4));
    if (numGlyphs === 0) throw invalid("the font has no glyphs");
    const hhea = tables.required("hhea");
    let [ascender, descender, lineGap, longMetrics] = readTable("hhea", () => [
      hhea.i16(4),
      hhea.i16(6),
      hhea.i16(8),
      hhea.u16(34),
    ]);
    // OS/2 typo metrics replace hhea when fsSelection bit 7 (USE_TYPO_METRICS) is set.
    const os2 = tables.get("OS/2");
    if (os2 !== null) {
      try {
        const selection = os2.u16(62);
        const typo = [os2.i16(68), os2.i16(70), os2.i16(72)];
        if (selection & 0x0080) [ascender, descender, lineGap] = typo;
      } catch (error) {
        if (!(error instanceof Malformed)) throw error;
      }
    }
    this.unitsPerEm = unitsPerEm;
    this.ascender = ascender;
    this.descender = descender;
    this.lineGap = lineGap;
    this.advances = Font.parseAdvances(tables.required("hmtx"), longMetrics, numGlyphs);
    const lavb = tables.get("LAvb");
    this.vbounds = lavb === null ? Font.outlineVbounds(tables, head, numGlyphs) : Font.parseVbounds(lavb, numGlyphs);
    const cmapTable = tables.required("cmap");
    const cmap = readTable("cmap", () => CharMap.parse(cmapTable, numGlyphs));
    if (cmap === null) throw invalid("no Unicode 'cmap' subtable of format 4 or 12");
    this.cmap = cmap;
    this.kerning = Kerning.parse(tables.get("GDEF"), tables.get("GPOS"), tables.get("kern"), numGlyphs);
  }

  /** Advance of every glyph; glyphs past `numberOfHMetrics` repeat the last advance. */
  private static parseAdvances(hmtx: Reader, longMetrics: number, numGlyphs: number): Uint16Array {
    if (longMetrics === 0) throw invalid("numberOfHMetrics is 0");
    const count = Math.min(longMetrics, numGlyphs);
    const advances = new Uint16Array(numGlyphs);
    readTable("hmtx", () => {
      for (let g = 0; g < count; g++) advances[g] = hmtx.u16(4 * g);
    });
    advances.fill(advances[count - 1], count);
    return advances;
  }

  /**
   * `yMin` and `yMax` in the headers of the TrueType outlines (`glyf`), both 0 for a glyph
   * without one; null when the font has other outlines or the tables are cut off.
   */
  private static outlineVbounds(tables: Tables, head: Reader, numGlyphs: number): Int16Array | null {
    const loca = tables.get("loca");
    const glyf = tables.get("glyf");
    if (loca === null || glyf === null) return null;
    return orNull(() => {
      const long = head.i16(50) !== 0;
      const offset = (g: number): number => (long ? loca.u32(4 * g) : 2 * loca.u16(2 * g));
      const out = new Int16Array(2 * numGlyphs);
      let end = offset(0);
      for (let g = 0; g < numGlyphs; g++) {
        const start = end;
        end = offset(g + 1);
        if (end <= start) continue;
        out[2 * g] = glyf.i16(start + 4);
        out[2 * g + 1] = glyf.i16(start + 8);
      }
      return out;
    });
  }

  /**
   * The `LAvb` table of the bundled metrics fonts, which have no outlines: version 1,
   * `numGlyphs` as in `maxp`, then `(yMin, yMax)` per glyph (int16, font units). Anything
   * else is ignored.
   */
  private static parseVbounds(t: Reader, numGlyphs: number): Int16Array | null {
    return orNull(() => {
      if (t.u16(0) !== 1 || t.u16(2) !== numGlyphs) return null;
      const out = new Int16Array(2 * numGlyphs);
      for (let g = 0; g < numGlyphs; g++) {
        out[2 * g] = t.i16(4 + 4 * g);
        out[2 * g + 1] = t.i16(6 + 4 * g);
      }
      return out;
    });
  }

  /**
   * The ink of `text` under simple shaping (spec §5.2): the smallest `yMin` and the largest
   * `yMax` (font units, y up) of the glyphs its code points map to, glyphs without outline
   * (`yMin = yMax`) aside. Null when the font has no glyph bounds or no glyph of the text
   * has an outline.
   */
  inkUnits(text: string): [number, number] | null {
    const b = this.vbounds;
    if (b === null) return null;
    let lo = 0;
    let hi = 0;
    let any = false;
    for (let i = 0; i < text.length; i++) {
      const cp = text.codePointAt(i)!;
      if (cp > 0xffff) i++;
      if (isIgnorable(cp)) continue;
      const g = this.cmap.glyph(cp);
      const y0 = b[2 * g]!;
      const y1 = b[2 * g + 1]!;
      if (y0 === y1) continue;
      if (!any) {
        lo = y0;
        hi = y1;
        any = true;
      } else {
        if (y0 < lo) lo = y0;
        if (y1 > hi) hi = y1;
      }
    }
    return any ? [lo, hi] : null;
  }

  /**
   * Whether the font maps a code point to a glyph; one it does not map is measured as glyph
   * 0, the empty box.
   */
  hasGlyph(cp: number): boolean {
    return this.cmap.glyph(cp) !== 0;
  }

  /**
   * The cells of the glyphs of `text` at `size` px under simple shaping (spec §5.2), one per
   * code point whose glyph has an outline, in order: `[x0, x1, up, down]`, the cell spanning
   * from `x0`, the width of the code points before it, to `x1`, the width through it, and from
   * `up` above the baseline to `down` below it (its glyph's `yMax` and `−yMin`, in px as
   * {@link Font.width} scales). Null when the font has no glyph bounds. What the text draws
   * lies in their convex hull, but for the rare overhang of a glyph beyond its advance.
   */
  inkCells(text: string, size: number): Array<[number, number, number, number]> | null {
    const b = this.vbounds;
    if (b === null) return null;
    const measured = new MeasuredText(this, text);
    const upm = this.unitsPerEm;
    const cells: Array<[number, number, number, number]> = [];
    let k = 0;
    for (let i = 0; i < text.length; i++, k++) {
      const cp = text.codePointAt(i)!;
      if (cp > 0xffff) i++;
      if (isIgnorable(cp)) continue;
      const g = this.cmap.glyph(cp);
      const y0 = b[2 * g]!;
      const y1 = b[2 * g + 1]!;
      if (y0 === y1) continue;
      cells.push([measured.width(0, k, size), measured.width(0, k + 1, size), (y1 * size) / upm, (-y0 * size) / upm]);
    }
    return cells;
  }

  /**
   * Loads a TrueType or OpenType (CFF) font, or the first font of a TrueType collection.
   * WOFF and WOFF2 are not supported (`TextError` with code `unsupported`).
   */
  static fromBytes(data: Uint8Array): Font {
    const signature = String.fromCharCode(...data.subarray(0, 4));
    if (signature === "wOF2") {
      throw new TextError("unsupported", "WOFF2 fonts are not supported by @label-anything/text; use TTF or OTF");
    }
    if (signature === "wOFF") {
      throw new TextError("unsupported", "WOFF 1.0 fonts are not supported; use TTF or OTF");
    }
    return new Font(data);
  }

  /**
   * Simple shaping (spec §5.2): the sum of the `hmtx` advances of the glyphs the code points
   * map to (unmapped → glyph 0; none for those that take no room, such as a soft hyphen) plus
   * all pair-kerning adjustments, in font units.
   */
  advanceUnits(text: string): number {
    if (this.glyphs.length < text.length) this.glyphs = new Uint16Array(2 * text.length);
    const glyphs = this.glyphs;
    let total = 0;
    let n = 0;
    for (let i = 0; i < text.length; i++) {
      const cp = text.codePointAt(i)!;
      if (cp > 0xffff) i++;
      if (isIgnorable(cp)) continue;
      const glyph = this.cmap.glyph(cp);
      glyphs[n++] = glyph;
      total += this.advances[glyph];
    }
    return this.kerning.isEmpty ? total : total + this.kerning.adjustment(glyphs, n);
  }

  /**
   * @internal The glyphs of `text`, and how many of them its first `i` code points have
   * (`counts[i]`) and the sum of their advances (`advances[i]`), for {@link MeasuredText}.
   */
  glyphRun(text: string): { glyphs: Uint16Array; counts: Uint32Array; advances: Float64Array } {
    const glyphs = new Uint16Array(text.length);
    const counts = new Uint32Array(text.length + 1);
    const advances = new Float64Array(text.length + 1);
    let n = 0;
    let k = 0;
    for (let i = 0; i < text.length; i++, k++) {
      const cp = text.codePointAt(i)!;
      if (cp > 0xffff) i++;
      advances[k + 1] = advances[k];
      if (!isIgnorable(cp)) {
        const glyph = this.cmap.glyph(cp);
        glyphs[n++] = glyph;
        advances[k + 1] += this.advances[glyph];
      }
      counts[k + 1] = n;
    }
    return { glyphs, counts: counts.subarray(0, k + 1), advances: advances.subarray(0, k + 1) };
  }

  /** @internal The kerning of the ranges of `glyphs[0..n)`, for {@link MeasuredText}. */
  kerningRanges(glyphs: Uint16Array, n: number): KerningRanges {
    return this.kerning.ranges(glyphs, n);
  }

  /**
   * Width of `text` at `size` px with simple shaping:
   * `advanceUnits(text) * size / unitsPerEm`, in exactly this order, so the result is
   * bit-identical to the Rust implementation.
   */
  width(text: string, size: number): number {
    return (this.advanceUnits(text) * size) / this.unitsPerEm;
  }
}
