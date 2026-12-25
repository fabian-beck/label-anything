// Port of the unit tests of rust/crates/la-core/src/labels.rs.
import { describe, expect, it } from "vitest";
import { BasicEnv, type Env } from "../src/env.js";
import { bundledFontBook } from "@label-anything/text";
import { Measurer } from "../src/labels.js";
import { FontSel } from "../src/model/index.js";
import { type Label, type LabelItem, type LabelPlacement, type LabelProblem, type PlaceOptions, place } from "../src/index.js";
import { OptionsEnv } from "../src/place.js";

/** An environment that declares a host measurement callback (the default). */
const hostMeasure: Env = {};

describe("labels", () => {
  // TypeScript has no full shaping, so unlike in Rust only the host measurement decides.
  it("wrap_measure_uses_the_font_for_simple_shaping_without_host_measurement", () => {
    const font = new FontSel("default", 400, false, 12, 1.2, null);
    const width = (): number => 0;
    const prepared = (env: Env, shaping: string): boolean => {
      const measure = new Measurer(bundledFontBook(), env, shaping).wrapMeasure(font, 1.5, width);
      if (typeof measure === "function") return false;
      expect(measure.size).toBe(18);
      return true;
    };
    for (const shaping of ["auto", "simple", "full"]) {
      expect(prepared(new BasicEnv(), shaping)).toBe(true);
      expect(prepared(hostMeasure, shaping)).toBe(false);
    }
    expect(prepared(new OptionsEnv({}), "auto")).toBe(true);
    expect(prepared(new OptionsEnv({ measure: () => null }), "auto")).toBe(false);
  });

  /** The placement of a composite label with these parts, in a font of 10 px. */
  const composite = (parts: Extract<Label, { type: "composite" }>["parts"]): LabelPlacement => {
    const problem: LabelProblem = {
      canvas: { width: 400, height: 200 },
      defaults: { font: { size: 10 }, padding: 2 },
      items: [{ anchor: { type: "point", x: 200, y: 100 }, label: { type: "composite", gap: 3, parts } }],
    };
    return place(problem).placements[0]!;
  };
  const near = (v: number[] | undefined, expected: number[]): void => {
    expect(v).toHaveLength(expected.length);
    expected.forEach((x, i) => expect(v![i]).toBeCloseTo(x, 9));
  };

  it("a_part_has_the_size_the_host_gives", () => {
    const p = composite([
      { type: "icon", width: 12, height: 12 },
      { type: "text", text: "OrderService", width: 110, height: 36, lines: ["Order", "Service"] },
    ]);
    near([p.box!.w, p.box!.h], [129, 40]);
    const part = p.parts![1]!;
    near([part.box.w, part.box.h], [110, 36]);
    expect(part.text!.lines).toEqual(["Order", "Service"]);
    near(part.text!.baseline_offsets, [14.4, 32.4]);
    near(part.text!.x_offsets, [0, 0]);
  });

  it("a_part_reports_its_own_font", () => {
    const { parts } = composite([
      { type: "text", text: "Coesfeld" },
      { type: "icon", width: 5, height: 5 },
      { type: "text", text: "4.9 %", font: { family: "Noto Sans", weight: 700, size: 14 } },
    ]);
    const font = (part: number): unknown[] => {
      const t = parts![part]!.text!;
      return [t.font_family, t.font_weight, t.font_size];
    };
    expect(font(0)).toEqual(["default", 400, 10]);
    expect(font(2)).toEqual(["Noto Sans", 700, 14]);
  });

  it("a_font_the_engine_does_not_have_warns_once", () => {
    /** A host that measures what is written in Inter. */
    const inter: PlaceOptions = {
      measure: (text, font) => {
        expect(["", "Ab", "c"]).toContain(text);
        return font.family === "Inter" ? { width: text.length, ascent: 8, descent: 2 } : null;
      },
    };
    const warnings = (family: string, labels: Label[], options?: PlaceOptions): unknown[] => {
      const items = labels.map((label, i): LabelItem => ({ anchor: { type: "point", x: 40 + 60 * i, y: 50 }, label }));
      const result = place({ canvas: { width: 400, height: 100 }, defaults: { font: { family } }, items }, options);
      return (result.warnings ?? []).map((w) => {
        expect(w.code).toBe("unknown_font");
        return w.pointer;
      });
    };
    const text = (family: string) => ({ type: "text" as const, text: "Ab", font: { family } });
    const plain: Label = { type: "text", text: "Ab\r\nc" };
    // the bundled font by its names, and lists that accept it
    for (const family of ["default", "noto sans", "sans-serif", "Inter, sans-serif"]) expect(warnings(family, [plain])).toEqual([]);
    const labels: Label[] = [
      plain,
      text("Arial"),
      plain,
      { type: "composite", parts: [{ type: "icon", width: 9, height: 9 }, text("Georgia, serif")] },
      { type: "text", text: "Ab", width: 20, height: 10, font: { family: "Lato" } },
    ];
    const others = ["/items/1/label/font/family", "/items/3/label/parts/1/font/family"];
    expect(warnings("Inter", labels)).toEqual(["/defaults/font/family", ...others]);
    expect(warnings("Inter", labels, inter)).toEqual(others);
  });

  // (only here: the Rust engine shapes such texts)
  it("a_script_that_needs_shaping_warns_unless_the_host_measures_it", () => {
    const warnings = (options?: PlaceOptions, more: object = {}): unknown[] => {
      const label = (text: string, size = {}): LabelItem => ({ anchor: { type: "point", x: 50, y: 50 }, label: { type: "text", text, ...size } });
      const items = [label("Ab"), label("مصر", { width: 20, height: 10 }), label("مصر"), label("कि")];
      const result = place({ canvas: { width: 400, height: 100 }, items, ...more }, options);
      return (result.warnings ?? []).filter((w) => w.code !== "missing_glyphs").map((w) => [w.pointer, w.code, /\(\d labels\)/.exec(w.message)![0]]);
    };
    expect(warnings()).toEqual([["/items/2/label", "simple_shaping", "(2 labels)"]]);
    expect(warnings(undefined, { text: { shaping: "simple" } })).toEqual([]);
    expect(warnings({ measure: (text) => ({ width: 5 * text.length, ascent: 8, descent: 2 }) })).toEqual([]);
  });

  it("a_line_feed_breaks_the_line_of_a_part", () => {
    const part = composite([{ type: "text", text: "Paris\r\nii", align: "end" }]).parts![0]!;
    expect(part.text!.lines).toEqual(["Paris", "ii"]);
    // ascent and descent of the bundled font, and the default line pitch of 1.2
    const w = part.text!.line_widths!;
    near([part.box.w, part.box.h], [w[0]!, 25.62]);
    near(part.text!.baseline_offsets, [10.69, 22.69]);
    near(part.text!.x_offsets, [0, w[0]! - w[1]!]);
  });
});
