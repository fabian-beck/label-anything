import type { LabelResult } from "@label-anything/core";
import { describe, expect, it, vi } from "vitest";
import { LabelMotion } from "../src/motion.js";
import type { Anchors } from "../src/stable.js";
import { textInfo } from "./engines.js";

type Placement = LabelResult["placements"][number];

/** A label `[id, x, y, w, h]` of an item at `anchor`; `extra` adds fields (leader, text). */
function lab(id: string, box: [number, number, number, number], anchor: [number, number], extra: Partial<Placement> = {}): Placement {
  const [x, y, w, h] = box;
  return { id, placed: true, box: { x, y, w, h }, anchor, anchor_side: "right", model: "adjacent", leader: null, ...extra };
}

function result(...placements: Placement[]): LabelResult {
  return { version: "1", placements, stats: {} } as unknown as LabelResult;
}

const boxOf = (f: { result: LabelResult }, id: string) => f.result.placements.find((p) => p.id === id)?.box;
const idsOf = (f: { result: LabelResult }) => f.result.placements.map((p) => p.id);
const rank = (r: number): Partial<Placement> => ({ priority: { tier: 0, score: 0, rank: r } as Placement["priority"] });
const at = (...a: [string, number, number][]) => new Map<string, [number, number]>(a.map(([id, x, y]) => [id, [x, y]]));

describe("LabelMotion", () => {
  it("shows the first result at once and follows the anchors", () => {
    const m = new LabelMotion();
    m.target(result(lab("a", [12, 0, 30, 10], [10, 5]), lab("b", [50, 20, 20, 10], [48, 25])), undefined, 0);
    expect(m.moving).toBe(false);
    const f = m.frame(undefined, 0);
    expect(boxOf(f, "a")).toEqual({ x: 12, y: 0, w: 30, h: 10 });
    expect(f.opacity.size).toBe(0);
    // the anchors moved: the labels move along
    const g = m.frame(new Map<string, [number, number]>([["a", [15, 2]], ["b", [48, 25]]]), 10);
    expect(boxOf(g, "a")).toEqual({ x: 17, y: -3, w: 30, h: 10 });
    expect(g.result.placements.find((p) => p.id === "a")!.anchor).toEqual([15, 2]);
  });

  // a name inside an area goes with its own middle: it keeps its place on a map that is zoomed
  it("follows the point the host gives for a label, not the placement's anchor", () => {
    const m = new LabelMotion();
    // the area's pole is at (10, 5), the name's middle at (27, 5)
    m.target(result(lab("a", [12, 0, 30, 10], [10, 5])), at(["a", 27, 5]), 0);
    expect(boxOf(m.frame(at(["a", 27, 5]), 0), "a")).toEqual({ x: 12, y: 0, w: 30, h: 10 });
    // zoomed by 2 about the origin: the middle is at (54, 10), and the name with it
    expect(boxOf(m.frame(at(["a", 54, 10]), 10), "a")).toEqual({ x: 39, y: 5, w: 30, h: 10 });
  });

  it("keeps the drawn labels where they are when they go with other points from now on", () => {
    const m = new LabelMotion({ duration: 300, moveDelay: 0 });
    const [pole, middle] = [at(["a", 10, 5], ["b", 80, 5]), at(["a", 27, 5], ["b", 80, 5])];
    m.target(result(lab("a", [12, 0, 30, 20], [10, 5]), lab("b", [82, 0, 30, 20], [80, 5])), pole, 0);
    // half way to a new place
    m.target(result(lab("a", [32, 0, 30, 20], [10, 5]), lab("b", [82, 0, 30, 20], [80, 5])), pole, 1000);
    const x = boxOf(m.frame(pole, 1080), "a")!.x;
    expect(x).toBeGreaterThan(13);
    expect(x).toBeLessThan(31);
    m.rebase(pole, middle);
    expect(boxOf(m.frame(middle, 1080), "a")!.x).toBeCloseTo(x, 9);
    // it goes on to where it was going, and moves with the new point then
    expect(boxOf(m.frame(middle, 3000), "a")!.x).toBeCloseTo(32, 9);
    expect(boxOf(m.frame(at(["a", 54, 10], ["b", 80, 5]), 3010), "a")).toEqual({ x: 59, y: 5, w: 30, h: 20 });
    expect(boxOf(m.frame(middle, 3020), "b")!.x).toBe(82);
  });

  it("turns a label with the direction of its anchor, that of a street, but never upside down", () => {
    const m = new LabelMotion({ moveDelay: 0 });
    const street = (x: number, y: number, direction: number) => new Map([["a", [x, y, direction] as const]]);
    /** Where the middle of the name is, and its rotation. */
    const spot = (anchors: Anchors, now: number) => {
      const { box, rotation } = m.frame(anchors, now).result.placements[0]!;
      return [box!.x + 30, box!.y + 5, rotation].map((v) => Math.round(v! * 1e6) / 1e6 + 0);
    };
    // the name is 10 px above its street
    m.target(result(lab("a", [-30, -15, 60, 10], [0, 0])), street(0, 0, 0), 0);
    expect(spot(street(100, 50, 60), 10)).toEqual([108.660254, 45, 60]);
    expect(spot(street(100, 50, 90), 20)).toEqual([110, 50, -90]);
    expect(spot(street(100, 50, 180), 30)).toEqual([100, 60, 0]);
    // it goes with another place on from now, where the street has another direction: it stays
    const [x, y, r] = spot(street(100, 50, -30), 40) as [number, number, number];
    m.rebase(street(100, 50, -30), street(140, 40, -10));
    expect(spot(street(140, 40, -10), 50)).toEqual([x, y, r]);
    // so it does when a result finds it there
    m.target(result(lab("a", [x - 30, y - 5, 60, 10], [140, 40], { rotation: r })), street(140, 40, -10), 60);
    expect(spot(street(140, 40, -10), 160)).toEqual([x, y, r]);
    expect(m.moving).toBe(false);
  });

  it("held, starts no change; settled, it shows them all in one transition, without the delays", () => {
    const m = new LabelMotion({ duration: 300, appearDelay: 200, holdTime: 400, moveDelay: 400 });
    const [a, b, c] = [lab("a", [0, 0, 30, 20], [0, 0]), lab("b", [100, 0, 30, 20], [100, 0]), lab("c", [200, 0, 30, 20], [200, 0])];
    m.target(result(a, b, c), undefined, 0);
    // a moves a little, b goes, c jumps, d is new
    const last = result(lab("a", [10, 0, 30, 20], [0, 0]), lab("c", [200, 100, 30, 20], [200, 0]), lab("d", [300, 0, 30, 20], [300, 0]));
    m.target(last, undefined, 100);
    m.hold(true, 150);
    let f = m.frame(undefined, 2000);
    expect(idsOf(f).sort()).toEqual(["a", "b", "c"]);
    expect([boxOf(f, "a")!.x, boxOf(f, "c")!.y, f.opacity.size]).toEqual([0, 0, 0]);
    expect(m.moving).toBe(true);
    m.target(last, undefined, 2000);
    m.settle(2000);
    f = m.frame(undefined, 2050);
    expect(boxOf(f, "a")!.x).toBeGreaterThan(0);
    expect([f.opacity.get("b"), f.opacity.get("c")].every((o) => o! < 1)).toBe(true);
    expect(f.opacity.get("d")).toBeGreaterThan(0);
    // the jump is the longest: out in half the duration, and in
    for (let t = 2060; t <= 2480; t += 10) f = m.frame(undefined, t);
    expect([idsOf(f).sort(), f.opacity.size, boxOf(f, "c")!.y]).toEqual([["a", "c", "d"], 0, 100]);
    expect(boxOf(f, "a")!.x).toBeCloseTo(10, 1);
    m.frame(undefined, 2600);
    expect(m.moving).toBe(false);
  });

  it("goes on with the changes that were due when it is held no more", () => {
    const m = new LabelMotion({ duration: 200, appearDelay: 200 });
    m.target(result(lab("a", [0, 0, 10, 10], [0, 0])), undefined, 0);
    m.target(result(lab("a", [0, 0, 10, 10], [0, 0]), lab("b", [30, 0, 10, 10], [30, 0])), undefined, 100);
    m.frame(undefined, 400);
    // under way: it goes on
    m.hold(true, 400);
    expect(m.frame(undefined, 600).opacity.size).toBe(0);
    m.hold(false, 600);
    m.target(result(lab("a", [0, 0, 10, 10], [0, 0])), undefined, 700);
    m.hold(true, 750);
    expect(idsOf(m.frame(undefined, 5000)).sort()).toEqual(["a", "b"]);
    m.hold(false, 5000);
    expect(idsOf(m.frame(undefined, 5300))).toEqual(["a"]);
  });

  it("glides to a new place without overshooting and settles within the duration", () => {
    const m = new LabelMotion({ duration: 300, moveDelay: 0 });
    // 30 px: less than two label heights
    m.target(result(lab("a", [12, 0, 30, 20], [10, 5])), undefined, 0);
    m.target(result(lab("a", [42, 0, 30, 20], [10, 5])), undefined, 1000);
    expect(m.moving).toBe(true);
    const xs: number[] = [];
    for (let t = 1000; t <= 1300; t += 10) xs.push(boxOf(m.frame(undefined, t), "a")!.x);
    expect(xs[0]).toBe(12);
    for (let i = 1; i < xs.length; i++) expect(xs[i]!).toBeGreaterThanOrEqual(xs[i - 1]!);
    expect(Math.max(...xs)).toBeLessThanOrEqual(42);
    expect(xs[15]!).toBeGreaterThan(20); // half way through, well on its way
    expect(42 - xs[xs.length - 1]!).toBeLessThan(0.02 * 30 + 1e-9);
    m.frame(undefined, 2000);
    expect(boxOf(m.frame(undefined, 2000), "a")!.x).toBe(42);
    expect(m.moving).toBe(false);
  });

  // (a replay that seeks back, or `Date.now()` after the clock of the system was set)
  it("goes on with its transitions when the time of the host jumps back", () => {
    const run = (back: number) => {
      const m = new LabelMotion({ duration: 300, moveDelay: 100 });
      m.target(result(lab("a", [12, 0, 30, 20], [10, 5])), undefined, 5000);
      m.target(result(lab("a", [32, 0, 30, 20], [10, 5])), undefined, 6000);
      m.frame(undefined, 6200);
      // (the step that runs back takes no time)
      const xs = [0, 50, 100, 400].map((t) => boxOf(m.frame(undefined, 6200 - back + t), "a")!.x);
      return { xs, moving: m.moving };
    };
    const steady = run(0);
    expect(steady.xs[1]).toBeGreaterThan(steady.xs[0]!);
    expect(steady.moving).toBe(false);
    for (const back of [1500, 6200, 3_600_000]) {
      const r = run(back);
      r.xs.forEach((x, k) => expect(x).toBeCloseTo(steady.xs[k]!, 6));
      expect(r.moving).toBe(false);
    }
    // frames whose time stamps are a little behind the clock do not make it run faster
    const m = new LabelMotion({ duration: 300, appearDelay: 1000 });
    m.target(result(), undefined, 0);
    for (let t = 20; t < 1000; t += 20) {
      m.target(result(lab("a", [12, 0, 30, 20], [10, 5])), undefined, t);
      expect(idsOf(m.frame(undefined, t - 15))).toEqual([]);
    }
  });

  it("fades a new label in after the appear delay and a gone one out after the hold time", () => {
    const m = new LabelMotion({ duration: 200, appearDelay: 200, holdTime: 400 });
    m.target(result(lab("a", [0, 0, 10, 10], [0, 0]), lab("b", [30, 0, 10, 10], [30, 0])), undefined, 0);
    m.target(result(lab("a", [0, 0, 10, 10], [0, 0]), lab("c", [60, 0, 10, 10], [60, 0])), undefined, 100);
    let f = m.frame(undefined, 100);
    expect(idsOf(f)).toEqual(["b", "a"]); // c waits; b stays, below the labels of the result
    expect(f.opacity.size).toBe(0);
    f = m.frame(undefined, 300);
    expect(idsOf(f)).toEqual(["b", "a"]); // c starts now
    f = m.frame(undefined, 400);
    expect(f.opacity.get("c")).toBeCloseTo(0.5, 9);
    expect(f.opacity.has("b")).toBe(false);
    f = m.frame(undefined, 600);
    expect(f.opacity.get("b")).toBeCloseTo(0.5, 9); // fading since 500
    expect(f.opacity.has("c")).toBe(false);
    expect(m.moving).toBe(true);
    f = m.frame(undefined, 700);
    expect(idsOf(f)).toEqual(["a", "c"]);
    expect(f.opacity.size).toBe(0);
    expect(m.moving).toBe(false);
  });

  it("never shows a label placed for less than the appear delay", () => {
    const m = new LabelMotion();
    m.target(result(lab("a", [0, 0, 10, 10], [0, 0])), undefined, 0);
    m.target(result(lab("a", [0, 0, 10, 10], [0, 0]), lab("c", [60, 0, 10, 10], [60, 0])), undefined, 1000);
    expect(m.moving).toBe(true);
    expect(idsOf(m.frame(undefined, 1150))).toEqual(["a"]);
    m.target(result(lab("a", [0, 0, 10, 10], [0, 0])), undefined, 1150);
    for (let t = 1150; t <= 2000; t += 50) expect(idsOf(m.frame(undefined, t))).toEqual(["a"]);
    expect(m.moving).toBe(false);
  });

  it("keeps a label that is gone for less than the hold time, where it is", () => {
    const m = new LabelMotion({ duration: 300, holdTime: 400, moveDelay: 400 });
    const a = lab("a", [0, 0, 10, 10], [0, 0]);
    const b = lab("b", [30, 0, 10, 10], [30, 0]);
    m.target(result(a, b), undefined, 0);
    m.target(result(a), undefined, 1000);
    expect(m.frame(undefined, 1300).opacity.has("b")).toBe(false);
    m.target(result(a, lab("b", [30, 5, 10, 10], [30, 0])), undefined, 1350);
    for (let t = 1350; t <= 1700; t += 50) {
      const f = m.frame(undefined, t);
      expect(f.opacity.has("b")).toBe(false);
      expect(boxOf(f, "b")!.y).toBe(0); // until its new place has held for the move delay
    }
    const y = boxOf(m.frame(undefined, 1850), "b")!.y; // gliding since 1750
    expect(y).toBeGreaterThan(0);
    expect(y).toBeLessThan(5);
  });

  it("moves a label only once its new place has held for the move delay", () => {
    const m = new LabelMotion({ duration: 300, moveDelay: 400 });
    const at12 = lab("a", [12, 0, 30, 20], [10, 5]);
    m.target(result(at12), undefined, 0);
    m.target(result(lab("a", [22, 0, 30, 20], [10, 5])), undefined, 1000);
    expect(m.moving).toBe(true);
    expect(boxOf(m.frame(undefined, 1200), "a")!.x).toBe(12);
    // back within the delay: it never moves
    m.target(result(at12), undefined, 1300);
    for (let t = 1300; t <= 2000; t += 100) expect(boxOf(m.frame(undefined, t), "a")!.x).toBe(12);
    expect(m.moving).toBe(false);
    // moved twice within the delay: one glide, to the last place, 400 ms after the first move
    m.target(result(lab("a", [22, 0, 30, 20], [10, 5])), undefined, 3000);
    m.target(result(lab("a", [32, 0, 30, 20], [10, 5])), undefined, 3200);
    expect(boxOf(m.frame(undefined, 3399), "a")!.x).toBe(12);
    m.frame(undefined, 3400);
    expect(boxOf(m.frame(undefined, 3550), "a")!.x).toBeGreaterThan(12);
    expect(boxOf(m.frame(undefined, 4500), "a")!.x).toBe(32);
    expect(m.moving).toBe(false);
  });

  it("moves a label at once when a label at its new place needs the room", () => {
    const m = new LabelMotion({ duration: 300, moveDelay: 400, appearDelay: 250 });
    m.target(result(lab("a", [0, 0, 20, 10], [0, 0]), lab("b", [30, 0, 20, 10], [30, 0])), undefined, 0);
    // b moves up; a new label c takes b's place
    m.target(result(lab("a", [0, 0, 20, 10], [0, 0]), lab("b", [30, -12, 20, 10], [30, 0]), lab("c", [30, 0, 20, 10], [40, 5])), undefined, 1000);
    expect(boxOf(m.frame(undefined, 1249), "b")!.y).toBe(0);
    m.frame(undefined, 1250); // c's turn: b goes
    const f = m.frame(undefined, 1350);
    expect(boxOf(f, "b")!.y).toBeLessThan(0);
    expect(f.opacity.get("c")).toBeCloseTo(1 / 3, 9);
  });

  it("moves a label at once when it covers another item's anchor", () => {
    const m = new LabelMotion({ duration: 300, moveDelay: 400 });
    m.target(result(lab("a", [12, 0, 30, 10], [10, 5]), lab("b", [62, 45, 20, 10], [60, 50])), undefined, 0);
    // b's point moves into a's label; the solve puts a on the other side of its point
    const moved = at(["a", 10, 5], ["b", 25, 5]);
    m.target(result(lab("a", [-32, 0, 30, 10], [10, 5]), lab("b", [27, 10, 20, 10], [25, 5])), moved, 1000);
    m.frame(moved, 1000);
    expect(m.frame(moved, 1075).opacity.get("a")).toBeCloseTo(0.5, 9); // fades out, twice as fast
    m.frame(moved, 1150);
    const f = m.frame(moved, 1300);
    expect(boxOf(f, "a")!.x).toBe(-32); // and in on the other side
    expect(f.opacity.get("a")).toBeCloseTo(0.5, 9);
  });

  it("fades a label out and in where it jumps further than two label heights, unless it jumps back", () => {
    const m = new LabelMotion({ duration: 300, moveDelay: 0 });
    const right = lab("a", [12, 0, 30, 10], [10, 5]);
    const left = lab("a", [-32, 0, 30, 10], [10, 5], { anchor_side: "left" });
    m.target(result(right), undefined, 0);
    m.target(result(left), undefined, 1000);
    let f = m.frame(undefined, 1075);
    expect(boxOf(f, "a")!.x).toBe(12); // fades out where it is, twice as fast
    expect(f.opacity.get("a")).toBeCloseTo(0.5, 9);
    expect(idsOf(m.frame(undefined, 1150))).toEqual([]);
    f = m.frame(undefined, 1300);
    expect(boxOf(f, "a")!.x).toBe(-32); // and in at the new place
    expect(f.opacity.get("a")).toBeCloseTo(0.5, 9);
    expect(m.frame(undefined, 1450).opacity.has("a")).toBe(false);
    expect(m.moving).toBe(false);
    // flips back and forth: it comes back where it is
    m.target(result(right), undefined, 2000);
    expect(m.frame(undefined, 2075).opacity.get("a")).toBeCloseTo(0.5, 9);
    m.target(result(left), undefined, 2075);
    f = m.frame(undefined, 2150);
    expect(boxOf(f, "a")!.x).toBe(-32);
    expect(f.opacity.get("a")).toBeCloseTo(0.75, 9);
    expect(m.frame(undefined, 2300).opacity.has("a")).toBe(false);
  });

  it("hides the less important of two labels that meet for 150 ms until it has been clear for the appear delay", () => {
    const m = new LabelMotion({ duration: 300, appearDelay: 200 });
    m.target(result(lab("a", [0, 0, 20, 10], [0, 0], rank(0)), lab("b", [30, 0, 20, 10], [30, 0], rank(1))), undefined, 0);
    expect(m.frame(at(["a", 0, 0], ["b", 30, 0]), 0).opacity.size).toBe(0);
    // b's point moves onto a's label: a new solve usually separates them soon
    const met = at(["a", 0, 0], ["b", 15, 0]);
    expect(m.frame(met, 100).opacity.size).toBe(0);
    expect(m.moving).toBe(true); // also if nothing moves any more
    expect(m.frame(met, 249).opacity.size).toBe(0);
    m.frame(met, 250); // it did not: b makes way
    expect(m.frame(met, 325).opacity.get("b")).toBeCloseTo(0.5, 9);
    expect(idsOf(m.frame(met, 400))).toEqual(["a"]);
    expect(m.moving).toBe(false);
    // clear again: it waits, then fades in
    const apart = at(["a", 0, 0], ["b", 30, 0]);
    expect(idsOf(m.frame(apart, 450))).toEqual(["a"]);
    expect(m.moving).toBe(true);
    expect(idsOf(m.frame(apart, 650))).toEqual(["a"]);
    expect(m.frame(apart, 800).opacity.get("b")).toBeCloseTo(0.5, 9);
    expect(m.frame(apart, 950).opacity.size).toBe(0);
    // the more important label stays, whichever moves
    const met2 = at(["a", 25, 0], ["b", 30, 0]);
    for (const t of [1000, 1150, 1300]) m.frame(met2, t);
    expect(idsOf(m.frame(met2, 1400))).toEqual(["a"]);
  });

  it("knows where turned labels are: along streets and links", () => {
    // both upright boxes are 60 wide; turned by 90 degrees they reach from y = -25 to 35
    const up = (id: string, x: number, r: number) => lab(id, [x - 30, 0, 60, 10], [x, 5], { ...rank(r), rotation: 90 });
    const beside = result(up("a", 0, 0), up("b", 14, 1), lab("c", [20, 0, 30, 10], [35, 5], rank(2)));
    const m = new LabelMotion({ duration: 300 });
    m.target(beside, undefined, 0);
    for (const t of [0, 200, 400]) m.frame(undefined, t);
    expect(idsOf(m.frame(undefined, 401))).toEqual(["a", "b", "c"]);
    // d is clear of a's box, but not of the turned label
    const met = result(up("a", 0, 0), lab("d", [-15, 20, 30, 10], [-16, 25], rank(1)));
    const n = new LabelMotion({ duration: 300 });
    n.target(met, undefined, 0);
    for (const t of [0, 200, 400]) n.frame(undefined, t);
    expect(idsOf(n.frame(undefined, 401))).toEqual(["a"]);
  });

  it("leaves a turned label at its place while it covers no other point", () => {
    const m = new LabelMotion({ duration: 300, moveDelay: 400 });
    const turned = (y: number) => result(lab("a", [-30, y, 60, 10], [0, 5], { rotation: 90 }), lab("b", [22, 0, 20, 10], [20, 5]));
    m.target(turned(0), undefined, 0);
    m.target(turned(10), undefined, 1000); // it is to move along its line; b's point is beside it
    for (const t of [1000, 1200, 1399]) expect(boxOf(m.frame(undefined, t), "a")!.y).toBe(0);
  });

  it("shows a hidden label again when a new result moves it clear", () => {
    const m = new LabelMotion({ duration: 300, appearDelay: 200 });
    const a = lab("a", [0, 0, 20, 10], [0, 0], rank(0));
    m.target(result(a, lab("b", [30, 0, 20, 10], [30, 0], rank(1))), undefined, 0);
    const met = at(["a", 0, 0], ["b", 15, 0]);
    for (const t of [100, 250, 400]) m.frame(met, t);
    expect(m.moving).toBe(false);
    // solved for the moved point: b goes below it, clear of a
    m.target(result(a, lab("b", [15, 12, 20, 10], [15, 0], rank(1))), met, 500);
    expect(m.moving).toBe(true);
    m.frame(met, 500);
    expect(m.frame(met, 850).opacity.get("b")).toBeCloseTo(0.5, 9);
    expect(boxOf(m.frame(met, 1000), "b")).toEqual({ x: 15, y: 12, w: 20, h: 10 });
  });

  it("fades out a lingering label that a new one needs room from before showing the new one", () => {
    const m = new LabelMotion({ duration: 300, appearDelay: 200, holdTime: 400 });
    m.target(result(lab("a", [0, 0, 20, 10], [0, 0]), lab("b", [30, 0, 20, 10], [30, 0])), undefined, 0);
    m.target(result(lab("a", [0, 0, 20, 10], [0, 0]), lab("c", [34, 2, 20, 10], [32, 0])), undefined, 1000);
    expect(idsOf(m.frame(undefined, 1100))).toEqual(["b", "a"]); // b lingers, c waits
    m.frame(undefined, 1200); // c's turn: b makes way
    expect(m.frame(undefined, 1275).opacity.get("b")).toBeCloseTo(0.5, 9);
    expect(idsOf(m.frame(undefined, 1350))).toEqual(["a"]); // b is gone: c starts
    const f = m.frame(undefined, 1500);
    expect(f.opacity.get("c")).toBeCloseTo(0.5, 9);
    expect(idsOf(f)).toEqual(["a", "c"]);
  });

  it("attaches leaders to the gliding box and fades out a leader that is no longer needed", () => {
    const m = new LabelMotion({ duration: 300, jump: Infinity, moveDelay: 0 });
    const near = lab("a", [104, 95, 30, 10], [100, 100]);
    const leader = { points: [[104, 98], [140, 80]] as [[number, number], [number, number]], style: "straight" as const, port: [140, 80] as [number, number] };
    const far = lab("a", [140, 75, 30, 10], [100, 100], { leader, model: "distant", anchor_side: "distant" });
    m.target(result(near), undefined, 0);
    m.target(result(far), undefined, 1000);
    let f = m.frame(undefined, 1100);
    let p = f.result.placements[0]!;
    // mid-way: the leader starts 4.47 px from the anchor (as in the result) and ends on the box
    const [s0, port] = [p.leader!.points[0]!, p.leader!.port];
    expect(Math.hypot(s0[0] - 100, s0[1] - 100)).toBeGreaterThan(3);
    expect(port[0]).toBeCloseTo(p.box!.x, 9);
    expect(port[1]).toBeCloseTo(p.box!.y + 5, 9);
    f = m.frame(undefined, 2000);
    p = f.result.placements[0]!;
    expect(p.leader).toEqual(leader); // exact once it has arrived
    // back next to the point: the old leader fades while the label glides back
    m.target(result(near), undefined, 3000);
    f = m.frame(undefined, 3150);
    p = f.result.placements[0]!;
    expect(p.leader).not.toBeNull();
    expect(f.leaderOpacity.get("a")).toBeCloseTo(0.5, 9);
    f = m.frame(undefined, 3400);
    expect(f.result.placements[0]!.leader).toBeNull();
  });

  it("keeps a label in a column where the column is while its point moves", () => {
    const m = new LabelMotion();
    const leader = { points: [[10, 10], [80, 10]] as [[number, number], [number, number]], style: "straight" as const, port: [80, 10] as [number, number] };
    m.target(result(lab("a", [80, 5, 30, 10], [10, 10], { model: "fan", anchor_side: "distant", leader })), undefined, 0);
    const p = m.frame(at(["a", 10, 30]), 10).result.placements[0]!;
    expect(p.box).toEqual({ x: 80, y: 5, w: 30, h: 10 });
    expect(p.leader!.points).toEqual([[10, 30], [80, 10]]); // the leader follows the point
    // back next to its point, after the move delay: out of the column, in next to the point
    const here = at(["a", 10, 30]);
    m.target(result(lab("a", [12, 25, 30, 10], [10, 30])), here, 1000);
    let f = m.frame(here, 1575);
    expect(boxOf(f, "a")!.x).toBe(80);
    expect(f.opacity.get("a")).toBeCloseTo(0.5, 9);
    m.frame(here, 1650);
    f = m.frame(here, 1800);
    expect(boxOf(f, "a")).toEqual({ x: 12, y: 25, w: 30, h: 10 });
    expect(f.opacity.get("a")).toBeCloseTo(0.5, 9);
  });

  it("moves the labels of a fan along with a map, but not boundary labels", () => {
    const m = new LabelMotion({ fans: "follow" });
    const leader = { points: [[10, 10], [80, 10]] as [[number, number], [number, number]], style: "straight" as const, port: [80, 10] as [number, number] };
    const beside = { anchor_side: "distant" as const, leader };
    m.target(result(lab("a", [80, 5, 30, 10], [10, 10], { ...beside, model: "fan" }), lab("b", [80, 25, 30, 10], [10, 10], { ...beside, model: "boundary" })), undefined, 0);
    const f = m.frame(at(["a", 15, 30], ["b", 15, 30]), 10);
    expect([boxOf(f, "a"), boxOf(f, "b")]).toEqual([{ x: 85, y: 25, w: 30, h: 10 }, { x: 80, y: 25, w: 30, h: 10 }]);
    expect(f.result.placements.map((p) => p.leader!.points)).toEqual([[[15, 30], [85, 30]], [[15, 30], [80, 10]]]);
  });

  it("scales the text with a box that shrinks", () => {
    const m = new LabelMotion({ duration: 300, moveDelay: 0 });
    const text = textInfo({ lines: ["Alpha"], baseline_offsets: [8], line_widths: [38], font_size: 10, x_offset: 1 });
    m.target(result(lab("a", [0, 0, 40, 12], [0, 0], { text })), undefined, 0);
    const small = { ...text, font_size: 8.5, baseline_offsets: [6.8], line_widths: [32.3], x_offset: 0.85, x_offsets: [0.85] };
    m.target(result(lab("a", [0, 0, 34, 10.2], [0, 0], { text: small })), undefined, 1000);
    const t0 = m.frame(undefined, 1000).result.placements[0]!.text!;
    expect(t0.font_size).toBeCloseTo(10, 9); // starts at the old size
    const t1 = m.frame(undefined, 1150).result.placements[0]!.text!;
    expect(t1.font_size).toBeGreaterThan(8.5);
    expect(t1.font_size).toBeLessThan(10);
    expect(m.frame(undefined, 2000).result.placements[0]!.text).toEqual(small);
  });

  it("draws a label that is wrapped anew in its type size, and keeps it at its point", () => {
    const m = new LabelMotion({ duration: 300, moveDelay: 0 });
    const text = (...lines: string[]) => textInfo({ lines, baseline_offsets: lines.map((_, i) => 10 + 14 * i) });
    // left of its point at (100, 50): one line, then two
    m.target(result(lab("a", [28, 43, 70, 14], [100, 50], { text: text("Dmitri Smith") })), undefined, 0);
    m.target(result(lab("a", [58, 36, 40, 28], [100, 50], { text: text("Dmitri", "Smith") })), undefined, 1000);
    for (const t of [1000, 1050, 1150, 2000]) {
      const p = m.frame(undefined, t).result.placements[0]!;
      expect(p.text!.font_size).toBe(12);
      expect(p.box).toEqual({ x: 58, y: 36, w: 40, h: 28 });
    }
  });

  it("shows a changed text at once, and another variant of the same text after the move delay", () => {
    const m = new LabelMotion({ duration: 300, moveDelay: 400 });
    const text = (line: string, used = "original") => ({ text: { lines: [line], used, baseline_offsets: [10], font_size: 12 } as Placement["text"] });
    const drawn = (now: number) => m.frame(undefined, now).result.placements[0]!.text!.lines[0];
    m.target(result(lab("a", [12, 0, 50, 14], [10, 7], text("queue 98"))), undefined, 0);
    m.target(result(lab("a", [12, 0, 62, 14], [10, 7], text("queue 1204"))), undefined, 1000);
    expect(drawn(1000)).toBe("queue 1204");
    m.target(result(lab("a", [12, 0, 30, 14], [10, 7], text("1204", "alternative:0"))), undefined, 2000);
    expect(drawn(2399)).toBe("queue 1204");
    expect(drawn(2400)).toBe("1204");
  });

  it("changes each label from one frame to the next for a user who prefers reduced motion, with the same delays", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(prefers-reduced-motion: reduce)" }));
    const m = new LabelMotion();
    vi.unstubAllGlobals();
    const anchors = at(["a", 10, 5], ["b", 80, 5], ["c", 150, 5]);
    const [a, b, c] = [lab("a", [12, 0, 30, 10], [10, 5], rank(0)), lab("b", [82, 0, 30, 10], [80, 5], rank(1)), lab("c", [152, 0, 30, 10], [150, 5], rank(2))];
    m.target(result(a, b), anchors, 0);
    m.target(result({ ...a, box: { x: 12, y: 8, w: 30, h: 10 } }, c), anchors, 100);
    const drawn = [116, 340, 360, 590, 610, 620].map((t) => {
      const f = m.frame(anchors, t);
      expect(f.opacity.size).toBe(0);
      return [boxOf(f, "a")!.y, ...idsOf(f).sort()].join(" ");
    });
    expect(drawn).toEqual(["0 a b", "0 a b", "0 a b c", "0 a b c", "8 a c", "8 a c"]);
    // two labels that meet while the view moves are not drawn over each other
    const near = at(["a", 10, 5], ["c", 12, 13]);
    expect([700, 860, 880].map((t) => idsOf(m.frame(near, t)).length)).toEqual([2, 2, 1]);
  });

  it("draws every solve as it is with duration 0, and uses the solve's anchors without placement anchors", () => {
    const m = new LabelMotion({ duration: 0 });
    const bare = (x: number): Placement => ({ id: "a", placed: true, box: { x, y: 0, w: 10, h: 10 } }) as Placement;
    const at = (x: number, y: number) => new Map<string, [number, number]>([["a", [x, y]]]);
    m.target(result(bare(12)), at(10, 5), 0);
    m.target(result(bare(40)), at(10, 5), 10);
    expect(m.moving).toBe(false);
    const f = m.frame(at(20, 5), 10);
    expect(boxOf(f, "a")!.x).toBe(50); // 40 + the anchor's movement
    m.target(result(), undefined, 20);
    expect(m.frame(undefined, 20).result.placements).toEqual([]);
  });
});
