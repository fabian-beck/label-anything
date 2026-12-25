// Port of rust/crates/la-core/tests/explanations.rs: what is in the way of an omitted label is
// worked out only on request (`explanations` of `output.include`, spec §9.3, ADR priority/explanations).
import { describe, expect, it } from "vitest";
import { BasicEnv } from "../src/env.js";
import { solveWith } from "../src/place.js";

type Placement = { id: string; placed: boolean; reason?: string; blocking?: string[]; blocked_by?: string[] };
type Output = Record<string, boolean | string[]>;

function placements(problem: Record<string, unknown>): Placement[] {
  return solveWith(problem, new BasicEnv()).placements as Placement[];
}

/** A crowd of 40 points with the given `output` options. */
function crowd(output: Output): Placement[] {
  const items = Array.from({ length: 40 }, (_, k) => ({
    id: `p${k}`,
    anchor: { type: "point", x: 20 + 34 * (k % 8), y: 20 + 22 * Math.trunc(k / 8) },
    label: { type: "text", text: `Point ${k}` },
    priority: 40 - k,
  }));
  return placements({ canvas: { width: 280, height: 130 }, items, output });
}

describe("explanations", () => {
  it("explanations_come_on_request", () => {
    const plain = crowd({});
    const placed = new Set(plain.filter((p) => p.placed).map((p) => p.id));
    // (the debug overlay shows them)
    for (const output of [{ include: ["explanations"] }, { debug_svg: true }] as Output[]) {
      let byLabels = 0;
      let withoutPlace = 0;
      const rest = crowd(output).map(({ blocking, blocked_by: blockedBy, ...q }) => {
        if (q.placed) return q;
        expect(blocking!.length, q.id).toBeGreaterThan(0);
        expect(blockedBy!.every((id) => placed.has(id)), q.id).toBe(true);
        expect(q.reason, q.id).toBe(blockedBy!.length > 0 ? "omitted_by_priority" : "no_feasible_candidate");
        if (blockedBy!.length > 0) byLabels++;
        else withoutPlace++;
        return q;
      });
      expect(rest).toEqual(plain);
      expect(byLabels).toBeGreaterThan(5);
      expect(withoutPlace).toBeGreaterThan(5);
    }
  });

  // every place of a label too wide for the canvas lies under a more important label as well:
  // without explanations that label is reason enough, unless the local search looks at all
  // places of the omitted one
  it("explanations_tell_labels_without_any_place", () => {
    const point = (x: number, y: number) => ({ type: "point", x, y });
    const items = [
      { id: "high", anchor: point(10, 10), priority: 2, label: { type: "box", width: 368, height: 268 } },
      { id: "wide", anchor: point(388, 288), priority: 1, label: { type: "box", width: 400, height: 14 }, placement: { models: ["distant"] } },
    ];
    const omitted = (effort: string, output: Output) =>
      placements({ canvas: { width: 396, height: 296 }, items, output, solver: { effort } })[1]!;
    expect(omitted("low", {}).reason).toBe("omitted_by_priority");
    expect(omitted("medium", {}).reason).toBe("no_feasible_candidate");
    const explained = omitted("low", { include: ["explanations"] });
    expect(explained).toMatchObject({ reason: "no_feasible_candidate", blocking: ["canvas_edge"], blocked_by: [] });
  });
});
