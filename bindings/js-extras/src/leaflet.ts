/**
 * Leaflet 1.x: a layer of labels for point and line data, re-solved after every move and warm-started
 * from the previous result, so labels keep their places while you pan and zoom. The map is
 * a window on a larger drawing: points a little beyond its edge are labeled too
 * (`overscan`), and a label at the edge is cut there instead of being pushed inside.
 * The labels keep their places (`pin`): while the map is only panned, none moves, and
 * labels come where the map moves on; after a zoom those beside their points stay there,
 * and labels come and go as room does.
 *
 * ```js
 * import L from "leaflet";
 * import { labelLayer } from "@label-anything/extras/leaflet";
 * labelLayer(L, cities, {
 *   latLng: (d) => [d.lat, d.lon],
 *   text: (d) => d.name,
 *   id: (d) => d.id,                              // for `setData`: which rows are the same
 *   priority: (d) => d.population,                // larger cities win
 *   mark: { shape: "icon", w: 25, h: 41 },        // the default marker pin
 * }).addTo(map);
 * ```
 *
 * A datum with a `line` (a street, a river, a route) is labeled along it: its name follows
 * the line's direction, on a line wide enough for it (`strokeWidth`) or beside it.
 *
 * ```js
 * labelLayer(L, streets, { line: (d) => d.latLngs, text: (d) => d.name, strokeWidth: 6 }).addTo(map);
 * ```
 */
import type { LabelProblem, LabelResult } from "@label-anything/core";
import { pick, type Kinds } from "./check.js";
import type { LabelOptions, Mark, Overscan } from "./options.js";
import { checkHelper, mapLook, marksMargin, resolveFont, resolveOverscan, SHARED } from "./options.js";
import { MAP, mapItems, mapPositions, Overlay, setRows, type MapRows } from "./overlay.js";
import { LOOK, type RenderOptions } from "./render.js";

type LatLngLike = readonly [number, number, number?] | { lat: number; lng: number };
type PointLike = { x: number; y: number };

/** The parts of a Leaflet map used here. */
export interface LeafletMapLike {
  getSize(): PointLike;
  latLngToLayerPoint(latlng: LatLngLike): PointLike;
  containerPointToLayerPoint(point: [number, number] | PointLike): PointLike;
  getPane(name: string): HTMLElement | undefined;
  createPane(name: string): HTMLElement;
  getBounds?(): { contains(latlng: LatLngLike): boolean };
  getZoom?(): number;
}

/** The parts of the Leaflet namespace used here (`import L from "leaflet"`). */
export interface LeafletLike {
  Layer: { extend(props: object): new () => object };
  DomUtil: { setPosition(el: HTMLElement | SVGElement, point: PointLike): void };
}

export interface LeafletLabelOptions<D> extends LabelOptions<D>, Omit<RenderOptions, "font"> {
  /** Label text, or a full label object. A point without a text gets no label, and those of others avoid its mark. */
  text: NonNullable<LabelOptions<D>["text"]>;
  /** Position of a datum (not needed for data that are lines). A datum without one is left out. */
  latLng?: (d: D, i: number) => LatLngLike | null | undefined;
  /**
   * The line of a datum that is one (a street, a river): its label goes along the line,
   * turned to its direction. A datum without a line is a point at `latLng`. Pass a line
   * whole: it is labeled on the piece in view.
   */
  line?: (d: D, i: number) => readonly LatLngLike[] | null | undefined;
  /**
   * The width a line is drawn with, in px (default 1): a label goes on a line at least as
   * wide as the label's font size, and beside a thinner one.
   */
  strokeWidth?: number | ((d: D, i: number) => number | undefined);
  /** Mark at the anchor that labels must not cover (default: circle r = 4). */
  mark?: Mark | ((d: D, i: number) => Mark | undefined);
  /**
   * How far beyond the map's edge, in px, points are labeled as well (default: 8 times the
   * font size): labels near the edge keep their places while the map moves and are cut at
   * the edge. `false`: only points in view are labeled, every label inside the map.
   */
  overscan?: Overscan;
  /**
   * The labels keep their places (default `true`; needs `overscan`). While the map is only
   * panned, none moves, and labels are added where the map moves on. After a zoom, and when
   * `setData` changes a text or a priority, the labels beside their points stay there,
   * giving way only to more important ones, and those on leaders are placed anew. `false`:
   * every label may move after every pan and zoom, as the priorities ask.
   */
  pin?: boolean;
  /** Map pane for the labels (created with z-index 640 if missing). */
  pane?: string;
  /** Obstacles in container px, e.g. from other layers. */
  obstacles?: (map: LeafletMapLike) => NonNullable<LabelProblem["obstacles"]> | undefined;
  /**
   * Transition time in ms (default 300, or 1 for a user who prefers reduced motion): labels
   * glide into new places and fade in and out; 0: none. After a move of the map they do so all
   * at once, after `setData` and `update` once the change has held (points that keep moving
   * stay calm).
   */
  transition?: number;
  onResult?: (result: LabelResult) => void;
  /** Gets the error of a failed solve (default: `console.error`). The labels stay as they were. */
  onError?: (error: unknown) => void;
}

const OPTIONS: Kinds<LeafletLabelOptions<unknown>> = {
  ...SHARED,
  ...LOOK,
  ...MAP,
  latLng: ["function"],
  pane: ["string"],
};

/** A Leaflet layer with Label Anything labels. */
export interface LabelLayer<D> {
  addTo(map: unknown): this;
  remove(): this;
  /** Replaces the data and re-solves. */
  setData(data: readonly D[]): void;
  /** Re-solves now. */
  update(): void;
  /** The last result (container px of the view it was solved for). */
  readonly result: LabelResult | undefined;
}

/** Leaflet's own type of a layer, from the namespace that the caller passes. */
type LayerOf<T> = T extends { Layer: abstract new (...args: never[]) => infer Layer } ? Layer : unknown;

export function labelLayer<D, T extends LeafletLike = LeafletLike>(L: T, data: readonly D[], options: LeafletLabelOptions<D>): LabelLayer<D> & LayerOf<T> {
  let map: LeafletMapLike | undefined;
  let overlay: Overlay<D> | undefined;
  // Where the overlay's top-left corner is in its pane (layer px), as of the last move's
  // end. Leaflet moves the pane during a drag, and the overlay with it; positions are
  // taken relative to this corner, so that labels drawn meanwhile (a transition, the
  // result of a worker) stay on their anchors instead of being shifted a second time.
  let origin: PointLike = { x: 0, y: 0 };
  checkHelper("labelLayer", options, OPTIONS);
  const font = resolveFont(options.font, { size: 12, family: "sans-serif" });
  const overscan = resolveOverscan(options.overscan, font);
  const paneName = options.pane ?? "labelAnything";

  const source: MapRows<D, LatLngLike> = {
    rows: data,
    options,
    pointOf: options.latLng,
    lineOf: options.line,
    project: (ll: LatLngLike): [number, number] => {
      const p = map!.latLngToLayerPoint(ll);
      return [p.x - origin.x, p.y - origin.y];
    },
  };

  const place = () => {
    if (!map || !overlay) return;
    origin = map.containerPointToLayerPoint([0, 0]);
    L.DomUtil.setPosition(overlay.svg, origin);
    overlay.setVisible(true);
    overlay.follow(); // the labels at the new view until the solve is in
    overlay.settle();
  };
  // Leaflet animates the step of a wheel or a double click by a CSS transition, and says no more
  // where the points are in between. (A flight and a pinch tell it by a `zoom` in every frame.)
  const hide = () => overlay?.setVisible(false);

  const Layer = L.Layer.extend({
    onAdd(this: object, m: LeafletMapLike) {
      map = m;
      const pane = m.getPane(paneName) ?? m.createPane(paneName);
      if (!pane.style.zIndex) pane.style.zIndex = "640";
      pane.style.pointerEvents = "none";
      const size = (): [number, number] => {
        const s = m.getSize();
        return [s.x, s.y];
      };
      overlay = new Overlay<D>({
        container: pane,
        options: pick(options, SHARED),
        font,
        render: pick(mapLook(options), LOOK),
        size,
        overscan,
        viewKey: () => m.getZoom?.(),
        pin: options.pin,
        collect: () => mapItems(source, size(), marksMargin(overscan)),
        positions: () => mapPositions(source),
        obstacles: options.obstacles ? () => options.obstacles!(m) : undefined,
        transition: options.transition,
        onResult: options.onResult,
        onError: options.onError,
      });
      place();
      return this;
    },
    onRemove(this: object) {
      overlay?.destroy();
      overlay = undefined;
      map = undefined;
      return this;
    },
    getEvents(this: object) {
      return { zoom: () => overlay?.follow(), zoomanim: hide, moveend: place, resize: place, viewreset: place };
    },
    setData(this: object, next: readonly D[]) {
      setRows(source, next, overlay?.motion);
      overlay?.update();
    },
    update(this: object) {
      overlay?.update();
    },
  });
  const layer = new Layer() as LabelLayer<D> & LayerOf<T>;
  Object.defineProperty(layer, "result", { get: () => overlay?.result });
  return layer;
}
