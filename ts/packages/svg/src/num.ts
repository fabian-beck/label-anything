// Numbers, lengths and number lists (SVG micro-syntax). Mirrors num.rs.

/** SVG whitespace (space, tab, CR, LF, FF). */
export function isWsp(b: number): boolean {
  return b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d || b === 0x0c;
}

export function skipWsp(s: string, i: number): number {
  while (i < s.length && isWsp(s.charCodeAt(i))) i++;
  return i;
}

/** Skips `wsp* ,? wsp*`. */
export function skipCommaWsp(s: string, i: number): number {
  i = skipWsp(s, i);
  if (i < s.length && s.charCodeAt(i) === 0x2c) i = skipWsp(s, i + 1);
  return i;
}

function isDigit(b: number): boolean {
  return b >= 0x30 && b <= 0x39;
}

/** Where the number that {@link scanNumber} found ends. */
export const SCAN = { end: 0 };

/** The powers of ten that a double holds exactly. */
const POW10 = [1, 1e1, 1e2, 1e3, 1e4, 1e5, 1e6, 1e7, 1e8, 1e9, 1e10, 1e11, 1e12, 1e13, 1e14, 1e15, 1e16, 1e17, 1e18, 1e19, 1e20, 1e21, 1e22];

/**
 * Scans a number at `i`: `[+-]? (digits ('.' digits?)? | '.' digits) ([eE][+-]?digits)?`.
 * Returns its value, with its end in {@link SCAN}, or NaN. Non-finite values are rejected.
 */
export function scanNumber(s: string, i: number): number {
  const n = s.length;
  const start = i;
  const sign = i < n ? s.charCodeAt(i) : 0;
  if (sign === 0x2b || sign === 0x2d) i++;
  // the digits read as an integer, `frac` of them behind the point
  let m = 0;
  let frac = 0;
  const intStart = i;
  while (i < n) {
    const c = s.charCodeAt(i);
    if (!isDigit(c)) break;
    m = m * 10 + (c - 0x30);
    i++;
  }
  let digits = i > intStart;
  if (i < n && s.charCodeAt(i) === 0x2e) {
    const f = i + 1;
    let j = f;
    while (j < n) {
      const c = s.charCodeAt(j);
      if (!isDigit(c)) break;
      m = m * 10 + (c - 0x30);
      j++;
    }
    if (j > f) {
      digits = true;
      frac = j - f;
      i = j;
    } else if (digits) i = f;
  }
  if (!digits) return NaN;
  const mantissa = i;
  if (i < n && (s.charCodeAt(i) === 0x65 || s.charCodeAt(i) === 0x45)) {
    let j = i + 1;
    if (j < n && (s.charCodeAt(j) === 0x2b || s.charCodeAt(j) === 0x2d)) j++;
    const ds = j;
    while (j < n && isDigit(s.charCodeAt(j))) j++;
    if (j > ds) i = j;
  }
  SCAN.end = i;
  // two exact numbers: their quotient, rounded once, is the double nearest to the decimal
  if (i === mantissa && m <= Number.MAX_SAFE_INTEGER && frac < POW10.length) {
    const v = m / POW10[frac]!;
    return sign === 0x2d ? -v : v;
  }
  const v = Number(s.slice(start, i));
  return Number.isFinite(v) ? v : NaN;
}

/** Parses a complete number (surrounding whitespace allowed). */
export function parseNumber(s: string): number | null {
  const v = scanNumber(s, skipWsp(s, 0));
  return !Number.isNaN(v) && skipWsp(s, SCAN.end) === s.length ? v : null;
}

/** Numbers separated by comma-wsp, up to the first error. */
export function parseNumberList(s: string): number[] {
  const out: number[] = [];
  let i = skipWsp(s, 0);
  for (let v = scanNumber(s, i); !Number.isNaN(v); v = scanNumber(s, i)) {
    out.push(v);
    i = skipCommaWsp(s, SCAN.end);
  }
  return out;
}

export type Unit = "" | "px" | "pt" | "pc" | "in" | "cm" | "mm" | "em" | "ex" | "rem" | "%";

export const PT = 4 / 3;
export const PC = 16;
export const IN = 96;
export const CM = 96 / 2.54;
export const MM = 96 / 25.4;

export interface Length {
  v: number;
  unit: Unit;
}

export function px(v: number): Length {
  return { v, unit: "" };
}

/** Resolves to user units; `em` uses `fontSize`, `%` uses `percentRef`. */
export function resolveLength(l: Length, fontSize: number, percentRef: number): number {
  const v = l.v;
  switch (l.unit) {
    case "":
    case "px":
      return v;
    case "pt":
      return v * PT;
    case "pc":
      return v * PC;
    case "in":
      return v * IN;
    case "cm":
      return v * CM;
    case "mm":
      return v * MM;
    case "em":
      return v * fontSize;
    case "ex":
      return (v * fontSize) / 2;
    case "rem":
      return v * 16;
    case "%":
      return (v * percentRef) / 100;
  }
}

const UNITS = new Set<string>(["", "px", "pt", "pc", "in", "cm", "mm", "em", "ex", "rem", "%"]);

function asciiLower(s: string): string {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0x41 && c <= 0x5a) return s.replace(/[A-Z]/g, (m) => String.fromCharCode(m.charCodeAt(0) + 32));
  }
  return s;
}

export function parseUnit(s: string): Unit | null {
  const u = asciiLower(s);
  return UNITS.has(u) ? (u as Unit) : null;
}

function trimEndWsp(s: string): string {
  let e = s.length;
  while (e > 0 && isWsp(s.charCodeAt(e - 1))) e--;
  return s.slice(0, e);
}

/** Parses a single length (`10`, `10px`, `2.5em`, `50%`). */
export function parseLength(s: string): Length | null {
  const v = scanNumber(s, skipWsp(s, 0));
  if (Number.isNaN(v)) return null;
  const unit = SCAN.end === s.length ? "" : parseUnit(trimEndWsp(s.slice(SCAN.end)));
  return unit === null ? null : { v, unit };
}

/** The first length of a whitespace/comma separated list (`x="10 20 30"`). */
export function parseFirstLength(s: string): Length | null {
  const i = skipWsp(s, 0);
  let j = i;
  while (j < s.length && !isWsp(s.charCodeAt(j)) && s.charCodeAt(j) !== 0x2c) j++;
  return parseLength(s.slice(i, j));
}

export { asciiLower };
