// @vitest-environment jsdom
import cytoscape from "cytoscape";
import { place as corePlace, type LabelProblem, type LabelResult } from "@label-anything/core";
import { describe, expect, it, vi } from "vitest";
import { labelCytoscape } from "../src/cytoscape.js";
import type { Engine } from "../src/engine.js";
import { labelSigma, type SigmaLike } from "../src/sigma.js";
import { cliEngine, fakeEngine, overlaps } from "./engines.js";

function graph() {
  return cytoscape({
    headless: true,
    styleEnabled: true,
    layout: { name: "preset" },
    elements: [
      { data: { id: "a", label: "Alpha" }, position: { x: 0, y: 0 } },
      { data: { id: "b", label: "Beta" }, position: { x: 120, y: 0 } },
      { data: { id: "c", label: "Gamma" }, position: { x: 60, y: 80 } },
      { data: { id: "hub" }, position: { x: 60, y: 30 } },
      { data: { id: "ab", source: "a", target: "b" } },
      { data: { id: "ac", source: "a", target: "c" } },
    ],
    style: [
      { selector: "node", style: { label: "data(label)", width: 20, height: 20, "font-size": 12 } },
      { selector: "edge", style: { width: 2 } },
    ],
  });
}

describe("Cytoscape labels", () => {
  it("solves in model coordinates and positions Cytoscape's own labels", () => {
    const cy = graph();
    const engine = fakeEngine();
    const labels = labelCytoscape(cy as never, { engine, priority: (n) => (n.id() === "b" ? 10 : 1), measure: false });
    const { problem } = engine.last;
    expect(problem.canvas).toBeUndefined(); // unbounded: the solve does not depend on the viewport
    expect(problem.items.map((i) => [i.id, i.priority])).toEqual([["a", 1], ["b", 10], ["c", 1]]);
    expect(problem.items[0]!.anchor).toMatchObject({ x: 0, y: 0, mark: { shape: "circle", r: 10 } });
    expect(problem.items[0]!.label).toMatchObject({ type: "text", text: "Alpha", font: { size: 12 } });
    const vector = problem.obstacles!.vector!;
    expect(vector.find((v) => v.class === "nodes")!.shapes).toEqual([{ shape: "circle", r: 10, x: 60, y: 30 }]);
    expect(vector.find((v) => v.class === "edges")!.polylines!.length).toBe(2);
    expect(problem.avoid?.label).toMatchObject({ nodes: "hard" });
    // Cytoscape draws the labels as styled: no step may wrap or shrink them
    expect(problem.degrade).toEqual(["alternatives", "distant", "distant:2", "omit"]);
    const a = labels.result!.placements[0]!;
    const node = cy.getElementById("a");
    expect(node.style("text-valign")).toBe("center");
    expect(Number.parseFloat(node.style("text-margin-x"))).toBeCloseTo(a.box!.x + a.box!.w / 2, 6);
    labels.remove();
    expect(node.style("text-valign")).toBe("top"); // Cytoscape default again
    expect(Number.parseFloat(node.style("text-margin-x"))).toBe(0);
  });

  it("re-solves after graph changes", async () => {
    const cy = graph();
    const engine = fakeEngine();
    labelCytoscape(cy as never, { engine, debounce: 1, measure: false });
    cy.add({ data: { id: "d", label: "Delta" }, position: { x: 200, y: 50 } });
    await new Promise((r) => setTimeout(r, 20));
    expect(engine.calls.length).toBe(2);
    expect(engine.last.problem.items.map((i) => i.id)).toContain("d");
  });

  it.skipIf(!cliEngine)("solves with the Rust engine", () => {
    const cy = graph();
    const labels = labelCytoscape(cy as never, { engine: cliEngine!, measure: false });
    expect(labels.result!.placements.filter((p) => p.placed).length).toBe(3);
    expect(overlaps(labels.result!)).toEqual([]);
  });
});

function fakeSigma() {
  const nodes: Record<string, { x: number; y: number; size: number; label: string }> = {
    a: { x: 10, y: 10, size: 5, label: "Alpha" },
    b: { x: 100, y: 10, size: 5, label: "Beta" },
    c: { x: 50, y: 80, size: 5, label: "Gamma" },
  };
  const settings: Record<string, unknown> = { labelFont: "Arial", labelSize: 14, labelWeight: "normal", defaultDrawNodeLabel: () => {}, nodeReducer: null };
  const cam = new Map<string, () => void>();
  const camera = {
    x: 0,
    ratio: 1,
    on: (e: string, f: () => void) => cam.set(e, f),
    removeListener: (e: string) => cam.delete(e),
    getState: () => ({ ratio: camera.ratio, angle: 0 }),
  };
  const refreshed: Parameters<NonNullable<SigmaLike["refresh"]>>[] = [];
  const renderer: SigmaLike & { fire(): void; camera: typeof camera; refreshes(): number; refreshed: typeof refreshed; settings: typeof settings } = {
    settings,
    camera,
    getGraph: () => ({
      forEachNode: (f) => Object.entries(nodes).forEach(([k, v]) => f(k, { ...v })),
      forEachEdge: (f) => f("ab", {}, "a", "b"),
    }),
    getNodeDisplayData: (k) => nodes[k] && { ...nodes[k]! },
    framedGraphToViewport: (p) => ({ x: p.x + camera.x, y: p.y }),
    getDimensions: () => ({ width: 300, height: 200 }),
    getSetting: (k) => settings[k],
    setSetting: (k, v) => (settings[k] = v),
    getCamera: () => camera,
    on: () => undefined,
    refresh: (...args) => void refreshed.push(args),
    fire: () => cam.get("updated")?.(),
    refreshes: () => refreshed.length,
    refreshed,
  };
  return renderer;
}

describe("sigma labels", () => {
  it("solves only once sigma 3 has processed the changed settings", () => {
    const r = fakeSigma();
    // sigma 3: after a change of a setting, the display data have raw coordinates
    let processed = true;
    const { getNodeDisplayData, setSetting } = r;
    r.setSetting = (k, v) => ((processed = false), setSetting(k, v));
    r.refresh = () => (processed = true);
    r.getNodeDisplayData = (k) => ({ ...getNodeDisplayData(k)!, ...(processed ? {} : { x: 1e4, y: 1e4 }) });
    const labels = labelSigma(r, { engine: fakeEngine(), measure: false });
    expect(labels.result!.placements.map((p) => p.id)).toEqual(["a", "b", "c"]);
  });

  it("draws placed labels at the solved offset and hides the others", async () => {
    const r = fakeSigma();
    const engine = fakeEngine();
    const labels = labelSigma(r, { engine, debounce: 1, measure: false });
    const { problem } = engine.last;
    // the viewport is a window on the graph: 8 times the font size (14 px) beyond its edges
    expect(problem.canvas).toEqual({ width: 300, height: 200, overscan: 112 });
    expect(problem.items.map((i) => i.id)).toEqual(["a", "b", "c"]);
    expect(problem.obstacles!.vector![0]).toMatchObject({ class: "edges", polylines: [[[10, 10], [100, 10]]] });
    expect(r.refreshes()).toBe(2); // before the solve and after it
    const reducer = r.settings.nodeReducer as (k: string, d: object) => { forceLabel?: boolean; label?: string | null };
    expect(reducer("a", { label: "Alpha" }).forceLabel).toBe(true);
    // canvas drawing at the placed box, following the node
    const calls: [string, number, number][] = [];
    const ctx = { save() {}, restore() {}, fillText: (t: string, x: number, y: number) => calls.push([t, x, y]) } as unknown as CanvasRenderingContext2D;
    const draw = r.settings.defaultDrawNodeLabel as (c: CanvasRenderingContext2D, d: object, s: object) => void;
    const box = labels.result!.placements[0]!.box!;
    draw(ctx, { key: "a", x: 10, y: 10, size: 5 }, {});
    draw(ctx, { key: "a", x: 30, y: 10, size: 5 }, {});
    expect(calls[0]![1]).toBeCloseTo(box.x, 6);
    expect(calls[1]![1]).toBeCloseTo(box.x + 20, 6);
    // camera moves re-solve (debounced) with a warm start
    r.camera.x = 5;
    r.fire();
    await new Promise((res) => setTimeout(res, 20));
    expect(engine.calls.length).toBe(2);
    expect(engine.last.problem.warm_start?.placements.length).toBe(3);
    // the camera only panned: the labels are pinned; after a zoom they give way to more
    // important ones
    expect(engine.last.problem.warm_start?.pin).toBe(true);
    r.camera.ratio = 0.5;
    r.fire();
    await new Promise((res) => setTimeout(res, 20));
    expect(engine.calls.length).toBe(3);
    expect(engine.last.problem.warm_start?.pin).toBe("yield");
    labels.remove();
    expect(r.settings.nodeReducer).toBeNull();
  });

  it("moves labels smoothly into the places of a new solve once the camera rests", async () => {
    vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame", "performance", "setTimeout", "clearTimeout"] });
    try {
      const r = fakeSigma();
      const base = fakeEngine();
      let second = false;
      const engine = {
        place(problem: Parameters<typeof base.place>[0], options?: Parameters<typeof base.place>[1]) {
          const res = base.place(problem, options) as LabelResult;
          if (!second) return res;
          return { ...res, placements: res.placements.map((p) => (p.id === "a" ? { ...p, box: { ...p.box!, y: p.box!.y + 20 } } : p)) } as LabelResult;
        },
      };
      const labels = labelSigma(r, { engine, debounce: 1, measure: false });
      const draw = r.settings.defaultDrawNodeLabel as (c: CanvasRenderingContext2D, d: object, s: object) => void;
      const yAt = () => {
        let y = NaN;
        const ctx = { save() {}, restore() {}, fillText: (_t: string, _x: number, yy: number) => (y = yy) } as unknown as CanvasRenderingContext2D;
        draw(ctx, { key: "a", x: 10, y: 10, size: 5 }, {});
        return y;
      };
      const y0 = yAt();
      second = true;
      r.fire();
      vi.advanceTimersByTime(5); // the debounced solve
      // with a short delay, the camera may still move: nothing changes yet
      vi.advanceTimersByTime(40);
      expect(yAt()).toBeCloseTo(y0, 6);
      const refreshes = r.refreshes();
      vi.advanceTimersByTime(120);
      expect(r.refreshes()).toBeGreaterThan(refreshes + 3); // redrawn on animation frames
      expect(yAt()).toBeGreaterThan(y0 + 1);
      expect(yAt()).toBeLessThan(y0 + 20);
      vi.advanceTimersByTime(500);
      expect(yAt()).toBeCloseTo(y0 + 20, 6);
      labels.remove();
    } finally {
      vi.useRealTimers();
    }
  });

  it("has sigma process only the nodes and edges again whose labels come and go", () => {
    vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame", "performance", "setTimeout", "clearTimeout"] });
    try {
      const r = fakeSigma();
      let omitted: string[] = [];
      const engine: Engine = {
        place(problem, options) {
          const res = corePlace(problem as LabelProblem, options);
          return { ...res, placements: res.placements.map((p) => (omitted.includes(p.id) ? { ...p, placed: false } : p)) };
        },
      };
      const partial = (nodes: string[], edges: string[]) => [{ partialGraph: { nodes, edges }, skipIndexation: true }];
      const labels = labelSigma(r, { engine, debounce: 1, measure: false, edgeLabels: true, edgeText: () => "links" });
      expect(r.refreshed).toEqual([[], partial(["a", "b", "c"], ["ab"])]);
      omitted = ["b", "edge:ab"];
      r.fire();
      vi.advanceTimersByTime(2000);
      expect(r.refreshes()).toBeGreaterThan(5);
      // both labels fade out before they go; until then sigma only draws anew
      const changes = r.refreshed.slice(2).filter(([o]) => o!.partialGraph!.nodes!.length || o!.partialGraph!.edges!.length);
      expect(changes).toEqual([partial(["b"], ["ab"])]);
      // a node that left the graph: sigma refuses, and processes the whole graph
      const refresh = r.refresh!;
      r.refresh = (o) => {
        refresh(o);
        if (o?.partialGraph?.nodes?.length) throw new Error("not in the graph");
      };
      omitted = [];
      r.fire();
      vi.advanceTimersByTime(2000);
      const back = r.refreshed.map(([o]) => o).lastIndexOf(undefined);
      expect(r.refreshed[back - 1]).toEqual(partial(["b"], ["ab"]));
      labels.remove();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("edge labels", () => {
  function labeledGraph() {
    return cytoscape({
      headless: true,
      styleEnabled: true,
      layout: { name: "preset" },
      elements: [
        { data: { id: "a", label: "Alpha" }, position: { x: 0, y: 0 } },
        { data: { id: "b", label: "Beta" }, position: { x: 200, y: 100 } },
        { data: { id: "c", label: "Gamma" }, position: { x: 0, y: 160 } },
        { data: { id: "ab", source: "a", target: "b", label: "knows" } },
        { data: { id: "ac", source: "a", target: "c" } },
      ],
      style: [
        { selector: "node", style: { label: "data(label)", width: 20, height: 20, "font-size": 12 } },
        { selector: "edge", style: { width: 2, "font-size": 10 } },
        { selector: "edge[label]", style: { label: "data(label)" } },
      ],
    });
  }

  it("Cytoscape: an edge with a label is a line, and its label is moved and turned along it", () => {
    const cy = labeledGraph();
    let problem: { items: { id?: string; anchor: Record<string, unknown>; label: Record<string, unknown> }[] } | undefined;
    const engine = { place: (p: never, o: never) => ((problem = structuredClone(p)), corePlace(p, o)) };
    const labels = labelCytoscape(cy as never, { engine, measure: false });
    const item = problem!.items.find((i) => i.id === "ab")!;
    // (headless: the edge runs between the node centres)
    expect(item.anchor).toEqual({ type: "line", points: [[0, 0], [200, 100]], width: 2 });
    expect(item.label).toMatchObject({ type: "text", text: "knows", font: { size: 10 } });
    expect(problem!.items.some((i) => i.id === "ac")).toBe(false); // no label: an obstacle only
    const p = labels.result!.placements.find((q) => q.id === "ab")!;
    expect(p.placed).toBe(true);
    expect(p.model).toBe("internal");
    expect(p.rotation).toBeCloseTo((Math.atan2(100, 200) * 180) / Math.PI, 6);
    const edge = cy.getElementById("ab");
    // Cytoscape draws the label at the edge's midpoint plus the margins, turned about it
    expect(100 + Number.parseFloat(edge.style("text-margin-x"))).toBeCloseTo(p.box!.x + p.box!.w / 2, 6);
    expect(50 + Number.parseFloat(edge.style("text-margin-y"))).toBeCloseTo(p.box!.y + p.box!.h / 2, 6);
    expect((edge as unknown as { pstyle(name: string): { pfValue: number } }).pstyle("text-rotation").pfValue).toBeCloseTo((p.rotation! * Math.PI) / 180, 6);
    expect(overlaps(labels.result!)).toEqual([]);
    labels.remove();
    expect(Number.parseFloat(edge.style("text-margin-x"))).toBe(0);
    expect(edge.style("text-rotation")).toBe("none");
  });

  it("Cytoscape: edgeLabels: false leaves edge labels alone", () => {
    const cy = labeledGraph();
    const engine = fakeEngine();
    labelCytoscape(cy as never, { engine, measure: false, edgeLabels: false });
    expect(engine.last.problem.items.map((i) => i.id)).toEqual(["a", "b", "c"]);
    expect(cy.getElementById("ab").style("text-rotation")).toBe("none");
  });

  it("sigma: edge labels are lines between the nodes' outlines, drawn turned and following the edge", () => {
    const r = fakeSigma();
    let problem: { items: { id?: string; anchor: Record<string, unknown> }[] } | undefined;
    const engine = { place: (p: never, o: never) => ((problem = structuredClone(p)), corePlace(p, o)) };
    const labels = labelSigma(r, { engine, measure: false, edgeLabels: true, edgeText: () => "links" });
    expect(r.settings.renderEdgeLabels).toBe(true);
    const item = problem!.items.find((i) => i.id === "edge:ab")!;
    // from (10, 10) to (100, 10), less the node radius of 5 at either end
    expect(item.anchor).toEqual({ type: "line", points: [[15, 10], [95, 10]], width: 1 });
    const p = labels.result!.placements.find((q) => q.id === "edge:ab")!;
    expect(p.placed).toBe(true);
    expect(p.anchor).toEqual([55, 10]);
    const reducer = r.settings.edgeReducer as (k: string, d: object) => { forceLabel?: boolean; label?: string | null };
    expect(reducer("ab", { label: "links" }).forceLabel).toBe(true);
    expect(reducer("zz", { label: "x" }).label).toBeNull();
    const calls: [string, number, number][] = [];
    const ctx = { save() {}, restore() {}, translate() {}, rotate() {}, fillText: (t: string, x: number, y: number) => calls.push([t, x, y]) } as unknown as CanvasRenderingContext2D;
    const draw = r.settings.defaultDrawEdgeLabel as (c: CanvasRenderingContext2D, e: object, s: object, t: object, st: object) => void;
    draw(ctx, { key: "ab" }, { x: 10, y: 10 }, { x: 100, y: 10 }, {});
    draw(ctx, { key: "ab" }, { x: 10, y: 30 }, { x: 100, y: 30 }, {});
    expect(calls[0]![0]).toBe("links");
    expect(calls[0]![1]).toBeCloseTo(p.box!.x + (p.text!.x_offsets?.[0] ?? p.text!.x_offset ?? 0), 6);
    expect(calls[1]![2] - calls[0]![2]).toBeCloseTo(20, 6);
    labels.remove();
    expect(r.settings.edgeReducer).toBeNull();
    expect(r.settings.renderEdgeLabels).toBeUndefined();
  });
});
