// MapLibre GL JS symbol placement (variable anchors, collision detection) for the Label Anything
// benchmark, run in headless Chromium (playwright-core).
//
//   node bench/baselines/maplibre_layout.mjs scene.json out.json
//
// scene.json is written by bench/baselines/maplibre_baseline.py (canvas px): the canvas, the label area,
// the labels in priority order (anchor, mark radius, box w x h, offset) and the obstacles as circles and
// squares. The page (served from 127.0.0.1, as MapLibre loads its worker from its own URL) draws a map of
// the canvas plus a margin, in Web Mercator at zoom 4, with every canvas point at its own screen pixel
// (map.unproject), and three symbol layers, placed top first:
//
//   walls  squares that cover everything outside the label area up to the end of MapLibre's collision
//          grid (100 px past the viewport): icons that are always drawn and block labels;
//   marks  the marks of all items and the obstacles: circle and square icons of their size, likewise;
//   labels one symbol per label whose text is an inline image of exactly the box (`["image", id]` in
//          `format`; no glyphs), `text-variable-anchor-offset` = the problem's positions in its order,
//          each the anchor opposite the position with the offset that puts the box at the support point
//          of the mark inflated by the offset (spec §6.1), `symbol-sort-key` = the rank, padding 0.
//
// MapLibre places each label at the first anchor whose box hits nothing already placed (greedy, in sort
// key order) or hides it. Output: per placed label its collision box (canvas px).
import { createServer } from 'node:http';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { chromium } from 'playwright-core';

const [scenePath, outPath] = process.argv.slice(2);
if (!scenePath || !outPath) {
  console.error('usage: node maplibre_layout.mjs scene.json out.json');
  process.exit(2);
}
const sc = JSON.parse(readFileSync(scenePath, 'utf8'));
const require = createRequire(import.meta.url);
const dist = dirname(require.resolve('maplibre-gl/package.json')) + '/dist';
const pwVersion = require('playwright-core/package.json').version;

const PAGE = `<!doctype html><html><head><meta charset="utf-8">
<style>html,body{margin:0;padding:0;overflow:hidden}#map{position:absolute;left:0;top:0}</style></head>
<body><div id="map"></div></body></html>`;

// local server: the page, MapLibre's modules and empty glyph ranges (the labels have no glyphs)
const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  if (url.pathname === '/') {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(PAGE);
  } else if (/^\/maplibre-gl(-worker)?\.mjs$/.test(url.pathname)) {
    res.writeHead(200, { 'content-type': 'text/javascript' });
    res.end(readFileSync(join(dist, url.pathname.slice(1))));
  } else if (url.pathname.startsWith('/glyphs/')) {
    res.writeHead(200, { 'content-type': 'application/x-protobuf' });
    res.end();
  } else {
    res.writeHead(404);
    res.end();
  }
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const origin = `http://127.0.0.1:${server.address().port}`;

const browser = await chromium.launch({
  executablePath: process.env.LA_CHROMIUM || undefined,
  args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--ignore-gpu-blocklist'],
});
let out;
try {
  // the page as large as the map (the same margin as in the page)
  const [ax0, ay0, ax1, ay1] = sc.area;
  const margin = Math.ceil(Math.max(ax0, ay0, sc.width - ax1, sc.height - ay1, 0)) + 100 + 4;
  const page = await browser.newPage({ deviceScaleFactor: 1, viewport: {
    width: Math.ceil(sc.width) + 2 * margin, height: Math.ceil(sc.height) + 2 * margin } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(origin + '/');
  out = await page.evaluate(solveInPage, { sc, origin });
  if (process.env.LA_MAPLIBRE_SCREENSHOT) await page.screenshot({ path: process.env.LA_MAPLIBRE_SCREENSHOT });
  if (out.error) throw new Error(out.error + (errors.length ? ` (${errors.join('; ')})` : ''));
  out.versions = { ...out.versions, chromium: browser.version(), 'playwright-core': pwVersion,
                   node: process.versions.node };
} finally {
  await browser.close();
  server.close();
}
writeFileSync(outPath, JSON.stringify(out));

// ------------------------------------------------------------------------------------------- in the page
async function solveInPage({ sc, origin }) {
  const ml = await import(origin + '/maplibre-gl.mjs');
  ml.setWorkerCount(1);
  const GRID = 100;  // MapLibre's collision grid reaches 100 px past the viewport (viewportPadding)
  const [ax0, ay0, ax1, ay1] = sc.area;
  const pad = Math.max(ax0, ay0, sc.width - ax1, sc.height - ay1, 0);
  const M = Math.ceil(pad) + GRID + 4;   // margin around the canvas: wall anchors stay on screen
  const W = Math.ceil(sc.width) + 2 * M, H = Math.ceil(sc.height) + 2 * M;
  const el = document.getElementById('map');
  el.style.width = W + 'px';
  el.style.height = H + 'px';

  const map = new ml.Map({
    container: el, center: [0.0123, 0.0137], zoom: 4,  // off tile corners: an anchor on one is in no tile
    interactive: false, fadeDuration: 0, attributionControl: false,
    renderWorldCopies: false, pixelRatio: 1, maxTileCacheSize: 0, canvasContextAttributes: { antialias: false },
    style: { version: 8, glyphs: origin + '/glyphs/{fontstack}/{range}.pbf', sources: {}, layers: [] },
  });
  await new Promise((ok, fail) => { map.once('load', ok); map.once('error', (e) => fail(e.error || e)); });

  const at = (x, y) => map.unproject([x + M, y + M]).toArray();  // canvas px -> [lng, lat]

  // images: a disc and a square for icons (64 px, scaled by icon-size), one image per label box
  const S = 64;
  const disc = new Uint8Array(S * S * 4), square = new Uint8Array(S * S * 4).fill(255);
  for (let j = 0; j < S; j++) for (let i = 0; i < S; i++) {
    const dx = i + 0.5 - S / 2, dy = j + 0.5 - S / 2;
    if (dx * dx + dy * dy <= (S / 2) * (S / 2)) disc.fill(255, (j * S + i) * 4, (j * S + i) * 4 + 4);
  }
  map.addImage('disc', { width: S, height: S, data: disc });
  map.addImage('square', { width: S, height: S, data: square });
  // label images: whole image pixels at pixelRatio R: at most 1/R px wider than the box, no taller (the
  // text size gives the height)
  const R = sc.pixel_ratio || 4;
  sc.labels.forEach((l, k) => {
    const w = Math.max(1, Math.ceil(l.w * R - 1e-6)), h = Math.max(1, Math.floor(l.h * R + 1e-6));
    const data = new Uint8Array(w * h * 4);
    for (let i = 0; i < w * h; i++) data.set([255, 0, 0, 255], 4 * i);  // opaque red: visible in screenshots
    map.addImage('L' + k, { width: w, height: h, data }, { pixelRatio: R });
  });

  // walls: squares of side T along the outside of the label area out to the grid's end
  const walls = [];
  const T = 2 * M - 8;  // reaches from the area's edge past the grid's end; centre inside the viewport
  const span = (a, b, step) => { const r = []; for (let v = a; v < b + step; v += step) r.push(Math.min(v, b)); return r; };
  const gx0 = -M - GRID, gy0 = -M - GRID, gx1 = sc.width + M + GRID, gy1 = sc.height + M + GRID;
  for (const y of span(gy0 + T / 2, gy1 - T / 2, T / 2)) {
    walls.push([ax0 - T / 2, y, T], [ax1 + T / 2, y, T]);
  }
  for (const x of span(gx0 + T / 2, gx1 - T / 2, T / 2)) {
    walls.push([x, ay0 - T / 2, T], [x, ay1 + T / 2, T]);
  }

  const feature = (x, y, props) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: at(x, y) }, properties: props });
  const wallFC = { type: 'FeatureCollection', features: walls.map(([x, y, s]) => feature(x, y, { img: 'square', size: s / S })) };
  const marks = [
    ...sc.labels.map((l) => feature(l.x, l.y, { img: 'disc', size: (2 * l.r) / S })),
    ...sc.circles.map(([x, y, r]) => feature(x, y, { img: 'disc', size: (2 * r) / S })),
    ...sc.squares.map(([x, y, s]) => feature(x, y, { img: 'square', size: s / S })),
  ];
  const markFC = { type: 'FeatureCollection', features: marks };

  // label anchors: the position p puts the box beyond the support point in direction d(p) of the mark's
  // bounding square inflated by the offset (spec §6.1 for the square: MapLibre collides the mark's icon by
  // its box, so the circle's diagonal points would hit it); MapLibre's anchor is the box point opposite p
  // (top -> bottom), offset in ems of text-size.
  // The text box is one line of text-line-height (1) x text-size high, as an image no taller than the
  // text size does not grow the line: text-size = the box height makes the text box the label box.
  const DIRS = { top: [0, -1], right: [1, 0], bottom: [0, 1], left: [-1, 0], 'top-right': [1, -1],
                 'bottom-right': [1, 1], 'top-left': [-1, -1], 'bottom-left': [-1, 1] };
  const opposite = (p) => p.replace('top', 'T').replace('bottom', 'top').replace('T', 'bottom')
    .replace('left', 'L').replace('right', 'left').replace('L', 'right');
  // An anchor at the top or bottom of the text moves the text box toward the point by 7/24 em: the line's
  // baseline sits 17/24 em below its top (shaping's default offset -17 of 24); the offset makes up for it.
  const BASELINE = 7 / 24;
  const labelFC = { type: 'FeatureCollection', features: sc.labels.map((l, k) => {
    const vao = [];
    for (const p of sc.positions) {
      const d = DIRS[p];
      if (!d) continue;
      // support point of the mark's bounding square (what MapLibre collides) inflated by the offset
      const n = Math.hypot(d[0], d[1]);
      const sx = d[0] * (l.r + l.offset / n), sy = d[1] * (l.r + l.offset / n);
      vao.push(opposite(p), [sx / l.h, sy / l.h + Math.sign(d[1]) * BASELINE]);
    }
    return feature(l.x, l.y, { k, img: 'L' + k, rank: k, size: l.h, vao });
  }) };

  map.addSource('walls', { type: 'geojson', data: wallFC, maxzoom: 4, buffer: 0 });
  map.addSource('marks', { type: 'geojson', data: markFC, maxzoom: 4, buffer: 0 });
  map.addSource('labels', { type: 'geojson', data: labelFC, maxzoom: 4, buffer: 0 });
  const icons = (id) => ({
    id, type: 'symbol', source: id,
    layout: { 'icon-image': ['get', 'img'], 'icon-size': ['get', 'size'], 'icon-allow-overlap': true,
              'icon-ignore-placement': false, 'icon-padding': 0, 'icon-rotation-alignment': 'viewport',
              'icon-pitch-alignment': 'viewport' },
    paint: { 'icon-opacity': id === 'walls' ? 0 : 1 },
  });
  map.addLayer({
    id: 'labels', type: 'symbol', source: 'labels',
    layout: { 'text-field': ['format', ['image', ['get', 'img']], {}], 'text-size': ['get', 'size'],
              'text-line-height': 1,               'text-variable-anchor-offset': ['get', 'vao'], 'text-padding': 0, 'symbol-sort-key': ['get', 'rank'],
              'text-allow-overlap': false, 'text-ignore-placement': false, 'text-rotation-alignment': 'viewport',
              'text-pitch-alignment': 'viewport', 'text-font': ['Noto Sans Regular'] },
  });
  map.addLayer(icons('marks'));  // above the labels: placed before them
  map.addLayer(icons('walls'));

  const idle = () => new Promise((ok) => map.once('idle', ok));
  await idle();

  // the placed label boxes from the collision index, by feature
  function read() {
    const pl = map.style.placement;
    const grid = pl.collisionIndex.grid;
    const res = [];
    for (let i = 0; i < grid.boxKeys.length; i++) {
      const key = grid.boxKeys[i];
      const rq = pl.retainedQueryData[key.bucketInstanceId];
      if (!rq || !rq.featureIndex.bucketLayerIDs[rq.bucketIndex].includes('labels')) continue;
      const vt = rq.featureIndex.loadVTLayers();
      const layer = vt._geojsonTileLayer || Object.values(vt)[0];
      const f = layer.feature(key.featureIndex);
      const b = grid.bboxes.slice(4 * i, 4 * i + 4);
      res.push({ k: f.properties.k, box: [b[0] - GRID - M, b[1] - GRID - M, b[2] - GRID - M, b[3] - GRID - M] });
    }
    return res;
  }
  const debug = sc.debug ? { walls: walls.length, marks: marks.length, M, W, H } : undefined;

  // timing: setData of every source until the map is idle again (tiling, symbol layout, placement)
  async function solve() {
    const t0 = performance.now();
    const done = idle();
    map.getSource('walls').setData(wallFC);
    map.getSource('marks').setData(markFC);
    map.getSource('labels').setData(labelFC);
    await done;
    return [read(), performance.now() - t0];
  }
  let [placed, ms] = await solve();   // warm-up (and the result when not repeated)
  const runs = [];
  for (let i = 0; i < (sc.repeat || 0); i++) {
    [placed, ms] = await solve();
    runs.push(ms);
  }
  return { versions: { 'maplibre-gl': ml.getVersion() }, runtime_ms: ms, runtime_runs: runs.length ? runs : [ms],
           labels: placed.map((p) => ({ id: sc.labels[p.k].id, box: p.box })), debug };
}
