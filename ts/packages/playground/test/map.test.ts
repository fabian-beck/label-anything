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

  it("draws a dot at a country too small to see, and none at another one named beside it", async () => {
    vi.stubGlobal("fetch", async () => new Response(WORLD));
    const scene = new MapScene();
    await scene.load({ asset: (p) => p, invalidate: () => undefined, moved: () => undefined, toast: () => undefined });
    scene.resize(1000, 600);
    // (Barbados is a pixel wide, Germany 25: both named beside it)
    scene.setParam("named", 240);
    const at = (id: string) => {
      const a = scene.items().find((i) => i.id === id)!.anchor as { x?: number; y?: number; polygon?: P[] };
      if (!a.polygon) return [a.x!, a.y!] as P;
      const [xs, ys] = [a.polygon.map((p) => p[0]), a.polygon.map((p) => p[1])];
      return [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2] as P;
    };
    // (Barbados is a point; of the areas the engine says which ones need a dot: `dot`)
    const placements = ["DEU", "LUX", "BRB"].map((id) => ({ id, placed: true, model: "adjacent", ...(id === "LUX" ? { dot: true } : {}), anchor: at(id), box: { x: at(id)[0] + 4, y: at(id)[1] - 8, w: 50, h: 15 } }));
    scene.onResult({ placements } as never, scene.snapshot());
    const dots: number[][] = [];
    const ctx = new Proxy({}, { get: (_, key) => (...a: number[]) => void (key === "arc" && dots.push(a.slice(0, 2))), set: () => true });
    scene.draw(ctx as CanvasRenderingContext2D, "marks", { hover: null, selected: null, placed: new Set(["DEU", "LUX", "BRB"]) });
    expect(dots).toEqual(["LUX", "BRB"].map((id) => [expect.closeTo(at(id)[0], 6), expect.closeTo(at(id)[1], 6)]));
  });

  it("lets a name beside its country go inside once the country has room for it", async () => {
    vi.stubGlobal("fetch", async () => new Response(WORLD));
    const scene = new MapScene();
    await scene.load({ asset: (p) => p, invalidate: () => undefined, moved: () => undefined, toast: () => undefined });
    scene.resize(1000, 600);
    const at = scene.snapshot();
    const ring = (scene.items().find((i) => i.id === "DEU")!.anchor as unknown as { polygon: P[] }).polygon;
    const mid = [0, 1].map((k) => ring.reduce((a, p) => a + p[k]!, 0) / ring.length);
    const p = { id: "DEU", placed: true, model: "adjacent", anchor: mid, box: { x: mid[0]! - 80, y: mid[1]! - 8, w: 60, h: 15 } };
    // (Germany is less than 25 px wide)
    expect(scene.outgrown(p as never, at)).toBe(false);
    scene.zoom(mid[0]!, mid[1]!, 10);
    expect(scene.outgrown(p as never, at)).toBe(true);
    // a name inside keeps its place, and one beside a dot goes with the dot
    expect(scene.outgrown({ ...p, model: "internal" } as never, at)).toBe(false);
    expect(scene.outgrown({ ...p, dot: true } as never, at)).toBe(false);
  });

  it("passes every country in view as a region, and every item the name of its own", async () => {
    vi.stubGlobal("fetch", async () => new Response(WORLD));
    const scene = new MapScene();
    await scene.load({ asset: (p) => p, invalidate: () => undefined, moved: () => undefined, toast: () => undefined });
    scene.resize(1000, 600);
    const regions = scene.obstacles().vector.map((l) => l.region);
    expect(regions.length).toBeGreaterThan(200);
    // (Lesotho lies within South Africa: it is painted later)
    expect(regions.indexOf("LSO")).toBeGreaterThan(regions.indexOf("ZAF"));
    for (const i of scene.items() as { id: string; region?: string }[]) {
      expect(i.region).toBe(i.id);
      expect(regions).toContain(i.id);
    }
  });

  it("names the most important countries and those with room first, the others from a zoom level on", async () => {
    vi.stubGlobal("fetch", async () => new Response(WORLD));
    const scene = new MapScene();
    await scene.load({ asset: (p) => p, invalidate: () => undefined, moved: () => undefined, toast: () => undefined });
    scene.resize(1000, 700);
    // (all of the map is passed: up to three times the overscan beyond the view)
    const named = () => new Set(scene.items().map((i) => i.id));
    const world = named();
    expect(world.size).toBeGreaterThanOrEqual(40);
    expect(world.size).toBeLessThan(50);
    // China by its population, Australia as its name fits inside; Austria and Malta do not show yet
    expect(["CHN", "AUS", "AUT", "MLT"].map((id) => world.has(id))).toEqual([true, true, false, false]);
    // over Europe: Austria from the level 2√2 on, Malta later; between two levels nothing changes
    const at = (k: number) => (scene.zoom(520, 230, k / scene.snapshot().k), named());
    expect(at(2.7).has("AUT")).toBe(false);
    const level = at(2.9);
    expect(level.has("AUT")).toBe(true);
    expect(level.has("MLT")).toBe(false);
    expect([...at(3.9)].every((id) => level.has(id))).toBe(true);
    expect(at(8.1).has("MLT")).toBe(true);
    scene.setParam("named", 240);
    at(1);
    expect(named().size).toBeGreaterThan(200);
  });
});
