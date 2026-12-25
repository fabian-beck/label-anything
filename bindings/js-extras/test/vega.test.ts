import * as vega from "vega";
import { describe, expect, it, vi } from "vitest";
import { registerVegaTransform } from "../src/vega.js";
import { cliEngine, fakeEngine } from "./engines.js";

const values = [
  { name: "Alpha", x: 1, y: 1, pop: 5 },
  { name: "Beta", x: 2, y: 3, pop: 50 },
  { name: "Gamma", x: 3, y: 2, pop: 20 },
  { name: "Delta", x: 4, y: 4, pop: 1 },
];

const rule = {
  type: "rule",
  encode: { enter: { x: { value: 0 }, y: { value: 100 }, x2: { value: 300 }, y2: { value: 100 }, stroke: { value: "grey" }, strokeWidth: { value: 3 } } },
};

function spec(transform: Record<string, unknown>, trend = "trend", drawn: object = rule) {
  return {
    width: 300,
    height: 200,
    data: [{ name: "table", values }],
    scales: [
      { name: "x", domain: { data: "table", field: "x" }, range: "width" },
      { name: "y", domain: { data: "table", field: "y" }, range: "height" },
    ],
    marks: [
      { name: trend, ...drawn },
      {
        name: "points",
        type: "symbol",
        from: { data: "table" },
        encode: { enter: { x: { scale: "x", field: "x" }, y: { scale: "y", field: "y" }, size: { value: 64 } } },
      },
      {
        name: "labels",
        type: "text",
        from: { data: "points" },
        encode: { enter: { text: { field: "datum.name" }, fontSize: { value: 11 } } },
        transform: [{ type: "labelAnything", size: { signal: "[width, height]" }, ...transform }],
      },
    ],
  };
}

async function run(transform: Record<string, unknown>, trend?: string, drawn?: object) {
  const view = new vega.View(vega.parse(spec(transform, trend, drawn) as vega.Spec), { renderer: "none" });
  await view.runAsync();
  // `root` is not in vega's type declarations
  const { root: scene } = view.scenegraph() as unknown as { root: { items: { items: { name?: string; items: Record<string, unknown>[] }[] }[] } };
  const mark = scene.items[0]!.items.find((m) => m.name === "labels")!;
  return mark.items;
}

describe("Vega labelAnything transform", () => {
  it("places the text items of a reactive-geometry text mark", async () => {
    const engine = fakeEngine();
    registerVegaTransform(vega as never, { engine });
    const items = await run({ avoidMarks: ["trend"], priority: "datum.datum.pop" });
    const { problem } = engine.last;
    expect(problem.canvas).toEqual({ width: 300, height: 200 });
    expect(problem.items.map((i) => i.priority)).toEqual([5, 50, 20, 1]);
    // symbols are circles around the anchor; the rule is a hard obstacle of class "trend"
    expect(problem.items[0]!.anchor).toMatchObject({ x: 75, y: 150, mark: { shape: "circle" } }); // linear scales include zero
    const source = expect.stringContaining('<line transform="translate(0,100)" x2="300" y2="0" stroke="grey" stroke-width="3"/>') as string;
    expect(problem.obstacles?.svg).toMatchObject([{ source, classes: [{ selector: "*", class: "trend" }] }]);
    expect(problem.avoid?.label).toMatchObject({ trend: "hard" });
    expect(problem.placement?.models).toEqual(["adjacent", "slider"]);
    // Vega draws the text items as encoded: no step may wrap or shrink them, nor put them on
    // leaders, which only a spec with `leaders` draws
    expect(problem.degrade).toEqual(["alternatives", "omit"]);
    await run({ canvasPadding: 9 });
    expect(engine.last.problem.canvas).toEqual({ width: 300, height: 200, padding: 9 });
    const log = vi.spyOn(console, "error").mockImplementation(() => {}); // (where Vega reports it)
    await run({ padding: 9 });
    expect(String(log.mock.lastCall)).toContain('there is no parameter "padding": "canvasPadding" keeps');
    log.mockRestore();
    for (const t of items) {
      expect(t.align).toBe("left");
      expect(t.baseline).toBe("alphabetic");
      expect([0, 1]).toContain(t.opacity);
    }
    const placed = engine.place(problem, {}).placements.filter((p) => p.placed).length;
    expect(items.filter((t) => t.opacity === 1).length).toBe(placed);
  });

  it("avoids a mark whatever its name is", async () => {
    const engine = fakeEngine();
    registerVegaTransform(vega as never, { engine });
    for (const [name, id] of [["items", "items_"], ["Trend line", "Trend_line"], ["1st", "_1st"]] as const) {
      await run({ avoidMarks: [name], options: JSON.stringify({ avoid: { label: { ink: 0 }, leader: { [name]: 2 } } }) }, name);
      expect(engine.last.problem.obstacles?.svg).toMatchObject([{ classes: [{ class: id }] }]);
      expect(engine.last.problem.avoid).toMatchObject({ label: { [id]: "hard", ink: 0 }, leader: { [id]: 2 } });
    }
  });

  it.each([
    ["area", { x: { scale: "x", field: "x" }, y: { signal: "40 * datum.x" }, y2: { signal: "40 * datum.x + 4" }, fill: { value: "grey" } }],
    ["path", { path: { value: "M0,200L300,0" }, stroke: { value: "grey" } }],
    ["arc", { x: { value: 150 }, y: { value: 100 }, innerRadius: { value: 96 }, outerRadius: { value: 98 }, endAngle: { value: 6.28 }, fill: { value: "grey" } }],
  ])("loses no label to the box around an avoided mark (%s)", async (type, enter) => {
    registerVegaTransform(vega as never);
    const mark = { type, from: type === "area" ? { data: "table" } : undefined, encode: { enter } };
    // (a line for each series is in a group of its own)
    const drawn = { type: "group", marks: [mark] };
    const labeled = async (o: Record<string, unknown>) => (await run(o, "trend", drawn)).filter((t) => t.opacity === 1).map((t) => t.text);
    expect(await labeled({ avoidMarks: ["trend"] })).toEqual(await labeled({}));
  });

  it("takes numbers in strings as priorities, and names the text without a number", async () => {
    const engine = fakeEngine();
    registerVegaTransform(vega as never, { engine });
    await run({ priority: { expr: "datum.datum.datum.pop == 1 ? null : '' + datum.datum.datum.pop" } });
    expect(engine.last.problem.items.map((i) => i.priority)).toEqual([5, 50, 20, undefined]);
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    await run({ priority: "datum.datum.name" });
    expect(String(logged.mock.calls[0])).toContain('the priority of text "Alpha" is not a finite number: Alpha');
    logged.mockRestore();
  });

  it("orders by the sort comparator when there is no priority field", async () => {
    const engine = fakeEngine();
    registerVegaTransform(vega as never, { engine });
    await run({ sort: { field: "datum.pop", order: "descending" } });
    expect(engine.last.problem.items.map((i) => i.priority)).toEqual([2, 4, 3, 1]);
  });

  it("writes leader paths when leaders are enabled", async () => {
    const engine = fakeEngine();
    registerVegaTransform(vega as never, { engine });
    const items = await run({ leaders: "straight" });
    expect(engine.last.problem.leaders).toEqual({ style: "straight" });
    expect(items.every((t) => typeof t.leaderPath === "string")).toBe(true);
  });

  it.skipIf(!cliEngine)("solves with the Rust engine", async () => {
    registerVegaTransform(vega as never, { engine: cliEngine! });
    const items = await run({ avoidMarks: ["trend"] });
    // Delta, in the corner of the view, has room only on a leader
    expect(items.map((t) => t.opacity)).toEqual([1, 1, 1, 0]);
    expect(items.every((t) => t.leaderPath === "")).toBe(true);
    // no label crosses the trend line at y = 100
    for (const t of items.filter((t) => t.opacity === 1)) {
      const y = t.y as number;
      expect(y - 11 * 0.8 > 100 || y + 11 * 0.2 < 100).toBe(true);
    }
    const withLeaders = await run({ avoidMarks: ["trend"], leaders: "straight" });
    expect(withLeaders.map((t) => t.opacity)).toEqual([1, 1, 1, 1]);
    expect(withLeaders[3]!.leaderPath).toMatch(/^M/);
  });
});
