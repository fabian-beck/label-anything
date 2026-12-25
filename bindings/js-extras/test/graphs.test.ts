// @vitest-environment jsdom
import cytoscape from "cytoscape";
import { MultiGraph } from "graphology";
import type { Sigma } from "sigma";
import { place as corePlace, type LabelProblem, type LabelResult } from "@label-anything/core";
import { describe, expect, expectTypeOf, it, vi } from "vitest";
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
    cy.getElementById("c").select();
    const labels = labelCytoscape(cy, { engine, priority: (n) => (n.selected() ? 100 : n.degree()), text: (n) => n.data("label"), measure: false });
    const { problem } = engine.last;
    expect(problem.canvas).toBeUndefined(); // unbounded: the solve does not depend on the viewport
    expect(problem.items.map((i) => [i.id, i.priority])).toEqual([["a", 2], ["b", 1], ["c", 100]]);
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

  it("hides a label that the app has no text for", () => {
    const cy = graph();
    let named = ["a"];
    const labels = labelCytoscape(cy, { engine: fakeEngine(), text: (n) => (named.includes(n.id()) ? n.data("label") : null), measure: false });
    const opacity = () => ["a", "b", "hub"].map((id) => Number(cy.getElementById(id).style("text-opacity")));
    expect(opacity()).toEqual([1, 0, 1]);
    named = ["b"];
    labels.update();
    expect(opacity()).toEqual([0, 1, 1]);
    labels.remove();
    expect(opacity()).toEqual([1, 1, 1]);
  });

  it("re-solves after graph changes", async () => {
    const cy = graph();
    const engine = fakeEngine();
    labelCytoscape(cy, { engine, debounce: 1, measure: false });
    cy.add({ data: { id: "d", label: "Delta" }, position: { x: 200, y: 50 } });
    await new Promise((r) => setTimeout(r, 20));
    expect(engine.calls.length).toBe(2);
    expect(engine.last.problem.items.map((i) => i.id)).toContain("d");
    cy.getElementById("d").move({ parent: "hub" });
    await new Promise((r) => setTimeout(r, 20));
    expect(engine.calls.length).toBe(3);
  });

  it("starts from its last result, so that a name keeps its place beside its node", () => {
    const cy = graph();
    const engine = fakeEngine();
    const labels = labelCytoscape(cy, { engine, measure: false });
    const { x, y, w, h } = labels.result!.placements[1]!.box!;
    cy.getElementById("b").position({ x: 150, y: 10 });
    labels.update();
    expect(engine.last.problem.warm_start!.placements[1]).toMatchObject({ id: "b", placed: true, box: { x: x + 30, y: y + 10, w, h } });
  });

  it("gives every element the styles back that the app has set", () => {
    const cy = graph();
    const [a, b] = [cy.getElementById("a"), cy.getElementById("b")];
    a.style({ "text-valign": "bottom", "text-margin-y": 6 });
    const engine = fakeEngine();
    labelCytoscape(cy, { engine, measure: false });
    const labels = labelCytoscape(cy, { engine, measure: false }); // in place of the first
    expect(a.style("text-valign")).toBe("center");
    b.style("display", "none");
    labels.update();
    labels.remove();
    b.style("display", "element");
    labels.update();
    expect([a, b].map((n) => n.style("text-valign"))).toEqual(["bottom", "top"]);
    expect([a, b].map((n) => Number.parseFloat(n.style("text-margin-y")))).toEqual([6, 0]);
    expect(Number.parseFloat(b.style("text-margin-x"))).toBe(0);
  });

  it("ends with the graph", async () => {
    const cy = graph();
    const engine = fakeEngine();
    const labels = labelCytoscape(cy, { engine, debounce: 1, measure: false });
    cy.add({ data: { id: "d", label: "Delta" } });
    cy.destroy();
    await new Promise((r) => setTimeout(r, 20));
    labels.update();
    labels.remove();
    expect(engine.calls.length).toBe(1);
  });

  it("names a group on its top edge, and the nodes in it where they are", () => {
    const cy = cytoscape({
      headless: true,
      styleEnabled: true,
      layout: { name: "preset" },
      elements: [
        { data: { id: "g", label: "Backend" } },
        { data: { id: "h" } }, // a group without a name
        { data: { id: "a", label: "Alpha", parent: "g" }, position: { x: 0, y: 0 } },
        { data: { id: "b", label: "Beta", parent: "h" }, position: { x: 200, y: 0 } },
      ],
      style: [
        { selector: "node", style: { label: "data(label)", width: 20, height: 20, "border-width": 2 } },
        { selector: ":parent", style: { padding: "30px" } },
      ],
    });
    let problem!: LabelProblem;
    const labels = labelCytoscape(cy, { engine: { place: (p, o) => corePlace((problem = p as LabelProblem), o) }, measure: false });
    expect(problem.items.map((i) => i.id)).toEqual(["g", "a", "b"]);
    // the middle of the frame's line: 11 px for the node, 1 that Cytoscape adds, 30 for the padding
    const top = -42;
    expect(problem.items[0]!.anchor).toMatchObject({ type: "line", points: [[-43, top], [43, top]], width: 2 });
    expect(problem.obstacles).toBeUndefined(); // the frames are none
    // Cytoscape moves the name along with the edge, on which its text stands
    const g = cy.getElementById("g");
    const expectMargin = (lines: number) => {
      const box = labels.result!.placements[0]!.box!;
      expect(Number.parseFloat(g.style("text-margin-y"))).toBeCloseTo(box.y + box.h / 2 - (top - lines / 2), 6);
    };
    expect(g.style("text-valign")).toBe("top");
    expectMargin(16);
    // with a renderer it keeps the size of the drawn name: a background's, and the height of the lines
    const size = { w: 70, h: 30 };
    const kept = { labelBounds: { main: size, mainRot: size }, rstyle: { labelHeight: 14 } };
    Object.assign(g, { boundingBox: () => Object.assign((g as any)._private, kept) });
    labels.update();
    expect(problem.items[0]!.label).toMatchObject({ width: 66, height: 26 });
    expectMargin(14);
  });

  it.skipIf(!cliEngine)("solves with the Rust engine", () => {
    const cy = graph();
    const labels = labelCytoscape(cy, { engine: cliEngine!, measure: false });
    expect(labels.result!.placements.filter((p) => p.placed).length).toBe(3);
    expect(overlaps(labels.result!)).toEqual([]);
  });
});

function network() {
  const g = new MultiGraph();
  g.addNode("a", { x: 10, y: 10, size: 5, label: "Alpha" });
  g.addNode("b", { x: 100, y: 10, size: 5, label: "Beta" });
  g.addNode("c", { x: 50, y: 80, size: 5, label: "Gamma" });
  g.addEdgeWithKey("ab", "a", "b");
  return g;
}

function emitter() {
  const all = new Map<string, Set<(payload: never) => void>>();
  return {
    on: (e: string, f: (payload: never) => void) => void all.set(e, (all.get(e) ?? new Set()).add(f)),
    removeListener: (e: string, f: (payload: never) => void) => void all.get(e)?.delete(f),
    emit: (e: string, payload?: unknown) => [...(all.get(e) ?? [])].forEach((f) => f(payload as never)),
  };
}

/** A text as it was drawn. */
interface Drawn {
  text: string;
  x: number;
  y: number;
  alpha: number;
  font: string;
  fill: string;
}

/**
 * A stand-in for sigma 3, which needs WebGL. Like sigma, it reads the graph through the reducers
 * at a refresh (or only the nodes and edges it is told) and when a setting changes, from which on
 * it has the graph's own coordinates until it renders; it draws the labels of nodes this small
 * only with `forceLabel`, and the name of the node under the pointer on a layer of its own.
 */
function fakeSigma(graph = network()) {
  type Data = { x: number; y: number; size: number; label?: string; hidden?: boolean; forceLabel?: boolean };
  type Reducer = (key: string, data: object) => Data;
  type Draw = (ctx: object, data: object, settings: object) => void;
  const settings: Record<string, unknown> = {
    labelFont: "Arial",
    labelSize: 14,
    labelWeight: "normal",
    defaultDrawNodeLabel: () => {},
    defaultDrawNodeHover: (ctx: { fillText: (...a: unknown[]) => void }, d: Data, _settings: object) => ctx.fillText(d.label, d.x + d.size + 3, d.y),
    nodeReducer: null,
    edgeReducer: null,
  };
  const events = emitter();
  const moves = emitter();
  const camera = { x: 0, ratio: 1, ...moves, getState: () => ({ ratio: camera.ratio, angle: 0 }) };
  let nodes = new Map<string, Data>();
  let edges = new Map<string, Data>();
  let rendered = false;
  let reads = 0;
  const parts: [nodes: string[], edges: string[]][] = [];
  let frame = 0;
  let hovered: string | undefined;
  let layers: { labels: Drawn[]; hovers: Drawn[] } = { labels: [], hovers: [] };
  const viewport = (p: { x: number; y: number }) => ({ x: (p.x * 100) / camera.ratio + camera.x, y: (p.y * 100) / camera.ratio });
  const reduced = (reducer: unknown) => (k: string, a: object) => [k, reducer ? (reducer as Reducer)(k, { ...a }) : { ...a }] as [string, Data];
  const read = () => {
    reads++;
    nodes = new Map(graph.mapNodes(reduced(settings.nodeReducer)));
    edges = new Map(graph.mapEdges(reduced(settings.edgeReducer)));
    rendered = false;
  };
  /** Reads some nodes and edges again; graphology throws for those that are gone. */
  const readPart = (n: string[], e: string[]) => {
    for (const k of n) nodes.set(...reduced(settings.nodeReducer)(k, graph.getNodeAttributes(k)));
    for (const k of e) edges.set(...reduced(settings.edgeReducer)(k, graph.getEdgeAttributes(k)));
    if (n.length || e.length) parts.push([n, e]);
  };
  const layer = (keys: string[], draw: Draw) => {
    const out: Drawn[] = [];
    const ctx = {
      globalAlpha: 1,
      font: "",
      fillStyle: "",
      save() {},
      restore() {},
      fillText: (text: string, x: number, y: number) => void out.push({ text, x, y, alpha: ctx.globalAlpha, font: ctx.font, fill: ctx.fillStyle }),
    };
    for (const key of keys) {
      const d = nodes.get(key)!;
      draw(ctx, { key, ...d, ...viewport({ x: d.x / 100, y: d.y / 100 }) }, settings);
    }
    return out;
  };
  const drawHover = () => (layers.hovers = layer(hovered === undefined ? [] : [hovered], settings.defaultDrawNodeHover as Draw));
  const render = () => {
    events.emit("beforeRender");
    cancelAnimationFrame(frame);
    frame = 0;
    rendered = true;
    layers.labels = layer([...nodes.keys()].filter((k) => nodes.get(k)!.forceLabel && !nodes.get(k)!.hidden), settings.defaultDrawNodeLabel as Draw);
    drawHover();
    events.emit("afterRender");
  };
  const scheduleRender = () => void (frame ||= requestAnimationFrame(render));
  const renderer = {
    ...events,
    settings,
    camera,
    getGraph: () => graph,
    getNodeDisplayData: (k: string) => {
      const d = nodes.get(k);
      return d && (rendered ? { ...d, x: d.x / 100, y: d.y / 100 } : { ...d });
    },
    getEdgeDisplayData: (k: string) => edges.get(k),
    framedGraphToViewport: viewport,
    getDimensions: () => ({ width: 300, height: 200 }),
    getSetting: (k: string) => settings[k],
    setSetting: (k: string, v: unknown) => {
      settings[k] = v;
      read();
      scheduleRender();
    },
    getCamera: () => camera,
    refresh: (o: Parameters<NonNullable<SigmaLike["refresh"]>>[0] = {}) => {
      if (o.partialGraph) readPart(o.partialGraph.nodes ?? [], o.partialGraph.edges ?? []);
      else read();
      if (o.schedule) scheduleRender();
      else render();
    },
    setGraph(g: MultiGraph) {
      graph = g;
      renderer.refresh();
    },
    /** Moves the camera, as the user does. */
    move(to: { x?: number; ratio?: number }) {
      Object.assign(camera, to);
      moves.emit("updated");
      render();
    },
    /** Ends it: from then on, sigma throws when it is to draw. */
    kill() {
      events.emit("kill");
      renderer.setSetting = renderer.refresh = () => {
        throw new Error("killed");
      };
    },
    /** Puts the pointer over a node, or beside all. */
    hover(key?: string) {
      const last = hovered;
      hovered = key;
      if (last !== undefined) events.emit("leaveNode", { node: last });
      if (key !== undefined) events.emit("enterNode", { node: key });
      drawHover();
    },
    /** The labels on the screen. */
    drawn: () => [...layers.labels, ...layers.hovers],
    names: () => renderer.drawn().map((t) => t.text),
    /** How often it has read the graph, and which nodes and edges alone. */
    reads: () => reads,
    parts,
  };
  graph.on("nodeDropped", ({ key }) => {
    nodes.delete(key);
    if (hovered === key) hovered = undefined;
  });
  read();
  render();
  return renderer;
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Runs `f` with a clock and animation frames that go on only with `vi.advanceTimersByTime`. */
async function withClock(f: () => void | Promise<void>) {
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame", "performance", "setTimeout", "clearTimeout"] });
  try {
    await f();
  } finally {
    vi.useRealTimers();
  }
}

describe("sigma labels", () => {
  it("draws placed labels at the solved offset and hides the others", async () => {
    const r = fakeSigma();
    const engine = fakeEngine();
    const labels = labelSigma(r, { engine, debounce: 1, measure: false });
    const { problem } = engine.last;
    // the viewport is a window on the graph: 8 times the font size (14 px) beyond its edges
    expect(problem.canvas).toEqual({ width: 300, height: 200, overscan: 112 });
    expect(problem.items.map((i) => i.id)).toEqual(["a", "b", "c"]);
    expect(problem.obstacles!.vector![0]).toMatchObject({ class: "edges", polylines: [[[10, 10], [100, 10]]] });
    const { x } = labels.result!.placements[0]!.box!;
    expect(r.drawn()[0]).toMatchObject({ text: "Alpha", x });
    // camera moves re-solve (debounced) with a warm start; until then the labels follow
    r.move({ x: 5 });
    expect(r.drawn()[0]!.x).toBeCloseTo(x + 5, 6);
    await pause(20);
    expect(engine.calls.length).toBe(2);
    expect(engine.last.problem.warm_start?.placements.length).toBe(3);
    // the camera only panned: the labels are pinned; after a zoom they give way to more
    // important ones
    expect(engine.last.problem.warm_start?.pin).toBe(true);
    r.move({ ratio: 0.5 });
    await pause(20);
    expect(engine.calls.length).toBe(3);
    expect(engine.last.problem.warm_start?.pin).toBe("yield");
    labels.remove();
    expect(r.settings.nodeReducer).toBeNull();
    expect(r.names()).toEqual([]);
  });

  it("labels the nodes in view after a setting has changed", () => {
    const r = fakeSigma();
    const engine = fakeEngine();
    const labels = labelSigma(r, { engine, measure: false });
    r.setSetting("zIndex", true);
    labels.update();
    expect(engine.last.problem.items.map((i) => i.anchor)).toMatchObject([{ x: 10, y: 10 }, { x: 100, y: 10 }, { x: 50, y: 80 }]);
  });

  it("moves labels smoothly into the places of a new solve once the camera rests", () =>
    withClock(() => {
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
      const y = () => r.drawn()[0]!.y;
      const y0 = y();
      second = true;
      r.move({});
      vi.advanceTimersByTime(5); // the debounced solve
      // with a short delay, the camera may still move: nothing changes yet
      vi.advanceTimersByTime(40);
      expect(y()).toBeCloseTo(y0, 6);
      vi.advanceTimersByTime(120);
      expect(y()).toBeGreaterThan(y0 + 1);
      expect(y()).toBeLessThan(y0 + 20);
      vi.advanceTimersByTime(500);
      expect(y()).toBeCloseTo(y0 + 20, 6);
      labels.remove();
    }));

  it("fades out labels that meet while the camera zooms out, without reading the graph again", () =>
    withClock(() => {
      const r = fakeSigma();
      labelSigma(r, { engine: fakeEngine(), debounce: 5000, measure: false });
      const reads = r.reads();
      r.move({ ratio: 10 });
      expect(r.names()).toEqual(["Alpha", "Beta", "Gamma"]);
      vi.advanceTimersByTime(1000);
      expect(r.names()).toEqual(["Alpha"]);
      expect(r.reads()).toBe(reads);
    }));

  it("has sigma read only the nodes and edges again whose labels come and go", () =>
    withClock(() => {
      const g = network();
      const r = fakeSigma(g);
      const base = fakeEngine();
      let omitted: string[] = [];
      const engine: Engine = {
        place(problem, options) {
          const res = base.place(problem, options) as LabelResult;
          return { ...res, placements: res.placements.map((p) => (omitted.includes(p.id) ? { id: p.id, placed: false, reason: "outside" } : p)) };
        },
      };
      labelSigma(r, { engine, debounce: 1, measure: false, edgeLabels: true, edgeText: () => "links" });
      expect(r.parts).toEqual([[["a", "b", "c"], ["ab"]]]);
      omitted = ["b", "edge:ab"];
      r.move({});
      const reads = r.reads();
      vi.advanceTimersByTime(2000);
      // (once for the solve; both labels fade out before they go)
      expect(r.reads()).toBe(reads + 1);
      expect(r.parts.slice(1)).toEqual([[["b"], ["ab"]]]);
      // the label of a node that is gone: sigma does not know the node, and reads the graph
      g.dropNode("c");
      vi.advanceTimersByTime(2000);
      expect(r.reads()).toBe(reads + 3);
      expect(r.names()).toEqual(["Alpha"]);
    }));

  it("works with a reducer that the app sets later, and gives it back", () =>
    withClock(() => {
      const r = fakeSigma();
      const engine = fakeEngine();
      const labels = labelSigma(r, { engine, measure: false });
      let near: string | undefined;
      const reducer = (key: string, data: object) => ({ ...data, color: "red", ...(near && near !== key ? { label: "" } : {}) });
      r.setSetting("nodeReducer", reducer);
      vi.advanceTimersByTime(1000);
      expect(r.names()).toEqual(["Alpha", "Beta", "Gamma"]);
      expect(r.getNodeDisplayData("a")).toMatchObject({ color: "red" });
      // it blanks names for a while, as at a hover: they go, and are back where they were
      const before = r.drawn();
      near = "b";
      r.refresh();
      expect(r.names()).toEqual(["Beta"]);
      near = undefined;
      r.refresh();
      expect(r.drawn()).toEqual(before);
      vi.advanceTimersByTime(1000);
      expect(engine.calls.length).toBe(1);
      labels.remove();
      expect(r.settings.nodeReducer).toBe(reducer);
    }));

  it("places the names that a reducer shows", () =>
    withClock(() => {
      const r = fakeSigma();
      const engine = fakeEngine();
      labelSigma(r, { engine, measure: false });
      const own = r.getSetting("nodeReducer") as (key: string, data: object) => object;
      r.setSetting("nodeReducer", (key: string, data: object) => ({ ...own(key, data), label: `node ${key}`, hidden: key === "c" }));
      vi.advanceTimersByTime(1000);
      expect(r.names()).toEqual(["node a", "node b"]);
      expect(engine.calls.length).toBe(2);
    }));

  it("solves once for a graph with hidden nodes and edges", () =>
    withClock(() => {
      const g = network();
      g.addEdgeWithKey("bc", "b", "c", { label: "calls" });
      g.addEdgeWithKey("ac", "a", "c", { label: "calls", hidden: true });
      g.setNodeAttribute("b", "hidden", true);
      const engine = fakeEngine();
      labelSigma(fakeSigma(g), { engine, measure: false, edgeLabels: true });
      vi.advanceTimersByTime(1000);
      expect(engine.calls.map((c) => c.problem.items.map((i) => i.id))).toEqual([["a", "c"]]);
      expect(engine.last.problem.obstacles).toBeUndefined();
    }));

  it("shows the name of the node under the pointer once, with a label or without", () =>
    withClock(() => {
      const r = fakeSigma();
      labelSigma(r, { engine: fakeEngine(), measure: false, text: (key) => (key === "b" ? null : key) });
      expect(r.names()).toEqual(["a", "c"]);
      r.hover("a");
      vi.advanceTimersByTime(50);
      expect(r.names()).toEqual(["c", "Alpha"]);
      r.hover("b");
      vi.advanceTimersByTime(50);
      expect(r.names()).toEqual(["a", "c", "Beta"]);
      r.hover();
      vi.advanceTimersByTime(50);
      expect(r.names()).toEqual(["a", "c"]);
      // an app without a hover: the label stays
      r.setSetting("defaultDrawNodeHover", () => {});
      r.hover("a");
      vi.advanceTimersByTime(50);
      expect(r.names()).toEqual(["a", "c"]);
    }));

  it.each<[string, (g: MultiGraph) => void]>([
    ["a layout moves all nodes at once", (g) => g.updateEachNodeAttributes((_, a) => ({ ...a, y: a.y + 50 }))],
    ["all edges change at once", (g) => g.updateEachEdgeAttributes((_, a) => ({ ...a, size: 2 }))],
    ["an edge changes", (g) => g.setEdgeAttribute("ab", "size", 2)],
    ["the edges are removed", (g) => g.clearEdges()],
  ])("solves again when %s", (_, change) =>
    withClock(() => {
      const g = network();
      const engine = fakeEngine();
      labelSigma(fakeSigma(g), { engine, measure: false });
      change(g);
      vi.advanceTimersByTime(1000);
      expect(engine.calls.length).toBe(2);
    }));

  it("labels another graph that the renderer is given", () =>
    withClock(async () => {
      const r = fakeSigma();
      const base = fakeEngine();
      let wait = 0;
      const engine = { place: (...a: Parameters<typeof base.place>) => new Promise<LabelResult>((ok) => setTimeout(() => ok(base.place(...a)), wait)) };
      labelSigma(r, { engine, measure: false });
      await vi.advanceTimersByTimeAsync(1000);
      expect(r.names()).toEqual(["Alpha", "Beta", "Gamma"]);
      // while a solve for the old graph is under way
      wait = 200;
      r.move({ x: 1 });
      await vi.advanceTimersByTimeAsync(200);
      const next = new MultiGraph();
      next.addNode("a", { x: 10, y: 10, size: 5, label: "Omega" });
      r.setGraph(next);
      expect(r.names()).toEqual([]);
      await vi.advanceTimersByTimeAsync(200);
      expect(r.names()).toEqual([]);
      await vi.advanceTimersByTimeAsync(1000);
      expect(r.names()).toEqual(["Omega"]);
      next.setNodeAttribute("a", "label", "Psi");
      await vi.advanceTimersByTimeAsync(2000);
      expect(r.names()).toEqual(["Psi"]);
    }));

  it("labels a node that comes back while the pointer is over its place", () =>
    withClock(() => {
      const g = network();
      const r = fakeSigma(g);
      labelSigma(r, { engine: fakeEngine(), measure: false });
      r.hover("a");
      const attributes = g.getNodeAttributes("a");
      g.dropNode("a");
      g.addNode("a", attributes);
      vi.advanceTimersByTime(1000);
      expect(r.names().sort()).toEqual(["Alpha", "Beta", "Gamma"]);
    }));

  it("draws in the sizes and colours of sigma's settings, as they are at a solve", () =>
    withClock(() => {
      const g = network();
      g.setNodeAttribute("b", "color", "red");
      const r = fakeSigma(g);
      Object.assign(r.settings, { labelWeight: "bold", labelColor: { attribute: "color", color: "navy" } });
      const labels = labelSigma(r, { engine: fakeEngine(), measure: false });
      expect(r.drawn().map((t) => [t.font, t.fill])).toEqual([["700 14px Arial", "navy"], ["700 14px Arial", "red"], ["700 14px Arial", "navy"]]);
      r.setSetting("labelSize", 22);
      labels.update();
      vi.advanceTimersByTime(2000);
      expect(r.drawn().map((t) => t.font)).toEqual(["700 22px Arial", "700 22px Arial", "700 22px Arial"]);
    }));

  it("ends with the renderer", () =>
    withClock(() => {
      const g = network();
      const r = fakeSigma(g);
      const engine = fakeEngine();
      const labels = labelSigma(r, { engine, measure: false });
      r.move({ x: 5 }); // a solve is due
      r.kill();
      g.setNodeAttribute("a", "label", "Omega");
      vi.advanceTimersByTime(1000);
      labels.update();
      labels.remove();
      expect(engine.calls.length).toBe(1);
    }));

  it("takes the renderers of sigma 2 and 3, and refuses one without a label renderer, as sigma 4's", () => {
    expectTypeOf<Sigma>().toExtend<SigmaLike>();
    const r = fakeSigma();
    delete r.settings.defaultDrawNodeLabel;
    expect(() => labelSigma(r, { engine: fakeEngine(), measure: false })).toThrow(/sigma@3/);
    expect(r.settings.nodeReducer).toBeNull();
  });

  it("gives a renderer one helper: a second one takes the place of the first", () => {
    const r = fakeSigma();
    const engine = fakeEngine();
    const first = labelSigma(r, { engine, measure: false });
    const second = labelSigma(r, { engine, measure: false });
    r.refresh();
    r.refresh();
    expect(r.names()).toEqual(["Alpha", "Beta", "Gamma"]);
    second.remove();
    expect(r.settings.nodeReducer).toBeNull();
    first.update();
    second.update();
    expect(engine.calls.length).toBe(2);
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
    const labels = labelCytoscape(cy, { engine, measure: false });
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

  it("Cytoscape: a curved edge is labeled along the curve, not along its control points", () => {
    const cy = cytoscape({
      headless: true,
      styleEnabled: true,
      layout: { name: "preset" },
      elements: [
        { data: { id: "a" }, position: { x: 0, y: 0 } },
        { data: { id: "b" }, position: { x: 200, y: 0 } },
        { data: { id: "ab", source: "a", target: "b", label: "links" } },
      ],
      style: [{ selector: "edge", style: { label: "data(label)" } }],
    });
    // what a renderer tells of a curve with two control points
    Object.assign(cy.getElementById("ab"), {
      sourceEndpoint: () => ({ x: 0, y: 0 }),
      targetEndpoint: () => ({ x: 200, y: 0 }),
      controlPoints: () => [{ x: 50, y: 60 }, { x: 150, y: 60 }],
    });
    const engine = fakeEngine();
    labelCytoscape(cy, { engine, measure: false });
    const line = (engine.last.problem.items[0]!.anchor as { points: [number, number][] }).points;
    expect(line[0]).toEqual([0, 0]);
    expect(line).toContainEqual([100, 60]); // two curves meet halfway between the control points
    expect(line).toContainEqual([50, 45]); // the middle of the first
    expect(line.at(-1)).toEqual([200, 0]);
    expect(engine.last.problem.obstacles!.vector!.find((v) => v.class === "edges")!.polylines).toEqual([line]);
  });

  it("Cytoscape: edgeLabels: false leaves edge labels alone", () => {
    const cy = labeledGraph();
    const engine = fakeEngine();
    labelCytoscape(cy, { engine, measure: false, edgeLabels: false });
    expect(engine.last.problem.items.map((i) => i.id)).toEqual(["a", "b", "c"]);
    expect(cy.getElementById("ab").style("text-rotation")).toBe("none");
  });

  it("sigma: edge labels are lines between the nodes' outlines, drawn turned and following the edge", () => {
    const r = fakeSigma();
    Object.assign(r.settings, { edgeLabelSize: 9, edgeLabelColor: { color: "teal" } });
    let problem: { items: { id?: string; anchor: Record<string, unknown>; label: object }[] } | undefined;
    const engine = { place: (p: never, o: never) => ((problem = structuredClone(p)), corePlace(p, o)) };
    const labels = labelSigma(r, { engine, measure: false, edgeLabels: true, edgeText: () => "links" });
    expect(r.settings.renderEdgeLabels).toBe(true);
    const item = problem!.items.find((i) => i.id === "edge:ab")!;
    // from (10, 10) to (100, 10), less the node radius of 5 at either end
    expect(item.anchor).toEqual({ type: "line", points: [[15, 10], [95, 10]], width: 1 });
    expect(item.label).toMatchObject({ text: "links", font: { size: 9 } });
    const p = labels.result!.placements.find((q) => q.id === "edge:ab")!;
    expect(p.placed).toBe(true);
    expect(p.anchor).toEqual([55, 10]);
    const reducer = r.settings.edgeReducer as (k: string, d: object) => { forceLabel?: boolean; label?: string | null };
    expect(reducer("ab", { label: "links" }).forceLabel).toBe(true);
    expect(reducer("zz", { label: "x" }).forceLabel).toBeUndefined();
    const calls: [string, number, number][] = [];
    const ctx = { save() {}, restore() {}, translate() {}, rotate() {}, fillText: (t: string, x: number, y: number) => calls.push([t, x, y]) } as unknown as CanvasRenderingContext2D;
    const draw = r.settings.defaultDrawEdgeLabel as (c: CanvasRenderingContext2D, e: object, s: object, t: object, st: object) => void;
    draw(ctx, { key: "ab" }, { x: 10, y: 10 }, { x: 100, y: 10 }, r.settings);
    draw(ctx, { key: "ab" }, { x: 10, y: 30 }, { x: 100, y: 30 }, r.settings);
    expect(ctx).toMatchObject({ font: "400 9px Arial", fillStyle: "teal" });
    expect(calls[0]![0]).toBe("links");
    expect(calls[0]![1]).toBeCloseTo(p.box!.x + (p.text!.x_offsets?.[0] ?? p.text!.x_offset ?? 0), 6);
    expect(calls[1]![2] - calls[0]![2]).toBeCloseTo(20, 6);
    labels.remove();
    expect(r.settings.edgeReducer).toBeNull();
    expect(r.settings.renderEdgeLabels).toBeUndefined();
  });
});
