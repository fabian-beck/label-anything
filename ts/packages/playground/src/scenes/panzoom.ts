/**
 * A drawing that is panned and zoomed, seen through the canvas as a window
 * (`canvas.overscan`): the view, its gestures and buttons, and what the engine is told
 * about it. A scene keeps its data in base coordinates, those of the view at zoom 1.
 */
import type { Pin } from "@label-anything/extras";
import { levelOf, scaleOf } from "../levels.js";
import { clamp, round2 } from "../util.js";
import type { PointerInfo } from "./scene.js";

type P = [number, number];

/** A view and the size of the drawing it was taken for. */
export interface Snapshot {
  k: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * How far beyond the view the drawing is labeled as well, in px: about the width of a label
 * (`canvas.overscan`, 8 times the font size).
 */
export const OVERSCAN = 92;

export class PanZoom implements Snapshot {
  k = 1;
  x = 0;
  y = 0;
  w = 800;
  h = 600;
  #pan: { x: number; y: number } | null = null;
  /** The animation under way: a gesture or another one ends it. */
  #animation = 0;
  /** Zoomed out to the whole drawing by the gesture under way: when it ends, the drawing glides to its place. */
  #homing = false;

  /** `moved` is called after every change of the view but `resize` and `home`. */
  constructor(private readonly maxZoom: number, private readonly moved: () => void) {}

  /** A new size; a view that was zoomed in keeps its place in the middle (`center`, in the new base coordinates). */
  resize(w: number, h: number, center: P): void {
    this.w = w;
    this.h = h;
    this.#stop();
    if (this.k > 1) {
      this.x = w / 2 - this.k * center[0];
      this.y = h / 2 - this.k * center[1];
      this.#clamp();
    } else this.home();
  }

  home(): void {
    this.#stop();
    [this.k, this.x, this.y] = [1, 0, 0];
  }

  toScreen(p: readonly [number, number]): P {
    return [this.k * p[0] + this.x, this.k * p[1] + this.y];
  }

  toBase(p: readonly [number, number]): P {
    return [(p[0] - this.x) / this.k, (p[1] - this.y) / this.k];
  }

  center(): P {
    return this.toBase([this.w / 2, this.h / 2]);
  }

  /** A point of the screen in the view, or at most `margin` px beyond it. */
  inView(s: readonly [number, number], margin: number): boolean {
    return s[0] >= -margin && s[1] >= -margin && s[0] <= this.w + margin && s[1] <= this.h + margin;
  }

  /** Bounds in base coordinates that reach into the view, or at most `margin` px beyond it. */
  shows(b: readonly [number, number, number, number], margin = 0): boolean {
    const [x0, y0] = this.toScreen([b[0], b[1]]);
    const [x1, y1] = this.toScreen([b[2], b[3]]);
    return x1 >= -margin && y1 >= -margin && x0 <= this.w + margin && y0 <= this.h + margin;
  }

  /** Keeps some of the drawing in view. */
  #clamp(): void {
    const { k, w, h } = this;
    this.x = clamp(this.x, Math.min(w * 0.5 - k * w * 0.95, 0), Math.max(w * 0.5 - k * w * 0.05, 0));
    this.y = clamp(this.y, Math.min(h * 0.5 - k * h * 0.95, 0), Math.max(h * 0.5 - k * h * 0.05, 0));
  }

  /** The view zoomed by `factor` around (x, y); the whole drawing at zoom 1. */
  #zoomed(x: number, y: number, factor: number): { k: number; x: number; y: number } {
    const k = clamp(this.k * factor, 1, this.maxZoom);
    const f = k / this.k;
    return k === 1 ? { k, x: 0, y: 0 } : { k, x: x - (x - this.x) * f, y: y - (y - this.y) * f };
  }

  /**
   * Zooms by `factor` around (x, y). With `from`, what was at that point comes to (x, y): the
   * middle of two fingers that moved. Arrived at zoom 1 off its place, the drawing does not jump
   * there but glides, once no finger holds it.
   */
  zoom(x: number, y: number, factor: number, from: readonly [number, number] = [x, y]): boolean {
    const k = clamp(this.k * factor, 1, this.maxZoom);
    if (k === this.k && from[0] === x && from[1] === y) return true;
    this.#stop();
    if (k !== this.k) this.#homing = k === 1;
    const f = k / this.k;
    Object.assign(this, { k, x: x - (from[0] - this.x) * f, y: y - (from[1] - this.y) * f });
    this.#clamp();
    this.moved();
    if (!this.#pan) this.#settle();
    return true;
  }

  #settle(): void {
    if (!this.#homing) return;
    this.#homing = false;
    if (Math.hypot(this.x, this.y) > 0.5) this.#animateTo({ k: 1, x: 0, y: 0 }, 250);
    else this.home();
  }

  #stop(): void {
    this.#animation++;
  }

  /** Zoom buttons; the last one shows the whole drawing. */
  buttons(all: string, title: string): { label: string; title: string; run(): void }[] {
    const by = (f: number) => () => this.#animateTo(this.#zoomed(this.w / 2, this.h / 2, f));
    return [
      { label: "+", title: "Zoom in", run: by(2) },
      { label: "−", title: "Zoom out", run: by(0.5) },
      { label: all, title, run: () => this.#animateTo({ k: 1, x: 0, y: 0 }) },
    ];
  }

  #animateTo(to: { k: number; x: number; y: number }, dur = 450): void {
    this.#stop();
    const run = this.#animation;
    const from = { k: this.k, x: this.x, y: this.y };
    const t0 = performance.now();
    const tick = () => {
      if (run !== this.#animation) return;
      const t = Math.min(1, (performance.now() - t0) / dur);
      const e = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
      // interpolate the scale geometrically, the translation so that the zoom looks linear
      this.k = from.k * (to.k / from.k) ** e;
      const s = to.k === from.k ? e : (this.k - from.k) / (to.k - from.k);
      this.x = from.x + (to.x - from.x) * s;
      this.y = from.y + (to.y - from.y) * s;
      this.moved();
      if (t < 1) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  pointerDown(p: PointerInfo): boolean {
    this.#stop();
    this.#pan = { x: p.x, y: p.y };
    return true;
  }

  pointerMove(p: PointerInfo): void {
    if (!this.#pan) return;
    this.x += p.x - this.#pan.x;
    this.y += p.y - this.#pan.y;
    this.#pan = { x: p.x, y: p.y };
    this.#clamp();
    this.moved();
  }

  pointerUp(): void {
    this.#pan = null;
    this.#settle();
  }

  /** The window as problem options: labels may cross the edges of the view, not those of the drawing. */
  canvas() {
    const { k, x, y, w, h } = this;
    return { overscan: OVERSCAN, region: [round2(x), round2(y), round2(k * w), round2(k * h)] as [number, number, number, number] };
  }

  snapshot(): Snapshot {
    const { k, x, y, w, h } = this;
    return { k, x, y, w, h };
  }

  /**
   * The scale of the zoom level the view is at. What a scene labels follows from it: between two
   * levels no item comes in or goes, so nothing is left to change when a zoom ends there.
   */
  get levelScale(): number {
    return scaleOf(levelOf(this.k));
  }

  /** Runs `run` in another view: what a scene says of its items is then for that view. */
  at<T>(view: Snapshot, run: () => T): T {
    const now = this.snapshot();
    Object.assign(this, view);
    try {
      return run();
    } finally {
      Object.assign(this, now);
    }
  }

  /** The view at a zoom level (`ZoomLevels`) with the same middle; the first is the whole drawing. */
  atLevel(level: number): Snapshot {
    const { w, h } = this;
    if (level === 0) return { k: 1, x: 0, y: 0, w, h };
    const k = scaleOf(level);
    const [cx, cy] = this.center();
    return { k, x: w / 2 - k * cx, y: h / 2 - k * cy, w, h };
  }

  /** Whether all of the drawing that shows now was labeled in the view `s`, or at most `OVERSCAN` px beyond it. */
  within(s: Snapshot): boolean {
    const { w, h } = this;
    const [x0, y0] = this.toBase([0, 0]);
    const [x1, y1] = this.toBase([w, h]);
    const from = (v: number, o: number) => (-OVERSCAN - o) / s.k <= Math.max(v, 0) + 1e-6;
    const to = (v: number, o: number, size: number) => (size + OVERSCAN - o) / s.k >= Math.min(v, size) - 1e-6;
    return from(x0, s.x) && from(y0, s.y) && to(x1, s.x, w) && to(y1, s.y, h);
  }

  /** Where the point `p` of the view `s` is now. */
  follow(p: readonly number[], s: Snapshot): P {
    return this.toScreen([(p[0]! - s.x) / s.k, (p[1]! - s.y) / s.k]);
  }

  /**
   * The drawing as it was, not resized. Panned: every label stays; zoomed as well when it is
   * labeled at zoom levels (`levels`). Otherwise those that sit at their item stay then, unless
   * a more important one has no other place; a name out on a leader is free to take a better
   * place, as the room has changed.
   */
  pinSince(s: Snapshot, levels: boolean): Pin | undefined {
    if (s.w !== this.w || s.h !== this.h) return undefined;
    return s.k === this.k || levels ? true : "yield";
  }
}
