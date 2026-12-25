// SVG path data → absolute segments. Mirrors path.rs. On the first error the path is
// rendered up to (and excluding) the offending command.

import { SCAN, scanNumber, skipCommaWsp, skipWsp } from "./num.js";

export type Seg =
  | { k: "M"; x: number; y: number }
  | { k: "L"; x: number; y: number }
  | { k: "Q"; x1: number; y1: number; x: number; y: number }
  | { k: "C"; x1: number; y1: number; x2: number; y2: number; x: number; y: number }
  | { k: "A"; rx: number; ry: number; rot: number; large: boolean; sweep: boolean; x: number; y: number }
  | { k: "Z" };

// character codes of the commands
const M = 0x4d;
const L = 0x4c;
const H = 0x48;
const V = 0x56;
const C = 0x43;
const S = 0x53;
const Q = 0x51;
const T = 0x54;
const A = 0x41;
const Z = 0x5a;
/** Between the codes of an upper-case letter and its lower-case one. */
const LOWER = 0x20;

/** The command, in upper case, of character code `c`; 0 when it is none. */
function command(c: number): number {
  if (c < A || c > (Z | LOWER)) return 0;
  const up = c & ~LOWER;
  switch (up) {
    case M:
    case L:
    case H:
    case V:
    case C:
    case S:
    case Q:
    case T:
    case A:
    case Z:
      return up;
    default:
      return 0;
  }
}

/** The number of arguments of the commands apart from Z and A. */
function arity(up: number): number {
  return up === C ? 6 : up === S || up === Q ? 4 : up === H || up === V ? 1 : 2;
}

function startsNumber(b: number): boolean {
  return (b >= 0x30 && b <= 0x39) || b === 0x2e || b === 0x2d || b === 0x2b;
}

class Args {
  /** The arguments read last ({@link nums}). */
  readonly p = [0, 0, 0, 0, 0, 0];

  constructor(
    readonly s: string,
    public i: number,
  ) {}
  /** Reads `n` numbers into {@link p}, from position `at` on; whether they are there. */
  nums(at: number, n: number): boolean {
    for (let k = at; k < at + n; k++) {
      const v = scanNumber(this.s, this.i);
      if (Number.isNaN(v)) return false;
      this.i = skipCommaWsp(this.s, SCAN.end);
      this.p[k] = v;
    }
    return true;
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

/** Parses path data into absolute segments. */
export function parsePath(d: string): Seg[] {
  const segs: Seg[] = [];
  const a = new Args(d, skipWsp(d, 0));
  const p = a.p;
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;
  // the last control point of the curve before (`curve`: C or Q, 0 for none)
  let curve = 0;
  let kx = 0;
  let ky = 0;
  // the command before, as written
  let prev = 0;
  for (;;) {
    a.i = skipWsp(d, a.i);
    if (a.i >= d.length) break;
    const ch = d.charCodeAt(a.i);
    let cmd: number;
    if (command(ch) !== 0) {
      a.i = skipWsp(d, a.i + 1);
      cmd = ch;
    } else if (startsNumber(ch)) {
      // (after a move, further points are lines)
      if (prev === M) cmd = L;
      else if (prev === (M | LOWER)) cmd = L | LOWER;
      else if (prev !== 0 && command(prev) !== Z) cmd = prev;
      else break;
    } else break;
    const up = command(cmd);
    if (prev === 0 && up !== M) break;
    const rel = cmd !== up;
    const ox = rel ? cx : 0;
    const oy = rel ? cy : 0;
    const before = curve;
    curve = 0;
    if (up === Z) {
      segs.push({ k: "Z" });
      cx = sx;
      cy = sy;
    } else if (up === A) {
      if (!a.nums(0, 3)) break;
      const large = a.flag();
      if (large === null) break;
      const sweep = a.flag();
      if (sweep === null) break;
      if (!a.nums(3, 2)) break;
      cx = ox + p[3]!;
      cy = oy + p[4]!;
      segs.push({ k: "A", rx: p[0]!, ry: p[1]!, rot: p[2]!, large, sweep, x: cx, y: cy });
    } else {
      // the control points and the end point; a smooth curve (S, T) leaves out the first:
      // the last control point of the curve before it, reflected
      const at = up === S || up === T ? 2 : 0;
      const end = at + arity(up);
      if (!a.nums(at, end - at)) break;
      for (let i = at; i < end; i++) p[i]! += up === V || i % 2 === 1 ? oy : ox;
      if (at > 0) {
        const smooth = before === (up === S ? C : Q);
        p[0] = smooth ? 2 * cx - kx : cx;
        p[1] = smooth ? 2 * cy - ky : cy;
      }
      if (up !== V) cx = p[end - (up === H ? 1 : 2)]!;
      if (up !== H) cy = p[end - 1]!;
      if (up === M) {
        sx = cx;
        sy = cy;
        segs.push({ k: "M", x: cx, y: cy });
      } else if (up === C || up === S) {
        curve = C;
        kx = p[2]!;
        ky = p[3]!;
        segs.push({ k: "C", x1: p[0]!, y1: p[1]!, x2: kx, y2: ky, x: cx, y: cy });
      } else if (up === Q || up === T) {
        curve = Q;
        kx = p[0]!;
        ky = p[1]!;
        segs.push({ k: "Q", x1: kx, y1: ky, x: cx, y: cy });
      } else {
        segs.push({ k: "L", x: cx, y: cy });
      }
    }
    prev = cmd;
  }
  return segs;
}
