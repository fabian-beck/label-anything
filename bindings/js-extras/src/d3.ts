/**
 * d3: label the elements of a selection.
 *
 * ```js
 * import { labelSelection } from "@label-anything/extras/d3";
 * const dots = svg.selectAll("circle").data(cars).join("circle")...;
 * labelSelection(dots, (d) => d.name, { priority: (d) => d.power, leaders: "straight" });
 * ```
 *
 * Everything already drawn in the owner `<svg>` (axes, grid lines, other marks) becomes the
 * obstacle background (with the preset's SVG class rules), the selected elements are the
 * labeled marks (their true outlines), and the labels are drawn into a `<g>` of that
 * `<svg>`. No d3 import is needed: any object with `nodes()` and `data()` works.
 *
 * With `along`, elements that draw a line (the `<line>`s of a force graph's links, the
 * `<path>`s of roads) are labeled along it, turned to its direction:
 *
 * ```js
 * labelSelection(links, (d) => d.relation, { along: true });
 * ```
 */
import type { LabelProblem, LabelResult } from "@label-anything/core";
import type { Kinds } from "./check.js";
import { andThen, resolveEngine, type AnyEngine, type AsyncEngine, type Engine } from "./engine.js";
import { measureIn, numericWeight, type CssFont } from "./measure.js";
import { buildProblem, checkHelper, idOf, itemExtras, labelOf, lineAnchor, placeOptionsOf, resolveFont, SHARED, usableLine, type FontOptions, type Label, type LabelOptions } from "./options.js";
import { LOOK, renderLabels, type RenderOptions } from "./render.js";
import { inverseTransform, markBoxes, markLine, snapshotSvg, SVG_NS, transformFrom, viewBoxMatrix } from "./svg.js";

/**
 * The parts of a d3 selection used here. `nodes()` may hold entries that are not elements
 * (d3 types a joined selection's nodes as `Element | EnterElement | Document | Window |
 * null`); only elements with a label are used.
 */
export interface SelectionLike<D> {
  nodes(): ArrayLike<unknown>;
  data(): D[];
  /** Never called: d3's `data` is overloaded, so TypeScript infers the datum type `D` from `each`. */
  each?(f: (d: D, i: number) => void): unknown;
}

export interface LabelSelectionOptions<D> extends LabelOptions<D>, Omit<RenderOptions, "font"> {
  /**
   * Label font: the labels are measured and drawn in it. What it leaves out comes from the page:
   * the font of the group the labels are drawn into. Without a `size`, a group of 16 px, the
   * default of the browsers, gets labels of 11 px.
   */
  font?: FontOptions;
  /**
   * Use the owner SVG's other content as obstacles (default `true`); `false` avoids only
   * the labeled marks themselves.
   */
  background?: boolean;
  /**
   * Label the elements that draw a line along it (default `false`): an element that draws
   * one open stroked line and fills nothing (`<line>`, `<polyline>`, an unfilled `<path>`
   * of one subpath) becomes a line anchor, and its label is turned to the line's direction
   * (spec §6.5a). Other elements, and all of them without `along`, are labeled as marks.
   * The lines stay part of the background: other labels avoid them as the preset says.
   */
  along?: boolean | ((d: D, i: number) => boolean);
  /**
   * Group to draw into; it stays where it is. Default: a `<g data-la-labels>` of the owner
   * `<svg>`, moved to its end at each call, so that marks drawn again do not cover the labels.
   * It lets the mouse through to the marks (`pointer-events`).
   */
  container?: SVGGElement | Element;
  /** Name of the default container, to label several selections of one `<svg>` independently. */
  key?: string;
  /** Draw the labels (default `true`); `false` only computes the result. */
  draw?: boolean;
  /** Inline computed styles into the background snapshot (default `true` in browsers). */
  inlineStyles?: boolean;
}

const OPTIONS: Kinds<LabelSelectionOptions<unknown>> = {
  ...SHARED,
  ...LOOK,
  background: ["boolean"],
  along: ["boolean", "function"],
  container: ["object"],
  key: ["string"],
  draw: ["boolean"],
  inlineStyles: ["boolean"],
};

/** The last call for each container: with an async engine, the result of an earlier one is not drawn. */
const latest = new WeakMap<Element, object>();

/**
 * Label the elements of `selection`; returns the result (a promise for async engines). An
 * empty selection removes the labels drawn before from the `<svg>` of `container` or of the
 * element that was searched (`svg.selectAll(...)`).
 */
export function labelSelection<D>(
  selection: SelectionLike<D>,
  text: LabelOptions<D>["text"],
  options?: LabelSelectionOptions<D> & { engine?: Engine },
): LabelResult;
export function labelSelection<D>(
  selection: SelectionLike<D>,
  text: LabelOptions<D>["text"],
  options: LabelSelectionOptions<D> & { engine: AsyncEngine },
): Promise<LabelResult>;
export function labelSelection<D>(
  selection: SelectionLike<D>,
  text: LabelOptions<D>["text"],
  options: LabelSelectionOptions<D> = {},
): LabelResult | Promise<LabelResult> {
  checkHelper("labelSelection", options, OPTIONS);
  const opts: LabelSelectionOptions<D> = { ...options, text: text ?? options.text };
  const nodes = Array.from(selection.nodes()) as (Element | null)[];
  const data = selection.data();
  const engine: AnyEngine = resolveEngine(opts.engine);
  // an empty selection (a filter that leaves no row) still names its parents, in d3's `_parents`
  const parents = (selection as { _parents?: (Element | null)[] })._parents ?? [];
  const svgs = new Set((nodes.length ? nodes : [opts.container, ...parents]).map(ownerSvg).filter((s) => s !== null));
  if (svgs.size > 1) throw new Error("labelSelection: the selection is in several <svg>s: call it once for each of them");
  const [svg] = svgs;
  if (!svg) {
    if (nodes.length) throw new Error("labelSelection: the selection is not inside an <svg>");
    return engine.place({ canvas: { width: 1, height: 1 }, items: [] });
  }
  const container = opts.container ?? labelGroup(svg, opts.key ?? "default", opts.draw !== false);
  const inLabels = (e: Element) => e === container || e.hasAttribute("data-la-labels");

  // Keep only elements with a label; they become items with their own outline as mark.
  const marks: Element[] = [];
  const meta: { id: string; label: Label; extras: Partial<LabelProblem["items"][number]>; along: boolean }[] = [];
  nodes.forEach((node, i) => {
    const d = data[i] as D;
    const label = labelOf(opts, d, i, (dd) => (dd as { label?: unknown } | null)?.label);
    if (!label || !node) return;
    marks.push(node);
    const along = typeof opts.along === "function" ? opts.along(d, i) : opts.along === true;
    const id = idOf(opts, d, i);
    meta.push({ id, label, extras: itemExtras(opts, d, i, id), along });
  });

  const snapshot = snapshotSvg(svg, { marks, exclude: inLabels, inlineStyles: opts.inlineStyles });
  const { scene, boxes } = markBoxes(snapshot);
  const items: LabelProblem["items"] = [];
  meta.forEach((m, k) => {
    const b = boxes[k];
    if (!b) return; // draws nothing: cannot be labeled
    const drawn = m.along ? markLine(scene, snapshot.ids[k]!) : null;
    const line = drawn ? usableLine(drawn.points) : null;
    if (drawn && line) {
      items.push({ id: m.id, anchor: lineAnchor(line, drawn.width), label: m.label, ...m.extras });
      return;
    }
    items.push({ id: m.id, anchor: { type: "point", x: b.x + b.w / 2, y: b.y + b.h / 2 }, label: m.label, svg_id: snapshot.ids[k], ...m.extras });
  });

  const font = resolveFont(opts.font, fontOf(container.isConnected ? (container as SVGElement) : svg));
  const problem = buildProblem(
    {
      canvas: { width: scene.width, height: scene.height },
      items,
      obstacles: {
        svg: {
          source: snapshot.source,
          auto_mark_items: true,
          // without background, only the labeled marks are drawn geometry
          ...(opts.background === false ? { classes: [{ selector: "*", class: "ignore" }] } : {}),
        },
      },
    },
    opts,
    font,
  );
  if (opts.draw !== false) latest.set(container, opts);
  const result = engine.place(problem, placeOptionsOf(opts, measureIn(svg.ownerDocument)));
  return andThen(result, (r) => {
    if (opts.draw !== false && latest.get(container) === opts) {
      // the labels are in px of the drawing, wherever the container is
      const parent: Element | null = container.parentElement;
      const t = (parent === svg ? "" : transformFrom(parent, svg)) + inverseTransform(viewBoxMatrix(scene, svg.getAttribute("preserveAspectRatio")));
      if (t) container.setAttribute("transform", t);
      else container.removeAttribute("transform");
      container.replaceChildren(); // each call draws its labels anew
      renderLabels(container, r, { ...opts, font });
    }
    return r;
  });
}

/** The outermost `<svg>` that holds `node`. */
function ownerSvg(node: Element | null | undefined): SVGSVGElement | null {
  let top: SVGSVGElement | null = null;
  for (let e = node; e; e = e.parentElement) {
    if (e.namespaceURI === SVG_NS && e.localName === "svg") top = e as SVGSVGElement;
  }
  return top;
}

/** The helper's own layer of `svg`, last in it when it is drawn into: above marks added since the last call. */
function labelGroup(svg: SVGSVGElement, key: string, draw: boolean): Element {
  let g = Array.from(svg.children).find((c) => c.getAttribute("data-la-labels") === key);
  if (!g) {
    g = svg.ownerDocument.createElementNS(SVG_NS, "g");
    g.setAttribute("data-la-labels", key);
    g.setAttribute("class", "la-labels");
    g.setAttribute("pointer-events", "none");
  }
  if (draw && svg.lastElementChild !== g) svg.appendChild(g);
  return g;
}

/** The font an element has in the page; one that is not in it yet has only what it says itself. */
function fontOf(element: SVGElement): Partial<CssFont> {
  const cs = element.ownerDocument.defaultView?.getComputedStyle?.(element);
  if (!cs) return {};
  const get = (p: string) => cs.getPropertyValue(p) || element.style.getPropertyValue(p) || element.getAttribute(p);
  const size = Number(/^([\d.]+)(px)?$/.exec(get("font-size") ?? "")?.[1]);
  const weight = get("font-weight");
  return {
    family: get("font-family") || undefined,
    // the browser default (16px) is rarely meant for chart labels
    size: size > 0 && size !== 16 ? size : undefined,
    weight: weight ? numericWeight(weight) : undefined,
    italic: get("font-style") === "italic",
  };
}
