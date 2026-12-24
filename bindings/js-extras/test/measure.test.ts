import { afterEach, describe, expect, it } from "vitest";
import { canvasMeasure, cssFont } from "../src/measure.js";

const font = { family: "Inter", size: 10, weight: 400, italic: false };

/** A worker's scope whose canvas measures `width` px per character. */
function workerScope() {
  const scope = { width: 5, fonts: Object.assign(new EventTarget(), { size: 0 }) };
  class Canvas {
    getContext() {
      return { font: "", measureText: (t: string) => ({ width: t.length * scope.width }) };
    }
  }
  Object.assign(globalThis, { OffscreenCanvas: Canvas, fonts: scope.fonts });
  return scope;
}

describe("cssFont", () => {
  it("writes the problem's default family as one CSS knows", () => {
    expect(cssFont({ family: "default", size: 12 })).toBe("400 12px sans-serif");
    expect(cssFont({ family: "Inter, serif", size: 9.5, weight: 700, italic: true })).toBe("italic 700 9.5px Inter, serif");
  });
});

describe("canvasMeasure", () => {
  afterEach(() => {
    delete (globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas;
    delete (globalThis as { fonts?: unknown }).fonts;
  });

  it("measures again once a web font has loaded", () => {
    const scope = workerScope();
    const measure = canvasMeasure()!;
    expect(measure("abc", font)!.width).toBe(15);
    scope.width = 6;
    expect(measure("abc", font)!.width).toBe(15); // remembered
    scope.fonts.dispatchEvent(new Event("loadingdone"));
    expect(measure("abc", font)!.width).toBe(18);
    // a face added when it had loaded: no event
    scope.width = 7;
    scope.fonts.size = 1;
    expect(measure("abc", font)!.width).toBe(21);
  });
});
