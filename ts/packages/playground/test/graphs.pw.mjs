// The graph helpers of `@label-anything/extras` with the real sigma.js and Cytoscape.js, which need
// WebGL and a canvas: what the unit tests, with a stand-in and a headless graph, cannot see.
import { expect, test } from "@playwright/test";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

const ORIGIN = "http://graphs.test/";
const PAGE = `
  import { MultiGraph } from "graphology";
  import Sigma from "sigma";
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
  globalThis.t = { pause, texts, sigma, at };`;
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
