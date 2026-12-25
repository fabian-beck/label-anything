// Port of rust/crates/la-core/tests/random_problems.rs (property test): random problems
// (several priority bands, obstacles, leaders, composite labels, groups, `keep_with` sets,
// label budgets) must always solve with 0 hard violations, 0 priority inversions and 0
// leader crossings, with each set labeled as a whole or not at all, deterministically. The
// solver's own verification would *repair* a violation (and report it), so any non-zero
// count here is a solver bug.
//
// When the Rust CLI has been built (`cargo build --release -p label-anything-cli`), the
// first seeds are also solved by it (without a clock) and the results must be identical.
// LA_RANDOM_CASES (default 150) and LA_RANDOM_PARITY (default 40) set the counts.
import { describe, expect, it } from "vitest";
import { BasicEnv } from "../src/env.js";
import { solveWith } from "../src/place.js";
import { HAS_RUST_CLI, jsonDiff, rustResult, withoutTiming } from "./parity-util.js";
import { Rng, envInt } from "./util.js";

const WORDS = [
  "Alpha",
  "Beta",
  "Gamma",
  "Delta",
  "Epsilon",
  "Zeta",
  "Eta",
  "Theta",
  "Iota",
  "Kappa",
  "org.example.Name",
  "A much longer label",
];

/** `leaders.max_length` (px) of the problems that set it. */
const MAX_LENGTH = 40;

/** The random problem of `seed` (the same JSON as the Rust test builds) and the items of its sets. */
function problem(seed: number): [Record<string, unknown>, number[][]] {
  const r = new Rng(seed);
  const w = r.range(200, 500);
  const h = r.range(150, 400);
  const n = 5 + r.below(40);
  const clustered = r.below(2) === 0;
  const cx = w * 0.5;
  const cy = h * 0.5;
  const items: Record<string, unknown>[] = [];
  for (let i = 0; i < n; i++) {
    let x: number;
    let y: number;
    if (clustered) {
      x = cx + r.range(-60, 60);
      y = cy + r.range(-45, 45);
    } else {
      x = r.range(0, w);
      y = r.range(0, h);
    }
    const text = WORDS[r.below(WORDS.length)]!;
    let label: Record<string, unknown>;
    switch (r.below(6)) {
      case 0:
        label = {
          type: "composite",
          gap: 2,
          parts: [
            { type: "icon", width: 9, height: 9, shape: "circle" },
            { type: "text", text },
          ],
        };
        break;
      case 1:
        label = { type: "text", text, wrap: { max_width: 40, max_lines: 2 } };
        break;
      case 2: {
        const width = r.range(8, 40);
        const height = r.range(6, 20);
        label = { type: "box", width, height };
        break;
      }
      default:
        label = { type: "text", text };
    }
    // few distinct scores: several items per priority band
    const item: Record<string, unknown> = {
      id: `i${i}`,
      anchor: { type: "point", x, y },
      label,
      priority: r.below(4),
    };
    if (r.below(10) === 0) item.required = true;
    if (r.below(12) === 0) item.tier = 1;
    items.push(item);
  }
  const points: number[][] = [];
  const np = r.below(200);
  for (let k = 0; k < np; k++) {
    const px = r.range(0, w);
    const py = r.range(0, h);
    points.push([px, py]);
  }
  const rects: number[][] = [];
  const nr = r.below(4);
  for (let k = 0; k < nr; k++) {
    const a = r.range(0, w);
    const b = r.range(0, h);
    const c = r.range(5, 60);
    const d = r.range(5, 60);
    rects.push([a, b, c, d]);
  }
  const vector: Record<string, unknown>[] = [
    { class: "points", points, r: 1.5 },
    { class: "walls", rects },
  ];
  if (r.below(3) === 0) {
    const y0 = r.range(0, h);
    const y1 = r.range(0, h);
    vector.push({ class: "lines", polylines: [[[0, y0], [w, y1]]], width: 1.5 });
  }
  const models = [
    ["adjacent", "slider"],
    ["adjacent", "slider", "distant"],
    ["adjacent", "slider", "boundary"],
    ["adjacent", "slider", "distant", "boundary"],
  ][r.below(4)]!;
  const style = ["straight", "angles", "orthogonal", "elbow", "curved"][r.below(5)]!;
  const omission = ["strict", "strict", "prefix", "strict"][r.below(4)]!;
  const effort = ["low", "medium", "high"][r.below(3)]!;
  // drawn last, so that the problems are otherwise those of the seeds before
  const stubs = r.below(3) === 0 ? "auto" : "off";
  const avoid: Record<string, unknown> = { walls: "hard", points: 0.3, lines: 1.0 };
  // labels may cover the marks of less important items (spec §4.4)
  if (r.below(2) === 0) avoid.lower_items = 2.0;
  const sets: number[][] = [];
  for (let first = 0; first < n - 2; first += 6) {
    if (r.below(3) === 0) {
      const set = [first, first + 1, first + 2].slice(0, 2 + r.below(2));
      // by name, or by the ids of the other members
      if (r.below(2) === 0) for (const i of set) items[i]!.keep_with = `set${first}`;
      else items[first]!.keep_with = set.slice(1).map((i) => `i${i}`);
      sets.push(set);
    }
    if (first + 4 < n && r.below(6) === 0) for (const i of [first + 3, first + 4]) items[i]!.group = `group${first}`;
  }
  const priority: Record<string, unknown> = { omission };
  if (r.below(4) === 0) priority.budget = { max_labels: 3 + r.below(n) };
  const leaders: Record<string, unknown> = { style };
  // the limit holds from the mark's center, too
  if (r.below(4) === 0) Object.assign(leaders, { attach: "center", max_length: MAX_LENGTH });
  const p = {
    canvas: { width: w, height: h, padding: 2 },
    items,
    obstacles: { vector },
    avoid: { label: avoid },
    placement: { models, stubs },
    leaders,
    priority,
    solver: { effort, time_budget_ms: 0.75 },
  };
  return [p, sets];
}

const CASES = envInt("LA_RANDOM_CASES", 150);
const PARITY = envInt("LA_RANDOM_PARITY", 40);

type Label = { placed: boolean; model?: string; members?: string[]; box?: Record<string, number>; leader?: { points: [number, number][] } };

/** Whether the leader of a label is longer than a problem that limits it allows (it does not limit those of a column and of a group). */
function tooLong(p: Label): boolean {
  const points = p.leader?.points ?? [];
  const length = points.slice(1).reduce((sum, b, k) => sum + Math.hypot(b[0] - points[k]![0], b[1] - points[k]![1]), 0);
  return p.model !== "boundary" && !p.members && length > MAX_LENGTH + 1e-6;
}

/** Whether the label of placement `b` stands where that of `a` does, with the same leader. */
function stays(a: Label, b: Label): boolean {
  const near = (x: number | undefined, y: number | undefined) => Math.abs(x! - y!) < 1e-6;
  const l = a.leader?.points ?? [];
  const m = b.leader?.points ?? [];
  return (
    b.placed &&
    ["x", "y", "w", "h"].every((k) => near(a.box?.[k], b.box?.[k])) &&
    l.length === m.length &&
    l.every((p, k) => near(p[0], m[k]![0]) && near(p[1], m[k]![1]))
  );
}

describe("random_problems", () => {
  type Stats = Record<string, unknown>;
  for (let seed = 0; seed < CASES; seed++) {
    it(`random_problems_keep_the_guarantees: seed ${seed}`, () => {
      const [p, sets] = problem(seed);
      const r = solveWith(p, new BasicEnv()) as unknown as { placements: Label[]; stats: Stats };
      const failures: string[] = [];
      for (const k of ["hard_violations", "priority_inversions", "leader_crossings"]) {
        if (r.stats[k] !== 0) failures.push(`seed ${seed}: ${k} = ${String(r.stats[k])}`);
      }
      if ((p.leaders as Record<string, unknown>).max_length !== undefined) {
        for (const l of r.placements) if (tooLong(l)) failures.push(`seed ${seed}: a leader is too long: ${JSON.stringify(l)}`);
      }
      for (const set of sets) {
        if (new Set(set.map((i) => r.placements[i]!.placed)).size > 1) failures.push(`seed ${seed}: the set ${set.join(", ")} is split`);
      }
      const r2 = solveWith(p, new BasicEnv()) as unknown as { placements: unknown };
      if (jsonDiff(r.placements, r2.placements).length > 0) failures.push(`seed ${seed}: not deterministic`);
      // with its own result pinned, every label stays where it is (spec §10.1)
      const again = { ...p, warm_start: { pin: true, placements: r.placements } };
      const r3 = solveWith(again, new BasicEnv()) as unknown as { placements: Label[] };
      for (const [i, a] of r.placements.entries()) {
        const b = r3.placements[i]!;
        if (a.placed && !stays(a, b)) failures.push(`seed ${seed}: pinned ${JSON.stringify(a)} is now ${JSON.stringify(b)}`);
      }
      expect(failures).toEqual([]);
    });
  }

  for (let seed = 0; seed < Math.min(PARITY, CASES); seed++) {
    it.skipIf(!HAS_RUST_CLI)(`same result as the Rust CLI: seed ${seed}`, () => {
      const p = { ...problem(seed)[0], output: { include: seed % 2 === 1 ? ["explanations"] : [] } };
      const rust = rustResult(p);
      if (rust === null) return; // an older CLI build without --no-clock
      const ts = withoutTiming(solveWith(p, new BasicEnv(), "rust"));
      expect(jsonDiff(ts, withoutTiming(rust))).toEqual([]);
    });
  }
});
