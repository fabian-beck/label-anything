/**
 * The playground: one scene at a time, its items solved by the chosen engine in a worker,
 * the labels drawn with smooth transitions (LabelMotion) on a canvas.
 *
 * Solves: a *cold* solve (no warm start) after an option changed; *warm* solves while
 * things move (the previous result as `warm_start`, the short moving budget, at most
 * `maxRate` per second, only the newest problem counts); one *settle* solve when the
 * motion stops (warm start, the full budget, a lower stability weight, so that the labels
 * that a better place awaits move there). A map that is zoomed is labeled at zoom levels on
 * the way (levels.ts), and once more for its view when the zoom ends. Results of a problem
 * that is out of date are dropped. Once things are at rest, only the last result is shown, in
 * one transition (`#present`).
 */
import type { LabelProblem, LabelResult, RgbaPixels } from "@label-anything/core";
import { LabelMotion } from "@label-anything/extras";
import { AGGRESSIVENESS, DEFAULTS, PRESETS } from "../../core/src/generated/spec-data.js";
import { linkedOptions, SECTIONS, type Control, type Section } from "./controls.js";
import { ENGINE_NAMES, Engines, type EngineId, type Solved } from "./engines.js";
import { ZoomLevels, levelOf, scaleOf, type Kept } from "./levels.js";
import { drawBoxes, drawCandidates, drawHighlight, drawLabels, drawNaive, drawObstacles, drawOmitted, labelAt, type Candidate, type Placement } from "./render.js";
import type { PanZoom, Snapshot } from "./scenes/panzoom.js";
import type { Anchors, PointerInfo, Scene, SceneHost } from "./scenes/scene.js";
import { CodeView } from "./ui/code.js";
import { h, icon } from "./ui/dom.js";
import { Inspector } from "./ui/inspector.js";
import { Panel, type PanelModel } from "./ui/panel.js";
import { deepEqual, fromBase64Url, getPath, isObject, merge, mergeAll, round2, setPath, toBase64Url, warmPlacement, wheelOctaves, type Obj } from "./util.js";
import { VIEW_DEFAULTS, type View } from "./view.js";

type SolveKind = "cold" | "warm" | "settle";

/** One solve's record for the statistics. */
export interface Solve {
  kind: SolveKind;
  engine: EngineId;
  runtime: number;
  roundTrip: number;
  placed: number;
  total: number;
  moved: number | undefined;
  at: number;
}

/** The engine defaults as a tree (DEFAULTS is a flat map of dotted keys). */
const DEFAULT_TREE: Obj = Object.entries(DEFAULTS).reduce<Obj>((acc, [k, v]) => setPath(acc, k, v), {});

/**
 * The defaults in effect under the options `top` (scene, user, JSON) and the preset's: those
 * of the table with the column of the aggressiveness level in force (spec §2.4).
 */
function defaultsFor(top: Obj, presetOpts: Obj): Obj {
  const level = [lookup(top, "placement.aggressiveness"), lookup(presetOpts, "placement.aggressiveness"),
    DEFAULTS["placement.aggressiveness"]].find((v) => typeof v === "string") as string;
  const column = AGGRESSIVENESS[level] ?? {};
  return Object.entries(column).reduce<Obj>((acc, [k, v]) => setPath(acc, k, v), DEFAULT_TREE);
}

/** What a solve answered: its result, and the problem, the snapshot and the anchors it was for. */
interface Answer {
  kind: SolveKind;
  result: LabelResult;
  problem: LabelProblem;
  snapshot: unknown;
  anchors: Anchors;
}

/** A drawing in which nothing has moved for this long (ms) is at rest. */
const REST = 60;
/** The wheel's steps are taken over about this time (ms, an exponential decay), so that the zoom glides. */
const WHEEL_GLIDE = 45;

/** Settings that change only the drawing (no solve). */
const DRAW_ONLY = new Set(["labelStyle", "showBoxes", "showOmitted", "showObstacles", "compare", "speed"]);
/** View settings of the label transitions. */
const MOTION = new Set(["transition", "moveDelay", "appearDelay", "holdTime", "collisions", "fadeJumps"]);

function motionOf(v: View, scene?: Scene): LabelMotion {
  return new LabelMotion({
    fans: scene?.zoom ? "follow" : "stay",
    duration: v.transition,
    moveDelay: v.moveDelay,
    appearDelay: v.appearDelay,
    holdTime: v.holdTime,
    collisions: v.collisions,
    jump: v.fadeJumps ? 2 : Infinity,
  });
}

export class App {
  readonly scenes: Scene[];
  scene!: Scene;
  engineId: EngineId = "wasm";
  view: View = { ...VIEW_DEFAULTS };
  /** The user's problem options per scene. */
  #overrides = new Map<string, Obj>();
  #json = new Map<string, string>();
  #jsonObj: Obj | null = null;
  #jsonError: string | null = null;
  #engineError: string | null = null;

  result: LabelResult | undefined;
  problem: LabelProblem | undefined;
  history: Solve[] = [];
  hover: string | null = null;
  selected: string | null = null;

  #engines: Engines;
  #motion = motionOf(VIEW_DEFAULTS);
  #version = 0;
  #inFlight = false;
  #coldPending = true;
  /** Something has moved since the last solve, and since the last one at rest (`#final`). */
  #positionsDirty = false;
  #due = false;
  /** The latest answer, which the next solve starts from; the one shown (`result`); the last one, at rest, before it shows. */
  #solved: Answer | null = null;
  #shown: Answer | null = null;
  #final: Answer | null = null;
  /** The labels of the map at its zoom levels. */
  #levels = new ZoomLevels();
  /** What is left to zoom of the wheel's steps (in octaves), about the point (x, y). */
  #wheel: { x: number; y: number; left: number } | null = null;
  #lastStart = -1e9;
  #lastMoveAt = -1e9;
  #redraw = true;
  #dragging = false;
  #dividerDrag = false;
  #compareX = 0.5;
  #last = 0;
  #size = { w: 800, h: 600, dpr: 1 };
  #wasmFailed = false;
  #toastTimer = 0;
  #pointers = new Map<number, { x: number; y: number }>();
  /** Two fingers on a drawing that zooms: their distance and the point between them. */
  #pinch: { d: number; x: number; y: number } | null = null;
  #down: { x: number; y: number; id: number } | null = null;

  #canvas: HTMLCanvasElement;
  #ctx: CanvasRenderingContext2D;
  #panel: Panel;
  #inspector: Inspector;
  #code: CodeView;
  #tab = "options";
  #hashTimer = 0;
  #inspectTimer = 0;
  #titleTimer = 0;
  /** The overlay rectangles of the last problem, by element. */
  #hudCache = new Map<string, number[]>();
  /** A solve from the current labels at rest (the overlays changed). */
  #warmPending = false;
  #wasPlaying = false;

  constructor(scenes: Scene[], base: URL) {
    this.scenes = scenes;
    this.#engines = new Engines(base);
    this.#canvas = document.getElementById("stage") as HTMLCanvasElement;
    this.#ctx = this.#canvas.getContext("2d")!;
    this.#panel = new Panel(document.getElementById("panel-options")!, this.#panelModel());
    this.#inspector = new Inspector(document.getElementById("panel-inspect")!, this);
    this.#code = new CodeView(document.getElementById("panel-code")!, this);
  }

  // --- start ----------------------------------------------------------------------

  /** Loads the engines and the first scene, and draws when the label `font` is there too. */
  async start(font: Promise<unknown>): Promise<void> {
    this.#bindChrome();
    this.#bindPointer();
    new ResizeObserver(() => this.#resize()).observe(document.getElementById("stage-wrap")!);
    this.#measure();
    const fromHash = this.#readHash();
    // load the WebAssembly engine in the background, then the TypeScript one: it takes over
    // if the first fails
    void this.#engines
      .warmUp("wasm")
      .catch((e) => this.#wasmUnavailable(e))
      .then(() => this.#engines.warmUp("ts"))
      .catch(() => undefined);
    await Promise.all([this.selectScene(fromHash?.scene ?? this.scenes[0]!.id, fromHash ?? undefined), font]);
    requestAnimationFrame((t) => this.#loop(t));
  }

  get host(): SceneHost {
    return {
      asset: (path) => new URL(`data/${path}`, document.baseURI).href,
      invalidate: () => this.#invalidate(),
      moved: () => {
        this.#positionsDirty = this.#due = true;
        this.#lastMoveAt = performance.now();
        this.#redraw = true;
      },
      toast: (text) => this.toast(text, "info"),
    };
  }

  async selectScene(id: string, state?: HashState): Promise<void> {
    const scene = this.scenes.find((s) => s.id === id) ?? this.scenes[0]!;
    if (this.scene) this.scene.playing = false;
    this.scene = scene;
    this.view = { ...this.#sceneView(), ...(state?.view ?? {}) };
    if (state?.overrides) this.#overrides.set(scene.id, state.overrides);
    if (state?.json !== undefined) this.view.customJson = state.json;
    else this.view.customJson = this.#json.get(scene.id) ?? "";
    this.#parseJson();
    this.#motion = motionOf(this.view, scene);
    this.#forget();
    this.#wheel = null;
    this.history = [];
    this.hover = this.selected = null;
    scene.select?.(null);
    document.querySelectorAll<HTMLButtonElement>("#scenes button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.scene === scene.id)));
    this.#renderTitle();
    this.toast("Loading…", "info", 0);
    await scene.load(this.host);
    if (state?.params) for (const [k, v] of Object.entries(state.params)) scene.setParam(k, v);
    scene.resize(this.#size.w, this.#size.h);
    this.#hideToast();
    this.#canvas.className = scene.cursor ?? "";
    this.#renderPanel();
    this.#renderTransport();
    this.#renderCredits();
    this.#invalidate();
    if (scene.animated) this.setPlaying(true);
  }

  // --- options ------------------------------------------------------------------------

  get overrides(): Obj {
    return this.#overrides.get(this.scene.id) ?? {};
  }

  /** The playground settings the scene starts with: the defaults, then the scene's own. */
  #sceneView(): View {
    return { ...VIEW_DEFAULTS, ...this.scene.view };
  }

  /** `top` (the options of scene, user and JSON) over its preset's over the engine defaults. */
  #withDefaults(top: Obj): Obj {
    const preset = typeof top.preset === "string" ? top.preset : "auto";
    const presetOpts = (PRESETS[preset]?.options ?? {}) as Obj;
    return mergeAll<Obj>(defaultsFor(top, presetOpts), presetOpts, top);
  }

  /** The problem options in effect, without items: defaults ← preset ← scene ← user ← JSON. */
  effectiveOptions(): Obj {
    return this.#withDefaults(mergeAll<Obj>(this.scene.options(), this.overrides, this.#jsonObj ?? {}));
  }

  /** The value in effect without the user's override of `key`. */
  #baseValue(key: string): unknown {
    return lookup(this.#withDefaults(mergeAll<Obj>(this.scene.options(), setPath(this.overrides, key, undefined))), key);
  }

  #panelModel(): PanelModel {
    return {
      get: (key) => this.getValue(key),
      changed: (key) => {
        if (key.startsWith("view.")) {
          const k = key.slice(5) as keyof View;
          const base = this.#sceneView()[k];
          return k === "customJson" ? this.view.customJson.trim() !== "" : !deepEqual(this.view[k], base);
        }
        if (key.startsWith("param.")) return false;
        return getPath(this.overrides, key) !== undefined;
      },
      set: (key, value) => this.setValue(key, value),
      reset: (key) => this.resetValue(key),
      isProblemKey: (key) => !key.startsWith("view.") && !key.startsWith("param."),
      jsonStatus: () => {
        if (this.#jsonError) return { ok: false, text: this.#jsonError };
        if (this.#engineError) return { ok: false, text: this.#engineError };
        if (!this.view.customJson.trim()) return null;
        const warnings = this.result?.warnings ?? [];
        if (warnings.length) return { ok: false, text: `Added, with a warning. ${warnings.map((w) => `${w.pointer}: ${w.message}`).join("; ")}` };
        return { ok: true, text: "Added to the problem." };
      },
    };
  }

  getValue(key: string): unknown {
    if (key.startsWith("view.")) return this.view[key.slice(5) as keyof View];
    if (key.startsWith("param.")) return this.scene.params[key.slice(6)];
    if (key.startsWith("scene.")) {
      const c = this.scene.classes;
      if (key === "scene.hasPoints") return c.includes("points");
      if (key === "scene.hasLines") return c.includes("lines");
      if (key === "scene.hasInk") return c.includes("ink");
      return undefined;
    }
    return lookup(this.effectiveOptions(), key);
  }

  setValue(key: string, value: unknown): void {
    if (key.startsWith("view.")) {
      const k = key.slice(5) as keyof View;
      (this.view as unknown as Obj)[k] = value;
      if (MOTION.has(k)) this.#motion = motionOf(this.view, this.scene);
      if (k === "customJson") {
        this.#json.set(this.scene.id, String(value));
        this.#parseJson();
      }
      if (k === "warmStart" || k === "pin") this.#levels = new ZoomLevels();
      if (DRAW_ONLY.has(k)) this.#redraw = true;
      else if (k === "showCandidates" || k === "customJson" || k.startsWith("budget")) this.#invalidate();
    } else if (key.startsWith("param.")) {
      this.scene.setParam(key.slice(6), value);
      this.#renderTransport();
      this.#invalidate();
    } else {
      const same = deepEqual(value, this.#baseValue(key));
      this.#overrides.set(this.scene.id, setPath(this.overrides, key, same ? undefined : value));
      this.#invalidate();
    }
    this.#panel.update();
    this.#saveHash();
  }

  resetValue(key: string): void {
    if (key.startsWith("view.")) {
      const k = key.slice(5) as keyof View;
      this.setValue(key, this.#sceneView()[k]);
      return;
    }
    this.#overrides.set(this.scene.id, setPath(this.overrides, key, undefined));
    this.#invalidate();
    this.#panel.update();
    this.#saveHash();
  }

  resetAll(): void {
    this.#overrides.delete(this.scene.id);
    this.#json.delete(this.scene.id);
    this.view = this.#sceneView();
    this.#parseJson();
    this.#motion = motionOf(this.view, this.scene);
    this.#invalidate();
    this.#panel.update();
    this.#renderTransport();
    this.#saveHash();
  }

  #parseJson(): void {
    const text = this.view.customJson.trim();
    this.#jsonError = null;
    this.#jsonObj = null;
    if (!text) return;
    try {
      const v: unknown = JSON.parse(text);
      if (!isObject(v)) throw new Error("expected an object, e.g. { \"leaders\": { \"style\": \"curved\" } }");
      this.#jsonObj = v;
    } catch (e) {
      this.#jsonError = `Not valid JSON: ${(e as Error).message}`;
    }
  }

  // --- problems and solves ---------------------------------------------------------

  /** The problem for the current positions (`level`: of a map at this zoom level, in its view of now). */
  buildProblem(kind: SolveKind, moving: boolean, level: number | null = null): { problem: LabelProblem; raster?: RgbaPixels } {
    const s = this.scene;
    const top = mergeAll<Obj>({ canvas: { width: round2(this.#size.w), height: round2(this.#size.h) } }, s.options(), this.overrides);
    const p: Obj = { ...top, items: s.items() };
    let obstacles = s.obstacles?.() as Obj | undefined;
    const hud = this.view.avoidHud ? this.#hudRects() : [];
    if (hud.length) {
      // the controls drawn over the canvas are obstacles too: labels keep off them
      const vector = [...(((obstacles?.vector as unknown[]) ?? []) as Obj[]), { class: "overlay", rects: hud }];
      obstacles = { ...obstacles, vector };
      p.avoid = merge({ label: { overlay: "hard" }, leader: { overlay: 1 } }, p.avoid);
    }
    if (obstacles) p.obstacles = merge(obstacles, top.obstacles);
    const json = this.#jsonObj ?? {};
    if (getPath(this.overrides, "solver.time_budget_ms") === undefined && getPath(json, "solver.time_budget_ms") === undefined) {
      p.solver = { ...(p.solver as Obj | undefined), time_budget_ms: moving ? this.view.budgetMoving : this.view.budgetRest };
    }
    if (kind !== "cold" && this.view.warmStart && this.#solved) p.warm_start = this.#warmStart(kind, level);
    if (kind === "settle") {
      const stability = lookup(this.effectiveOptions(), "weights.stability");
      p.weights = { ...(p.weights as Obj | undefined), stability: round2((typeof stability === "number" ? stability : 1) * 0.3) };
    }
    // (the inspector says what is in the way of an omitted label)
    const include = this.view.showCandidates && !moving ? ["explanations", "candidates"] : ["explanations"];
    p.output = { ...(p.output as Obj | undefined), include };
    const problem = merge(p, json) as unknown as LabelProblem;
    return { problem, raster: s.raster?.() };
  }

  /** The labels to start from: the latest ones, on a map also those of its zoom levels. */
  #warmStart(kind: SolveKind, level: number | null): Obj {
    const s = this.scene;
    const { result, snapshot: at } = this.#solved!;
    // a view that only moved since the labels were placed: they are pinned, none moves.
    // Zoomed: those that sit at their items are (the scene says which)
    let pin = kind === "warm" && this.view.pin && at !== undefined ? s.pinSince?.(at) : undefined;
    let labels = result.placements.map((p) => ({ p, at: at as Snapshot }));
    if (level !== null) {
      const from = this.#levels.start(level, labels);
      labels = from.labels;
      pin = from.yields ? "yield" : true;
    } else if (pin && this.#map) labels = this.#levels.within(levelOf(this.#map.k), labels);
    // (as the room has changed, a label on a leader is free to take a better place, and one
    // outside an area that it fits into now starts anew)
    const zoomedIn = ({ at: v }: Kept): boolean => level !== null ? v.k < scaleOf(level) * 0.999 : pin === "yield";
    const free = (l: Kept): boolean => Boolean(l.p.placed && l.p.leader) && zoomedIn(l);
    return {
      ...(pin ? { pin } : {}),
      placements: labels
        .filter((l) => !(zoomedIn(l) && s.outgrown?.(l.p, l.at)))
        .map((l) => ({ ...warmPlacement(l.p, s.anchorNow?.(l.p, l.at), s.anchorOf?.(l.p, l.at)), ...(free(l) ? { pin: false } : {}) })),
    };
  }

  /** The map that is labeled at zoom levels: its labels are pinned as it moves. */
  get #map(): PanZoom | undefined {
    return this.view.pin && this.view.warmStart ? this.scene.map : undefined;
  }

  #invalidate(): void {
    this.#levels = new ZoomLevels();
    this.#version++;
    this.#coldPending = true;
    this.#redraw = true;
  }

  /** Nothing moves any more: neither the items nor the view. */
  #resting(now: number): boolean {
    return !this.scene.playing && now - this.#lastMoveAt > REST;
  }

  #schedule(now: number): void {
    if (this.#inFlight || this.#final) return;
    const rest = this.#resting(now);
    if (this.#coldPending) {
      this.#coldPending = this.#positionsDirty = false;
      if (rest) this.#warmPending = false;
      // (started while things move, it is not the last one, whatever comes next)
      this.#due = !rest;
      this.#solve("cold", rest);
      return;
    }
    if (this.#warmPending) {
      this.#warmPending = false;
      this.#levels = new ZoomLevels();
      this.#positionsDirty = this.#due = true;
    }
    const gap = this.view.maxRate >= 60 ? 0 : 1000 / this.view.maxRate;
    if (rest ? !this.#due : !this.#positionsDirty || now - this.#lastStart < gap) return;
    const map = this.#map;
    if (map && this.#solved) {
      const last = this.#solved.snapshot as Snapshot;
      const level = this.#levels.next(map.k, last.k);
      if (level !== null) {
        this.#solve("warm", false, level);
        return;
      }
      // being zoomed: the labels of its level do, where they are known
      if (!rest && map.k !== last.k && map.within(last)) return;
    }
    this.#positionsDirty = false;
    if (rest) this.#due = false;
    // (pinned labels stay where they are: they are not freed to settle)
    const pinned = this.view.pin && this.#solved && this.scene.pinSince?.(this.#solved.snapshot) !== undefined;
    this.#solve(rest && this.view.settle && this.view.warmStart && !pinned ? "settle" : "warm", rest);
  }

  /**
   * Shows the results. While something moves, each one, with the delays of the transitions.
   * At rest only the last one, in one transition: until it is there, no label starts to change.
   */
  #present(now: number): void {
    const rest = this.#resting(now);
    const f = this.#final;
    if (f && !rest && f.kind !== "cold") {
      // something moves again: the next results replace it
      this.#final = null;
      this.#positionsDirty = this.#due = true;
    } else if (f) {
      this.#final = null;
      this.#solved = f;
      this.#show(f);
      if (rest) this.#motion.settle(now);
    }
    if (!rest && this.#solved && this.#solved !== this.#shown) this.#show(this.#solved);
    this.#motion.hold(rest && (this.#due || this.#inFlight || this.#final !== null), now);
  }

  #show(a: Answer): void {
    this.#shown = a;
    this.result = a.result;
    this.problem = a.problem;
    const before = new Map(this.scene.anchors());
    this.scene.onResult?.(a.result, a.snapshot);
    // (a label's place says which point of the drawing it goes with)
    this.#motion.rebase(before, this.scene.anchors());
    // (the points the labels go with, where the scene says them, as of this result)
    const anchors = new Map(a.anchors);
    if (this.scene.anchorOf) {
      for (const q of a.result.placements) {
        const at = this.scene.anchorOf(q, a.snapshot);
        if (at) anchors.set(q.id, [at[0]!, at[1]!]);
      }
    }
    this.#motion.target(a.result, anchors);
    this.#redraw = true;
    this.#renderStats();
    this.#panel.update();
    this.#refreshTabs();
  }

  /** Forgets every result: the next one appears at once, as the first. */
  #forget(): void {
    this.result = undefined;
    this.problem = undefined;
    this.#solved = this.#shown = this.#final = null;
  }

  /** Solves for the current view, at rest for the last time (`last`); `level`: for the map's view at this zoom level. */
  #solve(kind: SolveKind, last: boolean, level: number | null = null): void {
    const map = this.scene.map;
    // (the first level is the whole map in its place, also while fingers hold it elsewhere)
    if (level !== null && map && (map.k !== scaleOf(level) || (level === 0 && (map.x !== 0 || map.y !== 0)))) {
      map.at(map.atLevel(level), () => this.#solve(kind, last, level));
      return;
    }
    let built: { problem: LabelProblem; raster?: RgbaPixels };
    try {
      built = this.buildProblem(kind, !last, level);
    } catch (e) {
      this.toast(`Could not build the problem: ${(e as Error).message}`, "error");
      return;
    }
    const version = this.#version;
    const levels = this.#levels;
    // (the whole map labeled afresh is its first level)
    if (kind === "cold" && this.#map?.k === 1) level = 0;
    const anchors = new Map(this.scene.anchors());
    const snapshot = this.scene.snapshot?.();
    const engine = this.#wasmFailed ? "ts" : this.engineId;
    const sceneId = this.scene.id;
    this.#inFlight = true;
    this.#lastStart = performance.now();
    this.#busy(true);
    this.#engines.place(engine, built.problem, built.raster).then(
      ({ result, roundTrip }) => {
        this.#inFlight = false;
        this.#busy(false);
        if (sceneId !== this.scene.id) return;
        if (version !== this.#version && this.result) return; // options changed meanwhile
        this.#engineError = null;
        this.#hideToast();
        if (level !== null) {
          levels.keep(level, result, snapshot as Snapshot);
          const s = this.#solved;
          if (s && (snapshot as Snapshot).k < (s.snapshot as Snapshot).k) result = levels.lasting(result, level, s.result);
        }
        const answer: Answer = { kind, result, problem: built.problem, snapshot, anchors };
        if (last) this.#final = answer;
        else this.#solved = answer;
        const st = result.stats;
        this.history.push({
          kind, engine, runtime: st.runtime_ms, roundTrip, placed: st.placed, total: st.total,
          moved: st.flicker?.mean_displacement, at: performance.now(),
        });
        if (this.history.length > 240) this.history.splice(0, this.history.length - 240);
        if (this.view.customJson.trim()) this.#panel.update(); // the engine's warnings about it
      },
      (err: unknown) => {
        this.#inFlight = false;
        this.#busy(false);
        if (sceneId !== this.scene.id) return;
        const errors = (err as { errors?: { pointer?: string; code: string; message: string }[] }).errors;
        const text = errors?.length
          ? errors.slice(0, 3).map((e) => `${e.pointer || "/"}: ${e.message}`).join("; ")
          : String((err as Error)?.message ?? err);
        if (engine === "wasm" && /WebAssembly module did not load/.test(text)) {
          this.#wasmUnavailable(err);
          this.#coldPending = true;
          return;
        }
        this.#engineError = `The engine rejected the problem: ${text}`;
        this.toast(this.#engineError, "error");
        this.#panel.update();
      },
    );
  }

  /** Solve the current problem with both engines and compare the placements. */
  async compareEngines(): Promise<{ wasm: Solved; ts: Solved } | null> {
    if (!this.scene) return null;
    const built = this.buildProblem("cold", false);
    const wasm = await this.#engines.place("wasm", built.problem, built.raster);
    const ts = await this.#engines.place("ts", built.problem, built.raster);
    return { wasm, ts };
  }

  #wasmUnavailable(e: unknown): void {
    if (this.#wasmFailed) return;
    this.#wasmFailed = true;
    const sel = document.getElementById("engine") as HTMLSelectElement;
    const opt = sel.querySelector<HTMLOptionElement>('option[value="wasm"]');
    if (opt) {
      opt.disabled = true;
      opt.textContent = "WebAssembly (unavailable)";
    }
    sel.value = "ts";
    this.engineId = "ts";
    console.warn("WebAssembly engine unavailable:", e);
    this.toast("The WebAssembly engine could not be loaded, so the TypeScript engine solves.", "info");
  }

  // --- the frame loop --------------------------------------------------------------

  #loop(now: number): void {
    const dt = Math.min(50, Math.max(0, now - this.#last));
    this.#last = now;
    if (this.scene) {
      this.#glide(dt);
      if (this.scene.playing && this.scene.step(dt * this.view.speed)) {
        this.#positionsDirty = this.#due = true;
        this.#lastMoveAt = now;
        this.#redraw = true;
      }
      if (this.scene.playing !== this.#wasPlaying) {
        // the scene started or stopped by itself (a layout that came to rest, a drag)
        this.#wasPlaying = this.scene.playing;
        this.#due = true;
        // (its labels take the room of the title now, not when it would go by itself)
        if (!this.scene.playing) this.#fadeTitle();
        this.#renderTransport();
      }
      this.#present(now);
      this.#schedule(now);
      if (this.#redraw || this.#motion.moving) {
        this.#redraw = false;
        this.#render(now);
      }
    }
    requestAnimationFrame((t) => this.#loop(t));
  }

  /** Zooms by the wheel's share of a frame of `dt` ms. */
  #glide(dt: number): void {
    const w = this.#wheel;
    if (!w) return;
    const step = Math.abs(w.left) < 0.002 ? w.left : w.left * (1 - Math.exp(-dt / WHEEL_GLIDE));
    w.left -= step;
    if (w.left === 0) this.#wheel = null;
    this.scene.zoom?.(w.x, w.y, 2 ** step);
  }

  #render(now: number): void {
    const ctx = this.#ctx;
    const { w, h, dpr } = this.#size;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const s = this.scene;
    const placed = new Set((this.result?.placements ?? []).filter((p) => p.placed).map((p) => p.id));
    const state = { hover: this.hover, selected: this.selected, placed };
    s.draw(ctx, "background", state);
    if (this.view.showObstacles) drawObstacles(ctx, this.problem?.obstacles as { vector?: unknown[] } | undefined);
    s.draw(ctx, "marks", state);
    const anchors = s.anchors();
    const frame = this.#motion.frame(anchors, now);
    const focus = this.selected ?? this.hover;
    const blockers = new Set(this.#blockers(focus));
    if (this.view.compare) {
      const x = this.#compareX * w;
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, x, h);
      ctx.clip();
      drawNaive(ctx, this.#naiveItems(), this.#fontSize());
      ctx.restore();
      ctx.save();
      ctx.beginPath();
      ctx.rect(x, 0, w - x, h);
      ctx.clip();
      drawLabels(ctx, frame.result, this.view.labelStyle, frame.opacity, frame.leaderOpacity, undefined, (id) => this.scene?.labelColor?.(id));
      ctx.restore();
      drawDivider(ctx, x, h);
    } else {
      drawLabels(ctx, frame.result, this.view.labelStyle, frame.opacity, frame.leaderOpacity, undefined, (id) => this.scene?.labelColor?.(id));
    }
    if (this.view.showBoxes) drawBoxes(ctx, frame.result);
    if (this.view.showOmitted && this.result) drawOmitted(ctx, this.result, anchors);
    if (this.view.showCandidates && this.selected && this.result?.candidates) {
      const cands = (this.result.candidates as Candidate[]).filter((c) => c.id === this.selected);
      drawCandidates(ctx, cands, frame.result.placements.find((p) => p.id === this.selected));
    }
    const byId = new Map(frame.result.placements.map((p) => [p.id, p]));
    for (const id of blockers) drawHighlight(ctx, byId.get(id), "#c62828", 2);
    if (this.hover && this.hover !== this.selected) drawHighlight(ctx, byId.get(this.hover), "rgba(57, 73, 171, 0.55)", 1.5);
    if (this.selected) drawHighlight(ctx, byId.get(this.selected));
  }

  /** The placed labels in the way of an omitted item (`blocked_by`). */
  #blockers(id: string | null): string[] {
    if (!id || !this.result) return [];
    const p = this.result.placements.find((q) => q.id === id);
    return !p || p.placed ? [] : (p.blocked_by ?? []);
  }

  #fontSize(): number {
    const v = this.getValue("defaults.font.size");
    return typeof v === "number" ? v : 12;
  }

  #naiveItems(): { id: string; text: string; x: number; y: number; r: number }[] {
    const out: { id: string; text: string; x: number; y: number; r: number }[] = [];
    const anchors = this.scene.anchors();
    for (const it of this.scene.items()) {
      const id = it.id ?? "";
      const a = anchors.get(id);
      const lab = it.label as { type: string; text?: string };
      if (!a || lab.type !== "text" || !lab.text) continue;
      const anchor = it.anchor as { type: string; x?: number; y?: number; mark?: { shape?: string; r?: number; w?: number } };
      const [x, y, r] = anchor.type === "point" ? [anchor.x ?? a[0], anchor.y ?? a[1], anchor.mark?.r ?? (anchor.mark?.w ?? 4) / 2] : [...a, 2];
      out.push({ id, text: lab.text, x, y, r });
    }
    return out;
  }

  // --- pointer -------------------------------------------------------------------------

  #bindPointer(): void {
    const c = this.#canvas;
    const info = (e: PointerEvent): PointerInfo => {
      const r = c.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top, touch: e.pointerType === "touch" };
    };
    c.addEventListener("pointerdown", (e) => {
      const p = info(e);
      this.#wheel = null;
      this.#fadeTitle();
      this.#pointers.set(e.pointerId, { x: p.x, y: p.y });
      c.setPointerCapture(e.pointerId);
      if (this.#pointers.size >= 2 && this.scene.zoom) {
        this.#pinch = this.#fingers();
        this.#down = null;
        return;
      }
      this.#down = { x: p.x, y: p.y, id: e.pointerId };
      if (this.view.compare && Math.abs(p.x - this.#compareX * this.#size.w) < (p.touch ? 18 : 8)) {
        this.#dividerDrag = true;
        return;
      }
      if (this.scene.pointerDown?.(p)) {
        this.#dragging = true;
        c.classList.add("grabbing");
      }
    });
    c.addEventListener("pointermove", (e) => {
      const p = info(e);
      if (this.#pointers.has(e.pointerId)) this.#pointers.set(e.pointerId, { x: p.x, y: p.y });
      if (this.#pinch) {
        const [from, to] = [this.#pinch, this.#fingers()];
        this.scene.zoom?.(to.x, to.y, to.d / from.d, [from.x, from.y]);
        this.#pinch = to;
        return;
      }
      if (this.#dividerDrag) {
        this.#compareX = Math.min(0.98, Math.max(0.02, p.x / this.#size.w));
        this.#redraw = true;
        return;
      }
      if (this.#dragging) {
        this.scene.pointerMove?.(p);
        return;
      }
      this.#setHover(this.#hitAt(p.x, p.y));
    });
    const end = (e: PointerEvent) => {
      const p = info(e);
      this.#pointers.delete(e.pointerId);
      if (this.#pinch) {
        // (the fingers left go on from where they are now)
        this.#pinch = this.#pointers.size >= 2 ? this.#fingers() : null;
        const [left] = this.#pointers.values();
        if (!this.#pinch && this.#dragging && left) this.scene.pointerDown?.({ ...left, touch: p.touch });
        return;
      }
      const click = this.#down && this.#down.id === e.pointerId && Math.hypot(p.x - this.#down.x, p.y - this.#down.y) < 5;
      this.#down = null;
      if (this.#dividerDrag) {
        this.#dividerDrag = false;
        return;
      }
      if (this.#dragging) {
        this.#dragging = false;
        c.classList.remove("grabbing");
        this.scene.pointerUp?.(p);
        this.#lastMoveAt = performance.now();
      }
      if (click && e.type === "pointerup") this.select(this.#hitAt(p.x, p.y));
    };
    c.addEventListener("pointerup", end);
    c.addEventListener("pointercancel", end);
    c.addEventListener("pointerleave", () => this.#setHover(null));
    c.addEventListener(
      "wheel",
      (e) => {
        if (!this.scene.zoom) return;
        const r = c.getBoundingClientRect();
        this.#wheel = { x: e.clientX - r.left, y: e.clientY - r.top, left: (this.#wheel?.left ?? 0) + wheelOctaves(e) };
        e.preventDefault();
      },
      { passive: false },
    );
    c.addEventListener("keydown", (e) => {
      if (e.key === " " && this.scene.animated) {
        e.preventDefault();
        this.setPlaying(!this.scene.playing);
      }
      if (e.key === "Escape") this.select(null);
    });
  }

  /** The distance of the first two fingers and the point between them. */
  #fingers(): { d: number; x: number; y: number } {
    const [a, b] = [...this.#pointers.values()];
    return { d: Math.max(1, Math.hypot(a!.x - b!.x, a!.y - b!.y)), x: (a!.x + b!.x) / 2, y: (a!.y + b!.y) / 2 };
  }

  #hitAt(x: number, y: number): string | null {
    const frame = this.#motion.frame(this.scene.anchors(), performance.now());
    return labelAt(frame.result, x, y)?.id ?? this.scene.hit(x, y);
  }

  #setHover(id: string | null): void {
    if (id === this.hover) return;
    this.hover = id;
    this.#canvas.classList.toggle("pointer", id !== null);
    this.#redraw = true;
    this.#scheduleInspector();
  }

  select(id: string | null): void {
    this.selected = id;
    this.#redraw = true;
    this.#inspector.update();
    if (this.scene.select?.(id)) this.#warmPending = true;
    if (id && this.view.showCandidates && !this.result?.candidates) this.#invalidate();
  }

  placementOf(id: string): Placement | undefined {
    return this.result?.placements.find((p) => p.id === id);
  }

  setPlaying(on: boolean): void {
    if (!this.scene.animated) return;
    this.scene.playing = on;
    this.#lastMoveAt = performance.now();
    this.#due = true;
    this.#renderTransport();
  }

  // --- chrome ---------------------------------------------------------------------------

  #bindChrome(): void {
    const nav = document.getElementById("scenes")!;
    for (const s of this.scenes) {
      nav.appendChild(h("button", { type: "button", "data-scene": s.id, onclick: () => void this.selectScene(s.id).then(() => this.#saveHash()) }, s.title));
    }
    const sel = document.getElementById("engine") as HTMLSelectElement;
    sel.value = this.engineId;
    sel.addEventListener("change", () => {
      this.engineId = sel.value as EngineId;
      this.#invalidate();
    });
    const tabs = [...document.querySelectorAll<HTMLButtonElement>(".tabs button")];
    tabs.forEach((b, i) => {
      b.addEventListener("click", () => this.showTab(b.dataset.tab!));
      b.addEventListener("keydown", (e) => {
        const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
        if (!step) return;
        const next = tabs[(i + step + tabs.length) % tabs.length]!;
        next.focus();
        this.showTab(next.dataset.tab!);
      });
    });
    // a link to another scene on the page (or an edited address) switches the scene
    window.addEventListener("hashchange", () => {
      const st = this.#readHash();
      if (st && st.scene !== this.scene?.id) void this.selectScene(st.scene, st);
    });
  }

  showTab(tab: string): void {
    this.#tab = tab;
    document.querySelectorAll<HTMLButtonElement>(".tabs button").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.tab === tab)));
    document.querySelectorAll<HTMLElement>(".tabpanel").forEach((p) => (p.hidden = p.dataset.tab !== tab));
    this.#refreshTabs();
  }

  #refreshTabs(): void {
    if (this.#tab === "inspect") this.#scheduleInspector();
    if (this.#tab === "code") this.#code.update();
  }

  #scheduleInspector(): void {
    if (this.#tab !== "inspect" || this.#inspectTimer) return;
    this.#inspectTimer = window.setTimeout(() => {
      this.#inspectTimer = 0;
      this.#inspector.update();
    }, 120);
  }

  #renderPanel(): void {
    const sceneSection: Section = {
      id: "scene",
      title: this.scene.title,
      about: this.scene.about,
      note: this.scene.hint,
      open: true,
      controls: this.scene.controls.map((c) => ({ ...c, key: `param.${c.key}` }) as Control),
    };
    const toolbar = h(
      "div",
      { class: "toolbar" },
      h("button", { type: "button", onclick: () => this.resetAll(), title: "Every option back to the scene's values" }, "Reset options"),
      h("button", { type: "button", onclick: () => void this.#share(), title: "Copy a link to this scene with these options" }, "Copy link"),
    );
    this.#panel.render([sceneSection, ...SECTIONS], toolbar);
  }

  #renderTitle(): void {
    const el = document.getElementById("hud-title")!;
    const box = h("div", { class: "title" }, h("strong", {}, this.scene.title), h("span", {}, this.scene.hint));
    el.replaceChildren(box);
    clearTimeout(this.#titleTimer);
    // the hint fades after a while (or at the first gesture), freeing the drawing
    this.#titleTimer = window.setTimeout(() => this.#fadeTitle(), 7000);
  }

  #fadeTitle(): void {
    const box = document.querySelector("#hud-title .title");
    if (!box || box.classList.contains("gone")) return;
    box.classList.add("gone");
    // the labels may take the room: a solve from the current labels, not a fresh one
    if (this.view.avoidHud) this.#warmPending = true;
  }

  /** Rectangles of the controls over the drawing, in canvas px (4 px around each, out to 8 px steps). */
  #hudRects(): number[][] {
    const c = this.#canvas.getBoundingClientRect();
    const out: number[][] = [];
    const els = document.querySelectorAll<HTMLElement>("#hud-stats > *, #hud-transport > *, #hud-view > *, #hud-legend > *, #hud-title > .title:not(.gone)");
    const seen = new Set<string>();
    els.forEach((el) => {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return;
      const key = `${el.parentElement?.id}:${[...(el.parentElement?.children ?? [])].indexOf(el)}`;
      seen.add(key);
      const [x0, y0, x1, y1] = [r.left - c.left - 4, r.top - c.top - 4, r.right - c.left + 4, r.bottom - c.top + 4];
      // an overlay that changes a little (a digit of the statistics) keeps its rectangle:
      // obstacles that change at every solve would move the labels next to them
      const old = this.#hudCache.get(key);
      if (old && x0 >= old[0] && y0 >= old[1] && x1 <= old[0] + old[2] && y1 <= old[1] + old[3] && old[2] - (x1 - x0) <= 32 && old[3] - (y1 - y0) <= 16) {
        out.push(old);
        return;
      }
      const q = 8;
      const rect = [Math.floor(x0 / q) * q, Math.floor(y0 / q) * q, 0, 0];
      rect[2] = Math.ceil(x1 / q) * q - rect[0]!;
      rect[3] = Math.ceil(y1 / q) * q - rect[1]!;
      this.#hudCache.set(key, rect);
      out.push(rect);
    });
    for (const key of [...this.#hudCache.keys()]) if (!seen.has(key)) this.#hudCache.delete(key);
    return out;
  }

  #renderTransport(): void {
    const el = document.getElementById("hud-transport")!;
    const s = this.scene;
    const parts: HTMLElement[] = [];
    if (s.animated) {
      parts.push(
        h("button", { type: "button", "aria-pressed": String(s.playing), title: "Play or pause (space)", onclick: () => this.setPlaying(!s.playing) }, icon(s.playing ? "pause" : "play"), s.playing ? "Pause" : "Play"),
      );
      const speed = h("input", { type: "range", min: "-2", max: "2", step: "0.25", value: String(Math.log2(this.view.speed)), "aria-label": "Speed" }) as HTMLInputElement;
      const label = h("b", {}, `${this.view.speed}×`);
      speed.addEventListener("input", () => {
        this.view.speed = 2 ** Number(speed.value);
        label.textContent = `${Math.round(this.view.speed * 100) / 100}×`;
      });
      parts.push(h("label", { class: "speed" }, "Speed", speed, label));
    }
    parts.push(h("button", { type: "button", title: "Back to the start", onclick: () => { s.reset(); this.#motion.clear(); this.#forget(); this.#invalidate(); } }, icon("reset"), "Reset"));
    el.replaceChildren(...parts);
    const legend = document.getElementById("hud-legend")!;
    const entries = s.legend?.() ?? [];
    legend.replaceChildren(...(entries.length ? [h("div", { class: "legend-box" }, entries.map((e) => h("span", {}, h("i", { style: { background: e.color } }), e.label)))] : []));
    const view = document.getElementById("hud-view")!;
    view.replaceChildren(...(s.viewButtons?.() ?? []).map((b) => h("button", { type: "button", title: b.title, onclick: () => b.run() }, b.label)));
  }

  #renderStats(): void {
    const el = document.getElementById("hud-stats")!;
    const r = this.result;
    if (!r) return;
    const st = r.stats;
    const bad = st.hard_violations;
    const last = this.history[this.history.length - 1];
    el.replaceChildren(
      h(
        "div",
        { class: "chip", title: "Labels placed of the items, overlaps found by the engine's verification, solve time" },
        h("span", { class: "busy", id: "busy" }),
        h("span", {}, h("b", {}, String(st.placed)), ` / ${st.total} labels`),
        h("span", { class: "sep" }),
        h("span", { class: bad ? "bad" : "" }, bad ? `${bad} overlaps` : "no overlaps"),
        st.time_guard_hit ? h("span", { class: "bad", title: "The wall-clock guard stopped the search (see Inspect)" }, "guard") : null,
        h("span", { class: "sep" }),
        h("span", {}, h("b", {}, fmtMs(st.runtime_ms)), last ? h("span", { class: "engine-name" }, ` · ${ENGINE_NAMES[last.engine]}`) : ""),
      ),
    );
  }

  #busy(on: boolean): void {
    document.getElementById("busy")?.classList.toggle("on", on);
  }

  #renderCredits(): void {
    const el = document.getElementById("credits")!;
    el.innerHTML = `${this.scene.credits} <a href="https://github.com/fabian-beck/label-anything">Source</a> (MIT) · <a href="THIRD-PARTY-NOTICES.txt">Third-party notices</a>`;
  }

  toast(text: string, kind: "error" | "info" = "info", ms = 5000): void {
    const el = document.getElementById("banner")!;
    el.textContent = text;
    el.className = `banner ${kind === "info" ? "info" : ""}`;
    el.hidden = false;
    clearTimeout(this.#toastTimer);
    if (ms > 0) this.#toastTimer = window.setTimeout(() => this.#hideToast(), ms);
  }

  #hideToast(): void {
    const el = document.getElementById("banner")!;
    // an error stays while the engine rejects the problem
    if (el.className.includes("info") || !this.#engineError) el.hidden = true;
  }

  // --- size --------------------------------------------------------------------------------

  #measure(): boolean {
    const wrap = document.getElementById("stage-wrap")!;
    const w = Math.max(200, Math.floor(wrap.clientWidth));
    const hh = Math.max(200, Math.floor(wrap.clientHeight));
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    if (w === this.#size.w && hh === this.#size.h && dpr === this.#size.dpr) return false;
    this.#size = { w, h: hh, dpr };
    this.#canvas.width = Math.round(w * dpr);
    this.#canvas.height = Math.round(hh * dpr);
    return true;
  }

  #resize(): void {
    if (!this.#measure() || !this.scene) return;
    this.scene.resize(this.#size.w, this.#size.h);
    this.#invalidate();
  }

  // --- share links -----------------------------------------------------------------------

  #state(): HashState {
    const sceneView = this.#sceneView();
    const view: Partial<View> = {};
    for (const k of Object.keys(this.view) as (keyof View)[]) {
      if (k !== "customJson" && !deepEqual(this.view[k], sceneView[k])) (view as Obj)[k] = this.view[k];
    }
    const params: Obj = {};
    for (const c of this.scene.controls) params[c.key] = this.scene.params[c.key];
    return { scene: this.scene.id, overrides: this.overrides, view, params, json: this.view.customJson || undefined };
  }

  #saveHash(): void {
    clearTimeout(this.#hashTimer);
    this.#hashTimer = window.setTimeout(() => {
      const st = this.#state();
      const empty = Object.keys(st.overrides ?? {}).length === 0 && Object.keys(st.view ?? {}).length === 0 && !st.json;
      const hash = empty ? `#${st.scene}` : `#${st.scene}:${encodeState(st)}`;
      history.replaceState(null, "", hash);
    }, 300);
  }

  #readHash(): HashState | null {
    const m = /^#([a-z0-9-]+)(?::([A-Za-z0-9_-]+))?$/.exec(location.hash);
    if (!m) return null;
    const state: HashState = { scene: m[1]! };
    if (m[2]) {
      try {
        const v = JSON.parse(fromBase64Url(m[2])) as { o?: Obj; v?: Partial<View>; p?: Obj; j?: string };
        if (isObject(v.o)) state.overrides = linkedOptions(v.o);
        if (isObject(v.v)) state.view = v.v;
        if (isObject(v.p)) state.params = v.p;
        if (typeof v.j === "string") state.json = v.j;
      } catch {
        // an old or broken link: the scene with its defaults
      }
    }
    return state;
  }

  async #share(): Promise<void> {
    clearTimeout(this.#hashTimer);
    const st = this.#state();
    const url = `${location.origin}${location.pathname}#${st.scene}:${encodeState(st)}`;
    history.replaceState(null, "", url);
    try {
      await navigator.clipboard.writeText(url);
      this.toast("Link copied: it opens this scene with these options.", "info", 3000);
    } catch {
      this.toast("The link is in the address bar.", "info", 3000);
    }
  }
}

export interface HashState {
  scene: string;
  overrides?: Obj;
  view?: Partial<View>;
  params?: Obj;
  json?: string;
}

/** The part of a share link after the scene: options, view settings, scene parameters and extra JSON. */
function encodeState(st: HashState): string {
  return toBase64Url(JSON.stringify({ o: st.overrides, v: st.view, p: st.params, j: st.json }));
}

/** A dotted path in the effective options; map entries (`avoid.label.x`) fall back to `"*"`. */
function lookup(options: Obj, key: string): unknown {
  const v = getPath(options, key);
  if (v !== undefined) return v;
  const m = /^(avoid\.(?:label|leader))\.[^.]+$/.exec(key);
  if (m) return getPath(options, `${m[1]}.*`);
  return undefined;
}

function drawDivider(ctx: CanvasRenderingContext2D, x: number, h: number): void {
  ctx.save();
  ctx.strokeStyle = "#3949ab";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(x, 0);
  ctx.lineTo(x, h);
  ctx.stroke();
  ctx.fillStyle = "#3949ab";
  ctx.beginPath();
  ctx.roundRect?.(x - 9, h / 2 - 18, 18, 36, 6);
  ctx.fill();
  ctx.fillStyle = "#ffffff";
  ctx.font = "600 11px system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.fillText("⇆", x, h / 2 + 4);
  ctx.textAlign = "left";
  ctx.font = "600 12px system-ui, sans-serif";
  const tag = (text: string, tx: number, align: CanvasTextAlign) => {
    ctx.textAlign = align;
    const w = ctx.measureText(text).width + 12;
    const bx = align === "right" ? tx - w : tx;
    ctx.fillStyle = "rgba(57, 73, 171, 0.92)";
    ctx.beginPath();
    ctx.roundRect?.(bx, 56, w, 22, 5);
    ctx.fill();
    ctx.fillStyle = "#ffffff";
    ctx.fillText(text, align === "right" ? tx - 6 : tx + 6, 71);
  };
  tag("Every label at the top right", x - 14, "right");
  tag("Label Anything", x + 14, "left");
  ctx.restore();
}

function fmtMs(v: number): string {
  return v >= 100 ? `${Math.round(v)} ms` : `${v.toFixed(1)} ms`;
}
