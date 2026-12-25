/**
 * MapLibre GL (and Mapbox GL): labels for point and line data in an SVG overlay. Labels follow
 * their anchors while the map moves and are re-solved (warm-started) on `moveend`. The map
 * is a window on a larger drawing: points a little beyond its edge are labeled too
 * (`overscan`), and a label at the edge is cut there instead of being pushed inside.
 * The labels keep their places (`pin`): while a flat map is only panned, none moves; after
 * a zoom or a turn those beside their points stay there.
 * Rendered features of other layers can be obstacles (`avoidLayers`).
 *
 * ```js
 * import { labelMapLibre } from "@label-anything/extras/maplibre";
 * const labels = labelMapLibre(map, stations, {
 *   lngLat: (d) => [d.lon, d.lat],
 *   text: (d) => d.name,
 *   id: (d) => d.id,                              // for `setData`: which rows are the same
 *   priority: (d) => d.passengers,
 *   avoidLayers: ["roads", "rivers"],
 *   avoid: { label: { roads: 0.5, rivers: "hard" } },
 * });
 * ```
 *
 * A datum with a `line` (a street, a river, a route) is labeled along it: its name follows
 * the line's direction, on a line wide enough for it (`strokeWidth`) or beside it. It keeps
 * its place on the line, and turns with it, while the map is moved, zoomed and turned.
 *
 * ```js
 * labelMapLibre(map, streets, { line: (d) => d.geometry.coordinates, text: (d) => d.properties.name, strokeWidth: 6 });
 * ```
 */
import type { LabelProblem, LabelResult, VectorLayer } from "@label-anything/core";
import type { LabelOptions, Mark, Overscan } from "./options.js";
import { marksMargin, resolveFont, resolveOverscan } from "./options.js";
import { mapItems, mapPositions, Overlay, setRows, type MapRows } from "./overlay.js";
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

type Feature = { layer?: { id: string; paint?: object }; geometry: Geometry };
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
  getCenter?(): { lng: number; lat: number };
  getRenderWorldCopies?(): boolean;
  unproject?(point: [number, number]): { lng: number; lat: number };
  /** `type` in MapLibre, `name` in Mapbox. */
  getProjection?(): { type?: unknown; name?: unknown } | null | undefined;
}

export interface MapLibreLabelOptions<D> extends LabelOptions<D>, Omit<RenderOptions, "font"> {
  /** Label text, or a full label object. A point without a text gets no label, and those of others avoid its mark. */
  text: NonNullable<LabelOptions<D>["text"]>;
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
   * The labels keep their places (default `true`; needs `overscan`). While a flat map is
   * only panned (the same zoom and bearing), none moves, and labels are added where the map
   * moves on. After a zoom or a turn, and when `setData` changes a text or a priority, the
   * labels beside their points stay there, giving way only to more important ones, and those
   * on leaders are placed anew. `false`: every label may move after every move of the map.
   */
  pin?: boolean;
  /** Style layers whose rendered features are obstacles (class = layer id). */
  avoidLayers?: string[];
  /**
   * The width in px of the line features of `avoidLayers` and the radius of their point
   * features. Default: as the layer draws them (`line-width`, `circle-radius`). Of a symbol
   * the map gives only the point, which counts with a radius of 5.
   */
  lineWidth?: number;
  pointRadius?: number;
  /** Further obstacles in container px. */
  obstacles?: (map: MapLibreLike) => NonNullable<LabelProblem["obstacles"]> | undefined;
  /**
   * Transition time in ms (default 300, or 0 for a user who prefers reduced motion): labels
   * glide into new places and fade in and out; 0: none. After a move of the map they do so all
   * at once, after `setData` and `update` once the change has held (points that keep moving
   * stay calm).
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
  const source: MapRows<D, LngLatLike> = {
    rows: data,
    options,
    pointOf: options.lngLat,
    lineOf: options.line,
    project: projector(map),
  };
  const font = resolveFont(options.font, { size: 12, family: "sans-serif" });
  const overscan = resolveOverscan(options.overscan, font);
  const size = () => {
    const c = map.getCanvas();
    return [c.clientWidth, c.clientHeight] as const;
  };
  const layers = options.avoidLayers ?? [];
  const classes = classesOf(layers);
  const query = (box: [Point, Point]) => (layers.length ? (map.queryRenderedFeatures?.(box, { layers }) ?? []) : []);
  const avoided = () => {
    const [w, h] = size(), m = marksMargin(overscan) ?? 0;
    return query([[-m, -m], [w + m, h + m]]).map((f) => obstacleOf(f, classes.get(f.layer?.id ?? "") ?? "features", source.project, options.lineWidth, options.pointRadius));
  };
  /** What a solve depends on that the map can change without a move. */
  const state = (vector: VectorLayer[]) => JSON.stringify([vector, Array.from(overlay.positions() ?? [], ([id, at]) => [id, at.slice(0, 2)])]);
  let solved = "";
  const obstacles = (): LabelProblem["obstacles"] | undefined => {
    const vector = avoided();
    solved = state(vector);
    const extra = options.obstacles?.(map);
    if (!vector.length) return extra;
    return { ...extra, vector: [...(extra?.vector ?? []), ...vector] };
  };
  const { label, leader } = options.avoid ?? {};
  const byClass = (costs: object) => Object.fromEntries(Object.entries(costs).map(([id, cost]) => [classes.get(id) ?? id, cost]));
  const overlay = new Overlay<D>({
    container: map.getCanvasContainer(),
    options: { ...options, avoid: { ...options.avoid, ...(label && { label: byClass(label) }), ...(leader && { leader: byClass(leader) }) } },
    font,
    render: { halo: "white", ...options },
    size,
    overscan,
    // (a map without a zoom to ask is never known to have only panned)
    viewKey: () => (map.getZoom ? `${map.getZoom()}/${map.getBearing?.() ?? 0}/${map.getPitch?.() ?? 0}/${projectionOf(map)}` : undefined),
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
      setRows(source, next, overlay.motion);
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

/** A class for each style layer: its id, changed where that is no class name or has another meaning in `avoid`. */
function classesOf(ids: string[]): Map<string, string> {
  const taken = new Set(["items", "labels", "leaders", "canvas_edge", "own_mark", "lower_items"]);
  const classes = new Map<string, string>();
  for (const id of ids) {
    let name = id.replace(/[^A-Za-z0-9_.:-]/g, "_").replace(/^(?![A-Za-z_])/, "_");
    while (taken.has(name)) name += "_";
    taken.add(name);
    classes.set(id, name);
  }
  return classes;
}

/**
 * Where a map shows a place, in container px: `map.project` answers for the world from -180°
 * to 180°, and as if one could see through the globe.
 */
function projector(map: MapLibreLike): (c: LngLatLike, line: readonly LngLatLike[]) => Point | null {
  const lngLat = (c: LngLatLike) => {
    const [lng, lat] = "lat" in c ? ["lng" in c ? c.lng : c.lon, c.lat] : c;
    return { lng: Number(lng ?? NaN), lat: Number(lat ?? NaN) };
  };
  return (c, line) => {
    let { lng, lat } = lngLat(c);
    // the copy of the world nearest to the center, the same one for a whole line
    if (map.getCenter && map.getRenderWorldCopies?.() !== false) {
      lng += 360 * (Math.round((map.getCenter().lng - lngLat(line[line.length >> 1]!).lng) / 360) || 0);
    }
    const { x, y } = map.project([lng, lat]);
    if (/globe|perspective/.test(projectionOf(map)) && map.unproject) {
      // behind the globe when the map finds another place there, more than 2° away
      const front = map.unproject([x, y]), rad = Math.PI / 180;
      const [a, b] = [lat * rad, front.lat * rad];
      if (Math.sin(a) * Math.sin(b) + Math.cos(a) * Math.cos(b) * Math.cos((lng - front.lng) * rad) < Math.cos(2 * rad)) return null;
    }
    return [x, y];
  };
}

/** The name of a map's projection, or an expression with it (the globe flattens while one zooms in). */
function projectionOf(map: MapLibreLike): string {
  try {
    const p = map.getProjection?.();
    return String(p?.type ?? p?.name);
  } catch {
    return ""; // no style yet
  }
}

/** A rendered feature as an obstacle: a line as wide as it is drawn, a point as large. */
function obstacleOf(f: Feature, cls: string, project: ReturnType<typeof projector>, lineWidth?: number, pointRadius?: number): VectorLayer {
  const points: Point[] = [], polylines: Point[][] = [], shapes: Area[] = [];
  const at = (cs: Position[], line = cs) => cs.map((c) => project(c, line)).filter((p) => p !== null);
  /** An area; its holes are free, as the islands of a lake. */
  const area = (rings: Position[][]): Area[] => {
    const [outer, ...holes] = rings.map((r) => at(r.slice(0, -1), rings[0]));
    return outer && outer.length > 2 ? [{ shape: "polygon", points: outer, holes: holes.filter((h) => h.length > 2), x: 0, y: 0 }] : [];
  };
  const add = (g: Geometry): void => {
    switch (g.type) {
      case "Point":
        points.push(...at([g.coordinates]));
        break;
      case "MultiPoint":
        points.push(...at(g.coordinates));
        break;
      case "LineString":
        polylines.push(at(g.coordinates));
        break;
      case "MultiLineString":
        polylines.push(...g.coordinates.map((l) => at(l)));
        break;
      case "Polygon":
        shapes.push(...area(g.coordinates));
        break;
      case "MultiPolygon":
        shapes.push(...g.coordinates.flatMap(area));
        break;
      case "GeometryCollection":
        g.geometries.forEach(add);
        break;
    }
  };
  add(f.geometry);
  /** A value of the layer's `paint` as the map has evaluated it for the feature. */
  const px = (key: string, unset: number): number => {
    const v = (f.layer?.paint as Record<string, unknown> | undefined)?.[key];
    return typeof v === "number" ? v : unset;
  };
  const gap = px("line-gap-width", 0);
  const width = px("line-width", 1);
  return {
    class: cls,
    points,
    r: pointRadius ?? px("circle-radius", 5) + px("circle-stroke-width", 0),
    polylines: polylines.filter((l) => l.length > 1),
    width: lineWidth ?? (gap ? gap + 2 * width : width),
    shapes,
  };
}
