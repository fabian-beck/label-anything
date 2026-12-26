// Browser tests of the live examples of the documentation's home page (dist/showcase.js, on
// a page with figures marked as docs/index.md marks them): each takes the place of its
// static picture with the labels of that picture (the problems are those of
// examples/showcase), a hover makes an item stand out and names it, the chart's variables
// can be changed, the map panned and zoomed, the graph's nodes dragged, the photograph's
// margins chosen.
import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { startServer } from "./server.mjs";

const SHOWCASE = fileURLToPath(new URL("../../../../examples/showcase/", import.meta.url));
const committed = (name) => JSON.parse(readFileSync(`${SHOWCASE}${name}.json`, "utf8"));

let server;
let base;

test.beforeAll(async () => {
  ({ server, url: base } = await startServer(0));
});

test.afterAll(() => server?.close());

const PIXEL = "data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==";
const figure = (name) => `<figure data-la-example="${name}"><p><a href="#"><img alt="${name}" src="${PIXEL}" width="960" height="600"></a></p><figcaption>${name}</figcaption></figure>`;
// the figures as docs/index.md has them, with just enough style to lay them out
const PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>showcase</title>
<style>
  body { margin: 0; font: 16px/1.5 system-ui, sans-serif; }
  figure { margin: 16px auto; max-width: 960px; }
  [hidden] { display: none !important; }
  .la-example__stage { position: relative; }
  .la-example__svg { display: block; width: 100%; height: auto; }
  .la-example__svg text { font-family: "LA Noto Sans", sans-serif; white-space: pre; }
  .la-example__tip, .la-example__zoom, .la-example__note { position: absolute; }
  .la-example__zoom { top: 4px; right: 4px; }
</style></head>
<body>
${["economies", "europe", "retina", "modules"].map(figure).join("\n")}
<script type="module" src="../showcase.js"></script>
</body></html>`;

/** Opens the page and waits for an example to be live and at rest. */
async function open(page, name) {
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "warning" && errors.push(m.text()));
  await page.route(`${base}showcase-test/`, (route) => route.fulfill({ contentType: "text/html; charset=utf-8", body: PAGE }));
  await page.goto(`${base}showcase-test/`);
  const fig = page.locator(`[data-la-example="${name}"]`);
  await fig.scrollIntoViewIfNeeded();
  await page.waitForFunction((n) => globalThis.labelAnythingShowcase?.stages[n]?.live, name, { timeout: 30_000 });
  await rest(page, name);
  await fig.locator(".la-example__svg").scrollIntoViewIfNeeded();
  return { fig, errors };
}

/** Waits until nothing is being solved and nothing moves. */
async function rest(page, name) {
  await page.waitForTimeout(100);
  await page.waitForFunction((n) => globalThis.labelAnythingShowcase.stages[n].idle, name, { timeout: 20_000 });
}

/** The latest result of an example: its placed labels (id, box, leader points, lines), and the labels drawn. */
const state = (page, name) =>
  page.evaluate((n) => {
    const s = globalThis.labelAnythingShowcase.stages[n];
    return {
      total: s.result.stats.total,
      placed: s.result.placements
        .filter((p) => p.placed)
        .map((p) => ({ id: p.id, box: p.box, rotation: p.rotation ?? 0, leader: p.leader?.points ?? null, lines: p.text?.lines ?? [] })),
      drawn: [...s.labels.querySelectorAll(".la-item")].map((e) => e.getAttribute("data-id")),
      solves: s.solves,
    };
  }, name);

/** A point of the drawing, in the page's client coordinates. */
const client = (page, name, x, y) =>
  page.evaluate(([n, x, y]) => {
    const p = new DOMPoint(x, y).matrixTransform(globalThis.labelAnythingShowcase.stages[n].svg.getScreenCTM());
    return [p.x, p.y];
  }, [name, x, y]);

const anchor = (page, name, id) => page.evaluate(([n, id]) => [...globalThis.labelAnythingShowcase.examples[n].anchors().get(id)], [name, id]);

/** The corners of a placed label: its box turned by its rotation (degrees, clockwise on screen) about the box's center. */
function corners({ box: b, rotation }) {
  const [cx, cy] = [b.x + b.w / 2, b.y + b.h / 2];
  const t = (rotation * Math.PI) / 180;
  const [c, s] = [Math.cos(t), Math.sin(t)];
  return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([u, v]) => {
    const [x, y] = [(u * b.w) / 2, (v * b.h) / 2];
    return [cx + x * c - y * s, cy + x * s + y * c];
  });
}

/** Whether two convex quadrilaterals are apart, up to 0.01 px: one of their edges' normals separates them. */
function apart(p, q) {
  for (const poly of [p, q]) {
    for (let k = 0; k < 4; k++) {
      const [[x0, y0], [x1, y1]] = [poly[k], poly[(k + 1) % 4]];
      const [nx, ny] = [y1 - y0, x0 - x1];
      const len = Math.hypot(nx, ny);
      const a = p.map(([x, y]) => (x * nx + y * ny) / len);
      const b = q.map(([x, y]) => (x * nx + y * ny) / len);
      if (Math.max(...a) <= Math.min(...b) + 0.01 || Math.max(...b) <= Math.min(...a) + 0.01) return true;
    }
  }
  return false;
}

function expectDisjoint(placed) {
  for (let i = 0; i < placed.length; i++) {
    for (let j = i + 1; j < placed.length; j++) {
      expect(apart(corners(placed[i]), corners(placed[j])), `${placed[i].id} and ${placed[j].id} overlap`).toBe(true);
    }
  }
}

test("each example takes the place of its static picture, with every placed label drawn", async ({ page }) => {
  for (const name of ["economies", "europe", "retina", "modules"]) {
    const { fig, errors } = await open(page, name);
    await expect(fig.locator("img")).toBeHidden();
    await expect(fig.locator(".la-example__svg")).toBeVisible();
    const s = await state(page, name);
    expect(s.placed.length).toBeGreaterThan(0);
    expect(new Set(s.drawn)).toEqual(new Set(s.placed.map((p) => p.id)));
    expectDisjoint(s.placed);
    await expect(fig.locator(".la-example__status")).toHaveText(new RegExp(`^${s.placed.length} of ${s.total} labels in `));
    // the live caption takes the place of the static one
    await expect(fig.locator("figcaption .la-example__caption")).not.toBeEmpty();
    expect(errors).toEqual([]);
  }
});

test("the examples start from the problems of the static figures", async ({ page }) => {
  // the chart: the SVG the engine reads, and the bubbles, are those of economies.py
  await open(page, "economies");
  const chart = await page.evaluate(() => globalThis.labelAnythingShowcase.examples.economies.problem());
  const eco = committed("economies");
  expect(chart.obstacles.svg.source).toBe(readFileSync(`${SHOWCASE}economies-chart.svg`, "utf8"));
  expect(chart.items.map((it) => [it.id, it.anchor, it.priority])).toEqual(eco.items.map((it) => [it.id, it.anchor, it.priority]));
  expect({ ...chart, items: 0, obstacles: 0 }).toEqual({ ...eco, items: 0, obstacles: 0 });
  // the map: the countries' outlines and the capitals are those of europe.py
  await open(page, "europe");
  const map = await page.evaluate(() => globalThis.labelAnythingShowcase.examples.europe.problem());
  expect(map.items.map((it) => [it.id, it.anchor])).toEqual(committed("europe").items.map((it) => [it.id, it.anchor]));
  // the graph: the very problem
  await open(page, "modules");
  expect(await page.evaluate(() => globalThis.labelAnythingShowcase.examples.modules.problem())).toEqual(committed("modules"));
});

test("on a phone the type is as large as on a desktop, and fewer labels are shown", async ({ page }) => {
  /** The type sizes of the labels in px of the screen. */
  const type = (name) =>
    page.evaluate((n) => {
      const { svg, result } = globalThis.labelAnythingShowcase.stages[n];
      const scale = svg.getBoundingClientRect().width / svg.viewBox.baseVal.width;
      return result.placements.filter((p) => p.placed).map((p) => p.text.font_size * scale);
    }, name);
  await page.setViewportSize({ width: 375, height: 740 });
  await open(page, "retina");
  const names = (await state(page, "retina")).placed;
  expect(names.length).toBe(9);
  for (const { id, box } of names) expect(box.x + box.w <= 200 || box.x >= 760, `${id} is beside the photograph`).toBe(true);
  expect(Math.min(...(await type("retina")))).toBeGreaterThan(9);

  // every example but the photograph has a design for a phone: few names, none smaller than can be read
  await open(page, "europe");
  const map = await state(page, "europe");
  expectDisjoint(map.placed);
  expect(map.total).toBeLessThan(80);
  expect(map.placed.filter((p) => p.leader)).toEqual([]);
  const sizes = await type("europe");
  expect(Math.min(...sizes)).toBeGreaterThan(6.5);
  expect(Math.max(...sizes)).toBeLessThan(12);
  await open(page, "modules");
  const graph = await state(page, "modules");
  expectDisjoint(graph.placed);
  expect(graph.placed.length).toBeLessThan(40);
  expect(graph.placed.length).toBeGreaterThan(10);

  await open(page, "economies");
  const phone = (await state(page, "economies")).placed;
  expectDisjoint(phone);
  expect(Math.min(...(await type("economies")))).toBeGreaterThan(9);
  // turned, or in a wider window, there is room for more
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect.poll(async () => (await state(page, "economies")).placed.length).toBeGreaterThan(3 * phone.length);
  expect(Math.min(...(await type("economies")))).toBeGreaterThan(9);
  // and the design is the one of the static figure again
  await page.setViewportSize({ width: 375, height: 740 });
  await open(page, "modules");
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect.poll(() => page.evaluate(() => globalThis.labelAnythingShowcase.examples.modules.problem())).toEqual(committed("modules"));
});

test("hovering a mark or a label makes it stand out and names it, also without a label", async ({ page }) => {
  const { fig } = await open(page, "economies");
  const tip = fig.locator(".la-example__tip");
  await expect(tip).toBeHidden();
  // India's bubble
  await page.mouse.move(...(await client(page, "economies", ...(await anchor(page, "economies", "IND")))));
  await expect(tip).toBeVisible();
  await expect(tip).toContainText("India");
  await expect(tip).toContainText("GDP per person");
  await expect(fig.locator(".la-example")).toHaveClass(/has-hover/);
  await expect(fig.locator('.la-item.is-hover[data-id="IND"]')).toHaveCount(1);
  expect(await fig.locator(".la-item.is-hover").count()).toBe(1);
  // its label
  const s = await state(page, "economies");
  const jpn = s.placed.find((p) => p.id === "JPN").box;
  await page.mouse.move(...(await client(page, "economies", jpn.x + jpn.w / 2, jpn.y + jpn.h / 2)));
  await expect(tip).toContainText("Japan");
  // a bubble whose label was left out still tells its name
  const id = await page.evaluate(() => globalThis.labelAnythingShowcase.stages.economies.result.placements.find((p) => !p.placed).id);
  await page.mouse.move(...(await client(page, "economies", ...(await anchor(page, "economies", id)))));
  await expect(tip).toBeVisible();
  expect(await fig.locator(".la-item.is-hover").count()).toBe(0);
  expect((await tip.locator("strong").innerText()).length).toBeGreaterThan(2);
  await page.mouse.move(2, 2);
  await expect(tip).toBeHidden();
  await expect(fig.locator(".la-example")).not.toHaveClass(/has-hover/);
});

test("the chart's variables can be changed: the bubbles move and the labels are placed again", async ({ page }) => {
  const { fig, errors } = await open(page, "economies");
  const before = await anchor(page, "economies", "RUS");
  const solves = (await state(page, "economies")).solves;
  await fig.locator("select").nth(1).selectOption("area");
  await rest(page, "economies");
  const after = await anchor(page, "economies", "RUS");
  expect(after[0]).toBeCloseTo(before[0], 1); // across: unchanged
  expect(Math.abs(after[1] - before[1])).toBeGreaterThan(20); // up: by area now
  const s = await state(page, "economies");
  expect(s.solves).toBeGreaterThan(solves);
  expect(s.placed.length).toBeGreaterThan(80);
  expectDisjoint(s.placed);
  await expect(fig.locator("svg")).toContainText("Area (km², log scale)");
  // the same variable on both axes: they swap
  await fig.locator("select").nth(0).selectOption("area");
  await rest(page, "economies");
  expect(await page.evaluate(() => globalThis.labelAnythingShowcase.examples.economies.state)).toEqual({ x: "area", y: "gdppc", size: "gdp" });
  // the bubbles' area: the largest country by population is the largest bubble now
  await fig.locator("select").nth(2).selectOption("pop");
  await rest(page, "economies");
  await expect(fig.locator("svg")).toContainText("Area: Population");
  expect(errors).toEqual([]);
});

test("the map zooms and pans: more cities come, and the whole map has its first labels again", async ({ page }) => {
  const { fig, errors } = await open(page, "europe");
  const first = await state(page, "europe");
  expect(first.placed.some((p) => p.id.startsWith("city-"))).toBe(false);
  await fig.getByRole("button", { name: "Zoom in" }).click();
  await rest(page, "europe");
  await expect(fig.locator(".la-example__caption")).toHaveText(/ capitals, \d+ other cit(y|ies) and \d+ rivers? named/);
  const view = () => page.evaluate(() => ({ ...globalThis.labelAnythingShowcase.examples.europe.view }));
  const zoomed = await view();
  expect(zoomed.k).toBeGreaterThan(1.5);
  const s = await state(page, "europe");
  expect(s.placed.some((p) => p.id.startsWith("city-"))).toBe(true);
  expectDisjoint(s.placed);
  // a zoomed view is a window on the map: what lies a little beyond it is labeled as well,
  // and a label at its border is cut there, not moved inside
  const canvas = await page.evaluate(() => globalThis.labelAnythingShowcase.examples.europe.problem().canvas);
  expect(canvas.overscan).toBeGreaterThan(0);
  expect(canvas.region[2]).toBeCloseTo(canvas.width * zoomed.k, 1);
  const inView = (b) => b.x < canvas.width && b.y < canvas.height && b.x + b.w > 0 && b.y + b.h > 0;
  const cut = (b) => inView(b) && (b.x < 0 || b.y < 0 || b.x + b.w > canvas.width || b.y + b.h > canvas.height);
  expect(s.placed.filter((p) => cut(p.box)).length).toBeGreaterThan(0);
  // where the labels are on the map (px of the map at zoom 1)
  const onMap = async () => {
    const v = await view();
    const placed = (await state(page, "europe")).placed;
    return new Map(placed.map((p) => [p.id, { x: (p.box.x - v.x) / v.k, y: (p.box.y - v.y) / v.k, w: p.box.w, h: p.box.h, shown: inView(p.box) }]));
  };
  const before = await onMap();
  // a drag pans the zoomed map
  const [x, y] = await client(page, "europe", 440, 440);
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (let i = 1; i <= 8; i++) await page.mouse.move(x - i * 12, y - i * 6);
  await page.mouse.up();
  await rest(page, "europe");
  const panned = await view();
  expect(panned.k).toBeCloseTo(zoomed.k, 6);
  expect(panned.x).toBeLessThan(zoomed.x - 50);
  expect(panned.y).toBeLessThan(zoomed.y - 20);
  expectDisjoint((await state(page, "europe")).placed);
  // panned, the labels are pinned: every one whose place on the map shows is exactly there,
  // those at the border too (a river's name whose place is out of sight gets one in view)
  const after = await onMap();
  expect(await page.evaluate(() => globalThis.labelAnythingShowcase.stages.europe.result.stats.pinned)).toBeGreaterThan(15);
  let stayed = 0;
  for (const [id, a] of before) {
    const b = after.get(id);
    const stillShown = inView({ x: a.x * panned.k + panned.x, y: a.y * panned.k + panned.y, w: a.w, h: a.h });
    if (!stillShown) continue;
    expect(b, `${id} lost its label`).toBeDefined();
    expect(Math.hypot(b.x - a.x, b.y - a.y) * panned.k, `${id} moved`).toBeLessThan(0.01);
    stayed++;
  }
  expect(stayed).toBeGreaterThan(15);
  // Ctrl + wheel zooms about the pointer; the wheel alone scrolls the page
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -100);
  await page.keyboard.up("Control");
  await rest(page, "europe");
  expect((await view()).k).toBeGreaterThan(panned.k);
  await page.mouse.wheel(0, 1);
  await expect(fig.locator(".la-example__note")).toBeVisible();
  // back to the whole map: the labels of the first view
  await fig.getByRole("button", { name: "Whole map" }).click();
  await rest(page, "europe");
  expect(await view()).toEqual({ k: 1, x: 0, y: 0 });
  const back = await state(page, "europe");
  expect(back.placed.map((p) => [p.id, p.box])).toEqual(first.placed.map((p) => [p.id, p.box]));
  expect(errors).toEqual([]);
});

test("the map is zoomed: the names that sit at their item or along their river stay there, and Whole map brings the first labels back", async ({ page }) => {
  const { fig, errors } = await open(page, "europe");
  const first = await state(page, "europe");
  // every label with where it is: beside its item's anchor, and on the map (px at zoom 1)
  const names = () =>
    page.evaluate(() => {
      const sc = globalThis.labelAnythingShowcase;
      const v = sc.examples.europe.view;
      const { width, height } = sc.examples.europe.problem().canvas;
      return {
        v: { ...v, width, height },
        solves: sc.stages.europe.solves,
        list: sc.stages.europe.result.placements
          .filter((p) => p.placed)
          .map((p) => {
            const c = [p.box.x + p.box.w / 2, p.box.y + p.box.h / 2];
            return { id: p.id, model: p.model, side: p.anchor_side, turn: ((p.rotation ?? 0) * Math.PI) / 180, w: p.box.w, h: p.box.h, leader: !!p.leader, off: [c[0] - p.anchor[0], c[1] - p.anchor[1]], map: [(c[0] - v.x) / v.k, (c[1] - v.y) / v.k] };
          }),
      };
    });
  // of the labels both views have, without a leader: the cities' names that kept their
  // place beside their dot, the countries' names inside that kept theirs on the map, and
  // the rivers' names that kept theirs along the river (re-seated: a name keeps its gap
  // from the river in px, whatever the scale), or went over to the river's other side there.
  // A river's name whose place is out of sight gets one on the river's part in view
  const compare = (a, b) => {
    const now = new Map(b.list.map((l) => [l.id, l]));
    const t = { cities: 0, citiesMoved: 0, inside: 0, insideMoved: 0, rivers: 0, riversOver: 0, riversMoved: 0 };
    for (const l of a.list) {
      const m = now.get(l.id);
      if (!m || l.leader || m.leader) continue;
      const [dx, dy] = [(m.map[0] - l.map[0]) * b.v.k, (m.map[1] - l.map[1]) * b.v.k];
      const onMap = Math.hypot(dx, dy);
      // (the whole map has its coordinates rounded to 0.1 px, a zoomed view has not)
      if (/^(capital|city)-/.test(l.id)) t[Math.hypot(m.off[0] - l.off[0], m.off[1] - l.off[1]) < 0.2 ? "cities" : "citiesMoved"]++;
      else if (l.id.startsWith("river-")) {
        const [x, y] = [l.map[0] * b.v.k + b.v.x, l.map[1] * b.v.k + b.v.y];
        if (x + l.w / 2 < 0 || y + l.h / 2 < 0 || x - l.w / 2 > b.v.width || y - l.h / 2 > b.v.height) continue;
        const along = Math.abs(dx * Math.cos(m.turn) + dy * Math.sin(m.turn));
        t[along >= 8 ? "riversMoved" : m.side === l.side ? "rivers" : "riversOver"]++;
      } else if (l.model === "internal" && m.model === "internal") t[onMap < 0.5 ? "inside" : "insideMoved"]++;
    }
    return t;
  };
  const whole = await names();
  await fig.getByRole("button", { name: "Zoom in" }).click();
  await rest(page, "europe");
  const zoomed = await names();
  expect(zoomed.v.k).toBeGreaterThan(1.5);
  // only the view the map glides to is labeled: solves on the way there, at whatever scales
  // the frames had, would make the labels depend on the frame rate
  expect(zoomed.solves).toBe(whole.solves + 1);
  const into = compare(whole, zoomed);
  // (a city's name gives way where a new city's dot or a more important name comes)
  expect(into.cities).toBeGreaterThan(20);
  expect(into.citiesMoved).toBeLessThanOrEqual(6);
  expect(into.inside).toBeGreaterThan(10);
  expect(into.insideMoved).toBeLessThanOrEqual(2);
  expect(into.rivers).toBeGreaterThan(8);
  // (at the new scale a river can bend into the side its name was on)
  expect(into.riversOver).toBeLessThanOrEqual(2);
  // (a river's name gives way to a new city's dot, too)
  expect(into.riversMoved).toBeLessThanOrEqual(1);
  // zoomed out again, the names shown stay like after any zoom; "Whole map" is there to
  // bring the first labels back
  await fig.getByRole("button", { name: "Zoom out" }).click();
  await rest(page, "europe");
  const out = await names();
  expect(out.v).toMatchObject({ k: 1, x: 0, y: 0 });
  expect(out.solves).toBe(zoomed.solves + 1);
  const back = compare(zoomed, out);
  expect(back.cities).toBeGreaterThan(20);
  expect(back.citiesMoved).toBeLessThanOrEqual(6);
  const reset = fig.getByRole("button", { name: "Whole map" });
  await expect(reset).toBeEnabled();
  await reset.click();
  await rest(page, "europe");
  const again = await state(page, "europe");
  expect(again.placed.map((p) => [p.id, p.box])).toEqual(first.placed.map((p) => [p.id, p.box]));
  await expect(reset).toBeDisabled();
  expect(errors).toEqual([]);
});

test("a node of the graph can be dragged: its edges follow, the labels make room, reset restores", async ({ page }) => {
  const { fig, errors } = await open(page, "modules");
  const first = await state(page, "modules");
  const at = await anchor(page, "modules", "core/index");
  const [x, y] = await client(page, "modules", ...at);
  // hovering it names it and keeps its neighbours' labels readable
  await page.mouse.move(x, y);
  await expect(fig.locator(".la-example__tip")).toContainText("Imported by");
  expect(await fig.locator(".la-item.is-related").count()).toBeGreaterThan(5);
  const reset = fig.getByRole("button", { name: "Reset the layout" });
  await expect(reset).toBeDisabled();
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) await page.mouse.move(x + i * 8, y - i * 6);
  await page.mouse.up();
  await rest(page, "modules");
  const moved = await anchor(page, "modules", "core/index");
  expect(moved[0]).toBeGreaterThan(at[0] + 60);
  expect(moved[1]).toBeLessThan(at[1] - 40);
  const s = await state(page, "modules");
  expect(s.solves).toBeGreaterThan(first.solves);
  expectDisjoint(s.placed);
  // an edge of the node ends where the node is now
  const problem = await page.evaluate(() => globalThis.labelAnythingShowcase.examples.modules.problem());
  const ends = problem.obstacles.vector[0].polylines.flatMap((l) => [l[0], l.at(-1)]);
  expect(ends.some(([ex, ey]) => Math.abs(ex - moved[0]) < 0.1 && Math.abs(ey - moved[1]) < 0.1)).toBe(true);
  await expect(reset).toBeEnabled();
  await reset.click();
  await rest(page, "modules");
  expect(await anchor(page, "modules", "core/index")).toEqual(at);
  expect((await state(page, "modules")).placed.map((p) => [p.id, p.box])).toEqual(first.placed.map((p) => [p.id, p.box]));
  expect(errors).toEqual([]);
});

test("the photograph's names go to the chosen margins", async ({ page }) => {
  const { fig, errors } = await open(page, "retina");
  const first = await state(page, "retina");
  expect(first.placed.length).toBe(first.total);
  expect(first.placed.some((p) => p.box.x > 480)).toBe(true); // a name on the right
  await fig.getByLabel("Names").selectOption("left");
  await rest(page, "retina");
  const s = await state(page, "retina");
  expect(s.placed.length).toBe(s.total);
  for (const p of s.placed) expect(p.box.x + p.box.w, p.id).toBeLessThan(480);
  expectDisjoint(s.placed);
  // hovering a part shows its outline and what it is
  await page.mouse.move(...(await client(page, "retina", ...(await anchor(page, "retina", "macula")))));
  await expect(fig.locator(".la-example__tip")).toContainText("Macula lutea");
  expect(await fig.locator(".la-ex-hover path").count()).toBeGreaterThan(0);
  expect(errors).toEqual([]);
});
