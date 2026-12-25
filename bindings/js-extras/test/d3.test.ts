// @vitest-environment jsdom
import { select, selectAll } from "d3-selection";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { labelSelection, type SelectionLike } from "../src/d3.js";
import { snapshotSvg } from "../src/svg.js";
import { cliEngine, fakeEngine, overlaps } from "./engines.js";

const cities = [
  { name: "Bamberg", x: 40, y: 50, pop: 77 },
  { name: "Nuremberg", x: 60, y: 58, pop: 518 },
  { name: "Erlangen", x: 52, y: 40, pop: 117 },
  { name: "Würzburg", x: 150, y: 120, pop: 127 },
];

function chart(attrs: Record<string, string> = { width: "300", height: "200" }) {
  document.body.innerHTML = "";
  const svg = select(document.body).append("svg");
  for (const [k, v] of Object.entries(attrs)) svg.attr(k, v);
  svg.append("line").attr("x1", 0).attr("y1", 190).attr("x2", 300).attr("y2", 190).attr("stroke", "black");
  svg.append("text").attr("x", 10).attr("y", 15).text("Franconia");
  const dots = svg
    .append("g")
    .selectAll("circle")
    .data(cities)
    .join("circle")
    .attr("cx", (d) => d.x)
    .attr("cy", (d) => d.y)
    .attr("r", 3);
  return { svg, dots };
}

describe("labelSelection", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  it("turns the selection into items and the rest of the SVG into obstacles", () => {
    const { svg, dots } = chart();
    const engine = fakeEngine();
    const result = labelSelection(dots, (d) => d.name, { engine, priority: (d) => d.pop, font: { size: 10 } });
    const { problem } = engine.last;
    expect(problem.canvas).toEqual({ width: 300, height: 200 });
    const near = (v: number) => Math.round(v * 2) / 2;
    expect(problem.items.map((i) => [i.id, near((i.anchor as { x: number }).x), near((i.anchor as { y: number }).y), i.priority])).toEqual([
      ["0", 40, 50, 77],
      ["1", 60, 58, 518],
      ["2", 52, 40, 117],
      ["3", 150, 120, 127],
    ]);
    // the marks got ids in the snapshot (not in the page) for svg_id
    expect(problem.items.every((i) => typeof i.svg_id === "string" && i.svg_id.length > 0)).toBe(true);
    expect(dots.nodes().every((n) => !(n as Element).hasAttribute("id"))).toBe(true);
    const source = (problem.obstacles!.svg as { source: string; auto_mark_items: boolean }).source;
    expect((problem.obstacles!.svg as { auto_mark_items: boolean }).auto_mark_items).toBe(true);
    expect(source).toContain("Franconia");
    expect(problem.defaults?.font?.size).toBe(10);
    // drawn into a label group of the same svg
    const texts = svg.selectAll("g[data-la-labels] text").nodes() as SVGTextElement[];
    expect(texts.length).toBe(result.placements.filter((p) => p.placed).length);
    expect(texts[0]!.textContent).toBe("Bamberg");
  });

  it("takes priorities as a CSV file holds them, and names the item without a number", () => {
    const { dots } = chart();
    const engine = fakeEngine();
    const pops = ["77", "", null, 127];
    const prioritized = (priority: (d: (typeof cities)[number], i: number) => string | number | null | undefined) =>
      labelSelection(dots, (d) => d.name, { engine, id: (d) => d.name, priority });
    prioritized((_, i) => pops[i]);
    expect(engine.last.problem.items.map((i) => i.priority)).toEqual([77, undefined, undefined, 127]);
    expect(() => prioritized((d) => (d.name === "Erlangen" ? "n/a" : 1))).toThrow('the priority of item "Erlangen" is not a finite number: n/a');
  });

  it("inlines the rules of a stylesheet, for what is drawn only", () => {
    const { svg, dots } = chart();
    select(document.body).append("style").text("svg text, title { font-size: 7px } circle { opacity: 0.5; font-size: 7px }");
    dots.append("title").text((d) => d.name);
    const { source } = snapshotSvg(svg.node()!);
    expect(source).toMatch(/<text [^>]*style="[^"]*font-size: ?7px;[^"]*">Franconia/);
    expect(source).toMatch(/<circle [^>]*style="[^"]*opacity: ?0.5;"><title>Bamberg/);
  });

  it("re-labeling replaces the label group and leaves it out of the background", () => {
    const { svg, dots } = chart();
    const engine = fakeEngine();
    labelSelection(dots, (d) => d.name, { engine });
    labelSelection(dots, (d) => d.name, { engine });
    expect(svg.selectAll("g[data-la-labels]").size()).toBe(1);
    const source = (engine.last.problem.obstacles!.svg as { source: string }).source;
    expect(source).not.toContain("data-la-labels");
  });

  it("calls decorate for every label at every call", () => {
    const { dots } = chart();
    const decorate = vi.fn();
    const draw = () => labelSelection(dots, (d) => d.name, { engine: fakeEngine(), decorate }).placements.filter((p) => p.placed);
    const drawn = [...draw(), ...draw()].map((p) => p.id);
    expect(decorate.mock.calls.map(([, p]) => p.id)).toEqual(drawn);
  });

  it("draws above marks added since the last call, but leaves a given container in its place", () => {
    const { svg, dots } = chart();
    const engine = fakeEngine();
    labelSelection(dots, "name", { engine });
    svg.append("g").attr("class", "redrawn");
    labelSelection(dots, "name", { engine });
    expect(svg.node()!.lastElementChild!.hasAttribute("data-la-labels")).toBe(true);
    const container = svg.insert("g", ":first-child").node()!;
    labelSelection(dots, "name", { engine, container });
    expect(svg.node()!.firstElementChild).toBe(container);
  });

  it("an empty selection removes its labels and gives an empty result", () => {
    const { svg, dots } = chart();
    const texts = () => svg.selectAll("text.la-label").size();
    const none = () => svg.select("g").selectAll("circle").data([] as typeof cities).join("circle");
    labelSelection(dots, "name");
    expect(texts()).toBe(4);
    expect(labelSelection(none(), "name")).toMatchObject({ placements: [], stats: { total: 0 } });
    expect(texts()).toBe(0);
    // nothing tells which <svg> it is about
    expect(labelSelection(selectAll([]), "name").placements).toEqual([]);
    expect(() => labelSelection(select(document.body), () => "A")).toThrow("not inside an <svg>");
  });

  it("asks for one call per <svg>", () => {
    document.body.innerHTML = `<svg><circle r="4"/></svg><svg><circle r="4"/></svg>`;
    const label = (dots: SelectionLike<string>) => labelSelection(dots, (d) => d, { engine: fakeEngine() });
    const charts = selectAll<SVGSVGElement, unknown>("svg");
    expect(() => label(selectAll("circle").data(["Rome", "Oslo"]))).toThrow("the selection is in several <svg>s: call it once for each");
    expect(() => label(charts.selectAll("circle").data<string>([]))).toThrow("several <svg>s");
    charts.each(function () {
      label(select(this).selectAll("circle").data(["Rome"]));
    });
    expect(charts.selectAll("text").size()).toBe(2);
  });

  it("takes the font of the group it draws into", () => {
    const { svg, dots } = chart();
    const engine = fakeEngine();
    const container = svg.append("g").attr("style", "font: italic 700 15px Georgia").node()!;
    labelSelection(dots, (d) => d.name, { engine, container });
    expect(engine.last.problem.defaults?.font).toEqual({ family: "Georgia", size: 15, weight: 700, style: "italic" });
    labelSelection(dots, (d) => d.name, { engine, container, font: { size: 12, style: "normal" } });
    expect(engine.last.problem.defaults?.font).toEqual({ family: "Georgia", size: 12, weight: 700, style: "normal" });
  });

  it("maps a viewBox to viewport pixels and draws labels back in user units", () => {
    const { svg, dots } = chart({ width: "600", height: "400", viewBox: "0 0 300 200" });
    const engine = fakeEngine();
    labelSelection(dots, "name", { engine });
    const { problem } = engine.last;
    expect(problem.canvas).toEqual({ width: 600, height: 400 });
    // boxes come from the flattened outline (within the 0.25 px tolerance)
    const a = problem.items[0]!.anchor as { x: number; y: number };
    expect(Math.abs(a.x - 80)).toBeLessThan(0.25);
    expect(Math.abs(a.y - 100)).toBeLessThan(0.25);
    expect(svg.select("g[data-la-labels]").attr("transform")).toBe("matrix(0.5,0,0,0.5,0,0)");
  });

  it("draws only the result of the last call, whichever comes first", async () => {
    const { svg, dots } = chart();
    const waiting: (() => void)[] = [];
    const { place } = fakeEngine();
    const engine = { place: (...a: Parameters<typeof place>) => new Promise<ReturnType<typeof place>>((done) => waiting.push(() => done(place(...a)))) };
    const [first, second] = ["Old", "New"].map((name) => labelSelection(dots, () => name, { engine }));
    waiting[1]!();
    await second;
    waiting[0]!();
    expect((await first!).placements.length).toBe(4); // (the caller gets it all the same)
    expect(new Set(svg.selectAll("g[data-la-labels] text").nodes().map((t) => (t as Element).textContent))).toEqual(new Set(["New"]));
  });

  it("skips data without text and supports draw: false", () => {
    const { svg, dots } = chart();
    const engine = fakeEngine();
    labelSelection(dots, (d) => (d.pop > 100 ? d.name : null), { engine, draw: false });
    expect(engine.last.problem.items.map((i) => i.id)).toEqual(["1", "2", "3"]);
    expect(svg.selectAll("g[data-la-labels]").size()).toBe(0);
  });

  it("background: false keeps only the labeled marks", () => {
    const { dots } = chart();
    const engine = fakeEngine();
    labelSelection(dots, "name", { engine, background: false });
    expect(engine.last.problem.obstacles!.svg).toMatchObject({ classes: [{ selector: "*", class: "ignore" }] });
  });

  it.skipIf(!cliEngine)("solves with the Rust engine", () => {
    const { svg, dots } = chart();
    const result = labelSelection(dots, (d) => d.name, { engine: cliEngine!, priority: (d) => d.pop, preset: "scatter" });
    expect(result.placements.length).toBe(4);
    expect(result.placements.filter((p) => p.placed).length).toBeGreaterThanOrEqual(3);
    expect(overlaps(result)).toEqual([]);
    // labels avoid the title text, a hard obstacle
    const title = { x: 10, y: 15 - 0.8 * 16, w: 9 * 0.55 * 16, h: 16 };
    for (const p of result.placements) {
      if (!p.box) continue;
      const b = p.box;
      expect(b.x < title.x + title.w && title.x < b.x + b.w && b.y < title.y + title.h && title.y < b.y + b.h).toBe(false);
    }
    expect(svg.selectAll("g[data-la-labels] text").size()).toBe(result.placements.filter((p) => p.placed).length);
  });
});

describe("labelSelection along lines", () => {
  const links = [
    { id: "ab", relation: "knows", x1: 20, y1: 30, x2: 220, y2: 130 },
    { id: "bc", relation: "works with", x1: 220, y1: 130, x2: 60, y2: 170 },
  ];

  function graph() {
    document.body.innerHTML = "";
    const svg = select(document.body).append("svg").attr("width", 300).attr("height", 200);
    const lines = svg
      .append("g")
      .attr("stroke", "gray")
      .attr("stroke-width", 2)
      .selectAll("line")
      .data(links)
      .join("line")
      .attr("x1", (d) => d.x1)
      .attr("y1", (d) => d.y1)
      .attr("x2", (d) => d.x2)
      .attr("y2", (d) => d.y2);
    return { svg, lines };
  }

  it("labels line elements along their lines, turned to their direction", () => {
    const { svg, lines } = graph();
    const r = labelSelection(lines, (d) => d.relation, { id: (d) => d.id, along: true, measure: false });
    const [ab, bc] = r.placements;
    expect(ab!.placed && bc!.placed).toBe(true);
    expect(ab!.model).toBe("internal");
    expect(ab!.rotation).toBeCloseTo((Math.atan2(100, 200) * 180) / Math.PI, 6);
    // read from the left: the edge drawn from right to left is turned the other way
    expect(bc!.rotation).toBeCloseTo((Math.atan2(-40, 160) * 180) / Math.PI, 6);
    expect(ab!.anchor).toEqual([120, 80]);
    const g = svg.node()!.querySelector('g[data-id="ab"]')!;
    expect(g.getAttribute("transform")).toMatch(/^rotate\(26\.565 /);
  });

  it("without along, a line is a mark with its label beside it", () => {
    const { lines } = graph();
    const engine = fakeEngine();
    labelSelection(lines, (d) => d.relation, { engine, measure: false });
    expect(engine.last.problem.items.map((i) => i.anchor.type)).toEqual(["point", "point"]);
    labelSelection(lines, (d) => d.relation, { engine, along: (d) => d.id === "bc", measure: false });
    expect(engine.last.problem.items.map((i) => i.anchor.type)).toEqual(["point", "line"]);
    expect(engine.last.problem.items[1]!.anchor).toMatchObject({ points: [[220, 130], [60, 170]], width: 2 });
  });
});
