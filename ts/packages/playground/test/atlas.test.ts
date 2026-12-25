// The atlas of papers builds valid problems: a pan changes none of the papers that may get
// a label, a zoom only adds some, and a selected paper comes first, then its citations.
import { readFileSync } from "node:fs";
import { place, validate } from "@label-anything/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AtlasScene } from "../src/scenes/atlas.js";

const DATA = readFileSync(new URL("../data/atlas.json", import.meta.url), "utf8");
const CITES = (JSON.parse(DATA) as { papers: { cites: number[][] } }).papers.cites;

let scene: AtlasScene;

beforeEach(async () => {
  vi.stubGlobal("fetch", async () => new Response(DATA));
  scene = new AtlasScene();
  await scene.load({ asset: (p) => p, invalidate: () => undefined, moved: () => undefined, toast: () => undefined });
  scene.resize(1000, 800);
});

afterEach(() => vi.unstubAllGlobals());

const papers = () => scene.items().filter((i) => i.id!.startsWith("p"));
const problem = () => {
  const o = scene.options();
  return { ...o, canvas: { width: 1000, height: 800, ...o.canvas }, items: scene.items(), obstacles: scene.obstacles() };
};

describe("atlas of papers", () => {
  it("is a valid problem on the whole map, zoomed in and with a paper selected", () => {
    expect(validate(problem())).toMatchObject({ valid: true, errors: [], warnings: [] });
    scene.zoom(500, 400, 6);
    scene.select("p0");
    expect(validate(problem())).toMatchObject({ valid: true, errors: [], warnings: [] });
  });

  it("names more papers from each zoom level on, the most important first, and the same ones wherever it is panned", () => {
    expect(papers()).toHaveLength(60);
    scene.zoom(500, 400, 1.4);
    expect(papers()).toHaveLength(60);
    scene.zoom(500, 400, 1.5 / 1.4);
    expect(papers()).toHaveLength(120);
    scene.zoom(500, 400, 1 / 1.5);
    scene.setParam("named", 200);
    expect(papers()).toHaveLength(200);
    const at = (x: number) => ({ x, y: 400, touch: false, shift: false });
    scene.zoom(500, 400, 2);
    const near = (list: ReturnType<typeof papers>, from: number, to: number) =>
      list.filter((i) => ((x) => x > from && x < to)((i.anchor as { x: number }).x)).map((i) => i.id);
    const before = near(papers(), 200, 900);
    expect(before.length).toBeGreaterThan(100);
    scene.pointerDown(at(500));
    scene.pointerMove(at(400));
    scene.pointerUp();
    expect(near(papers(), 100, 800)).toEqual(before);
  });

  it("names the topics also where their areas are smaller than the names: on a phone, all of them", () => {
    scene.resize(393, 490);
    const o = scene.options();
    const r = place({ ...o, canvas: { width: 393, height: 490, ...o.canvas }, items: scene.items(), obstacles: scene.obstacles() });
    const topics = r.placements.filter((p) => p.id.startsWith("t"));
    expect(topics).toHaveLength(16);
    expect(topics.filter((p) => !p.placed)).toEqual([]);
  });

  it("puts a selected paper first, then those it cites and those that cite it", () => {
    const linked = new Set([...CITES[3]!, ...CITES.flatMap((c, i) => (c.includes(3) ? [i] : []))].map((i) => `p${i}`));
    expect(linked.size).toBeGreaterThan(3);
    expect(scene.select("p3")).toBe(true);
    expect(scene.select("p3")).toBe(false);
    const tiers = papers();
    expect(tiers.filter((i) => i.required).map((i) => [i.id, i.tier])).toEqual([["p3", 3]]);
    expect(new Set(tiers.filter((i) => i.tier === 1).map((i) => i.id))).toEqual(linked);
    expect(scene.obstacles().vector.find((l) => l.class === "lines")?.polylines).toHaveLength(linked.size);
    expect(scene.select(null)).toBe(true);
    expect(papers().some((i) => i.tier! > 0 || i.required)).toBe(false);
  });
});
