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
import { drawLabels, type Drawing, type RenderOptions } from "./render.js";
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

/**
 * The labeled rows of a map layer, for its overlay: a line where `lineOf` gives one, else the
 * point of `pointOf`, projected to container px. The items are those within `margin` px of
 * the view, the positions those of all rows: a label follows its anchor out of the view.
 */
export function mapRows<D, C>(
  rows: () => readonly D[],
  options: MapItemOptions<D>,
  pointOf: ((d: D, i: number) => C | null | undefined) | undefined,
  lineOf: ((d: D, i: number) => readonly C[] | null | undefined) | undefined,
  project: (c: C) => [number, number],
  size: () => readonly [number, number],
  margin: number | null,
): Required<Pick<OverlayConfig<D>, "collect" | "positions">> {
  /** The label of a row and its line or point, when it has both. */
  const read = (d: D, i: number) => {
    const coords = lineOf?.(d, i);
    const coord = coords ? null : pointOf?.(d, i);
    const label = coords || coord ? labelOf(options, d, i) : null;
    return label && { label, coords, coord };
  };
  const position = (d: D, i: number): [number, number] | undefined => {
    const row = read(d, i);
    if (!row?.coords) return row?.coord ? project(row.coord) : undefined;
    const line = usableLine(row.coords.map(project));
    return line ? lineMiddle(line) : undefined;
  };
  /** The labeled rows of `indexed` by id: made once per solve, and for other rows. */
  const index = new Map<string, [D, number]>();
  let indexed: readonly D[] | undefined;
  return {
    collect() {
      indexed = undefined;
      const [w, h] = size();
      const out: OverlayItem[] = [];
      rows().forEach((d, i) => {
        const row = read(d, i);
        if (!row) return;
        // (called for the items in view only)
        const common = () => ({ id: idOf(options, d, i), label: row.label, extras: itemExtras(options, d, i) });
        if (row.coords) {
          const line = usableLine(row.coords.map(project));
          if (!line || !lineInView(line, w, h, margin)) return;
          const [x, y] = lineMiddle(line);
          const width = typeof options.strokeWidth === "function" ? options.strokeWidth(d, i) : options.strokeWidth;
          out.push({ ...common(), x, y, line, ...(width !== undefined ? { width } : {}) });
        } else {
          const [x, y] = project(row.coord!);
          if (!inView(x, y, w, h, margin)) return;
          const mark = typeof options.mark === "function" ? options.mark(d, i) : (options.mark ?? { shape: "circle", r: 4 });
          out.push({ ...common(), x, y, mark });
        }
      });
      return out;
    },
    // a frame needs the positions of the labels shown, however many rows there are: a row is
    // projected when its position is asked for
    positions() {
      if (indexed !== rows()) {
        indexed = rows();
        index.clear();
        indexed.forEach((d, i) => {
          if (read(d, i)) index.set(idOf(options, d, i), [d, i]);
        });
      }
      return {
        get(id) {
          const row = index.get(id);
          return row && position(...row);
        },
        *[Symbol.iterator]() {
          for (const [id, row] of index) {
            const p = position(...row);
            if (p) yield [id, p];
          }
        },
      };
    },
  };
}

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
   * important ones (`pin: "yield"`), and those on leaders may take a better place.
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
  /** The last drawing of the current result, for the next frame to change. */
  #drawing: Drawing | undefined;
  /** The `viewKey` of the view the remembered result was solved for. */
  #solvedKey: unknown;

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
        this.#rest.failed();
        report(e);
      },
    );
  }

  /**
   * Solves for a view that has come to rest: until the result is in, no label starts to change,
   * and then all of them do in one transition. `follow` ends the rest.
   */
  settle(): void {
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
    // the view only moved since the labels were placed: they stay where they are. Zoomed
    // or turned: those that sit at their items stay there
    const pins = c.pin !== false && typeof c.overscan === "number" && key !== undefined && this.#solvedKey !== undefined;
    const warm = this.memory.warmStart(anchors, pins ? (key === this.#solvedKey ? true : "yield") : undefined);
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
        this.motion.target(result, anchors);
        this.#drawing = undefined;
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

  #draw(anchors?: Anchors): void {
    if (!this.motion.result) return;
    const c = this.#config;
    const f = this.motion.frame(anchors ?? c.positions?.() ?? this.#anchors(c.collect()));
    const options = { ...c.render, font: c.font, opacity: f.opacity, leaderOpacity: f.leaderOpacity };
    this.#drawing = drawLabels(this.group, f.result, options, this.#drawing);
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
