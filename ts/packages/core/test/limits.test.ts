// The grid limits of spec §4.1 (Rust: obstacles::grid_cell, lib.rs place_validated):
// at most 16 M cells, the auto cell size grows for huge canvases, an explicit grid cell
// over the limit and a non-finite working extent are errors with code `limit`.
import { describe, expect, it } from "vitest";
import { PlaceError } from "../src/api.js";
import { BasicEnv } from "../src/env.js";
import { solveWith } from "../src/place.js";

const item = (id: string, x: number, y: number): unknown => ({
  id,
  anchor: { type: "point", x, y },
  label: { type: "text", text: id },
});

function placeError(problem: unknown): PlaceError {
  try {
    solveWith(problem, new BasicEnv());
  } catch (e) {
    if (e instanceof PlaceError) return e;
    throw e;
  }
  throw new Error("expected a PlaceError");
}

describe("grid limits", () => {
  it("auto_cell_grows_for_huge_canvases", () => {
    const r = solveWith(
      { canvas: { width: 50000, height: 40000 }, items: [item("a", 100, 100), item("b", 49900, 39900)] },
      new BasicEnv(),
    );
    const g = (r.stats as Record<string, unknown>).grid as { cell: number; cols: number; rows: number };
    expect(g.cell).toBeGreaterThan(4);
    expect(g.cols * g.rows).toBeLessThanOrEqual(16_000_000);
    expect(Math.ceil(50000 / g.cell)).toBe(g.cols);
    expect((r.stats as Record<string, unknown>).placed).toBe(2);
  });

  it("the_grids_of_many_classes_have_fewer_cells", () => {
    // 98 classes of a vector layer, and those that the raster can give, whether it does or not
    const classes = Array.from({ length: 98 }, (_, i) => ({ class: `c${i}`, points: [[i, i]] }));
    const rgba = { width: 2, height: 1, data: "AAAA//////8=" }; // a black pixel, a white one
    const raster = { rgba, mode: "classmap", classmap: { "#000": "c1", "#123": "d", "#456": "ignore" }, scale: 0.01 };
    const problem = { canvas: { width: 4000, height: 3000 }, items: [item("a", 100, 100)], obstacles: { vector: classes, raster: [raster, raster] } };
    const grid = (solver: object) => (solveWith({ ...problem, solver }, new BasicEnv()).stats as { grid: { cell: number; cols: number; rows: number; classes: string[] } }).grid;
    const { cell, cols, rows, classes: names } = grid({});
    expect([cell, names.length, cols * rows]).toEqual([Math.sqrt(12e6 / 64e4) * 1.25, 99, 740 * 555]); // ("d" has no pixel)
    expect(grid({ grid_cell: 5 }).cols).toBe(800);
    const e = placeError({ ...problem, solver: { grid_cell: 4 } });
    expect(e.errors[0]!.message).toBe("the grid would have 750000 cells (at most 640000 for each of 100 obstacle classes): use a larger solver.grid_cell");
  });

  it("explicit_grid_cell_over_the_limit_is_an_error", () => {
    const e = placeError({ canvas: { width: 20000, height: 20000 }, solver: { grid_cell: 1 }, items: [item("a", 10, 10)] });
    expect(e.errors.map((i) => [i.pointer, i.code])).toEqual([["/solver/grid_cell", "limit"]]);
    expect(e.errors[0]!.message).toBe("the grid would have 400000000 cells (at most 16000000): use a larger solver.grid_cell");
  });

  it("non_finite_extent_is_an_error", () => {
    const e = placeError({ items: [item("a", -1e308, 0), item("b", 1e308, 0)] });
    expect(e.errors.map((i) => [i.pointer, i.code])).toEqual([["", "limit"]]);
  });
});
