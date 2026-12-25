// `transform` lists, `viewBox` and `preserveAspectRatio`. Mirrors transform.rs.

import { type Affine, IDENTITY, affine, mul, rotate, scale, skewX, skewY, translate } from "./geom.js";
import { type Length, SCAN, asciiLower, parseLength, parseUnit, resolveLength, scanNumber, skipCommaWsp, skipWsp } from "./num.js";

function isAlpha(b: number): boolean {
  return (b >= 0x41 && b <= 0x5a) || (b >= 0x61 && b <= 0x7a);
}

/** Font size and viewport size, to which the lengths of a CSS value refer. */
export interface Refs {
  fs: number;
  vw: number;
  vh: number;
}

/**
 * Parses a transform list: the attribute, whose numbers have no units, or with `css` the
 * value of the property. An invalid list yields null (it is ignored).
 */
export function parseTransform(s: string, css: Refs | null): Affine | null {
  if (css !== null && (s === "none" || s === "initial" || s === "unset")) return IDENTITY;
  let m = IDENTITY;
  let i = skipWsp(s, 0);
  while (i < s.length) {
    const ns = i;
    while (i < s.length && isAlpha(s.charCodeAt(i))) i++;
    const name = s.slice(ns, i);
    i = skipWsp(s, i);
    if (i >= s.length || s.charCodeAt(i) !== 0x28) return null;
    i = skipWsp(s, i + 1);
    const args: number[] = [];
    while (i < s.length && s.charCodeAt(i) !== 0x29) {
      const v = scanNumber(s, i);
      if (Number.isNaN(v) || args.length === 6) return null;
      const end = SCAN.end;
      let j = end;
      while (j < s.length && (isAlpha(s.charCodeAt(j)) || s.charCodeAt(j) === 0x25)) j++;
      const arg = withUnit(v, s.slice(end, j), name, args.length, css);
      if (arg === null) return null;
      args.push(arg);
      i = skipCommaWsp(s, j);
    }
    if (i >= s.length) return null;
    i++;
    const n = args.length;
    const a = (k: number): number => args[k]!;
    let t: Affine;
    if (name === "matrix" && n === 6) t = affine(a(0), a(1), a(2), a(3), a(4), a(5));
    else if (name === "translate" && n === 1) t = translate(a(0), 0);
    else if (name === "translate" && n === 2) t = translate(a(0), a(1));
    else if (name === "scale" && n === 1) t = scale(a(0), a(0));
    else if (name === "scale" && n === 2) t = scale(a(0), a(1));
    else if (name === "rotate" && n === 1) t = rotate(a(0));
    else if (name === "rotate" && n === 3 && css === null) {
      t = mul(mul(translate(a(1), a(2)), rotate(a(0))), translate(-a(1), -a(2)));
    } else if (name === "skewX" && n === 1) t = skewX(a(0));
    else if (name === "skewY" && n === 1) t = skewY(a(0));
    else if (name === "translateX" && n === 1 && css !== null) t = translate(a(0), 0);
    else if (name === "translateY" && n === 1 && css !== null) t = translate(0, a(0));
    else if (name === "scaleX" && n === 1 && css !== null) t = scale(a(0), 1);
    else if (name === "scaleY" && n === 1 && css !== null) t = scale(1, a(0));
    else return null;
    m = mul(m, t);
    i = skipCommaWsp(s, i);
  }
  return m;
}

/** Argument `k` of the transform function `name`: a length in user units, degrees or a number. */
function withUnit(v: number, unit: string, name: string, k: number, css: Refs | null): number | null {
  if (css !== null && name.startsWith("translate")) {
    const l = cssLength(v, unit);
    return l === null ? null : resolveLength(l, css.fs, k === 0 && name !== "translateY" ? css.vw : css.vh);
  }
  if (css !== null && (name.startsWith("rotate") || name.startsWith("skew"))) {
    switch (asciiLower(unit)) {
      case "deg":
        return v;
      case "grad":
        return v * 0.9;
      case "rad":
        return v * 57.29577951308232;
      case "turn":
        return v * 360;
      default:
        return unit === "" && v === 0 ? v : null;
    }
  }
  return unit === "" ? v : null;
}

/** A length with a unit, which CSS only omits for 0. */
export function cssLength(v: number, unit: string): Length | null {
  const u = parseUnit(unit);
  return u === null || (u === "" && v !== 0) ? null : { v, unit: u };
}

/**
 * `transform-origin`: one or two of `left`, `center`, `right`, `top`, `bottom` and lengths
 * (a third value, for depth, is ignored). Lengths without a unit are those of the attribute.
 */
export function parseOrigin(s: string, c: Refs): [number, number] | null {
  const words = s.split(/[ \t\n\r\f]+/).filter((w) => w !== "");
  const [first, second = "center"] = words;
  if (first === undefined) return null;
  const swap = first === "top" || first === "bottom" || second === "left" || second === "right";
  const at = (word: string, low: string, high: string, size: number): number | null => {
    if (word === "center") return size / 2;
    if (word === low) return 0;
    if (word === high) return size;
    const l = parseLength(word);
    return l === null ? null : resolveLength(l, c.fs, size);
  };
  const x = at(swap ? second : first, "left", "right", c.vw);
  const y = at(swap ? first : second, "top", "bottom", c.vh);
  return x === null || y === null ? null : [x, y];
}

/** `viewBox="min-x min-y width height"`; null if invalid or width/height ≤ 0. */
export function parseViewBox(s: string): [number, number, number, number] | null {
  const v = [0, 0, 0, 0] as [number, number, number, number];
  let i = skipWsp(s, 0);
  for (let k = 0; k < 4; k++) {
    const x = scanNumber(s, i);
    if (Number.isNaN(x)) return null;
    v[k] = x;
    i = k < 3 ? skipCommaWsp(s, SCAN.end) : skipWsp(s, SCAN.end);
  }
  if (i !== s.length || v[2] <= 0 || v[3] <= 0) return null;
  return v;
}

/** `preserveAspectRatio`: alignment fractions (null = `none`) and `slice`. */
export interface AspectRatio {
  align: [number, number] | null;
  slice: boolean;
}

export const DEFAULT_ASPECT_RATIO: AspectRatio = { align: [0.5, 0.5], slice: false };

const ALIGN: Record<string, number> = { xMin: 0, xMid: 0.5, xMax: 1, YMin: 0, YMid: 0.5, YMax: 1 };

export function parseAspectRatio(s: string): AspectRatio {
  const toks = s.split(/[ \t\n\r\f]+/).filter((t) => t.length > 0);
  let k = 0;
  if (toks[k] === "defer") k++;
  const tok = toks[k++];
  let align: [number, number] | null;
  if (tok === "none") align = null;
  else if (tok !== undefined && tok.length === 8) {
    const fx = ALIGN[tok.slice(0, 4)];
    const fy = ALIGN[tok.slice(4, 8)];
    if (fx === undefined || fy === undefined || !tok.startsWith("x") || tok.charAt(4) !== "Y") {
      return DEFAULT_ASPECT_RATIO;
    }
    align = [fx, fy];
  } else return DEFAULT_ASPECT_RATIO;
  const m = toks[k++];
  let slice: boolean;
  if (m === undefined || m === "meet") slice = false;
  else if (m === "slice") slice = true;
  else return DEFAULT_ASPECT_RATIO;
  if (toks[k] !== undefined) return DEFAULT_ASPECT_RATIO;
  return { align, slice };
}

/** The transform mapping `viewBox` into the viewport `(0, 0, w, h)`. */
export function viewBoxTransform(
  vb: [number, number, number, number] | null,
  par: AspectRatio,
  w: number,
  h: number,
): Affine {
  if (vb === null) return IDENTITY;
  const [vx, vy, vw, vh] = vb;
  let sx = w / vw;
  let sy = h / vh;
  let fx = 0;
  let fy = 0;
  if (par.align !== null) {
    const s = par.slice ? Math.max(sx, sy) : Math.min(sx, sy);
    sx = s;
    sy = s;
    [fx, fy] = par.align;
  }
  const tx = -vx * sx + (w - vw * sx) * fx;
  const ty = -vy * sy + (h - vh * sy) * fy;
  return affine(sx, 0, 0, sy, tx, ty);
}
