/**
 * MapLibre GL (and Mapbox GL): labels for point and line data in an SVG overlay. Labels follow
 * their anchors while the map moves and are re-solved (warm-started) on `moveend`. The map
 * is a window on a larger drawing: points a little beyond its edge are labeled too
 * (`overscan`), and a label at the edge is cut there instead of being pushed inside.
 * The labels keep their places (`pin`): while the map is only panned, none moves; after
 * a zoom or a turn those beside their points stay there.
 * Rendered features of other layers can be obstacles (`avoidLayers`).
 *
 * ```js
 * import { labelMapLibre } from "@label-anything/extras/maplibre";
 * const labels = labelMapLibre(map, stations, {
 *   lngLat: (d) => [d.lon, d.lat],
 *   text: (d) => d.name,
 *   priority: (d) => d.passengers,
 *   avoidLayers: ["roads", "rivers"],
 *   avoid: { label: { roads: 0.5, rivers: "hard" } },
 * });
 * ```
 *
 * A datum with a `line` (a street, a river, a route) is labeled along it: its name follows
 * the line's direction, on a line wide enough for it (`strokeWidth`) or beside it.
 *
 * ```js
 * labelMapLibre(map, streets, { line: (d) => d.geometry.coordinates, text: (d) => d.properties.name, strokeWidth: 6 });
 * ```
 */
import type { LabelProblem, LabelResult, VectorLayer } from "@label-anything/core";
import type { LabelOptions, Mark, Overscan } from "./options.js";
import { marksMargin, obstacleClass, resolveFont, resolveOverscan } from "./options.js";
import { mapItems, mapPositions, Overlay } from "./overlay.js";
import type { RenderOptions } from "./render.js";

/** What the maps take as a position, and a position of GeoJSON. */
type LngLatLike = readonly number[] | { lng: number; lat: number } | { lon: number; lat: number };
type Position = number[];
type Geometry =
  | { type: "Point"; coordinates: Position }
  | { type: "MultiPoint" | "LineString"; coordinates: Position[] }
  | { type: "MultiLineString" | "Polygon"; coordinates: Position[][] }
  | { type: "MultiPolygon"; coordinates: Position[][][] }
  | { type: "GeometryCollection"; geometries: Geometry[] };

type Feature = { layer?: { id: string }; geometry: Geometry };
type Point = [number, number];
type Area = { shape: "polygon"; points: Point[]; holes: Point[][]; x: number; y: number };

/** The parts of a MapLibre/Mapbox map used here. */
export interface MapLibreLike {
  // (not `LngLatLike`: the maps declare that they take a tuple they could write to)
  project(lngLat: [number, number] | { lng: number; lat: number }): { x: number; y: number };
  getCanvasContainer(): HTMLElement;
  getCanvas(): { clientWidth: number; clientHeight: number };
  on(type: string, listener: () => void): unknown;
  off(type: string, listener: () => void): unknown;
  queryRenderedFeatures?(geometry?: unknown, options?: { layers?: string[] }): Feature[];
  getZoom?(): number;
  getBearing?(): number;
  getPitch?(): number;
}

export interface MapLibreLabelOptions<D> extends LabelOptions<D>, Omit<RenderOptions, "font"> {
  /** Position of a datum (not needed for data that are lines). A datum without one is left out. */
  lngLat?: (d: D, i: number) => LngLatLike | null | undefined;
  /**
   * The line of a datum that is one (a street, a river; the coordinates of a GeoJSON
   * `LineString`): its label goes along the line, turned to its direction. A datum without
   * a line is a point at `lngLat`. Pass a line whole: it is labeled on the piece in view.
   */
  line?: (d: D, i: number) => readonly LngLatLike[] | null | undefined;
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
   * panned (the same zoom, bearing and pitch), none moves, and labels are added where the
   * map moves on. After a zoom or a turn the labels beside their points stay there, and
   * only those on leaders are placed anew. `false`: every label may move after every move
   * of the map.
   */
  pin?: boolean;
  /** Style layers whose rendered features are obstacles (class = layer id). */
  avoidLayers?: string[];
  /** Stroke width of the line features of `avoidLayers` (px, default 2) and radius of their point features (default 3). */
  lineWidth?: number;
  pointRadius?: number;
  /** Further obstacles in container px. */
  obstacles?: (map: MapLibreLike) => NonNullable<LabelProblem["obstacles"]> | undefined;
  /**
   * Transition time in ms (default 300): labels glide into new places and fade in and out; 0:
   * none. After a move of the map they do so all at once, after `setData` and `update` once the
   * change has held (points that keep moving stay calm).
   */
  transition?: number;
  onResult?: (result: LabelResult) => void;
  /** Gets the error of a failed solve (default: `console.error`). The labels stay as they were. */
  onError?: (error: unknown) => void;
}

export interface MapLabels<D> {
  setData(data: readonly D[]): void;
  update(): void;
  remove(): void;
  readonly result: LabelResult | undefined;
}

export function labelMapLibre<D>(map: MapLibreLike, data: readonly D[], options: MapLibreLabelOptions<D>): MapLabels<D> {
  const source = {
    rows: data,
    options,
    pointOf: options.lngLat,
    lineOf: options.line,
    project: (c: LngLatLike): [number, number] => {
      const p = map.project(c as [number, number]);
      return [p.x, p.y];
    },
  };
  const font = resolveFont(options.font, { size: 12, family: "sans-serif" });
  const overscan = resolveOverscan(options.overscan, font);
  const size = () => {
    const c = map.getCanvas();
    return [c.clientWidth, c.clientHeight] as const;
  };
  const layers = options.avoidLayers ?? [];
  const query = (box: [Point, Point]) => (layers.length ? (map.queryRenderedFeatures?.(box, { layers }) ?? []) : []);
  const avoided = () => {
    const [w, h] = size(), m = marksMargin(overscan) ?? 0;
    return featureObstacles(map, query([[-m, -m], [w + m, h + m]]), options.lineWidth ?? 2, options.pointRadius ?? 3);
  };
  /** What a solve depends on that the map can change without a move. */
  const state = (vector: VectorLayer[]) => JSON.stringify([vector, ...(overlay.positions() ?? [])]);
  let solved = "";
  const obstacles = (): LabelProblem["obstacles"] | undefined => {
    const vector = avoided();
    solved = state(vector);
    const extra = options.obstacles?.(map);
    if (!vector.length) return extra;
    return { ...extra, vector: [...(extra?.vector ?? []), ...vector] };
  };
  const overlay = new Overlay<D>({
    container: map.getCanvasContainer(),
    options,
    font,
    render: { halo: "white", ...options },
    size,
    overscan,
    // (a map without a zoom to ask is never known to have only panned)
    viewKey: () => (map.getZoom ? `${map.getZoom()}/${map.getBearing?.() ?? 0}/${map.getPitch?.() ?? 0}` : undefined),
    pin: options.pin,
    collect: () => mapItems(source, size(), marksMargin(overscan)),
    positions: () => mapPositions(source),
    obstacles,
    transition: options.transition,
    onResult: options.onResult,
    onError: options.onError,
  });
  const follow = () => overlay.follow();
  const update = () => overlay.update();
  const settle = () => overlay.settle();
  // the tiles of a view may come after its solve; so may a new projection or a layer shown
  const idle = () => {
    if (state(avoided()) !== solved) overlay.settle((b) => query([[b.x, b.y], [b.x + b.w, b.y + b.h]]).length > 0);
  };
  map.on("move", follow);
  map.on("moveend", settle);
  map.on("resize", settle);
  map.on("idle", idle);
  update();
  return {
    setData(next) {
      source.rows = next;
      update();
    },
    update,
    remove() {
      map.off("move", follow);
      map.off("moveend", settle);
      map.off("resize", settle);
      map.off("idle", idle);
      overlay.destroy();
    },
    get result() {
      return overlay.result;
    },
  };
}

/** Rendered features as obstacles, those of a style layer in one class. */
function featureObstacles(map: MapLibreLike, features: Feature[], lineWidth: number, pointRadius: number): VectorLayer[] {
  const byClass = new Map<string, { polylines: Point[][]; shapes: Area[]; points: Point[] }>();
  const project = (c: Position): Point => {
    const p = map.project([c[0]!, c[1]!]);
    return [p.x, p.y];
  };
  /** An area; its holes are free, as the islands of a lake. */
  const area = ([outer, ...holes]: Position[][]): Area[] => {
    const ring = (r: Position[]) => r.slice(0, -1).map(project);
    if (!outer || outer.length < 4) return [];
    return [{ shape: "polygon", points: ring(outer), holes: holes.filter((r) => r.length >= 4).map(ring), x: 0, y: 0 }];
  };
  const add = (cls: string, g: Geometry) => {
    let e = byClass.get(cls);
    if (!e) byClass.set(cls, (e = { polylines: [], shapes: [], points: [] }));
    switch (g.type) {
      case "Point":
        e.points.push(project(g.coordinates));
        break;
      case "MultiPoint":
        for (const c of g.coordinates) e.points.push(project(c));
        break;
      case "LineString":
        if (g.coordinates.length >= 2) e.polylines.push(g.coordinates.map(project));
        break;
      case "MultiLineString":
        for (const l of g.coordinates) if (l.length >= 2) e.polylines.push(l.map(project));
        break;
      case "Polygon":
        e.shapes.push(...area(g.coordinates));
        break;
      case "MultiPolygon":
        e.shapes.push(...g.coordinates.flatMap(area));
        break;
      case "GeometryCollection":
        for (const sub of g.geometries) add(cls, sub);
        break;
    }
  };
  for (const f of features) add(obstacleClass(f.layer?.id, "features"), f.geometry);
  const out: VectorLayer[] = [];
  for (const [cls, e] of byClass) {
    const layer: VectorLayer = { class: cls };
    if (e.polylines.length) {
      layer.polylines = e.polylines;
      layer.width = lineWidth;
    }
    if (e.shapes.length) layer.shapes = e.shapes;
    if (e.points.length) {
      layer.points = e.points;
      layer.r = pointRadius;
    }
    out.push(layer);
  }
  return out;
}
