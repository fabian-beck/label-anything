/** Options shared by all helpers and the problem they turn into. */
import type { LabelProblem, PlaceOptions, Polyline } from "@label-anything/core";
import type { AnyEngine } from "./engine.js";
import { checkOptions, type Kinds, type KindsOf } from "./check.js";
import type { RenderOptions } from "./render.js";
import { measureIn, numericWeight, type CssFont, type MeasureFn } from "./measure.js";

export type Item = LabelProblem["items"][number];
export type Label = Item["label"];
export type LeaderStyle = NonNullable<NonNullable<LabelProblem["leaders"]>["style"]>;
/** Geometry of a labeled feature (spec §3.2). */
export type Mark = NonNullable<NonNullable<LabelProblem["defaults"]>["mark"]>;
/** A point anchor: the `type: "point"` variant of the problem's `Anchor`. */
export interface PointAnchor {
  type: "point";
  x: number;
  y: number;
  mark?: Mark;
}

/**
 * A line anchor: the `type: "line"` variant of the problem's `Anchor` (spec §6.5a). The
 * label goes along the polyline (an edge, a street), turned to its direction.
 */
export type LineAnchor = Extract<Item["anchor"], { type: "line" }>;

/** `points` (at least two, see `usableLine`) as the points of a line anchor. */
export function lineAnchor(points: Polyline, width?: number): LineAnchor {
  return { type: "line", points, ...(width !== undefined ? { width } : {}) };
}

/**
 * The point halfway along a polyline: the reference point of a line anchor, which results
 * report as the item's `anchor`.
 */
export function lineMiddle(points: readonly (readonly [number, number])[]): [number, number] {
  let total = 0;
  for (let k = 1; k < points.length; k++) total += Math.hypot(points[k]![0] - points[k - 1]![0], points[k]![1] - points[k - 1]![1]);
  let half = total / 2;
  for (let k = 1; k < points.length; k++) {
    const a = points[k - 1]!;
    const b = points[k]!;
    const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (half <= d && d > 0) return [a[0] + ((b[0] - a[0]) * half) / d, a[1] + ((b[1] - a[1]) * half) / d];
    half -= d;
  }
  const last = points[points.length - 1] ?? [0, 0];
  return [last[0], last[1]];
}

/** A polyline of at least two finite points with a length, else `null`. */
export function usableLine(points: readonly (readonly [number, number])[] | null | undefined): [number, number][] | null {
  if (!points || points.length < 2) return null;
  const out = points.map((p) => [p[0], p[1]] as [number, number]);
  if (!out.every((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]))) return null;
  return out.some((p) => p[0] !== out[0]![0] || p[1] !== out[0]![1]) ? out : null;
}

/** Whether the bounding box of a polyline touches a view of w × h px grown by `margin` px. */
export function lineInView(points: readonly (readonly [number, number])[], w: number, h: number, margin: number | null): boolean {
  const m = margin ?? 0;
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const p of points) {
    x0 = Math.min(x0, p[0]);
    x1 = Math.max(x1, p[0]);
    y0 = Math.min(y0, p[1]);
    y1 = Math.max(y1, p[1]);
  }
  return x1 >= -m && y1 >= -m && x0 <= w + m && y0 <= h + m;
}

/** Font options: CSS family list, size in px, weight, style. */
export interface FontOptions {
  family?: string;
  size?: number;
  weight?: number | "normal" | "bold";
  style?: "normal" | "italic";
}

/** Options every helper accepts (`D` is the datum type). */
export interface LabelOptions<D = unknown> {
  /** Solver: `@label-anything/core` (default), `@label-anything/wasm` or a worker engine. */
  engine?: AnyEngine;
  /** Label text, or a full label object (`{type: "text", ...}`, icons, composites); a string names the field that holds it. */
  text?: ((d: D, i: number) => string | Label | null | undefined) | string;
  /** Stable item ids (needed for warm starts across updates), or the field that holds them. Default: the index. */
  id?: ((d: D, i: number) => string | number) | string;
  /**
   * Item priority: a number per datum (higher = more important, kept when space runs out; a
   * number in a string, as in the rows of a CSV file, will do) or the field that holds it, or
   * the problem's `priority` section (terms, omission, budget, ...). A label that finds no other
   * place may then cover the marks of less important items, unless `avoid.label.lower_items` is
   * `"hard"`.
   */
  priority?: ((d: D, i: number) => number | string | null | undefined) | string | LabelProblem["priority"];
  /** Free data per item for priority terms and expressions (`item.attrs`). */
  attrs?: (d: D, i: number) => Record<string, unknown> | undefined;
  /** Preset: auto (default), scatter, map, graph, illustration, none. */
  preset?: LabelProblem["preset"];
  /**
   * Label font: the labels are measured and drawn in it, whatever the page's style sheets say.
   * A label object can have another family, size or weight (`font`), but no other style.
   */
  font?: FontOptions;
  /** Avoidance policy (`{label: {points: 0.3, ...}, leader: {...}}`). */
  avoid?: LabelProblem["avoid"];
  /**
   * Leaders: `false` keeps labels next to their anchors, a style name (`"straight"`,
   * `"elbow"`, ...) enables distant labels with that style, an object sets `leaders`.
   */
  leaders?: false | LeaderStyle | LabelProblem["leaders"];
  placement?: LabelProblem["placement"];
  solver?: LabelProblem["solver"];
  /** Keep labels this far inside the canvas edge (px): `canvas.padding` of the problem. */
  canvasPadding?: number;
  /**
   * Any other problem fields, merged last: they replace the helper's. Only the fields of
   * `defaults` and its `font` are added to those of the helper, which hold the font.
   */
  problem?: Partial<LabelProblem>;
  /**
   * Text measurement. Default: the browser's canvas (`canvasMeasure()`), which matches how
   * the labels are rendered; `false` uses the engine's built-in metrics.
   */
  measure?: MeasureFn | false;
  /** Further solve options (progress, signal, cost, ...). */
  placeOptions?: Omit<PlaceOptions, "measure">;
}

export const SHARED: Kinds<LabelOptions> = {
  engine: ["object"],
  text: ["function", "string"],
  id: ["function", "string"],
  priority: ["function", "string", "object"],
  attrs: ["function"],
  preset: ["string"],
  font: ["object"],
  avoid: ["object"],
  leaders: ["string", "object", false],
  placement: ["object"],
  solver: ["object"],
  canvasPadding: ["number"],
  problem: ["object"],
  measure: ["function", false],
  placeOptions: ["object"],
};
const FONT: Kinds<FontOptions> = { family: ["string"], size: ["number"], weight: ["number", "string"], style: ["string"] };

/** Checks the options of a helper, and in them its `font`. */
export function checkHelper(helper: string, options: object & { font?: FontOptions }, kinds: KindsOf): void {
  checkOptions(helper, options, kinds);
  if (options.font) checkOptions(`${helper}: font`, options.font, FONT);
}

export function resolveFont(font: FontOptions | undefined, fallback: Partial<CssFont> = {}): CssFont {
  return {
    family: font?.family ?? fallback.family ?? "sans-serif",
    size: font?.size ?? fallback.size ?? 11,
    weight: numericWeight(font?.weight ?? fallback.weight),
    italic: (font?.style ?? (fallback.italic ? "italic" : "normal")) === "italic",
  };
}

/**
 * The `overscan` option of the helpers for views that pan and zoom (maps, large graphs): how
 * far beyond the view, in px, items are labeled as well. The view is then a window on a
 * larger drawing (`canvas.overscan`, spec §2.3): labels near its edge keep their places
 * while it moves and are cut at the edge instead of being pushed inside. Default: 8 times
 * the font size, about the width of a label. `false`: only what is in view is labeled, and
 * every label stays inside the view.
 */
export type Overscan = number | false;

/** The overscan in px, `null` for a view that keeps its labels inside. */
export function resolveOverscan(overscan: Overscan | undefined, font: CssFont): number | null {
  if (overscan === false) return null;
  if (overscan === undefined) return 8 * font.size;
  return Number.isFinite(overscan) && overscan > 0 ? overscan : 0;
}

/** Whether (x, y) lies in a view of w × h px or at most `margin` px beyond it. */
export function inView(x: number, y: number, w: number, h: number, margin: number | null): boolean {
  const m = margin ?? 0;
  return x >= -m && y >= -m && x <= w + m && y <= h + m;
}

/**
 * How labels on a map look by default: dark on a white halo, whatever the page's colours (a dark
 * page has light text). With another halo, or none, the text has the colour of the page.
 */
export function mapLook<O extends Pick<RenderOptions, "fill" | "halo" | "leaderStroke">>(options: O): O {
  const { halo = "white", fill = "#222", leaderStroke = "#222" } = options;
  return halo === "white" ? { ...options, halo, fill, leaderStroke } : options;
}

/**
 * How far beyond a view its points are passed to the engine, in px: three times the
 * overscan. The engine labels those within the overscan; the points beyond it are marks
 * only (reason `outside`), known two overscans ahead, so that the labels in the overscan
 * keep off them before they come in and none has to make way later. `null` (no window):
 * the view alone.
 */
export function marksMargin(overscan: number | null): number | null {
  return overscan === null ? null : 3 * overscan;
}

/** What an accessor gives for a datum: the value of a function, or that of the field it names. */
function valueOf<D>(accessor: ((d: D, i: number) => unknown) | string, d: D, i: number): unknown {
  return typeof accessor === "string" ? (d as Record<string, unknown> | null)?.[accessor] : accessor(d, i);
}

/** The label of a datum (`null` when it has no text). `fallback`: its text in a helper that needs no `text`. */
export function labelOf<D>(options: LabelOptions<D>, d: D, i: number, fallback?: (d: D) => unknown): Label | null {
  let t: unknown;
  if (options.text) t = valueOf(options.text, d, i);
  else if (fallback) t = fallback(d);
  else throw new Error("no text for the labels: set `text`");
  if (t === null || t === undefined || t === "") return null;
  if (typeof t === "object") return t as Label;
  return { type: "text", text: String(t) };
}

export function idOf<D>(options: LabelOptions<D>, d: D, i: number): string {
  return String(options.id ? valueOf(options.id, d, i) : i);
}

/** A priority as the number the engine takes; `null`, `undefined` and `""` are no priority. */
export function priorityOf(value: unknown, item: string): number | undefined {
  if (value === null || value === undefined || value === "") return undefined;
  const p = Number(value);
  if (!Number.isFinite(p)) throw new TypeError(`the priority of ${item} is not a finite number: ${value}`);
  return p;
}

/** Per-item fields from the accessors: priority and attrs of the item `id`. */
export function itemExtras<D>(options: LabelOptions<D>, d: D, i: number, id: string): Partial<Item> {
  const out: Partial<Item> = {};
  if (typeof options.priority === "function" || typeof options.priority === "string") {
    const p = priorityOf(valueOf(options.priority, d, i), `item "${id}"`);
    if (p !== undefined) out.priority = p;
  }
  if (options.attrs) {
    const a = options.attrs(d, i);
    if (a) out.attrs = a;
  }
  return out;
}

/** The default degradation ladder (`degrade` in spec/defaults.md). */
const DEFAULT_DEGRADE = ["alternatives", "wrap", "distant", "distant:2", "omit"];

/** Assembles the problem: helper-built parts, then the option sections, then `options.problem`. */
export function buildProblem<D>(
  base: Pick<LabelProblem, "canvas" | "items"> & Partial<LabelProblem>,
  options: LabelOptions<D>,
  font: CssFont,
): LabelProblem {
  const p: LabelProblem = { ...base };
  if (options.preset) p.preset = options.preset;
  p.defaults = {
    ...base.defaults,
    font: { family: font.family, size: font.size, weight: font.weight, style: font.italic ? "italic" : "normal" },
  };
  if (options.canvasPadding !== undefined && p.canvas) p.canvas = { ...p.canvas, padding: options.canvasPadding };
  if (options.avoid) p.avoid = options.avoid;
  // with a priority, important labels without another place may cover the dots of less important
  // items, which then go unlabeled (ADR priority/lower-items); the caller's own lower_items wins
  if (options.priority !== undefined || base.items.some((it) => it.priority !== undefined || it.tier !== undefined)) {
    const a = p.avoid ?? {};
    p.avoid = { ...a, label: { lower_items: 10, ...a.label }, leader: { lower_items: 2.5, ...a.leader } };
  }
  if (options.placement) p.placement = { ...options.placement };
  if (options.leaders === false) {
    const models = (p.placement?.models ?? ["adjacent", "slider"]).filter((m) => m !== "distant" && m !== "boundary");
    p.placement = { ...p.placement, models, fan: "off" };
    // (the ladder's steps would put labels on leaders all the same)
    p.degrade = (p.degrade ?? DEFAULT_DEGRADE).filter((s) => !/^(distant|boundary)/.test(s));
  } else if (typeof options.leaders === "string") {
    p.leaders = { style: options.leaders };
    const models = p.placement?.models ?? ["adjacent", "slider"];
    if (!models.includes("distant")) p.placement = { ...p.placement, models: [...models, "distant"] };
  } else if (options.leaders) {
    p.leaders = options.leaders;
  }
  if (options.priority && typeof options.priority === "object") p.priority = options.priority;
  if (options.solver) p.solver = options.solver;
  const { defaults, ...rest } = options.problem ?? {};
  if (defaults) p.defaults = { ...p.defaults, ...defaults, font: { ...p.defaults.font, ...defaults.font } };
  return { ...p, ...rest };
}

/**
 * For helpers whose host draws the label text itself (Vega, Cytoscape) and only moves it:
 * leaves the steps that change the text out of the degradation ladder (`wrap`,
 * `truncate`, `shrink`), since the host would still draw it on one line at its own size.
 */
export function keepHostText(problem: LabelProblem): LabelProblem {
  const ladder = (problem.degrade ?? DEFAULT_DEGRADE).filter((s) => s !== "wrap" && s !== "truncate" && !s.startsWith("shrink"));
  return { ...problem, degrade: ladder };
}

/**
 * An obstacle class for each name that a library gives to what is avoided (a style layer, a
 * mark): the name, changed where it is no class name or has another meaning in `avoid`.
 */
export function classesOf(names: readonly string[]): Map<string, string> {
  const taken = new Set(["items", "labels", "leaders", "canvas_edge", "own_mark", "lower_items"]);
  const classes = new Map<string, string>();
  for (const name of new Set(names)) {
    let id = name.replace(/[^A-Za-z0-9_.:-]/g, "_").replace(/^(?![A-Za-z_])/, "_");
    while (taken.has(id)) id += "_";
    taken.add(id);
    classes.set(name, id);
  }
  return classes;
}

/** `avoid` with the costs that are given by the names of the library under their classes. */
export function avoidByClass(avoid: LabelOptions["avoid"], classes: ReadonlyMap<string, string>): NonNullable<LabelOptions["avoid"]> {
  const rename = (costs: object) => Object.fromEntries(Object.entries(costs).map(([name, cost]) => [classes.get(name) ?? name, cost]));
  const { label, leader } = avoid ?? {};
  return { ...avoid, ...(label && { label: rename(label) }), ...(leader && { leader: rename(leader) }) };
}

/** Solve options: the measurement (default: `measure`) plus `placeOptions`. */
export function placeOptionsOf<D>(options: LabelOptions<D>, measure: MeasureFn | undefined = measureIn()): PlaceOptions {
  const m = options.measure === false ? undefined : (options.measure ?? measure);
  return m ? { ...options.placeOptions, measure: m } : { ...options.placeOptions };
}
