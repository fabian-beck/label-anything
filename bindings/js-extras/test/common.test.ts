// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { place, type LabelResult, type PlacedLabel } from "@label-anything/core";
import { LatestRunner, resolveEngine, setDefaultEngine, type AsyncEngine } from "../src/engine.js";
import { buildProblem, keepHostText, labelOf, resolveFont, type LabelOptions } from "../src/options.js";
import { followAnchors, leaderPath, readingLines, renderLabels, type RenderOptions } from "../src/render.js";
import { LabelMemory } from "../src/stable.js";
import { fakeEngine, placedLabel, textInfo } from "./engines.js";

const font = resolveFont({ family: "Arial", size: 10 });

describe("buildProblem", () => {
  const base = { canvas: { width: 100, height: 80 }, items: [] };

  it("sets the font and merges the option sections", () => {
    const p = buildProblem(base, { preset: "scatter", canvasPadding: 3, avoid: { label: { points: 0.5 } } }, font);
    expect(p.defaults?.font).toEqual({ family: "Arial", size: 10, weight: 400, style: "normal" });
    expect(p.preset).toBe("scatter");
    expect(p.canvas).toEqual({ width: 100, height: 80, padding: 3 });
    expect(p.avoid).toEqual({ label: { points: 0.5 } });
  });

  it("turns a leader style into distant labels and false into none", () => {
    expect(buildProblem(base, { leaders: "elbow" }, font)).toMatchObject({
      leaders: { style: "elbow" },
      placement: { models: ["adjacent", "slider", "distant"] },
    });
    const off = buildProblem(base, { leaders: false, placement: { models: ["adjacent", "distant", "boundary"] } }, font);
    expect(off.placement?.models).toEqual(["adjacent"]);
    // a crowd: some labels find room only on a leader
    const items = Array.from({ length: 15 }, (_, i) => ({
      id: `i${i}`,
      anchor: { type: "point" as const, x: 100 + ((i * 37) % 50), y: 100 + ((i * 23) % 40) },
      label: { type: "text" as const, text: `Name ${i}` },
    }));
    const crowd = { ...base, canvas: { width: 300, height: 240 }, items };
    const leaders = (o: LabelOptions) => place(buildProblem(crowd, o, font)).placements.filter((p) => p.leader).length;
    expect(leaders({})).toBeGreaterThan(0);
    expect(leaders({ leaders: false })).toBe(0);
  });

  it("applies `problem` last and takes a priority section", () => {
    const p = buildProblem(base, { priority: { omission: "prefix" }, problem: { canvas: { width: 5, height: 5 } } }, font);
    expect(p.priority).toEqual({ omission: "prefix" });
    expect(p.canvas).toEqual({ width: 5, height: 5 });
    // (its defaults leave the helper's font, in which the labels are drawn)
    const { defaults } = buildProblem(base, { problem: { defaults: { padding: 2, font: { file: "Arial.woff2" } } } }, font);
    expect(defaults).toEqual({ padding: 2, font: { family: "Arial", size: 10, weight: 400, style: "normal", file: "Arial.woff2" } });
  });

  it("lets important labels cover the dots of less important items when there is a priority", () => {
    expect(buildProblem(base, {}, font).avoid).toBeUndefined();
    const item = { anchor: { type: "point" as const, x: 1, y: 1 }, label: { type: "text" as const, text: "A" }, priority: 3 };
    expect(buildProblem({ ...base, items: [item] }, {}, font).avoid).toEqual({
      label: { lower_items: 10 },
      leader: { lower_items: 2.5 },
    });
    const own = buildProblem(base, { priority: { omission: "strict" }, avoid: { label: { lower_items: "hard", ink: 1 } } }, font);
    expect(own.avoid).toEqual({ label: { lower_items: "hard", ink: 1 }, leader: { lower_items: 2.5 } });
  });

  it("keeps host-drawn text as it is: no wrap, truncate or shrink steps", () => {
    expect(keepHostText({ ...base }).degrade).toEqual(["alternatives", "distant", "distant:2", "omit"]);
    expect(keepHostText({ ...base, degrade: ["wrap", "truncate", "shrink:0.9", "distant", "omit"] }).degrade).toEqual(["distant", "omit"]);
  });
});

describe("labelOf", () => {
  it("accepts accessors, field names and label objects", () => {
    expect(labelOf({ text: (d: { n: string }) => d.n }, { n: "A" }, 0)).toEqual({ type: "text", text: "A" });
    expect(labelOf({ text: "name" }, { name: 7 }, 0)).toEqual({ type: "text", text: "7" });
    expect(labelOf({ text: () => ({ type: "box", width: 3, height: 4 }) }, {}, 0)).toEqual({ type: "box", width: 3, height: 4 });
    expect(labelOf({ text: () => "" }, {}, 0)).toBeNull();
  });
});

describe("engines", () => {
  it("uses the default engine when none is given", () => {
    const e = fakeEngine();
    setDefaultEngine(e);
    try {
      expect(resolveEngine()).toBe(e);
    } finally {
      setDefaultEngine(undefined);
    }
  });

  /** An engine whose solves end when told to, and what the runner showed of them. */
  function slowRunner() {
    const fake = fakeEngine();
    const running: { end(): void; fail(e: Error): void; signal: AbortSignal }[] = [];
    const slow: AsyncEngine = {
      place: (p, o) =>
        new Promise<LabelResult>((res, rej) => running.push({ end: () => res(fake.place(p, o)), fail: rej, signal: o!.signal as AbortSignal })),
    };
    const runner = new LatestRunner(slow);
    const log: string[] = [];
    const run = (n: number) =>
      runner.run(
        () => {
          log.push(`prepare ${n}`);
          return { problem: { canvas: { width: 10, height: 10 }, items: [] }, onResult: () => log.push(`show ${n}`) };
        },
        (e) => log.push(`${n}: ${(e as Error).message}`),
      );
    return { runner, running, log, run };
  }
  const settle = () => new Promise((r) => setTimeout(r, 0));

  it("shows every solve that ran and then solves the newest view", async () => {
    const { runner, running, log, run } = slowRunner();
    run(1);
    run(2);
    run(3);
    expect(runner.busy).toBe(true);
    expect(running[0]!.signal.aborted).toBe(false);
    running[0]!.end();
    await settle();
    expect(log).toEqual(["prepare 1", "show 1", "prepare 3"]); // 2 was overtaken while it waited
    running[1]!.end();
    await settle();
    expect(log.at(-1)).toBe("show 3");
    expect(runner.busy).toBe(false);
  });

  it("goes on after a failed solve", async () => {
    const { running, log, run } = slowRunner();
    run(1);
    run(2);
    running[0]!.fail(new Error("no"));
    await settle();
    expect(log).toEqual(["prepare 1", "1: no", "prepare 2"]);
  });

  it("cancel aborts the running solve and drops the waiting one", async () => {
    const { runner, running, log, run } = slowRunner();
    run(1);
    run(2);
    runner.cancel();
    expect(running[0]!.signal.aborted).toBe(true);
    running[0]!.end();
    await settle();
    expect(log).toEqual(["prepare 1"]);
    run(3);
    expect(log.at(-1)).toBe("prepare 3");
  });
});

const alpha = placedLabel("a", { x: 10, y: 20, w: 30, h: 12 }, {
  text: textInfo({ lines: ["Alpha"], baseline_offsets: [9.5], x_offset: 1, font_size: 10 }),
  leader: { points: [[0, 0], [5, 5], [10, 26]], style: "straight", port: [10, 26] },
});
const beta = placedLabel("b", { x: 50, y: 50, w: 20, h: 24 }, {
  text: textInfo({ lines: ["Be", "ta"], baseline_offsets: [9.5, 21.5], x_offset: 1, font_size: 12 }),
});
const result: LabelResult = {
  version: "1",
  placements: [alpha, beta, { id: "c", placed: false, reason: "omitted_by_priority" }],
  stats: {} as LabelResult["stats"],
};

describe("renderLabels", () => {
  it("draws texts (with tspans for several lines) above leaders", () => {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    const g = document.createElementNS("http://www.w3.org/2000/svg", "g");
    svg.appendChild(g);
    renderLabels(g, result, { font, halo: "white" });
    const texts = g.querySelectorAll("text");
    expect(texts.length).toBe(2);
    expect(texts[0]!.getAttribute("x")).toBe("11");
    expect(texts[0]!.getAttribute("y")).toBe("29.5");
    expect(texts[0]!.textContent).toBe("Alpha");
    expect(texts[1]!.getAttribute("font-size")).toBe("12");
    expect(Array.from(texts[1]!.querySelectorAll("tspan")).map((t) => t.getAttribute("y"))).toEqual(["59.5", "71.5"]);
    expect(g.querySelectorAll("path.la-leader").length).toBe(1);
    expect(g.firstElementChild!.getAttribute("class")).toBe("la-leaders");
    expect(g.lastElementChild!.getAttribute("stroke")).toBe("white");
    // the boxes start at x: inherited alignment (e.g. Observable Plot's) must not apply
    expect(g.lastElementChild!.getAttribute("text-anchor")).toBe("start");
    expect(g.lastElementChild!.getAttribute("dominant-baseline")).toBe("alphabetic");
    renderLabels(g, { ...result, placements: [] }, { font });
    expect(g.querySelectorAll("text").length).toBe(0);
  });

  it("keeps the words of a wrapped text apart, for the search in the page and the clipboard", () => {
    const g = document.createElementNS("http://www.w3.org/2000/svg", "g");
    const textOf = (...lines: string[]) => {
      renderLabels(g, { ...result, placements: [{ ...beta, text: textInfo({ ...beta.text, lines }) }] }, { font });
      return g.textContent;
    };
    expect(textOf("United Kingdom", "of Britain")).toBe("United Kingdom of Britain");
    expect(textOf("1990 -", "2000")).toBe("1990 - 2000");
    expect(textOf("Baden-", "Württemberg")).toBe("Baden-Württemberg");
    expect(textOf("東京", "都庁")).toBe("東京都庁");
  });

  it("draws the texts as they were measured, whatever the page's style sheets say", () => {
    document.body.innerHTML = `<style>text { font: 20px Georgia; letter-spacing: 2px; text-anchor: middle; text-transform: uppercase; direction: rtl }</style><svg><g/></svg>`;
    const g = document.querySelector("g")!;
    const italic = textInfo({ ...beta.text, lines: ["Be", "ta"], font_family: "Courier", font_weight: 700, font_style: "italic" });
    renderLabels(g, { ...result, placements: [alpha, { ...beta, text: italic }] }, { font });
    const drawn = Array.from(g.querySelectorAll("text"), (t) => {
      const css = getComputedStyle(t);
      return [css.font, css.letterSpacing, css.getPropertyValue("text-anchor"), css.textTransform, css.direction];
    });
    expect(drawn).toEqual([
      ["400 10px Arial", "0", "start", "none", "ltr"],
      ["italic 700 12px Courier", "0", "start", "none", "ltr"],
    ]);
    // without CSS, by the attributes
    expect(g.querySelectorAll("text")[1]!.getAttribute("font-family")).toBe("Courier");
  });

  it("holds against rules for every element and for icons, also those with !important", () => {
    document.body.innerHTML = `<style>* { font-family: Georgia; letter-spacing: 1px; transition: all 1s } text { font-size: 20px !important } path { fill: black; stroke: red }</style><svg><g/></svg>`;
    const g = document.querySelector("g")!;
    renderLabels(g, result, { font });
    const css = (selector: string) => getComputedStyle(g.querySelector(selector)!);
    for (const lines of ["text", "tspan"]) expect([css(lines).fontFamily, css(lines).letterSpacing]).toEqual(["Arial", "0"]);
    expect(g.querySelector("text")!.style.getPropertyPriority("letter-spacing")).toBe("important");
    expect([css(".la-item").transition, css(".la-leader").transition]).toEqual(["none", "none"]);
    expect([css(".la-leader").getPropertyValue("fill"), css(".la-leader").getPropertyValue("stroke")]).toEqual(["none", "red"]); // (the colour is the page's)
  });

  it("reads all lines of a label in the direction of its first letter", () => {
    const [right, left] = ["\u200F", "\u200E"];
    expect(readingLines(["مصر"])).toEqual(["مصر"]);
    expect(readingLines(["مصر", "1990–1975", "(مصر) 3", "Apple"])).toEqual(["مصر", `${right}1990–1975`, "(مصر) 3", `${right}Apple`]);
    expect(readingLines(["12 %", "ירושלים"])).toEqual([`${right}12 %`, "ירושלים"]);
    expect(readingLines(["Growth in", "مصر 2024", "2025"])).toEqual(["Growth in", `${left}مصر 2024`, "2025"]);
  });

  it("draws the texts of a problem that names no font in the caller's", () => {
    const g = document.createElementNS("http://www.w3.org/2000/svg", "g");
    const items = [{ id: "a", anchor: { type: "point" as const, x: 50, y: 50 }, label: { type: "text" as const, text: "Alpha" } }];
    renderLabels(g, place({ canvas: { width: 100, height: 100 }, items }), { font });
    expect(g.querySelector("text")!.style.fontFamily).toBe("Arial");
  });

  it("dims labels and leaders that fade", () => {
    const g = document.createElementNS("http://www.w3.org/2000/svg", "g");
    renderLabels(g, result, { font, opacity: new Map([["a", 0.5]]), leaderOpacity: new Map([["a", 0.25]]) });
    expect(g.querySelector('g[data-id="a"]')!.getAttribute("opacity")).toBe("0.5");
    expect(g.querySelector('path[data-id="a"]')!.getAttribute("opacity")).toBe("0.25");
    expect(g.querySelector('g[data-id="b"]')!.hasAttribute("opacity")).toBe(false);
  });

  it("keeps the element of a label that only moves, with what decorate added", () => {
    const g = document.createElementNS("http://www.w3.org/2000/svg", "g");
    const decorate = vi.fn();
    const [a, b] = [alpha, beta];
    let first: Element[] = [];
    /** Draws these labels: which of the first elements they have. */
    const draw = (placements: PlacedLabel[], more: Partial<RenderOptions> = {}) => {
      renderLabels(g, { ...result, placements }, { font, decorate, ...more });
      const items = Array.from(g.querySelectorAll(".la-item"));
      if (!first.length) first = items;
      return items.map((e) => first.indexOf(e));
    };
    draw([a, b]);
    expect(decorate.mock.calls.map((c) => c[1].id)).toEqual(["a", "b"]);
    // (a new label stands where it is in the result, the others do not move for it)
    const moved = { ...a, box: { ...a.box, x: 15, y: 17.5 }, rotation: 30 };
    expect(draw([moved, { ...b, id: "new" }, b], { opacity: new Map([["a", 0.5]]) })).toEqual([0, -1, 1]);
    expect(first[0]!.getAttribute("transform")).toBe("translate(5 -2.5) rotate(30 25 26)");
    expect(first[0]!.getAttribute("opacity")).toBe("0.5");
    expect(draw([a, b])).toEqual([0, 1]);
    expect(first[0]!.getAttributeNames()).toEqual(["class", "data-id", "style"]);
    expect(decorate).toHaveBeenCalledTimes(3);
    // another text and another side of the item make another element, another function makes all anew
    expect(draw([{ ...a, text: textInfo({ ...a.text, lines: ["Omega"] }) }, { ...b, anchor_side: "internal" }])).toEqual([-1, -1]);
    expect(decorate).toHaveBeenCalledTimes(5);
    first = [];
    draw([a, b]);
    expect(draw([a, b], { decorate: () => {} })).toEqual([-1, -1]);
  });

  it("changes the leaders that are there, for the frames of a moving view", () => {
    const g = document.createElementNS("http://www.w3.org/2000/svg", "g");
    const [a, b] = [alpha, beta];
    const led: PlacedLabel = { ...b, leader: { points: [[55, 10], [60, 10]], style: "straight", port: [60, 10] } };
    /** Draws these labels: their leaders, which are as in a new drawing. */
    const draw = (placements: PlacedLabel[], more: Partial<RenderOptions> = {}) => {
      const fresh = g.cloneNode() as SVGGElement;
      for (const into of [fresh, g]) renderLabels(into, { ...result, placements }, { font, ...more });
      expect(g.querySelector(".la-leaders")!.isEqualNode(fresh.querySelector(".la-leaders"))).toBe(true);
      expect(Array.from(g.querySelectorAll("text"), (t) => t.textContent)).toEqual(Array.from(fresh.querySelectorAll("text"), (t) => t.textContent));
      return [...g.querySelectorAll("path")];
    };
    const [first, second] = draw([a, led]);
    const moved: PlacedLabel = { ...a, leader: { points: [[0, 0], [9, 9]], style: "straight", port: [9, 9] } };
    expect(draw([led, moved], { opacity: new Map([["a", 0.5]]) })).toEqual([second, first]);
    expect(draw([{ ...a, leader: null }, led])).toEqual([second]);
    expect(draw([a, { ...led, text: a.text }])[1]).toBe(second);
  });

  it("writes leader paths, curves and underlines", () => {
    expect(leaderPath({ points: [[0, 0], [1.234, 2]], style: "straight", port: [1.234, 2] })).toBe("M0,0L1.23,2");
    expect(
      leaderPath({ points: [[0, 0], [2, 2]], style: "curved", port: [2, 2], curve: [[0, 0], [1, 0], [2, 2]], underline: [[2, 2], [9, 2]] }),
    ).toBe("M0,0Q1,0 2,2M2,2L9,2");
  });
});

describe("following anchors", () => {
  it("moves labels and leaders with their anchors and hides vanished ones", () => {
    const before = new Map([["a", [0, 0] as const], ["b", [50, 50] as const]]);
    const after = new Map([["a", [3, 4] as const]]);
    const moved = followAnchors(result, before, after);
    expect(moved.placements[0]!.box).toEqual({ x: 13, y: 24, w: 30, h: 12 });
    expect(moved.placements[0]!.leader!.points[2]).toEqual([13, 30]);
    expect(moved.placements[1]!.placed).toBe(false);
  });

  it("warm-starts from the previous result at the new anchor positions", () => {
    const m = new LabelMemory();
    expect(m.warmStart(new Map())).toBeUndefined();
    m.remember(result, new Map([["a", [0, 0] as const], ["c", [1, 1] as const]]));
    expect(m.warmStart(new Map([["a", [10, -5] as const], ["c", [2, 2] as const]]))).toEqual({
      placements: [
        { id: "a", placed: true, box: { x: 20, y: 15, w: 30, h: 12 }, model: "adjacent", leader: { points: [[10, -5], [15, 0], [20, 21]], style: "straight" } },
        { id: "c", placed: false },
      ],
    });
  });

  // (the engine pins a label, `warm_start.pin`, only as the box it was: turned, on its leader)
  it("a warm start keeps a label's rotation and moves its leader along", () => {
    const m = new LabelMemory();
    const turned = {
      ...result,
      placements: [
        { id: "t", placed: true, box: { x: 10, y: 20, w: 30, h: 12 }, rotation: -45 },
        { id: "l", placed: true, box: { x: 60, y: 20, w: 30, h: 12 }, leader: { points: [[50, 50], [60, 32]], style: "straight", port: [60, 32] } },
      ],
    } as unknown as typeof result;
    m.remember(turned, new Map([["t", [0, 0] as const], ["l", [50, 50] as const]]));
    expect(m.warmStart(new Map([["t", [5, 5] as const], ["l", [40, 60] as const]]))).toEqual({
      placements: [
        { id: "t", placed: true, box: { x: 15, y: 25, w: 30, h: 12 }, rotation: -45 },
        { id: "l", placed: true, box: { x: 50, y: 30, w: 30, h: 12 }, leader: { points: [[40, 60], [50, 42]], style: "straight" } },
      ],
    });
    // a boundary label moves along its margin only, with all that belongs to its leader
    const column = {
      ...result,
      placements: [
        {
          id: "m",
          placed: true,
          model: "boundary",
          box: { x: 4, y: 20, w: 30, h: 12 },
          leader: { points: [[60, 40], [34, 26]], style: "curved", port: [34, 26], curve: [[60, 40], [50, 30], [34, 26]] },
        },
      ],
    } as unknown as typeof result;
    m.remember(column, new Map([["m", [60, 40] as const]]));
    expect(m.warmStart(new Map([["m", [70, 45] as const]]))!.placements).toEqual([
      {
        id: "m",
        placed: true,
        model: "boundary",
        box: { x: 4, y: 25, w: 30, h: 12 },
        leader: { points: [[60, 45], [34, 31]], style: "curved", curve: [[60, 45], [50, 35], [34, 31]] },
      },
    ]);
    // the label of a group takes the leaders of all members along
    const group = {
      ...result,
      placements: [
        {
          id: "g",
          placed: true,
          model: "distant",
          box: { x: 10, y: 10, w: 30, h: 12 },
          leader: { points: [[20, 40], [20, 22]], style: "straight", port: [20, 22], member: "g" },
          leaders: [
            { points: [[20, 40], [20, 22]], style: "straight", port: [20, 22], member: "g" },
            { points: [[35, 45], [35, 22]], style: "straight", port: [35, 22], member: "h" },
          ],
        },
      ],
    } as unknown as typeof result;
    m.remember(group, new Map([["g", [20, 40] as const]]));
    expect(m.warmStart(new Map([["g", [22, 41] as const]]))!.placements[0]!.leaders).toEqual([
      { points: [[22, 41], [22, 23]], style: "straight" },
      { points: [[37, 46], [37, 23]], style: "straight" },
    ]);
    m.remember(turned, new Map([["t", [0, 0] as const], ["l", [50, 50] as const]]));
    // pinned: after a pan every label; after a zoom those that sit at their items, while
    // one on a leader is free to take a better place
    const now = new Map([["t", [5, 5] as const], ["l", [40, 60] as const]]);
    const panned = m.warmStart(now, true)!;
    expect(panned.pin).toBe(true);
    expect(panned.placements.some((p) => "pin" in p)).toBe(false);
    const zoomed = m.warmStart(now, "yield")!;
    expect(zoomed.pin).toBe("yield");
    expect(zoomed.placements.map((p) => [p.id, p.pin])).toEqual([["t", undefined], ["l", false]]);
    expect(m.warmStart(now, false)!.pin).toBeUndefined();
  });
});
