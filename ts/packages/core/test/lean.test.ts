// The lean entry point: the layouts of the root, no fonts, SVG or raster code in the bundle.
import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import * as core from "../src/index.js";
import * as lean from "../src/lean.js";
import { PROBLEMS } from "./util.js";

const problem = JSON.parse(readFileSync(`${PROBLEMS}scatter-basic.json`, "utf8")) as core.LabelProblem;
const measure = (text: string, font: core.FontSpec) => ({ width: text.length * font.size * 0.55, ascent: font.size * 0.9, descent: font.size * 0.25 });
const errorsOf = (p: core.LabelProblem, options: core.PlaceOptions = { measure }) => {
  try {
    lean.place(p, options);
  } catch (e) {
    expect(e).toBeInstanceOf(core.PlaceError);
    return (e as core.PlaceError).errors.map((i) => `${i.pointer} ${i.code}: ${i.message}`).join();
  }
  return "placed";
};

describe("lean entry", () => {
  it("places as the root entry does", () => {
    const strip = (r: core.LabelResult) => ({ ...r, stats: { ...r.stats, runtime_ms: 0, phases_ms: null } });
    expect(strip(lean.place(problem, { measure }))).toEqual(strip(core.place(problem, { measure })));
  });

  it("says what it lacks", () => {
    expect(errorsOf(problem, {})).toMatch(/\/defaults\/font invalid_value: .*options\.measure/);
    expect(errorsOf({ ...problem, obstacles: { svg: { source: "<svg xmlns='http://www.w3.org/2000/svg'/>", default_class: "ink" } } })).toContain("/obstacles/svg unsupported");
    const raster = { width: 1, height: 1, data: new Uint8Array(4) };
    expect(errorsOf(problem, { measure, raster })).toContain("/obstacles/raster unsupported");
  });

  it("leaves the fonts, the SVG backend and the raster decoders out", async () => {
    const entry = fileURLToPath(new URL("../dist/lean.js", import.meta.url));
    const r = await build({ entryPoints: [entry], bundle: true, minify: true, format: "esm", platform: "browser", write: false, metafile: true });
    const inputs = Object.entries(Object.values(r.metafile.outputs)[0]!.inputs).filter(([, i]) => i.bytesInOutput > 0).map(([p]) => p);
    expect(inputs.filter((p) => /generated\/fonts\.js|packages\/svg\/|raster\/dist\/(png|inflate|decode|process)\.js/.test(p))).toEqual([]);
  });
});
