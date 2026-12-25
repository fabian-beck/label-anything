// The view of a map under the fingers: what lies between them stays there, and it never jumps.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PanZoom } from "../src/scenes/panzoom.js";

let view: PanZoom;
let frames: (() => void)[];
let now: number;

beforeEach(() => {
  [frames, now] = [[], 0];
  vi.stubGlobal("requestAnimationFrame", (f: () => void) => frames.push(f));
  vi.spyOn(performance, "now").mockImplementation(() => now);
  view = new PanZoom(24, () => undefined);
  view.resize(400, 500, [200, 250]);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const finger = (x: number, y: number) => ({ x, y, touch: true });
/** Runs the animation; the largest step of the view in a frame. */
const animate = (): number => {
  let most = 0;
  while (frames.length) {
    const { x, y } = view;
    now += 16;
    for (const f of frames.splice(0)) f();
    most = Math.max(most, Math.hypot(view.x - x, view.y - y));
  }
  return most;
};

describe("PanZoom", () => {
  it("keeps what is between two fingers there, also when they move", () => {
    view.zoom(200, 250, 2);
    const p = view.toBase([150, 200]);
    view.zoom(180, 230, 1.3, [150, 200]);
    expect(view.toScreen(p)[0]).toBeCloseTo(180, 9);
    expect(view.toScreen(p)[1]).toBeCloseTo(230, 9);
    view.zoom(200, 200, 1, [180, 230]);
    expect(view.toScreen(p)[0]).toBeCloseTo(200, 9);
    expect(view.k).toBeCloseTo(2.6, 9);
  });

  it("glides to the whole drawing when it was zoomed out, once the fingers are lifted", () => {
    view.pointerDown(finger(100, 100));
    view.zoom(100, 100, 3);
    view.zoom(220, 200, 1 / 3.1, [100, 100]);
    expect(view.k).toBe(1);
    const { x } = view;
    expect(x).toBeGreaterThan(50);
    expect(frames).toHaveLength(0);
    view.pointerUp();
    expect(view.x).toBe(x);
    expect(animate()).toBeLessThan(40);
    expect([view.k, view.x, view.y]).toEqual([1, 0, 0]);
  });

  it("ends an animation when a finger or the wheel takes over", () => {
    view.buttons("All", "")[0]!.run();
    now += 100;
    frames.splice(0).forEach((f) => f());
    view.pointerDown(finger(100, 100));
    const { k } = view;
    animate();
    expect(view.k).toBe(k);
  });

  it("shows the whole drawing again after a pan at zoom 1", () => {
    view.pointerDown(finger(100, 100));
    view.pointerMove(finger(160, 130));
    view.pointerUp();
    expect([view.x, view.y]).toEqual([60, 30]);
    view.buttons("All", "")[2]!.run();
    animate();
    expect([view.k, view.x, view.y]).toEqual([1, 0, 0]);
  });
});
