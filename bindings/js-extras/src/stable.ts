/**
 * Stability across updates (pan, zoom, data changes): the previous result, re-anchored at
 * the items' new positions, becomes the next solve's `warm_start`, so labels keep their
 * side and only move when they must.
 */
import type { LabelProblem, LabelResult } from "@label-anything/core";

type WarmStart = NonNullable<LabelProblem["warm_start"]>;

/**
 * The point (px) that a label goes with. Where it has a `direction` (degrees), that of a line
 * there, the label turns with it.
 */
export type Anchor = readonly [x: number, y: number, direction?: number];
/** Anchors by id: a `Map`, or what gives them when it is asked. */
export interface Anchors extends Iterable<readonly [string, Anchor]> {
  get(id: string): Anchor | undefined;
}

/** Where a label is: its box, turned about its middle by `rotation` (degrees). */
interface Spot {
  box: { x: number; y: number; w: number; h: number };
  rotation?: number;
}

/** The spot of a label whose anchor went from `a` to `b`. Turned, it still reads from left to right, or upwards. */
export function moved({ box: { x, y, w, h }, rotation }: Spot, a: Anchor, b: Anchor): Spot {
  const turn = (b[2] ?? 0) - (a[2] ?? 0);
  if (!turn) return { box: { x: x + (b[0] - a[0]), y: y + (b[1] - a[1]), w, h }, ...(rotation !== undefined ? { rotation } : {}) };
  const [cos, sin] = [Math.cos((turn * Math.PI) / 180), Math.sin((turn * Math.PI) / 180)];
  const [mx, my] = [x + w / 2 - a[0], y + h / 2 - a[1]];
  const r = (rotation ?? 0) + turn;
  return {
    box: { x: b[0] + mx * cos - my * sin - w / 2, y: b[1] + mx * sin + my * cos - h / 2, w, h },
    rotation: r - 180 * Math.ceil((r - 80) / 180),
  };
}

/**
 * How a warm start pins the labels (`warm_start.pin`), so that they keep their places and
 * the solve only adds labels around them:
 *
 * - `true`: the view only moved, as a map that was panned. Every label stays, whatever
 *   its priority.
 * - `"yield"`: the view was zoomed or turned. The labels that sit at their items stay
 *   there, giving way only to a more important label that has no other place. A label on
 *   a leader was put aside for lack of room, which has changed: it is free to take a
 *   better place (and keeps its own where a move would gain too little).
 */
export type Pin = boolean | "yield";

type Placed = LabelResult["placements"][number];

/**
 * The entry of `warm_start` for a placed label whose anchor has moved by (`dx`, `dy`): its
 * box, turned as it was, with its leaders. A label is its box only with both: without them a
 * pinned label (`warm_start.pin`) is placed anew. A boundary label stays in its margin and
 * moves along it.
 */
export function moveLabel(p: Placed, dx: number, dy: number): WarmStart["placements"][number] {
  const { x, y, w, h } = p.box!;
  const l = p.leader;
  if (p.model === "boundary" && l) {
    // (its leader ends on the side of the box that faces the picture)
    const [px, py] = l.points[l.points.length - 1]!;
    const beside = Math.min(Math.abs(px! - x), Math.abs(px! - x - w));
    const above = Math.min(Math.abs(py! - y), Math.abs(py! - y - h));
    if (beside <= above) dx = 0;
    else dy = 0;
  }
  const move = (pts: readonly (readonly number[])[]) => pts.map((q): [number, number] => [q[0]! + dx, q[1]! + dy]);
  const lead = (l: NonNullable<Placed["leader"]>) => ({
    points: move(l.points),
    style: l.style,
    ...(l.curve ? { curve: move(l.curve) } : {}),
    ...(l.underline ? { underline: move(l.underline) } : {}),
    ...(l.stub ? { stub: true } : {}),
  });
  return {
    id: p.id,
    placed: true,
    box: { x: x + dx, y: y + dy, w, h },
    ...(p.model ? { model: p.model } : {}),
    ...(p.rotation ? { rotation: p.rotation } : {}),
    ...(l ? { leader: lead(l) } : {}),
    ...(p.leaders?.length ? { leaders: p.leaders.map(lead) } : {}),
  };
}

export class LabelMemory {
  #result: LabelResult | undefined;
  #anchors: ReadonlyMap<string, Anchor> = new Map();

  /** The last result and the anchor positions it was computed for. */
  get result(): LabelResult | undefined {
    return this.#result;
  }
  get anchors(): ReadonlyMap<string, Anchor> {
    return this.#anchors;
  }

  remember(result: LabelResult, anchors: Anchors): void {
    this.#result = result;
    this.#anchors = new Map(anchors);
  }

  clear(): void {
    this.#result = undefined;
    this.#anchors = new Map();
  }

  /**
   * `warm_start` for items now at `anchors`: each previous label box moved with its anchor,
   * with its rotation and its leader.
   * Items that were omitted stay omitted-preferred (`placed: false`); new items have no entry.
   * With `pin` the labels are pinned: they keep these boxes exactly where they still can,
   * and the solve only adds labels around them (see `Pin`).
   */
  warmStart(anchors: Anchors, pin?: Pin): WarmStart | undefined {
    const prev = this.#result;
    if (!prev) return undefined;
    const placements: WarmStart["placements"] = [];
    for (const p of prev.placements) {
      const a = this.#anchors.get(p.id);
      const b = anchors.get(p.id);
      if (!a || !b) continue;
      if (!p.placed || !p.box) {
        placements.push({ id: p.id, placed: false });
        continue;
      }
      placements.push({
        ...moveLabel(p, b[0] - a[0], b[1] - a[1]),
        // (along a line that has another direction there)
        ...(b[2] !== a[2] ? moved({ box: p.box, rotation: p.rotation }, a, b) : {}),
        ...(pin === "yield" && p.leader ? { pin: false } : {}),
      });
    }
    if (!placements.length) return undefined;
    return pin ? { pin, placements } : { placements };
  }
}
