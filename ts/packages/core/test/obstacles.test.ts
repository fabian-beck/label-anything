// Port of the unit tests of rust/crates/la-core/src/obstacles.rs.
import { describe, expect, it } from "vitest";
import { P, Rect, bboxOf } from "../src/geom/index.js";
import { Rings } from "../src/geom/polygon.js";
import { Shape } from "../src/geom/shape.js";
import { GridSpec, Sat } from "../src/grid/index.js";
import { MaskRaster } from "../src/grid/raster.js";
import { toIndex } from "../src/math.js";
import type { Prim } from "../src/model/index.js";
import { coveredLen, mayMeet, primDistRect, primOverlapsRect, rasterizePrim } from "../src/obstacles.js";
import { Pcg32 } from "../src/pcg.js";

/** Every sample of the segment, one by one. */
function coveredLenRef(g: GridSpec, sat: Sat, a: P, b: P): number {
  const len = a.dist(b);
  if (len <= 0) return 0;
  const n = Math.max(toIndex(Math.ceil(len / g.cell)), 1);
  let acc = 0;
  for (let k = 0; k < n; k++) {
    const t = (k + 0.5) / n;
    const u = (a.x + (b.x - a.x) * t - g.ox) / g.cell;
    const v = (a.y + (b.y - a.y) * t - g.oy) / g.cell;
    if (u >= 0 && v >= 0 && u < g.cols && v < g.rows) acc += sat.cell(toIndex(u), toIndex(v)) / 255;
  }
  return (acc * len) / n;
}

describe("obstacles", () => {
  // The coverage around a rectangle tells of every primitive that the exact tests find in it.
  it("may_meet_misses_no_primitive", () => {
    const rng = new Pcg32(11);
    const any = (lo: number, hi: number): number => lo + ((hi - lo) * rng.nextBelow(1 << 20)) / 1048576;
    let met = 0;
    let spared = 0;
    for (let k = 0; k < 1500; k++) {
      const grid = new GridSpec(-3, 2, any(1, 4), 40, 30);
      // from hairlines and dots to shapes of many cells, some beyond the grid
      const size = [0, 0.05, 0.4, 2, 15][k % 5]!;
      const c = new P(any(-20, 140), any(-20, 110));
      const points = (n: number, d: number): P[] =>
        Array.from({ length: n }, () => c.add(new P(any(-d, d), any(-d, d))));
      const cls = "a";
      let prim: Prim;
      switch (k % 7) {
        case 0:
          prim = { kind: "disc", cls, c, r: size };
          break;
        case 1:
          prim = { kind: "rect", cls, rect: Rect.fromCenter(c, size, 0.3) };
          break;
        case 2:
          prim = { kind: "polyline", cls, points: points(1 + (k % 4), 30), hw: size, closed: k % 2 === 0 };
          break;
        case 3:
        case 4: {
          const ring = points(3 + (k % 5), 0.1 + 2 * size);
          prim = { kind: "polygon", cls, rings: new Rings([ring]), evenOdd: k % 2 === 0, bbox: bboxOf(ring) };
          break;
        }
        case 5:
          prim = { kind: "shape", cls, shape: Shape.ellipse(c, 0.1 + 3 * size, 0.1 + size, any(0, 180)) };
          break;
        default:
          prim = { kind: "shape", cls, shape: Shape.rect(c, 0.1 + size, 0.2 + 2 * size, 0.3 * size, any(0, 90)) };
      }
      const mask = new MaskRaster(grid);
      rasterizePrim(mask, prim);
      const sat = mask.intoSat();
      for (let t = 0; t < 40; t++) {
        const at = c.add(new P(any(-30, 30), any(-30, 30)));
        const r = Rect.fromCenter(at, any(0.1, 12), any(0.1, 6));
        const hit = primOverlapsRect(prim, r) || primDistRect(prim, r) <= 0;
        if (mayMeet(grid, sat, r)) met += hit ? 1 : 0;
        else {
          if (hit) expect.fail(`${JSON.stringify(prim)} in ${JSON.stringify(r)}, cell ${grid.cell}`);
          spared++;
        }
      }
    }
    expect(met).toBeGreaterThan(5000);
    expect(spared).toBeGreaterThan(5000);
  });

  // Skipping the runs of samples in cells without coverage leaves the sum as it is, bit
  // for bit: on sparse and dense coverage, for segments along the axes and across, on the
  // grid, through its edges and off it.
  it("covered_len_sums_every_sample", () => {
    const grid = new GridSpec(-3, 2, 2.5, 60, 40);
    const rng = new Pcg32(5);
    for (const filled of [12, 300, 2400]) {
      const cov = new Uint8Array(60 * 40);
      for (let k = 0; k < filled; k++) {
        const at = rng.nextBelow(2400);
        cov[at] = 1 + rng.nextBelow(255);
      }
      const sat = Sat.fromCoverage(60, 40, cov);
      let hits = 0;
      for (let t = 0; t < 3000; t++) {
        const ax = rng.nextF64() * 230 - 40;
        const ay = rng.nextF64() * 170 - 30;
        let bx = rng.nextF64() * 230 - 40;
        let by = rng.nextF64() * 170 - 30;
        if (t % 4 === 0) bx = ax;
        if (t % 4 === 1) by = ay;
        const a = new P(ax, ay);
        const b = new P(bx, by);
        const want = coveredLenRef(grid, sat, a, b);
        expect(Object.is(coveredLen(grid, sat, a, b), want)).toBe(true);
        if (want > 0) hits++;
      }
      expect(hits).toBeGreaterThan(100);
      if (filled === 12) expect(hits).toBeLessThan(2900);
    }
  });
});
