// @vitest-environment jsdom
import * as Plot from "@observablehq/plot";
import { describe, expect, it } from "vitest";
import type { LabelResult } from "@label-anything/core";
import { labelAnything, type LabelMarkOptions } from "../src/plot.js";
import { cliEngine, fakeEngine, overlaps } from "./engines.js";

const cars = [
  { name: "Alfa", power: 110, economy: 30 },
  { name: "Buick", power: 150, economy: 22 },
  { name: "Chevrolet", power: 152, economy: 21.5 },
  { name: "Dodge", power: 200, economy: 15 },
  { name: "Ford", power: 90, economy: 33 },
];

describe("labelAnything (Observable Plot mark)", () => {
  it("labels the data in plot pixels with earlier marks as obstacles", () => {
    const engine = fakeEngine();
    const svg = Plot.plot({
      width: 400,
      height: 300,
      marks: [
        Plot.dot(cars, { x: "power", y: "economy", r: 4 }),
        labelAnything(cars, { x: "power", y: "economy", text: "name", r: 4, engine, priority: (d) => d.power }),
      ],
    }) as unknown as SVGSVGElement;
    const { problem } = engine.last;
    expect(problem.canvas).toEqual({ width: 400, height: 300 });
    expect(problem.items.length).toBe(5);
    expect(problem.items[0]).toMatchObject({ id: "0", label: { type: "text", text: "Alfa" }, priority: 110, anchor: { mark: { shape: "circle", r: 4 } } });
    const dot = position(svg.querySelector("circle")!, "cx", "cy");
    expect((problem.items[0]!.anchor as { x: number }).x).toBeCloseTo(dot[0], 6);
    // the dots (and axes) drawn before are in the background
    const source = (problem.obstacles!.svg as { source: string }).source;
    expect(source.match(/<circle/g)?.length).toBe(5);
    expect(problem.defaults?.font).toMatchObject({ family: "system-ui, sans-serif", size: 10 });
    expect(svg.querySelectorAll("g[aria-label=labels] text").length).toBe(engine.calls.length && 5 - countUnplaced(engine));
  });

  it("asks for the priority of what is labeled: the groups of a transform, the rows of an iterator", () => {
    const engine = fakeEngine();
    const priority = (d: unknown) => (Array.isArray(d) ? d.length : (d as (typeof cars)[number]).power);
    const strong = { x: (d: (typeof cars)[number]) => d.power > 120, y: "economy", text: "name", engine, priority };
    Plot.plot({ marks: [labelAnything(cars, Plot.groupX({ y: "mean", text: "first" }, strong))] });
    expect(engine.last.problem.items.map((i) => i.priority)).toEqual([2, 3]);
    Plot.plot({ marks: [labelAnything(new Map(cars.map((d) => [d.name, d])).values(), { x: "power", y: "economy", text: "name", engine, priority })] });
    expect(engine.last.problem.items.map((i) => i.priority)).toEqual(cars.map((d) => d.power));
  });

  it("lets labels cover the grid, but not the axes and lines", () => {
    const engine = fakeEngine();
    const xy = { x: "power", y: "economy" };
    const svg = Plot.plot({ grid: true, marks: [Plot.lineY(cars, xy), labelAnything(cars, { ...xy, text: "name", engine })] });
    const labels = (s: string) => new Set(Array.from(s.matchAll(/aria-label="([^"]+)"/g), (m) => m[1]));
    expect(labels(svg.outerHTML)).toContain("x-grid");
    const seen = labels((engine.last.problem.obstacles!.svg as { source: string }).source);
    expect(seen).toContain("line");
    expect(seen).toContain("x-axis tick label");
    expect([...seen].filter((l) => l!.includes("grid"))).toEqual([]);
  });

  it("finds the marks of a plot with only x or only y", () => {
    const bars = Plot.barX(cars, { x: "power", y: "name" }); // (gives y a band scale)
    for (const options of [{ x: "power" }, { y: "economy" }, { x: "power", frameAnchor: "bottom" }, { y: "name", frameAnchor: "right" }] as Plot.DotOptions[]) {
      const engine = fakeEngine();
      const marks = [options.y === "economy" ? null : bars, Plot.dot(cars, options), labelAnything(cars, { ...options, text: "name", engine } as object)];
      const svg = Plot.plot({ width: 400, height: 200, marginTop: 5, marginLeft: 60, marks });
      const near = ([x, y]: number[]) => `${x!.toFixed(2)}, ${y!.toFixed(2)}`;
      const anchors = engine.last.problem.items.map(({ anchor }) => near([(anchor as { x: number }).x, (anchor as { y: number }).y]));
      expect(anchors).toEqual(Array.from(svg.querySelectorAll("circle"), (e) => near(position(e, "cx", "cy"))));
    }
  });

  it.each([
    { text: "n", fill: "side" },
    { text: "day", fill: "red", stroke: "white", strokeOpacity: 0.7, ariaLabel: "side" },
    { text: "note", lineWidth: 5, title: "side", href: (d: { side: string }) => `#${d.side}`, target: "_top" },
    { text: "note", lineWidth: 5, textOverflow: "ellipsis", opacity: 0.5, mixBlendMode: "multiply" },
  ] satisfies LabelMarkOptions<unknown>[])("draws its texts as Plot.text does: %o", (options) => {
    const rows = [
      { x: 1, y: 2, n: 12345.6, day: new Date("2024-02-01"), side: "north", note: "a rather long remark" },
      { x: 2, y: 9, n: 0.5, day: new Date("2024-03-01"), side: "south", note: "short" },
    ];
    const plot = (mark: Plot.Markish) => Plot.plot({ clip: true, marks: [mark] });
    const texts = (svg: Element) =>
      Array.from(svg.querySelectorAll("[aria-label=labels] text, [aria-label=text] text"), (t) => ({
        words: Array.from(t.querySelector("tspan") ? t.children : [t], (e) => e.firstChild!.nodeValue),
        title: t.querySelector("title")?.textContent,
        link: t.closest("a")?.outerHTML.replace(/>.*/, ""),
        name: t.getAttribute("aria-label"),
        blend: (t as SVGTextElement).style.getPropertyValue("mix-blend-mode"),
        ...Object.fromEntries(["fill", "stroke", "stroke-width", "stroke-opacity", "paint-order", "opacity"].map((a) => [a, t.closest(`[${a}]`)?.getAttribute(a)])),
      }));
    const svg = plot(labelAnything(rows, { x: "x", y: "y", ...options }));
    expect(texts(svg)).toEqual(texts(plot(Plot.text(rows, { x: "x", y: "y", ...options }))));
    expect(svg.querySelectorAll("[clip-path] .la-label").length).toBe(0); // those in the margins would be cut
  });

  it("measures the texts in the font of its options, else of the plot", () => {
    const font = (style: string, options: LabelMarkOptions<unknown>) => {
      const engine = fakeEngine();
      Plot.plot({ style, marks: [labelAnything(cars, { x: "power", y: "economy", text: "name", engine, ...options })] });
      return engine.last.problem.defaults!.font;
    };
    expect(font("font: italic 700 16px Georgia", {})).toEqual({ family: "Georgia", size: 16, weight: 700, style: "italic" });
    expect(font("font: 1.5em Georgia", { fontSize: "12px", monospace: true })).toEqual({ family: "ui-monospace, monospace", size: 12, weight: 400, style: "normal" });
    // @ts-expect-error the engine places the texts
    expect(() => labelAnything(cars, { rotate: 45 })).toThrow('the option "rotate" of Plot.text has no effect');
  });

  it("labels each facet in its own part of the plot, around everything drawn there", () => {
    const engine = fakeEngine();
    const rows = ["A", "B", "C"].flatMap((part) => ["D", "E"].flatMap((kind) => cars.map((d) => ({ ...d, part, kind }))));
    const xy = { x: "power", y: "economy", fx: "part", fy: "kind" };
    const svg = Plot.plot({ width: 600, height: 400, marks: [Plot.dot(rows, xy), labelAnything(rows, { ...xy, text: "name", engine })] });
    const positions = (selector: string, x: string, y: string) => Array.from(svg.querySelectorAll(selector), (e) => position(e, x, y));
    const dots = positions("circle", "cx", "cy");
    const texts = positions("g[aria-label=labels] text", "x", "y");
    expect(texts.length).toBeGreaterThan(12);
    // where the fake engine puts them: 5 px to the right of their dots
    expect(texts.filter(([x, y]) => !dots.some((d) => Math.hypot(x - d[0] - 5, y - d[1] - 3.5) < 0.02))).toEqual([]);
    let area = 0;
    for (const { problem } of engine.calls) {
      const [x, y, w, h] = problem.canvas!.region!;
      area += w * h;
      for (const { anchor } of problem.items as { anchor: { x: number; y: number } }[]) {
        expect(anchor.x > x && anchor.x < x + w && anchor.y > y && anchor.y < y + h).toBe(true);
      }
      const { source } = problem.obstacles!.svg as { source: string };
      expect(source.match(/<circle/g)?.length).toBe(30);
      expect(source).not.toContain("la-label"); // those of the facets before, which Plot has yet to move
    }
    expect(area).toBeCloseTo(600 * 400, 6);
  });

  it("fills in labels when an asynchronous engine answers", async () => {
    const fake = fakeEngine();
    const engine = { place: (p: never, o: never) => Promise.resolve(fake.place(p, o)) };
    let got: LabelResult | undefined;
    const svg = Plot.plot({
      marks: [labelAnything(cars, { x: "power", y: "economy", text: "name", engine, onResult: (r) => (got = r) })],
    }) as unknown as SVGSVGElement;
    expect(svg.querySelectorAll("g[aria-label=labels] text").length).toBe(0);
    await new Promise((r) => setTimeout(r, 0));
    expect(got).toBeDefined();
    expect(svg.querySelectorAll("g[aria-label=labels] text").length).toBeGreaterThan(0);
  });

  it.skipIf(!cliEngine)("solves with the Rust engine", () => {
    let result: LabelResult | undefined;
    Plot.plot({
      width: 400,
      height: 300,
      marks: [
        Plot.dot(cars, { x: "power", y: "economy" }),
        labelAnything(cars, { x: "power", y: "economy", text: "name", engine: cliEngine!, onResult: (r) => (result = r) }),
      ],
    });
    expect(result!.placements.filter((p) => p.placed).length).toBe(5);
    expect(overlaps(result!)).toEqual([]);
  });
});

/** Where in the plot an element is that has its place in the attributes `x` and `y`. */
function position(el: Element, x: string, y: string): [number, number] {
  const at: [number, number] = [Number(el.getAttribute(x) ?? 0), Number(el.getAttribute(y) ?? 0)];
  for (let e: Element | null = el; e; e = e.parentElement) {
    const m = /translate\(([-\d.e]+),([-\d.e]+)\)/.exec(e.getAttribute("transform") ?? "");
    if (m) {
      at[0] += Number(m[1]);
      at[1] += Number(m[2]);
    }
  }
  return at;
}

function countUnplaced(engine: ReturnType<typeof fakeEngine>): number {
  return engine.place(engine.last.problem, engine.last.options).placements.filter((p) => !p.placed).length;
}
