// The chart helpers of `@label-anything/extras` on a real page: what depends on its styles,
// layout and text, which the unit tests (jsdom) do not have.
import { expect, test } from "@playwright/test";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

const ORIGIN = "http://charts.test/";
const PAGE = `
  import { create, select } from "d3-selection";
  import { labelSelection } from "@label-anything/extras/d3";
  /** A scatterplot of the names, labeled: the <svg> and the result. */
  const scatterplot = (names, { style, ...options } = {}) => {
    const svg = select(document.body).append("svg").attr("class", "chart").attr("width", 500).attr("height", 300);
    const dots = svg.selectAll("circle").data(names).join("circle").attr("cx", (_, i) => 60 + 130 * (i % 4)).attr("cy", (_, i) => 40 + 60 * Math.floor(i / 4)).attr("r", 4).attr("style", style);
    return { svg: svg.node(), result: labelSelection(dots, (d) => d, { font: { family: "Arial", size: 12 }, ...options }) };
  };
  /** The labels of which a line leaves the box it was given. */
  const strayed = ({ svg, result }) => [...svg.querySelectorAll(".la-label")].filter((t) => {
    const { box } = result.placements.find((p) => p.id === t.dataset.id);
    const left = svg.getBoundingClientRect().left + box.x;
    return (t.children.length ? [...t.children] : [t]).some((line) => {
      const drawn = line.getBoundingClientRect();
      return drawn.left < left - 0.5 || drawn.right > left + box.w + 0.5;
    });
  }).map((t) => t.textContent);
  /** The distance (px) of each label from its dot. */
  const gaps = (svg) => {
    const dots = [...svg.querySelectorAll("circle")].map((c) => c.getBoundingClientRect());
    return [...svg.querySelectorAll(".la-label")].map((t) => {
      const [a, b] = [dots[t.dataset.id], t.getBoundingClientRect()];
      return Math.hypot(Math.max(b.left - a.right, 0, a.left - b.right), Math.max(b.top - a.bottom, 0, a.top - b.bottom));
    });
  };
  globalThis.t = { create, gaps, labelSelection, scatterplot, strayed };`;
let script;

test.beforeAll(async () => {
  const resolveDir = fileURLToPath(new URL(".", import.meta.url));
  const r = await build({ stdin: { contents: PAGE, resolveDir }, bundle: true, format: "esm", target: "es2022", write: false });
  script = r.outputFiles[0].text;
});

/** Opens a page with this style sheet, or with this content security policy. */
async function open(page, css, policy) {
  const body = `<!doctype html><meta charset="utf-8">${css ? `<style>${css}</style>` : ""}<script type="module" src="page.js"></script>`;
  const headers = { "content-type": "text/html", ...(policy && { "content-security-policy": policy }) };
  await page.route(`${ORIGIN}**`, (route) =>
    route.request().url() === ORIGIN ? route.fulfill({ headers, body }) : route.fulfill({ contentType: "text/javascript", body: script }),
  );
  await page.goto(ORIGIN);
  await page.waitForFunction(() => globalThis.t);
}

test("labels keep to their boxes whatever the page's style sheets say", async ({ page }) => {
  await open(page, `body { font-variant-numeric: tabular-nums; letter-spacing: 1px; text-transform: uppercase } .chart text { font-size: 15px; text-anchor: middle }`);
  const r = await page.evaluate(() => {
    const chart = globalThis.t.scatterplot(["United Kingdom", "1,111.1 to 1,711.1", "Straße", "Ireland"]);
    return { placed: chart.result.stats.placed, strayed: globalThis.t.strayed(chart) };
  });
  expect(r).toEqual({ placed: 4, strayed: [] });
});

for (const dir of ["ltr", "rtl"]) {
  test(`Latin and Hebrew labels keep to their boxes and read right on a page with direction ${dir}`, async ({ page }) => {
    await open(page, `html { direction: ${dir} }`);
    const r = await page.evaluate(() => {
      const chart = globalThis.t.scatterplot(["Haifa?", "חיפה?", "האוניברסיטה,\nחיפה?"]);
      // where the question mark is, seen from the letter before it
      const marks = [...chart.svg.querySelectorAll(".la-label")].map((t) => {
        const last = t.getNumberOfChars() - 1;
        return t.getExtentOfChar(last).x < t.getExtentOfChar(last - 1).x ? "left" : "right";
      });
      return { marks, strayed: globalThis.t.strayed(chart) };
    });
    expect(r).toEqual({ marks: ["right", "left", "left"], strayed: [] });
  });
}

test("labels are beside dots that the page's CSS moves or sizes", async ({ page }) => {
  await open(page, `
    circle:nth-of-type(1) { translate: 40px 10px }
    circle:nth-of-type(2) { transform-box: fill-box; transform-origin: center; transform: scale(2) }
    circle:nth-of-type(3) { transform-origin: 60px 40px; transform: rotate(5deg) }
    circle:nth-of-type(4) { r: 20px }`);
  const gaps = await page.evaluate(() => globalThis.t.gaps(globalThis.t.scatterplot(["Rome", "Oslo", "Bern", "Lima"]).svg));
  expect(gaps).toHaveLength(4);
  expect(Math.min(...gaps)).toBeGreaterThan(0);
  expect(Math.max(...gaps)).toBeLessThan(6);
});

test("labels are beside dots that move by a style of their own", async ({ page }) => {
  await open(page);
  const gaps = await page.evaluate(() => {
    const style = "transform-box: fill-box; transform-origin: center; transform: scale(2)";
    return globalThis.t.gaps(globalThis.t.scatterplot(["Rome", "Oslo", "Bern"], { style }).svg);
  });
  expect(gaps).toHaveLength(3);
  expect(Math.min(...gaps)).toBeGreaterThan(0);
  expect(Math.max(...gaps)).toBeLessThan(6);
});

test("labels in a group of the caller are beside their dots, wherever that group is", async ({ page }) => {
  await open(page);
  const gaps = await page.evaluate(() => {
    const svg = globalThis.t.create("svg").attr("viewBox", "0 0 300 200").attr("width", 600);
    document.body.append(svg.node());
    const plot = svg.append("g").attr("transform", "translate(40,30) rotate(5)");
    const dots = plot.selectAll("circle").data(["Rome", "Oslo"]).join("circle").attr("cx", (_, i) => 60 + 120 * i).attr("cy", 60).attr("r", 4);
    globalThis.t.labelSelection(dots, (d) => d, { container: plot.append("g").node() });
    return globalThis.t.gaps(svg.node());
  });
  expect(gaps).toHaveLength(2);
  expect(Math.max(...gaps)).toBeLessThan(6);
});

test("a chart is labeled without a complaint under a policy that forbids inline styles", async ({ page }) => {
  const complaints = [];
  page.on("console", (m) => complaints.push(m.text()));
  await open(page, undefined, "default-src 'self'");
  const placed = await page.evaluate(() => globalThis.t.scatterplot(["Rome", "Oslo", "Bern"]).result.stats.placed);
  expect({ placed, complaints }).toEqual({ placed: 3, complaints: [] });
});

test("a label lets the mouse through to the chart below it", async ({ page }) => {
  await open(page);
  const hit = await page.evaluate(() => {
    const { svg } = globalThis.t.scatterplot(["Rome"]);
    const { x, y, width, height } = svg.querySelector(".la-label").getBoundingClientRect();
    return document.elementFromPoint(x + width / 2, y + height / 2).localName;
  });
  expect(hit).toBe("svg");
});

test("a chart that is not in the page yet is labeled in its own font", async ({ page }) => {
  await open(page);
  const font = await page.evaluate(() => {
    const svg = globalThis.t.create("svg").attr("width", 300).attr("height", 60).attr("font-size", 15).attr("style", "font-family: Georgia");
    const dots = svg.selectAll("circle").data(["Rome"]).join("circle").attr("cx", 30).attr("cy", 30).attr("r", 4);
    globalThis.t.labelSelection(dots, (d) => d);
    return svg.select("text").style("font");
  });
  expect(font).toBe("400 15px Georgia");
});
