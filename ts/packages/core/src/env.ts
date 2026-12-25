/**
 * The environment of a solve: pluggable backends and host callbacks; port of
 * `rust/crates/la-core/src/env.rs`.
 *
 * The core has no I/O. File access, the clock and host callbacks are injected through
 * {@link Env}. SVG backgrounds use `@label-anything/svg` by default (`BUILTIN_SVG`; a host may
 * supply another {@link SvgBackend}); what else an entry point brings along is in
 * `backends.ts`. {@link BasicEnv} is the environment without clock and
 * callbacks (Rust `BasicEnv`); `place` builds one from its {@link PlaceOptions}.
 *
 * Rust's `Env` trait has a default for every method, so every member of the
 * {@link Env} interface is optional; the core calls them through the helpers below.
 *
 * @module
 */

import type { Rgba } from "@label-anything/raster";
import type { Mode } from "@label-anything/raster";
import type { FontSpec, TextMetrics } from "./api.js";
import type { P, Rect } from "./geom/index.js";

export type { FontSpec, TextMetrics };

/** Geometry produced by an SVG backend, in canvas pixels (Rust `env::Geom`). */
export type Geom =
  | { kind: "polygon"; rings: P[][]; evenOdd: boolean }
  | { kind: "polyline"; points: P[]; width: number; closed: boolean }
  | { kind: "rect"; rect: Rect };

/** A class rule `(selector, class)` of SVG classification. */
export type SvgRule = readonly [selector: string, cls: string];

/** A classification failure of {@link SvgDoc.classify}: the rule index and a message. */
export class SvgRuleError extends Error {
  readonly rule: number;
  constructor(rule: number, message: string) {
    super(message);
    this.name = "SvgRuleError";
    this.rule = rule;
  }
}

/** A fill of a region of an SVG background (spec §4.8), in canvas pixels (Rust `env::RegionGeom`). */
export interface RegionGeom {
  /** Index of the region rule that applies. */
  rule: number;
  /** The element that rule matched (an index in document order). */
  element: number;
  /** That element's `id`. */
  id: string | null;
  rings: P[][];
  evenOdd: boolean;
}

/** A parsed SVG document. */
export interface SvgDoc {
  /** What it skipped, as warnings: their codes (`ignored`, `limit`) and messages. */
  warnings?(): readonly { code: string; message: string }[];
  /** Viewport size in px (before mapping to the canvas). */
  size(): [number, number];
  /**
   * Classify drawn geometry by the first matching `(selector, class)` rule; class
   * `"ignore"` drops geometry, what no rule matches is `"ink"`. Elements whose id is in `excludeIds` are skipped.
   * Selector errors throw {@link SvgRuleError}.
   */
  classify(rules: readonly SvgRule[], excludeIds: readonly string[]): [string, Geom][];
  /**
   * Outline (spec §4.5) of the element with this id and its descendants, or null when there
   * is no such element.
   */
  geometryById(id: string): Geom[] | null;
  /** Outline of all elements matching `selector` (throws an `Error` with a message). */
  geometryBySelector(selector: string): Geom[];
  /**
   * The fills of regions in paint order (spec §4.8): every fill polygon whose element or
   * nearest ancestor matches one of `selectors`, with the first selector matching that
   * element. Selector errors throw {@link SvgRuleError}. A backend without it has no regions.
   */
  regions?(selectors: readonly string[]): RegionGeom[];
}

/** Parses SVG markup into an {@link SvgDoc} mapped onto the canvas. */
export interface SvgBackend {
  /**
   * `canvas`: target canvas size (the viewport is scaled onto it), or null to keep SVG
   * user units. `measure(text, fontSizePx, family, weight)` gives text widths; text boxes
   * extend `ascent` em above and `descent` em below the baseline (the ascender and
   * descender of the measuring font). Throws an `Error` whose message describes the
   * failure.
   */
  load(
    markup: string,
    canvas: [number, number] | null,
    tolerance: number,
    measure: (text: string, size: number, family: string, weight: number) => number,
    ascent: number,
    descent: number,
  ): SvgDoc;
}

/** Raster processing mode with its parameters (spec §4.6). */
export type RasterMode = Mode;
/** RGBA8 image, row-major, straight alpha. */
export type RgbaImage = Rgba;

/** Resolved options of one raster source. */
export interface RasterOpts {
  mode: RasterMode;
  class: string;
  scale: number;
  offset: P;
}

/** `doc.regions(selectors)` (a backend without it has none). */
export function docRegions(doc: SvgDoc, selectors: readonly string[]): RegionGeom[] {
  return doc.regions ? doc.regions(selectors) : [];
}

/**
 * Everything the core needs from its host. Every member is optional; a missing member
 * behaves like Rust's default trait method.
 */
export interface Env {
  /** The SVG backend (`BUILTIN_SVG` when absent, none in the lean entry; `null`: no SVG support). */
  svg?(): SvgBackend | null;
  /**
   * A raster background supplied directly by the host: replaces the image of the first
   * `obstacles.raster` source, whose `source` may then be `""` (or adds one with default
   * options). Asked for once in a solve.
   */
  rasterOverride?(): RgbaImage | null;
  /** Read a file; throws an `Error` whose message is reported. Unavailable by default. */
  readFile?(path: string): Uint8Array;
  /**
   * Monotonic time in milliseconds (only used for the wall-clock guards and stats). At 0, the
   * default, there are no guards.
   */
  nowMs?(): number;
  /**
   * Host text measurement of one line (overrides the built-in shaper when it returns
   * metrics). For the empty text, its `ascent` and `descent` are those of the font's lines.
   */
  measure?(text: string, font: FontSpec): TextMetrics | null;
  /**
   * Whether {@link Env.measure} may return metrics. Return `false` when it never does: text
   * is then measured with the fonts alone, so wrapping can measure the candidate lines in
   * constant time (`FontMeasure`, ADR text/measurement). The default, `true`, is correct for every
   * environment.
   */
  hasMeasureCallback?(): boolean;
  /**
   * Host priority callback: `[tier, score]` of an item (its JSON, its index), evaluated once
   * per item. As soon as one item has a score, these take the place of the problem's
   * `priority.terms`; an item's own `priority` and `tier` count more.
   */
  priority?(item: unknown, index: number): [tier: number | null, score: number] | null;
  /**
   * Extra user cost of a candidate (item id, box, has leader), 0 or more. Only called when
   * {@link Env.hasCostCallback} is `true`.
   */
  extraCost?(itemId: string, bbox: Rect, leader: boolean): number;
  /** Whether to call {@link Env.extraCost}. */
  hasCostCallback?(): boolean;
  /** Progress notification: the phase and the fraction of it that is done, below 1. */
  progress?(phase: string, fraction: number): void;
  /**
   * Whether the host wants the solve to end. Asked while candidates are generated and in
   * every phase after that, not while the problem and its backgrounds are read. The result is
   * valid and has the labels placed until then (`stats.cancelled`).
   */
  cancelled?(): boolean;
}

/** An environment without clock, files and callbacks (vector, SVG and inline rasters). */
export class BasicEnv implements Env {
  hasMeasureCallback(): boolean {
    return false;
  }
}

// --- calls with Rust's defaults ------------------------------------------------------

/** `env.svg()` (default: `builtin`, the backend of the entry point). */
export function envSvg(env: Env, builtin: SvgBackend | null): SvgBackend | null {
  return env.svg ? env.svg() : builtin;
}

/** `env.raster_override()` (default none). */
export function envRasterOverride(env: Env): RgbaImage | null {
  return env.rasterOverride ? env.rasterOverride() : null;
}

/** `env.read_file(path)`: throws an `Error` with the message of Rust's `Err`. */
export function envReadFile(env: Env, path: string): Uint8Array {
  if (env.readFile) return env.readFile(path);
  throw new Error(`file access is not available in this environment (${path})`);
}

/** `env.now_ms()` (default 0). */
export function envNow(env: Env): number {
  return env.nowMs ? env.nowMs() : 0;
}

/** `env.has_measure_callback()` (default true). */
export function envHasMeasureCallback(env: Env): boolean {
  return env.hasMeasureCallback ? env.hasMeasureCallback() : true;
}

/** `env.cancelled()` (default false). */
export function envCancelled(env: Env): boolean {
  return env.cancelled ? env.cancelled() : false;
}

/** `env.progress(phase, fraction)`. */
export function envProgress(env: Env, phase: string, fraction: number): void {
  if (env.progress) env.progress(phase, fraction);
}
