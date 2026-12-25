/**
 * Cytoscape.js since 3.12: node and edge labels placed by Label Anything.
 *
 * ```js
 * import { labelCytoscape } from "@label-anything/extras/cytoscape";
 * const labels = labelCytoscape(cy, { priority: (n) => n.degree() });
 * ```
 *
 * Cytoscape keeps drawing the labels; this sets per-node `text-margin-x/y` (with
 * `text-halign`/`text-valign: center`) and hides omitted labels (`text-opacity: 0`). The
 * solve runs in model coordinates, so panning and zooming keep the layout valid (labels
 * scale with the graph); it re-runs after layouts, node drags and graph changes. Leaders
 * are drawn in an SVG overlay, which goes with the nodes. Unlabeled nodes are hard obstacles (class
 * `nodes`), edges soft ones (class `edges`). A compound node is neither: it is named along
 * its top edge. Cytoscape draws the labels as styled (wrapped, in capitals, on a background,
 * turned), and the solve takes their size from it: they are moved but never wrapped or
 * shrunk (the ladder leaves out `wrap`, `truncate` and `shrink`).
 *
 * An edge with a label (its `label` style, or `edgeText`) is labeled along its line: the
 * helper sets the edge's `text-margin-x/y` and `text-rotation`, so the label stands
 * beside the edge, turned to its direction, clear of the nodes and of the other labels
 * (`edgeLabels: false` leaves edge labels to Cytoscape).
 */
import type { LabelProblem, LabelResult, VectorLayer } from "@label-anything/core";
import type { Kinds } from "./check.js";
import { errorHandler, LatestRunner, resolveEngine, type Solve } from "./engine.js";
import { numericWeight } from "./measure.js";
import {
  buildProblem,
  checkHelper,
  itemExtras,
  keepHostText,
  labelOf,
  lineAnchor,
  placeOptionsOf,
  resolveFont,
  SHARED,
  usableLine,
  type Label,
  type LabelOptions,
  type Mark,
} from "./options.js";
import { followAnchors, LOOK, renderLabels, type RenderOptions } from "./render.js";
import { LabelMemory } from "./stable.js";
import { SVG_NS } from "./svg.js";

type P = { x: number; y: number };

/** The parts of a Cytoscape node or edge used here, and by functions for `text` and `priority`. */
export interface CyElement {
  id(): string;
  data(name?: string): any;
  selected(): boolean;
  hasClass(name: string): boolean;
  visible(): boolean;
  effectiveOpacity(): number;
  style(name: string): unknown;
  style(props: Record<string, string | number>): unknown;
  removeStyle(names?: string): unknown;
  boundingBox?(): unknown;
}

/** Those of a node alone. */
export interface CyNode extends CyElement {
  position(): P;
  outerWidth(): number;
  outerHeight(): number;
  degree(includeLoops?: boolean): number;
  isParent?(): boolean;
}

/** Those of an edge alone. */
export interface CyEdge extends CyElement {
  /** Where Cytoscape draws the edge's label (needs a renderer). */
  midpoint?(): P | undefined;
  source(): { position(): P };
  target(): { position(): P };
  sourceEndpoint(): P;
  targetEndpoint(): P;
  segmentPoints?(): P[] | undefined;
  controlPoints?(): P[] | undefined;
}

/** The parts of a Cytoscape core used here. */
export interface CytoscapeLike {
  nodes(): { forEach(f: (n: CyNode, i: number) => void): unknown };
  edges(): { forEach(f: (e: CyEdge, i: number) => void): unknown };
  zoom(): number;
  pan(): P;
  container(): HTMLElement | null;
  on(events: string, handler: () => void): unknown;
  off(events: string, handler: () => void): unknown;
  batch(f: () => void): unknown;
}

export interface CytoscapeLabelOptions extends Omit<LabelOptions<CyNode>, "id">, Omit<RenderOptions, "font"> {
  /**
   * Label text (default: the node's `label` style, which Cytoscape draws); without one, the
   * label is hidden. A string, here and for `priority`, names a field of the node's data.
   */
  text?: LabelOptions<CyNode>["text"];
  /** Edges as obstacles (default `true`). */
  avoidEdges?: boolean;
  /**
   * Place the labels of edges along their lines (default `true`): every visible edge with
   * a label gets `text-margin-x/y` and `text-rotation`. `false` leaves them as styled.
   */
  edgeLabels?: boolean;
  /** Label text of an edge (default: the edge's `label` style), as `text`. */
  edgeText?: (e: CyEdge, i: number) => string | Label | null | undefined;
  /** Re-solve delay after graph changes in ms (default 30). */
  debounce?: number;
  onResult?: (result: LabelResult) => void;
  onError?: (error: unknown) => void;
}

const { id: _, ...NODE } = SHARED;
const OPTIONS: Kinds<CytoscapeLabelOptions> = {
  ...NODE,
  ...LOOK,
  avoidEdges: ["boolean"],
  edgeLabels: ["boolean"],
  edgeText: ["function"],
  debounce: ["number"],
  onResult: ["function"],
  onError: ["function"],
};

export interface GraphLabels {
  /** Solves again, after a change that Cytoscape has no event for: other styles or classes, moved nodes. */
  update(): void;
  /** Gives the labels back to Cytoscape, as the app has styled them. */
  remove(): void;
  readonly result: LabelResult | undefined;
}

function attempt<T>(f: () => T): T | undefined {
  try {
    return f() ?? undefined;
  } catch {
    return undefined;
  }
}

/**
 * A node as a mark of w × h px: the shape that Cytoscape draws, a polygon with points from
 * -1 to 1. They need a renderer; without one, all but an ellipse is a rectangle.
 */
function markOf(cy: CytoscapeLike, n: CyNode, w: number, h: number): Mark {
  if (String(n.style("shape")) === "ellipse") return Math.abs(w - h) < 1e-9 ? { shape: "circle", r: w / 2 } : { shape: "ellipse", rx: w / 2, ry: h / 2 };
  const unit = attempt((): number[] => {
    const renderer = (cy as any).renderer();
    return renderer.nodeShapes[renderer.getNodeShape(n)].points;
  });
  if (!unit?.some((v) => Math.abs(v) < 1 - 1e-6)) return { shape: "rect", w, h };
  const points: [number, number][] = [];
  for (let k = 0; k < unit.length; k += 2) points.push([(unit[k]! * w) / 2, (unit[k + 1]! * h) / 2]);
  return { shape: "polygon", points, relative: true };
}

/** The points of a curved edge: quadratic curves, which meet halfway between the control points. */
function curve(a: P, controls: readonly P[], b: P): P[] {
  const out = [a];
  controls.forEach((c, i) => {
    const from = out[out.length - 1]!;
    const next = controls[i + 1];
    const to = next ? { x: (c.x + next.x) / 2, y: (c.y + next.y) / 2 } : b;
    for (let t = 0.125; t <= 1; t += 0.125) {
      const [u, v, w] = [(1 - t) * (1 - t), 2 * t * (1 - t), t * t];
      out.push({ x: u * from.x + v * c.x + w * to.x, y: u * from.y + v * c.y + w * to.y });
    }
  });
  return out;
}

/** Where Cytoscape centers an edge's label: halfway along it (between its nodes without a renderer). */
function middle(e: CyEdge): P {
  const m = attempt(() => e.midpoint?.());
  if (m && Number.isFinite(m.x) && Number.isFinite(m.y)) return m;
  const [a, b] = [e.source().position(), e.target().position()];
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

const px = (v: unknown, fallback: number) => {
  const n = Number.parseFloat(String(v ?? ""));
  return Number.isFinite(n) ? n : fallback;
};

/**
 * The size that Cytoscape keeps of the label it draws for an element: wrapped, transformed,
 * with background and border, and 2 px on each side to be safe; `mainRot` is that of the
 * upright box around a turned one, `lines` the height of its lines alone. It needs a renderer.
 */
const sizeOf = (e: CyElement, which: "main" | "mainRot"): { w: number; h: number; lines: number } | undefined =>
  attempt(() => {
    e.boundingBox!(); // brings it up to date
    const { labelBounds, rstyle } = (e as any)._private;
    const { w, h } = labelBounds[which];
    return { w, h, lines: rstyle.labelHeight };
  });

/** The styles by which a label is moved, turned and hidden. */
const STYLES = ["text-halign", "text-valign", "text-margin-x", "text-margin-y", "text-rotation", "text-opacity"];

/** Those of them that the app has set on the element itself, over its stylesheet. */
const ownStyles = (e: CyElement): Record<string, string> => {
  const set = STYLES.map((name) => [name, (e as any).pstyle(name)] as const);
  return Object.fromEntries(set.filter(([, p]) => p?.bypass).map(([name, p]) => [name, p.strValue]));
};

/** The helper of each graph: a new one replaces it, as two would set the same styles. */
const helpers = new WeakMap<CytoscapeLike, GraphLabels>();

export function labelCytoscape(cy: CytoscapeLike, options: CytoscapeLabelOptions = {}): GraphLabels {
  checkHelper("labelCytoscape", options, OPTIONS);
  const dataOf = <A>(accessor: A | string) => (typeof accessor === "string" ? (n: CyNode) => n.data(accessor) : accessor);
  options = { ...options, text: dataOf(options.text), priority: dataOf(options.priority) };
  helpers.get(cy)?.remove();
  const runner = new LatestRunner(resolveEngine(options.engine));
  let gone = false;
  const memory = new LabelMemory();
  // every element styled so far, with the app's own styles
  const own = new WeakMap<CyElement, Record<string, string>>();
  // the labeled elements, each with the point that Cytoscape centers the label on without
  // margins and that the label moves with; a node's label has a `valign`
  let elements = new Map<string, { e: CyElement; at: () => P; valign?: "center" | "top" }>();
  let font = resolveFont(options.font, { family: "Helvetica Neue, Helvetica, sans-serif", size: 16 });
  const doc = cy.container()?.ownerDocument;
  let svg: SVGSVGElement | undefined;
  let group: SVGGElement | undefined;
  if (doc && cy.container()) {
    svg = doc.createElementNS(SVG_NS, "svg") as SVGSVGElement;
    svg.style.cssText = "position:absolute;left:0;top:0;width:100%;height:100%;overflow:visible;pointer-events:none;z-index:1";
    group = doc.createElementNS(SVG_NS, "g") as SVGGElement;
    svg.appendChild(group);
    cy.container()!.appendChild(svg);
  }

  const viewport = () => {
    if (!group) return;
    const pan = cy.pan();
    group.setAttribute("transform", `translate(${pan.x},${pan.y}) scale(${cy.zoom()})`);
  };

  /** Sets these styles of an element's label; the others are the app's. */
  const restyle = (e: CyElement, styles: Record<string, string | number>) => {
    if (!own.has(e)) own.set(e, ownStyles(e));
    e.removeStyle(STYLES.join(" "));
    e.style({ ...own.get(e), ...styles });
  };
  /** Hides a label that Cytoscape would draw and the app has no text for. */
  const mute = (e: CyElement) => {
    if (e.style("label") && px(e.style("text-opacity"), 1)) restyle(e, { "text-opacity": 0 });
  };

  /** How strongly Cytoscape draws an element's label (0: not at all). */
  const strength = (e: CyElement): number =>
    e.visible() && attempt(() => (cy as any).renderer().eleTextBiggerThanMin(e)) !== false ? e.effectiveOpacity() * px(e.style("text-opacity"), 1) : 0;
  let led: LabelResult | undefined;
  let drawnAt = "";
  /** Draws the leaders where their labels are, as strongly as these. */
  const leaders = () => {
    if (!group || !led) return;
    const at = new Map<string, [number, number]>();
    const leaderOpacity = new Map<string, number>();
    for (const { id } of led.placements) {
      const l = elements.get(id);
      const s = l ? strength(l.e) : 0;
      if (!s) continue;
      const { x, y } = l!.at();
      at.set(id, [x, y]);
      leaderOpacity.set(id, s);
    }
    const now = JSON.stringify([...at, ...leaderOpacity]);
    if (now === drawnAt) return;
    drawnAt = now;
    renderLabels(group, followAnchors(led, memory.anchors, at), { ...options, font, leaderOpacity });
  };

  const apply = (r: LabelResult) => {
    cy.batch(() => {
      for (const p of r.placements) {
        const l = elements.get(p.id);
        const at = memory.anchors.get(p.id);
        if (!l || !at) continue;
        if (!p.placed || !p.box) {
          restyle(l.e, { "text-opacity": 0 });
          continue;
        }
        restyle(l.e, {
          ...(l.valign ? { "text-halign": "center", "text-valign": l.valign } : { "text-rotation": `${p.rotation ?? 0}deg` }),
          "text-margin-x": p.box.x + p.box.w / 2 - at[0],
          "text-margin-y": p.box.y + p.box.h / 2 - at[1],
        });
      }
    });
    // Cytoscape draws the texts
    const rest = r.placements.filter((p) => p.leader || options.renderPart);
    led = { ...r, placements: rest.map((p) => ({ ...p, text: undefined, parts: undefined })) };
    drawnAt = "";
    leaders();
    viewport();
    options.onResult?.(r);
  };

  /** The font of an element's label. */
  const fontOf = (e: CyElement) => ({
    size: px(e.style("font-size"), 16),
    family: String(e.style("font-family") || font.family),
    weight: numericWeight(String(e.style("font-weight") ?? "")),
    ...(e.style("font-style") === "italic" ? { style: "italic" as const } : {}),
  });
  /** A label in the size that Cytoscape draws it in; without a renderer, the engine measures it. */
  const drawn = (label: Label, e: CyElement, which: "main" | "mainRot"): Label => {
    if (label.type !== "text") return label;
    const size = sizeOf(e, which);
    return { ...(size ? { width: size.w - 4, height: size.h - 4 } : {}), ...label, font: fontOf(e) };
  };

  const prepare = (): Solve => {
    elements = new Map();
    const anchors = new Map<string, [number, number]>();
    const track = (e: CyElement, at: () => P, valign?: "center" | "top") => {
      elements.set(e.id(), { e, at, valign });
      const { x, y } = at();
      anchors.set(e.id(), [x, y]);
    };
    const items: LabelProblem["items"] = [];
    const unlabeled: NonNullable<VectorLayer["shapes"]> = [];
    let first: CyNode | undefined;
    cy.nodes().forEach((n, i) => {
      if (!n.visible()) return;
      const label = labelOf(options, n, i, (node) => node.style("label"));
      const pos = n.position();
      const w = n.outerWidth();
      const h = n.outerHeight();
      if (label) first ??= n;
      else mute(n);
      if (n.isParent?.()) {
        // a frame around its nodes, no mark: named along the top edge, where Cytoscape keeps
        // the name when the frame grows with the nodes and names in it
        if (!label) return;
        const border = px(n.style("border-width"), 0);
        const top = () => n.position().y - (n.outerHeight() - border) / 2;
        const lines = sizeOf(n, "main")?.lines ?? px(n.style("font-size"), 16);
        track(n, () => ({ x: n.position().x, y: top() - lines / 2 }), "top");
        const edge = lineAnchor([[pos.x - w / 2, top()], [pos.x + w / 2, top()]], border);
        items.push({ id: n.id(), anchor: edge, label: drawn(label, n, "mainRot"), ...itemExtras(options, n, i, n.id()) });
        return;
      }
      const mark = markOf(cy, n, w, h);
      if (!label) {
        unlabeled.push({ ...mark, x: pos.x, y: pos.y });
        return;
      }
      track(n, () => n.position(), "center");
      items.push({ id: n.id(), anchor: { type: "point", x: pos.x, y: pos.y, mark }, label: drawn(label, n, "mainRot"), ...itemExtras(options, n, i, n.id()) });
    });
    if (first && !options.font) font = resolveFont(fontOf(first), font);
    const polylines: [number, number][][] = [];
    let edgeWidth = 1;
    if (options.avoidEdges !== false || options.edgeLabels !== false) {
      cy.edges().forEach((e, i) => {
        if (!e.visible()) return;
        // endpoints and bends need a renderer; headless instances fall back to the centres
        const a = attempt(() => e.sourceEndpoint()) ?? e.source().position();
        const b = attempt(() => e.targetEndpoint()) ?? e.target().position();
        const controls = attempt(() => e.controlPoints?.());
        const path = controls ? curve(a, controls, b) : [a, ...(attempt(() => e.segmentPoints?.()) ?? []), b];
        const pts = path.map((p) => [p.x, p.y] as [number, number]);
        if (!pts.every((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]))) return;
        const width = px(e.style("width"), 1);
        if (options.avoidEdges !== false) {
          polylines.push(pts);
          edgeWidth = Math.max(edgeWidth, width);
        }
        if (options.edgeLabels === false) return;
        const label = labelOf<CyEdge>({ text: options.edgeText }, e, i, (edge) => edge.style("label"));
        if (!label) mute(e);
        const line = usableLine(pts);
        if (!line || !label) return;
        track(e, () => middle(e));
        items.push({ id: e.id(), anchor: lineAnchor(line, width), label: drawn(label, e, "main") });
      });
    }
    const vector: VectorLayer[] = [];
    if (unlabeled.length) vector.push({ class: "nodes", shapes: unlabeled });
    if (polylines.length) vector.push({ class: "edges", polylines, width: edgeWidth });
    const avoid = { ...options.avoid, label: { nodes: "hard" as const, ...options.avoid?.label } };
    const warm = memory.warmStart(anchors);
    const base = { items, ...(vector.length ? { obstacles: { vector } } : {}), ...(warm ? { warm_start: warm } : {}) };
    const problem = keepHostText(buildProblem(base, { ...options, avoid }, font));
    return {
      problem,
      options: placeOptionsOf(options),
      onResult: (r) => {
        memory.remember(r, anchors);
        apply(r);
      },
    };
  };
  const solve = () => {
    if (!gone) runner.run(prepare, errorHandler(options.onError));
  };

  let timer: ReturnType<typeof setTimeout> | undefined;
  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(solve, options.debounce ?? 30);
  };
  const events = "layoutstop add remove move data dragfree";
  /** Ends whatever could still run: with the helper, or with the graph. */
  const stop = () => {
    gone = true;
    clearTimeout(timer);
    runner.cancel();
    svg?.remove();
  };
  const free = (e: CyElement) => {
    if (own.has(e)) restyle(e, {});
  };
  cy.on(events, schedule);
  cy.on("viewport", viewport);
  cy.on("render", leaders);
  cy.on("destroy", stop);
  solve();

  const labels: GraphLabels = {
    update: solve,
    remove() {
      if (gone) return;
      stop();
      cy.off(events, schedule);
      cy.off("viewport", viewport);
      cy.off("render", leaders);
      cy.off("destroy", stop);
      cy.batch(() => {
        cy.nodes().forEach(free);
        cy.edges().forEach(free);
      });
    },
    get result() {
      return memory.result;
    },
  };
  helpers.set(cy, labels);
  return labels;
}
