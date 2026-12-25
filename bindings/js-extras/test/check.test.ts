// @vitest-environment jsdom
// What TypeScript says about the options of the helpers, JavaScript hears when it runs.
import cytoscape from "cytoscape";
import { select } from "d3-selection";
import L from "leaflet";
import { describe, expect, it } from "vitest";
import { labelCytoscape } from "../src/cytoscape.js";
import { labelSelection } from "../src/d3.js";
import { labelLayer } from "../src/leaflet.js";
import { labelMapLibre } from "../src/maplibre.js";
import { resolveFont } from "../src/options.js";
import { Overlay } from "../src/overlay.js";
import { labelAnything } from "../src/plot.js";
import { labelSigma } from "../src/sigma.js";
import { registerVegaTransform } from "../src/vega.js";
import { createWorkerEngine } from "../src/worker.js";
import { fakeEngine } from "./engines.js";

const towns = [{ code: "ba", name: "Bamberg", pop: "77" }, { code: "n", name: "Nuremberg", pop: "518" }];

/** Labels the towns with d3: the problem. */
function solve(options: object) {
  const engine = fakeEngine();
  const svg = select(document.body).append("svg").attr("width", 300).attr("height", 100);
  const dots = svg.selectAll("circle").data(towns).join("circle").attr("cx", (_, i) => 50 + 100 * i).attr("cy", 50).attr("r", 3);
  labelSelection(dots, "name", { engine, ...options });
  return engine.last.problem;
}

const graph = () => cytoscape({ headless: true, styleEnabled: true, elements: towns.map(({ code, ...data }) => ({ data: { id: code, ...data } })) });
const config = { container: document.body, options: {}, font: resolveFont(undefined), size: () => [100, 100] as const, collect: () => [] };

/** Each helper with the options `o`, by the name in its messages. */
const helpers: Record<string, (o: any) => unknown> = {
  labelSelection: solve,
  labelLayer: (o) => labelLayer(L, towns, o),
  labelMapLibre: (o) => labelMapLibre({} as never, towns, o),
  labelCytoscape: (o) => labelCytoscape(graph(), o),
  labelSigma: (o) => labelSigma({ getSetting: () => 0 } as never, o),
  labelAnything: (o) => labelAnything(towns, o),
  "registerVegaTransform: options": (options) => registerVegaTransform({} as never, { options }),
  "Overlay: options": (options) => new Overlay({ ...config, options }),
};

describe("options of the helpers", () => {
  it.each(Object.entries(helpers))("%s: a wrong name or kind is an error", (name, helper) => {
    const error = (o: object) => {
      expect(() => helper(o)).toThrow(TypeError);
      try {
        helper(o);
      } catch (e) {
        return (e as Error).message;
      }
    };
    expect(error({ leader: "elbow" })).toBe(`${name}: there is no option "leader" (did you mean "leaders"?)`);
    expect(error({ preset: "map", leaders: true })).toBe(`${name}: the option "leaders" must be a string, an object or false, not true`);
    expect(error({ padding: 4 })).toBe(`${name}: there is no option "padding": "canvasPadding" keeps the labels off the edge of the canvas; the space around each text is problem: { defaults: { padding: … } }`);
    if (name !== "labelAnything") expect(error({ font: "12px Arial" })).toBe(`${name}: the option "font" must be an object, not "12px Arial"`);
  });

  it("says where the setting belongs, or what there is", () => {
    expect(() => solve({ degrade: ["omit"] })).toThrow('there is no option "degrade", but a field of the problem: problem: { degrade: … }');
    expect(() => solve({ maxLabels: 5 })).toThrow('there is no option "maxLabels"; there are engine, text, id, priority, ');
    expect(() => solve({ font: { fontSize: 20 } })).toThrow('labelSelection: font: there is no option "fontSize"; there are family, size, weight, style');
    expect(() => solve({ background: "none" })).toThrow('the option "background" must be true or false, not "none"');
    expect(() => labelSelection(select(document.body), "name", "scatter" as never)).toThrow("labelSelection: the options must be an object");
    expect(() => new Overlay({ ...config, render: { color: "red" } as never })).toThrow('Overlay: render: there is no option "color"');
    expect(solve({ halo: undefined, leader: undefined, font: null }).items.length).toBe(2); // (not given)
  });

  it("reads ids and priorities from a field, as texts", () => {
    const { items } = solve({ id: "code", priority: "pop" });
    expect(items.map((i) => [i.id, i.priority])).toEqual([["ba", 77], ["n", 518]]);
    const engine = fakeEngine();
    labelCytoscape(graph(), { engine, text: "name", priority: "pop" });
    expect(engine.last.problem.items.map((i) => [i.id, (i.label as { text: string }).text, i.priority])).toEqual([["ba", "Bamberg", 77], ["n", "Nuremberg", 518]]);
  });

  it("the engine in a worker checks the options of a solve", async () => {
    const engine = createWorkerEngine(() => { throw new Error("no worker is asked"); });
    await expect(engine.place({ canvas: { width: 9, height: 9 }, items: [] }, { onProgress: () => {} } as never)).rejects.toThrow('place: there is no option "onProgress" (did you mean "progress"?)');
  });
});
