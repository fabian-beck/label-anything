// How far a pinch, two fingers that scroll and a mouse's wheel zoom.
import { describe, expect, it } from "vitest";
import { wheelOctaves } from "../src/util.js";

describe("wheelOctaves", () => {
  it("zooms by a pinch five times as far as by scrolling, and in for negative steps", () => {
    const pinch = wheelOctaves({ deltaY: -3, deltaMode: 0, ctrlKey: true });
    expect(pinch).toBeCloseTo(0.06, 12);
    expect(wheelOctaves({ deltaY: -3, deltaMode: 0, ctrlKey: false })).toBeCloseTo(pinch / 5, 12);
    expect(wheelOctaves({ deltaY: 3, deltaMode: 0, ctrlKey: true })).toBeCloseTo(-pinch, 12);
  });

  it("takes a notch of a mouse's wheel for 0.3 octaves at most, in pixels, lines or pages", () => {
    for (const e of [{ deltaY: 120, deltaMode: 0 }, { deltaY: 10, deltaMode: 1 }, { deltaY: 1, deltaMode: 2 }])
      for (const ctrlKey of [false, true]) expect(wheelOctaves({ ...e, ctrlKey })).toBe(-0.3);
    expect(wheelOctaves({ deltaY: 3, deltaMode: 1, ctrlKey: false })).toBeCloseTo(-0.24, 12);
  });
});
