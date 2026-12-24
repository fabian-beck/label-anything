// The worker engine of `@label-anything/extras` in real workers: what the unit tests, with
// in-process stand-ins, cannot show. The page has no shared memory (it is not cross-origin
// isolated), as most pages.
import { expect, test } from "@playwright/test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const ORIGIN = "http://worker.test/";
const FONT = `new FontFace("Web Font", "url(${ORIGIN}font.ttf)")`;
const files = new Map([["font.ttf", readFileSync(new URL("../../../../fonts/NotoSans-Bold.ttf", import.meta.url))]]);

const PAGE = `
  import { canvasMeasure, LatestRunner } from "@label-anything/extras";
  import { createWorkerEngine } from "@label-anything/extras/worker";
  const engine = (name) => createWorkerEngine(() => new Worker(name + ".js", { type: "module" }));
  const problem = (n = 1, family = "Arial") => ({
    canvas: { width: 1000, height: 1000 },
    defaults: { font: { family, size: 12 } },
    items: Array.from({ length: n }, (_, i) => ({
      id: "i" + i, anchor: { type: "point", x: (i * 137) % 1000, y: (i * 71) % 1000 }, label: { type: "text", text: "Label number " + i },
    })),
  });
  globalThis.t = { canvasMeasure, engine, LatestRunner, problem };`;
const WORKERS = {
  core: `import * as core from "@label-anything/core"; import { serveEngine } from "@label-anything/extras/worker"; serveEngine(core);`,
  late: `import * as core from "@label-anything/core"; import { serveEngine } from "@label-anything/extras/worker";
    const font = ${FONT}; self.fonts.add(font); await font.load(); await new Promise((r) => setTimeout(r, 200));
    serveEngine(core);`,
  broken: `import { serveEngine } from "@label-anything/extras/worker"; await Promise.reject(new Error("no module")); serveEngine({});`,
};

test.beforeAll(async () => {
  for (const [name, contents] of Object.entries({ page: PAGE, ...WORKERS })) {
    const r = await build({ stdin: { contents, resolveDir: HERE }, bundle: true, format: "esm", target: "es2022", write: false });
    files.set(`${name}.js`, r.outputFiles[0].contents);
  }
});

test.beforeEach(async ({ page }) => {
  await page.route(`${ORIGIN}**`, (route) => {
    const name = new URL(route.request().url()).pathname.slice(1);
    if (!name) return route.fulfill({ contentType: "text/html", body: `<!doctype html><script type="module" src="page.js"></script>` });
    if (!files.has(name)) return route.fulfill({ status: 404 });
    return route.fulfill({ contentType: name.endsWith(".js") ? "text/javascript" : "font/ttf", body: Buffer.from(files.get(name)) });
  });
  await page.goto(ORIGIN);
  await page.waitForFunction(() => globalThis.t);
});

test("labels appear while the view keeps moving", async ({ page }) => {
  const r = await page.evaluate(async () => {
    const { engine, LatestRunner, problem } = globalThis.t;
    const runner = new LatestRunner(engine("core"));
    let shown = 0;
    const errors = [];
    const start = performance.now();
    while (performance.now() - start < 2500) {
      runner.run(() => ({ problem: problem(300), onResult: () => shown++ }), (e) => errors.push(String(e)));
      await new Promise((done) => setTimeout(done, 16));
    }
    return { isolated: globalThis.crossOriginIsolated, shown, errors };
  });
  expect(r.isolated).toBe(false);
  expect(r.errors).toEqual([]);
  expect(r.shown).toBeGreaterThan(2);
});

test("a worker may prepare before it serves", async ({ page }) => {
  const placed = await page.evaluate(async () => {
    const { engine, problem } = globalThis.t;
    const e = engine("late");
    const results = await Promise.all([e.place(problem(2)), e.place(problem(3))]);
    return results.map((x) => x.stats.placed);
  });
  expect(placed).toEqual([2, 3]);
});

test("solves reject when the script does not load or the preparation fails", async ({ page }) => {
  const [missing, broken] = await page.evaluate(() => {
    const { engine, problem } = globalThis.t;
    return Promise.all(["missing", "broken"].map((name) => engine(name).place(problem()).then(() => "placed", (e) => e.message)));
  });
  expect(missing).toContain("its script did not load");
  expect(broken).toContain("no module");
});

test("a web font measures the same in the page and in a worker that loaded it", async ({ page }) => {
  const r = await page.evaluate(async (font) => {
    const { canvasMeasure, engine, problem } = globalThis.t;
    const spec = { family: "Web Font", size: 12, weight: 400, italic: false };
    const measure = canvasMeasure();
    const before = measure("Label number 0", spec).width; // the fallback font
    const face = (0, eval)(font);
    await face.load();
    document.fonts.add(face);
    const width = async (name) => (await engine(name).place(problem(1, "Web Font"))).placements[0].box.w;
    return { before, after: measure("Label number 0", spec).width, late: await width("late"), core: await width("core") };
  }, FONT);
  expect(r.after).not.toBeCloseTo(r.before, 1);
  const padding = r.core - r.before; // the worker without the font has the fallback's width
  expect(r.late).toBeCloseTo(r.after + padding, 3);
});
