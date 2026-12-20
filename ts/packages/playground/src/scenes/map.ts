/**
 * A world map (Natural Earth countries, Equal Earth projection) with a label per country:
 * inside its area where it fits, else next to it or with a leader, abbreviated (an option) when space
 * is short, larger for the more important ones. Pan and zoom: every move is solved again,
 * warm-started, so labels stay put and the label set nests as space opens. The view is a
 * window on the map (`canvas.overscan`): a country is passed whole, with what lies a
 * little beyond the view, so a label at the border keeps its place on the map and is cut
 * there. Optional flights cross the map as moving labeled points.
 */
import { geoEqualEarth, geoGraticule10, geoInterpolate, geoPath, type GeoProjection } from "d3-geo";
import type { LabelResult } from "@label-anything/core";
import type { Pin } from "@label-anything/extras";
import type { Control } from "../controls.js";
import { clamp, inRing, ringArea, rng, round2, type Obj } from "../util.js";
import type { Anchors, DrawState, Item, PointerInfo, Scene, SceneHost } from "./scene.js";

type P = [number, number];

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
  /** The part the label is for (the largest), and its bounds. */
  main: P[][];
  bounds: [number, number, number, number];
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

interface ViewT {
  k: number;
  x: number;
  y: number;
}

/** A view and the size of the drawing it was taken for. */
interface Snapshot extends ViewT {
  w: number;
  h: number;
}

/**
 * How far beyond the view the map is labeled as well, in px: about the width of a label
 * (`canvas.overscan`, 8 times the font size).
 */
const OVERSCAN = 92;

/** The type size of the countries' names (px), and the classes of the most important ones. */
const FONT_SIZE = 11.5;
const SIZES = [
  { share: 0.04, scale: 1.6, weight: 700 },
  { share: 0.2, scale: 1.25, weight: 400 },
];

const AIRLINES = ["LH", "AF", "BA", "KL", "UA", "DL", "AA", "QF", "SQ", "EK", "NH", "TK", "QR", "LX", "IB", "AZ", "CX", "AC", "ET", "LA"];

export class MapScene implements Scene {
  readonly id = "map";
  readonly title = "World map";
  readonly hint = "Drag to pan, scroll or pinch to zoom: labels stay put, also at the border, and fill in as space opens.";
  readonly about =
    "Each country is an area item: its label goes inside where it fits, else beside it or on a leader. Names are in full; abbreviations can be offered as shorter alternatives the engine falls back to. Type size follows importance. Every pan and zoom is solved again from the previous labels (warm start): labels stay put, and zooming in only adds labels. The view is a window on the map (canvas.overscan): a label at its border keeps its place and is cut there.";
  readonly credits = 'Map data: <a href="https://www.naturalearthdata.com/">Made with Natural Earth</a> (public domain).';
  readonly classes: readonly string[] = [];
  readonly cursor = "grab" as const;
  // the labels of the last result move with the map, not with each country's pole of the moment
  readonly anchorsFromResults = true;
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
    { key: "abbrev", label: "Abbreviations", kind: "toggle", hint: "Offer Natural Earth's abbreviations (Ger., Zimb.) as shorter alternatives; off: every name in full" },
    {
      key: "window", label: "Labels cut at the border", kind: "toggle",
      hint: "The view is a window on the map (canvas.overscan): a label at its border keeps its place and is cut there. Off: only the part in view is labeled, every label inside the view, so labels at the border move with it",
    },
    {
      key: "flights", label: "Flights", kind: "segmented",
      options: [{ value: 0, label: "none" }, { value: 25, label: "25" }, { value: 60, label: "60" }, { value: 120, label: "120" }],
      hint: "Moving labeled points over the map",
    },
    { key: "flightsFirst", label: "Flights before countries", kind: "toggle", hint: "Flight labels outrank country labels", when: (g) => Number(g("param.flights")) > 0 },
  ];
  readonly params: Obj = { importance: "pop", abbrev: false, window: true, flights: 0, flightsFirst: false };
  playing = false;

  #countries: Country[] = [];
  #flights: Flight[] = [];
  #proj: GeoProjection = geoEqualEarth();
  #sphere: P[][] = [];
  #graticule: P[][] = [];
  #w = 800;
  #h = 600;
  #v: ViewT = { k: 1, x: 0, y: 0 };
  #pan: { x: number; y: number } | null = null;
  #host!: SceneHost;
  /** Poles of the area labels of the latest result, in base coordinates. */
  #poles = new Map<string, P>();
  /** Simplified outlines by country and zoom band. */
  #simple = new Map<string, P[][]>();
  #raw: { countries: (Omit<Country, "shapes" | "main" | "bounds" | "labelXY"> & { parts: P[][][] })[] } | null = null;

  get animated(): boolean {
    return Number(this.params.flights) > 0;
  }

  async load(host: SceneHost): Promise<void> {
    this.#host = host;
    if (!this.#raw) this.#raw = await (await fetch(host.asset("world.json"))).json();
  }

  resize(w: number, h: number): void {
    const keep = this.#countries.length > 0;
    const center = keep ? this.#toBase([this.#w / 2, this.#h / 2]) : null;
    this.#w = w;
    this.#h = h;
    this.#project();
    if (center && this.#v.k > 1) {
      // keep the same place in the middle
      this.#v.x = w / 2 - this.#v.k * center[0];
      this.#v.y = h / 2 - this.#v.k * center[1];
      this.#clampView();
    } else this.#v = { k: 1, x: 0, y: 0 };
    if (!this.#flights.length) this.#spawnFlights();
  }

  /** Projects every outline once, for the current size (d3 cuts them at the antimeridian). */
  #project(): void {
    const pad = 12;
    this.#proj = geoEqualEarth().fitExtent([[pad, pad + 40], [this.#w - pad, this.#h - pad - 40]], { type: "Sphere" });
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
      const all = shapes.flat(2);
      const xs = all.map((p) => p[0]);
      const ys = all.map((p) => p[1]);
      const lp = this.#proj(c.label) ?? main[0]?.[0] ?? [0, 0];
      return {
        ...c,
        shapes,
        main,
        bounds: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)],
        labelXY: [lp[0], lp[1]],
      } as Country;
    });
    this.#poles.clear();
    this.#spots.clear();
    this.#labels.clear();
    this.#simple.clear();
  }

  setParam(key: string, value: unknown): void {
    this.params[key] = value;
    if (key === "flights") {
      this.#spawnFlights();
      this.playing = this.animated;
    }
  }

  reset(): void {
    this.#v = { k: 1, x: 0, y: 0 };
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

  #toScreen(p: P): P {
    return [this.#v.k * p[0] + this.#v.x, this.#v.k * p[1] + this.#v.y];
  }

  #toBase(p: P): P {
    return [(p[0] - this.#v.x) / this.#v.k, (p[1] - this.#v.y) / this.#v.k];
  }

  #clampView(): void {
    const { k } = this.#v;
    // keep some of the world in view
    const minX = this.#w * 0.5 - k * this.#w * 0.95;
    const maxX = this.#w * 0.5 - k * this.#w * 0.05;
    const minY = this.#h * 0.5 - k * this.#h * 0.95;
    const maxY = this.#h * 0.5 - k * this.#h * 0.05;
    this.#v.x = clamp(this.#v.x, Math.min(minX, 0), Math.max(maxX, 0));
    this.#v.y = clamp(this.#v.y, Math.min(minY, 0), Math.max(maxY, 0));
  }

  zoom(x: number, y: number, factor: number): boolean {
    const k = clamp(this.#v.k * factor, 1, 40);
    const f = k / this.#v.k;
    if (f === 1) return true;
    this.#v = { k, x: x - (x - this.#v.x) * f, y: y - (y - this.#v.y) * f };
    if (k === 1) this.#v = { k: 1, x: 0, y: 0 };
    this.#clampView();
    this.#host.moved();
    return true;
  }

  viewButtons() {
    return [
      { label: "+", title: "Zoom in", run: () => this.#animateZoom(2) },
      { label: "−", title: "Zoom out", run: () => this.#animateZoom(0.5) },
      { label: "World", title: "The whole world", run: () => this.#animateTo({ k: 1, x: 0, y: 0 }) },
    ];
  }

  #animateZoom(f: number): void {
    const k = clamp(this.#v.k * f, 1, 40);
    const g = k / this.#v.k;
    const cx = this.#w / 2;
    const cy = this.#h / 2;
    this.#animateTo(k === 1 ? { k: 1, x: 0, y: 0 } : { k, x: cx - (cx - this.#v.x) * g, y: cy - (cy - this.#v.y) * g });
  }

  #animateTo(to: ViewT): void {
    const from = { ...this.#v };
    const t0 = performance.now();
    const dur = 450;
    const tick = () => {
      const t = Math.min(1, (performance.now() - t0) / dur);
      const e = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
      // interpolate the scale geometrically, the translation so that the zoom looks linear
      const k = from.k * (to.k / from.k) ** e;
      const a = (k - from.k) / (to.k - from.k || 1);
      this.#v = { k, x: from.x + (to.x - from.x) * (Number.isFinite(a) ? a : e), y: from.y + (to.y - from.y) * (Number.isFinite(a) ? a : e) };
      this.#host.moved();
      if (t < 1) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  pointerDown(p: PointerInfo): boolean {
    this.#pan = { x: p.x, y: p.y };
    return true;
  }

  pointerMove(p: PointerInfo): void {
    if (!this.#pan) return;
    this.#v.x += p.x - this.#pan.x;
    this.#v.y += p.y - this.#pan.y;
    this.#pan = { x: p.x, y: p.y };
    this.#clampView();
    this.#host.moved();
  }

  pointerUp(): void {
    this.#pan = null;
  }

  // --- problem ---------------------------------------------------------------------------

  /** The view is a window on the map: what lies up to `OVERSCAN` px beyond it is labeled as well. */
  get #window(): boolean {
    return this.params.window !== false;
  }

  options() {
    const { k, x, y } = this.#v;
    return {
      preset: "map" as const,
      // labels may cross the edges of the view, not those of the map: the drawing at zoom 1
      ...(this.#window
        ? { canvas: { overscan: OVERSCAN, region: [round2(x), round2(y), round2(k * this.#w), round2(k * this.#h)] as [number, number, number, number] } }
        : {}),
      placement: { models: ["internal", "adjacent", "slider", "distant"] as ("internal" | "adjacent" | "slider" | "distant")[], position_order: "cartographic" as const, max_distance: "5em" },
      leaders: { style: "straight" as const, max_length: "6em" },
      defaults: { font: { size: FONT_SIZE } },
    };
  }

  /** In the view, or at most `margin` px beyond it. */
  #score(c: Country): number {
    const imp = this.params.importance as string;
    return imp === "gdp" ? c.gdp : imp === "area" ? c.area : imp === "rank" ? 20 - c.rank + Math.log10(c.pop + 1) / 20 : c.pop;
  }

  /**
   * The type size of each country's name: larger for the most important ones of the whole
   * map, not of the view (`priority.font_classes` would rank the items of each problem, and
   * the names would change their size as countries come into view).
   */
  #fonts(): Map<string, { size: number; weight: number }> {
    const key = String(this.params.importance);
    if (this.#fontsOf !== key) {
      this.#fontsOf = key;
      this.#fontMap.clear();
      const ranked = [...this.#countries].sort((a, b) => this.#score(b) - this.#score(a));
      ranked.forEach((c, i) => {
        const cls = SIZES.find((k) => i < Math.ceil(k.share * ranked.length));
        if (cls) this.#fontMap.set(c.id, { size: round2(FONT_SIZE * cls.scale), weight: cls.weight });
      });
    }
    return this.#fontMap;
  }
  #fontMap = new Map<string, { size: number; weight: number }>();
  #fontsOf = "";

  #visible(c: Country, margin = 0): boolean {
    const [x0, y0] = this.#toScreen([c.bounds[0], c.bounds[1]]);
    const [x1, y1] = this.#toScreen([c.bounds[2], c.bounds[3]]);
    return x1 >= -margin && y1 >= -margin && x0 <= this.#w + margin && y0 <= this.#h + margin;
  }

  #inView(s: P, margin: number): boolean {
    return s[0] >= -margin && s[1] >= -margin && s[0] <= this.#w + margin && s[1] <= this.#h + margin;
  }

  items(): Item[] {
    const flightsFirst = this.params.flightsFirst === true;
    const fonts = this.#fonts();
    const win = this.#window;
    // a window: what lies a little beyond the view is part of the problem, and points
    // farther out are passed as well: the engine takes them as marks only, so that the
    // labels in the overscan keep off them before they come in
    const margin = win ? OVERSCAN : 0;
    const marks = 3 * margin;
    const at = (v: number): number => (win ? v : round2(v));
    const out: Item[] = [];
    for (const c of this.#countries) {
      if (!this.#visible(c, marks) || !c.main.length) continue;
      const [outer, ...inner] = this.#simplified(c);
      // a window gets the whole outline: the label has its place in the country, wherever
      // the view is. Otherwise only the part in view counts, and the label goes there
      // (and unrounded: the same outline in every view, so that its pole stays put)
      const view: [number, number, number, number] = [-2, -2, this.#w + 2, this.#h + 2];
      const part = (r: P[]): P[] => {
        const screen = r.map((p) => this.#toScreen(p));
        return win ? screen : clipRing(screen, view).map(roundP);
      };
      const ring = part(outer!);
      let anchor: Record<string, unknown>;
      if (ring.length >= 3 && Math.abs(ringArea(ring)) >= 12) {
        // (a name beside a small country can show while the country is out of reach)
        if (!this.#visible(c, margin) && !this.#labelShows(c.id)) continue;
        anchor = { type: "area", polygon: ring };
        const holes = inner.map(part).filter((h) => h.length >= 3);
        if (holes.length) anchor.holes = holes;
      } else {
        // a country of a few pixels: a point at its label point
        const s = this.#toScreen(c.labelXY);
        if (!this.#inView(s, marks)) continue;
        anchor = { type: "point", x: at(s[0]), y: at(s[1]), mark: { shape: "circle", r: 2 } };
      }
      const label: Record<string, unknown> = { type: "text", text: c.name };
      if (this.params.abbrev && c.abbrev) label.alternatives = [c.abbrev];
      const font = fonts.get(c.id);
      if (font) label.font = font;
      out.push({ id: c.id, anchor, label, priority: this.#score(c), tier: flightsFirst ? 0 : 1 } as unknown as Item);
    }
    for (const f of this.#flights) {
      const s = this.#flightXY(f);
      if (!s || !this.#inView(s, marks)) continue;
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
   * The label part of a country, simplified for the zoom: by 0.8 px at the smallest zoom of
   * its band (bands of a factor √2). Within a band the outline stays the same, only moved
   * and scaled, so that panning and zooming do not change the area, and its label, by
   * itself.
   */
  #simplified(c: Country): P[][] {
    const band = Math.floor(Math.log2(this.#v.k) * 2);
    const key = `${c.id}:${band}`;
    let rings = this.#simple.get(key);
    if (!rings) {
      const tol = 0.8 / 2 ** (band / 2);
      rings = c.main.map((r) => simplifyRing(r, tol));
      this.#simple.set(key, rings);
    }
    return rings;
  }

  obstacles() {
    return undefined;
  }

  snapshot(): Snapshot {
    return { ...this.#v, w: this.#w, h: this.#h };
  }

  /**
   * The map as it was, not resized. Panned: every label stays. Zoomed: those that sit at
   * their item stay, a name inside its country at its place on the map and a name beside
   * a dot, unless a more important one has no other place; a name out on a leader is
   * free to take a better place, as the room has changed.
   */
  pinSince(at: unknown): Pin | undefined {
    const s = at as Snapshot;
    if (!this.#window || s.w !== this.#w || s.h !== this.#h) return undefined;
    return s.k === this.#v.k ? true : "yield";
  }

  /**
   * The point of the map a label goes with. A name inside its country has its own middle:
   * it stays at that place of the map when the map is zoomed. Any other label goes with
   * its item's anchor: a name beside a country's dot or out on a leader with that dot, a
   * flight's with the flight, wherever that is now.
   */
  anchorOf(p: LabelResult["placements"][number]): readonly number[] | undefined {
    if (p.id.startsWith("f")) return undefined;
    return p.placed && p.box && p.model === "internal" ? [p.box.x + p.box.w / 2, p.box.y + p.box.h / 2] : p.anchor;
  }

  /**
   * Remember where the engine put each country's anchor (its pole) and where its label
   * has its own (`anchorOf`), so labels follow that while the map moves.
   */
  onResult(result: LabelResult, at: unknown): void {
    const v = at as ViewT;
    const onMap = (a: readonly number[]): P => [(a[0]! - v.x) / v.k, (a[1]! - v.y) / v.k];
    this.#external.clear();
    for (const p of result.placements) {
      if (p.id.startsWith("f")) continue;
      if (p.anchor) this.#poles.set(p.id, onMap(p.anchor));
      const a = this.anchorOf(p);
      if (a) this.#spots.set(p.id, onMap(a));
      if (p.placed && p.model !== "internal") this.#external.add(p.id);
      if (p.placed && p.box && a) this.#labels.set(p.id, [p.box.x - a[0]!, p.box.y - a[1]!, p.box.w, p.box.h]);
      else this.#labels.delete(p.id);
    }
  }
  /** Where each country's label has its anchor on the map (`anchorOf`), as of the latest result. */
  #spots = new Map<string, P>();

  /** Where each country's label is from its anchor, as of the latest result: x, y, width, height in px. */
  #labels = new Map<string, [number, number, number, number]>();

  /** Whether the label a country has shows in the view (some of it). */
  #labelShows(id: string): boolean {
    const l = this.#labels.get(id);
    const spot = this.#spots.get(id);
    if (!l || !spot) return false;
    const s = this.#toScreen(spot);
    return s[0] + l[0] < this.#w && s[1] + l[1] < this.#h && s[0] + l[0] + l[2] > 0 && s[1] + l[1] + l[3] > 0;
  }

  anchors(): Anchors {
    const m: Anchors = new Map();
    // (a window's anchors are not rounded: the labels move with the map exactly)
    const at = (v: number): number => (this.#window ? v : round2(v));
    for (const c of this.#countries) {
      const base = this.#spots.get(c.id) ?? c.labelXY;
      const s = this.#toScreen(base);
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
    return p ? this.#toScreen([p[0], p[1]]) : null;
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
      ctx.save();
      ctx.fillStyle = "#e9eff5";
      this.#path(ctx, this.#sphere);
      ctx.fill();
      ctx.strokeStyle = "rgba(120, 140, 165, 0.16)";
      ctx.lineWidth = 0.6;
      ctx.beginPath();
      for (const line of this.#graticule) this.#line(ctx, line);
      ctx.stroke();
      const focus = state.selected ?? state.hover;
      for (const c of this.#countries) {
        if (!this.#visible(c)) continue;
        ctx.beginPath();
        for (const part of c.shapes) for (const ring of part) this.#ring(ctx, ring);
        ctx.fillStyle = c.id === focus ? "#dfe3f3" : "#fbfaf7";
        ctx.fill("evenodd");
        ctx.strokeStyle = c.id === focus ? "#3949ab" : "#b9c0ca";
        ctx.lineWidth = c.id === focus ? 1.5 : 0.6;
        ctx.stroke();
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
    // a dot at the anchor of countries labeled outside their area
    ctx.save();
    ctx.fillStyle = "#5d6676";
    for (const c of this.#countries) {
      if (!state.placed.has(c.id) || !this.#external.has(c.id) || !this.#visible(c)) continue;
      const pole = this.#poles.get(c.id);
      if (!pole) continue;
      const s = this.#toScreen(pole);
      ctx.beginPath();
      ctx.arc(s[0], s[1], 2, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  /** Countries labeled outside their area (they get a dot at their anchor). */
  #external = new Set<string>();

  #path(ctx: CanvasRenderingContext2D, rings: P[][]): void {
    ctx.beginPath();
    for (const r of rings) this.#ring(ctx, r);
  }

  #ring(ctx: CanvasRenderingContext2D, ring: P[]): void {
    const v = this.#v;
    ring.forEach((p, i) => (i ? ctx.lineTo(v.k * p[0] + v.x, v.k * p[1] + v.y) : ctx.moveTo(v.k * p[0] + v.x, v.k * p[1] + v.y)));
    ctx.closePath();
  }

  #line(ctx: CanvasRenderingContext2D, line: P[]): void {
    const v = this.#v;
    line.forEach((p, i) => (i ? ctx.lineTo(v.k * p[0] + v.x, v.k * p[1] + v.y) : ctx.moveTo(v.k * p[0] + v.x, v.k * p[1] + v.y)));
  }

  hit(x: number, y: number): string | null {
    for (const f of this.#flights) {
      const s = this.#flightXY(f);
      if (s && Math.hypot(s[0] - x, s[1] - y) < 7) return f.id;
    }
    const b = this.#toBase([x, y]);
    for (const c of this.#countries) {
      if (b[0] < c.bounds[0] || b[0] > c.bounds[2] || b[1] < c.bounds[1] || b[1] > c.bounds[3]) continue;
      for (const part of c.shapes) if (part[0] && inRing(b, part[0])) return c.id;
    }
    return null;
  }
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
