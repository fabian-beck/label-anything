/**
 * An SVG label overlay over an interactive view (maps, graphs): solves on demand with the
 * previous result as warm start, follows moving anchors between solves, moves labels
 * smoothly into the places of a new solve (`LabelMotion`), and solves for the newest view
 * when updates come faster than solves (`LatestRunner`).
 */
import type { LabelProblem, LabelResult } from "@label-anything/core";
import { checkOptions, type Kinds, type KindsOf } from "./check.js";
import { errorHandler, LatestRunner, resolveEngine, type Solve } from "./engine.js";
import { measureIn, type CssFont } from "./measure.js";
import {
  buildProblem,
  checkHelper,
  idOf,
  inView,
  itemExtras,
  labelOf,
  lineAnchor,
  lineInView,
  lineMiddle,
  placeOptionsOf,
  SHARED,
  usableLine,
  type Item,
  type Label,
  type LabelOptions,
  type Mark,
} from "./options.js";
import { LabelMotion } from "./motion.js";
import { firm, LOOK, renderLabels, type RenderOptions } from "./render.js";
import { Rest } from "./rest.js";
import { anchorAt, seatOf, type Seat } from "./seat.js";
import { LabelMemory, type Anchor, type Anchors } from "./stable.js";
import { SVG_NS } from "./svg.js";

/**
 * One item of the current view, in overlay px: a point with its mark, or a line (a
 * street, an edge), whose label goes along it.
 */
export type OverlayItem = {
  id: string;
  label: Label;
  extras?: Partial<Item>;
} & (
  | { x: number; y: number; mark?: Mark; line?: undefined }
  | {
      /** The points of a line anchor, whole (the engine labels the piece in view). */
      line: [number, number][];
      /** The stroke width of the line in px (default 1). */
      width?: number;
    }
);

type Point = [number, number];

/** Where an item is, in overlay px: its point, or the points of its `line`. */
type Place = Readonly<Point> | readonly Readonly<Point>[];

/** The places of items by id: a `Map`, or what gives them when it is asked. */
export interface Places extends Iterable<readonly [string, Place]> {
  get(id: string): Place | undefined;
}

const isLine = <L extends readonly Readonly<Point>[]>(at: Readonly<Point> | L): at is L => typeof at[0] !== "number";

/** The options of the map layers' items (Leaflet, MapLibre), apart from their coordinates. */
interface MapItemOptions<D> extends LabelOptions<D> {
  mark?: Mark | ((d: D, i: number) => Mark | undefined);
  strokeWidth?: number | ((d: D, i: number) => number | undefined);
}

/** The options that both map layers have besides those of all helpers. */
export const MAP = {
  line: ["function"],
  strokeWidth: ["number", "function"],
  mark: ["object", "function"],
  overscan: ["number", false],
  pin: ["boolean"],
  obstacles: ["function"],
  transition: ["number"],
  onResult: ["function"],
  onError: ["function"],
} satisfies KindsOf;

/** The data of a map layer: a row is a line where `lineOf` gives one, else the point of `pointOf`. */
export interface MapRows<D, C> {
  rows: readonly D[];
  /** Rows of earlier data with their numbers, by id: those whose labels were drawn when they were replaced (`setRows`). */
  before?: ReadonlyMap<string, [number, D]>;
  /** Both by id, made when a position is first asked for after a solve. */
  index?: ReadonlyMap<string, [number, D]>;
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
 * The point or the line of a row in container px; nothing for one without usable coordinates,
 * whose errors go to `errors`. A row that the map does not show is far out of view, where its
 * label goes with it.
 */
function placeOf<D, C>({ pointOf, lineOf, project }: MapRows<D, C>, [i, d]: [number, D], errors: unknown[] = []): Point | Point[] | undefined {
  const at = (c: C, line: readonly C[]): Point | null => {
    try {
      return project(c, line);
    } catch (e) {
      errors.push(e);
      return [Number.NaN, Number.NaN];
    }
  };
  // (each hidden row in a place of its own: labels that meet make way for each other)
  const away: Point = [-1e5 * (i + 1), 0];
  const coords = lineOf?.(d, i);
  if (coords) {
    const shown = coords.map((c) => at(c, coords)).filter((p) => p !== null);
    return usableLine(shown) ?? (shown.length < coords.length ? away : undefined);
  }
  const coord = pointOf?.(d, i);
  if (!coord) return undefined;
  const p = at(coord, [coord]) ?? away;
  return Number.isFinite(p[0]) && Number.isFinite(p[1]) ? p : undefined;
}

/**
 * The labeled rows of a map layer within `margin` px of a view of `size`. A row without usable
 * coordinates is left out; when every row is one, the error of the map tells why.
 */
export function mapItems<D, C>(source: MapRows<D, C>, [w, h]: readonly [number, number], margin: number | null): OverlayItem[] {
  const { options, pointOf, lineOf } = source;
  if (!pointOf && !lineOf) throw new Error("no place for the labels: set `latLng` (Leaflet), `lngLat` (MapLibre) or `line`");
  source.index = undefined;
  const errors: unknown[] = [];
  let usable = false;
  const out: OverlayItem[] = [];
  source.rows.forEach((d, i) => {
    const at = placeOf(source, [i, d], errors);
    if (!at) return;
    usable = true;
    // (the other accessors are called for the rows in view only)
    if (!(isLine(at) ? lineInView(at, w, h, margin) : inView(at[0], at[1], w, h, margin))) return;
    // (a point without a text stays: the labels of others keep off its mark)
    const label = labelOf(options, d, i) ?? (isLine(at) ? null : { type: "text" as const, text: "" });
    if (!label) return;
    const id = idOf(options, d, i);
    const item = { id, label, extras: itemExtras(options, d, i, id) };
    if (isLine(at)) {
      const width = typeof options.strokeWidth === "function" ? options.strokeWidth(d, i) : options.strokeWidth;
      out.push({ ...item, line: at, ...(width !== undefined ? { width } : {}) });
    } else {
      const mark = typeof options.mark === "function" ? options.mark(d, i) : (options.mark ?? { shape: "circle", r: 4 });
      out.push({ ...item, x: at[0], y: at[1], mark });
    }
  });
  if (errors.length && !usable) throw errors[0];
  return out;
}

/** The rows of a map layer by id, those that have left the data included. */
function rowsOf<D, C>(source: MapRows<D, C>): ReadonlyMap<string, [number, D]> {
  if (source.index) return source.index;
  const index = new Map(source.before);
  source.rows.forEach((d, i) => {
    try {
      index.set(idOf(source.options, d, i), [i, d]);
    } catch {
      // a row that cannot be read has no label
    }
  });
  return (source.index = index);
}

/**
 * Where all rows of a map layer are, also those out of view and those that have left the data:
 * a label follows its item there, or fades there. A frame asks for the rows of the labels shown,
 * however many there are, so each is projected when it is asked for.
 */
export function mapPositions<D, C>(source: MapRows<D, C>): Places {
  const rows = rowsOf(source);
  const at = (row: [number, D] | undefined) => {
    try {
      return row && placeOf(source, row);
    } catch {
      return undefined; // (the next solve reports the error)
    }
  };
  return {
    get: (id) => at(rows.get(id)),
    *[Symbol.iterator]() {
      for (const [id, row] of rows) {
        const place = at(row);
        if (place) yield [id, place];
      }
    },
  };
}

/** Replaces the rows of a map layer whose labels `motion` draws. */
export function setRows<D, C>(source: MapRows<D, C>, rows: readonly D[], motion: LabelMotion | undefined): void {
  source.before = new Map([...rowsOf(source)].filter(([id]) => motion?.has(id)));
  source.rows = rows;
  source.index = undefined;
}

const placesIn = (items: OverlayItem[]): ReadonlyMap<string, Place> => new Map(items.map((it) => [it.id, it.line ?? [it.x, it.y]]));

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
   * positions of `collect()`): the point of an item, or the points of its line, which its
   * label stays on and turns with. A view that leaves items outside it unlabeled gives their
   * positions here all the same, and those of items that are gone while their labels fade
   * (`motion.has`): a label whose item is not listed stays where the last solve put it, and
   * would stand still while the view moves on.
   */
  positions?(): Places;
  /** Obstacles of the current view (overlay px). */
  obstacles?(): LabelProblem["obstacles"] | undefined;
  /**
   * Transition time in ms (default 300, or 1 for a user who prefers reduced motion): labels
   * glide into the places of a new solve and fade in and out; 0 draws each solve as it is.
   */
  transition?: number;
  onResult?(result: LabelResult): void;
  onError?(error: unknown): void;
}

const CONFIG: Kinds<OverlayConfig<unknown>> = {
  container: ["object"],
  options: ["object"],
  font: ["object"],
  render: ["object"],
  size: ["function"],
  overscan: ["number"],
  viewKey: ["function"],
  pin: ["boolean"],
  collect: ["function"],
  positions: ["function"],
  obstacles: ["function"],
  transition: ["number"],
  onResult: ["function"],
  onError: ["function"],
};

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
  /** Where the labels along lines are on them, by the last result. */
  #seats: ReadonlyMap<string, Seat> = new Map();

  constructor(config: OverlayConfig<D>) {
    checkOptions("Overlay", config, CONFIG);
    checkHelper("Overlay: options", config.options, SHARED);
    checkOptions("Overlay: render", config.render ?? {}, LOOK);
    this.#config = config;
    this.motion = new LabelMotion({ duration: config.transition, fans: "follow" });
    this.runner = new LatestRunner(resolveEngine(config.options.engine));
    this.#rest = new Rest(this.motion, this.runner, () => this.#redraw());
    const doc = config.container.ownerDocument;
    this.svg = doc.createElementNS(SVG_NS, "svg") as SVGSVGElement;
    this.svg.setAttribute("class", `${config.render?.className ?? "la"}-overlay`);
    // Set by the attribute `style`, a content security policy could forbid it. A contrast theme
    // would force the colour of the text, and leave that of its halo. In a pane without a size
    // (Leaflet), a rule of the page such as `svg { max-width: 100% }` would leave nothing of it.
    this.svg.style.cssText = `position:absolute;left:0;top:0;overflow:visible;pointer-events:none;forced-color-adjust:none;${firm("max-width:none;max-height:none")}`;
    this.group = doc.createElementNS(SVG_NS, "g") as SVGGElement;
    this.svg.appendChild(this.group);
    config.container.appendChild(this.svg);
  }

  /** The last result (positions as of its solve). */
  get result(): LabelResult | undefined {
    return this.memory.result;
  }

  /** The points that the labels go with: a label along a line goes with its seat there. */
  #anchors(places: Places): Anchors {
    const seats = this.#seats;
    const anchor = (id: string, at: Place): Anchor => {
      if (!isLine(at)) return at;
      const seat = seats.get(id);
      return seat && at.length > 1 ? anchorAt(at, seat) : lineMiddle(at);
    };
    return {
      get(id) {
        const at = places.get(id);
        return at && anchor(id, at);
      },
      *[Symbol.iterator]() {
        for (const [id, at] of places) yield [id, anchor(id, at)];
      },
    };
  }

  /** The seats of a new result, solved for items at `places`. The labels drawn stay where they are. */
  #seat(result: LabelResult, places: ReadonlyMap<string, Place>): void {
    if (![...places.values()].some(isLine)) return;
    const now = this.positions();
    const before = now && this.#anchors(now);
    const seats = new Map(this.#seats);
    for (const p of result.placements) {
      const at = places.get(p.id);
      if (!p.placed || !at || !isLine(at)) continue;
      // (a label beside the point of a short line goes with that)
      if (p.model === "internal") seats.set(p.id, seatOf(at, p));
      else seats.delete(p.id);
    }
    for (const id of seats.keys()) if (!this.motion.has(id) && !places.has(id)) seats.delete(id);
    this.#seats = seats;
    if (before) this.motion.rebase(before, this.#anchors(now));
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
    this.svg.style.width = `${w}px`;
    this.svg.style.height = `${h}px`;
    if (!(w > 0 && h > 0)) {
      this.#rest.failed();
      return undefined;
    }
    const items = c.collect();
    const places = placesIn(items);
    const key = c.viewKey?.();
    const content = new Map(items.map((it) => [it.id, contentOf(it)]));
    // the view only moved since the labels were placed: they stay where they are. Zoomed
    // or turned, or with a new text or priority: those that sit at their items stay there,
    // but give way to more important ones
    const pins = c.pin !== false && typeof c.overscan === "number" && key !== undefined && this.#solvedKey !== undefined;
    const solved = this.#solvedContent;
    const same = key === this.#solvedKey && items.every(({ id }) => !solved.has(id) || solved.get(id) === content.get(id));
    const warm = this.memory.warmStart(this.#anchors(places), pins ? (same ? true : "yield") : undefined);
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
      options: placeOptionsOf(c.options, measureIn(this.svg.ownerDocument)),
      onResult: (result) => {
        this.#seat(result, places);
        const anchors = this.#anchors(places);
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
   * Redraws the labels, every one moved along with its item (no solve), and keeps
   * drawing while labels fade (labels that meet while the view moves make way).
   */
  follow(places?: Places): void {
    this.#rest.end();
    this.#redraw(places);
  }

  #redraw(places?: Places): void {
    this.#draw(places);
    this.#animate();
  }

  /**
   * Where the items are now, also those out of view. For data that cannot be read, `undefined`:
   * a view asks for this in its own events, which must not fail, and the next solve reports the
   * error.
   */
  positions(): Places | undefined {
    const c = this.#config;
    try {
      return c.positions?.() ?? placesIn(c.collect());
    } catch {
      return undefined;
    }
  }

  #draw(places?: Places): void {
    if (!this.motion.result) return;
    const now = places ?? this.positions();
    const f = this.motion.frame(now && this.#anchors(now));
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
    this.#seats = new Map();
    this.motion.clear();
  }
}
