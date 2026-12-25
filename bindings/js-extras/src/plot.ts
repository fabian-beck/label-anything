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
 * It accepts the options of `Plot.text` (channels, `fill`, `title`, `lineWidth`, ...), but
 * for those that place or turn the text, plus the helper options. Marks drawn before it
 * (dots, lines, axes) are obstacles; put it last.
 * Plot's grid lines are not: they are faint, and labels may cover them. In a faceted plot,
 * labels stay in their facet. Labels with an asynchronous engine are filled in when the
 * result arrives.
 */
import { initializer, text as plotText, type RenderableMark, type TextOptions } from "@observablehq/plot";
import type { LabelProblem, LabelResult } from "@label-anything/core";
import { nearest, type KindsOf } from "./check.js";
import { andThen, resolveEngine } from "./engine.js";
import { measureIn, numericWeight, type CssFont } from "./measure.js";
import { buildProblem, checkHelper, itemExtras, placeOptionsOf, SHARED, type LabelOptions } from "./options.js";
import { renderLabels, type Placement } from "./render.js";
import { snapshotSvg, SVG_NS } from "./svg.js";

/** Options of `Plot.text` for what the engine decides, or does not measure. */
const EXCLUDED = ["clip", "render", "dx", "dy", "rotate", "textAnchor", "lineAnchor", "lineHeight", "fontVariant"] as const;

export interface LabelMarkOptions<D>
  extends Omit<TextOptions, (typeof EXCLUDED)[number] | "fontWeight" | "fontStyle">,
    Omit<LabelOptions<D>, "text" | "id" | "font"> {
  /** Radius of the labeled marks (px), e.g. the `r` of a `Plot.dot` (default 3). */
  r?: number;
  /** Label font, with `fontFamily` and `fontSize`. Default: the font in the plot's `style` (its size in px), else 10 px `system-ui`. */
  fontWeight?: number | "normal" | "bold";
  fontStyle?: "normal" | "italic";
  /** Use the marks drawn before this one, grid lines aside, as obstacles (default `true`). */
  background?: boolean;
  /** Called with each result (one per facet), in px of the whole plot. */
  onResult?: (result: LabelResult) => void;
  render?: never;
}

const { text: _, id: __, font: ___, ...OWN } = SHARED;
/** The options that `Plot.text` does not have. */
const OPTIONS = { ...OWN, r: ["number"], background: ["boolean"], onResult: ["function"] } satisfies KindsOf;

/** Plot's text mark: those of its options that are constants. */
type TextMark = { frameAnchor?: string; fill?: string; fontFamily?: string; fontSize?: number | string; fontWeight?: string; fontStyle?: string };
type Values = { x?: ArrayLike<number>; y?: ArrayLike<number>; fontSize?: ArrayLike<number> };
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
type Context = { ownerSVGElement?: SVGSVGElement };
type Draw = (index: Index, scales: Scales, values: Values, dimensions: Dimensions, context: Context) => SVGGElement;

/** A font size in px; `undefined` for one that depends on the page (`1.2em`, `small`). */
const px = (size: unknown): number | undefined => (/^[\d.]+(px)?$/.test(String(size)) ? Number.parseFloat(String(size)) : undefined);

/** The font of a text mark: its own, else the one in the plot's `style`, else Plot's. */
function fontOf(mark: TextMark, plot: Partial<CSSStyleDeclaration> = {}): CssFont {
  return {
    family: mark.fontFamily ?? (plot.fontFamily || "system-ui, sans-serif"),
    size: px(mark.fontSize) ?? px(plot.fontSize) ?? 10,
    weight: numericWeight(mark.fontWeight ?? plot.fontWeight),
    italic: (mark.fontStyle ?? plot.fontStyle) === "italic",
  };
}

/** What a text of Plot says, line by line (it may also hold a `<title>`). */
function wordsOf(text: Element): string {
  const lines = Array.from(text.querySelectorAll("tspan"));
  return (lines.length ? lines : [text]).map((e) => e.firstChild?.nodeValue ?? "").join("\n");
}

/** Gives a label what Plot gave its text: colours, title, link, … */
function dress(label: SVGTextElement, text: SVGTextElement): void {
  for (const { name, value } of Array.from(text.attributes)) {
    if (name !== "transform" && !label.hasAttribute(name)) label.setAttribute(name, value);
  }
  if (text.style?.mixBlendMode) label.style.mixBlendMode = text.style.mixBlendMode;
  label.append(...Array.from(text.querySelectorAll("title")));
  const link = text.parentElement;
  if (link?.localName === "a") {
    label.replaceWith(link);
    link.replaceChildren(label);
  }
}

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
    background = true,
    onResult,
    ...textOptions
  } = options;
  const helper: LabelOptions<D> = { engine, priority, attrs, preset, avoid, leaders, placement, solver, padding, problem, measure, placeOptions };
  checkHelper("labelAnything", { ...helper, ...{ r, background, onResult } }, OPTIONS);
  // (Plot leaves it at that when it does not know an option)
  for (const [name, value] of Object.entries(textOptions)) {
    if (value === undefined || value === null) continue;
    if (EXCLUDED.some((n) => n === name)) throw new TypeError(`labelAnything: the option "${name}" of Plot.text has no effect: the engine places, turns and wraps the texts`);
    const near = nearest(name, Object.keys(OPTIONS));
    if (near) throw new TypeError(`labelAnything: there is no option "${name}" (did you mean "${near}"?)`);
  }
  /** What the labels stand for: the rows of `data`, or what a transform makes of them, such as groups. */
  let rows: D[] = [];

  /** The groups drawn by this mark: those of the facets before are not in their places yet. */
  const own = new WeakSet<Element>();

  function render(this: TextMark, index: Index, scales: Scales, values: Values, dimensions: Dimensions, context: Context, next: Draw): SVGGElement {
    // Plot draws its texts: the labels take their words and looks from them, and their places
    // from the engine.
    const g = next(index, scales, values, dimensions, context);
    const texts = Array.from(g.querySelectorAll("text"));
    g.setAttribute("aria-label", "labels");
    own.add(g);
    const doc = g.ownerDocument;
    const layer = doc.createElementNS(SVG_NS, "g") as SVGGElement;
    g.removeAttribute("transform");
    g.replaceChildren(layer);
    // Plot renders the facets on top of each other and moves each by (tx, ty) when it has them
    // all. A facet is labeled in its part of the plot, in the coordinates of the plot.
    const faceted = index.fi !== undefined;
    const { width, height } = dimensions.facet ?? dimensions;
    const canvas: LabelProblem["canvas"] = { width, height };
    let [tx, ty] = [0, 0];
    if (faceted) {
      if (scales.fx) tx = scales.fx(index.fx) - dimensions.marginLeft;
      if (scales.fy) ty = scales.fy(index.fy) - dimensions.marginTop;
      const [x0, x1] = facetSpan(scales.fx, index.fx, width);
      const [y0, y1] = facetSpan(scales.fy, index.fy, height);
      canvas.region = [x0, y0, x1 - x0, y1 - y0];
      layer.setAttribute("transform", `translate(${-tx},${-ty})`);
    }
    const { x: X, y: Y, fontSize: FS } = values;
    // Plot's own mark offset: half a pixel on low-DPI screens (crisp edges), half a band
    const view = doc.defaultView as { devicePixelRatio?: number } | null;
    const offset = view && (view.devicePixelRatio ?? 1) > 1 ? 0 : 0.5;
    const ox = tx + offset + (X && scales.x?.bandwidth ? scales.x.bandwidth() / 2 : 0);
    const oy = ty + offset + (Y && scales.y?.bandwidth ? scales.y.bandwidth() / 2 : 0);
    const [cx, cy] = frameAnchorOf(this.frameAnchor ?? "middle", dimensions);
    const items: LabelProblem["items"] = [];
    const textOf = new Map<string, SVGTextElement>();
    index.forEach((i, k) => {
      const text = wordsOf(texts[k]!);
      const x = (X ? X[i]! : cx) + ox;
      const y = (Y ? Y[i]! : cy) + oy;
      if (!text || !Number.isFinite(x) || !Number.isFinite(y)) return;
      const label: LabelProblem["items"][number]["label"] = { type: "text", text };
      if (FS && Number.isFinite(FS[i])) label.font = { size: FS[i] };
      const id = String(i);
      items.push({ id, anchor: { type: "point", x, y, mark: { shape: "circle", r } }, label, ...itemExtras(helper, rows[i] as D, i, id) });
      textOf.set(id, texts[k]!);
    });
    const svg = context.ownerSVGElement;
    const font = fontOf(this, svg?.style);
    const obstacles: LabelProblem["obstacles"] | undefined =
      background && svg ? { svg: { source: snapshotSvg(svg, { exclude: (e) => isGrid(e) || own.has(e) }).source } } : undefined;
    const p = buildProblem({ canvas, items, ...(obstacles ? { obstacles } : {}) }, helper, font);
    const decorate = (label: SVGTextElement, { id }: Placement) => dress(label, textOf.get(id)!);
    const draw = (result: LabelResult) => {
      renderLabels(layer, result, { font, fill: this.fill, decorate });
      onResult?.(result);
    };
    const result = resolveEngine(engine).place(p, placeOptionsOf(helper, measureIn(doc)));
    void andThen(result, draw);
    return g;
  }

  // (a clip path, also one for all marks of the plot, would cut the labels in the margins)
  const drawn = { ...(textOptions as TextOptions), clip: null, render: render as unknown as TextOptions["render"] };
  return plotText(
    data as Iterable<D>,
    initializer(drawn, (transformed) => {
      rows = Array.from(transformed as ArrayLike<D>);
      return {};
    }),
  );
}
