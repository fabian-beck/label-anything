/**
 * Leaflet: a layer of labels for point and line data, re-solved after every move and warm-started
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
import type { LabelOptions, Mark, Overscan } from "./options.js";
import { idOf, inView, itemExtras, labelOf, lineInView, lineMiddle, marksMargin, resolveFont, resolveOverscan, usableLine } from "./options.js";
import { Overlay, type OverlayItem } from "./overlay.js";
import type { RenderOptions } from "./render.js";

type LatLngLike = readonly [number, number] | { lat: number; lng: number };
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
  /** Position of a datum (not needed for data that are lines). */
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
   * panned, none moves, and labels are added where the map moves on. After a zoom the
   * labels beside their points stay there, labels come and go as room does, and only
   * those on leaders are placed anew. `false`: every label may move after every pan and
   * zoom, as the priorities ask.
   */
  pin?: boolean;
  /** Map pane for the labels (created with z-index 640 if missing). */
  pane?: string;
  /** Obstacles in container px, e.g. from other layers. */
  obstacles?: (map: LeafletMapLike) => NonNullable<LabelProblem["obstacles"]> | undefined;
  /** Transition time in ms (default 300): labels glide into new places and fade in and out; 0: none. */
  transition?: number;
  onResult?: (result: LabelResult) => void;
  onError?: (error: unknown) => void;
}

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

export function labelLayer<D>(L: LeafletLike, data: readonly D[], options: LeafletLabelOptions<D>): LabelLayer<D> {
  let rows = data;
  let map: LeafletMapLike | undefined;
  let overlay: Overlay<D> | undefined;
  // Where the overlay's top-left corner is in its pane (layer px), as of the last move's
  // end. Leaflet moves the pane during a drag, and the overlay with it; positions are
  // taken relative to this corner, so that labels drawn meanwhile (a transition, the
  // result of a worker) stay on their anchors instead of being shifted a second time.
  let origin: PointLike = { x: 0, y: 0 };
  const font = resolveFont(options.font, { size: 12, family: "sans-serif" });
  const overscan = resolveOverscan(options.overscan, font);
  const paneName = options.pane ?? "labelAnything";

  const collect = (): OverlayItem[] => {
    if (!map) return [];
    const size = map.getSize();
    const out: OverlayItem[] = [];
    rows.forEach((d, i) => {
      const lls = options.line?.(d, i);
      if (lls) {
        const label = labelOf(options, d, i);
        const pts = usableLine(
          lls.map((ll) => {
            const q = map!.latLngToLayerPoint(ll);
            return [q.x - origin.x, q.y - origin.y] as const;
          }),
        );
        if (!label || !pts || !lineInView(pts, size.x, size.y, marksMargin(overscan))) return;
        const [x, y] = lineMiddle(pts);
        const width = typeof options.strokeWidth === "function" ? options.strokeWidth(d, i) : options.strokeWidth;
        out.push({ id: idOf(options, d, i), x, y, label, line: pts, ...(width !== undefined ? { width } : {}), extras: itemExtras(options, d, i) });
        return;
      }
      const ll = options.latLng?.(d, i);
      const label = ll ? labelOf(options, d, i) : null;
      if (!ll || !label) return;
      const layer = map!.latLngToLayerPoint(ll);
      const p = { x: layer.x - origin.x, y: layer.y - origin.y };
      if (!inView(p.x, p.y, size.x, size.y, marksMargin(overscan))) return;
      const mark = typeof options.mark === "function" ? options.mark(d, i) : (options.mark ?? { shape: "circle", r: 4 });
      out.push({ id: idOf(options, d, i), x: p.x, y: p.y, label, mark, extras: itemExtras(options, d, i) });
    });
    return out;
  };

  const place = () => {
    if (!map || !overlay) return;
    origin = map.containerPointToLayerPoint([0, 0]);
    L.DomUtil.setPosition(overlay.svg, origin);
    overlay.setVisible(true);
    overlay.follow(); // the labels at the new view until the solve is in
    overlay.update();
  };
  const hide = () => overlay?.setVisible(false);

  const Layer = L.Layer.extend({
    onAdd(this: object, m: LeafletMapLike) {
      map = m;
      const pane = m.getPane(paneName) ?? m.createPane(paneName);
      if (!pane.style.zIndex) pane.style.zIndex = "640";
      pane.style.pointerEvents = "none";
      overlay = new Overlay<D>({
        container: pane,
        options,
        font,
        render: { halo: "white", ...options },
        size: () => {
          const s = m.getSize();
          return [s.x, s.y];
        },
        overscan,
        viewKey: () => m.getZoom?.(),
        pin: options.pin,
        collect,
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
      return { zoomstart: hide, moveend: place, resize: place, viewreset: place };
    },
    setData(this: object, next: readonly D[]) {
      rows = next;
      place();
    },
    update(this: object) {
      place();
    },
  });
  const layer = new Layer() as unknown as LabelLayer<D>;
  Object.defineProperty(layer, "result", { get: () => overlay?.result });
  return layer;
}
