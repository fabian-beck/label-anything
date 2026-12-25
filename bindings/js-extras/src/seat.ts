/**
 * The place of a label along its line (the name of a street). The label goes with it, and turns
 * with the line there, however the view shows the line: moved, zoomed, turned or tilted.
 */
import type { LabelResult } from "@label-anything/core";
import type { Anchor } from "./stable.js";

type Point = readonly [number, number];
type Line = readonly Point[];

/**
 * The places on the line next to the middle of the label, its start and its end. Each is the
 * number of segments before it as a share of all, which still leads near it when the line has
 * got other points.
 */
export type Seat = readonly [middle: number, start: number, end: number];

function nearest(line: Line, [x, y]: Point): number {
  let [best, at] = [Infinity, 0];
  for (let k = 1; k < line.length; k++) {
    const [a, b] = [line[k - 1]!, line[k]!];
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
    const f = Math.min(Math.max(((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy || 1), 0), 1);
    const d = Math.hypot(a[0] + f * dx - x, a[1] + f * dy - y);
    if (d < best) [best, at] = [d, k - 1 + f];
  }
  return at / (line.length - 1);
}

function pointAt(line: Line, place: number): Point {
  const s = place * (line.length - 1);
  const k = Math.min(Math.floor(s), line.length - 2);
  const [a, b] = [line[k]!, line[k + 1]!];
  return [a[0] + (s - k) * (b[0] - a[0]), a[1] + (s - k) * (b[1] - a[1])];
}

/** The anchor of a label at `seat`: the point of the line, and the direction of the line there. */
export function anchorAt(line: Line, seat: Seat): Anchor {
  const [m, a, b] = seat.map((place) => pointAt(line, place)) as [Point, Point, Point];
  return [m[0], m[1], (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI];
}

/** The seat of a label that lies along `line`. */
export function seatOf(line: Line, p: LabelResult["placements"][number]): Seat {
  const { x, y, w, h } = p.box!;
  const r = ((p.rotation ?? 0) * Math.PI) / 180;
  const [m, a, b] = [0, -w / 2, w / 2].map((d) => nearest(line, [x + w / 2 + d * Math.cos(r), y + h / 2 + d * Math.sin(r)])) as [number, number, number];
  // (an upright label at a line that is not level stays upright: its seat has no direction)
  const slope = Math.sin((anchorAt(line, [m, a, b])[2]! * Math.PI) / 180);
  return p.rotation || Math.abs(slope) < 0.1 ? [m, a, b] : [m, m, m];
}
