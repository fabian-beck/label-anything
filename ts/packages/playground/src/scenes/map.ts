/**
 * A world map (Natural Earth countries, Equal Earth projection) with a label per country:
 * inside its area where it fits, else next to it or with a leader, abbreviated (an option) when space
 * is short, larger for the more important ones. The countries are the regions of the map (spec
 * §4.8): a name lies on its own country or at sea, not on a neighbour. Pan and zoom: every move is solved again,
 * warm-started, so labels stay put and the label set nests as space opens. The view is a
 * window on the map (`canvas.overscan`): a country is passed whole, with what lies a
 * little beyond the view, so a label at the border keeps its place on the map and is cut
 * there. Optional flights cross the map as moving labeled points.
 */
import { geoEqualEarth, geoGraticule10, geoInterpolate, geoPath, type GeoProjection } from "d3-geo";
import type { LabelResult } from "@label-anything/core";
import type { Pin } from "@label-anything/extras";
import type { Control } from "../controls.js";
import { inRing, ringArea, rng, round2, type Obj } from "../util.js";
import { levelOf } from "../levels.js";
import { OVERSCAN, PanZoom, type Snapshot } from "./panzoom.js";
import type { Anchors, DrawState, Item, PointerInfo, Scene, SceneHost } from "./scene.js";

type P = [number, number];
/** A box: left, top, right, bottom. */
type Box = [number, number, number, number];
type Placement = LabelResult["placements"][number];

interface Country {
  id: string;
  name: string;
  abbrev: string | null;
  continent: string;
  pop: number;
  gdp: number;
  area: number;
  rank: number;
  label: P;
  /** Projected rings (base projection), per part: outer ring then holes. */
  shapes: P[][][];
  /** The same as a path, from the first time it is drawn. */
  path?: Path2D;
  /** The part the label is for (the largest), and its bounds. */
  main: P[][];
  bounds: Box;
  labelXY: P;
}

interface Flight {
  id: string;
  code: string;
  from: P;
  to: P;
  t: number;
  speed: number;
  interp: (t: number) => P;
}

/** The type size of the countries' names (px), and the classes of the most important ones. */
const TYPE = {
  size: 11.5,
  classes: [{ share: 0.04, scale: 1.6, weight: 700 }, { share: 0.2, scale: 1.25, weight: 400 }],
  distance: "5em",
  leader: "6em",
};
/** The same on a phone, where the whole world is as wide as a few names. */
const SMALL_TYPE: typeof TYPE = {
  size: 9,
  classes: [{ share: 0.04, scale: 1.15, weight: 700 }],
  distance: "3em",
  leader: "4em",
};
/** Narrower than this (px), a view is a phone's: it has the small type, and half as many names. */
const SMALL_VIEW = 600;

/** The radius of the dot at a country too small to see (px). */
const DOT = 2;

const AIRLINES = ["LH", "AF", "BA", "KL", "UA", "DL", "AA", "QF", "SQ", "EK", "NH", "TK", "QR", "LX", "IB", "AZ", "CX", "AC", "ET", "LA"];

export class MapScene implements Scene {
  readonly id = "map";
  readonly title = "World map";
  readonly hint = "Drag to pan, scroll or pinch to zoom. The labels keep their places, and new ones fill the space.";
  readonly about =
    "The name of a country goes inside it where it fits, else beside it or on a leader. More important countries have larger names, and zooming in names more of them. As the map moves, the labels are pinned (warm_start.pin): panning only adds labels, and zooming moves few. A label at the border keeps its place and is cut there (canvas.overscan).";
  readonly credits = 'Map data: <a href="https://www.naturalearthdata.com/">Made with Natural Earth</a> (public domain).';
  readonly classes: readonly string[] = [];
  readonly cursor = "grab" as const;
  // the controls drawn over the map are no obstacles: like the border of the view, they
  // would push the labels around as the map moves under them
  readonly view = { budgetMoving: 20, maxRate: 20, avoidHud: false };
  readonly controls: Control[] = [
    {
      key: "importance", label: "Importance", kind: "segmented",
      options: [
        { value: "pop", label: "population" },
        { value: "gdp", label: "GDP" },
        { value: "area", label: "area" },
        { value: "rank", label: "map rank", title: "Natural Earth's label rank" },
      ],
    },
    {
      key: "named", label: "Countries with a name", kind: "segmented",
      options: [{ value: 20, label: "20" }, { value: 40, label: "40" }, { value: 80, label: "80" }, { value: 240, label: "all" }],
      hint: "On the whole map (half as many on a phone); twice as many when zoomed in twofold. Others are named where the name fits inside",
    },
    { key: "abbrev", label: "Abbreviations", kind: "toggle", hint: "Such as Ger. and Zimb., where the full name does not fit" },
    {
      key: "window", label: "Labels cut at the border", kind: "toggle",
      hint: "Off: every label stays inside the view, so labels at the border move with it",
    },
    {
      key: "flights", label: "Flights", kind: "segmented",
      options: [{ value: 0, label: "none" }, { value: 25, label: "25" }, { value: 60, label: "60" }, { value: 120, label: "120" }],
      hint: "Labeled points that move over the map",
    },
    { key: "flightsFirst", label: "Flights before countries", kind: "toggle", hint: "Flights are labeled first", when: (g) => Number(g("param.flights")) > 0 },
  ];
  readonly params: Obj = { importance: "pop", named: 40, abbrev: false, window: true, flights: 0, flightsFirst: false };
  playing = false;

  #countries: Country[] = [];
  #flights: Flight[] = [];
  #proj: GeoProjection = geoEqualEarth();
  #sphere: P[][] = [];
  #graticule: P[][] = [];
  /** Both as paths, from the first time they are drawn. */
  #globe: { sphere: Path2D; graticule: Path2D } | null = null;
  readonly #v = new PanZoom(40, () => this.#host.moved());
  #host!: SceneHost;
  /** Simplified outlines of the countries' label parts, by country and zoom band. */
  #simple = new Map<string, P[][]>();
  /** Those of all their parts, by zoom band: the regions of the map, the largest country first. */
  #lands = new Map<number, { id: string; rings: { ring: P[]; bounds: Box }[] }[]>();
  #raw: { countries: (Omit<Country, "shapes" | "main" | "bounds" | "labelXY"> & { parts: P[][][] })[] } | null = null;

  get animated(): boolean {
    return Number(this.params.flights) > 0;
  }

  async load(host: SceneHost): Promise<void> {
    this.#host = host;
    if (!this.#raw) this.#raw = await (await fetch(host.asset("world.json"))).json();
  }

  resize(w: number, h: number): void {
    this.#v.resize(w, h, this.#v.center());
    this.#project();
    if (!this.#flights.length) this.#spawnFlights();
  }

  /** Projects every outline once, for the current size (d3 cuts them at the antimeridian). */
  #project(): void {
    const pad = 12;
    this.#proj = geoEqualEarth().fitExtent([[pad, pad + 40], [this.#v.w - pad, this.#v.h - pad - 40]], { type: "Sphere" });
    const rings = (geom: unknown): P[][] => {
      const out: P[][] = [];
      let cur: P[] = [];
      const ctx = {
        moveTo: (x: number, y: number) => { cur = [[x, y]]; out.push(cur); },
        lineTo: (x: number, y: number) => { cur.push([x, y]); },
        closePath: () => undefined,
        arc: () => undefined,
        beginPath: () => undefined,
      };
      geoPath(this.#proj, ctx as unknown as CanvasRenderingContext2D)(geom as never);
      return out;
    };
    this.#sphere = rings({ type: "Sphere" });
    this.#graticule = rings(geoGraticule10());
    this.#globe = null;
    this.#countries = (this.#raw?.countries ?? []).map((c) => {
      // world.json keeps its rings open, GeoJSON closes them: d3 drops a ring's last point
      // as the repeat of its first, and a small island whose turn that flips would be read
      // as the whole globe but the island, and drawn over every country
      const shapes = c.parts.map((part) => rings({ type: "Polygon", coordinates: part.map((r) => [...r, r[0]!]) }));
      // the label's part: the largest projected outer ring (d3 may cut one part into several)
      let main: P[][] = shapes[0] ?? [];
      let best = -1;
      for (const s of shapes) {
        for (let i = 0; i < s.length; i++) {
          const a = Math.abs(ringArea(s[i]!));
          if (a > best && i === 0) [best, main] = [a, s];
        }
      }
      const lp = this.#proj(c.label) ?? main[0]?.[0] ?? [0, 0];
      return {
        ...c,
        shapes,
        main,
        bounds: boundsOf(shapes.flat(2)),
        labelXY: [lp[0], lp[1]],
      } as Country;
    });
    this.#spots.clear();
    this.#dots.clear();
    this.#labels.clear();
    this.#simple.clear();
    this.#lands.clear();
    this.#rankedBy = "";
  }

  setParam(key: string, value: unknown): void {
    this.params[key] = value;
    if (key === "flights") {
      this.#spawnFlights();
      this.playing = this.animated;
    }
  }

  reset(): void {
    this.#v.home();
    this.#spawnFlights();
    this.#host?.invalidate();
  }

  #spawnFlights(): void {
    const n = Number(this.params.flights);
    const r = rng(42);
    const big = this.#countries.filter((c) => c.pop > 5e6);
    const pick = (): P => {
      const c = big[Math.floor(r() * big.length)];
      return c ? [c.label[0], c.label[1]] : [0, 0];
    };
    this.#flights = Array.from({ length: n }, (_, i) => {
      const from = pick();
      let to = pick();
      for (let k = 0; k < 5 && Math.hypot(to[0] - from[0], to[1] - from[1]) < 25; k++) to = pick();
      const code = `${AIRLINES[Math.floor(r() * AIRLINES.length)]} ${100 + Math.floor(r() * 899)}`;
      return { id: `f${i}`, code, from, to, t: r(), speed: 0, interp: geoInterpolate(from, to) as (t: number) => P };
    });
    for (const f of this.#flights) f.speed = this.#speedOf(f);
    if (n === 0) this.playing = false;
  }

  /** Progress per ms: about 900 km/h, 40 000 times faster than real time. */
  #speedOf(f: Flight): number {
    const d = angularDistance(f.from, f.to) * 6371;
    return (900 / 3.6e6) * 40000 / Math.max(d, 300);
  }

  // --- view ----------------------------------------------------------------------------

  zoom(x: number, y: number, factor: number, from?: P): boolean {
    return this.#v.zoom(x, y, factor, from);
  }

  viewButtons() {
    return this.#v.buttons("World", "The whole world");
  }

  pointerDown(p: PointerInfo): boolean {
    return this.#v.pointerDown(p);
  }

  pointerMove(p: PointerInfo): void {
    this.#v.pointerMove(p);
  }

  pointerUp(): void {
    this.#v.pointerUp();
  }

  // --- problem ---------------------------------------------------------------------------

  /** The view is a window on the map: what lies up to `OVERSCAN` px beyond it is labeled as well. */
  get #window(): boolean {
    return this.params.window !== false;
  }

  get #small(): boolean {
    return this.#v.w < SMALL_VIEW;
  }

  get #type(): typeof TYPE {
    return this.#small ? SMALL_TYPE : TYPE;
  }

  options() {
    return {
      preset: "map" as const,
      ...(this.#window ? { canvas: this.#v.canvas() } : {}),
      placement: { models: ["internal", "adjacent", "slider", "distant"] as ("internal" | "adjacent" | "slider" | "distant")[], position_order: "cartographic" as const, max_distance: this.#type.distance },
      leaders: { style: "straight" as const, max_length: this.#type.leader },
      defaults: { font: { size: this.#type.size } },
    };
  }

  #score(c: Country): number {
    const imp = this.params.importance as string;
    return imp === "gdp" ? c.gdp : imp === "area" ? c.area : imp === "rank" ? 20 - c.rank + Math.log10(c.pop + 1) / 20 : c.pop;
  }

  /**
   * By the importance of the countries on the whole map, not in the view: the type size of the
   * most important ones (`priority.font_classes` would rank the items of each problem, and the
   * names would change their size as countries come into view), and the scale from which on a
   * country is named, by its rank or as its name fits well inside it.
   */
  #rankAll(): void {
    const key = String(this.params.importance);
    if (this.#rankedBy === key) return;
    this.#rankedBy = key;
    this.#fonts.clear();
    const { size, classes } = this.#type;
    const ranked = [...this.#countries].sort((a, b) => this.#score(b) - this.#score(a));
    ranked.forEach((c, i) => {
      const cls = classes.find((k) => i < Math.ceil(k.share * ranked.length));
      if (cls) this.#fonts.set(c.id, { size: round2(size * cls.scale), weight: cls.weight });
      const [w, h] = [0.55 * size * (cls?.scale ?? 1) * c.name.length, 1.3 * size * (cls?.scale ?? 1)];
      const xs = (c.main[0] ?? []).map((p) => p[0]);
      const fits = Math.max((1.2 * w) / (Math.max(...xs) - Math.min(...xs)), Math.sqrt((3 * w * h) / Math.abs(ringArea(c.main[0] ?? []))));
      this.#from.set(c.id, { rank: i, fits });
    });
  }
  #rankedBy = "";
  #fonts = new Map<string, { size: number; weight: number }>();
  #from = new Map<string, { rank: number; fits: number }>();

  /** Whether a country may have a label at the zoom level of the view. */
  #named(c: Country): boolean {
    const k = this.#v.levelScale;
    const from = this.#from.get(c.id)!;
    return from.rank < Number(this.params.named) * (this.#small ? 0.5 : 1) * k || from.fits <= k;
  }

  items(): Item[] {
    const flightsFirst = this.params.flightsFirst === true;
    this.#rankAll();
    const win = this.#window;
    // a window: what lies a little beyond the view is part of the problem, and points
    // farther out are passed as well: the engine takes them as marks only, so that the
    // labels in the overscan keep off them before they come in
    const margin = win ? OVERSCAN : 0;
    const marks = 3 * margin;
    const at = (v: number): number => (win ? v : round2(v));
    const out: Item[] = [];
    for (const c of this.#countries) {
      if (!this.#v.shows(c.bounds, marks) || !c.main.length || !this.#named(c)) continue;
      const [outer, ...inner] = this.#simplified(c);
      // a window gets the whole outline: the label has its place in the country, wherever
      // the view is. Otherwise only the part in view counts, and the label goes there
      // (and unrounded: the same outline in every view, so that its pole stays put)
      const view: Box = [-2, -2, this.#v.w + 2, this.#v.h + 2];
      const part = (r: P[]): P[] => {
        const screen = r.map((p) => this.#v.toScreen(p));
        return win ? screen : clipRing(screen, view).map(roundP);
      };
      const ring = part(outer!);
      let anchor: Record<string, unknown>;
      if (!isPixel(c, this.#v.k)) {
        if (ring.length < 3) continue;
        // (a name beside a small country can show while the country is out of reach)
        if (!this.#v.shows(c.bounds, margin) && !this.#labelShows(c.id)) continue;
        anchor = { type: "area", polygon: ring };
        const holes = inner.map(part).filter((h) => h.length >= 3);
        if (holes.length) anchor.holes = holes;
      } else {
        // a point at its label point
        const s = this.#v.toScreen(c.labelXY);
        if (!this.#v.inView(s, marks)) continue;
        anchor = { type: "point", x: at(s[0]), y: at(s[1]), mark: { shape: "circle", r: DOT } };
      }
      const label: Record<string, unknown> = { type: "text", text: c.name };
      if (this.params.abbrev && c.abbrev) label.alternatives = [c.abbrev];
      const font = this.#fonts.get(c.id);
      if (font) label.font = font;
      // (its region by name: the pole, where the engine would look it up, can lie beyond the view)
      out.push({ id: c.id, region: c.id, anchor, label, priority: this.#score(c), tier: flightsFirst ? 0 : 1 } as unknown as Item);
    }
    for (const f of this.#flights) {
      const s = this.#flightXY(f);
      if (!s || !this.#v.inView(s, marks)) continue;
      out.push({
        id: f.id,
        anchor: { type: "point", x: at(s[0]), y: at(s[1]), mark: { shape: "circle", r: 3.5 } },
        label: { type: "text", text: f.code, font: { size: 10 } },
        tier: flightsFirst ? 1 : 0,
        priority: 0,
      } as Item);
    }
    return out;
  }

  /**
   * The countries as the regions of the map, all of them, with a name or without, as far as
   * the view is labeled. A country within another one is on top of it.
   */
  obstacles() {
    const m = (this.#window ? OVERSCAN : 0) + 4;
    const view: Box = [-m, -m, this.#v.w + m, this.#v.h + m];
    const vector: { region: string; polygons: P[][] }[] = [];
    for (const { id, rings } of this.#outlines()) {
      const polygons = rings
        .filter((r) => this.#v.shows(r.bounds, m))
        .map((r) => clipRing(r.ring.map((p) => this.#v.toScreen(p)), view).map(roundP))
        .filter((r) => r.length >= 3);
      if (polygons.length) vector.push({ region: id, polygons });
    }
    return { vector };
  }

  #outlines() {
    const band = levelOf(this.#v.k);
    let lands = this.#lands.get(band);
    if (!lands) {
      const tol = 0.8 / 2 ** (band / 2);
      lands = this.#countries
        .map((c) => {
          // (a part's outer rings, of which d3 may have made several: its holes are other countries)
          const rings = c.shapes.flatMap((s) => s.filter((r) => ringArea(r) * ringArea(s[0]!) > 0));
          return { id: c.id, size: rings.reduce((a, r) => a + Math.abs(ringArea(r)), 0), rings: rings.map((r) => ({ ring: simplifyRing(r, tol), bounds: boundsOf(r) })) };
        })
        .sort((a, b) => b.size - a.size);
      this.#lands.set(band, lands);
    }
    return lands;
  }

  /**
   * The label part of a country, simplified for the zoom: by 0.8 px at the smallest zoom of
   * its band (bands of a factor √2). Within a band the outline stays the same, only moved
   * and scaled, so that panning and zooming do not change the area, and its label, by
   * itself.
   */
  #simplified(c: Country): P[][] {
    const band = levelOf(this.#v.k);
    const key = `${c.id}:${band}`;
    let rings = this.#simple.get(key);
    if (!rings) {
      const tol = 0.8 / 2 ** (band / 2);
      rings = c.main.map((r) => simplifyRing(r, tol));
      this.#simple.set(key, rings);
    }
    return rings;
  }

  snapshot(): Snapshot {
    return this.#v.snapshot();
  }

  /** (A name inside its country has its place on the map, a name beside it goes with its middle: `anchorOf`.) */
  pinSince(at: unknown): Pin | undefined {
    return this.#window ? this.#v.pinSince(at as Snapshot, this.map !== undefined) : undefined;
  }

  /**
   * The point of the map a label goes with. A name inside its country has its own middle:
   * it stays at that place of the map when the map is zoomed. Any other label goes with
   * its item's anchor: a name beside a country's middle or out on a leader with that middle,
   * a flight's with the flight, wherever that is now.
   */
  anchorOf(p: Placement): readonly number[] | undefined {
    if (p.id.startsWith("f")) return undefined;
    return p.placed && p.model === "internal" ? [p.box.x + p.box.w / 2, p.box.y + p.box.h / 2] : p.anchor;
  }

  /** Whether a name outside its country has room around the country's middle by now. */
  outgrown(p: Placement, at: unknown): boolean {
    if (!p.placed || !p.box || !p.anchor || p.dot || p.model === "internal" || p.id.startsWith("f")) return false;
    const c = this.#countries.find((q) => q.id === p.id);
    const v = at as Snapshot;
    if (!c?.main.length || isPixel(c, v.k)) return false;
    // (the box on the map, at the scale of now, with a little room around)
    const [w, h] = [(p.box.w / 2 + 2) / this.#v.k, (p.box.h / 2 + 2) / this.#v.k];
    const [x, y] = [(p.anchor[0]! - v.x) / v.k, (p.anchor[1]! - v.y) / v.k];
    const land = c.main.map((r) => Math.abs(ringArea(clipRing(r, [x - w, y - h, x + w, y + h]))));
    return 2 * land[0]! - land.reduce((a, b) => a + b, 0) > 0.999 * 4 * w * h;
  }

  /** (The label moves with the map, not with its country's pole of the moment.) */
  anchorNow(p: Placement, at: unknown): P | undefined {
    const f = p.id.startsWith("f") ? this.#flights.find((q) => q.id === p.id) : undefined;
    if (f) return this.#flightXY(f) ?? undefined;
    const a = this.anchorOf(p);
    return a && this.#v.follow(a, at as Snapshot);
  }

  /** (With flights over it, the map is labeled all the time, at every scale.) */
  get map(): PanZoom | undefined {
    return this.#window && !this.animated ? this.#v : undefined;
  }

  /**
   * Remember where each country's label has its own anchor, and where the label is from it
   * (`anchorOf`), so labels follow that while the map moves. And which countries are too small
   * to see: a dot stands for them (the engine says for which areas).
   */
  onResult(result: LabelResult, at: unknown): void {
    const v = at as Snapshot;
    const onMap = (a: readonly number[]): P => [(a[0]! - v.x) / v.k, (a[1]! - v.y) / v.k];
    this.#dots.clear();
    const byId = new Map(this.#countries.map((c) => [c.id, c]));
    for (const p of result.placements) {
      if (p.id.startsWith("f")) continue;
      if (p.placed && p.anchor && p.model !== "internal") {
        const c = byId.get(p.id);
        if (p.dot || (c && isPixel(c, v.k))) this.#dots.set(p.id, onMap(p.anchor));
      }
      const a = this.anchorOf(p);
      if (a) this.#spots.set(p.id, onMap(a));
      if (p.placed && a) this.#labels.set(p.id, [p.box.x - a[0]!, p.box.y - a[1]!, p.box.w, p.box.h]);
      else this.#labels.delete(p.id);
    }
  }
  /** The dots of the labeled countries too small to see, on the map. */
  #dots = new Map<string, P>();

  /** Where each country's label has its anchor on the map (`anchorOf`), as of the latest result. */
  #spots = new Map<string, P>();

  /** Where each country's label is from its anchor, as of the latest result: x, y, width, height in px. */
  #labels = new Map<string, [number, number, number, number]>();

  /** Whether the label a country has shows in the view (some of it). */
  #labelShows(id: string): boolean {
    const l = this.#labels.get(id);
    const spot = this.#spots.get(id);
    if (!l || !spot) return false;
    const s = this.#v.toScreen(spot);
    return s[0] + l[0] < this.#v.w && s[1] + l[1] < this.#v.h && s[0] + l[0] + l[2] > 0 && s[1] + l[1] + l[3] > 0;
  }

  anchors(): Anchors {
    const m: Anchors = new Map();
    // (a window's anchors are not rounded: the labels move with the map exactly)
    const at = (v: number): number => (this.#window ? v : round2(v));
    for (const c of this.#countries) {
      const base = this.#spots.get(c.id) ?? c.labelXY;
      const s = this.#v.toScreen(base);
      m.set(c.id, [at(s[0]), at(s[1])]);
    }
    for (const f of this.#flights) {
      const s = this.#flightXY(f);
      if (s) m.set(f.id, [at(s[0]), at(s[1])]);
    }
    return m;
  }

  #flightXY(f: Flight): P | null {
    const ll = f.interp(f.t);
    const p = this.#proj(ll);
    return p ? this.#v.toScreen([p[0], p[1]]) : null;
  }

  step(dt: number): boolean {
    if (!this.#flights.length) return false;
    for (const f of this.#flights) {
      f.t += f.speed * dt;
      if (f.t >= 1) {
        // on to a new destination
        const r = Math.random;
        const big = this.#countries.filter((c) => c.pop > 5e6);
        f.from = f.to;
        const c = big[Math.floor(r() * big.length)]!;
        f.to = [c.label[0], c.label[1]];
        f.interp = geoInterpolate(f.from, f.to) as (t: number) => P;
        f.t = 0;
        f.speed = this.#speedOf(f);
      }
    }
    return true;
  }

  // --- drawing ----------------------------------------------------------------------------

  draw(ctx: CanvasRenderingContext2D, layer: "background" | "marks", state: DrawState): void {
    if (layer === "background") {
      // the outlines are paths in base coordinates, seen through the view (lines keep their width)
      const { k, x, y } = this.#v;
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(k, k);
      const globe = (this.#globe ??= { sphere: pathOf(this.#sphere, true), graticule: pathOf(this.#graticule, false) });
      ctx.fillStyle = "#e9eff5";
      ctx.fill(globe.sphere);
      ctx.strokeStyle = "rgba(120, 140, 165, 0.16)";
      ctx.lineWidth = 0.6 / k;
      ctx.stroke(globe.graticule);
      const focus = state.selected ?? state.hover;
      for (const c of this.#countries) {
        if (!this.#v.shows(c.bounds)) continue;
        const path = (c.path ??= pathOf(c.shapes.flat(), true));
        ctx.fillStyle = c.id === focus ? "#dfe3f3" : "#fbfaf7";
        ctx.fill(path, "evenodd");
        ctx.strokeStyle = c.id === focus ? "#3949ab" : "#b9c0ca";
        ctx.lineWidth = (c.id === focus ? 1.5 : 0.6) / k;
        ctx.stroke(path);
      }
      ctx.restore();
      return;
    }
    for (const f of this.#flights) {
      const s = this.#flightXY(f);
      if (!s) continue;
      const ahead = this.#proj(f.interp(Math.min(1, f.t + 0.01)));
      const a = ahead ? Math.atan2(this.#v.k * ahead[1] + this.#v.y - s[1], this.#v.k * ahead[0] + this.#v.x - s[0]) : 0;
      ctx.save();
      ctx.translate(s[0], s[1]);
      ctx.rotate(a);
      ctx.beginPath();
      ctx.moveTo(5, 0);
      ctx.lineTo(-4, -3.5);
      ctx.lineTo(-2, 0);
      ctx.lineTo(-4, 3.5);
      ctx.closePath();
      ctx.fillStyle = state.selected === f.id || state.hover === f.id ? "#3949ab" : "#33415c";
      ctx.fill();
      ctx.restore();
    }
    ctx.save();
    ctx.fillStyle = "#5d6676";
    for (const [id, at] of this.#dots) {
      if (!state.placed.has(id)) continue;
      const s = this.#v.toScreen(at);
      ctx.beginPath();
      ctx.arc(s[0], s[1], DOT, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  hit(x: number, y: number): string | null {
    for (const f of this.#flights) {
      const s = this.#flightXY(f);
      if (s && Math.hypot(s[0] - x, s[1] - y) < 7) return f.id;
    }
    const b = this.#v.toBase([x, y]);
    for (const c of this.#countries) {
      if (b[0] < c.bounds[0] || b[0] > c.bounds[2] || b[1] < c.bounds[1] || b[1] > c.bounds[3]) continue;
      for (const part of c.shapes) if (part[0] && inRing(b, part[0])) return c.id;
    }
    return null;
  }
}

function pathOf(lines: P[][], closed: boolean): Path2D {
  const path = new Path2D();
  for (const line of lines) {
    line.forEach(([x, y], i) => (i ? path.lineTo(x, y) : path.moveTo(x, y)));
    if (closed) path.closePath();
  }
  return path;
}

function boundsOf(pts: P[]): Box {
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/** Whether a country is only a few pixels large at the scale `k`: the engine gets a point for it. */
function isPixel(c: Country, k: number): boolean {
  return Math.abs(ringArea(c.main[0] ?? [])) * k * k < 12;
}

/** Douglas–Peucker: vertices closer than `tol` to the outline add nothing at this zoom. */
function simplifyRing(ring: P[], tol: number): P[] {
  if (ring.length <= 8) return ring;
  const keep = new Uint8Array(ring.length);
  keep[0] = 1;
  keep[ring.length - 1] = 1;
  const stack: [number, number][] = [[0, ring.length - 1]];
  const t2 = tol * tol;
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const [ax, ay] = ring[a]!;
    const [bx, by] = ring[b]!;
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    let best = -1;
    let idx = -1;
    for (let i = a + 1; i < b; i++) {
      const [px, py] = ring[i]!;
      const d2 = len2 > 0 ? (dy * (px - ax) - dx * (py - ay)) ** 2 / len2 : (px - ax) ** 2 + (py - ay) ** 2;
      if (d2 > best) [best, idx] = [d2, i];
    }
    if (best > t2) {
      keep[idx] = 1;
      stack.push([a, idx], [idx, b]);
    }
  }
  const out = ring.filter((_, i) => keep[i]);
  return out.length >= 3 ? out : ring;
}

/** Sutherland–Hodgman clipping of a ring to a rectangle [x0, y0, x1, y1]. */
function clipRing(ring: P[], [x0, y0, x1, y1]: [number, number, number, number]): P[] {
  let pts = ring;
  const edges: [(p: P) => boolean, (a: P, b: P) => P][] = [
    [(p) => p[0] >= x0, (a, b) => [x0, a[1] + ((b[1] - a[1]) * (x0 - a[0])) / (b[0] - a[0])]],
    [(p) => p[0] <= x1, (a, b) => [x1, a[1] + ((b[1] - a[1]) * (x1 - a[0])) / (b[0] - a[0])]],
    [(p) => p[1] >= y0, (a, b) => [a[0] + ((b[0] - a[0]) * (y0 - a[1])) / (b[1] - a[1]), y0]],
    [(p) => p[1] <= y1, (a, b) => [a[0] + ((b[0] - a[0]) * (y1 - a[1])) / (b[1] - a[1]), y1]],
  ];
  for (const [inside, cut] of edges) {
    if (!pts.length) break;
    const out: P[] = [];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[(i + pts.length - 1) % pts.length]!;
      const b = pts[i]!;
      if (inside(b)) {
        if (!inside(a)) out.push(cut(a, b));
        out.push(b);
      } else if (inside(a)) out.push(cut(a, b));
    }
    pts = out;
  }
  // drop repeated points
  return pts.filter((p, i) => i === 0 || p[0] !== pts[i - 1]![0] || p[1] !== pts[i - 1]![1]);
}

function angularDistance(a: P, b: P): number {
  const r = Math.PI / 180;
  const s = Math.sin(((b[1] - a[1]) * r) / 2) ** 2 + Math.cos(a[1] * r) * Math.cos(b[1] * r) * Math.sin(((b[0] - a[0]) * r) / 2) ** 2;
  return 2 * Math.asin(Math.min(1, Math.sqrt(s)));
}

const roundP = (p: P): P => [round2(p[0]), round2(p[1])];
