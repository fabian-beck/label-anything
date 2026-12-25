/**
 * An atlas of 2,384 papers on visualization (OpenAlex; tools/make_atlas.py): papers on
 * similar subjects lie close together, and the map has topics as another has countries. The
 * names of the topics go inside their areas, or over them where these are small, then the titles of the most cited papers,
 * shorter where a title does not fit: the title before its colon, or author and year. The
 * more the map is zoomed in, the more papers may be named; the others are marks that labels
 * avoid. A selected paper shows what it cites and what cites it, and these papers are named
 * first.
 */
import type { LabelResult } from "@label-anything/core";
import type { Pin } from "@label-anything/extras";
import type { Control } from "../controls.js";
import { clamp, type Obj } from "../util.js";
import { OVERSCAN, PanZoom, type Snapshot } from "./panzoom.js";
import type { Anchors, DrawState, Item, PointerInfo, Scene, SceneHost } from "./scene.js";

type P = [number, number];
type Placement = LabelResult["placements"][number];

/** data/atlas.json: positions in the unit square, papers by falling citations. */
interface Data {
  topics: { name: string; color: number; hull: P[] }[];
  papers: Record<"title" | "author", string[]> & Record<"year" | "citations" | "topic" | "x" | "y", number[]> & { cites: number[][] };
}

interface Paper {
  id: string;
  title: string;
  shorter: string[];
  author: string;
  year: number;
  citations: number;
  topic: number;
  /** In the unit square, then in base coordinates. */
  at: P;
  base: P;
  /** Papers it cites and papers that cite it. */
  linked: number[];
}

interface Topic {
  id: string;
  name: string;
  color: string;
  hull: P[];
  base: P[];
  bounds: [number, number, number, number];
}

/** They tell neighbouring topics apart, no more: the names say which topic is which. */
const COLORS = ["#2a78d6", "#eda100", "#4a3aa7", "#e34948"];

/**
 * Width and height, in px, of the place each topic's name has at the middle of its area: the
 * areas of a small map are narrower than their names, which then reach beyond them.
 */
const NAME_ROOM = [120, 64] as const;

/** What the most important papers are: a score per paper. */
const IMPORTANCE: Record<string, (p: Paper) => number> = {
  citations: (p) => p.citations,
  // (the data are of December 2026)
  rate: (p) => p.citations / (2027 - p.year),
  newest: (p) => p.year + p.citations / 1e5,
};

export class AtlasScene implements Scene {
  readonly id = "atlas";
  readonly title = "Atlas of papers";
  readonly hint = "Drag to pan, scroll or pinch to zoom. Click a paper to see what it cites and what cites it.";
  readonly about =
    "2,384 papers on visualization; those on similar subjects lie close together. Topics are area items: their names go inside or nowhere (placement.fallback); where an area is too small on the screen for its name, the item's polygon is larger than the area drawn. A paper's title falls back to the title before its colon, then to author and year. The most cited papers come first; each of the others may be named from a certain zoom level on, and is an obstacle until then that labels avoid softly. Clicking a paper lifts it and its citations to higher tiers.";
  readonly credits =
    'Papers: <a href="https://openalex.org/">OpenAlex</a> (CC0), IEEE Transactions on Visualization and Computer Graphics, December 2026. Size: citations.';
  readonly classes: readonly string[] = ["points", "lines"];
  readonly cursor = "grab" as const;
  readonly view = { budgetMoving: 20, maxRate: 20, avoidHud: false };
  readonly controls: Control[] = [
    {
      key: "importance", label: "Importance", kind: "segmented",
      options: [
        { value: "citations", label: "citations" },
        { value: "rate", label: "per year", title: "Citations per year" },
        { value: "newest", label: "newest" },
      ],
    },
    {
      key: "named", label: "Papers with a name", kind: "segmented",
      options: [{ value: 30, label: "30" }, { value: 60, label: "60" }, { value: 200, label: "200" }, { value: 2400, label: "all" }],
      hint: "How many papers may get a label on the whole map, the most important ones; four times as many when it is zoomed in twofold",
    },
    { key: "topics", label: "Names of topics", kind: "toggle" },
  ];
  readonly params: Obj = { importance: "citations", named: 60, topics: true };
  readonly animated = false;
  playing = false;

  #papers: Paper[] = [];
  #topics: Topic[] = [];
  /** The papers by falling importance, and the rank of each. */
  #rank: number[] = [];
  #selected: number | null = null;
  #host!: SceneHost;
  readonly #v = new PanZoom(24, () => this.#host.moved());
  /** The label each item has, or had last, and the view it was placed in. */
  #labels = new Map<string, { p: Placement; at: Snapshot }>();

  async load(host: SceneHost): Promise<void> {
    this.#host = host;
    if (this.#papers.length) return;
    const { topics, papers: d } = (await (await fetch(host.asset("atlas.json"))).json()) as Data;
    this.#topics = topics.map((t, i) => ({ id: `t${i}`, name: t.name, color: COLORS[t.color]!, hull: t.hull, base: [], bounds: [0, 0, 0, 0] }));
    this.#papers = d.title.map((title, i) => {
      const [author, year] = [d.author[i]!, d.year[i]!];
      const head = title.split(/[:?]/)[0]!.trim();
      return {
        id: `p${i}`, title, author, year, citations: d.citations[i]!, topic: d.topic[i]!, at: [d.x[i]!, d.y[i]!], base: [0, 0], linked: [...d.cites[i]!],
        shorter: [...(head.length < title.length - 3 ? [head] : []), `${author} ${year}`],
      };
    });
    d.cites.forEach((cited, i) => cited.forEach((j) => this.#papers[j]!.linked.push(i)));
    this.#sort();
  }

  #sort(): void {
    const score = IMPORTANCE[String(this.params.importance)] ?? IMPORTANCE.citations!;
    const order = this.#papers.map((_, i) => i).sort((a, b) => score(this.#papers[b]!) - score(this.#papers[a]!) || a - b);
    order.forEach((i, rank) => (this.#rank[i] = rank));
  }

  resize(w: number, h: number): void {
    const { w: w0, h: h0 } = this.#v;
    const [x, y] = this.#v.center();
    this.#v.resize(w, h, [(x * w) / w0, (y * h) / h0]);
    // (the title of the scene lies on the top of the canvas; a narrow one has none, but buttons along the bottom)
    const [mx, top, bottom] = w < 600 ? [40, 56, 64] : [40, 96, 24];
    const place = (p: P): P => [mx + p[0] * (w - 2 * mx), top + p[1] * (h - top - bottom)];
    for (const p of this.#papers) p.base = place(p.at);
    for (const t of this.#topics) {
      t.base = t.hull.map(place);
      const [xs, ys] = [t.base.map((p) => p[0]), t.base.map((p) => p[1])];
      t.bounds = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    }
    this.#labels.clear();
  }

  setParam(key: string, value: unknown): void {
    this.params[key] = value;
    if (key === "importance") this.#sort();
  }

  reset(): void {
    this.#v.home();
    this.#selected = null;
    this.#host?.invalidate();
  }

  select(id: string | null): boolean {
    const next = id?.startsWith("p") ? Number(id.slice(1)) : null;
    if (next === this.#selected) return false;
    this.#selected = next;
    return true;
  }

  zoom(x: number, y: number, factor: number, from?: P): boolean {
    return this.#v.zoom(x, y, factor, from);
  }

  viewButtons() {
    return this.#v.buttons("All", "The whole atlas");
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

  #radius(p: Paper, k = this.#v.k): number {
    return Math.min(14, (1.2 + Math.sqrt(p.citations) / 7) * k ** 0.35);
  }

  options() {
    return {
      preset: "scatter" as const,
      canvas: this.#v.canvas(),
      defaults: { font: { size: 11 }, wrap: { max_width: "15em", max_lines: 2, truncate: "end" as const }, align: "start" as const },
      placement: { models: ["adjacent", "slider"] as ("adjacent" | "slider")[], rotation: 0, fallback: "none" as const },
      // the name of a paper may cover minor papers
      avoid: { label: { lower_items: 2, ...Object.fromEntries(this.obstacles().vector.map((l) => [l.class, l.class === "points" ? 0.4 : 0.3])) } },
      degrade: ["alternatives", "wrap", "omit"],
    };
  }

  /** The tier of paper `i`: the selected one above the topics, then those it is linked to, then the others. */
  #tier(i: number): number {
    if (this.#selected === null) return 0;
    return i === this.#selected ? 3 : this.#papers[this.#selected]!.linked.includes(i) ? 1 : 0;
  }

  /**
   * The papers in view and a little beyond, those that may get a label first. Which may
   * follows from the zoom alone, not from the view: a pan adds and removes none.
   */
  #split(): { named: number[]; rest: number[] } {
    const max = Math.round(Number(this.params.named) * this.#v.levelScale ** 2);
    const named: number[] = [];
    const rest: number[] = [];
    this.#papers.forEach((p, i) => {
      if (!this.#v.inView(this.#v.toScreen(p.base), 3 * OVERSCAN)) return;
      (this.#rank[i]! < max || this.#tier(i) > 0 ? named : rest).push(i);
    });
    return { named, rest };
  }

  items(): Item[] {
    const out: Item[] = [];
    if (this.params.topics) {
      for (const t of this.#topics) {
        if (!this.#v.shows(t.bounds, OVERSCAN)) continue;
        out.push({
          id: t.id,
          anchor: { type: "area", polygon: this.#room(t) },
          label: { type: "text", text: t.name, font: { size: this.#v.w < 600 ? 12 : 13, weight: 700 }, wrap: { max_width: "8em", max_lines: 3, truncate: "end" }, padding: 0, align: "center" },
          tier: 2,
          placement: { models: ["internal"] },
        });
      }
    }
    const n = this.#papers.length;
    for (const i of this.#split().named) {
      const p = this.#papers[i]!;
      const [x, y] = this.#v.toScreen(p.base);
      out.push({
        id: p.id,
        anchor: { type: "point", x, y, mark: { shape: "circle", r: this.#radius(p) } },
        // (the selected one with its whole title, on a leader where it lies in a crowd)
        ...(i === this.#selected
          ? {
              label: { type: "text", text: p.title, font: { weight: 700 }, wrap: { max_width: "15em", max_lines: 6, truncate: "end" } },
              placement: { models: ["adjacent", "slider", "distant"] }, required: true,
            }
          : { label: { type: "text", text: p.title, alternatives: p.shorter } }),
        priority: n - this.#rank[i]!,
        tier: this.#tier(i),
      });
    }
    return out;
  }

  /** Where the name of a topic may lie: in its area and, however small that is on the screen, about its middle. */
  #room(t: Topic): P[] {
    const [x, y] = this.#v.toScreen(middle(t.base));
    const [w, h] = [NAME_ROOM[0] / 2, NAME_ROOM[1] / 2];
    return convexHull([...t.base.map((p) => this.#v.toScreen(p)), [x - w, y - h], [x + w, y - h], [x + w, y + h], [x - w, y + h]]);
  }

  #links(): [P, P][] {
    if (this.#selected === null) return [];
    const s = this.#papers[this.#selected]!;
    const from = this.#v.toScreen(s.base);
    return s.linked.map((j) => [from, this.#v.toScreen(this.#papers[j]!.base)]);
  }

  obstacles() {
    const circles = this.#split().rest.map((i): [number, number, number] => [...this.#v.toScreen(this.#papers[i]!.base), this.#radius(this.#papers[i]!)]);
    const links = this.#links();
    return { vector: [...(circles.length ? [{ class: "points", circles }] : []), ...(links.length ? [{ class: "lines", polylines: links, width: 1 }] : [])] };
  }

  snapshot(): Snapshot {
    return this.#v.snapshot();
  }

  pinSince(at: unknown): Pin | undefined {
    const pin = this.#v.pinSince(at as Snapshot, true);
    // the selection changed what is important: the labels stay, but give way to the papers it names
    return pin && this.#selected !== this.#solvedFor ? "yield" : pin;
  }
  #solvedFor: number | null = null;

  get map(): PanZoom {
    return this.#v;
  }

  /** The name of a topic keeps its place on the map (its own middle), that of a paper goes with its mark (`#edge`). */
  anchorOf(p: Placement, at: unknown): readonly number[] | undefined {
    if (!p.box || !p.anchor) return p.anchor;
    if (p.id.startsWith("t")) return [p.box.x + p.box.w / 2, p.box.y + p.box.h / 2];
    const [x, y] = this.#edge(p, (at as Snapshot).k);
    return [p.anchor[0]! + x, p.anchor[1]! + y];
  }

  anchorNow(p: Placement, at: unknown): P | undefined {
    if (!p.box || !p.anchor) return undefined;
    if (p.id.startsWith("t")) return this.#v.follow(this.anchorOf(p, at)!, at as Snapshot);
    const [cx, cy] = this.#v.toScreen(this.#paper(p.id).base);
    const [x, y] = this.#edge(p, this.#v.k);
    return [cx + x, cy + y];
  }

  /**
   * From the middle of a paper's mark to its edge next to the label, at scale `k`. Marks grow
   * as the map is zoomed in: a label that kept its distance from their middle would be covered.
   */
  #edge(p: Placement, k: number): P {
    const [x, y] = [p.anchor![0]!, p.anchor![1]!];
    const b = p.box!;
    const [dx, dy] = [clamp(x, b.x, b.x + b.w) - x, clamp(y, b.y, b.y + b.h) - y];
    const share = this.#radius(this.#paper(p.id), k) / (Math.hypot(dx, dy) || 1);
    return [dx * share, dy * share];
  }

  #paper(id: string): Paper {
    return this.#papers[Number(id.slice(1))]!;
  }

  onResult(result: LabelResult, at: unknown): void {
    this.#solvedFor = this.#selected;
    for (const p of result.placements) if (p.placed && p.box) this.#labels.set(p.id, { p, at: at as Snapshot });
  }

  anchors(): Anchors {
    const m: Anchors = new Map();
    const now = (id: string, home: P): P => {
      const l = this.#labels.get(id);
      return (l && this.anchorNow(l.p, l.at)) ?? this.#v.toScreen(home);
    };
    for (const t of this.#topics) m.set(t.id, now(t.id, t.base[0]!));
    for (const p of this.#papers) m.set(p.id, now(p.id, p.base));
    return m;
  }

  step(): boolean {
    return false;
  }

  // --- drawing ----------------------------------------------------------------------------

  draw(ctx: CanvasRenderingContext2D, layer: "background" | "marks", state: DrawState): void {
    ctx.save();
    if (layer === "background") {
      ctx.lineJoin = "round";
      ctx.lineWidth = 8;
      for (const t of this.#topics) {
        if (!this.#v.shows(t.bounds)) continue;
        ctx.beginPath();
        for (const p of t.base) ctx.lineTo(...this.#v.toScreen(p));
        ctx.closePath();
        // (a tint of the color, opaque: the outline widens the area)
        ctx.fillStyle = ctx.strokeStyle = tint(t.color, state.selected === t.id || state.hover === t.id ? 0.14 : 0.07);
        ctx.fill();
        ctx.stroke();
      }
      ctx.restore();
      return;
    }
    ctx.strokeStyle = "rgba(27, 33, 48, 0.3)";
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    for (const [a, b] of this.#links()) {
      ctx.moveTo(...a);
      ctx.lineTo(...b);
    }
    ctx.stroke();
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 0.6;
    // (the most cited first: smaller marks lie on top)
    this.#papers.forEach((p, i) => {
      const s = this.#v.toScreen(p.base);
      if (!this.#v.inView(s, 14)) return;
      ctx.globalAlpha = this.#selected === null || this.#tier(i) > 0 ? 0.75 : 0.2;
      ctx.fillStyle = this.#topics[p.topic]!.color;
      ctx.beginPath();
      ctx.arc(s[0], s[1], this.#radius(p), 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    });
    ctx.globalAlpha = 1;
    ctx.strokeStyle = "#1b2130";
    ctx.lineWidth = 1.5;
    for (const id of new Set([state.hover, state.selected])) {
      const p = id?.startsWith("p") ? this.#paper(id) : undefined;
      if (!p) continue;
      ctx.beginPath();
      ctx.arc(...this.#v.toScreen(p.base), this.#radius(p) + 1.5, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  hit(x: number, y: number): string | null {
    let best: Paper | null = null;
    let least = 5;
    for (const p of this.#papers) {
      const s = this.#v.toScreen(p.base);
      const d = Math.hypot(s[0] - x, s[1] - y) - this.#radius(p);
      if (d < least) [best, least] = [p, d];
    }
    return best?.id ?? null;
  }
}

/** The centroid of a polygon. */
function middle(ring: readonly P[]): P {
  let [a, x, y] = [0, 0, 0];
  ring.forEach((p, i) => {
    const q = ring[(i + 1) % ring.length]!;
    const c = p[0] * q[1] - q[0] * p[1];
    [a, x, y] = [a + c, x + (p[0] + q[0]) * c, y + (p[1] + q[1]) * c];
  });
  return [x / (3 * a), y / (3 * a)];
}

/** The convex hull of some points (Andrew's monotone chain). */
function convexHull(points: readonly P[]): P[] {
  const half = (sorted: readonly P[]): P[] => {
    const out: P[] = [];
    for (const p of sorted) {
      while (out.length > 1) {
        const [a, b] = [out[out.length - 2]!, out[out.length - 1]!];
        if ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) > 0) break;
        out.pop();
      }
      out.push(p);
    }
    return out.slice(0, -1);
  };
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  return [...half(sorted), ...half(sorted.reverse())];
}

/** `color` (#rrggbb) at `share` on white. */
function tint(color: string, share: number): string {
  const c = [1, 3, 5].map((i) => Math.round(255 + (parseInt(color.slice(i, i + 2), 16) - 255) * share));
  return `rgb(${c.join(", ")})`;
}
