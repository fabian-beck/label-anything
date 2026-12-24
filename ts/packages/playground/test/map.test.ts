// The world map reads data/world.json as d3 does: every country is drawn at its own size,
// none is taken for the whole globe but itself (which painted it over every other country).
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MapScene } from "../src/scenes/map.js";
import { ringArea } from "../src/util.js";

const WORLD = readFileSync(new URL("../data/world.json", import.meta.url), "utf8");

afterEach(() => vi.unstubAllGlobals());

type P = [number, number];

/** Keeps the rings of a path (Node has no `Path2D`). */
class Rings {
  readonly rings: P[][] = [];
  moveTo(x: number, y: number): void {
    this.rings.push([[x, y]]);
  }
  lineTo(x: number, y: number): void {
    this.rings.at(-1)!.push([x, y]);
  }
  closePath(): void {}
}

/** A canvas that keeps the area of every ring of each path it fills (the view is at zoom 1). */
function recorder() {
  const fills: number[][] = [];
  const ctx = {
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    save() {},
    restore() {},
    translate() {},
    scale() {},
    stroke() {},
    fill: (path: Rings) => void fills.push(path.rings.map((r) => Math.abs(ringArea(r)))),
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, fills };
}

describe("world map", () => {
  it("draws every country at its own size, none over the whole globe", async () => {
    vi.stubGlobal("fetch", async () => new Response(WORLD));
    vi.stubGlobal("Path2D", Rings);
    const scene = new MapScene();
    await scene.load({ asset: (p) => p, invalidate: () => undefined, moved: () => undefined, toast: () => undefined });
    const [w, h] = [1000, 600];
    scene.resize(w, h);
    const { ctx, fills } = recorder();
    scene.draw(ctx, "background", { hover: null, selected: null, placed: new Set() });
    // first the globe (the sea), then one fill per country
    const [globe, ...countries] = fills;
    expect(globe![0]).toBeGreaterThan(0.5 * w * h);
    expect(countries.length).toBeGreaterThan(200);
    // Russia, the largest, is about 3 % of the globe (Equal Earth keeps areas)
    const largest = Math.max(...countries.flat());
    expect(largest).toBeLessThan(0.06 * globe![0]!);
  });
});
