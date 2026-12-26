/**
 * What a scene provides: its data as Label Anything items and obstacles, its default
 * options, a simulation that moves the items (optional), drawing, and pointer handling.
 * The app owns the engine, the options the user set, the labels and their motion.
 */
import type { LabelProblem, LabelResult, RgbaPixels } from "@label-anything/core";
import type { Pin } from "@label-anything/extras";
import type { Control } from "../controls.js";
import type { View } from "../view.js";
import type { PanZoom } from "./panzoom.js";

export type Item = LabelProblem["items"][number];
export type Anchors = Map<string, [number, number]>;

export interface SceneHost {
  /** URL of a file published with the playground (`data/...`). */
  asset(path: string): string;
  /** The scene's data or settings changed: solve again from scratch. */
  invalidate(): void;
  /** Items moved (by the scene itself, outside of `step`): solve again, warm-started. */
  moved(): void;
  /** Show a short message over the drawing. */
  toast(text: string): void;
}

/** Passed to `draw`: what the labels look like now, for scenes that highlight. */
export interface DrawState {
  hover: string | null;
  selected: string | null;
  /** Ids of items with a placed label in the latest result. */
  placed: ReadonlySet<string>;
}

export interface PointerInfo {
  x: number;
  y: number;
  /** Pointer events of a touch screen. */
  touch: boolean;
}

export interface Scene {
  readonly id: string;
  readonly title: string;
  /** One line under the title on the drawing: what to do. */
  readonly hint: string;
  /** What the scene shows of the engine, at the top of its section. */
  readonly about: string;
  /** Data credits shown under the panel (HTML). */
  readonly credits: string;
  /** Controls of the scene's own section (their keys are `params` keys). */
  readonly controls: Control[];
  /** Obstacle classes the scene sends besides the items (`points`, `lines`, `ink`): their avoidance controls show. */
  readonly classes: readonly string[];
  /** Playground settings this scene starts with (budgets, transitions, display). */
  readonly view?: Partial<View>;
  readonly params: Record<string, unknown>;
  /** A scene control changed. */
  setParam(key: string, value: unknown): void;

  /** Load data; called once, before the first `resize`. */
  load(host: SceneHost): Promise<void>;
  /** The drawing got this size (also right after `load`). */
  resize(width: number, height: number): void;

  /** Problem options of this scene (preset, models, leaders, priority, ...): merged under the user's. */
  options(): Record<string, unknown>;
  /** The items at their current positions. */
  items(): Item[];
  /** Obstacles besides the items (vector layers). */
  obstacles?(): LabelProblem["obstacles"] | undefined;
  /** Raster background pixels at canvas size (pictures). */
  raster?(): RgbaPixels | undefined;
  /** Current anchor positions by item id (labels follow them between solves). */
  anchors(): Anchors;
  /** The view of a map that is labeled at zoom levels while it is zoomed (`ZoomLevels`). */
  readonly map?: PanZoom | undefined;
  /** State taken when a problem is built, handed back with its result (e.g. the map's view). */
  snapshot?(): unknown;
  /**
   * How the labels keep their places since `snapshot` (`warm_start.pin`). `true`: the
   * view only moved, as a map that was panned, and every label stays. `"yield"`: the
   * view was zoomed, and the labels that sit at their items stay there unless a more
   * important one has no other place. The app then pins them: the solve only adds
   * labels, and no settle solve follows. `undefined`: no label is pinned.
   */
  pinSince?(snapshot: unknown): Pin | undefined;
  /**
   * The point of the drawing a label placed at `snapshot` goes with, where it was then
   * (default: its item's anchor, as the result has it); `anchors()` says where the points of
   * the latest result are at any time. A map gives a name inside its country the name's own
   * middle: it then keeps its place on the map when the map is zoomed.
   */
  anchorOf?(p: LabelResult["placements"][number], snapshot: unknown): readonly number[] | undefined;
  /**
   * Where that point is now: the app moves the label with it for the warm start. Otherwise the
   * engine does, by each item's reference point of the moment, which for an area is its pole:
   * a point that a small change of the outline can move far, and the label with it.
   */
  anchorNow?(p: LabelResult["placements"][number], snapshot: unknown): readonly [number, number] | undefined;
  /**
   * Whether a label placed at `snapshot` lies outside an area that has grown since, so that the
   * label fits inside now: the app then lets it go there, once, instead of keeping its place.
   */
  outgrown?(p: LabelResult["placements"][number], snapshot: unknown): boolean;
  /** A result arrived for the problem built at `snapshot`. */
  onResult?(result: LabelResult, snapshot: unknown): void;

  /** Has a simulation that `step` advances. */
  readonly animated: boolean;
  playing: boolean;
  /** Advance the simulation by `dt` ms (scaled by the speed); true when anything moved. */
  step(dt: number): boolean;
  /** Back to the scene's initial state. */
  reset(): void;

  /** Draw under the labels: `background` first, then `marks`. */
  draw(ctx: CanvasRenderingContext2D, layer: "background" | "marks", state: DrawState): void;
  /** The item whose mark is under the pointer. */
  hit(x: number, y: number): string | null;

  /** An item was selected (`null`: none); true when that changes the problem. */
  select?(id: string | null): boolean;

  /** Pointer handling; return true when the scene takes the gesture. */
  pointerDown?(p: PointerInfo): boolean;
  pointerMove?(p: PointerInfo): void;
  pointerUp?(p: PointerInfo): void;
  /**
   * Wheel or pinch zoom by `factor` around (x, y); true when handled. `from`: where that point
   * of the drawing was before (fingers that pinch also move it).
   */
  zoom?(x: number, y: number, factor: number, from?: [number, number]): boolean;
  /** Cursor over empty space (CSS class of the canvas). */
  readonly cursor?: "grab" | "crosshair";
  /** The text colour of an item's label (default: black), e.g. that of its line. */
  labelColor?(id: string): string | undefined;
  /** A color legend shown over the drawing (an obstacle like the other controls). */
  legend?(): { label: string; color: string }[];
  /** Extra buttons for the bottom-right corner of the drawing (zoom). */
  viewButtons?(): { label: string; title: string; run(): void }[];
}
