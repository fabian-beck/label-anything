import { afterEach, describe, expect, it } from "vitest";
import { canvasMeasure, cssFont, measureIn } from "../src/measure.js";

const font = { family: "Inter", size: 10, weight: 400, italic: false };

/** A worker's scope whose canvas measures `width` px per character, in the fonts it can read. */
function workerScope(reads = (_css: string) => true) {
  const scope = { width: 5, fonts: new Set<{ status: string }>() };
  class Canvas {
    getContext() {
      let font = "";
      return {
        get font() {
          return font;
        },
        set font(css: string) {
          if (reads(css)) font = css;
        },
        measureText: (t: string) => ({ width: t.length * scope.width }),
      };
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

  it("quotes the names that CSS takes only in quotes", () => {
    const families = (family: string) => cssFont({ family, size: 12 }).slice("400 12px ".length);
    expect(families("Source Sans 3, sans-serif")).toBe('"Source Sans 3", sans-serif');
    for (const list of ['"Source Sans 3", \'A, 1\', Noto Sans, system-ui', "游ゴシック, -apple-system", "Source Sans \\33"]) expect(families(list)).toBe(list);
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

  it("names a font that a canvas cannot read, instead of measuring in the font before", () => {
    workerScope((css) => !css.includes("var("));
    const measure = canvasMeasure()!;
    expect(measure("abc", font)!.width).toBe(15);
    expect(() => measure("abc", { ...font, family: "var(--sans)" })).toThrow("no font family that CSS can read (a name or a list of names, no var()): var(--sans)");
  });

  it("measures in the fonts of the document that the labels are drawn into", async () => {
    /** The document of an `<iframe>`: its canvas measures `width` px per character. */
    const frame = (width: number) => {
      const fonts = new Set<{ status: string }>();
      const canvas = { font: "", measureText: (t: string) => ({ width: t.length * width }) };
      return { fonts, canvas, createElement: () => ({ getContext: () => canvas }) };
    };
    workerScope();
    const [a, b] = [frame(6), frame(7)];
    const measure = (d: object) => measureIn(d as Document)!("abc", font)!.width;
    expect([measure(a), measure(b), measure(a)]).toEqual([18, 21, 18]);
    b.canvas.measureText = (t) => ({ width: t.length * 9 });
    b.fonts.add({ status: "loaded" });
    await null;
    expect([measure(a), measure(b)]).toEqual([18, 27]);
  });
});
