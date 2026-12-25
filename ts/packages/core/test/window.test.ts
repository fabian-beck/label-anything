// Port of rust/crates/la-core/tests/window.rs: windows (spec §2.3, ADR motion/windows).
// With `canvas.overscan` the canvas shows part of a larger drawing. Labels are placed as if
// the drawing went on beyond its edges, so a label near an edge keeps its place when the
// view moves it across.
import { describe, expect, it } from "vitest";
import type { Env } from "../src/env.js";
import { solveWith } from "../src/place.js";

/** No clock: the solve is deterministic. */
const NO_CLOCK: Env = {};

type Box = { x: number; y: number; w: number; h: number };
type Res = { stats: { placed: number }; placements: { id: string; placed: boolean; box?: Box }[] };
type Obj = Record<string, unknown>;

const solve = (p: Obj): Res => solveWith(p, NO_CLOCK) as unknown as Res;

/** Deterministic pseudo-random numbers in [0, 1). */
function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296;
}

/** Points of a map of 900 × 700 px, with labels of a fixed size (no font needed). */
function mapPoints(n: number): [string, number, number][] {
  const r = lcg(11);
  return Array.from({ length: n }, (_, i) => [`p${i}`, Math.round(r() * 900), Math.round(r() * 700)]);
}

const item = (id: string, x: number, y: number): Obj => ({
  id,
  anchor: { type: "point", x, y, mark: { shape: "circle", r: 3 } },
  label: { type: "text", text: id, width: 46, height: 14, padding: 0 },
});

const boxOf = (r: Res, id: string): Box | undefined => r.placements.find((p) => p.id === id)?.box;

describe("windows (canvas.overscan)", () => {
  // the same grids, the same candidates, no edge
  it("a window is the middle of a larger canvas, where labels may leave it", () => {
    const [w, h, m] = [400, 300, 48];
    const pts = mapPoints(160)
      .map(([id, x, y]) => [id, x - 250, y - 200] as [string, number, number])
      .filter(([, x, y]) => x >= -m && y >= -m && x <= w + m && y <= h + m);
    expect(pts.length).toBeGreaterThan(40);
    const road = (d: number) => ({
      vector: [{ class: "lines", width: 2, polylines: [[[-80 + d, 40 + d], [200 + d, 180 + d], [520 + d, 90 + d]]] }],
    });
    const window = solve({
      version: "1",
      canvas: { width: w, height: h, overscan: m },
      preset: "map",
      obstacles: road(0),
      items: pts.map(([id, x, y]) => item(id, x, y)),
    });
    const larger = solve({
      version: "1",
      canvas: { width: w + 2 * m, height: h + 2 * m, allow_outside: true },
      preset: "map",
      obstacles: road(m),
      items: pts.map(([id, x, y]) => item(id, x + m, y + m)),
    });
    expect(window.placements.length).toBe(larger.placements.length);
    let crossing = 0;
    window.placements.forEach((a, i) => {
      const b = larger.placements[i]!;
      expect(a.id).toBe(b.id);
      expect(a.placed, a.id).toBe(b.placed);
      if (!a.box || !b.box) return;
      expect(Math.abs(a.box.x + m - b.box.x), a.id).toBeLessThan(1e-6);
      expect(Math.abs(a.box.y + m - b.box.y), a.id).toBeLessThan(1e-6);
      const p = a.box;
      const inside = p.x >= 0 && p.y >= 0 && p.x + p.w <= w && p.y + p.h <= h;
      const outside = p.x >= w || p.y >= h || p.x + p.w <= 0 || p.y + p.h <= 0;
      if (!inside && !outside) crossing++;
    });
    expect(crossing).toBeGreaterThanOrEqual(3);
  });

  /** One frame of a view that pans to the right by `pan` px: `r` comes to the right edge and leaves the canvas. */
  const frame = (pan: number, canvas: Obj, warm?: Res): Res =>
    solve({
      version: "1",
      canvas,
      items: [item("r", 130 + pan, 50), item("a", 60 + pan, 30), item("b", 40 + pan, 75)],
      ...(warm ? { warm_start: warm } : {}),
    });

  it("a label keeps its place while the view moves it across the edge", () => {
    const window = { width: 160, height: 100, overscan: 60 };
    const first = frame(0, window);
    const b0 = boxOf(first, "r")!;
    const offset = b0.x - 130;
    let prev = first;
    // 5 px inside the edge, on it, 20 and 50 px beyond it
    for (const pan of [25, 30, 50, 80]) {
      const r = frame(pan, window, prev);
      const b = boxOf(r, "r")!;
      expect(b, `pan ${pan}`).toBeDefined();
      expect(Math.abs(b.x - (130 + pan + offset)), `pan ${pan}`).toBeLessThan(1e-9);
      expect(b.y, `pan ${pan}`).toBe(b0.y);
      prev = r;
    }
    // the same view without the overscan: the canvas edge pushes the label aside
    const contained = { width: 160, height: 100 };
    const c0 = frame(0, contained);
    expect(boxOf(c0, "r")).toEqual(b0);
    const c1 = frame(25, contained, c0);
    expect(Math.abs(boxOf(c1, "r")!.x - (155 + offset))).toBeGreaterThan(1);
  });

  /** The solution of one item `a` with a label of 60 × 14 px, and its label's box. */
  const alone = (canvas: Obj, anchor: Obj, warm?: Obj): [Res, Box] => {
    const label = { type: "text", text: "Area", width: 60, height: 14, padding: 0 };
    const r = solve({ version: "1", canvas, items: [{ id: "a", anchor, label }], ...(warm ? { warm_start: warm } : {}) });
    return [r, boxOf(r, "a")!];
  };
  const liesIn = (b: Box, [x0, y0, x1, y1]: number[]): boolean =>
    b.x >= x0! - 1e-9 && b.y >= y0! - 1e-9 && b.x + b.w <= x1! + 1e-9 && b.y + b.h <= y1! + 1e-9;

  // only when the window cuts the middle, or it lies beyond the overscan, and the rest of
  // the area has room in view, the label goes there
  it("the label of an area comes into a window with the area's middle", () => {
    const outline = [
      [40, 30],
      [330, 20],
      [360, 120],
      [250, 190],
      [70, 160],
    ];
    const at = (dx: number, dy: number): Box => {
      const polygon = outline.map(([x, y]) => [x! + dx, y! + dy]);
      return alone({ width: 200, height: 150, overscan: 40 }, { type: "area", polygon })[1];
    };
    const home = at(-100, 0);
    // moved a little, out of view, far beyond the overscan
    for (const [dx, dy] of [
      [-150, -40],
      [-320, 10],
      [500, 300],
    ]) {
      const b = at(dx!, dy!);
      expect(Math.abs(b.x - dx! - home.x - 100), `moved by (${dx}, ${dy})`).toBeLessThan(1e-6);
      expect(Math.abs(b.y - dy! - home.y), `moved by (${dx}, ${dy})`).toBeLessThan(1e-6);
    }
    for (const dx of [0, -275]) expect(liesIn(at(dx, 0), [0, 0, 200, 150]), `moved by ${dx}`).toBe(true);
  });

  /** An outline with bays and capes around (`cx`, `cy`), `n` vertices. */
  const coast = (cx: number, cy: number, rx: number, ry: number, n: number): [number, number][] =>
    Array.from({ length: n }, (_, i) => {
      const a = (i / n) * 2 * Math.PI;
      const w = 1.0 + 0.2 * Math.sin(5.0 * a) + 0.08 * Math.sin(11.0 * a + 1.0);
      return [Math.round(cx + rx * w * Math.cos(a)), Math.round(cy + ry * w * Math.sin(a))];
    });

  // however large it is and wherever its middle lies (spec §6.5, §6.5a)
  it.each([
    ["a window", { overscan: 48 }, [0, 0, 400, 300]],
    ["a canvas", { padding: 4 }, [4, 4, 396, 296]],
    ["a region", { region: [50, 20, 300, 200] }, [54, 24, 346, 216]],
  ])("an area or a line that runs out of %s is labeled in view", (_, bounds, view) => {
    const canvas = { width: 400, height: 300, ...bounds };
    for (const [zoom, cx, cy] of [
      [3, -200, 160],
      [12, -900, 400],
      [40, 3000, -1500],
      [1e6, 5e7, -3e7],
    ]) {
      const area = { type: "area", polygon: coast(cx!, cy!, 150 * zoom!, 90 * zoom!, 48) };
      expect(liesIn(alone(canvas, area)[1], view), `area at zoom ${zoom}`).toBe(true);
      const line = { type: "line", points: [[-400 * zoom!, 90], [120, 90], [300, 130 + zoom!]] };
      expect(liesIn(alone(canvas, line)[1], view), `line at zoom ${zoom}`).toBe(true);
    }
  });

  // also when the labels are pinned (spec §6.7)
  it("a name that a pan carried out of sight comes back in view", () => {
    const window = { width: 400, height: 300, overscan: 100 };
    const canvas = [0, 0, 400, 300];
    const street = (x: number): Obj => ({ type: "line", points: [[x, 100], [x + 900, 100]] });
    const country = (x: number): Obj => ({ type: "area", polygon: [[x, 40], [x + 900, 40], [x + 900, 160], [x, 160]] });
    for (const anchor of [street, country]) {
      const [first, home] = alone(window, anchor(-250));
      expect(liesIn(home, canvas)).toBe(true);
      for (const pin of [true, "yield", false]) {
        const warm = { placements: first.placements, pin };
        // still in view: with the map; carried out of it: back again
        expect(Math.abs(alone(window, anchor(-260), warm)[1].x - home.x + 10), `pin ${pin}`).toBeLessThan(1e-6);
        expect(liesIn(alone(window, anchor(-790), warm)[1], canvas), `pin ${pin}`).toBe(true);
      }
    }
  });
});
