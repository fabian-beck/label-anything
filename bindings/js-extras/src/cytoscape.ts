/**
 * Cytoscape.js: node and edge labels placed by Label Anything.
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
 * (if enabled) are drawn in an SVG overlay. Unlabeled nodes are hard obstacles (class
 * `nodes`), edges soft ones (class `edges`). Cytoscape draws the labels as styled (wrapped,
 * in capitals, on a background, turned), and the solve takes their size from it: they are
 * moved but never wrapped or shrunk (the ladder leaves out `wrap`, `truncate` and `shrink`).
 *
 * An edge with a label (its `label` style, or `edgeText`) is labeled along its line: the
 * helper sets the edge's `text-margin-x/y` and `text-rotation`, so the label stands
 * beside the edge, turned to its direction, clear of the nodes and of the other labels
 * (`edgeLabels: false` leaves edge labels to Cytoscape).
 */
import type { LabelProblem, LabelResult, VectorLayer } from "@label-anything/core";
import { errorHandler, LatestRunner, resolveEngine, type Solve } from "./engine.js";
import { numericWeight } from "./measure.js";
import {
  buildProblem,
  itemExtras,
  keepHostText,
  labelOf,
  lineAnchor,
  lineMiddle,
  placeOptionsOf,
  resolveFont,
  usableLine,
  type Label,
  type LabelOptions,
  type Mark,
} from "./options.js";
import { renderLabels, type RenderOptions } from "./render.js";
import { SVG_NS } from "./svg.js";

type P = { x: number; y: number };

/** The parts of a Cytoscape node or edge used here. */
export interface CyElement {
  id(): string;
  data(name?: string): any;
  visible(): boolean;
  style(name: string): unknown;
  style(props: Record<string, string | number>): unknown;
  removeStyle(names?: string): unknown;
  boundingBox?(): unknown;
}

/** The parts of a Cytoscape node used here, and by functions for `text` and `priority`. */
export interface CyNode extends CyElement {
  position(): P;
  outerWidth(): number;
  outerHeight(): number;
  degree(includeLoops?: boolean): number;
}

/** The parts of a Cytoscape edge used here. */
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
  /** Label text (default: the node's `label` style, e.g. `data(label)`). */
  text?: LabelOptions<CyNode>["text"];
  /** Edges as obstacles (default `true`). */
  avoidEdges?: boolean;
  /**
   * Place the labels of edges along their lines (default `true`): every visible edge with
   * a label gets `text-margin-x/y` and `text-rotation`. `false` leaves them as styled.
   */
  edgeLabels?: boolean;
  /** Label text of an edge (default: the edge's `label` style, e.g. `data(label)`). */
  edgeText?: (e: CyEdge, i: number) => string | Label | null | undefined;
  /** Re-solve delay after graph changes in ms (default 30). */
  debounce?: number;
  onResult?: (result: LabelResult) => void;
  onError?: (error: unknown) => void;
}

export interface GraphLabels {
  update(): void;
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

const px = (v: unknown, fallback: number) => {
  const n = Number.parseFloat(String(v ?? ""));
  return Number.isFinite(n) ? n : fallback;
};

/**
 * The size in which Cytoscape draws an element's label: wrapped, transformed, with background
 * and border, that of a node also turned (`mainRot`; an edge's label is turned by the solve).
 * It needs a renderer; without one, the engine measures the text.
 */
function drawnSize(e: CyElement, bounds: "main" | "mainRot"): { width: number; height: number } | undefined {
  return attempt(() => {
    e.boundingBox!(); // brings the bounds up to date
    const b = (e as unknown as { _private: { labelBounds: Record<string, { w: number; h: number } | null> } })._private.labelBounds[bounds];
    return b ? { width: b.w - 4, height: b.h - 4 } : undefined; // (with 2 px on each side to be safe)
  });
}

export function labelCytoscape(cy: CytoscapeLike, options: CytoscapeLabelOptions = {}): GraphLabels {
  const runner = new LatestRunner(resolveEngine(options.engine));
  let result: LabelResult | undefined;
  let nodes = new Map<string, CyNode>();
  // the labeled edges, each with the point its label is drawn at without margins
  let edges = new Map<string, { edge: CyEdge; mid: P }>();
  let font = resolveFont(options.font, { family: "Helvetica Neue, Helvetica, sans-serif", size: 16 });
  const doc = cy.container()?.ownerDocument;
  let svg: SVGSVGElement | undefined;
  let group: SVGGElement | undefined;
  if (doc && cy.container()) {
    svg = doc.createElementNS(SVG_NS, "svg") as SVGSVGElement;
    svg.setAttribute("style", "position:absolute;left:0;top:0;width:100%;height:100%;overflow:visible;pointer-events:none;z-index:1");
    group = doc.createElementNS(SVG_NS, "g") as SVGGElement;
    svg.appendChild(group);
    cy.container()!.appendChild(svg);
  }

  const viewport = () => {
    if (!group) return;
    const pan = cy.pan();
    group.setAttribute("transform", `translate(${pan.x},${pan.y}) scale(${cy.zoom()})`);
  };

  const apply = (r: LabelResult) => {
    result = r;
    cy.batch(() => {
      for (const p of r.placements) {
        const n = nodes.get(p.id);
        if (!n) continue;
        if (p.placed && p.box) {
          const pos = n.position();
          n.removeStyle("text-opacity");
          n.style({
            "text-halign": "center",
            "text-valign": "center",
            "text-margin-x": p.box.x + p.box.w / 2 - pos.x,
            "text-margin-y": p.box.y + p.box.h / 2 - pos.y,
          });
        } else {
          n.style({ "text-opacity": 0 });
        }
      }
      for (const p of r.placements) {
        const e = edges.get(p.id);
        if (!e) continue;
        if (p.placed && p.box) {
          e.edge.removeStyle("text-opacity");
          // Cytoscape draws an edge's label centered on the edge's midpoint plus the
          // margins, turned about that point
          e.edge.style({
            "text-margin-x": p.box.x + p.box.w / 2 - e.mid.x,
            "text-margin-y": p.box.y + p.box.h / 2 - e.mid.y,
            "text-rotation": `${p.rotation ?? 0}deg`,
          });
        } else {
          e.edge.style({ "text-opacity": 0 });
        }
      }
    });
    if (group) {
      // only the leaders: Cytoscape draws the texts
      renderLabels(group, { ...r, placements: r.placements.map((p) => ({ ...p, text: undefined, parts: undefined })) }, { ...options, font });
      viewport();
    }
    options.onResult?.(r);
  };

  /** The font of an element's label. */
  const fontOf = (e: CyElement) => ({
    size: px(e.style("font-size"), 16),
    family: String(e.style("font-family") || font.family),
    weight: numericWeight(String(e.style("font-weight") ?? "")),
    ...(e.style("font-style") === "italic" ? { style: "italic" as const } : {}),
  });
  /** A label as Cytoscape draws it. */
  const drawn = (label: Label, e: CyElement, bounds: "main" | "mainRot"): Label =>
    label.type === "text" ? { ...drawnSize(e, bounds), ...label, font: fontOf(e) } : label;

  const prepare = (): Solve => {
    nodes = new Map();
    edges = new Map();
    const items: LabelProblem["items"] = [];
    const unlabeled: NonNullable<VectorLayer["shapes"]> = [];
    let first: CyNode | undefined;
    cy.nodes().forEach((n, i) => {
      if (!n.visible()) return;
      const pos = n.position();
      const w = n.outerWidth();
      const h = n.outerHeight();
      const shape = String(n.style("shape"));
      const mark: Mark =
        shape === "ellipse" ? (Math.abs(w - h) < 1e-9 ? { shape: "circle", r: w / 2 } : { shape: "ellipse", rx: w / 2, ry: h / 2 }) : { shape: "rect", w, h };
      const label = labelOf(options, n, i, (node) => node.style("label"));
      if (!label) {
        unlabeled.push({ ...mark, x: pos.x, y: pos.y });
        return;
      }
      first ??= n;
      nodes.set(n.id(), n);
      items.push({ id: n.id(), anchor: { type: "point", x: pos.x, y: pos.y, mark }, label: drawn(label, n, "mainRot"), ...itemExtras(options, n, i) });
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
        const line = usableLine(pts);
        const label = line ? labelOf<CyEdge>({ text: options.edgeText }, e, i, (edge) => edge.style("label")) : null;
        if (!line || !label) return;
        const m = attempt(() => e.midpoint?.());
        const [mx, my] = lineMiddle(line);
        edges.set(e.id(), { edge: e, mid: m && Number.isFinite(m.x) && Number.isFinite(m.y) ? m : { x: mx, y: my } });
        items.push({ id: e.id(), anchor: lineAnchor(line, width), label: drawn(label, e, "main") });
      });
    }
    const vector: VectorLayer[] = [];
    if (unlabeled.length) vector.push({ class: "nodes", shapes: unlabeled });
    if (polylines.length) vector.push({ class: "edges", polylines, width: edgeWidth });
    const avoid = { ...options.avoid, label: { nodes: "hard" as const, ...options.avoid?.label } };
    const problem = keepHostText(buildProblem({ items, ...(vector.length ? { obstacles: { vector } } : {}) }, { ...options, avoid }, font));
    return { problem, options: placeOptionsOf(options), onResult: apply };
  };
  const solve = () => runner.run(prepare, errorHandler(options.onError));

  let timer: ReturnType<typeof setTimeout> | undefined;
  const schedule = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      solve();
    }, options.debounce ?? 30);
  };
  const events = "layoutstop add remove data dragfree";
  cy.on(events, schedule);
  cy.on("viewport", viewport);
  solve();

  return {
    update: solve,
    remove() {
      if (timer !== undefined) clearTimeout(timer);
      cy.off(events, schedule);
      cy.off("viewport", viewport);
      runner.cancel();
      svg?.remove();
      cy.batch(() => {
        for (const n of nodes.values()) n.removeStyle("text-halign text-valign text-margin-x text-margin-y text-opacity");
        for (const e of edges.values()) e.edge.removeStyle("text-margin-x text-margin-y text-rotation text-opacity");
      });
    },
    get result() {
      return result;
    },
  };
}
