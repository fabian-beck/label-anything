// The graph helpers of `@label-anything/extras` with the real sigma.js and Cytoscape.js, which need
// WebGL and a canvas: what the unit tests, with a stand-in and a headless graph, cannot see.
import { expect, test } from "@playwright/test";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

const ORIGIN = "http://graphs.test/";
const PAGE = `
  import cytoscape from "cytoscape";
  import { MultiGraph } from "graphology";
  import Sigma from "sigma";
  import { labelCytoscape } from "@label-anything/extras/cytoscape";
  import { labelSigma } from "@label-anything/extras/sigma";
  import { labelGraph } from "../../../../examples/tutorials/js/browser/sigma.mjs";
  const container = document.querySelector("#graph");
  const pause = (ms) => new Promise((r) => setTimeout(r, ms));

  // the texts that sigma's layers show: they are drawn anew after each clearRect
  const texts = { labels: [], hovers: [] };
  const layer = (ctx) => ctx.canvas.className.replace("sigma-", "");
  const { clearRect, fillText } = CanvasRenderingContext2D.prototype;
  CanvasRenderingContext2D.prototype.clearRect = function (...a) { texts[layer(this)] = []; clearRect.apply(this, a); };
  CanvasRenderingContext2D.prototype.fillText = function (text, x, y) { texts[layer(this)]?.push({ text, x, y }); fillText.call(this, text, x, y); };

  /** 24 nodes in rows, their coordinates far from sigma's 0 to 1, labeled as in the tutorial or with options. */
  const sigma = (options) => {
    const graph = new MultiGraph();
    for (let i = 0; i < 24; i++) graph.addNode("n" + i, { label: "Node " + i, x: 100 * (i % 6), y: 80 * Math.floor(i / 6), size: 4 });
    const renderer = new Sigma(graph, container);
    return { renderer, labels: options ? labelSigma(renderer, options) : labelGraph(renderer) };
  };
  /** Where a node is on the page. */
  const at = (renderer, key) => renderer.framedGraphToViewport(renderer.getNodeDisplayData(key));

  /** 16 nodes in rows, their names drawn in this style, labeled. */
  const cyto = (style, options) => {
    const position = (i) => ({ x: 120 + 120 * (i % 4), y: 60 + 80 * Math.floor(i / 4) });
    const cy = cytoscape({
      container,
      layout: { name: "preset" },
      elements: Array.from({ length: 16 }, (_, i) => ({ data: { id: "n" + i, name: "payment service " + i }, position: position(i) })),
      style: [{ selector: "node", style: { label: "data(name)", width: 20, height: 20, "font-size": 12, ...style } }],
    });
    return { cy, labels: labelCytoscape(cy, options) };
  };
  /** The boxes in which Cytoscape draws the names (it adds 2 px to each side). */
  const boxes = (cy) => cy.nodes().filter((n) => n.style("text-opacity") !== "0").map((n) => {
    const b = n.boundingBox({ includeNodes: false, includeEdges: false }); // (the first alone has no effect in 3.34)
    return { id: n.id(), x1: b.x1 + 2, y1: b.y1 + 2, x2: b.x2 - 2, y2: b.y2 - 2 };
  });
  /** Whether two boxes overlap by more than 1 px. */
  const meet = (a, b) => Math.max(a.x1 - b.x2, b.x1 - a.x2, a.y1 - b.y2, b.y1 - a.y2) < -1;
  /** How far a box is from a node, a circle (below 0: inside of it). */
  const gap = (b, node) => {
    const { x, y } = node.position();
    return Math.hypot(Math.max(b.x1 - x, 0, x - b.x2), Math.max(b.y1 - y, 0, y - b.y2)) - node.width() / 2;
  };
  globalThis.t = { pause, texts, sigma, at, cyto, boxes, meet, gap };`;
let script;

test.beforeAll(async () => {
  const resolveDir = fileURLToPath(new URL(".", import.meta.url));
  const r = await build({ stdin: { contents: PAGE, resolveDir }, bundle: true, format: "esm", target: "es2022", write: false });
  script = r.outputFiles[0].text;
});

test.beforeEach(async ({ page }) => {
  const body = `<!doctype html><meta charset="utf-8"><style>body { margin: 0 } #graph { position: relative; width: 800px; height: 500px }</style><div id="graph"></div><script type="module" src="page.js"></script>`;
  await page.route(`${ORIGIN}**`, (route) =>
    route.request().url() === ORIGIN ? route.fulfill({ contentType: "text/html", body }) : route.fulfill({ contentType: "text/javascript", body: script }),
  );
  await page.goto(ORIGIN);
  await page.waitForFunction(() => globalThis.t);
});

test("sigma: every node is named beside it at once, and after a setting has changed", async ({ page }) => {
  const r = await page.evaluate(async () => {
    const { sigma, texts, at, pause } = globalThis.t;
    const { renderer, labels } = sigma();
    /** The names that are drawn, and the largest distance between one and its node, in px. */
    const named = () => ({
      names: new Set(texts.labels.map((t) => t.text)).size,
      near: Math.max(...texts.labels.map((t) => { const p = at(renderer, t.text.replace("Node ", "n")); return Math.hypot(t.x - p.x, t.y - p.y); })) < 70,
    });
    await pause(300);
    const first = named();
    renderer.setSetting("zIndex", true);
    labels.update();
    await pause(500);
    return [first, named()];
  });
  expect(r).toEqual([{ names: 24, near: true }, { names: 24, near: true }]);
});

test("sigma: the pointer shows the name of a node, once, with a label or without", async ({ page }) => {
  const named = async (key) => {
    const [x, y] = await page.evaluate((k) => { const p = globalThis.t.at(globalThis.g.renderer, k); return [p.x, p.y]; }, key);
    await page.mouse.move(x, y);
    await page.waitForTimeout(200);
    return page.evaluate((k) => { const of = (l) => globalThis.t.texts[l].filter((t) => t.text === k.replace("n", "Node ")).length; return { labels: of("labels"), hovers: of("hovers") }; }, key);
  };
  await page.evaluate(async () => {
    globalThis.g = globalThis.t.sigma({ text: (key) => (key === "n0" ? null : key.replace("n", "Node ")) });
    await globalThis.t.pause(300);
  });
  expect(await named("n0")).toEqual({ labels: 0, hovers: 1 });
  expect(await named("n8")).toEqual({ labels: 0, hovers: 1 });
  await page.mouse.move(2, 2);
  await page.waitForTimeout(200);
  expect(await page.evaluate(() => [globalThis.t.texts.labels.length, globalThis.t.texts.hovers.length])).toEqual([23, 0]);
});

for (const [how, style] of Object.entries({
  wrapped: { "text-wrap": "wrap", "text-max-width": 60 },
  "in capitals": { "text-transform": "uppercase" },
  "on a background": { "text-background-opacity": 1, "text-background-color": "#eee", "text-background-padding": 6, "text-border-width": 2 },
  turned: { "text-rotation": "-15deg" },
})) {
  test(`Cytoscape: names that are drawn ${how} stand beside their nodes and cover nothing`, async ({ page }) => {
    const r = await page.evaluate((style) => {
      const { cyto, boxes, meet, gap } = globalThis.t;
      const { cy, labels } = cyto(style);
      const names = boxes(cy);
      return {
        placed: labels.result.stats.placed,
        drawn: names.length,
        far: names.filter((b) => gap(b, cy.getElementById(b.id)) > 10).length,
        overNodes: names.filter((b) => cy.nodes().some((n) => gap(b, n) < -1)).length,
        overNames: names.filter((b) => names.some((c) => c !== b && meet(b, c))).length,
      };
    }, style);
    expect(r).toEqual({ placed: 16, drawn: 16, far: 0, overNodes: 0, overNames: 0 });
  });
}

test("Cytoscape: a name stands in its node only where the drawn shape has room for it", async ({ page }) => {
  const r = await page.evaluate(() => {
    const { cyto, boxes } = globalThis.t;
    const shapes = ["rectangle", "diamond", "triangle", "star"];
    const shape = (n) => shapes[n.id().slice(1) % 4];
    const { cy } = cyto({ shape, width: 116, height: 36, "font-size": 10 });
    const inside = { drawn: 0, rectangle: 0, diamond: 0, triangle: 0, star: 0 };
    for (const b of boxes(cy)) {
      const n = cy.getElementById(b.id);
      inside.drawn++;
      if (Math.max(b.y1, n.position("y") - 18) < Math.min(b.y2, n.position("y") + 18)) inside[shape(n)]++;
    }
    return inside;
  });
  expect(r).toEqual({ drawn: 16, rectangle: 4, diamond: 0, triangle: 0, star: 0 });
});

test("Cytoscape: a group keeps its size and the names of its nodes, and is named above its frame", async ({ page }) => {
  const r = await page.evaluate(async () => {
    const { cyto, boxes, meet, gap, pause } = globalThis.t;
    const { cy, labels } = cyto({}, { leaders: false });
    cy.add({ data: { id: "group", name: "Group" } });
    cy.nodes("#n5, #n6, #n9").move({ parent: "group" });
    const group = cy.getElementById("group");
    const size = () => [group.outerWidth(), group.outerHeight()];
    labels.update();
    await pause(50);
    const before = size();
    labels.update();
    await pause(50);
    const names = boxes(cy);
    const frame = group.boundingBox({ includeLabels: false });
    const name = names.find((b) => b.id === "group");
    return {
      drawn: names.length,
      far: names.filter((b) => b.id !== "group" && gap(b, cy.getElementById(b.id)) > 10).length,
      overNames: names.filter((b) => names.some((c) => c !== b && meet(b, c))).length,
      above: name.y2 <= frame.y1 + 2 && name.y2 > frame.y1 - 10,
      sameSize: String(size()) === String(before),
    };
  });
  expect(r).toEqual({ drawn: 17, far: 0, overNames: 0, above: true, sameSize: true });
});

test("Cytoscape: a leader goes with its node, and is there only while its name is drawn", async ({ page }) => {
  const r = await page.evaluate(async () => {
    const { cyto, pause } = globalThis.t;
    const { cy } = cyto({ "min-zoomed-font-size": 8 }, { placement: { models: ["distant"] } });
    const leaders = () => [...document.querySelectorAll(".la-leader")];
    const leader = (id) => leaders().find((p) => p.dataset.id === id);
    /** How far from its node a leader starts. */
    const away = (id) => {
      const { x, y } = cy.getElementById(id).position();
      const start = leader(id).getPointAtLength(0);
      return Math.round(Math.hypot(start.x - x, start.y - y) - 10);
    };
    const out = { leaders: leaders().length, atRest: away("n5") };
    cy.getElementById("n5").position({ x: 700, y: 400 });
    cy.getElementById("n6").style("display", "none");
    cy.getElementById("n7").style("opacity", 0.5);
    await pause(50);
    Object.assign(out, { moved: away("n5"), ofHidden: !!leader("n6"), ofFaded: leader("n7").getAttribute("opacity") });
    cy.zoom(0.5);
    await pause(50);
    return { ...out, ofSmallNames: leaders().length };
  });
  expect(r).toEqual({ leaders: 16, atRest: 1, moved: 1, ofHidden: false, ofFaded: "0.5", ofSmallNames: 0 });
});
