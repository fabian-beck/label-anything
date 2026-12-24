// The labels of a map that are remembered per zoom level.
import type { LabelResult } from "@label-anything/core";
import { describe, expect, it } from "vitest";
import { ZoomLevels, levelOf, scaleOf, type Kept } from "../src/levels.js";
import type { Snapshot } from "../src/scenes/panzoom.js";

type Placement = LabelResult["placements"][number];

const view = (level: number) => ({ k: scaleOf(level), x: 0, y: 0, w: 1000, h: 800 }) as Snapshot;
const placed = (id: string, x = 0) => ({ id, placed: true, box: { x, y: 0, w: 10, h: 10 } }) as Placement;
const left = (id: string, reason = "no_space") => ({ id, placed: false, reason }) as Placement;
const result = (...placements: Placement[]) => ({ placements }) as LabelResult;
const shown = (level: number, ...placements: Placement[]): Kept[] => placements.map((p) => ({ p, at: view(level) }));
const ids = (labels: readonly Kept[]) => labels.map((l) => l.p.id).sort();

describe("ZoomLevels", () => {
  it("has two levels per factor 2", () => {
    expect([1, 1.4, 1.42, 2, 4, 24].map(levelOf)).toEqual([0, 0, 1, 2, 4, 9]);
    for (let l = 0; l < 10; l++) expect(levelOf(scaleOf(l))).toBe(l);
  });

  it("goes through every level on the way in, and straight to the view's own on the way out", () => {
    const z = new ZoomLevels();
    expect(z.next(1.3, 1)).toBe(null);
    expect(z.next(4, 1)).toBe(1);
    expect(z.next(4, scaleOf(1))).toBe(2);
    expect(z.next(1.5, 4)).toBe(1);
    expect(z.next(1, 1.1)).toBe(null);
  });

  it("starts from the labels shown, and from those of the level where it was decided before", () => {
    const z = new ZoomLevels();
    z.keep(0, result(placed("a", 1), left("b"), placed("far", 3)), view(0));
    // zoomed in: the labels shown, and those of the coarser level that are not in view
    let from = z.start(1, shown(0, placed("a", 1), left("b")));
    expect([ids(from.labels), from.yields]).toEqual([["a", "far"], false]);
    z.keep(1, result(placed("a", 2), placed("b", 5), left("far", "outside")), view(1));
    // zoomed out again: "b" had no label there, "a" its own
    from = z.start(0, shown(1, placed("a", 2), placed("b", 5)));
    expect([ids(from.labels), from.yields]).toEqual([["a", "far"], false]);
    expect(from.labels.find((l) => l.p.id === "a")).toMatchObject({ p: { box: { x: 1 } }, at: { k: 1 } });
    // zoomed in again: "far" was not decided at that level (it was out of view)
    expect(ids(z.start(1, shown(0, placed("a", 1))).labels)).toEqual(["a", "b", "far"]);
  });

  it("lets the labels of a larger scale give way where nothing is known at a smaller one", () => {
    const z = new ZoomLevels();
    expect(z.start(1, shown(3, placed("a"))).yields).toBe(true);
    expect(z.start(3, shown(1, placed("a"))).yields).toBe(false);
    z.keep(1, result(placed("a")), view(1));
    expect(z.start(1, shown(3, placed("a"))).yields).toBe(false);
    expect(z.start(2, shown(3, placed("a"))).yields).toBe(false);
  });

  it("shows on the way out only the labels that were there or stay at a coarser level", () => {
    const z = new ZoomLevels();
    z.keep(0, result(placed("a"), left("b")), view(0));
    const r = result(placed("a"), placed("b"), placed("c"), left("d"));
    const of = (level: number) => z.lasting(r, level, result(placed("b"), left("c"))).placements.map((p) => p.id);
    expect(of(1)).toEqual(["a", "b", "d"]);
    // the coarsest level: they stay
    expect(of(0)).toEqual(["a", "b", "c", "d"]);
  });

  it("adds the level's own labels to a view beyond the one that was labeled", () => {
    const z = new ZoomLevels();
    z.keep(0, result(placed("a", 1)), view(0));
    z.keep(1, result(placed("b", 2)), view(1));
    z.keep(2, result(placed("c", 3)), view(2));
    const labels = z.within(1, shown(1, placed("b", 7), left("d")));
    expect(ids(labels)).toEqual(["a", "b"]);
    expect(labels.find((l) => l.p.id === "b")!.p.box!.x).toBe(7);
  });
});
