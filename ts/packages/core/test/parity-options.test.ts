// Parity with the Rust core beyond the fixtures: every sample problem of
// conformance/problems/ with option changes that steer the solver into paths the fixtures
// do not reach (soft item costs, a partial own-mark policy, hard point and line classes,
// free-space seeds for every problem, the other aggressiveness levels), solved by the Rust CLI without a clock and by the
// TypeScript core with the Rust budget profile. Runs when the Rust CLI has been built
// (`cargo build --release -p label-anything-cli`).
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BasicEnv } from "../src/env.js";
import { solveWith, validate } from "../src/place.js";
import { HAS_RUST_CLI, jsonDiff, rustResult, withoutTiming } from "./parity-util.js";
import { PROBLEMS } from "./util.js";

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});

/**
 * `p` with at most 1500 local-search steps (at the rate of the Rust core): without a clock nothing else bounds the
 * search, and a few sample problems take seconds per variant with the full budget.
 */
function bounded(p: Obj): Obj {
  const solver = obj(p.solver);
  const ms = typeof solver.time_budget_ms === "number" ? Math.min(solver.time_budget_ms, 0.15) : 0.15;
  return { ...p, solver: { ...solver, time_budget_ms: ms } };
}

/** `p` with `avoid.<section>` extended by `add`. */
function withAvoid(p: Obj, section: string, add: Obj): Obj {
  const avoid = obj(p.avoid);
  return { ...p, avoid: { ...avoid, [section]: { ...obj(avoid[section]), ...add } } };
}

/** `p` with `placement` extended by `add`. */
function withPlacement(p: Obj, add: Obj): Obj {
  return { ...p, placement: { ...obj(p.placement), ...add } };
}

const VARIANTS: [string, (p: Obj) => Obj][] = [
  ["soft items", (p) => withAvoid(p, "label", { items: 0.7 })],
  ["partial own mark", (p) => withAvoid(p, "label", { own_mark: "partial:0.3" })],
  ["hard points and lines", (p) => withAvoid(withAvoid(p, "label", { points: "hard", lines: "hard" }), "leader", { points: "hard", lines: "hard" })],
  ["free-space seeds", (p) => withPlacement(p, { free_space_seeds: true })],
  ["aggressiveness low", (p) => withPlacement(p, { aggressiveness: "low" })],
  ["aggressiveness high", (p) => withPlacement(p, { aggressiveness: "high" })],
];

describe("parity with the Rust core under option changes", () => {
  for (const f of readdirSync(PROBLEMS).filter((f) => f.endsWith(".json")).sort()) {
    for (const [name, change] of VARIANTS) {
      it.skipIf(!HAS_RUST_CLI)(`${f}: ${name}`, () => {
        const p = bounded(change(JSON.parse(readFileSync(join(PROBLEMS, f), "utf8")) as Obj));
        expect(validate(p).valid).toBe(true);
        const rust = rustResult(p, PROBLEMS);
        if (rust === null) return; // an older CLI build without --no-clock
        const ts = withoutTiming(solveWith(p, new BasicEnv(), "rust"));
        expect(jsonDiff(ts, withoutTiming(rust))).toEqual([]);
      });
    }
  }
});
