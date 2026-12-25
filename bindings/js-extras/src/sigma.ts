/**
 * sigma.js 3, and 2 since 2.3: node and edge labels placed by Label Anything.
 *
 * ```js
 * import { labelSigma } from "@label-anything/extras/sigma";
 * const labels = labelSigma(renderer, { priority: (key, attrs) => attrs.size });
 * ```
 *
 * Sigma draws labels at a fixed pixel size while nodes move under the camera, so the solve
 * runs in viewport pixels: after camera moves and graph changes (debounced), warm-started
 * from the previous result. The viewport is a window on the graph: nodes a little beyond
 * its edge are labeled too (`overscan`), and a label at the edge is cut there instead of
 * being pushed inside. The labels keep their places (`pin`): while the camera only pans,
 * none moves; after a zoom those beside their nodes stay there. In between, labels follow
 * their nodes, and of two that meet the less important one fades out; after a solve they glide
 * into their new places and fade in and out (`transition`). Labels are drawn by a
 * replacement of sigma's label renderer. Sigma's hover shows the names of the omitted ones, and
 * the app may set its reducers at any time: a name that one blanks comes back in its place, and
 * a name that one changes or adds is placed.
 *
 * With `edgeLabels` (default: sigma's `renderEdgeLabels` setting), the labels of edges are
 * placed along their lines, turned to the edge's direction, and drawn by a replacement of
 * sigma's edge label renderer; their ids in the result are `edge:<key>`.
 */
import type { LabelProblem, LabelResult } from "@label-anything/core";
import type { Kinds } from "./check.js";
import { errorHandler, LatestRunner, resolveEngine, type Solve } from "./engine.js";
import { cssFont, numericWeight, type CssFont } from "./measure.js";
import { LabelMotion } from "./motion.js";
import { Rest } from "./rest.js";
import {
  buildProblem,
  checkHelper,
  inView,
  itemExtras,
  labelOf,
  lineAnchor,
  lineInView,
  lineMiddle,
  marksMargin,
  placeOptionsOf,
  resolveFont,
  resolveOverscan,
  SHARED,
  usableLine,
  type LabelOptions,
  type Overscan,
} from "./options.js";
import { leadersOf, lineStart } from "./render.js";
import { LabelMemory } from "./stable.js";

type P = { x: number; y: number };
type Attrs = Record<string, unknown>;
type DisplayData = { x: number; y: number; size: number; label?: string | null; hidden?: boolean; highlighted?: boolean };
type EdgeData = { size?: number; label?: string | null; hidden?: boolean };
type Reducer = (key: string, data: Attrs) => Attrs;
type Placement = LabelResult["placements"][number];

/** The parts of a graphology graph used here. */
export interface GraphLike {
  forEachNode(f: (key: string, attrs: Attrs) => void): void;
  forEachEdge(f: (key: string, attrs: Attrs, source: string, target: string) => void): void;
  on?(event: string, f: () => void): unknown;
  off?(event: string, f: () => void): unknown;
  removeListener?(event: string, f: () => void): unknown;
}

/** The parts of a sigma renderer used here. */
export interface SigmaLike {
  getGraph(): GraphLike;
  getNodeDisplayData(key: string): DisplayData | undefined;
  getEdgeDisplayData?(key: string): EdgeData | undefined;
  framedGraphToViewport(p: P): P;
  scaleSize?(size: number): number;
  getDimensions(): { width: number; height: number };
  getSetting(key: string): unknown;
  setSetting(key: string, value: unknown): unknown;
  getCamera(): {
    on(e: string, f: () => void): unknown;
    removeListener?(e: string, f: () => void): unknown;
    off?(e: string, f: () => void): unknown;
    getState?(): { ratio?: number; angle?: number };
  };
  on(e: string, f: (event: { node: string }) => void): unknown;
  removeListener?(e: string, f: (event: { node: string }) => void): unknown;
  off?(e: string, f: (event: { node: string }) => void): unknown;
  /** Reads the graph again and draws (sigma 3: only the nodes and edges of `partialGraph`, and in the next frame with `schedule`). */
  refresh?(options?: { partialGraph?: { nodes?: string[]; edges?: string[] }; skipIndexation?: boolean; schedule?: boolean }): unknown;
}

export interface SigmaNode {
  key: string;
  attributes: Attrs;
}

export interface SigmaLabelOptions extends Omit<LabelOptions<SigmaNode>, "id" | "text" | "priority" | "attrs"> {
  /** Label text (default: the node's display label). */
  text?: (key: string, attrs: Attrs) => string | null | undefined;
  /** Priority per node (higher = kept first). */
  priority?: ((key: string, attrs: Attrs) => number | string | null | undefined) | LabelProblem["priority"];
  /** Text colour (default: sigma's `labelColor` and `edgeLabelColor`). */
  fill?: string;
  /**
   * How far beyond the viewport's edge, in px, nodes are labeled as well (default: 8 times
   * the font size): labels near the edge keep their places while the camera moves and are
   * cut at the edge. `false`: only nodes in view are labeled, every label inside the viewport.
   */
  overscan?: Overscan;
  /**
   * The labels keep their places (default `true`; needs `overscan`). While the camera only
   * pans over the same graph, none moves, and labels are added where the view moves on.
   * After a zoom or a turn the labels beside their nodes stay there, and only those on
   * leaders are placed anew. `false`: every label may move after every move of the camera.
   */
  pin?: boolean;
  /** Edges as obstacles (default `true`). */
  avoidEdges?: boolean;
  /**
   * Place the labels of edges along their lines (default: sigma's `renderEdgeLabels`
   * setting). The result lists them with the ids `edge:<key>`.
   */
  edgeLabels?: boolean;
  /** Label text of an edge (default: the edge's display label). */
  edgeText?: (key: string, attrs: Attrs) => string | null | undefined;
  /**
   * Re-solve delay after camera moves and graph changes in ms (default 120). When nothing has
   * moved for so long, the labels change in one transition.
   */
  debounce?: number;
  /**
   * Transition time in ms (default 300, or 1 for a user who prefers reduced motion): labels
   * glide into new places and fade in and out; 0: none.
   */
  transition?: number;
  onResult?: (result: LabelResult) => void;
  onError?: (error: unknown) => void;
}

const { id: _, attrs: __, ...NODE } = SHARED;
const OPTIONS: Kinds<SigmaLabelOptions> = {
  ...NODE,
  text: ["function"],
  priority: ["function", "object"],
  fill: ["string"],
  overscan: ["number", false],
  pin: ["boolean"],
  avoidEdges: ["boolean"],
  edgeLabels: ["boolean"],
  edgeText: ["function"],
  debounce: ["number"],
  transition: ["number"],
  onResult: ["function"],
  onError: ["function"],
};

export interface SigmaLabels {
  /** Solves again, after a change that sigma has no event for: other settings, other priorities. */
  update(): void;
  /** Gives the labels back to sigma, and the settings that the app had. */
  remove(): void;
  readonly result: LabelResult | undefined;
}

type DrawLabel = (ctx: CanvasRenderingContext2D, data: DisplayData & { key: string }, settings: Attrs) => void;
type DrawEdgeLabel = (ctx: CanvasRenderingContext2D, edge: EdgeData & { key: string }, source: P, target: P, settings: Attrs) => void;

type Listened = { removeListener?(e: string, f: () => void): unknown; off?(e: string, f: () => void): unknown };
const off = (target: Listened, e: string, f: () => void) => (target.removeListener ? target.removeListener(e, f) : target.off?.(e, f));

/** The colour of a label by sigma's `labelColor` or `edgeLabelColor`: one for all, or an attribute. */
const colorOf = (setting: unknown, data: object): string => {
  const { attribute, color } = (setting ?? {}) as { attribute?: string; color?: string };
  return (attribute && ((data as Attrs)[attribute] as string)) || color || "#000";
};

/** The id of an edge's label in problems and results. */
const edgeId = (key: string) => `edge:${key}`;

/** The helper of each renderer: a new one replaces it, as two would wrap each other's reducers. */
const helpers = new WeakMap<SigmaLike, SigmaLabels>();

export function labelSigma(renderer: SigmaLike, options: SigmaLabelOptions = {}): SigmaLabels {
  const v3 = renderer.getSetting("defaultDrawNodeLabel") !== undefined;
  if (!v3 && renderer.getSetting("labelRenderer") === undefined) {
    throw new Error("labelSigma: needs sigma.js 2 or 3 (npm install sigma@3); this renderer is of sigma.js 4 or later, which draws its labels in WebGL");
  }
  checkHelper("labelSigma", options, OPTIONS);
  helpers.get(renderer)?.remove();
  const runner = new LatestRunner(resolveEngine(options.engine));
  const memory = new LabelMemory();
  let graph = renderer.getGraph();
  let gone = false;
  /** The font by sigma's settings for the labels of nodes (`label`) or of edges (`edgeLabel`). */
  const fontOf = (labels: "label" | "edgeLabel") =>
    resolveFont(options.font, {
      family: String(renderer.getSetting(`${labels}Font`) ?? "Arial"),
      size: Number(renderer.getSetting(`${labels}Size`) ?? 14),
      weight: numericWeight(renderer.getSetting(`${labels}Weight`) as string | undefined),
    });
  // those of the labels that are drawn
  let fonts = { node: fontOf("label"), edge: fontOf("edgeLabel") };
  const helper: LabelOptions<SigmaNode> = {
    ...options,
    text: undefined,
    priority: typeof options.priority === "function" ? (n) => (options.priority as (k: string, a: Attrs) => number)(n.key, n.attributes) : options.priority,
  };
  const motion = new LabelMotion({ duration: options.transition, fans: "follow" });
  const edgeLabels = options.edgeLabels ?? renderer.getSetting("renderEdgeLabels") === true;

  const viewport = (key: string): (DisplayData & P) | undefined => {
    const d = renderer.getNodeDisplayData(key);
    if (!d || d.hidden) return undefined;
    const p = renderer.framedGraphToViewport(d);
    return { ...d, x: p.x, y: p.y };
  };
  // the labels as drawn now (moving or fading), at the positions of the last `snapshot`
  let shown = new Map<string, { p: Placement; opacity: number; leaderOpacity: number }>();
  // the labeled edges: their nodes, and where the label's anchor lies relative to the point
  // halfway between these
  let edges = new Map<string, { source: string; target: string; dx: number; dy: number }>();
  /** Where the anchors of the labels are now. */
  const positions = () => {
    const ids = new Set(shown.keys());
    for (const p of memory.result?.placements ?? []) if (p.placed) ids.add(p.id);
    const out = new Map<string, readonly [number, number]>();
    for (const id of ids) {
      const e = edges.get(id);
      const a = viewport(e ? e.source : id);
      const b = e ? viewport(e.target) : a;
      if (a && b) out.set(id, [(a.x + b.x) / 2 + (e?.dx ?? 0), (a.y + b.y) / 2 + (e?.dy ?? 0)]);
    }
    return out;
  };
  // the labels that have come or gone since sigma last read their nodes and edges: our
  // reducers have to tell it
  const unread = new Set<string>();
  const snapshot = () => {
    const f = motion.frame(positions());
    const before = shown;
    shown = new Map(
      f.result.placements.map((p) => {
        const opacity = f.opacity.get(p.id) ?? 1;
        return [p.id, { p, opacity, leaderOpacity: f.leaderOpacity.get(p.id) ?? opacity }];
      }),
    );
    for (const id of [...before.keys(), ...shown.keys()]) if (!before.has(id) || !shown.has(id)) unread.add(id);
  };
  /**
   * Has sigma draw, and read only the nodes and edges in `unread` again: the whole graph takes
   * long. (Sigma 2 knows no such options, and reads it all.) Labels that only move are drawn
   * with sigma's next frame.
   */
  const render = () => {
    const nodes: string[] = [];
    const lines: string[] = [];
    for (const id of unread) {
      if (edgeLabels && id.startsWith(edgeId(""))) lines.push(id.slice(edgeId("").length));
      else nodes.push(id);
    }
    unread.clear();
    try {
      renderer.refresh?.({ partialGraph: { nodes, edges: lines }, skipIndexation: true, schedule: !nodes.length && !lines.length });
    } catch {
      // one of them has left the graph, or sigma has yet to process it
      renderer.refresh?.();
    }
  };
  let frame: number | undefined;
  const animate = () => {
    if (frame !== undefined || !motion.moving) return;
    const raf = globalThis.requestAnimationFrame;
    if (typeof raf !== "function") {
      motion.finish();
      snapshot();
      render();
      return;
    }
    frame = raf(() => {
      frame = undefined;
      redraw();
    });
  };
  const redraw = () => {
    snapshot();
    render();
    animate();
  };
  const rest = new Rest(motion, runner, redraw);

  // Labels: drawn at their offset from the node's current position (an edge's label: from
  // the edge's), a turned label about the center of its box.
  const paint = (ctx: CanvasRenderingContext2D, id: string, x: number, y: number, font: CssFont, color: string) => {
    const fill = options.fill ?? color;
    const s = shown.get(id);
    const p = s?.p;
    if (!s || !p || !p.box || !p.anchor) return;
    const dx = x - p.anchor[0];
    const dy = y - p.anchor[1];
    ctx.save();
    const leaders = leadersOf(p);
    if (leaders.length) {
      ctx.globalAlpha = s.leaderOpacity;
      ctx.strokeStyle = fill;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (const l of leaders) l.points.forEach((q, i) => (i ? ctx.lineTo(q[0] + dx, q[1] + dy) : ctx.moveTo(q[0] + dx, q[1] + dy)));
      ctx.stroke();
    }
    const t = p.text;
    if (t) {
      if (p.rotation) {
        const cx = p.box.x + p.box.w / 2 + dx;
        const cy = p.box.y + p.box.h / 2 + dy;
        ctx.translate(cx, cy);
        ctx.rotate((p.rotation * Math.PI) / 180);
        ctx.translate(-cx, -cy);
      }
      ctx.globalAlpha = s.opacity;
      ctx.fillStyle = fill;
      ctx.font = cssFont({ ...font, size: t.font_size });
      ctx.textAlign = "left";
      ctx.textBaseline = "alphabetic";
      t.lines.forEach((line, i) => ctx.fillText(line, p.box!.x + lineStart(t, i) + dx, p.box!.y + (t.baseline_offsets[i] ?? 0) + dy));
    }
    ctx.restore();
  };
  const hoverKey = v3 ? "defaultDrawNodeHover" : "hoverRenderer";
  let hovered: string | undefined;
  /**
   * Whether sigma shows the node's name itself, on its hover layer: under the pointer and if the
   * node is highlighted. (An app that wants none of that sets a function without arguments.)
   */
  const above = (data: DisplayData & { key: string }, settings: Attrs) =>
    (data.key === hovered || data.highlighted) && ((settings[hoverKey] as DrawLabel | undefined)?.length ?? 0) > 0;
  // (the app's reducer may have blanked a name for a while)
  const draw: DrawLabel = (ctx, data, settings) => {
    if ((options.text || data.label) && !above(data, settings)) paint(ctx, data.key, data.x, data.y, fonts.node, colorOf(settings.labelColor, data));
  };
  const drawEdge: DrawEdgeLabel = (ctx, edge, source, target, settings) => {
    const id = edgeId(edge.key);
    const e = edges.get(id);
    if (!e || !(options.edgeText || edge.label)) return;
    paint(ctx, id, (source.x + target.x) / 2 + e.dx, (source.y + target.y) / 2 + e.dy, fonts.edge, colorOf(settings.edgeLabelColor, edge));
  };

  // the camera state the remembered labels were placed for, the names sigma had then, and
  // whether the graph or a name in it changed since
  let solvedKey: string | undefined;
  let names = new Map<string, string>();
  let graphChanged = true;

  // sigma's settings that are ours while the helper is there, with the app's own values
  const taken = new Map<string, { ours: unknown; app: unknown }>();
  const take = (setting: string, ours: unknown) => {
    taken.set(setting, { ours, app: renderer.getSetting(setting) });
    renderer.setSetting(setting, ours);
  };
  /**
   * Puts a reducer of ours around the app's: sigma is to draw every label that is placed, however
   * small the node. The others keep their names, which sigma shows under the pointer; `draw`
   * leaves them out.
   */
  const wrap = (setting: string, idOf: (key: string) => string) => {
    const app = renderer.getSetting(setting) as Reducer | null | undefined;
    const ours: Reducer = (key, data) => {
      const out = app ? app(key, data) : data;
      const id = idOf(key);
      const outermost = taken.get(setting)!.ours === ours;
      if (outermost && !graphChanged && out.label && !out.hidden && names.get(id) !== String(out.label)) changed();
      return shown.has(id) ? { ...out, forceLabel: true } : out;
    };
    take(setting, ours);
  };
  const reducers: [setting: string, idOf: (key: string) => string][] = [["nodeReducer", (key) => key]];
  if (edgeLabels) reducers.push(["edgeReducer", edgeId]);
  /** The app may have set a reducer of its own, as some do at every hover. */
  const wrapReducers = () => {
    const theirs = reducers.filter(([setting]) => renderer.getSetting(setting) !== taken.get(setting)!.ours);
    for (const [setting, idOf] of theirs) wrap(setting, idOf);
    // sigma 2 has read the graph by then, and forgets that a setting changed
    if (theirs.length && !v3) renderer.refresh?.();
  };
  take(v3 ? "defaultDrawNodeLabel" : "labelRenderer", draw);
  if (edgeLabels) {
    take(v3 ? "defaultDrawEdgeLabel" : "edgeLabelRenderer", drawEdge);
    take("renderEdgeLabels", true);
  }
  for (const [setting, idOf] of reducers) wrap(setting, idOf);

  const prepare = (): Solve | undefined => {
    // a change of a setting or of the graph leaves the graph's own coordinates in sigma's
    // display data; rendering brings them into the view
    renderer.refresh?.();
    const { width, height } = renderer.getDimensions();
    if (!(width > 0 && height > 0)) {
      rest.failed();
      return undefined;
    }
    const now = { node: fontOf("label"), edge: fontOf("edgeLabel") };
    const { family, size, weight } = now.edge;
    const overscan = resolveOverscan(options.overscan, now.node);
    const items: LabelProblem["items"] = [];
    const anchors = new Map<string, readonly [number, number]>();
    const pos = new Map<string, DisplayData & P>();
    names = new Map();
    graph.forEachNode((key, attrs) => {
      const d = viewport(key);
      if (!d) return;
      pos.set(key, d);
      names.set(key, String(d.label ?? ""));
      if (!inView(d.x, d.y, width, height, marksMargin(overscan))) return;
      const text = options.text ? options.text(key, attrs) : d.label;
      const label = labelOf<SigmaNode>({ text: () => text }, { key, attributes: attrs }, 0);
      if (!label) return;
      const r = renderer.scaleSize ? renderer.scaleSize(d.size) : d.size;
      anchors.set(key, [d.x, d.y]);
      items.push({ id: key, anchor: { type: "point", x: d.x, y: d.y, mark: { shape: "circle", r } }, label, ...itemExtras(helper, { key, attributes: attrs }, 0, key) });
    });
    const polylines: [number, number][][] = [];
    const labeled: typeof edges = new Map();
    if (options.avoidEdges !== false || edgeLabels) {
      const scale = (size: number) => (renderer.scaleSize ? renderer.scaleSize(size) : size);
      graph.forEachEdge((k, attrs, s, t) => {
        const data = renderer.getEdgeDisplayData?.(k) ?? (attrs as EdgeData);
        if (data.hidden) return;
        const id = edgeId(k);
        names.set(id, String(data.label ?? ""));
        const a = pos.get(s);
        const b = pos.get(t);
        if (!a || !b) return;
        if (options.avoidEdges !== false) polylines.push([[a.x, a.y], [b.x, b.y]]);
        if (!edgeLabels) return;
        const text = options.edgeText ? options.edgeText(k, attrs) : data.label;
        const label = labelOf<SigmaNode>({ text: () => text }, { key: k, attributes: attrs }, 0);
        // the drawn part of the edge: between the outlines of its nodes
        const d = Math.hypot(b.x - a.x, b.y - a.y);
        const [ra, rb] = [scale(a.size), scale(b.size)];
        if (!label || !(d > ra + rb)) return;
        const [ux, uy] = [(b.x - a.x) / d, (b.y - a.y) / d];
        const line = usableLine([
          [a.x + ux * ra, a.y + uy * ra],
          [b.x - ux * rb, b.y - uy * rb],
        ]);
        if (!line || !lineInView(line, width, height, marksMargin(overscan))) return;
        const mid = lineMiddle(line);
        anchors.set(id, mid);
        labeled.set(id, { source: s, target: t, dx: mid[0] - (a.x + b.x) / 2, dy: mid[1] - (a.y + b.y) / 2 });
        items.push({ id, anchor: lineAnchor(line, scale(data.size ?? 1)), label: { font: { family, size, weight }, ...label } });
      });
    }
    // the camera only panned since the labels were placed, over the same graph: they
    // stay. Zoomed or turned: those that sit at their nodes stay there
    const state = renderer.getCamera().getState?.();
    const key = state ? `${state.ratio}/${state.angle}` : undefined;
    const pins = options.pin !== false && overscan !== null && key !== undefined && solvedKey !== undefined && !graphChanged;
    graphChanged = false;
    const warm = memory.warmStart(anchors, pins ? (key === solvedKey ? true : "yield") : undefined);
    const problem = buildProblem(
      {
        canvas: overscan === null ? { width, height } : { width, height, overscan },
        items,
        ...(polylines.length ? { obstacles: { vector: [{ class: "edges", polylines, width: 1 }] } } : {}),
        ...(warm ? { warm_start: warm } : {}),
      },
      helper,
      now.node,
    );
    return {
      problem,
      options: placeOptionsOf(helper),
      onResult(r) {
        memory.remember(r, anchors);
        edges = labeled;
        fonts = now;
        solvedKey = key;
        motion.target(r, anchors);
        rest.settle();
        redraw();
        options.onResult?.(r);
      },
    };
  };
  const report = errorHandler(options.onError);
  const solve = () =>
    runner.run(prepare, (e) => {
      rest.failed();
      report(e);
    });

  // the camera or the graph moved: labels may meet, and the less important one gives way
  let moved = false;
  const rendered = () => {
    if (!moved) return;
    moved = false;
    snapshot();
    animate();
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const debounce = options.debounce ?? 120;
  const schedule = () => {
    moved = true;
    clearTimeout(timer);
    rest.end();
    timer = setTimeout(() => {
      rest.begin(debounce);
      solve();
    }, debounce);
  };
  const camera = renderer.getCamera();
  const graphEvents = [
    "nodeAdded",
    "nodeDropped",
    "nodeAttributesUpdated",
    "eachNodeAttributesUpdated", // a layout
    "edgeAdded",
    "edgeDropped",
    "edgeAttributesUpdated",
    "eachEdgeAttributesUpdated",
    "edgesCleared",
    "cleared",
  ];
  const changed = () => {
    graphChanged = true;
    // (sigma does not say that the pointer left a node that is gone)
    if (hovered !== undefined && !renderer.getNodeDisplayData(hovered)) hovered = undefined;
    schedule();
  };
  const before = () => {
    if (renderer.getGraph() !== graph) switchGraph();
    wrapReducers();
  };
  /** The app gave the renderer another graph: the labels of the last one go with it. */
  const switchGraph = () => {
    for (const e of graphEvents) off(graph, e, changed);
    graph = renderer.getGraph();
    for (const e of graphEvents) graph.on?.(e, changed);
    runner.cancel();
    memory.clear();
    motion.clear();
    shown = new Map();
    unread.clear();
    edges = new Map();
    hovered = undefined;
    changed();
  };
  const hover = (key?: string) => {
    hovered = key;
    render();
  };
  const enter = (e: { node: string }) => hover(e.node);
  const leave = () => hover();
  /** Ends whatever could still run: with the helper, or with the renderer. */
  const stop = () => {
    gone = true;
    clearTimeout(timer);
    if (frame !== undefined) globalThis.cancelAnimationFrame?.(frame);
    rest.end();
    motion.clear();
    runner.cancel();
    off(camera, "updated", schedule);
    for (const e of graphEvents) off(graph, e, changed);
  };
  camera.on("updated", schedule);
  renderer.on("resize", schedule);
  renderer.on("beforeRender", before);
  renderer.on("afterRender", rendered);
  renderer.on("enterNode", enter);
  renderer.on("leaveNode", leave);
  renderer.on("kill", stop);
  for (const e of graphEvents) graph.on?.(e, changed);
  solve();

  const labels: SigmaLabels = {
    update() {
      if (gone) return;
      graphChanged = true;
      solve();
    },
    remove() {
      if (gone) return;
      stop();
      off(renderer, "resize", schedule);
      off(renderer, "beforeRender", before);
      off(renderer, "afterRender", rendered);
      off(renderer, "enterNode", enter as () => void);
      off(renderer, "leaveNode", leave);
      off(renderer, "kill", stop);
      for (const [setting, { ours, app }] of taken) if (renderer.getSetting(setting) === ours) renderer.setSetting(setting, app);
      shown = new Map();
      renderer.refresh?.();
    },
    get result() {
      return memory.result;
    },
  };
  helpers.set(renderer, labels);
  return labels;
}
