// Port of rust/crates/la-core/tests/local_search.rs: the local search (ADR solver/search)
// never loses a more important label, ignores the seed and stays within its step cap.
import { describe, expect, it } from "vitest";
import type { Env } from "../src/env.js";
import { solveWith } from "../src/place.js";

/** No clock: the solve is deterministic. */
const NO_CLOCK: Env = {};

type Res = { stats: Record<string, number>; placements: { placed: boolean }[] };

/** A cluster of `n` points on a spiral around the middle of a small canvas. */
function cluster(n: number, solver: object): Record<string, unknown> {
  let [x, y] = [1, 0];
  const items = Array.from({ length: n }, (_, k) => {
    // (a turn by about 137.5° each: no trigonometric function needed)
    [x, y] = [-0.7374 * x - 0.6755 * y, 0.6755 * x - 0.7374 * y];
    const r = 9 * Math.sqrt(k + 0.5);
    return {
      id: `i${k}`,
      anchor: { type: "point", x: 150 + r * x, y: 110 + r * y },
      priority: n - k,
      label: { type: "text", text: `i${k}`, width: 38, height: 10, padding: 0 },
    };
  });
  return { version: "1", canvas: { width: 300, height: 220 }, items, solver };
}

const solve = (n: number, solver: object) => solveWith(cluster(n, solver), NO_CLOCK) as unknown as Res;

describe("local search", () => {
  it("never loses a more important label", () => {
    let gained = 0;
    for (const n of [12, 20, 28, 36, 44]) {
      const greedy = solve(n, { strategy: "greedy" });
      const local = solve(n, { strategy: "local" });
      expect(local.stats.hard_violations).toBe(0);
      expect(local.stats.priority_inversions).toBe(0);
      // the items are in the order of their importance: the first difference is a gain
      const a = greedy.placements.map((p) => p.placed);
      const b = local.placements.map((p) => p.placed);
      const k = a.findIndex((v, i) => v !== b[i]);
      if (k >= 0) expect(b[k], `n ${n}: item ${k}`).toBe(true);
      const count = (v: boolean[]) => v.filter(Boolean).length;
      expect(count(b), `n ${n}`).toBeGreaterThanOrEqual(count(a));
      gained += count(b) - count(a);
    }
    expect(gained).toBeGreaterThan(0);
  });

  it("places more important items first with a label limit", () => {
    let gained = 0;
    for (const n of [20, 28, 36, 44]) {
      const most = solve(n, { strategy: "local" }).stats.placed - 4;
      const [a, b] = ["greedy", "local"].map((strategy) => {
        const p = { ...cluster(n, { strategy }), priority: { budget: { max_labels: most } } };
        const r = solveWith(p, NO_CLOCK) as unknown as Res;
        expect(r.stats.priority_inversions).toBe(0);
        if (strategy === "local") expect(r.stats.placed).toBe(most);
        return r.placements.map((q) => q.placed);
      }) as [boolean[], boolean[]];
      const k = a.findIndex((v, i) => v !== b[i]);
      if (k >= 0) expect(b[k], `n ${n}: item ${k}`).toBe(true);
      if (k >= 0) gained++;
    }
    expect(gained).toBeGreaterThan(1);
  });

  it("is deterministic and ignores the seed", () => {
    expect(solve(36, { strategy: "local", seed: 7 }).placements).toEqual(solve(36, { strategy: "local" }).placements);
  });

  it("stays within its step cap", () => {
    for (const cap of [0, 1, 500, 5000]) {
      const r = solve(44, { strategy: "local", max_iterations: cap });
      expect(r.stats.iterations).toBeLessThanOrEqual(cap);
      expect(r.stats.hard_violations).toBe(0);
      expect(r.stats.priority_inversions).toBe(0);
    }
  });
});
