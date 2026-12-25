/**
 * Boundary labeling (spec §6.6): labels stacked in the canvas margins with leaders; port
 * of `rust/crates/la-core/src/boundary.rs`.
 *
 * Candidates are generated per item and side: the label is placed in the margin at the
 * height of its anchor (the joint assignment of slots happens in the solver's boundary
 * pass, which re-packs labels on each side without crossings).
 *
 * @module
 */

import { Cand, KEEP_BOX, type KeepFn, Kind, Leader, SIDE_BOUNDARY } from "./candidates.js";
import { P, Rect, dirOf } from "./geom/index.js";
import type { Variant } from "./labels.js";
import { leaderStart } from "./leaders.js";
import { clampf } from "./math.js";
import { type Item, LeaderStyle, type Model } from "./model/index.js";
import type { Obstacles } from "./obstacles.js";

export function sideCode(side: string): number {
  switch (side) {
    case "left":
      return 0;
    case "right":
      return 1;
    case "top":
      return 2;
    default:
      return 3;
  }
}

/** The label area used for boundary slots. */
export function slotArea(model: Model, obs: Obstacles): Rect | null {
  return obs.labelArea ?? model.canvas;
}

/** The directions into the label of a column, by side. */
const INTO = [new P(-1, 0), new P(1, 0), new P(0, -1), new P(0, 1)];
/** The way from a port to the middle of its label (`Variant.fromPort`). */
const TO_MIDDLE = new Float64Array(2);

/**
 * Build the leader of a label of variant `v` with the box `rect` in a column along `side`. Its
 * port `port` is the middle of the side of the box that faces the picture; on a label with a
 * shape, a leader without a bend ends where the way from there straight into the label meets
 * the shape.
 */
export function boundaryLeader(
  model: Model,
  item: Item,
  v: Variant,
  rect: Rect,
  side: number,
  port: P,
): Leader {
  const { style } = model.leaders;
  const start = leaderStart(model, item, port);
  const horizontal = side <= 1;
  // the parts of the way into the label and along its side
  const d = port.sub(start);
  const into = horizontal ? d.x : d.y;
  const along = horizontal ? d.y : d.x;
  // how far the first segment goes into the picture's margin on its way to the row (left,
  // right) or column (top, bottom) of the label; the second goes straight into the label
  let run: number | null = null;
  if (Math.abs(along) >= 1e-9) {
    if (style === LeaderStyle.Orthogonal) run = 0;
    else if (style === LeaderStyle.Elbow) {
      for (const a of model.leaders.angles) {
        const u = dirOf(a);
        const da = horizontal ? u.y : u.x;
        const r = along * ((horizontal ? u.x : u.y) / da);
        const fits = da * along > 0 && r * into > 0 && Math.abs(r) < Math.abs(into) - 1e-9;
        if (fits && (run === null || Math.abs(r) > Math.abs(run))) run = r;
      }
    }
  }
  if (run !== null) {
    const bend = horizontal ? new P(start.x + run, port.y) : new P(port.x, start.y + run);
    return new Leader([start, bend, port], style);
  }
  if (v.shape.kind !== "circle" && v.shape.kind !== "polygon") return new Leader([start, port], style);
  const u = INTO[side]!;
  v.fromPort(u.x, u.y, TO_MIDDLE);
  const m = rect.center();
  const on = new P(m.x - TO_MIDDLE[0]!, m.y - TO_MIDDLE[1]!);
  return new Leader([leaderStart(model, item, on), on], style);
}

/**
 * The port of a label in a column along `side` whose label center coordinate along the
 * side is `pos` (y for left/right, x for top/bottom), and whose labels reach `depth` into
 * the margin (the widest label for left and right, the tallest for top and bottom): on the
 * column's line facing the picture, `margin + depth` from the edge.
 */
export function columnPort(area: Rect, item: Item, side: number, pos: number, depth: number): P {
  const d = item.len.boundaryMargin + depth;
  switch (side) {
    case 0:
      return new P(area.x0 + d, pos);
    case 1:
      return new P(area.x1 - d, pos);
    case 2:
      return new P(pos, area.y0 + d);
    default:
      return new P(pos, area.y1 - d);
  }
}

/**
 * A label of variant `vi` in a column along `side` (spec §6.6), at `pos` along the side and
 * aligned on the column's line facing the picture (see {@link columnPort}), so that every
 * leader of the column ends on that line.
 */
export function columnCandidate(
  model: Model,
  area: Rect,
  item: Item,
  vi: number,
  v: Variant,
  side: number,
  pos: number,
  depth: number,
  rank: number,
): Cand {
  const hw = v.w * 0.5;
  const hh = v.h * 0.5;
  const port = columnPort(area, item, side, pos, depth);
  let rect: Rect;
  switch (side) {
    case 0:
      rect = new Rect(port.x - v.w, pos - hh, port.x, pos + hh);
      break;
    case 1:
      rect = new Rect(port.x, pos - hh, port.x + v.w, pos + hh);
      break;
    case 2:
      rect = new Rect(pos - hw, port.y - v.h, pos + hw, port.y);
      break;
    default:
      rect = new Rect(pos - hw, port.y, pos + hw, port.y + v.h);
  }
  const c = new Cand(item.index, vi, v.level, Kind.Boundary, SIDE_BOUNDARY, rank, rect);
  c.bside = side;
  const l = boundaryLeader(model, item, v, rect, side, port);
  if (l.len > 0) c.leaders.push(l);
  return c;
}

const OFFSETS = [0, -1, 1, -2, 2, -3, 3];

/**
 * Boundary candidates for the given variants. Label boxes for which `keep(vi, box)` is
 * false are skipped before their leaders are built.
 */
export function boundaryCandidates(
  model: Model,
  obs: Obstacles,
  item: Item,
  variants: readonly Variant[],
  vis: readonly number[],
  keep: KeepFn,
  out: Cand[],
): void {
  const area = slotArea(model, obs);
  if (area === null) return;
  const margin = item.len.boundaryMargin;
  const it = item.index;
  for (const vi of vis) {
    const v = variants[vi]!;
    const hw = v.w * 0.5;
    const hh = v.h * 0.5;
    for (const side of model.placement.boundary.sides) {
      // a label longer than the side cannot be stacked along it
      const vertical = side === "left" || side === "right";
      if ((vertical && v.h > area.h()) || (!vertical && v.w > area.w())) continue;
      // candidate rows: at the anchor height and a few offsets (for packing)
      for (let k = 0; k < OFFSETS.length; k++) {
        const off = OFFSETS[k]!;
        let rx0: number;
        let ry0: number;
        let rx1: number;
        let ry1: number;
        let px: number;
        let py: number;
        if (vertical) {
          const y = clampf(item.anchor.y + off * v.h, area.y0 + hh, area.y1 - hh);
          ry0 = y - hh;
          ry1 = y + hh;
          py = y;
          if (side === "left") {
            const x0 = area.x0 + margin;
            rx0 = x0;
            rx1 = x0 + v.w;
            px = x0 + v.w;
          } else {
            const x1 = area.x1 - margin;
            rx0 = x1 - v.w;
            rx1 = x1;
            px = x1 - v.w;
          }
        } else {
          const x = clampf(item.anchor.x + off * v.w, area.x0 + hw, area.x1 - hw);
          rx0 = x - hw;
          rx1 = x + hw;
          px = x;
          if (side === "top") {
            const y0 = area.y0 + margin;
            ry0 = y0;
            ry1 = y0 + v.h;
            py = y0 + v.h;
          } else {
            const y1 = area.y1 - margin;
            ry0 = y1 - v.h;
            ry1 = y1;
            py = y1 - v.h;
          }
        }
        const kb = KEEP_BOX;
        kb[0] = rx0;
        kb[1] = ry0;
        kb[2] = rx1;
        kb[3] = ry1;
        if (!keep(vi)) continue;
        const rect = new Rect(rx0, ry0, rx1, ry1);
        const port = new P(px, py);
        const c = new Cand(it, vi, v.level, Kind.Boundary, SIDE_BOUNDARY, 9 + k * 0.25, rect);
        c.bside = sideCode(side);
        const l = boundaryLeader(model, item, v, rect, c.bside, port);
        if (l.len > 0) c.leaders.push(l);
        out.push(c);
      }
    }
  }
}
