/**
 * Observable Plot: a text mark that places its labels with Label Anything.
 *
 * ```js
 * import * as Plot from "@observablehq/plot";
 * import { labelAnything } from "@label-anything/extras/plot";
 * Plot.plot({ marks: [
 *   Plot.dot(cars, { x: "power", y: "economy" }),
 *   labelAnything(cars, { x: "power", y: "economy", text: "name", priority: (d) => d.power }),
 * ]});
 * ```
 *
 * It accepts the options of `Plot.text` (channels, `fill`, `fontSize`, ...) plus the
 * helper options. Marks drawn before it (dots, lines, axes) are obstacles; put it last.
 * Plot's grid lines are not: they are faint, and labels may cover them. In a faceted plot,
 * labels stay in their facet. Labels with an asynchronous engine are filled in when the
 * result arrives.
 */
import { text as plotText, type RenderableMark, type TextOptions } from "@observablehq/plot";
import type { LabelProblem, LabelResult } from "@label-anything/core";
import { andThen, resolveEngine } from "./engine.js";
import { buildProblem, itemExtras, placeOptionsOf, resolveFont, type LabelOptions } from "./options.js";
import { renderLabels, type RenderOptions } from "./render.js";
import { snapshotSvg, SVG_NS } from "./svg.js";

export interface LabelMarkOptions<D>
  extends Omit<TextOptions, "render" | "fontWeight" | "fontStyle" | "fontFamily">,
    Omit<LabelOptions<D>, "text" | "id" | "font"> {
  /** Radius of the labeled marks (px), e.g. the `r` of a `Plot.dot` (default 3). */
  r?: number;
  /** Label font family/weight/style (size: the `fontSize` option, default 10). */
  fontFamily?: string;
  fontWeight?: number | "normal" | "bold";
  fontStyle?: "normal" | "italic";
  /** Use the marks drawn before this one, grid lines aside, as obstacles (default `true`). */
  background?: boolean;
  /** Called with each result (one per facet), in px of the whole plot. */
  onResult?: (result: LabelResult) => void;
  render?: never;
}

type Values = { x?: ArrayLike<number>; y?: ArrayLike<number>; text?: ArrayLike<unknown>; fontSize?: ArrayLike<number> };
/** Of a facet: the data in it, with its number `fi` and its values on the scales `fx` and `fy`. */
type Index = number[] & { fi?: number; fx?: unknown; fy?: unknown };
/** Of a facet: its size with the plot's margins around it, and in `facet` the size of the plot. */
type Dimensions = {
  width: number;
  height: number;
  marginTop: number;
  marginRight: number;
  marginBottom: number;
  marginLeft: number;
  facet?: { width: number; height: number };
};
type FacetScale = { (value: unknown): number; domain(): unknown[]; bandwidth(): number; step(): number };
type Scales = { x?: { bandwidth?(): number }; y?: { bandwidth?(): number }; fx?: FacetScale; fy?: FacetScale };
type Context = { document?: Document; ownerSVGElement?: SVGSVGElement };

/** Whether `e` holds the lines of a Plot grid (`x-grid`, `fy-grid`, …). */
const isGrid = (e: Element): boolean => /^f?[xy]-grid$/.test(e.getAttribute("aria-label") ?? "");

/** The part of the plot's 0…`size` px that belongs to a facet: up to the middle of the gap to the next, or to the edge. */
function facetSpan(scale: FacetScale | undefined, value: unknown, size: number): [number, number] {
  if (!scale) return [0, size];
  const starts = scale.domain().map((v) => scale(v));
  const [start, band] = [scale(value), scale.bandwidth()];
  const gap = scale.step() - band;
  return [start > Math.min(...starts) ? start - gap / 2 : 0, start < Math.max(...starts) ? start + band + gap / 2 : size];
}

/** Where Plot puts marks without `x` or `y`: at the frame anchor, by default in the middle of the frame. */
function frameAnchorOf(at: string, d: Dimensions): [number, number] {
  const [right, bottom] = [d.width - d.marginRight, d.height - d.marginBottom];
  return [
    /left$/.test(at) ? d.marginLeft : /right$/.test(at) ? right : (d.marginLeft + right) / 2,
    /^top/.test(at) ? d.marginTop : /^bottom/.test(at) ? bottom : (d.marginTop + bottom) / 2,
  ];
}

/** A `Plot.text` mark whose labels avoid each other and the rest of the plot. */
export function labelAnything<D>(data: Iterable<D> | ArrayLike<D>, options: LabelMarkOptions<D> = {}): RenderableMark {
  const {
    engine,
    priority,
    attrs,
    preset,
    avoid,
    leaders,
    placement,
    solver,
    padding,
    problem,
    measure,
    placeOptions,
    r = 3,
    fontFamily,
    fontWeight,
    fontStyle,
    background = true,
    onResult,
    halo,
    ...textOptions
  } = options as LabelMarkOptions<D> & Pick<RenderOptions, "halo">;
  const helper: LabelOptions<D> = { engine, priority, attrs, preset, avoid, leaders, placement, solver, padding, problem, measure, placeOptions };
  const rows = Array.from(data as ArrayLike<D>);
  const fontSize = typeof textOptions.fontSize === "number" ? textOptions.fontSize : 10;
  const font = resolveFont({ family: fontFamily, size: fontSize, weight: fontWeight, style: fontStyle }, { family: "system-ui, sans-serif" });

  /** The groups drawn by this mark: those of the facets before are not in their places yet. */
  const own = new WeakSet<Element>();

  function render(this: { frameAnchor?: string }, index: Index, scales: Scales, values: Values, dimensions: Dimensions, context: Context): SVGGElement {
    const doc = context.document ?? context.ownerSVGElement?.ownerDocument ?? globalThis.document;
    const g = doc.createElementNS(SVG_NS, "g") as SVGGElement;
    g.setAttribute("aria-label", "labels");
    own.add(g);
    // Plot renders the facets on top of each other and moves each by (tx, ty) when it has them
    // all. A facet is labeled in its part of the plot, in the coordinates of the plot.
    const faceted = index.fi !== undefined;
    const { width, height } = dimensions.facet ?? dimensions;
    const canvas: LabelProblem["canvas"] = { width, height };
    let [tx, ty] = [0, 0];
    let layer = g;
    if (faceted) {
      if (scales.fx) tx = scales.fx(index.fx) - dimensions.marginLeft;
      if (scales.fy) ty = scales.fy(index.fy) - dimensions.marginTop;
      const [x0, x1] = facetSpan(scales.fx, index.fx, width);
      const [y0, y1] = facetSpan(scales.fy, index.fy, height);
      canvas.region = [x0, y0, x1 - x0, y1 - y0];
      layer = g.appendChild(doc.createElementNS(SVG_NS, "g")) as SVGGElement;
      layer.setAttribute("transform", `translate(${-tx},${-ty})`);
    }
    const { x: X, y: Y, text: T, fontSize: FS } = values;
    // Plot's own mark offset: half a pixel on low-DPI screens (crisp edges), half a band
    const view = doc.defaultView as { devicePixelRatio?: number } | null;
    const offset = view && (view.devicePixelRatio ?? 1) > 1 ? 0 : 0.5;
    const ox = tx + offset + (X && scales.x?.bandwidth ? scales.x.bandwidth() / 2 : 0);
    const oy = ty + offset + (Y && scales.y?.bandwidth ? scales.y.bandwidth() / 2 : 0);
    const [cx, cy] = frameAnchorOf(this.frameAnchor ?? "middle", dimensions);
    const items: LabelProblem["items"] = [];
    for (const i of index) {
      const t = T?.[i];
      if (t === null || t === undefined || t === "") continue;
      const x = (X ? X[i]! : cx) + ox;
      const y = (Y ? Y[i]! : cy) + oy;
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      const label: LabelProblem["items"][number]["label"] = { type: "text", text: String(t) };
      if (FS && Number.isFinite(FS[i])) label.font = { size: FS[i] };
      const item: LabelProblem["items"][number] = {
        id: String(i),
        anchor: { type: "point", x, y, mark: { shape: "circle", r } },
        label,
        ...itemExtras(helper, rows[i] as D, i),
      };
      items.push(item);
    }
    const svg = context.ownerSVGElement;
    const obstacles: LabelProblem["obstacles"] | undefined =
      background && svg ? { svg: { source: snapshotSvg(svg, { exclude: (e) => isGrid(e) || own.has(e) }).source } } : undefined;
    const p = buildProblem({ canvas, items, ...(obstacles ? { obstacles } : {}) }, helper, font);
    const fill = typeof textOptions.fill === "string" ? textOptions.fill : undefined;
    const stroke = typeof textOptions.stroke === "string" ? textOptions.stroke : undefined;
    const draw = (result: LabelResult) => {
      renderLabels(layer, result, { font, fill, halo: halo ?? stroke ?? false });
      onResult?.(result);
    };
    const result = resolveEngine(engine).place(p, placeOptionsOf(helper));
    void andThen(result, draw);
    return g;
  }

  return plotText(data as Iterable<D>, { ...(textOptions as TextOptions), render: render as unknown as TextOptions["render"] });
}
