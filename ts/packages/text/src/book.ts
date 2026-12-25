import { Font } from "./font.js";

/** Identifies a font of a {@link FontBook} (its position in the book). */
export type FontId = number;

interface Entry {
  family: string;
  weight: number;
  italic: boolean;
  font: FontId;
}

const asciiLower = (s: string): string => s.replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 32));

/** The family itself, then the names of the list it may be (`Söhne, "Inter", sans-serif`). */
const names = (family: string): string[] => [
  family,
  ...family.split(",").map((name) => name.replace(/^[ \t\n\f\r"']+|[ \t\n\f\r"']+$/g, "")),
];

/**
 * Fonts by `(family, weight, italic)`.
 *
 * {@link FontBook.resolve} picks the font for a request: the family (ASCII
 * case-insensitive; of a list such as `Inter, sans-serif` the first one the book has), else
 * `"default"`, else the family of the first registered font; within the family the requested
 * style if available; then the nearest weight (smallest |Δ|, ties → the lighter weight,
 * identical entries → the most recently registered).
 */
export class FontBook {
  /** The fonts, or what loads them when they are first used. */
  private readonly fonts: (Font | (() => Font))[] = [];
  private readonly entries: Entry[] = [];
  /** Memo of {@link resolve} (cleared by {@link register}). */
  private readonly resolved = new Map<string, FontId>();

  private constructor() {}

  /** A book without fonts. */
  static empty(): FontBook {
    return new FontBook();
  }

  isEmpty(): boolean {
    return this.fonts.length === 0;
  }

  /** Registers `font`, or what loads it when it is first used, for each of `uses`. */
  add(font: Font | (() => Font), uses: readonly { family: string; weight: number; italic: boolean }[]): FontId {
    this.resolved.clear();
    const id = this.fonts.length;
    this.fonts.push(font);
    for (const u of uses) this.entries.push({ ...u, font: id });
    return id;
  }

  /** Parses `data` (see {@link Font.fromBytes}) and registers it. */
  register(family: string, weight: number, italic: boolean, data: Uint8Array): FontId {
    return this.add(Font.fromBytes(data), [{ family, weight, italic }]);
  }

  /**
   * Whether a request for `family` gets a font it names: a family of the book, alone or in a
   * list, or the generic `sans-serif`, which the bundled font is.
   */
  has(family: string): boolean {
    return names(family).some((name) => this.contains(name) || asciiLower(name) === "sans-serif");
  }

  private contains(name: string): boolean {
    return this.entries.some((e) => asciiLower(e.family) === asciiLower(name));
  }

  /** The font for a request (see the class docs). Throws if the book is empty. */
  resolve(family: string, weight: number, italic: boolean): FontId {
    const key = `${weight}\u0000${italic ? 1 : 0}\u0000${family}`;
    const memo = this.resolved.get(key);
    if (memo !== undefined) return memo;
    const id = this.resolveUncached(family, weight, italic);
    this.resolved.set(key, id);
    return id;
  }

  private resolveUncached(family: string, weight: number, italic: boolean): FontId {
    const name = [...names(family), "default"].find((n) => this.contains(n)) ?? this.entries[0]?.family;
    if (name === undefined) throw new Error("FontBook.resolve needs at least one font");
    const inFamily = this.entries.filter((e) => asciiLower(e.family) === asciiLower(name));
    const style = inFamily.some((e) => e.italic === italic) ? italic : !italic;
    let best: Entry | undefined;
    for (const entry of inFamily) {
      if (entry.italic !== style) continue;
      const d = Math.abs(entry.weight - weight);
      const db = best === undefined ? Infinity : Math.abs(best.weight - weight);
      if (best === undefined || d < db || (d === db && entry.weight <= best.weight)) best = entry;
    }
    return best!.font;
  }

  /** The font with this id. Throws if `id` does not belong to this book. */
  font(id: FontId): Font {
    const font = this.fonts[id];
    if (font === undefined) throw new RangeError(`unknown font id ${id}`);
    return typeof font === "function" ? (this.fonts[id] = font()) : font;
  }
}
