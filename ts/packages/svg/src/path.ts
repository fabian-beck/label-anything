// SVG path data → absolute segments. Mirrors path.rs. On the first error the path is
// rendered up to (and excluding) the offending command.

import { scanNumber, skipCommaWsp, skipWsp } from "./num.js";

export type Seg =
  | { k: "M"; x: number; y: number }
  | { k: "L"; x: number; y: number }
  | { k: "Q"; x1: number; y1: number; x: number; y: number }
  | { k: "C"; x1: number; y1: number; x2: number; y2: number; x: number; y: number }
  | { k: "A"; rx: number; ry: number; rot: number; large: boolean; sweep: boolean; x: number; y: number }
  | { k: "Z" };

const COMMANDS = "MmLlHhVvCcSsQqTtAaZz";
/** The number of arguments of the commands apart from Z and A. */
const ARITY: Record<string, number> = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2 };

function startsNumber(b: number): boolean {
  return (b >= 0x30 && b <= 0x39) || b === 0x2e || b === 0x2d || b === 0x2b;
}

class Args {
  constructor(
    readonly s: string,
    public i: number,
  ) {}
  num(): number | null {
    const r = scanNumber(this.s, this.i);
    if (r === null) return null;
    this.i = skipCommaWsp(this.s, r[1]);
    return r[0];
  }
  /** `n` numbers. */
  nums(n: number): number[] | null {
    const out: number[] = [];
    while (out.length < n) {
      const v = this.num();
      if (v === null) return null;
      out.push(v);
    }
    return out;
  }
  flag(): boolean | null {
    const c = this.s.charCodeAt(this.i);
    let v: boolean;
    if (c === 0x30) v = false;
    else if (c === 0x31) v = true;
    else return null;
    this.i = skipCommaWsp(this.s, this.i + 1);
    return v;
  }
}

/**
 * The first control point of a smooth curve from (`cx`, `cy`): the last control point of the
 * curve before it, reflected.
 */
function reflected(last: [number, number] | null, cx: number, cy: number): [number, number] {
  return last === null ? [cx, cy] : [2 * cx - last[0], 2 * cy - last[1]];
}

/** Parses path data into absolute segments. */
export function parsePath(d: string): Seg[] {
  const segs: Seg[] = [];
  const a = new Args(d, skipWsp(d, 0));
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;
  let lastCubic: [number, number] | null = null;
  let lastQuad: [number, number] | null = null;
  let prev: string | null = null;
  for (;;) {
    a.i = skipWsp(d, a.i);
    if (a.i >= d.length) break;
    const chCode = d.charCodeAt(a.i);
    const ch = d.charAt(a.i);
    let cmd: string;
    if (COMMANDS.includes(ch)) {
      a.i++;
      a.i = skipWsp(d, a.i);
      cmd = ch;
    } else if (startsNumber(chCode)) {
      if (prev === "M") cmd = "L";
      else if (prev === "m") cmd = "l";
      else if (prev !== null && prev !== "Z" && prev !== "z") cmd = prev;
      else break;
    } else break;
    if (prev === null && cmd !== "M" && cmd !== "m") break;
    const rel = cmd >= "a";
    const ox = rel ? cx : 0;
    const oy = rel ? cy : 0;
    let cubicCtrl: [number, number] | null = null;
    let quadCtrl: [number, number] | null = null;
    const up = cmd.toUpperCase();
    if (up === "Z") {
      segs.push({ k: "Z" });
      cx = sx;
      cy = sy;
    } else if (up === "A") {
      const radii = a.nums(3);
      if (radii === null) break;
      const large = a.flag();
      if (large === null) break;
      const sweep = a.flag();
      if (sweep === null) break;
      const end = a.nums(2);
      if (end === null) break;
      cx = ox + end[0]!;
      cy = oy + end[1]!;
      segs.push({ k: "A", rx: radii[0]!, ry: radii[1]!, rot: radii[2]!, large, sweep, x: cx, y: cy });
    } else {
      // the control points and the end point; a smooth curve (S, T) leaves out the first
      const p = a.nums(ARITY[up]!);
      if (p === null) break;
      for (let i = 0; i < p.length; i++) p[i]! += up === "V" || i % 2 === 1 ? oy : ox;
      if (up === "S") p.unshift(...reflected(lastCubic, cx, cy));
      if (up === "T") p.unshift(...reflected(lastQuad, cx, cy));
      if (up !== "V") cx = p[p.length - (up === "H" ? 1 : 2)]!;
      if (up !== "H") cy = p[p.length - 1]!;
      if (up === "M") {
        sx = cx;
        sy = cy;
        segs.push({ k: "M", x: cx, y: cy });
      } else if (up === "C" || up === "S") {
        cubicCtrl = [p[2]!, p[3]!];
        segs.push({ k: "C", x1: p[0]!, y1: p[1]!, x2: p[2]!, y2: p[3]!, x: cx, y: cy });
      } else if (up === "Q" || up === "T") {
        quadCtrl = [p[0]!, p[1]!];
        segs.push({ k: "Q", x1: p[0]!, y1: p[1]!, x: cx, y: cy });
      } else {
        segs.push({ k: "L", x: cx, y: cy });
      }
    }
    lastCubic = cubicCtrl;
    lastQuad = quadCtrl;
    prev = cmd;
  }
  return segs;
}
