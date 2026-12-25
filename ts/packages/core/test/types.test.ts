// The types of a problem and a result, checked by `npm run typecheck:tests`: geometry computed
// at run time is assignable, a misspelled property is not, and `placed` tells what a label has.
import { expect, it } from "vitest";
import { place, validate, type LabelPlacement, type LabelProblem, type OmittedLabel, type PlacedLabel, type Polyline, type Ring, type VectorLayer } from "../src/index.js";

it("accepts computed geometry and rejects unknown properties", () => {
  const edges: [number, number][][] = [0, 1].map((k) => [[k, 0], [k, 9]]);
  const hulls: Ring[] = [[[0, 0], [9, 0], [9, 9]]];
  const lines: Polyline[] = edges;
  const layer: VectorLayer = { class: "lines", polylines: lines, polygons: hulls };
  const problem: LabelProblem = {
    canvas: { width: 20, height: 20 },
    items: edges.map((points, i) => ({ id: `e${i}`, anchor: { type: "line", points }, label: { type: "text", text: "E" } })),
    obstacles: { vector: [layer] },
  };
  expect(validate(problem).valid).toBe(true);
  // @ts-expect-error: `polyline` is no property of a vector layer
  const misspelled: VectorLayer = { class: "lines", polyline: edges };
  expect(validate({ ...problem, obstacles: { vector: [misspelled] } }).valid).toBe(false);
});

it("a placed label has a box, an omitted one a reason", () => {
  const at = (id: string) => ({ id, anchor: { type: "point" as const, x: 10, y: 15 }, label: { type: "text" as const, text: "Wide name" } });
  const { placements } = place({ canvas: { width: 100, height: 30 }, items: [at("a"), at("b")] });
  const say = (p: LabelPlacement): string => {
    // @ts-expect-error: before `placed` is known, there may be no box
    const width: number = p.box.w;
    return p.placed ? `${p.id} at ${typeof width}, ${p.box.x < 10 ? "left" : "right"}` : `${p.id}: ${p.reason}`;
  };
  const [placed, omitted]: [PlacedLabel[], OmittedLabel[]] = [placements.filter((p) => p.placed), placements.filter((p) => !p.placed)];
  expect([placed.length, omitted.length]).toEqual([1, 1]);
  expect(placements.flatMap((p) => (p.box ? [say(p)] : []))).toEqual(["a at number, right"]);
  expect(omitted[0]!.reason).toBe("omitted_by_priority");
});
