/** Text measurement with the host's own font rendering (a 2D canvas). */
import type { FontSpec, TextMetrics } from "@label-anything/core";

export type MeasureFn = (text: string, font: FontSpec) => TextMetrics | null;

/** A resolved label font: CSS family list, size in px, numeric weight, italic flag. */
export interface CssFont {
  family: string;
  size: number;
  weight: number;
  italic: boolean;
}

/** The family of a text in a result, `undefined` where the problem names none (`default`, or a font file only). */
export function namedFamily(family: string | undefined): string | undefined {
  return family === undefined || /^(default|user-font-\d+)$/i.test(family) ? undefined : family;
}

/** Names that CSS takes as they are: words that do not start with a digit. */
const PLAIN = /^(--|-?[_a-z\u0080-\uFFFF])[\w\u0080-\uFFFF-]*(\s+(--|-?[_a-z\u0080-\uFFFF])[\w\u0080-\uFFFF-]*)*$/i;

/** A list of families as CSS takes it: quotes come around a name that needs them (`Source Sans 3`). */
export function cssFamilies(list: string): string {
  const names = list.split(/,(?=(?:[^"']|"[^"]*"|'[^']*')*$)/).map((name) => name.trim());
  return names.map((name) => (PLAIN.test(name) || /["'()\\]/.test(name) ? name : `"${name}"`)).join(", ");
}

/**
 * The CSS `font` shorthand of a font. A family that the problem does not name is `sans-serif`
 * here: `default` is no CSS family.
 */
export function cssFont(font: { family: string; size: number; weight?: number; italic?: boolean }): string {
  const family = cssFamilies(namedFamily(font.family) ?? "sans-serif");
  return `${font.italic ? "italic " : ""}${font.weight ?? 400} ${font.size}px ${family}`;
}

type Ctx2d = Pick<CanvasRenderingContext2D, "font" | "measureText">;

/** A canvas with the fonts of `doc`. */
function context2d(doc: Document | undefined): Ctx2d | null {
  try {
    if (doc === globalThis.document && typeof OffscreenCanvas === "function") return new OffscreenCanvas(1, 1).getContext("2d") as Ctx2d | null;
    if (doc && !/jsdom/i.test(doc.defaultView?.navigator?.userAgent ?? "")) return doc.createElement("canvas").getContext("2d");
  } catch {
    // no usable canvas
  }
  return null;
}

const loaded = new Map<FontFaceSet | undefined, number>();
/**
 * The number of web fonts that a page or a worker has loaded: when it changes, the widths
 * measured before may be those of a fallback font. It stays the same while a script runs, so it
 * is counted once in that time, not for every text.
 */
function loadedFonts(fonts: FontFaceSet | undefined): number {
  let n = loaded.get(fonts);
  if (n === undefined) {
    n = 0;
    fonts?.forEach((f) => {
      if (f.status === "loaded") n!++;
    });
    if (!loaded.size) queueMicrotask(() => loaded.clear());
    loaded.set(fonts, n);
  }
  return n;
}

/**
 * Measures text with `CanvasRenderingContext2D.measureText`, so that label boxes match how
 * the browser renders the same CSS font (pass it as `PlaceOptions.measure`). Returns
 * `undefined` where no canvas exists (Node, jsdom); the engine then uses its built-in
 * metrics. Works in Web Workers through `OffscreenCanvas`; a worker has web fonts of its own
 * (`self.fonts`), so load there what the page loads. `doc`: the document whose fonts count,
 * for labels that are drawn into another one than that of the script (an `<iframe>`).
 */
export function canvasMeasure(doc: Document | undefined = globalThis.document): MeasureFn | undefined {
  const ctx = context2d(doc);
  if (!ctx) return undefined;
  const cache = new Map<string, TextMetrics>();
  const valid = new Set<string>();
  const fonts = (doc ?? (globalThis as { fonts?: FontFaceSet })).fonts;
  let count = loadedFonts(fonts);
  return (text, font) => {
    if (loadedFonts(fonts) !== count) {
      count = loadedFonts(fonts);
      cache.clear();
    }
    const css = cssFont(font);
    const key = `${css}\u0000${text}`;
    let m = cache.get(key);
    if (m === undefined) {
      if (!valid.has(css)) {
        // (a canvas ignores a font that it cannot read, and so does a style)
        ctx.font = "1px la-none";
        const before = ctx.font;
        ctx.font = css;
        if (ctx.font === before) throw new TypeError(`no font family that CSS can read (a name or a list of names, no var()): ${font.family}`);
        valid.add(css);
      }
      ctx.font = css;
      const t = ctx.measureText(text);
      m = {
        width: t.width,
        ascent: positive(t.fontBoundingBoxAscent) ?? 0.8 * font.size,
        descent: positive(t.fontBoundingBoxDescent) ?? 0.2 * font.size,
      };
      if (cache.size >= 50_000) cache.clear();
      cache.set(key, m);
    }
    return m;
  };
}

const shared = new WeakMap<object, MeasureFn | undefined>();
/** The `canvasMeasure` of a document that all its labels share. */
export function measureIn(doc: Document | undefined = globalThis.document): MeasureFn | undefined {
  const key = doc ?? globalThis;
  if (!shared.has(key)) shared.set(key, canvasMeasure(doc));
  return shared.get(key);
}

function positive(v: number | undefined): number | undefined {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : undefined;
}

/** Numeric CSS font weight (`bold` = 700, `normal` = 400). */
export function numericWeight(w: string | number | undefined | null): number {
  if (typeof w === "number") return w;
  if (w === "bold" || w === "bolder") return 700;
  if (w === "lighter") return 300;
  const n = Number.parseFloat(w ?? "");
  return Number.isFinite(n) && n >= 1 && n <= 1000 ? n : 400;
}
