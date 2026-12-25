/**
 * An SVG label overlay over an interactive view (maps, graphs): solves on demand with the
 * previous result as warm start, follows moving anchors between solves, moves labels
 * smoothly into the places of a new solve (`LabelMotion`), and solves for the newest view
 * when updates come faster than solves (`LatestRunner`).
 */
import type { LabelProblem, LabelResult } from "@label-anything/core";
import { errorHandler, LatestRunner, resolveEngine, type Solve } from "./engine.js";
import type { CssFont } from "./measure.js";
import {
  buildProblem,
  idOf,
  inView,
  itemExtras,
  labelOf,
  lineAnchor,
  lineInView,
  lineMiddle,
  placeOptionsOf,
  usableLine,
  type Item,
  type Label,
  type LabelOptions,
  type Mark,
} from "./options.js";
import { LabelMotion } from "./motion.js";
import { renderLabels, type RenderOptions } from "./render.js";
import { Rest } from "./rest.js";
import { LabelMemory, type Anchors } from "./stable.js";
import { SVG_NS } from "./svg.js";

/**
 * One item of the current view, in overlay px: a point with its mark, or a line (a
 * street, an edge), whose label goes along it. For a line, (`x`, `y`) is the point
 * halfway along it (`lineMiddle`), which its label follows between solves.
 */
export interface OverlayItem {
  id: string;
  x: number;
  y: number;
  label: Label;
  mark?: Mark;
  /** The points of a line anchor, whole (the engine labels the piece in view). */
  line?: [number, number][];
  /** The stroke width of the line in px (default 1). */
  width?: number;
  extras?: Partial<Item>;
}

/** The options of the map layers' items (Leaflet, MapLibre), apart from their coordinates. */
interface MapItemOptions<D> extends LabelOptions<D> {
  mark?: Mark | ((d: D, i: number) => Mark | undefined);
  strokeWidth?: number | ((d: D, i: number) => number | undefined);
}

/** The data of a map layer: a row is a line where `lineOf` gives one, else the point of `pointOf`. */
export interface MapRows<D, C> {
  rows: readonly D[];
  options: MapItemOptions<D>;
  pointOf: ((d: D, i: number) => C | null | undefined) | undefined;
  lineOf: ((d: D, i: number) => readonly C[] | null | undefined) | undefined;
  /**
   * Container px of a place, one of a `line` or alone; `null` when the map does not show it
   * (behind the globe). The maps throw at coordinates that are none.
   */
  project(c: C, line: readonly C[]): [number, number] | null;
}

/**
 * The rows that have a place, each with its point (for a line the one halfway along it) and
 * its line in container px. A row without usable coordinates is left out; when every row is
 * one, the error of the map tells why. A row that the map does not show is far out of view,
 * where its label goes with it.
 */
function* placesOf<D, C>({ rows, pointOf, lineOf, project }: MapRows<D, C>): Generator<[D, number, [number, number], [number, number][]?]> {
  const errors: unknown[] = [];
  let usable = 0;
  const at = (c: C, line: readonly C[]): [number, number] | null => {
    try {
      const p = project(c, line);
      usable++;
      return p;
    } catch (e) {
      errors.push(e);
      return [Number.NaN, Number.NaN];
    }
  };
  for (const [i, d] of rows.entries()) {
    // (each hidden row in a place of its own: labels that meet make way for each other)
    const away: [number, number] = [-1e5 * (i + 1), 0];
    const coords = lineOf?.(d, i);
    if (coords) {
      const shown = coords.map((c) => at(c, coords)).filter((p) => p !== null);
      const line = usableLine(shown);
      if (line) yield [d, i, lineMiddle(line), line];
      else if (shown.length < coords.length) yield [d, i, away];
      continue;
    }
    const coord = pointOf?.(d, i);
    if (!coord) continue;
    const p = at(coord, [coord]) ?? away;
    if (Number.isFinite(p[0]) && Number.isFinite(p[1])) yield [d, i, p];
  }
  if (errors.length && !usable) throw errors[0];
}

/** The labeled rows of a map layer within `margin` px of a view of `size`. */
export function mapItems<D, C>(source: MapRows<D, C>, [w, h]: readonly [number, number], margin: number | null): OverlayItem[] {
  const { options } = source;
  const out: OverlayItem[] = [];
  for (const [d, i, [x, y], line] of placesOf(source)) {
    // (the other accessors are called for the rows in view only)
    if (!(line ? lineInView(line, w, h, margin) : inView(x, y, w, h, margin))) continue;
    const label = labelOf(options, d, i);
    if (!label) continue;
    const item = { id: idOf(options, d, i), x, y, label, extras: itemExtras(options, d, i) };
    if (line) {
      const width = typeof options.strokeWidth === "function" ? options.strokeWidth(d, i) : options.strokeWidth;
      out.push({ ...item, line, ...(width !== undefined ? { width } : {}) });
    } else {
      const mark = typeof options.mark === "function" ? options.mark(d, i) : (options.mark ?? { shape: "circle", r: 4 });
      out.push({ ...item, mark });
    }
  }
  return out;
}

/** Where all rows of a map layer are, also those out of view: a label follows its anchor there. */
export function mapPositions<D, C>(source: MapRows<D, C>): Anchors {
  return new Map(Array.from(placesOf(source), ([d, i, p]) => [idOf(source.options, d, i), p]));
}

/** What the choice of labels depends on besides the places of the items. */
function contentOf({ label, extras }: OverlayItem): string {
  const attrs = Object.values(extras?.attrs ?? {}).filter((v) => typeof v !== "object");
  return JSON.stringify([label, extras?.tier, extras?.priority, attrs]);
}

type Box = { x: number; y: number; w: number; h: number };

export interface OverlayConfig<D> {
  /** Element the overlay `<svg>` is appended to. */
  container: Element;
  options: LabelOptions<D>;
  font: CssFont;
  render?: Omit<RenderOptions, "font">;
  /** View size in px. */
  size(): readonly [number, number];
  /**
   * The view is a window on a larger drawing (`canvas.overscan`, in px): `collect()` gives
   * the items up to there, and labels may cross the edges of the view. `null`: labels stay
   * inside the view.
   */
  overscan?: number | null;
  /**
   * What stays the same while the view only pans: its zoom, its rotation. The labels of a
   * window are then pinned (`warm_start.pin`). While it stays, none moves, and the solve
   * only adds labels where the view moves on. When it changes, as after a zoom, the labels
   * that sit at their items keep their places beside them, giving way only to more
   * important ones (`pin: "yield"`), and those on leaders may take a better place; so also
   * when the label or the priority of an item changes.
   * Without it, or with `pin: false`, every solve may move labels.
   */
  viewKey?(): unknown;
  pin?: boolean;
  /**
   * The items to label, at their current positions (overlay px). For a window: the
   * points up to `marksMargin(overscan)` beyond the view.
   */
  collect(): OverlayItem[];
  /**
   * Where the items are now, for moving their labels along between solves (default: the
   * positions of `collect()`). A view that leaves items outside it unlabeled gives their
   * positions here all the same: a label whose anchor is not listed stays where the last
   * solve put it, and would stand still while the view moves on.
   */
  positions?(): Anchors;
  /** Obstacles of the current view (overlay px). */
  obstacles?(): LabelProblem["obstacles"] | undefined;
  /**
   * Transition time in ms (default 300): labels glide into the places of a new solve and
   * fade in and out; 0 draws each solve as it is.
   */
  transition?: number;
  onResult?(result: LabelResult): void;
  onError?(error: unknown): void;
}

export class Overlay<D> {
  readonly svg: SVGSVGElement;
  readonly group: SVGGElement;
  readonly memory = new LabelMemory();
  readonly motion: LabelMotion;
  readonly runner: LatestRunner;
  #config: OverlayConfig<D>;
  #frame: number | undefined;
  #rest: Rest;
  /** The `viewKey` of the view the remembered result was solved for, and what its items were (`contentOf`). */
  #solvedKey: unknown;
  #solvedContent: ReadonlyMap<string, string> = new Map();
  #free: ((box: Box) => boolean) | undefined;

  constructor(config: OverlayConfig<D>) {
    this.#config = config;
    this.motion = new LabelMotion({ duration: config.transition ?? 300 });
    this.runner = new LatestRunner(resolveEngine(config.options.engine));
    this.#rest = new Rest(this.motion, this.runner, () => this.#redraw());
    const doc = config.container.ownerDocument;
    this.svg = doc.createElementNS(SVG_NS, "svg") as SVGSVGElement;
    this.svg.setAttribute("class", `${config.render?.className ?? "la"}-overlay`);
    this.svg.setAttribute("style", "position:absolute;left:0;top:0;overflow:visible;pointer-events:none");
    this.group = doc.createElementNS(SVG_NS, "g") as SVGGElement;
    this.svg.appendChild(this.group);
    config.container.appendChild(this.svg);
  }

  /** The last result (positions as of its solve). */
  get result(): LabelResult | undefined {
    return this.memory.result;
  }

  #anchors(items: OverlayItem[]): Map<string, readonly [number, number]> {
    return new Map(items.map((it) => [it.id, [it.x, it.y] as const]));
  }

  /**
   * Solves for the current view (when an asynchronous solve is running: after it). For a view
   * that moves or data that keeps changing: labels change after the delays of `LabelMotion`.
   */
  update(): void {
    const c = this.#config;
    const report = errorHandler(c.onError?.bind(c));
    this.runner.run(
      () => this.#solve(),
      (e) => {
        report(e);
        this.#rest.failed();
      },
    );
  }

  /**
   * Solves for a view that has come to rest: until the result is in, no label starts to change,
   * and then all of them do in one transition. `follow` ends the rest. Labels whose boxes are
   * `free` are not pinned: those that an obstacle has come under.
   */
  settle(free?: (box: Box) => boolean): void {
    this.#free = free ?? this.#free;
    this.#rest.begin();
    this.update();
  }

  /** The solve of the current view, with the labels shown as its warm start. */
  #solve(): Solve | undefined {
    const c = this.#config;
    const [w, h] = c.size();
    this.svg.setAttribute("width", String(w));
    this.svg.setAttribute("height", String(h));
    if (!(w > 0 && h > 0)) {
      this.#rest.failed();
      return undefined;
    }
    const items = c.collect();
    const anchors = this.#anchors(items);
    const key = c.viewKey?.();
    const content = new Map(items.map((it) => [it.id, contentOf(it)]));
    // the view only moved since the labels were placed: they stay where they are. Zoomed
    // or turned, or with a new text or priority: those that sit at their items stay there,
    // but give way to more important ones
    const pins = c.pin !== false && typeof c.overscan === "number" && key !== undefined && this.#solvedKey !== undefined;
    const solved = this.#solvedContent;
    const same = key === this.#solvedKey && items.every(({ id }) => !solved.has(id) || solved.get(id) === content.get(id));
    const warm = this.memory.warmStart(anchors, pins ? (same ? true : "yield") : undefined);
    for (const p of warm?.placements ?? []) if (p.box && this.#free?.(p.box)) p.pin = false;
    this.#free = undefined;
    const obstacles = c.obstacles?.();
    const problem = buildProblem(
      {
        canvas: typeof c.overscan === "number" ? { width: w, height: h, overscan: c.overscan } : { width: w, height: h },
        items: items.map((it) => ({
          id: it.id,
          anchor: it.line
            ? lineAnchor(it.line, it.width)
            : it.mark
              ? { type: "point", x: it.x, y: it.y, mark: it.mark }
              : { type: "point", x: it.x, y: it.y },
          label: it.label,
          // a street's name lies along the street or is left out: not beside a point of it
          ...(it.line ? { placement: { fallback: "none" as const } } : {}),
          ...it.extras,
        })),
        ...(obstacles ? { obstacles } : {}),
        ...(warm ? { warm_start: warm } : {}),
      },
      c.options,
      c.font,
    );
    return {
      problem,
      options: placeOptionsOf(c.options),
      onResult: (result) => {
        this.memory.remember(result, anchors);
        this.#solvedKey = key;
        this.#solvedContent = content;
        this.motion.target(result, anchors);
        this.#rest.settle();
        this.#redraw();
        c.onResult?.(result);
      },
    };
  }

  /**
   * Redraws the labels, every one moved along with its anchor (no solve), and keeps
   * drawing while labels fade (labels that meet while the view moves make way).
   */
  follow(anchors?: Anchors): void {
    this.#rest.end();
    this.#redraw(anchors);
  }

  #redraw(anchors?: Anchors): void {
    this.#draw(anchors);
    this.#animate();
  }

  /**
   * Where the items are now, also those out of view. For data that cannot be read, `undefined`:
   * a view asks for this in its own events, which must not fail, and the next solve reports the
   * error.
   */
  positions(): Anchors | undefined {
    const c = this.#config;
    try {
      return c.positions?.() ?? this.#anchors(c.collect());
    } catch {
      return undefined;
    }
  }

  #draw(anchors?: Anchors): void {
    if (!this.motion.result) return;
    const f = this.motion.frame(anchors ?? this.positions());
    renderLabels(this.group, f.result, {
      ...this.#config.render,
      font: this.#config.font,
      opacity: f.opacity,
      leaderOpacity: f.leaderOpacity,
    });
  }

  /** Redraws on every animation frame until the labels have settled (at once without rAF). */
  #animate(): void {
    if (this.#frame !== undefined || !this.motion.moving) return;
    const raf = globalThis.requestAnimationFrame;
    if (typeof raf !== "function") {
      this.motion.finish();
      this.#draw();
      return;
    }
    const step = () => {
      this.#frame = undefined;
      this.#draw();
      if (this.motion.moving) this.#frame = raf(step);
    };
    this.#frame = raf(step);
  }

  setVisible(visible: boolean): void {
    this.svg.style.display = visible ? "" : "none";
  }

  destroy(): void {
    if (this.#frame !== undefined) globalThis.cancelAnimationFrame?.(this.#frame);
    this.#frame = undefined;
    this.#rest.end();
    this.runner.cancel();
    this.svg.remove();
    this.memory.clear();
    this.#solvedKey = undefined;
    this.motion.clear();
  }
}
