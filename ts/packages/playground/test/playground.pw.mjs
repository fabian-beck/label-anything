// Browser tests of the built playground (dist/): every scene solves in a worker and draws
// labels without overlaps, the two engines give identical layouts, options and share
// links take effect, labels keep off the controls on the canvas, and the picture scene
// adds labels where it is clicked.
import { expect, test } from "@playwright/test";
import { startServer } from "./server.mjs";

let server;
let base;

test.beforeAll(async () => {
  ({ server, url: base } = await startServer(0));
});

test.afterAll(() => server?.close());

/** Open a scene (a fresh page load) and wait for a solve with at least `minSolves` results. */
async function open(page, scene, minSolves = 1) {
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`${base}?t=${scene}#${scene}`);
  await page.waitForFunction(
    (n) => globalThis.playground?.result && globalThis.playground.history.length >= n,
    minSolves,
    { timeout: 30_000 },
  );
  return errors;
}

const stats = (page) => page.evaluate(() => globalThis.playground.result.stats);

for (const scene of ["map", "atlas", "network", "scatter", "lines", "swarm", "picture"]) {
  test(`${scene}: labels placed without overlaps, by the WebAssembly engine`, async ({ page }) => {
    const errors = await open(page, scene);
    const s = await stats(page);
    expect(s.placed).toBeGreaterThan(0);
    expect(s.hard_violations).toBe(0);
    expect(s.leader_crossings).toBe(0);
    expect(s.implementation).toMatch(/^wasm\//);
    // the canvas shows something
    const painted = await page.evaluate(() => {
      const c = document.getElementById("stage");
      const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
      let dark = 0;
      for (let i = 0; i < d.length; i += 16) if (d[i] < 80 && d[i + 1] < 80 && d[i + 2] < 80) dark++;
      return dark;
    });
    expect(painted).toBeGreaterThan(100);
    expect(errors).toEqual([]);
  });
}

for (const scene of ["map", "atlas", "network", "picture"]) {
  test(`${scene}: WebAssembly and TypeScript give identical placements`, async ({ page }) => {
    await open(page, scene);
    const r = await page.evaluate(async () => {
      const app = globalThis.playground;
      app.setPlaying(false);
      const res = await app.compareEngines();
      const strip = (p) => JSON.stringify({ ...p, cost_breakdown: undefined });
      const a = res.wasm.result.placements.map(strip);
      const b = res.ts.result.placements.map(strip);
      return { n: a.length, same: a.filter((p, i) => p === b[i]).length, impl: [res.wasm.result.stats.implementation, res.ts.result.stats.implementation] };
    });
    expect(r.impl[0]).toMatch(/^wasm\//);
    expect(r.impl[1]).toMatch(/^ts\//);
    expect(r.n).toBeGreaterThan(0);
    expect(r.same).toBe(r.n);
  });
}

test("in a narrow window every scene can be chosen and the title does not cover the numbers", async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 700 });
  await open(page, "map");
  const at = await page.evaluate(() => {
    const box = (s) => document.querySelector(s).getBoundingClientRect();
    const nav = document.getElementById("scenes");
    return { hidden: nav.scrollWidth - nav.clientWidth, chip: box("#hud-stats .chip").bottom, title: box("#hud-title .title").top };
  });
  expect(at.hidden).toBeLessThanOrEqual(0);
  expect(at.title).toBeGreaterThan(at.chip);
});

test("the engine's warnings about extra JSON fields are shown", async ({ page }) => {
  await open(page, "scatter");
  const field = page.locator(".json-edit textarea");
  await page.locator("details", { has: field }).locator("summary").click();
  await field.fill('{ "avoid": { "label": { "pionts": "hard" } } }');
  await expect(page.locator(".json-edit .status")).toContainText("class 'pionts' is not produced");
  await field.fill('{ "placement": { "offset": 3 } }');
  await expect(page.locator(".json-edit .status")).toHaveText("Added to the problem.");
});

test("the arrow keys move between the tabs", async ({ page }) => {
  await open(page, "scatter");
  await page.locator("#tab-options").focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.locator("#tab-inspect")).toBeFocused();
  await expect(page.locator("#panel-inspect")).toBeVisible();
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowLeft");
  await expect(page.locator("#panel-code")).toBeVisible();
});

test("an option changes the problem and the layout", async ({ page }) => {
  await open(page, "network");
  await page.evaluate(() => globalThis.playground.setPlaying(false));
  await page.locator('details[data-section="leaders"] summary').click();
  await page.locator('details[data-section="leaders"] button', { hasText: "curved" }).click();
  await page.waitForFunction(() => globalThis.playground.problem?.leaders?.style === "curved", null, { timeout: 20_000 });
  const s = await stats(page);
  expect(s.hard_violations).toBe(0);
  await expect(page.locator('details[data-section="leaders"] .count')).toHaveText("1 changed");
});

test("moving objects are solved warm-started, then settle", async ({ page }) => {
  await open(page, "swarm", 8);
  const kinds = await page.evaluate(() => globalThis.playground.history.map((s) => s.kind));
  expect(kinds.filter((k) => k === "warm").length).toBeGreaterThan(4);
  const warm = await page.evaluate(() => globalThis.playground.problem.warm_start?.placements?.length ?? 0);
  expect(warm).toBeGreaterThan(0);
  await page.evaluate(() => globalThis.playground.setPlaying(false));
  await page.waitForFunction(() => globalThis.playground.history.at(-1)?.kind === "settle", null, { timeout: 20_000 });
});

test("the Code tab follows a moving scene, and keeps its buttons and a selection meanwhile", async ({ page }) => {
  await open(page, "swarm", 2);
  const twoSolves = async () => {
    for (let i = 0; i < 2; i++) {
      const last = await page.evaluateHandle(() => globalThis.playground.result);
      await page.waitForFunction((r) => globalThis.playground.result !== r, last);
    }
  };
  await page.locator('.tabs button[data-tab="code"]').click();
  const pre = page.locator("#panel-code pre");
  const before = await pre.textContent();
  // a click during which the scene is solved again
  await page.getByRole("button", { name: "Copy", exact: true }).hover();
  await page.mouse.down();
  await twoSolves();
  await page.mouse.up();
  await expect(page.locator("#panel-code .row")).toContainText(/Copied|Selected/);
  await page.evaluate(() => getSelection().removeAllRanges());
  await expect.poll(() => pre.textContent()).not.toBe(before);
  await expect(page.locator("#panel-code p")).toContainText("Without its warm start");
  // a selection stays, and the text goes on when it is gone
  const selected = await pre.evaluate((el) => {
    getSelection().selectAllChildren(el);
    return String(getSelection());
  });
  await twoSolves();
  expect(await page.evaluate(() => String(getSelection()))).toBe(selected);
  await page.evaluate(() => {
    globalThis.playground.setPlaying(false);
    getSelection().removeAllRanges();
  });
  await expect.poll(() => pre.textContent()).not.toBe(selected);
});

test("the world map is a window on the map: labels are cut at its border, none moves while it is panned, and few when it is zoomed in", async ({ page }) => {
  const errors = await open(page, "map");
  // no solve is under way or about to start, and the labels have come to rest
  const quiet = async () => {
    let n = -1;
    for (let i = 0; i < 60; i++) {
      await page.waitForTimeout(350);
      const m = await page.evaluate(() => globalThis.playground.history.length);
      if (m === n) return;
      n = m;
    }
  };
  // the placed labels: where they are on the map (px of the map at zoom 1), and the view
  const labels = () =>
    page.evaluate(() => {
      const app = globalThis.playground;
      const v = app.scene.snapshot();
      const { width, height } = app.problem.canvas;
      const list = app.result.placements
        .filter((p) => p.placed)
        .map((p) => {
          const b = p.box;
          const shown = b.x < width && b.y < height && b.x + b.w > 0 && b.y + b.h > 0;
          return {
            id: p.id, x: (b.x - v.x) / v.k, y: (b.y - v.y) / v.k, w: b.w, h: b.h, shown,
            cut: shown && (b.x < 0 || b.y < 0 || b.x + b.w > width || b.y + b.h > height),
          };
        });
      return { v, width, height, list, pinned: app.result.stats.pinned, pin: app.problem.warm_start?.pin === true, kind: app.history.at(-1).kind };
    });
  const canvas = () => page.evaluate(() => globalThis.playground.problem.canvas);
  const box = await page.locator("#stage").boundingBox();
  const [cx, cy] = [box.x + box.width * 0.55, box.y + box.height * 0.4];
  /**
   * Pans by 120 px to the left and 40 px up, in steps. Of the labels whose place is still in
   * view: how many stay exactly where they are on the map, move, or are lost. (A name whose
   * place has gone out of view may get one in view.)
   */
  const pan = async () => {
    const before = await labels();
    for (let s = 0; s < 4; s++) {
      await page.mouse.move(cx, cy);
      await page.mouse.down();
      await page.mouse.move(cx - 15, cy - 5, { steps: 2 });
      await page.mouse.move(cx - 30, cy - 10, { steps: 2 });
      await page.mouse.up();
      await quiet();
    }
    const after = await labels();
    const now = new Map(after.list.map((l) => [l.id, l]));
    const { v, width, height } = after;
    const t = { stayed: 0, moved: 0, lost: 0, after };
    for (const a of before.list) {
      // where the label is in the view now, if it kept its place on the map
      const [x, y] = [a.x * v.k + v.x, a.y * v.k + v.y];
      const stillShown = x < width && y < height && x + a.w > 0 && y + a.h > 0;
      const b = now.get(a.id);
      if (!b) t.lost += stillShown ? 1 : 0;
      else if (stillShown) t[Math.hypot(b.x - a.x, b.y - a.y) * v.k < 0.01 ? "stayed" : "moved"]++;
    }
    return t;
  };

  expect((await canvas()).overscan).toBeGreaterThan(0);
  // the controls on the map are no obstacles: labels would dodge them as the map moves (the
  // countries are the regions of the map, and layers of regions have no class)
  expect(await page.evaluate(() => globalThis.playground.problem.obstacles.vector.filter((l) => l.class !== undefined))).toEqual([]);
  // zoomed in, the labels that sit at their items are pinned too: of those that are still
  // there, nearly all have their box exactly where the host moved it (one gives way where two
  // of them meet), and no settle solve follows
  const kept = () =>
    page.evaluate(() => {
      const app = globalThis.playground;
      const now = new Map(app.result.placements.map((p) => [p.id, p]));
      const t = { pin: app.problem.warm_start?.pin, kind: app.history.at(-1).kind, kept: 0, moved: 0 };
      for (const w of app.problem.warm_start?.placements ?? []) {
        const q = now.get(w.id);
        if (!w.box || w.pin === false || !q?.placed) continue;
        t[Math.hypot(q.box.x - w.box.x, q.box.y - w.box.y) < 0.01 ? "kept" : "moved"]++;
      }
      return t;
    });
  await page.mouse.move(cx, cy);
  for (let i = 0; i < 8; i++) {
    await page.mouse.wheel(0, -240);
    await page.waitForTimeout(100);
    if (i === 1) {
      await quiet();
      const z = await kept();
      expect([z.pin, z.kind]).toEqual([true, "warm"]);
      expect(z.kept).toBeGreaterThan(20);
      expect(z.kept).toBeGreaterThan(10 * z.moved);
    }
  }
  await quiet();
  const zoomed = await labels();
  expect(zoomed.v.k).toBeGreaterThan(4);
  // the region is the whole map, far larger than the view; labels cross the edges of the view
  const c = await canvas();
  expect(c.region[2]).toBeGreaterThan(4 * c.width);
  expect(zoomed.list.filter((l) => l.cut).length).toBeGreaterThan(0);

  // panned, the labels are pinned: none moves, none is lost, and no settle solve follows
  const pinned = await pan();
  expect(pinned.after.pin).toBe(true);
  expect(pinned.after.pinned).toBeGreaterThan(10);
  expect(pinned.after.kind).toBe("warm");
  expect(pinned.stayed).toBeGreaterThan(8);
  expect([pinned.moved, pinned.lost]).toEqual([0, 0]);

  // with the warm starts alone, some labels move as the map is panned
  await page.evaluate(() => globalThis.playground.setValue("view.pin", false));
  const warm = await pan();
  expect(warm.after.pin).toBe(false);
  expect(warm.moved + warm.lost).toBeGreaterThan(0);

  // without the window, every label is moved inside the view, and those at the border move with it
  await page.evaluate(() => globalThis.playground.setValue("param.window", false));
  await page.waitForFunction(() => globalThis.playground.problem.canvas.overscan === undefined, null, { timeout: 20_000 });
  await quiet();
  expect((await labels()).list.filter((l) => l.cut)).toEqual([]);
  const contained = await pan();
  expect(contained.moved + contained.lost).toBeGreaterThan(0);
  expect(errors).toEqual([]);
});

test("on a phone the world map has fewer and smaller names", async ({ page }) => {
  const names = () => page.evaluate(() => globalThis.playground.result.placements.map((p) => p.text?.font_size ?? 0));
  await open(page, "map");
  const desktop = await names();
  await page.setViewportSize({ width: 390, height: 780 });
  // (the map of the wider window shows until the narrow one is solved)
  await expect.poll(async () => (await names()).length).toBeLessThan(0.7 * desktop.length);
  expect(Math.max(...(await names()))).toBeLessThan(11);
  expect(Math.max(...desktop)).toBeGreaterThan(18);
});

for (const scene of ["map", "atlas"]) {
  test(`${scene}: a pinch on a touchpad zooms fast, and zoomed out again the labels are those of before`, async ({ page }) => {
    const errors = await open(page, scene);
    // the labels of the whole map, once no solve is under way
    const labels = () =>
      page.evaluate(() => {
        const app = globalThis.playground;
        const list = app.result.placements.filter((p) => p.placed).map((p) => [p.id, [Math.round(p.box.x * 10), Math.round(p.box.y * 10), p.text?.lines.join(" ") ?? ""].join()]);
        return { k: app.scene.snapshot().k, list };
      });
    // 30 events of 3.3 px, as fingers spread by a few centimeters send them; the scale after every frame
    const pinch = (delta) =>
      page.evaluate(async (deltaY) => {
        const c = document.getElementById("stage");
        const r = c.getBoundingClientRect();
        const scales = [globalThis.playground.scene.snapshot().k];
        for (let i = 0; i < 50; i++) {
          if (i < 30) {
            const at = { clientX: r.left + r.width * 0.54, clientY: r.top + r.height * 0.32 };
            c.dispatchEvent(new WheelEvent("wheel", { deltaY, ctrlKey: true, bubbles: true, cancelable: true, ...at }));
          }
          await new Promise(requestAnimationFrame);
          scales.push(globalThis.playground.scene.snapshot().k);
        }
        return scales;
      }, delta);
    const rest = () => page.waitForTimeout(2000);
    await rest();
    const before = await labels();
    const scales = await pinch(-3.3);
    expect(scales.at(-1) / scales[0]).toBeGreaterThan(3);
    // (evenly: no frame zooms by more than a tenth or so, unless frames were dropped)
    const steps = scales.slice(1).map((k, i) => k / scales[i]).sort((a, b) => a - b);
    expect(steps[0]).toBeGreaterThanOrEqual(1);
    expect(steps[45]).toBeLessThan(1.15);
    await rest();
    expect((await labels()).list.map(([id]) => id)).not.toEqual(before.list.map(([id]) => id));
    await pinch(4);
    await rest();
    const after = await labels();
    expect(after.k).toBe(1);
    const now = new Map(after.list);
    expect(before.list.filter(([id, place]) => now.get(id) !== place)).toEqual([]);
    expect(errors).toEqual([]);
  });
}

test("a pinch with two fingers moves the map with them, and it does not jump when they are lifted one by one", async ({ page }) => {
  const errors = await open(page, "atlas");
  const views = await page.evaluate(() => {
    const c = document.getElementById("stage");
    const r = c.getBoundingClientRect();
    c.setPointerCapture = () => undefined; // (the pointers are made up)
    const send = (type, pointerId, x, y) =>
      c.dispatchEvent(new PointerEvent(type, { pointerId, pointerType: "touch", clientX: r.left + x, clientY: r.top + y, bubbles: true }));
    const view = () => {
      const { k, x, y } = globalThis.playground.scene.snapshot();
      return { k, x, y };
    };
    const out = {};
    send("pointerdown", 1, 300, 300);
    send("pointerdown", 2, 400, 300);
    send("pointermove", 1, 250, 330);
    send("pointermove", 2, 450, 330);
    out.pinched = view();
    send("pointerup", 1, 250, 330);
    send("pointermove", 2, 450, 330);
    out.lifted = view();
    send("pointermove", 2, 460, 335);
    out.panned = view();
    send("pointerup", 2, 460, 335);
    return out;
  });
  const { pinched, lifted, panned } = views;
  expect(pinched.k).toBeCloseTo(2, 9);
  // what was between the fingers, at (350, 300), still is, at (350, 330)
  expect((350 - pinched.x) / pinched.k).toBeCloseTo(350, 6);
  expect((330 - pinched.y) / pinched.k).toBeCloseTo(300, 6);
  expect(lifted).toEqual(pinched);
  expect(panned.x - lifted.x).toBeCloseTo(10, 6);
  expect(panned.y - lifted.y).toBeCloseTo(5, 6);
  expect(errors).toEqual([]);
});

test("the first labels show however fast the page loads", async ({ page }) => {
  // the clock stands at 10 ms until the map's problem goes to an engine, then it runs
  await page.addInitScript(() => {
    const real = performance.now.bind(performance);
    let start = Infinity;
    performance.now = () => 10 + Math.max(0, real() - start);
    const raf = globalThis.requestAnimationFrame.bind(globalThis);
    globalThis.requestAnimationFrame = (f) => raf(() => f(performance.now()));
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (message, ...rest) {
      // (the engines warm up with an empty problem)
      if (JSON.stringify(message)?.length > 5000) start = Math.min(start, real() - 100);
      return post.call(this, message, ...rest);
    };
  });
  await open(page, "map");
  expect((await stats(page)).placed).toBeGreaterThan(20);
});

for (const [scene, animate] of [["map", "zoom"], ["atlas", "zoom"], ["network", "layout"], ["swarm", "pause"]]) {
  test(`${scene}: once it is at rest, the labels change in one transition`, async ({ page }) => {
    const errors = await open(page, scene, scene === "swarm" ? 8 : 1);
    if (animate === "zoom") await page.waitForTimeout(1500);
    // the times at which drawn pixels differ from those of the frame before, from the last movement on
    const changes = await page.evaluate(async (animate) => {
      const app = globalThis.playground;
      const c = document.getElementById("stage");
      const probe = new OffscreenCanvas(c.width / 2, c.height / 2).getContext("2d", { willReadFrequently: true });
      const view = () => JSON.stringify([app.scene.snapshot?.() ?? null, app.scene.playing]);
      if (animate === "zoom") [...document.querySelectorAll("#hud-view button")].find((b) => b.textContent === "+").click();
      if (animate === "pause") app.setPlaying(false);
      let [end, last, before] = [performance.now(), "", null];
      const at = [];
      while (performance.now() - end < 2600) {
        await new Promise(requestAnimationFrame);
        const now = performance.now();
        if (view() !== last || app.scene.playing) [end, last, before, at.length] = [now, view(), null, 0];
        probe.clearRect(0, 0, c.width, c.height);
        probe.drawImage(c, 0, 0, c.width / 2, c.height / 2);
        const data = new Uint32Array(probe.getImageData(0, 0, c.width / 2, c.height / 2).data.buffer);
        if (before && data.some((v, i) => v !== before[i])) at.push(now - end);
        before = data;
      }
      return at;
    }, animate);
    // what the animation began ends within 100 ms or goes over into it; then no still time, and soon over
    const last = changes.filter((t) => t > 100);
    expect(last.length).toBeGreaterThan(3);
    const pauses = last.slice(1).map((t, i) => t - last[i]);
    expect(Math.max(...pauses)).toBeLessThan(200);
    expect(changes.at(-1)).toBeLessThan(1000);
    expect(errors).toEqual([]);
  });
}

test("atlas: a click on a paper names it and the papers it is linked to; a click beside the papers undoes it", async ({ page }) => {
  const errors = await open(page, "atlas");
  const box = await page.locator("#stage").boundingBox();
  const click = async (x, y) => {
    await page.mouse.click(box.x + x, box.y + y);
    await page.waitForTimeout(200);
    await page.waitForFunction(() => !globalThis.playground.scene.items().some((i) => i.required) === !globalThis.playground.problem.items.some((i) => i.required), null, { timeout: 20_000 });
    return page.evaluate(() => {
      const { problem, result, selected } = globalThis.playground;
      const placed = new Set(result.placements.filter((p) => p.placed).map((p) => p.id));
      const linked = problem.items.filter((i) => i.id.startsWith("p") && i.tier === 1);
      return { selected, title: result.placements.find((p) => p.id === "p0")?.text?.lines.join(" "), linked: linked.length, named: linked.filter((i) => placed.has(i.id)).length };
    });
  };
  const [x, y] = await page.evaluate(() => globalThis.playground.scene.anchors().get("p0"));
  const on = await click(x, y);
  expect([on.selected, on.title]).toEqual(["p0", "D³ Data-Driven Documents"]);
  expect(on.linked).toBeGreaterThan(50);
  expect(on.named).toBeGreaterThan(20);
  const off = await click(20, box.height - 100);
  expect([off.selected, off.linked]).toEqual([null, 0]);
  expect(errors).toEqual([]);
});

test("labels keep off the controls drawn on the canvas, and stay in place while one changes a little", async ({ page }) => {
  await open(page, "network", 3); // the statistics show from the first result on
  const overlay = () =>
    page.evaluate(() => globalThis.playground.problem.obstacles.vector.find((v) => v.class === "overlay")?.rects ?? []);
  const rects = await overlay();
  // the title, the statistics, the transport and the view buttons
  expect(rects.length).toBeGreaterThanOrEqual(4);
  // the middle of the statistics, in canvas px (the chip is redrawn at every solve)
  const [x, y] = await page.evaluate(() => {
    const r = document.querySelector("#hud-stats > *").getBoundingClientRect();
    const c = document.getElementById("stage").getBoundingClientRect();
    return [r.left - c.left + r.width / 2, r.top - c.top + r.height / 2];
  });
  expect(rects.some(([rx, ry, rw, rh]) => rx <= x && x <= rx + rw && ry <= y && y <= ry + rh)).toBe(true);
  // the statistics change at every solve: the obstacle stays when the chip shrinks a little,
  // and grows with it
  const [same, grown, w] = await page.evaluate(() => {
    const app = globalThis.playground;
    const chip = document.querySelector("#hud-stats > *");
    const rectOf = () => app.buildProblem("warm", false).problem.obstacles.vector.find((v) => v.class === "overlay").rects[1];
    const w = chip.getBoundingClientRect().width;
    const before = rectOf();
    chip.style.width = `${w - 12}px`;
    const same = JSON.stringify(rectOf()) === JSON.stringify(before);
    chip.style.width = `${w + 60}px`;
    return [same, rectOf()[2] - before[2], w];
  });
  expect(same).toBe(true);
  expect(grown).toBeGreaterThanOrEqual(56);
  expect(w).toBeGreaterThan(0);
});

test("a share link restores the scene and its options", async ({ page, context }) => {
  await open(page, "lines");
  await page.evaluate(() => {
    globalThis.playground.setValue("leaders.style", "elbow");
    globalThis.playground.setValue("param.mode", "column");
  });
  await page.waitForFunction(() => location.hash.startsWith("#lines:"), null, { timeout: 5000 });
  const hash = await page.evaluate(() => location.hash);
  const other = await context.newPage();
  await other.goto(`${base}?again${hash}`);
  await other.waitForFunction(() => globalThis.playground?.result, null, { timeout: 30_000 });
  const v = await other.evaluate(() => [globalThis.playground.scene.id, globalThis.playground.getValue("leaders.style"), globalThis.playground.getValue("param.mode")]);
  expect(v).toEqual(["lines", "elbow", "column"]);
});

test("a share link with options that are gone opens with the others", async ({ page }) => {
  const state = { o: { leaders: { style: "elbow", clearance: "1em" }, solver: { strategy: "greedy" }, priority: { omission: "weighted" } }, v: {}, p: {} };
  const errors = await open(page, `scatter:${Buffer.from(JSON.stringify(state)).toString("base64url")}`);
  const v = await page.evaluate(() => ["leaders.style", "solver.effort", "priority.omission"].map((k) => globalThis.playground.getValue(k)));
  expect(v).toEqual(["elbow", "low", "strict"]);
  expect((await stats(page)).placed).toBeGreaterThan(0);
  expect(errors).toEqual([]);
});

test("clicking the picture adds a label there", async ({ page }) => {
  await open(page, "picture");
  const box = await page.locator("#stage").boundingBox();
  // the middle of the photo (it is centred on the drawing)
  await page.mouse.click(box.x + box.width / 2 + 5, box.y + box.height / 2 + 120);
  await page.waitForFunction(() => globalThis.playground.result.placements.some((p) => p.id === "u1"), null, { timeout: 20_000 });
  const p = await page.evaluate(() => globalThis.playground.result.placements.find((q) => q.id === "u1"));
  expect(p.placed).toBe(true);
});
