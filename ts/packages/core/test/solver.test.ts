// Port of the unit tests of rust/crates/la-core/src/solver/mod.rs.
import { describe, expect, it } from "vitest";
import { BUILTIN } from "../src/builtin.js";
import { Kind } from "../src/candidates.js";
import { BasicEnv } from "../src/env.js";
import { Measurer, baseVariants } from "../src/labels.js";
import { build } from "../src/model/index.js";
import { prepare } from "../src/obstacles.js";
import { Pcg32 } from "../src/pcg.js";
import { compute } from "../src/priority.js";
import * as greedy from "../src/solver/greedy.js";
import { Solve } from "../src/solver/index.js";

/** A crowd of `n` points, whose labels may cover less important marks at a cost. */
function crowd(n: number): Record<string, unknown> {
  const rng = new Pcg32(3);
  const any = (k: number): number => rng.nextBelow(k);
  const items = Array.from({ length: n }, (_, i) => {
    const mark = i % 3 === 0 ? { shape: "rect", w: 9, h: 5 } : { shape: "circle", r: 1 + any(5) };
    return {
      id: `i${i}`,
      priority: any(6),
      anchor: { type: "point", x: any(400), y: any(300), mark },
      label: { type: "text", text: "a", width: 20 + any(30), height: 11 },
    };
  });
  return { canvas: { width: 400, height: 300 }, items, avoid: { label: { lower_items: 10 } } };
}

describe("solver", () => {
  // The tests of a box that spare building its candidate reject none that the tests of the
  // candidate accept.
  it("a_skipped_box_has_no_usable_candidate", () => {
    const p = crowd(150);
    const env = new BasicEnv();
    const m = build(p, env, "ts", BUILTIN);
    const measurer = new Measurer(BUILTIN.fontBook(), env, m.shaping);
    const variants = m.items.map((item) => baseVariants(measurer, item));
    const pri = compute(m, p, variants, env);
    const obs = prepare(m, 12);
    expect(obs.itemOcc).toBeNull();
    const s = new Solve(m, obs, env, pri, measurer, variants);
    s.generateLevel0();
    greedy.run(s);
    let marks = 0;
    let labels = 0;
    let usable = 0;
    for (let id = 0; id < s.cands.length; id++) {
      s.ensureEval(id);
      const c = s.cands[id]!;
      const i = c.item;
      const key = pri.prio[i]!.key;
      if (c.kind === Kind.Internal || c.lshape !== null) continue;
      const covers = obs.coversMark(m, i, c.rect);
      const inWay = s.state.labelInWay(c.rect, i, key, s.cands);
      const blocked = s.state.firstConflict(c, s.cands, obs, i, key) >= 0;
      expect(!(covers && c.feasible) && !(inWay && !blocked), JSON.stringify(c.rect)).toBe(true);
      if (covers) marks++;
      if (inWay) labels++;
      if (c.feasible && !blocked) usable++;
    }
    expect(marks).toBeGreaterThan(500);
    expect(labels).toBeGreaterThan(500);
    expect(usable).toBeGreaterThan(100);
  });
});
