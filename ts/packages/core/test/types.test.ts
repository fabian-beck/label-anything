// The types of a problem, checked by `npm run typecheck:tests`: geometry computed at run time
// is assignable, a misspelled property is not.
import { expect, it } from "vitest";
import { validate, type LabelProblem, type Polyline, type Ring, type VectorLayer } from "../src/index.js";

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
