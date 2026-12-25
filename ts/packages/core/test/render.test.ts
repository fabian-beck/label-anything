// Port of the unit tests of rust/crates/la-render/src/lib.rs and of the tests in
// rust/crates/label-anything/tests/overlay.rs.
import { describe, expect, it } from "vitest";
import { type Issue, type LabelProblem, PlaceError } from "../src/api.js";
import { place, renderDebugSvg } from "../src/place.js";
import { base64, esc, pngRgba } from "../src/render.js";

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);

describe("render", () => {
  it("escaped_text_is_xml", () => {
    expect(esc(`a < "b" & 'c'>`)).toBe("a &lt; &quot;b&quot; &amp; &#39;c&#39;&gt;");
    expect(esc("\x1b[31mA\x0bB\t😀\r\n\ufffe\ud83d")).toBe("\ufffd[31mA\ufffdB\t😀\r\n\ufffd\ufffd");
  });

  it("png_has_signature_and_iend", () => {
    const p = pngRgba(3, 2, (i, out, o) => {
      out[o] = i;
      out[o + 1] = 0;
      out[o + 2] = 0;
      out[o + 3] = 255;
    });
    expect(Array.from(p.subarray(0, 8))).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(new TextDecoder().decode(p.subarray(p.length - 8, p.length - 4))).toBe("IEND");
  });

  it("base64_roundtrip_known", () => {
    expect(base64(enc("Man"))).toBe("TWFu");
    expect(base64(enc("Ma"))).toBe("TWE=");
    expect(base64(enc("M"))).toBe("TQ==");
  });
});

describe("the overlay of an existing result", () => {
  const problem = {
    canvas: { width: 80, height: 60 },
    items: [{ id: "a", anchor: { type: "point", x: 40, y: 30 }, label: { type: "text", text: "A" } }],
  };
  const result = place(problem as LabelProblem);
  const overlay = (p: object): string => renderDebugSvg(p as LabelProblem, result);
  const errors = (call: () => unknown): Issue[] => {
    try {
      call();
    } catch (e) {
      if (e instanceof PlaceError) return e.errors;
      throw e;
    }
    throw new Error("no error");
  };

  it("needs no images", () => {
    const plain = overlay(problem);
    // the pixels came from the host; the files are gone
    const files = [{ source: "a.png" }, { source: "b.png" }];
    for (const raster of [{ source: "host" }, files]) expect(overlay({ ...problem, obstacles: { raster } })).toBe(plain);
    // without a canvas, the size of the first one is the canvas
    const sized = (raster: object): object => ({ items: problem.items, obstacles: { raster } });
    expect(errors(() => overlay(sized(files)))[0]!.pointer).toBe("/obstacles/raster/0/source");
    expect(overlay(sized({ rgba: { width: 160, height: 120, data: "" }, scale: 2 }))).toBe(plain);
  });

  it("has the errors of place", () => {
    for (const change of [
      { obstacles: { svg: { path: "missing.svg" } } },
      { obstacles: { svg: { source: "no svg" } } },
      { items: [{ anchor: { type: "point", x: 40 } }] },
    ]) {
      const p = { ...problem, ...change };
      expect(errors(() => overlay(p))).toEqual(errors(() => place(p as unknown as LabelProblem)));
    }
    expect(errors(() => renderDebugSvg("{", result))[0]!.code).toBe("parse");
  });
});
