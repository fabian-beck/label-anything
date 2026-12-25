import { afterEach, describe, expect, it } from "vitest";
import { canvasMeasure, cssFont } from "../src/measure.js";

const font = { family: "Inter", size: 10, weight: 400, italic: false };

/** A worker's scope whose canvas measures `width` px per character. */
function workerScope() {
  const scope = { width: 5, fonts: new Set<{ status: string }>() };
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

  it("measures again as soon as a web font has loaded", async () => {
    const scope = workerScope();
    const face = { status: "loading" };
    scope.fonts.add(face);
    const measure = canvasMeasure()!;
    expect(measure("abc", font)!.width).toBe(15);
    scope.width = 6;
    expect(measure("abc", font)!.width).toBe(15); // remembered
    // (whoever waits for the font goes on before the event `loadingdone`)
    face.status = "loaded";
    await null;
    expect(measure("abc", font)!.width).toBe(18);
    // a face added when it had loaded
    scope.width = 7;
    scope.fonts.add({ status: "loaded" });
    await null;
    expect(measure("abc", font)!.width).toBe(21);
  });
});
