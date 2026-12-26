/**
 * A map: the countries, capitals and main rivers of Europe (examples/showcase/europe.py, live).
 *
 * The countries of Natural Earth (internationally recognized borders) in a Lambert azimuthal
 * equal-area projection centred on Europe. The map can be panned and zoomed; every view is
 * labeled again, from the labels shown, so they stay where they can. The countries are the
 * map's regions (spec §4.8): a country's name stays inside its country, or goes over its
 * coast or out on a leader into the sea, its type size growing with the country's area.
 * Capitals are points, every one with its dot; zoomed in, more cities, the smallest states and
 * more seas come.
 * Rivers are lines (spec §6.5a): a river's name goes along the river, turned to its
 * direction, or is left out; zoomed in, more rivers come, and a river longer than the view
 * is named on the piece that shows.
 * The countries and the seas' names are an SVG the engine reads: no label covers a sea's
 * name. At the first view the problem is that of the static figure. A zoomed view is a
 * window on the map (`canvas.overscan`): what lies a little beyond it is labeled as well,
 * and a name at its border keeps its place on the map and is cut there. The names are
 * pinned (`warm_start.pin`): while the map is panned none moves, and names come where the
 * map moves on; when it is zoomed, a city's name stays beside its dot and a country's
 * name at its place in the country, names come and go as room does, and only a name out
 * on a leader may take a better place.
 * On a phone the map has a design of its own (`fit`): a country is named inside its outline
 * or not at all, a capital beside its dot and only the larger ones, and the rivers go
 * without names; zoomed in, the others come.
 */
import type { LabelProblem, LabelResult } from "@label-anything/core";
import type { MotionFrame, Pin } from "@label-anything/extras";
import type { WorldCountry } from "./economies.js";
import { COMPACT, type Example, type Info, type Placement, type Solve, type Stage } from "./stage.js";
import { LABEL_FAMILY, button, clamp, clipRing, compact, easeInOut, esc, f2, html, inRing, ringArea, ringsPath, round, set, svg, type Pt, type Ring } from "./util.js";

const LON0 = 10.0;
const LAT0 = 52.0; // the projection's centre
const FRAME = [-1780.0, -2280.0, 2330.0, 1880.0] as const; // x0, y0, x1, y1 in km (y down)
const W = 880;
const SCALE = W / (FRAME[2] - FRAME[0]); // px per km
const H = Math.round((FRAME[3] - FRAME[1]) * SCALE);
const R_EARTH = 6371.0;
const PAD = 40; // the land is drawn this far beyond the map's edges
/** How far beyond a zoomed view the map is labeled as well, in px (`canvas.overscan`): about a label's width. */
const OVERSCAN = 80;

const SEA = "#d3e3f1";
const LAND_OTHER = "#ebe7df";
const PALETTE = ["#f1dfba", "#d8e6c3", "#f0cfc2", "#ddd4ea", "#cfe3e5"];
const BORDER = "#8c8273";
const COUNTRY_TEXT = "#6e5f4f";
const CITY_TEXT = "#1f2328";
const SEA_TEXT = "#5a7fa8";
const RIVER = "#7aa7d2";
const RIVER_TEXT = "#3c6c9c";
const RIVER_WIDTH = 1.1;

const MAX_ZOOM = 5;
/** On a phone everything comes later, by this factor, and the map is zoomed further. */
const COMPACT_ZOOM = 1.6;
/** On a phone's whole map, the capitals of the countries with this many people; four times fewer at twice the zoom. */
const COMPACT_PEOPLE = 3e7;
/** From these zoom factors on: more cities and seas, the smallest states. */
const ZOOM_CITIES = 1.6; // one step of the zoom buttons
const ZOOM_SMALL = 3;

// the seas' names, drawn in the map: lines, lon, lat, and the zoom factor they come at
const SEAS: [string[], number, number, number][] = [
  [["Atlantic", "Ocean"], -11.8, 48.6, 1],
  [["Norwegian", "Sea"], 2.5, 67.0, 1],
  [["North", "Sea"], 3.2, 56.2, 1],
  [["Baltic", "Sea"], 19.6, 56.4, 1],
  [["Mediterranean Sea"], 4.6, 38.2, 1],
  [["Black Sea"], 34.2, 43.3, 1],
  [["Bay of", "Biscay"], -4.6, 45.4, ZOOM_CITIES],
  [["Celtic", "Sea"], -8.0, 50.2, ZOOM_CITIES],
  [["Tyrrhenian", "Sea"], 12.2, 39.9, ZOOM_CITIES],
  [["Ionian", "Sea"], 18.6, 37.6, ZOOM_CITIES],
  [["Aegean", "Sea"], 25.1, 38.9, ZOOM_SMALL],
  [["Gulf of", "Bothnia"], 20.0, 62.4, ZOOM_CITIES],
];
// capitals: name, lon, lat, country
const CAPITALS: [string, number, number, string][] = [
  ["Reykjavík", -21.94, 64.15, "ISL"], ["Dublin", -6.26, 53.35, "IRL"], ["London", -0.13, 51.51, "GBR"],
  ["Lisbon", -9.14, 38.72, "PRT"], ["Madrid", -3.70, 40.42, "ESP"], ["Paris", 2.35, 48.86, "FRA"],
  ["Brussels", 4.35, 50.85, "BEL"], ["Amsterdam", 4.90, 52.37, "NLD"], ["Luxembourg", 6.13, 49.61, "LUX"],
  ["Bern", 7.45, 46.95, "CHE"], ["Rome", 12.50, 41.90, "ITA"], ["Valletta", 14.51, 35.90, "MLT"],
  ["Berlin", 13.40, 52.52, "DEU"], ["Copenhagen", 12.57, 55.68, "DNK"], ["Oslo", 10.75, 59.91, "NOR"],
  ["Stockholm", 18.07, 59.33, "SWE"], ["Helsinki", 24.94, 60.17, "FIN"], ["Tallinn", 24.75, 59.44, "EST"],
  ["Riga", 24.11, 56.95, "LVA"], ["Vilnius", 25.28, 54.69, "LTU"], ["Warsaw", 21.01, 52.23, "POL"],
  ["Prague", 14.42, 50.08, "CZE"], ["Vienna", 16.37, 48.21, "AUT"], ["Bratislava", 17.11, 48.15, "SVK"],
  ["Budapest", 19.04, 47.50, "HUN"], ["Ljubljana", 14.51, 46.06, "SVN"], ["Zagreb", 15.98, 45.81, "HRV"],
  ["Sarajevo", 18.41, 43.86, "BIH"], ["Belgrade", 20.46, 44.79, "SRB"], ["Podgorica", 19.26, 42.43, "MNE"],
  ["Pristina", 21.17, 42.66, "KOS"], ["Skopje", 21.43, 42.00, "MKD"], ["Tirana", 19.82, 41.33, "ALB"],
  ["Athens", 23.73, 37.98, "GRC"], ["Sofia", 23.32, 42.70, "BGR"], ["Bucharest", 26.10, 44.43, "ROU"],
  ["Chișinău", 28.86, 47.01, "MDA"], ["Kyiv", 30.52, 50.45, "UKR"], ["Minsk", 27.56, 53.90, "BLR"],
  ["Moscow", 37.62, 55.76, "RUS"], ["Ankara", 32.85, 39.93, "TUR"], ["Nicosia", 33.38, 35.17, "CYP"],
  ["Rabat", -6.84, 34.02, "MAR"], ["Algiers", 3.06, 36.75, "DZA"], ["Tunis", 10.18, 36.81, "TUN"],
  ["Tbilisi", 44.79, 41.72, "GEO"],
];
// other cities, shown zoomed in: name, lon, lat, country, people (thousands, rounded)
const CITIES: [string, number, number, string, number][] = [
  ["Istanbul", 28.98, 41.01, "TUR", 15500], ["Saint Petersburg", 30.31, 59.94, "RUS", 5400], ["Barcelona", 2.17, 41.39, "ESP", 1620],
  ["Milan", 9.19, 45.46, "ITA", 1370], ["Munich", 11.58, 48.14, "DEU", 1490], ["Hamburg", 9.99, 53.55, "DEU", 1850],
  ["Cologne", 6.96, 50.94, "DEU", 1080], ["Frankfurt", 8.68, 50.11, "DEU", 760], ["Stuttgart", 9.18, 48.78, "DEU", 630],
  ["Dresden", 13.74, 51.05, "DEU", 560], ["Naples", 14.27, 40.85, "ITA", 910], ["Turin", 7.69, 45.07, "ITA", 850],
  ["Venice", 12.32, 45.44, "ITA", 250], ["Florence", 11.26, 43.77, "ITA", 360], ["Palermo", 13.36, 38.12, "ITA", 630],
  ["Marseille", 5.37, 43.30, "FRA", 870], ["Lyon", 4.84, 45.76, "FRA", 520], ["Toulouse", 1.44, 43.60, "FRA", 500],
  ["Bordeaux", -0.58, 44.84, "FRA", 260], ["Nice", 7.27, 43.70, "FRA", 340], ["Valencia", -0.38, 39.47, "ESP", 790],
  ["Seville", -5.98, 37.39, "ESP", 680], ["Bilbao", -2.93, 43.26, "ESP", 350], ["Málaga", -4.42, 36.72, "ESP", 580],
  ["Porto", -8.61, 41.15, "PRT", 230], ["Manchester", -2.24, 53.48, "GBR", 550], ["Birmingham", -1.90, 52.48, "GBR", 1140],
  ["Glasgow", -4.25, 55.86, "GBR", 630], ["Edinburgh", -3.19, 55.95, "GBR", 510], ["Belfast", -5.93, 54.60, "GBR", 340],
  ["Cork", -8.47, 51.90, "IRL", 220], ["Rotterdam", 4.48, 51.92, "NLD", 650], ["Antwerp", 4.40, 51.22, "BEL", 530],
  ["Zürich", 8.54, 47.37, "CHE", 430], ["Geneva", 6.14, 46.20, "CHE", 200], ["Salzburg", 13.05, 47.80, "AUT", 150],
  ["Gothenburg", 11.97, 57.71, "SWE", 580], ["Malmö", 13.00, 55.61, "SWE", 350], ["Bergen", 5.32, 60.39, "NOR", 280],
  ["Tromsø", 18.96, 69.65, "NOR", 77], ["Aarhus", 10.20, 56.16, "DNK", 280], ["Turku", 22.27, 60.45, "FIN", 190],
  ["Kraków", 19.94, 50.06, "POL", 780], ["Gdańsk", 18.65, 54.35, "POL", 470], ["Lviv", 24.03, 49.84, "UKR", 720],
  ["Odesa", 30.72, 46.48, "UKR", 1010], ["Kharkiv", 36.23, 49.99, "UKR", 1430], ["Cluj-Napoca", 23.59, 46.77, "ROU", 290],
  ["Varna", 27.91, 43.21, "BGR", 340], ["Split", 16.44, 43.51, "HRV", 160], ["Thessaloniki", 22.94, 40.64, "GRC", 320],
  ["İzmir", 27.14, 38.42, "TUR", 2950], ["Casablanca", -7.59, 33.57, "MAR", 3360], ["Oran", -0.63, 35.70, "DZA", 800],
  ["Rostov-on-Don", 39.72, 47.24, "RUS", 1140],
];
// labeled: the countries of the capitals; zoomed in, the smallest states too
const STATES = new Set(CAPITALS.map(([, , , iso]) => iso));
const SMALL = new Set(["AND", "MCO", "SMR", "LIE"]);

/** A country name's type size in px: 6 up to 10,000 km², 18 from 1,000,000 km², the logarithm of the area in between (europe.py). */
const typeSize = (km2: number): number => round(Math.min(18, Math.max(6, 6 + 6 * Math.log10(km2 / 10_000))), 2);

/** The same on a phone, in px of the screen: 7.5 up to 80,000 km², 10.5 from about 1,800,000 km². */
const compactSize = (km2: number): number => round(clamp(7.5 + 2.2 * Math.log10(km2 / 80_000), 7.5, 10.5), 2);

interface Land {
  id: string;
  name: string;
  abbrev: string | null;
  pop: number;
  gdp: number;
  /** km² */
  area: number;
  /** Per part, its rings (outer first) in the map's px at zoom 1, uncut. */
  parts: Ring[][];
  /** The same, cut to the map (and a little beyond): what is drawn. */
  shapes: Ring[][];
  bounds: [number, number, number, number];
  colour: string;
}

/** A river of data/rivers.json (tools/make_rivers.py). */
export interface WorldRiver {
  id: string;
  name: string;
  /** The zoom factor of the map from which the river is shown and named. */
  zoom: number;
  km: number;
  /** lon, lat */
  line: Pt[];
}

interface River {
  id: string;
  name: string;
  zoom: number;
  km: number;
  /** The river in the map's px at zoom 1: what is drawn. */
  points: Pt[];
  /** Its longest run of points on the map (3 px inside its edges), which carries the name. */
  line: Pt[];
}

/** The rivers on the map, in the data's order (europe.py: `rivers`). */
function riversOf(data: WorldRiver[]): River[] {
  const out: River[] = [];
  for (const r of data) {
    const points = r.line.map(([lon, lat]) => project(lon, lat));
    const runs: Pt[][] = [[]];
    for (const p of points) {
      if (p[0] > 3 && p[0] < W - 3 && p[1] > 3 && p[1] < H - 3) runs[runs.length - 1]!.push(p);
      else if (runs[runs.length - 1]!.length) runs.push([]);
    }
    // (the first of the longest, as Python's max)
    let line = runs[0]!;
    for (const run of runs) if (run.length > line.length) line = run;
    if (line.length >= 2) out.push({ id: `river-${r.id}`, name: r.name, zoom: r.zoom, km: r.km, points, line });
  }
  return out;
}

interface Place {
  id: string;
  name: string;
  at: Pt;
  land: string;
  capital: boolean;
  priority: number;
}

export interface View {
  k: number;
  x: number;
  y: number;
}

interface EuropeSolve extends Solve {
  view: View;
  /** The whole map, solved from no labels: its first labels. */
  fresh: boolean;
}

/** Lambert azimuthal equal-area (sphere), in px of the map at zoom 1. */
export function project(lon: number, lat: number): Pt {
  const rad = Math.PI / 180;
  const l = lon * rad;
  const p = lat * rad;
  const l0 = LON0 * rad;
  const p0 = LAT0 * rad;
  const k = Math.sqrt(2 / (1 + Math.sin(p0) * Math.sin(p) + Math.cos(p0) * Math.cos(p) * Math.cos(l - l0)));
  const x = R_EARTH * k * Math.cos(p) * Math.sin(l - l0);
  const y = -R_EARTH * k * (Math.cos(p0) * Math.sin(p) - Math.sin(p0) * Math.cos(p) * Math.cos(l - l0));
  return [(x - FRAME[0]) * SCALE, (y - FRAME[1]) * SCALE];
}

/** The countries on the map, in the data's order. */
function lands(world: WorldCountry[]): Land[] {
  const out: Land[] = [];
  const points = new Map<string, Set<string>>();
  for (const c of world) {
    let lon0 = Infinity, lon1 = -Infinity, lat0 = Infinity, lat1 = -Infinity;
    const pts = new Set<string>();
    for (const part of c.parts) {
      for (const [lon, lat] of part[0]!) {
        lon0 = Math.min(lon0, lon);
        lon1 = Math.max(lon1, lon);
        lat0 = Math.min(lat0, lat);
        lat1 = Math.max(lat1, lat);
        pts.add(`${lon.toFixed(2)},${lat.toFixed(2)}`);
      }
    }
    if (lon1 < -40 || lon0 > 65 || lat1 < 25 || lat0 > 80) continue;
    const parts = c.parts.map((part) => part.map((ring) => ring.map(([lon, lat]) => project(lon, lat))));
    const shapes = parts.map((rings) => rings.map((r) => clipRing(r, -PAD, -PAD, W + PAD, H + PAD))).filter((rings) => rings[0]!.length >= 3);
    if (!shapes.length) continue;
    const b: Land["bounds"] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const rings of shapes) {
      for (const [x, y] of rings[0]!) {
        b[0] = Math.min(b[0], x);
        b[1] = Math.min(b[1], y);
        b[2] = Math.max(b[2], x);
        b[3] = Math.max(b[3], y);
      }
    }
    points.set(c.id, pts);
    out.push({ id: c.id, name: c.name, abbrev: c.abbrev, pop: c.pop ?? 0, gdp: c.gdp ?? 0, area: c.area ?? 0, parts, shapes, bounds: b, colour: LAND_OTHER });
    (out.at(-1) as Land & { continent?: string }).continent = c.continent;
  }
  // neighbours in different colours (greedy, those with the longest outlines first)
  const shared = (a: string, b: string): boolean => {
    let n = 0;
    const pa = points.get(a)!;
    for (const p of points.get(b)!) if (pa.has(p) && ++n >= 2) return true;
    return false;
  };
  const order = out
    .filter((c) => (c as Land & { continent?: string }).continent === "Europe" || ["TUR", "CYP", "GEO"].includes(c.id))
    .sort((a, b) => points.get(b.id)!.size - points.get(a.id)!.size);
  const done: Land[] = [];
  for (const c of order) {
    const used = new Set(done.filter((d) => shared(c.id, d.id)).map((d) => d.colour));
    c.colour = PALETTE.find((p) => !used.has(p)) ?? PALETTE[0]!;
    done.push(c);
  }
  return out;
}

function graticule(): string {
  const lines: Pt[][] = [];
  for (let lon = -40; lon < 70; lon += 10) lines.push(Array.from({ length: 126 }, (_, i) => project(lon, (40 + i) / 2)));
  for (let lat = 30; lat < 90; lat += 10) lines.push(Array.from({ length: 231 }, (_, i) => project((i - 90) / 2, lat)));
  return lines.map((ln) => "M" + ln.map(([x, y]) => `${f2(x)} ${f2(y)}`).join("L")).join("");
}

export class Europe implements Example {
  readonly name = "europe";
  readonly width = W;
  readonly height = H;
  readonly title = "The countries, capitals and main rivers of Europe, labeled live by Label Anything";
  readonly hint = "Zoom in for more cities, then drag to pan; hover or tap a country or a city for more.";
  readonly render = {
    font: { family: LABEL_FAMILY, size: 9.5, weight: 400, italic: false },
    fill: CITY_TEXT,
    halo: "rgba(255,255,255,0.75)",
    haloWidth: 2.4,
    leaderStroke: "#5f5a52",
    leaderWidth: 0.7,
    decorate: (text: SVGTextElement, p: { id: string }) => {
      if (this.#rivers.has(p.id)) set(text, { fill: RIVER_TEXT });
      else if (!this.#places.has(p.id)) set(text, { fill: COUNTRY_TEXT, stroke: "none" });
    },
  };
  readonly motion = { duration: 260, appearDelay: 150, holdTime: 250, moveDelay: 200, fans: "follow" as const };

  view: View = { k: 1, x: 0, y: 0 };
  /** The phone's design, and how many px of the drawing a px of its marks and the seas' names is. */
  #compact = false;
  #unit = 1;
  #lands: Land[];
  #byId: Map<string, Land>;
  #places = new Map<string, Place>();
  #rivers = new Map<string, River>();
  #riverPaths = new Map<string, SVGPathElement>();
  #stage!: Stage;
  #map!: SVGGElement;
  #coast!: SVGGElement;
  #blur!: SVGElement;
  #seas!: SVGGElement;
  #dots!: SVGGElement;
  #dot = new Map<string, SVGCircleElement>();
  #buttons: { in?: HTMLButtonElement; out?: HTMLButtonElement; reset?: HTMLButtonElement } = {};
  #note!: HTMLDivElement;
  #noteTimer = 0;
  /** Where each label's anchor (`anchorOf`) is on the map at zoom 1, from the latest result. */
  #base = new Map<string, Pt>();
  /** The view the labels shown were placed for. */
  #solved: View | null = null;
  #glide: { from: View; to: View; t0: number } | null = null;
  #pointers = new Map<number, Pt>();
  #moved = false;

  constructor(world: WorldCountry[], rivers: WorldRiver[] = []) {
    for (const r of riversOf(rivers)) this.#rivers.set(r.id, r);
    this.#lands = lands(world);
    this.#byId = new Map(this.#lands.map((c) => [c.id, c]));
    for (const [name, lon, lat, iso] of CAPITALS) {
      this.#places.set(`capital-${iso}`, { id: `capital-${iso}`, name, at: project(lon, lat), land: iso, capital: true, priority: this.#byId.get(iso)?.pop ?? 0 });
    }
    for (const [name, lon, lat, iso, pop] of CITIES) {
      this.#places.set(`city-${name}`, { id: `city-${name}`, name, at: project(lon, lat), land: iso, capital: false, priority: pop * 1000 });
    }
  }

  fit(shown: number): boolean {
    const compact = shown < COMPACT;
    const unit = compact ? round(W / shown, 3) : 1;
    if (compact === this.#compact && unit === this.#unit) return false;
    this.#compact = compact;
    this.#unit = unit;
    if (this.#stage) {
      this.#dots.replaceChildren();
      this.#dot.clear();
      this.#glide = null;
      // (zoomed further than the other design goes: the middle of the view stays)
      const { k, x, y } = this.view;
      const to = Math.min(k, this.#maxZoom) / k;
      this.view = this.#fit({ k: k * to, x: W / 2 - (W / 2 - x) * to, y: H / 2 - (H / 2 - y) * to });
      this.#show();
    }
    return true;
  }

  /** How far a view is zoomed in, for what shows from a zoom factor on: less on a phone. */
  #level(v: View): number {
    return this.#compact ? Math.max(1, v.k / COMPACT_ZOOM) : v.k;
  }

  get #maxZoom(): number {
    return this.#compact ? MAX_ZOOM * COMPACT_ZOOM : MAX_ZOOM;
  }

  /** The radius of a place's dot, in px of the drawing. */
  #radius(p: Pick<Place, "capital">): number {
    return round((p.capital ? 2.6 : 2) * (this.#compact ? 0.8 * this.#unit : 1), 2);
  }

  /** Whether a place shows in a view: other cities zoomed in, on a phone the larger ones first. */
  #shows(p: Place, v: View): boolean {
    if (!p.capital && this.#level(v) < ZOOM_CITIES) return false;
    // (a capital counts by its country's people, another city by its own, which are fewer)
    return !this.#compact || p.priority * v.k * v.k >= (p.capital ? COMPACT_PEOPLE : COMPACT_PEOPLE / 3);
  }

  #to(v: View, [x, y]: Pt): Pt {
    return [x * v.k + v.x, y * v.k + v.y];
  }

  /** A zoomed view is a window on the map: what lies up to this far beyond it is labeled as well. */
  #overscan(v: View): number {
    return v.k > 1 ? OVERSCAN : 0;
  }

  /**
   * The countries to label in a view, each with the part that carries the name: the
   * largest on the map, whole. The view does not cut it, so that the name has its place
   * in the country wherever the view is.
   */
  #countries(v: View): { land: Land; main: Ring[] }[] {
    const out: { land: Land; main: Ring[] }[] = [];
    const m = this.#overscan(v);
    // the map's edges in the view (the whole map: the view's own)
    const [mx0, my0] = this.#to(v, [0, 0]);
    const [mx1, my1] = this.#to(v, [W, H]);
    for (const land of this.#lands) {
      if (!STATES.has(land.id) && !(SMALL.has(land.id) && this.#level(v) >= ZOOM_SMALL)) continue;
      const [x0, y0] = this.#to(v, [land.bounds[0], land.bounds[1]]);
      const [x1, y1] = this.#to(v, [land.bounds[2], land.bounds[3]]);
      // (a name on a leader can show while its country is out of reach)
      if ((x1 < 3 - m || y1 < 3 - m || x0 > W - 3 + m || y0 > H - 3 + m) && !this.#labelShows(land.id, v)) continue;
      let main: Ring[] | undefined;
      let best = 0;
      for (const part of land.parts) {
        const rings = part.map((ring) => clipRing(ring.map((p) => this.#to(v, p)), mx0 + 3, my0 + 3, mx1 - 3, my1 - 3));
        if (rings[0]!.length < 3) continue;
        const a = ringArea(rings[0]!);
        if (a > best) {
          best = a;
          main = rings.filter((r) => r.length >= 3);
        }
      }
      if (main) out.push({ land, main });
    }
    return out;
  }

  /** The seas' names in a view, as SVG markup: drawn, and read by the engine. */
  #seaMarkup(v: View): string {
    const size = this.#compact ? round(8 * this.#unit, 2) : 12.5;
    const step = this.#compact ? size * 1.15 : 15;
    const o = [`<g class="seas" fill="${SEA_TEXT}" font-size="${size}" font-style="italic" text-anchor="middle">`];
    const m = this.#overscan(v);
    for (const [lines, lon, lat, zoom] of SEAS) {
      if (this.#level(v) < zoom) continue;
      const [x, y] = this.#to(v, project(lon, lat));
      if (x < -80 - m || x > W + 80 + m || y < -40 - m || y > H + 40 + m) continue;
      lines.forEach((line, i) => o.push(`<text x="${f2(x)}" y="${f2(y + (i - (lines.length - 1) / 2) * step + 0.32 * size)}">${esc(line)}</text>`));
    }
    o.push("</g>");
    return o.join("\n");
  }

  /**
   * The countries in a view, as SVG markup for the engine: each path a region
   * (europe-map.svg's at zoom 1), up to where a window is labeled. With the countries
   * that have a path.
   */
  #landMarkup(v: View): { markup: string; drawn: Set<string> } {
    const o = ['<g class="land">'];
    const drawn = new Set<string>();
    const m = PAD + this.#overscan(v);
    for (const c of this.#lands) {
      const shapes =
        v.k === 1 && v.x === 0 && v.y === 0
          ? c.shapes
          : c.parts.map((rings) => rings.map((r) => clipRing(r.map((p) => this.#to(v, p)), -m, -m, W + m, H + m))).filter((rings) => rings[0]!.length >= 3);
      const d = shapes.map(ringsPath).join("");
      if (!d) continue;
      o.push(`<path id="${c.id}" fill-rule="evenodd" d="${d}"/>`);
      drawn.add(c.id);
    }
    o.push("</g>");
    return { markup: o.join("\n"), drawn };
  }

  problem(v: View = this.view): LabelProblem {
    const countries = this.#countries(v).sort((a, b) => b.land.pop - a.land.pop);
    const window = v.k > 1;
    const land = this.#landMarkup(v);
    // (a window has its coordinates unrounded: the same outlines in every view, so that
    // their poles stay put and the labels move with the map exactly)
    const at = (c: number): number => (window ? c : round(c, 1));
    const items: unknown[] = countries.map(({ land: c, main }) => {
      const rings = main.map((r) => r.map(([x, y]) => [at(x), at(y)]));
      return {
        id: c.id,
        // a country is its own region; in a window it says so, as the whole country's
        // pole, where the engine would look its region up, can lie beyond the view
        ...(window && land.drawn.has(c.id) ? { region: c.id } : {}),
        anchor: { type: "area", polygon: rings[0], ...(rings.length > 1 ? { holes: rings.slice(1) } : {}) },
        label: { type: "text", text: c.name.toUpperCase(), font: { size: this.#compact ? compactSize(c.area) : typeSize(c.area) } },
        // countries before cities, by population
        tier: 1,
        priority: c.pop,
        // a country's name may go out on a leader (into the sea, where the regions want it);
        // on a phone, where the sea has no room for them, it is inside or left out
        placement: this.#compact ? { fallback: "none", rotation: 0 } : { models: ["adjacent", "slider", "distant"] },
      };
    });
    // in a window, the engine labels the places up to the overscan beyond the view; those
    // farther out are passed as marks only, so that no name has to make way when they come in
    const m = 3 * this.#overscan(v);
    const [mx0, my0] = this.#to(v, [0, 0]);
    const [mx1, my1] = this.#to(v, [W, H]);
    for (const p of this.#places.values()) {
      if (!this.#shows(p, v)) continue;
      const [x, y] = this.#to(v, p.at);
      // on the map, and in the view or near it
      if (!(x > mx0 + 4 && x < mx1 - 4 && y > my0 + 4 && y < my1 - 4)) continue;
      if (!(x > 4 - m && x < W - 4 + m && y > 4 - m && y < H - 4 + m)) continue;
      items.push({
        id: p.id,
        anchor: { type: "point", x: at(x), y: at(y), mark: { shape: "circle", r: this.#radius(p) } },
        label: { type: "text", text: p.name, font: { size: p.capital ? 8 : 7.5 } },
        priority: p.priority,
      });
    }
    // the rivers: lines, each passed whole (the engine names a river on the piece in view);
    // zoomed in, those that reach the view or its surroundings
    for (const r of this.#rivers.values()) {
      // (on a phone's whole map the rivers are drawn, without names)
      if (this.#level(v) < r.zoom || (this.#compact && v.k < COMPACT_ZOOM)) continue;
      const pts = r.line.map((p) => this.#to(v, p));
      if (window && !pts.some(([x, y]) => x > -m && x < W + m && y > -m && y < H + m)) continue;
      items.push({
        id: r.id,
        anchor: { type: "line", points: pts.map(([x, y]) => [at(x), at(y)]), width: RIVER_WIDTH },
        label: { type: "text", text: r.name, font: { size: 7.5 } },
        // after the countries and the cities, the longer river first
        priority: r.km,
        // along the river or not at all
        placement: { fallback: "none" },
      });
    }
    return {
      version: "1",
      preset: "map",
      // a zoomed view is a window on the map: labels may cross its edges, where they are
      // cut, and stay inside the map (the canvas' region)
      canvas: window
        ? { width: W, height: H, overscan: OVERSCAN, region: [round(mx0, 2), round(my0, 2), round(mx1 - mx0, 2), round(my1 - my0, 2)] }
        : { width: W, height: H },
      defaults: { wrap: { max_lines: 2 } },
      // on a phone, a country's name may be a little smaller to fit, and a capital's is beside its dot
      ...(this.#compact ? { placement: { models: ["adjacent"], inner_padding: 0 }, degrade: ["wrap", "shrink:0.85", "omit"], degrade_options: { min_font_size: round(7 * this.#unit, 2) } } : {}),
      obstacles: {
        svg: {
          source: `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">\n${land.markup}\n${this.#seaMarkup(v)}\n</svg>\n`,
          // nothing in the picture is an obstacle but the seas' names (the rivers neither: names
          // cross them); the countries are the regions
          classes: [{ selector: ".seas text", class: "seas" }, { selector: "*", class: "ignore" }],
          regions: ".land path",
        },
      },
      items,
      avoid: { label: { seas: "hard" }, leader: { seas: "hard" } },
    } as unknown as LabelProblem;
  }

  mount(stage: Stage): void {
    this.#stage = stage;
    this.#map = svg("g", { class: "la-ex-map" }, stage.picture);
    svg("rect", { x: -PAD, y: -PAD, width: W + 2 * PAD, height: H + 2 * PAD, fill: SEA }, this.#map);
    svg("path", { fill: "none", stroke: "#ffffff", "stroke-opacity": 0.6, "stroke-width": 0.6, "vector-effect": "non-scaling-stroke", d: graticule() }, this.#map);
    // water lining: a soft darker band along the coasts, under the land
    const filter = svg("filter", { id: "la-ex-soft", x: "-5%", y: "-5%", width: "110%", height: "110%" }, this.#map);
    this.#blur = svg("feGaussianBlur", { stdDeviation: 2.2 }, filter);
    this.#coast = svg("g", { fill: "none", stroke: "#a7c4de", "stroke-width": 6, "stroke-linejoin": "round", filter: "url(#la-ex-soft)" }, this.#map);
    const land = svg("g", { stroke: BORDER, "stroke-width": 0.45, "stroke-linejoin": "round" }, this.#map);
    for (const c of this.#lands) {
      const d = c.shapes.map(ringsPath).join("");
      svg("path", { d }, this.#coast);
      svg("path", { d, fill: c.colour, "fill-rule": "evenodd", "vector-effect": "non-scaling-stroke" }, land);
    }
    const rivers = svg("g", { fill: "none", stroke: RIVER, "stroke-width": RIVER_WIDTH, "stroke-linecap": "round", "stroke-linejoin": "round" }, this.#map);
    for (const r of this.#rivers.values()) {
      const d = "M" + r.points.map(([x, y]) => `${f2(x)} ${f2(y)}`).join("L");
      this.#riverPaths.set(r.id, svg("path", { d, "vector-effect": "non-scaling-stroke" }, rivers));
    }
    this.#seas = svg("g", {}, stage.picture);
    this.#dots = svg("g", { fill: "#ffffff", stroke: CITY_TEXT }, stage.top);

    const zoom = html("div", "la-example__zoom", undefined, stage.frameEl);
    this.#buttons.in = button(zoom, "+", () => this.zoomBy(1.7));
    this.#buttons.in.setAttribute("aria-label", "Zoom in");
    this.#buttons.out = button(zoom, "−", () => this.zoomBy(1 / 1.7));
    this.#buttons.out.setAttribute("aria-label", "Zoom out");
    this.#buttons.reset = button(stage.facts, "Whole map", () => this.go({ k: 1, x: 0, y: 0 }, true));
    this.#note = html("div", "la-example__note", "Hold Ctrl (⌘ on a Mac) and scroll to zoom the map", stage.frameEl);
    this.#note.hidden = true;

    const el = stage.svg;
    el.addEventListener("pointerdown", (ev) => this.#down(ev));
    el.addEventListener("pointermove", (ev) => this.#move(ev));
    for (const type of ["pointerup", "pointercancel"] as const) el.addEventListener(type, (ev) => this.#up(ev));
    el.addEventListener("wheel", (ev) => this.#wheel(ev), { passive: false });
    el.addEventListener("dblclick", (ev) => {
      ev.preventDefault();
      this.zoomBy(ev.shiftKey ? 0.5 : 2, stage.toCanvas(ev));
    });
    this.#show();
  }

  /** A view within bounds: at least the whole map, and never beyond its edges. */
  #fit(v: View): View {
    const k = clamp(v.k, 1, this.#maxZoom);
    return { k, x: clamp(v.x, W - W * k, 0), y: clamp(v.y, H - H * k, 0) };
  }

  /** Zooms by a factor about a point of the drawing (default: its middle), gliding. */
  zoomBy(factor: number, about: Pt = [W / 2, H / 2]): void {
    const from = this.#glide?.to ?? this.view;
    const k = clamp(from.k * factor, 1, this.#maxZoom);
    this.go({ k, x: about[0] - ((about[0] - from.x) * k) / from.k, y: about[1] - ((about[1] - from.y) * k) / from.k });
  }

  /**
   * Glides to a view; `fresh`: its labels are placed anew there, not from those shown. The
   * view is labeled once, at the start, and not the ones on the way: which those are depends
   * on the frame rate, and the labels would with them.
   */
  go(to: View, fresh = false): void {
    to = this.#fit(to);
    this.#fresh = fresh;
    this.#stage.setHover(null);
    if (this.#stage.reduced) {
      this.#set(to, true);
      return;
    }
    this.#glide = { from: this.view, to, t0: performance.now() };
    this.#request(true);
  }

  /** Shows a view and labels it. */
  #set(v: View, rest: boolean): void {
    this.#draw(v, rest);
    this.#request(rest);
  }

  #draw(v: View, still: boolean): void {
    this.view = this.#fit(v);
    this.#soft(still);
    this.#show();
  }

  /** The view to label: the one the map glides to, else the one shown. */
  get #next(): View {
    return this.#glide?.to ?? this.view;
  }

  #request(rest: boolean): void {
    // "Whole map" asks for the labels of the first view: solved afresh. Zoomed out to the
    // whole map, the names shown stay like after any zoom
    this.#stage.request(rest, rest && this.#fresh && this.#whole(this.#next));
    this.#stage.kick();
  }

  #whole(v: View): boolean {
    return v.k === 1 && v.x === 0 && v.y === 0;
  }
  /** "Whole map" was asked for: the view glides there, and its labels are placed anew. */
  #fresh = false;
  /** The labels shown are those of the first view (the whole map, placed afresh). */
  #first = true;

  /**
   * The band along the coasts is blurred while the map is still: blurring it anew for
   * every frame of a pan would halve the frame rate, so a moving map has it plain and lighter.
   */
  #soft(still: boolean): void {
    set(this.#coast, { filter: still ? "url(#la-ex-soft)" : undefined, "stroke-opacity": still ? undefined : 0.45 });
  }

  /** Draws the map and the seas' names at the view. */
  #show(): void {
    const { k, x, y } = this.view;
    set(this.#map, { transform: `translate(${f2(x)} ${f2(y)}) scale(${round(k, 4)})` });
    set(this.#coast, { "stroke-width": round(6 / k, 3) });
    set(this.#blur, { stdDeviation: round(2.2 / k, 3) });
    this.#seas.innerHTML = this.#seaMarkup(this.view);
    for (const [id, path] of this.#riverPaths) set(path, { display: this.#level(this.view) >= this.#rivers.get(id)!.zoom ? undefined : "none" });
    // (the whole map with other labels than its first ones: "Whole map" brings those back)
    if (this.#buttons.reset) this.#buttons.reset.disabled = this.#whole(this.view) && this.#first;
    if (this.#buttons.out) this.#buttons.out.disabled = k <= 1;
    if (this.#buttons.in) this.#buttons.in.disabled = k >= this.#maxZoom;
    this.#stage.svg.classList.toggle("is-zoomed", k > 1);
  }

  #down(ev: PointerEvent): void {
    if (ev.pointerType === "mouse" && ev.button !== 0) return;
    this.#pointers.set(ev.pointerId, [ev.clientX, ev.clientY]);
    this.#moved = false;
    // a touch pans a zoomed map; the whole map lets the page scroll
    if (ev.pointerType !== "touch" || this.view.k > 1 || this.#pointers.size > 1) this.#stage.svg.setPointerCapture(ev.pointerId);
  }

  #move(ev: PointerEvent): void {
    const last = this.#pointers.get(ev.pointerId);
    if (!last) return;
    const stage = this.#stage;
    const now: Pt = [ev.clientX, ev.clientY];
    const scale = W / stage.svg.getBoundingClientRect().width; // drawing px per screen px
    if (this.#pointers.size === 1) {
      const dx = (now[0] - last[0]) * scale;
      const dy = (now[1] - last[1]) * scale;
      if (!this.#moved && Math.hypot(now[0] - last[0], now[1] - last[1]) < 3) return;
      if (this.view.k > 1) {
        this.#begin();
        this.#set({ k: this.view.k, x: this.view.x + dx, y: this.view.y + dy }, false);
      }
    } else if (this.#pointers.size === 2) {
      // a pinch: the two fingers stay on the same places of the map
      const other = [...this.#pointers].find(([id]) => id !== ev.pointerId)![1];
      const d0 = Math.hypot(last[0] - other[0], last[1] - other[1]);
      const d1 = Math.hypot(now[0] - other[0], now[1] - other[1]);
      if (d0 > 0 && d1 > 0) {
        this.#begin();
        const mid0 = stage.toCanvas({ clientX: (last[0] + other[0]) / 2, clientY: (last[1] + other[1]) / 2 });
        const mid1 = stage.toCanvas({ clientX: (now[0] + other[0]) / 2, clientY: (now[1] + other[1]) / 2 });
        const k = clamp((this.view.k * d1) / d0, 1, this.#maxZoom);
        this.#set({ k, x: mid1[0] - ((mid0[0] - this.view.x) * k) / this.view.k, y: mid1[1] - ((mid0[1] - this.view.y) * k) / this.view.k }, false);
      }
    }
    this.#pointers.set(ev.pointerId, now);
  }

  #begin(): void {
    if (this.#moved) return;
    this.#moved = true;
    this.#glide = null;
    this.#fresh = false;
    this.#stage.gesture = true;
    this.#stage.setHover(null);
    this.#stage.svg.classList.add("is-panning");
  }

  #up(ev: PointerEvent): void {
    if (!this.#pointers.delete(ev.pointerId)) return;
    if (this.#pointers.size || !this.#moved) return;
    this.#moved = false;
    this.#stage.gesture = false;
    this.#stage.svg.classList.remove("is-panning");
    this.#soft(true);
    this.#stage.request(true);
  }

  #wheel(ev: WheelEvent): void {
    if (!ev.ctrlKey && !ev.metaKey) {
      // the page scrolls; say how to zoom instead
      this.#note.hidden = false;
      clearTimeout(this.#noteTimer);
      this.#noteTimer = window.setTimeout(() => (this.#note.hidden = true), 1600);
      return;
    }
    ev.preventDefault();
    this.#note.hidden = true;
    this.#glide = null;
    this.#fresh = false;
    const about = this.#stage.toCanvas(ev);
    // a pinch on a trackpad comes as small steps, a wheel's notch as a large one: at most √2 each
    const factor = 2 ** clamp(-ev.deltaY * (ev.deltaMode === 1 ? 0.3 : ev.deltaMode ? 1 : 0.01), -0.5, 0.5);
    const k = clamp(this.view.k * factor, 1, this.#maxZoom);
    this.#stage.setHover(null);
    this.#set({ k, x: about[0] - ((about[0] - this.view.x) * k) / this.view.k, y: about[1] - ((about[1] - this.view.y) * k) / this.view.k }, false);
    // the last notch of the wheel: solve at rest
    clearTimeout(this.#wheelTimer);
    this.#wheelTimer = window.setTimeout(() => {
      this.#soft(true);
      this.#stage.request(true);
    }, 250);
  }
  #wheelTimer = 0;

  frame(now: number): boolean {
    if (!this.#glide) return false;
    const { from, to, t0 } = this.#glide;
    const t = Math.min(1, (now - t0) / 350);
    const e = easeInOut(t);
    // the zoom factor grows evenly on a log scale; the map's point at the middle moves evenly
    const k = from.k * (to.k / from.k) ** e;
    const mid = (v: View): Pt => [(W / 2 - v.x) / v.k, (H / 2 - v.y) / v.k];
    const [a, b] = [mid(from), mid(to)];
    const m: Pt = [a[0] + (b[0] - a[0]) * e, a[1] + (b[1] - a[1]) * e];
    if (t >= 1) this.#glide = null;
    this.#draw(t >= 1 ? to : { k, x: W / 2 - m[0] * k, y: H / 2 - m[1] * k }, t >= 1);
    return t < 1;
  }

  /** Where an item's anchor is on the map at zoom 1 when no result has said: its dot, its country's middle. */
  #home(id: string): Pt {
    const p = this.#places.get(id);
    if (p) return p.at;
    const r = this.#rivers.get(id);
    if (r) return r.line[r.line.length >> 1]!;
    const b = this.#byId.get(id)?.bounds;
    return b ? [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2] : [0, 0];
  }

  solve(rest: boolean): EuropeSolve {
    const view = this.#next;
    const problem = this.problem(view);
    const anchors = new Map<string, Pt>();
    for (const it of problem.items) {
      const id = it.id as string;
      anchors.set(id, this.#to(view, this.#base.get(id) ?? this.#home(id)));
    }
    // the map as it was when its names were placed, panned: they all stay. Zoomed: those
    // that sit at their item stay, a city's name beside its dot and a country's inside
    // it, at its place on the map, unless a more important name has no other place; a
    // name out on a leader is free to take a better place, as the room has changed
    const solved = this.#solved;
    const pin: Pin | undefined = solved === null ? undefined : solved.k === view.k ? true : "yield";
    // (the first solve, and the one "Whole map" asked for, start from no labels)
    const fresh = this.#whole(view) && (solved === null || (rest && this.#fresh));
    if (fresh) this.#fresh = false;
    return { problem, anchors, view, pin, fresh };
  }

  /**
   * The point of the map a label goes with. A name inside its country has its own middle:
   * it stays at that place of the map when the map is zoomed. Any other label goes with
   * its item's anchor: a city's name with its dot, a country's name beside the country or
   * out on a leader with the country's middle.
   */
  anchorOf(p: Placement): readonly number[] | undefined {
    return p.placed && p.model === "internal" && !this.#places.has(p.id) ? [p.box.x + p.box.w / 2, p.box.y + p.box.h / 2] : p.anchor;
  }

  /** The caption counts the names in view: more cities and rivers come as the map is zoomed. */
  #describe(result: LabelResult): void {
    const n = { country: 0, capital: 0, city: 0, river: 0 };
    for (const { id, placed, box: b } of result.placements) {
      if (!placed || !b || b.x >= W || b.y >= H || b.x + b.w <= 0 || b.y + b.h <= 0) continue;
      const kind = /^(capital|city|river)-/.exec(id)?.[1] as "capital" | "city" | "river" | undefined;
      n[kind ?? "country"]++;
    }
    const count = (k: number, one: string, many: string) => (k ? [`${k} ${k === 1 ? one : many}`] : []);
    const parts = [...count(n.country, "country", "countries"), ...count(n.capital, "capital", "capitals"), ...count(n.city, "other city", "other cities"), ...count(n.river, "river", "rivers")];
    const list = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : (parts[0] ?? "nothing");
    this.#stage.caption.textContent = `${this.#whole(this.#solved!) ? "Europe" : "A part of Europe"} with ${list} named (borders and rivers: Natural Earth).`;
  }

  solved(result: LabelResult, solve: Solve): void {
    const v = (solve as EuropeSolve).view;
    this.#solved = v;
    this.#describe(result);
    this.#first = this.#whole(v) && ((solve as EuropeSolve).fresh || this.#first);
    if (this.#buttons.reset) this.#buttons.reset.disabled = this.#whole(this.view) && this.#first;
    for (const p of result.placements) {
      const a = this.anchorOf(p);
      if (a) this.#base.set(p.id, [(a[0]! - v.x) / v.k, (a[1]! - v.y) / v.k]);
      if (p.placed && a) this.#labels.set(p.id, [p.box.x - a[0]!, p.box.y - a[1]!, p.box.w, p.box.h]);
      else this.#labels.delete(p.id);
    }
  }

  /** Where each item's label is from its anchor, as of the latest result: x, y, width, height in px. */
  #labels = new Map<string, [number, number, number, number]>();

  /** Whether the label an item has shows in a view (some of it). */
  #labelShows(id: string, v: View): boolean {
    const l = this.#labels.get(id);
    const base = this.#base.get(id);
    if (!l || !base) return false;
    const [x, y] = this.#to(v, base);
    return x + l[0] < W && y + l[1] < H && x + l[0] + l[2] > 0 && y + l[1] + l[3] > 0;
  }

  anchors(): Map<string, Pt> {
    const out = new Map<string, Pt>();
    for (const [id, p] of this.#base) out.set(id, this.#to(this.view, p));
    return out;
  }

  /**
   * Every capital's dot shows (on a phone, those with a name); a city's while its name does,
   * and that of a country too small to see (`dot`; Malta has Valletta's).
   */
  drawn(frame: MotionFrame): void {
    const seen = new Set<string>();
    for (const p of frame.result.placements) {
      const small = p.placed && p.dot && !this.#places.has(`capital-${p.id}`) ? this.#base.get(p.id) : undefined;
      const place = this.#places.get(p.id) ?? (small && { at: small, capital: false });
      if (!place || (!p.placed && (this.#compact || !place.capital))) continue;
      seen.add(p.id);
      let dot = this.#dot.get(p.id);
      if (!dot) {
        dot = svg("circle", { r: this.#radius(place), "stroke-width": round((place.capital ? 1.2 : 1) * (this.#compact ? 0.8 * this.#unit : 1), 2) }, this.#dots);
        this.#dot.set(p.id, dot);
      }
      const [x, y] = this.#to(this.view, place.at);
      set(dot, { cx: f2(x), cy: f2(y), opacity: round(frame.opacity.get(p.id) ?? 1, 3) });
    }
    for (const [id, dot] of this.#dot) {
      if (seen.has(id)) continue;
      dot.remove();
      this.#dot.delete(id);
    }
  }

  hit(x: number, y: number): string | null {
    for (const id of this.#dot.keys()) {
      const [px, py] = this.#to(this.view, this.#places.get(id)?.at ?? this.#base.get(id)!);
      if (Math.hypot(x - px, y - py) <= 6 * this.#unit) return id;
    }
    const bx = (x - this.view.x) / this.view.k;
    const by = (y - this.view.y) / this.view.k;
    for (const c of this.#lands) {
      if (bx < c.bounds[0] || by < c.bounds[1] || bx > c.bounds[2] || by > c.bounds[3]) continue;
      for (const rings of c.shapes) {
        if (inRing(rings[0]!, bx, by) && !rings.slice(1).some((h) => h.length >= 3 && inRing(h, bx, by))) return c.id;
      }
    }
    return null;
  }

  info(id: string): Info | null {
    const place = this.#places.get(id);
    if (place) {
      const land = this.#byId.get(place.land);
      return { title: place.name, subtitle: land ? `${place.capital ? "Capital of" : "City in"} ${land.name}` : undefined };
    }
    const c = this.#byId.get(id);
    if (!c) return null;
    const capital = this.#places.get(`capital-${id}`)?.name;
    const rows: [string, string][] = [];
    if (capital) rows.push(["Capital", capital]);
    if (c.pop > 0) rows.push(["Population", compact(c.pop)]);
    if (c.gdp > 0) rows.push(["GDP", `US$${compact(c.gdp * 1e6)}`]);
    if (c.gdp > 0 && c.pop > 0) rows.push(["GDP per person", `US$${compact((c.gdp * 1e6) / c.pop)}`]);
    return { title: c.name, rows };
  }

  highlight(id: string | null): void {
    const layer = this.#stage.hover;
    layer.replaceChildren();
    if (id === null) return;
    const place = this.#places.get(id);
    if (place) {
      const [x, y] = this.#to(this.view, place.at);
      svg("circle", { cx: f2(x), cy: f2(y), r: 5.5 * this.#unit, fill: "none", stroke: CITY_TEXT, "stroke-width": 1.5 * this.#unit }, layer);
      return;
    }
    const c = this.#byId.get(id);
    if (!c) return;
    const { k, x, y } = this.view;
    svg("path", {
      d: c.shapes.map(ringsPath).join(""),
      transform: `translate(${f2(x)} ${f2(y)}) scale(${round(k, 4)})`,
      fill: "#ffffff",
      "fill-opacity": 0.3,
      "fill-rule": "evenodd",
      stroke: "#4a4033",
      "stroke-width": 1.4,
      "stroke-linejoin": "round",
      "vector-effect": "non-scaling-stroke",
    }, layer);
  }
}
