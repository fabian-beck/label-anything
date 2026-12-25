/**
 * Conformance runner for the `place` cases of `conformance/` (format:
 * `conformance/README.md`); port of `rust/crates/label-anything/tests/conformance.rs`,
 * with the same independent re-checks of the hard guarantees the runner can verify on
 * its own (label overlaps, leader crossings, canvas bounds).
 *
 * ```text
 * node ts/packages/core/dist/conformance/run.js conformance     # npm run conformance
 * ```
 *
 * Node only (reads the case files); not part of the package's main entry.
 *
 * @module
 */

import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { LabelProblem, LabelResult } from "../api.js";
import { asF64, asU64, errorMessage, get, isObject, jsonEq } from "../json.js";
import { defaultOf } from "../options.js";
import { place } from "../place.js";

type Json = Record<string, unknown>;

/** RFC 6901 pointer lookup. */
function pointer(v: unknown, p: string): unknown {
  let cur = v;
  for (const part of p.split("/").slice(1)) {
    const k = part.replace(/~1/g, "/").replace(/~0/g, "~");
    if (Array.isArray(cur)) cur = cur[Number(k)];
    else if (isObject(cur)) cur = cur[k];
    else return undefined;
    if (cur === undefined) return undefined;
  }
  return cur;
}
/** serde_json's `Display` of a value. */
const show = (v: unknown): string => (v === undefined ? "null" : JSON.stringify(v));

function placementOf(r: LabelResult, id: string): Json | undefined {
  return (r.placements as unknown[]).find((p) => get(p, "id") === id) as Json | undefined;
}

function px(v: unknown, em: number): number {
  if (typeof v === "number") return v;
  if (typeof v === "string") {
    const s = v.trim();
    let num = s;
    let mul = 1;
    if (s.endsWith("px")) num = s.slice(0, -2);
    else if (s.endsWith("pt")) {
      num = s.slice(0, -2);
      mul = 4 / 3;
    } else if (s.endsWith("em")) {
      num = s.slice(0, -2);
      mul = em;
    }
    const x = /^[+-]?([0-9]+\.?[0-9]*|\.[0-9]+)([eE][+-]?[0-9]+)?$/.test(num) ? Number(num) : 0;
    return x * mul;
  }
  return 0;
}

interface BoxR {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

function boxOf(p: Json): BoxR | null {
  const b = get(p, "box");
  const x = asF64(get(b, "x"));
  const y = asF64(get(b, "y"));
  const w = asF64(get(b, "w"));
  const h = asF64(get(b, "h"));
  if (x === null || y === null || w === null || h === null) return null;
  return { x0: x, y0: y, x1: x + w, y1: y + h };
}

type Pt = [number, number];

/** The rotation of a placed label (degrees; 0: not turned). */
function rotationOf(p: Json): number {
  return asF64(get(p, "rotation")) ?? 0;
}

/** The corners of a placed label: its box, turned by its rotation about its center. */
function cornersOf(p: Json): Pt[] | null {
  const b = boxOf(p);
  if (b === null) return null;
  const cx = (b.x0 + b.x1) / 2;
  const cy = (b.y0 + b.y1) / 2;
  const a = (rotationOf(p) * Math.PI) / 180;
  const s = Math.sin(a);
  const c = Math.cos(a);
  const t = (x: number, y: number): Pt => [cx + (x - cx) * c - (y - cy) * s, cy + (x - cx) * s + (y - cy) * c];
  return [t(b.x0, b.y0), t(b.x1, b.y0), t(b.x1, b.y1), t(b.x0, b.y1)];
}

/** The bounding box of a placed label (of its turned box). */
function boundsOf(p: Json): BoxR | null {
  if (rotationOf(p) === 0) return boxOf(p);
  const q = cornersOf(p);
  if (q === null) return null;
  return {
    x0: Math.min(...q.map((v) => v[0])),
    y0: Math.min(...q.map((v) => v[1])),
    x1: Math.max(...q.map((v) => v[0])),
    y1: Math.max(...q.map((v) => v[1])),
  };
}

/**
 * Whether two convex quadrilaterals overlap by more than `e` along every separating axis
 * of their sides.
 */
function quadsOverlap(a: Pt[], b: Pt[], e: number): boolean {
  for (const q of [a, b]) {
    for (let i = 0; i < 4; i++) {
      const p0 = q[i]!;
      const p1 = q[(i + 1) % 4]!;
      const nx = p1[1] - p0[1];
      const ny = p0[0] - p1[0];
      const len = Math.sqrt(nx * nx + ny * ny);
      if (len === 0) continue;
      const span = (r: Pt[]): [number, number] => {
        const d = r.map((v) => (v[0] * nx + v[1] * ny) / len);
        return [Math.min(...d), Math.max(...d)];
      };
      const [a0, a1] = span(a);
      const [b0, b1] = span(b);
      if (a1 - b0 <= e || b1 - a0 <= e) return false;
    }
  }
  return true;
}

function segCross(a: Pt, b: Pt, c: Pt, d: Pt): boolean {
  const o = (p: Pt, q: Pt, r: Pt): number => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const d1 = o(c, d, a);
  const d2 = o(c, d, b);
  const d3 = o(a, b, c);
  const d4 = o(a, b, d);
  return ((d1 > 1e-9 && d2 < -1e-9) || (d1 < -1e-9 && d2 > 1e-9)) && ((d3 > 1e-9 && d4 < -1e-9) || (d3 < -1e-9 && d4 > 1e-9));
}

/**
 * The leader has an underline (baseline port) that starts at the leader's end, on a side
 * edge of the box, runs horizontally inside the box below its vertical middle.
 */
function underlineAtPort(p: Json): boolean {
  const l = get(p, "leader");
  const pts = get(l, "points");
  const u = get(l, "underline");
  if (!Array.isArray(pts) || !Array.isArray(u) || pts.length === 0 || u.length < 2) return false;
  const xy = (q: unknown): Pt | null =>
    Array.isArray(q) && typeof q[0] === "number" && typeof q[1] === "number" ? [q[0], q[1]] : null;
  const end = xy(pts[pts.length - 1]);
  const a = xy(u[0]);
  const b = xy(u[1]);
  if (end === null || a === null || b === null) return false;
  const bx = get(p, "box");
  const num = (k: string): number => {
    const v = get(bx, k);
    return typeof v === "number" ? v : NaN;
  };
  const [x, y, w, h] = [num("x"), num("y"), num("w"), num("h")];
  const near = (s: number, t: number): boolean => Math.abs(s - t) <= 1e-6;
  return (
    near(end[0], a[0]) &&
    near(end[1], a[1]) &&
    near(a[1], b[1]) &&
    (near(a[0], x) || near(a[0], x + w)) &&
    a[1] > y + h * 0.5 &&
    a[1] < y + h &&
    b[0] >= x - 1e-6 &&
    b[0] <= x + w + 1e-6
  );
}

/** The leaders of placement `p`: its `leader` and its `leaders`. */
function leadersOf(p: Json): unknown[] {
  const ls: unknown[] = [];
  const l = get(p, "leader");
  if (l !== undefined && l !== null) ls.push(l);
  const many = get(p, "leaders");
  if (Array.isArray(many)) ls.push(...many);
  return ls;
}

/**
 * The gap between the leader of placement `p` and its mark: `gap` px from the leader's start
 * toward the item's reference point.
 */
function wayBack(p: Json, gap: number): [Pt, Pt][] {
  const s = pointer(p, "/leader/points/0") as Pt | undefined;
  const a = pointer(p, "/anchor") as Pt | undefined;
  if (s === undefined || a === undefined) return [];
  const d = Math.hypot(a[0] - s[0], a[1] - s[1]);
  return d > 1e-9 ? [[s, [s[0] + ((a[0] - s[0]) * gap) / d, s[1] + ((a[1] - s[1]) * gap) / d]]] : [];
}

function leaderSegments(p: Json): [Pt, Pt][] {
  const out: [Pt, Pt][] = [];
  for (const l of leadersOf(p)) {
    const pts: Pt[] = [];
    const raw = get(l, "points");
    if (Array.isArray(raw)) {
      for (const q of raw) {
        if (Array.isArray(q) && typeof q[0] === "number" && typeof q[1] === "number") pts.push([q[0], q[1]]);
      }
    }
    for (let i = 0; i + 1 < pts.length; i++) out.push([pts[i]!, pts[i + 1]!]);
  }
  return out;
}

/** The number of points of every leader of placement `p`. */
function leaderPointCounts(p: Json): number[] {
  return leadersOf(p).map((l) => {
    const raw = get(l, "points");
    return Array.isArray(raw) ? raw.length : 0;
  });
}

/** Check one case; returns the list of failed expectations. */
export function checkPlace(problem: unknown, exp: unknown): string[] {
  const f: string[] = [];
  let r: LabelResult;
  try {
    r = place(problem as LabelProblem);
  } catch (e) {
    return [`place failed: ${errorMessage(e)}`];
  }
  const st = r.stats as unknown as Json;
  const placements = (r.placements as unknown[]).filter(isObject);
  const placed = placements.filter((p) => p.placed === true);
  const num = (key: string, actual: unknown): void => {
    const e = get(exp, key);
    if (e !== undefined && !jsonEq(e, actual)) f.push(`${key}: expected ${show(e)}, got ${show(actual)}`);
  };
  num("hard_violations", st.hard_violations);
  num("leader_crossings", st.leader_crossings);
  num("priority_inversions", st.priority_inversions);
  num("placed", st.placed);
  const nPlaced = placed.length;
  const pmin = asU64(get(exp, "placed_min"));
  if (pmin !== null && nPlaced < pmin) f.push(`placed_min: ${nPlaced} < ${pmin}`);
  const pmax = asU64(get(exp, "placed_max"));
  if (pmax !== null && nPlaced > pmax) f.push(`placed_max: ${nPlaced} > ${pmax}`);
  for (const [key, want] of [
    ["placed_ids", true],
    ["unplaced_ids", false],
  ] as const) {
    const ids = get(exp, key);
    for (const idv of Array.isArray(ids) ? ids : []) {
      const id = typeof idv === "string" ? idv : "";
      const p = placementOf(r, id);
      if (p === undefined) f.push(`${key}: no placement for ${id}`);
      else if ((p.placed === true) !== want) f.push(`${key}: ${id} has placed = ${!want}`);
    }
  }
  for (const [key, field] of [
    ["reasons", "reason"],
    ["blocking", "blocking"],
    ["anchor_side", "anchor_side"],
    ["model", "model"],
  ] as const) {
    const m = get(exp, key);
    if (!isObject(m)) continue;
    for (const id of Object.keys(m)) {
      const want = m[id];
      const p = placementOf(r, id);
      const got = p !== undefined && p[field] !== undefined ? p[field] : null;
      if (!jsonEq(got, want)) f.push(`${key}.${id}: expected ${show(want)}, got ${show(got)}`);
    }
  }
  const oo = get(exp, "omission_order");
  if (oo !== undefined && !jsonEq(st.omission_order, oo)) {
    f.push(`omission_order: expected ${show(oo)}, got ${show(st.omission_order)}`);
  }
  const dot = get(exp, "dot");
  if (isObject(dot)) {
    for (const id of Object.keys(dot)) {
      const got = get(placementOf(r, id), "dot") === true;
      if (got !== dot[id]) f.push(`dot.${id}: expected ${show(dot[id])}, got ${got}`);
    }
  }
  const hl = get(exp, "has_leader");
  if (isObject(hl)) {
    for (const id of Object.keys(hl)) {
      const p = placementOf(r, id);
      const got = p !== undefined ? leaderSegments(p).length > 0 : false;
      if (got !== hl[id]) f.push(`has_leader.${id}: expected ${show(hl[id])}, got ${got}`);
    }
  }
  const rot = get(exp, "rotation");
  if (isObject(rot)) {
    for (const id of Object.keys(rot)) {
      const p = placementOf(r, id);
      const got = p !== undefined ? rotationOf(p) : null;
      const want = asF64(rot[id]) ?? NaN;
      if (got === null || !(Math.abs(got - want) <= 0.01)) f.push(`rotation.${id}: expected ${want}, got ${show(got)}`);
    }
  }
  const base = get(exp, "baseline");
  if (isObject(base)) {
    for (const id of Object.keys(base)) {
      const p = placementOf(r, id);
      const offsets = get(get(p, "text"), "baseline_offsets");
      const first = Array.isArray(offsets) ? asF64(offsets[0]) : null;
      const got = (asF64(get(get(p, "box"), "y")) ?? NaN) + (first ?? NaN);
      const want = asF64(base[id]) ?? NaN;
      if (!(Math.abs(got - want) <= 0.01)) f.push(`baseline.${id}: expected ${want}, got ${got}`);
    }
  }
  const sb = get(exp, "stub");
  if (isObject(sb)) {
    for (const id of Object.keys(sb)) {
      const p = placementOf(r, id);
      const got = p !== undefined && isObject(p.leader) && p.leader.stub === true;
      if (got !== sb[id]) f.push(`stub.${id}: expected ${show(sb[id])}, got ${got}`);
    }
  }
  const mb = get(exp, "max_bends");
  if (typeof mb === "number") {
    for (const p of r.placements as unknown[]) {
      for (const n of leaderPointCounts(p as Json)) {
        if (n > mb + 2) f.push(`max_bends: a leader of ${show(get(p, "id"))} bends ${n - 2} times`);
      }
    }
  }
  const ul = get(exp, "underline");
  if (isObject(ul)) {
    for (const id of Object.keys(ul)) {
      const p = placementOf(r, id);
      const got = p !== undefined && underlineAtPort(p);
      if (got !== ul[id]) f.push(`underline.${id}: expected ${show(ul[id])}, got ${got}`);
    }
  }
  const warnings = get(exp, "warnings");
  if (warnings !== undefined) {
    const got = (r.warnings as unknown[]).map((w) => ({ pointer: get(w, "pointer"), code: get(w, "code") }));
    if (!jsonEq(got, warnings)) f.push(`warnings: expected ${show(warnings)}, got ${show(got)}`);
  }
  const tl = get(exp, "text_lines");
  if (isObject(tl)) {
    for (const id of Object.keys(tl)) {
      const p = placementOf(r, id);
      const lines = get(get(p, "text"), "lines");
      const got = lines !== undefined ? lines : null;
      if (!jsonEq(got, tl[id])) f.push(`text_lines.${id}: expected ${show(tl[id])}, got ${show(got)}`);
    }
  }
  const ta = get(exp, "text_align");
  if (isObject(ta)) {
    // every line starts where the alignment puts it (spec §5.1): centered in the box, or
    // flush with the text block's left (`start`) or right (`end`) edge
    for (const id of Object.keys(ta)) {
      const p = placementOf(r, id);
      const t = get(p, "text");
      const want = ta[id];
      if (get(t, "align") !== want) {
        f.push(`text_align.${id}: expected ${show(want)}, got ${show(get(t, "align") ?? null)}`);
        continue;
      }
      const nums = (v: unknown): number[] => (Array.isArray(v) ? v.map((x) => asF64(x) ?? NaN) : []);
      const w = asF64(get(get(p, "box"), "w")) ?? NaN;
      const pad = asF64(get(t, "x_offset")) ?? NaN;
      const xs = nums(get(t, "x_offsets"));
      const ws = nums(get(t, "line_widths"));
      if (xs.length !== ws.length || xs.length === 0) f.push(`text_align.${id}: ${xs.length} x_offsets for ${ws.length} lines`);
      for (let k = 0; k < xs.length && k < ws.length; k++) {
        const x = xs[k]!;
        const lw = ws[k]!;
        const off = want === "start" ? x - pad : want === "end" ? x + lw - (w - pad) : x + lw / 2 - w / 2;
        if (!(Math.abs(off) <= 1e-6)) f.push(`text_align.${id}: line ${k} is ${off} px off`);
      }
    }
  }
  const fo = get(exp, "font");
  if (isObject(fo)) {
    for (const id of Object.keys(fo)) {
      const want = fo[id];
      const p = placementOf(r, id);
      const size = asF64(get(want, "size"));
      if (size !== null) {
        const got = asF64(get(get(p, "text"), "font_size")) ?? NaN;
        if (Math.abs(got - size) > 1e-6 || got !== got) f.push(`font.${id}.size: expected ${size}, got ${got}`);
      }
      for (const key of ["weight", "family", "style"]) {
        const w = get(want, key);
        const got = get(get(p, "text"), `font_${key}`);
        if (w !== undefined && !jsonEq(got ?? null, w)) f.push(`font.${id}.${key}: expected ${show(w)}, got ${show(got)}`);
      }
      const c = get(want, "class");
      if (c !== undefined) {
        const got = get(get(p, "priority"), "font_class");
        if (!jsonEq(got !== undefined ? got : null, c)) f.push(`font.${id}.class: expected ${show(c)}, got ${show(got)}`);
      }
    }
  }
  const bx = get(exp, "box");
  if (isObject(bx)) {
    for (const id of Object.keys(bx)) {
      const want = bx[id];
      const tol = asF64(get(want, "tol")) ?? 0.01;
      const got = get(placementOf(r, id), "box");
      for (const k of ["x", "y", "w", "h"]) {
        const a = asF64(get(got, k)) ?? NaN;
        const b = asF64(get(want, k)) ?? NaN;
        if (Math.abs(a - b) > tol || a !== a || b !== b) f.push(`box.${id}.${k}: expected ${b} ± ${tol}, got ${a}`);
      }
    }
  }
  // independent re-check: no two placed rectangular labels overlap (turned labels: as their
  // turned boxes)
  const boxes: [string, BoxR][] = [];
  const quads: (Pt[] | null)[] = [];
  for (const p of placed) {
    const id = p.id;
    const b = boundsOf(p);
    if (typeof id === "string" && b !== null) {
      boxes.push([id, b]);
      quads.push(rotationOf(p) !== 0 ? cornersOf(p) : null);
    }
  }
  const quad = (k: number): Pt[] => {
    const b = boxes[k]![1];
    return quads[k] ?? [
      [b.x0, b.y0],
      [b.x1, b.y0],
      [b.x1, b.y1],
      [b.x0, b.y1],
    ];
  };
  const ll = pointer(problem, "/avoid/label/labels");
  const labelsHard = ll === undefined ? true : ll === "hard";
  if (labelsHard) {
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i]![1];
        const b = boxes[j]![1];
        const e = 1e-6;
        const turned = quads[i] !== null || quads[j] !== null;
        if (
          a.x0 < b.x1 - e &&
          b.x0 < a.x1 - e &&
          a.y0 < b.y1 - e &&
          b.y0 < a.y1 - e &&
          (!turned || quadsOverlap(quad(i), quad(j), e))
        ) {
          f.push(`labels ${boxes[i]![0]} and ${boxes[j]![0]} overlap`);
        }
      }
    }
  }
  // independent re-check: no two leaders cross, and none passes between another and its
  // mark (when crossings are hard, the default)
  const le = pointer(problem, "/avoid/leader/leaders");
  const leadersHard = le === undefined ? true : le === "hard";
  const em = asF64(pointer(problem, "/defaults/font/size")) ?? 12;
  if (leadersHard) {
    const gap = pointer(problem, "/leaders/anchor_gap");
    const segs = placed.map(leaderSegments);
    const back = placed.map((p) => wayBack(p, gap === undefined ? 1.5 : px(gap, em)));
    const cuts = (s: [Pt, Pt][], t: [Pt, Pt][]) => s.some(([a, b]) => t.some(([c, d]) => segCross(a, b, c, d)));
    for (let i = 0; i < segs.length; i++) {
      for (let j = i + 1; j < segs.length; j++) {
        if (cuts(segs[i]!, segs[j]!) || cuts(segs[i]!, back[j]!) || cuts(segs[j]!, back[i]!)) {
          f.push(`leaders of ${show(placed[i]!.id)} and ${show(placed[j]!.id)} cross`);
        }
      }
    }
  }
  if (get(exp, "inside_canvas") === true) {
    const c = get(problem, "canvas");
    if (c !== undefined) {
      const pv = get(c, "padding");
      const pad = pv !== undefined ? px(pv, em) : 0;
      const w = asF64(get(c, "width")) ?? 0;
      const h = asF64(get(c, "height")) ?? 0;
      for (const [id, b] of boxes) {
        const e = 1e-6;
        if (b.x0 < pad - e || b.y0 < pad - e || b.x1 > w - pad + e || b.y1 > h - pad + e) {
          f.push(`inside_canvas: ${id} at [${b.x0}, ${b.y0}, ${b.x1}, ${b.y1}]`);
        }
      }
    }
  }
  if (get(exp, "prefix") === true) {
    const ranked: [number, boolean][] = [];
    for (const p of placements) {
      if (p.reason === "grouped" || p.reason === "keep_with") continue;
      const rank = asU64(get(p.priority, "rank"));
      if (rank !== null) ranked.push([rank, p.placed === true]);
    }
    ranked.sort((a, b) => a[0] - b[0] || Number(a[1]) - Number(b[1]));
    const cut = ranked.findIndex((x) => !x[1]);
    if (cut >= 0 && ranked.slice(cut).some((x) => x[1])) {
      f.push("prefix: a placed item follows an omitted one in priority order");
    }
  }
  const gap = asF64(get(exp, "touch_gap_max"));
  if (gap !== null) {
    // point anchors with circle marks: adjacent labels touch the mark inflated by offset
    const ov = pointer(problem, "/placement/offset");
    const offset = ov !== undefined ? px(ov, em) : px(defaultOf("placement.offset", "rust"), em);
    const items = get(problem, "items");
    for (const it of Array.isArray(items) ? items : []) {
      const id = typeof get(it, "id") === "string" ? (get(it, "id") as string) : "";
      const p = placementOf(r, id);
      // (a label with a stub stands farther out)
      if (p === undefined || p.model !== "adjacent" || (isObject(p.leader) && p.leader.stub === true)) continue;
      const b = boxOf(p);
      if (b === null) continue;
      const anchor = get(it, "anchor");
      const ax = asF64(get(anchor, "x")) ?? 0;
      const ay = asF64(get(anchor, "y")) ?? 0;
      let mark = get(anchor, "mark");
      if (mark === undefined) {
        const dm = pointer(problem, "/defaults/mark");
        mark = dm !== undefined ? dm : defaultOf("defaults.mark", "rust");
      }
      if (get(mark, "shape") !== "circle") continue;
      const rr = asF64(get(mark, "r")) ?? 0;
      const dx = Math.max(Math.max(b.x0 - ax, ax - b.x1), 0);
      const dy = Math.max(Math.max(b.y0 - ay, ay - b.y1), 0);
      const d = Math.sqrt(dx * dx + dy * dy) - rr - offset;
      if (d > gap + 1e-9 || d < -1e-6) f.push(`touch_gap_max: ${id} gap ${d}`);
    }
  }
  if (get(exp, "own_nearest") === true) {
    // circle marks: no other item's mark is nearer to a label without a distant leader
    // (adjacent or slider, with or without a stub) than its own mark, unless the label hides
    // it entirely (the mark of a less important item under the label)
    const dm = pointer(problem, "/defaults/mark");
    const defaultMark = dm !== undefined ? dm : defaultOf("defaults.mark", "rust");
    const circles: [string, number, number, number][] = [];
    const items = get(problem, "items");
    for (const it of Array.isArray(items) ? items : []) {
      const anchor = get(it, "anchor");
      const mark = get(anchor, "mark") ?? defaultMark;
      if (get(mark, "shape") !== "circle") continue;
      const id = typeof get(it, "id") === "string" ? (get(it, "id") as string) : "";
      circles.push([id, asF64(get(anchor, "x")) ?? 0, asF64(get(anchor, "y")) ?? 0, asF64(get(mark, "r")) ?? 0]);
    }
    for (const [id, ax, ay, ar] of circles) {
      const p = placementOf(r, id);
      if (p === undefined || (p.model !== "adjacent" && p.model !== "slider")) continue;
      if (p.leader !== null && p.leader !== undefined && !(isObject(p.leader) && p.leader.stub === true)) continue;
      const b = boxOf(p);
      if (b === null) continue;
      const dist = (x: number, y: number, rr: number): number => {
        const dx = Math.max(Math.max(b.x0 - x, x - b.x1), 0);
        const dy = Math.max(Math.max(b.y0 - y, y - b.y1), 0);
        return Math.sqrt(dx * dx + dy * dy) - rr;
      };
      const own = dist(ax, ay, ar);
      for (const [jd, x, y, rr] of circles) {
        const hidden = x - rr >= b.x0 && x + rr <= b.x1 && y - rr >= b.y0 && y + rr <= b.y1;
        const d = dist(x, y, rr);
        if (jd !== id && !hidden && d < own - 1e-6) {
          f.push(`own_nearest: ${id} is ${d} from ${jd}, ${own} from its mark`);
        }
      }
    }
  }
  if (get(exp, "deterministic") === true) {
    const r2 = place(problem as LabelProblem);
    if (!jsonEq(r.placements, r2.placements)) f.push("deterministic: two runs differ");
  }
  return f;
}

/** A `place` case file: its name, problem and expectations. */
export interface PlaceCase {
  name: string;
  problem: unknown;
  expect: unknown;
}

/** All `place` cases of a conformance directory, sorted by file name. */
export function loadPlaceCases(conformanceDir: string): PlaceCase[] {
  const dir = join(conformanceDir, "place");
  const out: PlaceCase[] = [];
  for (const f of readdirSync(dir)
    .filter((x) => x.endsWith(".json"))
    .sort()) {
    const c = JSON.parse(readFileSync(join(dir, f), "utf8")) as Json;
    if (c.kind !== "place") throw new Error(`${f}: kind is not "place"`);
    let problem = c.problem;
    if (problem === undefined) {
      if (typeof c.problem_file !== "string") throw new Error(`${f}: no problem`);
      problem = JSON.parse(readFileSync(join(dir, c.problem_file), "utf8"));
    }
    out.push({ name: f.replace(/\.json$/, ""), problem, expect: c.expect });
  }
  return out;
}

/** Run all `place` cases; returns the failures as `name: messages`. */
export function runPlaceCases(conformanceDir: string): { total: number; failures: string[] } {
  const cases = loadPlaceCases(conformanceDir);
  const failures: string[] = [];
  for (const c of cases) {
    const fails = checkPlace(c.problem, c.expect);
    if (fails.length > 0) failures.push(`${c.name}: ${fails.join("; ")}`);
  }
  return { total: cases.length, failures };
}

function main(): void {
  const dir = process.argv[2] ?? "conformance";
  const { total, failures } = runPlaceCases(dir);
  for (const f of failures) console.error(f);
  console.log(`${total - failures.length} of ${total} place cases passed`);
  process.exitCode = failures.length === 0 && total >= 20 ? 0 : 1;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) main();
