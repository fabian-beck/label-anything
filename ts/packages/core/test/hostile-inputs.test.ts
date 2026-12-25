// Small problems that ask for unbounded work: each once hung a solve, took the host's
// memory or panicked. They must end, quickly, with a result or an error.
// (Rust: rust/crates/la-core/tests/hostile_inputs.rs.)
import { describe, expect, it } from "vitest";
import { PlaceError } from "../src/api.js";
import { BasicEnv } from "../src/env.js";
import { solveWith } from "../src/place.js";

const point = (id: string, x: number, y: number): unknown => ({
  id,
  anchor: { type: "point", x, y },
  label: { type: "text", text: id },
});

/** The result, or the codes of the errors. */
function solve(problem: unknown): Record<string, any> | string[] {
  try {
    return solveWith(problem, new BasicEnv()) as Record<string, any>;
  } catch (e) {
    if (e instanceof PlaceError) return e.errors.map((i) => i.code);
    throw e;
  }
}

describe("hostile inputs", { timeout: 20_000 }, () => {
  // a country that reaches far beyond the view of a zoomed-in map
  it("an_area_far_larger_than_the_canvas", () => {
    for (const side of [1e5, 1e7, 1e17]) {
      const r = solve({
        canvas: { width: 400, height: 300 },
        items: [
          {
            id: "country",
            anchor: { type: "area", polygon: [[0, 0], [side, 0], [side, side], [0, side]] },
            label: { type: "text", text: "Country" },
          },
        ],
      }) as Record<string, any>;
      expect(r.placements.length).toBe(1);
    }
  });

  // a band with one end far away ("open to the right", or the NODATA value of a raster)
  it("an_area_with_a_far_end", () => {
    for (const end of [1e14, 3.4e38, 1e200]) {
      const r = solve({
        items: [
          {
            id: "band",
            anchor: { type: "area", polygon: [[40, 40], [end, 40], [end, 180], [40, 180]] },
            label: { type: "text", text: "Band" },
          },
        ],
      }) as Record<string, any>;
      expect(r.placements.length).toBe(1);
    }
  });

  // a line to a coordinate whose square is not a number any more: every cost overflows
  it("a_line_with_a_far_end", () => {
    const r = solve({
      items: [point("a", 100, 100), point("b", 104, 102)],
      obstacles: { vector: [{ class: "line", polylines: [[[0, 50], [1e200, 60]]] }] },
    }) as Record<string, any>;
    expect(r.placements.length).toBe(2);
  });

  // coordinates and sizes in metres: as many labels as in kilometres, without an index of
  // millions of buckets
  it("coordinates_in_metres", () => {
    const placed = (unit: number): number => {
      const at = (k: number, f: number): number => ((k * f) % 1) * 600 * unit;
      const items = Array.from({ length: 200 }, (_, k) => point(`Town ${k}`, at(k, 0.618034), at(k, 0.414214)));
      return (solve({ defaults: { font: { size: 10 * unit } }, items }) as Record<string, any>).stats.placed;
    };
    expect(placed(1000)).toBe(placed(1));
  });

  // a point far from the drawing, whose leaders would cross the region map
  it("a_leader_from_far_away", () => {
    const r = solve({
      preset: "illustration",
      canvas: { width: 400, height: 300 },
      items: [point("a", 100, -1e10), point("b", 200, 100)],
      obstacles: { vector: [{ region: "east", rects: [[150, 0, 250, 300]] }] },
    }) as Record<string, any>;
    expect(r.placements[1].placed).toBe(true);
  });

  it("more_neighbours_than_points", () => {
    for (const k of [1e18, 2e18]) {
      const r = solve({
        canvas: { width: 400, height: 300 },
        items: [point("a", 100, 100), point("b", 104, 102)],
        priority: { terms: [{ builtin: "outlierness", k }] },
      }) as Record<string, any>;
      expect(r.stats.placed).toBe(2);
    }
  });

  // sizes beyond what a double holds: the costs of the fan pass are infinite
  it("labels_too_large_for_numbers", () => {
    solve({
      canvas: { width: 400, height: 300 },
      defaults: { font: { size: 1e160 } },
      items: [point("a", 100, 100), point("b", 104, 102)],
    });
  });

  it("counts_beyond_their_limits", () => {
    for (const [section, key, value] of [
      ["defaults", "wrap", { max_lines: 1e9 }],
      ["defaults", "font", { weight: 1e9 }],
    ] as const) {
      const problem = { canvas: { width: 400, height: 300 }, items: [point("a", 100, 100)], [section]: { [key]: value } };
      expect(solve(problem), key).toEqual(["range"]);
    }
  });

  // curves that end far away: thousands of points each, from a few characters
  it("paths_of_curves_to_far_points", () => {
    const d = "M0 0" + "c9e9 0 0 9e9 1 1".repeat(300);
    const items = ["a", "b"].map((id) => ({
      ...(point(id, 50, 50) as object),
      anchor: { type: "point", x: 50, y: 50, mark: { shape: "path", relative: true, d } },
    }));
    expect(solve({ canvas: { width: 400, height: 300 }, items })).toEqual(["limit"]);
  });

  // a percent escape cut short by a character of several bytes
  it("a_damaged_font_url", () => {
    expect(solve({ defaults: { font: { file: "data:,%aé" } }, items: [point("a", 100, 100)] })).toEqual(["invalid_value"]);
  });
});
