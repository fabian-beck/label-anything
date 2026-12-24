// Port of the unit tests of rust/crates/la-render/src/lib.rs.
import { describe, expect, it } from "vitest";
import { decode } from "../../raster/src/index.js";
import { base64, pngTint } from "../src/render.js";

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);

describe("render", () => {
  it("png_tint_has_one_color_at_every_opacity", () => {
    const img = decode(pngTint(3, 2, [9, 8, 7], new Uint8Array([0, 1, 2, 253, 254, 255])));
    expect([img.width, img.height]).toEqual([3, 2]);
    const px = [0, 1, 2, 3, 4, 5].map((i) => [...img.data.subarray(4 * i, 4 * i + 4)]);
    expect(px[1]).toEqual([9, 8, 7, 1]);
    expect(px[3]).toEqual([9, 8, 7, 253]);
    expect(px.map((p) => p[3])).toEqual([0, 1, 2, 253, 254, 255]);
  });

  it("base64_roundtrip_known", () => {
    expect(base64(enc("Man"))).toBe("TWFu");
    expect(base64(enc("Ma"))).toBe("TWE=");
    expect(base64(enc("M"))).toBe("TQ==");
  });
});
