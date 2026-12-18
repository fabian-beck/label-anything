// Port of the unit tests of rust/crates/la-core/src/obstacles.rs.
import { describe, expect, it } from "vitest";
import { P } from "../src/geom/index.js";
import { GridSpec, Sat } from "../src/grid/index.js";
import { toIndex } from "../src/math.js";
import { coveredLen } from "../src/obstacles.js";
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
