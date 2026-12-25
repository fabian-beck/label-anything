// @vitest-environment jsdom
import type { Geometry, GeometryCollection, Position } from "geojson";
import L from "leaflet";
import { place as corePlace, type LabelProblem, type LabelResult } from "@label-anything/core";
import { describe, expect, expectTypeOf, it, vi } from "vitest";
import { labelLayer, type LabelLayer } from "../src/leaflet.js";
import { labelMapLibre, type MapLibreLabelOptions, type MapLibreLike } from "../src/maplibre.js";
import { cliEngine, fakeEngine, overlaps } from "./engines.js";
import type { Engine } from "../src/engine.js";

const towns = [
  { id: "ba", name: "Bamberg", lat: 49.89, lng: 10.89, pop: 77 },
  { id: "n", name: "Nuremberg", lat: 49.45, lng: 11.08, pop: 518 },
  { id: "er", name: "Erlangen", lat: 49.6, lng: 11.0, pop: 117 },
  { id: "far", name: "Far away", lat: 10, lng: 10, pop: 1 },
];

function leafletMap() {
  document.body.innerHTML = '<div id="map"></div>';
  const map = L.map("map", { center: [49.6, 11.0], zoom: 8, zoomAnimation: false, fadeAnimation: false });
  // jsdom has no layout: give the map a size
  map.getSize = () => L.point(400, 300);
  map.setView([49.6, 11.0], 8, { animate: false });
  return map;
}

/** Where the text of a label starts: it is moved by the group around it. */
function textStart(text: Element | null) {
  const [, dx, dy] = /translate\((\S+) (\S+)\)/.exec(text!.closest("g[data-id]")!.getAttribute("transform") ?? "") ?? [, 0, 0];
  return { x: Number(text!.getAttribute("x")) + Number(dx), y: Number(text!.getAttribute("y")) + Number(dy) };
}

describe("Leaflet labelLayer", () => {
  it("labels the visible points in container pixels and re-solves warm after moves", () => {
    const map = leafletMap();
    const engine = fakeEngine();
    const layer = labelLayer(L, towns, {
      engine,
      latLng: (d) => [d.lat, d.lng],
      text: (d) => d.name,
      id: (d) => d.id,
      priority: (d) => d.pop,
      measure: false,
    }).addTo(map);
    const first = engine.last.problem;
    // the map is a window on a larger drawing: 8 times the font size (12 px) beyond its edges
    expect(first.canvas).toEqual({ width: 400, height: 300, overscan: 96 });
    expect(first.items.map((i) => i.id)).toEqual(["ba", "n", "er"]); // "far" is off-screen
    const n = map.latLngToContainerPoint([49.45, 11.08]);
    expect(first.items[1]!.anchor).toMatchObject({ x: n.x, y: n.y, mark: { shape: "circle", r: 4 } });
    expect(first.warm_start).toBeUndefined();
    const pane = map.getPane("labelAnything")!;
    expect(pane.querySelectorAll("svg text").length).toBe(3);
    expect(layer.result?.placements.length).toBe(3);

    map.panBy([30, 10], { animate: false });
    const second = engine.last.problem;
    expect(engine.calls.length).toBeGreaterThan(1);
    expect(second.warm_start?.placements.map((p) => p.id)).toEqual(["ba", "n", "er"]);
    // the map only moved: its labels are pinned, none may move
    expect(second.warm_start?.pin).toBe(true);
    // the warm boxes moved with the anchors
    const before = first.items[0]!.anchor as { x: number; y: number };
    const after = second.items[0]!.anchor as { x: number; y: number };
    expect(after.x - before.x).toBeCloseTo(-30, 6);
    const warm = second.warm_start!.placements[0]!.box!;
    const prev = layer.result!.placements[0]!.box!;
    expect(warm.x).toBeCloseTo(prev.x, 6);

    // after a zoom the labels beside their points stay there, giving way only to more
    // important ones (Leaflet may report the new view more than once: the first solve of
    // it counts)
    const solved = engine.calls.length;
    map.setView([49.6, 11.0], 9, { animate: false });
    const zoomed = engine.calls[solved]!.problem;
    expect(zoomed.warm_start?.placements.length).toBeGreaterThan(0);
    expect(zoomed.warm_start?.pin).toBe("yield");
    map.panBy([-20, 0], { animate: false });
    expect(engine.last.problem.warm_start?.pin).toBe(true);

    layer.setData(towns.slice(0, 2));
    expect(engine.last.problem.items.length).toBe(2);
    layer.remove();
    expect(pane.querySelector("svg")).toBeNull();
  });

  it("does not pin the labels of a map that keeps them inside, or with pin: false", () => {
    for (const off of [{ overscan: false as const }, { pin: false }]) {
      const map = leafletMap();
      const engine = fakeEngine();
      labelLayer(L, towns, { engine, latLng: (d) => [d.lat, d.lng], text: (d) => d.name, id: (d) => d.id, measure: false, ...off }).addTo(map);
      map.panBy([30, 10], { animate: false });
      expect(engine.last.problem.warm_start?.placements.length).toBe(3);
      expect(engine.last.problem.warm_start?.pin).toBeUndefined();
    }
  });

  it("gives a row that becomes more important its label also when the map is at rest", () => {
    const engine = { place: vi.fn(corePlace) };
    const crowd = Array.from({ length: 20 }, (_, i) => ({ id: `s${i}`, name: `Stop ${i}`, lat: 49.8 - 0.057 * (i >> 2), lng: 10.6 + 0.137 * (i % 4), pax: 20 - i }));
    const layer = labelLayer(L, crowd, { engine, latLng: (d) => [d.lat, d.lng], text: "name", id: (d) => d.id, priority: (d) => d.pax, measure: false, leaders: false, transition: 0 }).addTo(leafletMap());
    const labeled = () => layer.result!.placements.filter((p) => p.placed).map((p) => p.id);
    const without = crowd.filter((d) => !labeled().includes(d.id));
    expect(without.length).toBeGreaterThan(10);
    for (const picked of without) {
      layer.setData(crowd.map((d) => (d === picked ? { ...d, pax: 100 } : d)));
      expect(labeled()).toContain(picked.id);
    }
    // rows that come move no label
    layer.setData([...crowd, { id: "new", name: "New", lat: 49, lng: 10, pax: 200 }]);
    layer.setData([...crowd, { id: "new", name: "New", lat: 49, lng: 10, pax: 200 }, { id: "newer", name: "Newer", lat: 49, lng: 11, pax: 300 }]);
    expect((engine.place.mock.lastCall![0] as LabelProblem).warm_start?.pin).toBe(true);
  });

  it("passes the points near the map: labeled in the overscan, marks only beyond it", () => {
    const map = leafletMap();
    const at = (x: number, y: number) => map.containerPointToLatLng([x, y]);
    const [near, beyond, farther] = [at(460, 150), at(600, 150), at(720, 150)];
    const data = [
      ...towns,
      { id: "near", name: "Near", lat: near.lat, lng: near.lng, pop: 5 },
      { id: "beyond", name: "Beyond", lat: beyond.lat, lng: beyond.lng, pop: 5 },
      { id: "farther", name: "Farther", lat: farther.lat, lng: farther.lng, pop: 5 },
    ];
    const common = { latLng: (d: (typeof data)[number]) => [d.lat, d.lng] as [number, number], text: (d: (typeof data)[number]) => d.name, id: (d: (typeof data)[number]) => d.id, measure: false as const };
    const engine = fakeEngine();
    const asked: string[] = [];
    const layer = labelLayer(L, data, { engine, ...common, attrs: (d) => (asked.push(d.id), {}) }).addTo(map);
    // the overscan is 96 px: the engine labels "near" (60 px beyond the right edge); "beyond"
    // (200 px) is passed as a mark, up to three times the overscan; "farther" (320 px) is not
    expect(engine.last.problem.canvas).toEqual({ width: 400, height: 300, overscan: 96 });
    expect(engine.last.problem.items.map((i) => i.id)).toEqual(["ba", "n", "er", "near", "beyond"]);
    expect(asked).not.toContain("farther"); // nothing is computed for an item out of reach
    layer.remove();
    const wide = labelLayer(L, data, { engine, ...common, overscan: 150 }).addTo(map);
    expect(engine.last.problem.canvas).toEqual({ width: 400, height: 300, overscan: 150 });
    expect(engine.last.problem.items.map((i) => i.id)).toEqual(["ba", "n", "er", "near", "beyond", "farther"]);
    wide.remove();
    labelLayer(L, data, { engine, ...common, overscan: false }).addTo(map);
    expect(engine.last.problem.canvas).toEqual({ width: 400, height: 300 });
    expect(engine.last.problem.items.map((i) => i.id)).toEqual(["ba", "n", "er"]);
  });

  it.skipIf(!cliEngine)("moves no label while the map is panned, and labels what comes in", () => {
    const map = leafletMap();
    // towns all over the map and beyond it
    const data: { id: string; name: string; lat: number; lng: number; pop: number }[] = [];
    for (let i = 0; i < 90; i++) {
      const ll = map.containerPointToLatLng([-300 + ((i * 97) % 1000), -200 + ((i * 53) % 700)]);
      data.push({ id: `t${i}`, name: `Town ${i}`, lat: ll.lat, lng: ll.lng, pop: (i * 31) % 17 });
    }
    const layer = labelLayer(L, data, { engine: cliEngine!, latLng: (d) => [d.lat, d.lng], text: (d) => d.name, id: (d) => d.id, priority: (d) => d.pop, measure: false }).addTo(map);
    const offsets = () =>
      new Map(layer.result!.placements.filter((p) => p.placed).map((p) => [p.id, [p.box!.x - p.anchor![0]!, p.box!.y - p.anchor![1]!] as const]));
    const outside = () => new Set(layer.result!.placements.filter((p) => p.reason === "outside").map((p) => p.id));
    let before = offsets();
    expect(before.size).toBeGreaterThan(20);
    expect(outside().size).toBeGreaterThan(5);
    let came = 0;
    for (let step = 0; step < 6; step++) {
      map.panBy([35, 12], { animate: false });
      const after = offsets();
      const marks = outside();
      for (const [id, a] of before) {
        const b = after.get(id);
        // a town that left the overscan is a mark only; every other label is where it was
        if (!b) expect(marks.has(id), `${id} lost its label at step ${step}`).toBe(true);
        else expect(Math.hypot(b[0] - a[0], b[1] - a[1]), `${id} moved at step ${step}`).toBeLessThan(1e-6);
      }
      for (const id of after.keys()) if (!before.has(id)) came++;
      expect(overlaps(layer.result!)).toEqual([]);
      before = after;
    }
    expect(came).toBeGreaterThan(3);
  });

  it.skipIf(!cliEngine)("lets a label at the map's edge cross it, where the map cuts it", () => {
    const map = leafletMap();
    const edge = map.containerPointToLatLng([392, 150]);
    const data = [...towns, { id: "edge", name: "Edgewater", lat: edge.lat, lng: edge.lng, pop: 5 }];
    const common = { engine: cliEngine!, latLng: (d: (typeof data)[number]) => [d.lat, d.lng] as [number, number], text: (d: (typeof data)[number]) => d.name, id: (d: (typeof data)[number]) => d.id, measure: false as const };
    const box = (r: LabelResult | undefined) => r!.placements.find((p) => p.id === "edge")!.box!;
    const cut = labelLayer(L, data, common).addTo(map);
    const b = box(cut.result);
    expect(b.x + b.w).toBeGreaterThan(400);
    expect(overlaps(cut.result!)).toEqual([]);
    cut.remove();
    const inside = labelLayer(L, data, { ...common, overscan: false }).addTo(map);
    const c = box(inside.result);
    expect(c.x + c.w).toBeLessThanOrEqual(400);
  });

  it("is a layer for Leaflet and its types: in groups and in the control", () => {
    const map = leafletMap();
    const labels = labelLayer(L, towns, { engine: fakeEngine(), latLng: (d): L.LatLngExpression => [d.lat, d.lng], text: "name", measure: false });
    const group = L.layerGroup([labels]).addTo(map);
    expect(map.hasLayer(labels)).toBe(true);
    L.control.layers({}, { Names: labels }).addTo(map);
    expect(document.querySelector(".leaflet-control-layers-overlays")!.textContent).toContain("Names");
    group.removeLayer(labels);
    map.addLayer(labels);
    expect(labels.result!.placements.length).toBe(3);
    // with the type of the data alone, it is what this module declares
    expectTypeOf(labelLayer<(typeof towns)[number]>).returns.toEqualTypeOf<LabelLayer<(typeof towns)[number]>>();
  });

  it("keeps the labels beside their points in a flight or a pinch, and hides them while Leaflet animates a zoom", () => {
    const map = leafletMap();
    labelLayer(L, towns, { engine: fakeEngine(), latLng: (d) => [d.lat, d.lng], text: (d) => d.name, id: (d) => d.id, measure: false }).addTo(map);
    const svg = map.getPane("labelAnything")!.querySelector("svg")!;
    const beside = () => {
      const [text, point] = [textStart(svg.querySelector('g[data-id="n"] text')), map.latLngToContainerPoint([49.45, 11.08])];
      return [text.x - point.x, text.y - point.y].map((v) => Math.round(v * 100) / 100);
    };
    const before = beside();
    map.fire("zoomstart");
    for (const zoom of [8.2, 8.6, 9.1]) {
      // what Leaflet runs in every frame of `flyTo` and of a pinch
      (map as unknown as { _move(center: L.LatLngExpression, zoom: number): void })._move([49.5, 11.2], zoom);
      expect(svg.style.display).toBe("");
      expect(beside()).toEqual(before);
    }
    // (a CSS transition of the map's own layers)
    map.fire("zoomanim");
    expect(svg.style.display).toBe("none");
    map.fire("moveend");
    expect(svg.style.display).toBe("");
  });

  it("draws the fading label of a point far outside where the point is, not over the new view", () => {
    const map = leafletMap();
    labelLayer(L, towns, { engine: fakeEngine(), latLng: (d) => [d.lat, d.lng], text: (d) => d.name, id: (d) => d.id, measure: false }).addTo(map);
    map.setView([49.6, 11.0], 11, { animate: false });
    const text = map.getPane("labelAnything")!.querySelector('g[data-id="ba"] text')!;
    const point = map.latLngToContainerPoint([49.89, 10.89]);
    expect(point.y).toBeLessThan(-300);
    expect(textStart(text).x - point.x).toBeCloseTo(6, 1);
    expect(Math.abs(textStart(text).y - point.y)).toBeLessThan(10);
  });

  it("keeps labels on their anchors when they are drawn while the map is dragged", async () => {
    const map = leafletMap();
    const base = fakeEngine();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const engine = {
      async place(problem: Parameters<typeof base.place>[0], options?: Parameters<typeof base.place>[1]) {
        await gate;
        return base.place(problem, options) as LabelResult;
      },
    };
    labelLayer(L, towns, { engine, latLng: (d) => [d.lat, d.lng], text: (d) => d.name, id: (d) => d.id, measure: false, transition: 0 }).addTo(map);
    const mapPane = map.getPane("mapPane")!;
    const svg = map.getPane("labelAnything")!.querySelector("svg")!;
    // where Bamberg's label is on the screen, relative to its anchor
    const offset = () => {
      const text = svg.querySelector('g[data-id="ba"] text')!;
      const x = L.DomUtil.getPosition(mapPane).x + L.DomUtil.getPosition(svg as never).x + textStart(text).x;
      return x - map.latLngToContainerPoint([49.89, 10.89]).x;
    };
    // a drag moves the map pane, and the overlay with it; the result arrives meanwhile
    L.DomUtil.setPosition(mapPane, L.DomUtil.getPosition(mapPane).add([-50, 20]));
    release();
    await new Promise((r) => setTimeout(r));
    const dragged = offset();
    expect(dragged).toBeGreaterThan(0); // right of the anchor, after the mark
    expect(dragged).toBeLessThan(20);
    map.fire("moveend");
    await new Promise((r) => setTimeout(r));
    expect(offset()).toBeCloseTo(dragged, 6);
  });

  it.skipIf(!cliEngine)("solves with the Rust engine", () => {
    const map = leafletMap();
    const layer = labelLayer(L, towns, { engine: cliEngine!, latLng: (d) => [d.lat, d.lng], text: (d) => d.name, measure: false }).addTo(map);
    expect(layer.result!.placements.filter((p) => p.placed).length).toBe(3);
    expect(overlaps(layer.result!)).toEqual([]);
  });
});

describe("label transitions", () => {
  it("after new data, moves labels after the move delay and fades out omitted ones after the hold time", () => {
    vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame", "performance"] });
    try {
      const map = fakeMap();
      const base = fakeEngine();
      // the second solve moves Bamberg's label 12 px down and omits Nuremberg's
      let second = false;
      const engine = {
        place(problem: Parameters<typeof base.place>[0], options?: Parameters<typeof base.place>[1]) {
          const r = base.place(problem, options) as LabelResult;
          if (!second) return r;
          const placements = r.placements.map((p) =>
            p.id === "n" ? { id: "n", placed: false } : p.id === "ba" ? { ...p, box: { ...p.box!, y: p.box!.y + 12 } } : p,
          );
          return { ...r, placements } as LabelResult;
        },
      };
      const labels = labelMapLibre(map, towns, { engine, lngLat: (d) => [d.lng, d.lat], text: "name", id: (d) => d.id, measure: false });
      const svg = map.getCanvasContainer().querySelector("svg")!;
      const y = () => textStart(svg.querySelector('g[data-id="ba"] text')).y;
      const y0 = y(); // the first solve is drawn at once
      second = true;
      labels.update();
      expect(y()).toBeCloseTo(y0, 6);
      vi.advanceTimersByTime(150);
      // both wait (500 ms): the next solve may put them back
      expect(y()).toBeCloseTo(y0, 6);
      const opacity = () => svg.querySelector('g[data-id="n"]')!.getAttribute("opacity");
      expect(opacity()).toBeNull();
      vi.advanceTimersByTime(500);
      expect(y()).toBeGreaterThan(y0 + 1);
      expect(y()).toBeLessThan(y0 + 12);
      const fading = Number(opacity());
      expect(fading).toBeGreaterThan(0);
      expect(fading).toBeLessThan(1);
      vi.advanceTimersByTime(600);
      expect(y()).toBeCloseTo(y0 + 12, 6);
      expect(svg.querySelector('g[data-id="n"]')).toBeNull();
      labels.remove();
    } finally {
      vi.useRealTimers();
    }
  });

  /** MapLibre labels whose later solves move Bamberg's label 12 px down and omit Nuremberg's; `lag`: solves take so long (ms). */
  function changing(lag = 0) {
    vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame", "performance", "setTimeout", "clearTimeout"] });
    const map = fakeMap();
    const base = fakeEngine();
    const state = { solves: 0, fail: false };
    const engine = {
      place(problem: Parameters<typeof base.place>[0], options?: Parameters<typeof base.place>[1]) {
        const r = base.place(problem, options) as LabelResult;
        const first = state.solves++ === 0;
        const placements = r.placements.map((p) =>
          p.id === "n" ? { id: "n", placed: false } : p.id === "ba" ? { ...p, box: { ...p.box!, y: p.box!.y + 12 } } : p,
        );
        const out = first ? r : ({ ...r, placements } as LabelResult);
        if (!lag) return out;
        const fail = state.fail;
        return new Promise<LabelResult>((ok, no) => setTimeout(() => (fail ? no(new Error("no")) : ok(out)), lag));
      },
    };
    const errors: unknown[] = [];
    const labels = labelMapLibre(map, towns, { engine: engine as Engine, lngLat: (d) => [d.lng, d.lat], text: "name", id: (d) => d.id, measure: false, onError: (e) => errors.push(e) });
    const svg = map.getCanvasContainer().querySelector("svg")!;
    /** How far Bamberg's label has moved, and the opacity of Nuremberg's (0: gone). */
    let y0 = 0;
    const now = () => {
      const n = svg.querySelector('g[data-id="n"]');
      return { moved: textStart(svg.querySelector('g[data-id="ba"] text')).y - y0, opacity: n ? Number(n.getAttribute("opacity") ?? 1) : 0 };
    };
    const start = async () => {
      await vi.advanceTimersByTimeAsync(lag + 20);
      y0 = now().moved;
    };
    return { map, labels, state, errors, now, start };
  }
  const still = { moved: 0, opacity: 1 };

  it("after a move of the map, all labels change in one transition, without the delays", async () => {
    try {
      const { map, labels, now, start } = changing();
      await start();
      map.fire("move");
      map.fire("moveend");
      await vi.advanceTimersByTimeAsync(40);
      expect(now()).toEqual(still);
      // both at once
      await vi.advanceTimersByTimeAsync(120);
      expect(now().moved).toBeGreaterThan(1);
      expect(now().opacity).toBeLessThan(0.9);
      await vi.advanceTimersByTimeAsync(300);
      expect(now().moved).toBeCloseTo(12, 0);
      expect(now().opacity).toBe(0);
      labels.remove();
    } finally {
      vi.useRealTimers();
    }
  });

  it("waits for the last solve of a slow engine before any label changes", async () => {
    try {
      const { map, labels, state, now, start } = changing(700);
      await start();
      map.fire("moveend");
      await vi.advanceTimersByTimeAsync(300);
      // a second end while the first solve runs: its result comes 700 ms after that one's
      map.fire("moveend");
      await vi.advanceTimersByTimeAsync(1090);
      expect(state.solves).toBe(3);
      expect(now()).toEqual(still);
      await vi.advanceTimersByTimeAsync(400);
      expect(now().moved).toBeCloseTo(12, 0);
      expect(now().opacity).toBe(0);
      labels.remove();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the delays while the map moves on, also when each frame ends a movement", async () => {
    try {
      const { map, labels, now, start } = changing();
      await start();
      const go = async (ms: number) => {
        for (let t = 0; t < ms; t += 16) {
          map.fire("move");
          map.fire("moveend");
          await vi.advanceTimersByTimeAsync(16);
        }
      };
      await go(400);
      expect(now()).toEqual(still);
      // the changes have held for 500 ms: they come, also while it moves
      await go(400);
      expect(now().moved).toBeGreaterThan(6);
      await vi.advanceTimersByTimeAsync(400);
      expect(now().moved).toBeCloseTo(12, 0);
      expect(now().opacity).toBe(0);
      labels.remove();
    } finally {
      vi.useRealTimers();
    }
  });

  it("data that come with the end of a movement join its transition", async () => {
    try {
      const { map, labels, now, start } = changing(50);
      await start();
      map.fire("moveend");
      labels.setData(towns);
      await vi.advanceTimersByTimeAsync(90);
      expect(now()).toEqual(still);
      await vi.advanceTimersByTimeAsync(400);
      expect(now().moved).toBeCloseTo(12, 0);
      labels.remove();
    } finally {
      vi.useRealTimers();
    }
  });

  it("a failed solve holds no label", async () => {
    try {
      const { map, labels, state, errors, now, start } = changing(50);
      await start();
      labels.update();
      await vi.advanceTimersByTimeAsync(60); // a change that waits for its delay
      state.fail = true;
      map.fire("moveend");
      await vi.advanceTimersByTimeAsync(300);
      expect(errors.length).toBe(1);
      expect(now()).toEqual(still);
      await vi.advanceTimersByTimeAsync(700);
      expect(now().moved).toBeCloseTo(12, 0);
      expect(now().opacity).toBe(0);
      labels.remove();
    } finally {
      vi.useRealTimers();
    }
  });

  it("draws every solve as it is with transition 0", () => {
    const map = fakeMap();
    const labels = labelMapLibre(map, towns, { engine: fakeEngine(), lngLat: (d) => [d.lng, d.lat], text: "name", id: (d) => d.id, measure: false, transition: 0 });
    const svg = map.getCanvasContainer().querySelector("svg")!;
    map.state.dx = 30;
    map.fire("moveend");
    expect(svg.querySelectorAll("[opacity]").length).toBe(0);
    expect(labels.result!.placements.filter((p) => p.placed).length).toBe(svg.querySelectorAll("text").length);
    labels.remove();
  });
});

type Feature = { layer: { id: string; paint?: object }; geometry: Exclude<Geometry, GeometryCollection> };
const road: Feature = { layer: { id: "roads", paint: { "line-width": 2 } }, geometry: { type: "LineString", coordinates: [[10, 49.7], [12, 49.7]] } };

/** A fake map: Web Mercator-free linear projection with a movable offset; `features` are rendered. */
function fakeMap(features: Feature[] = [road]) {
  const listeners = new Map<string, Set<() => void>>();
  const container = document.createElement("div");
  const state = { dx: 0, dy: 0, scale: 100, zoom: 7, features };
  const map: MapLibreLike & { fire(e: string): void; state: typeof state } = {
    state,
    project: (ll) => {
      const [lng, lat] = Array.isArray(ll) ? ll : [(ll as { lng: number }).lng, (ll as { lat: number }).lat];
      if (!Number.isFinite(lng) || !(Math.abs(lat) <= 90)) throw new Error(`Invalid LngLat object: (${lng}, ${lat})`);
      return { x: (lng - 10.5) * state.scale + 200 + state.dx, y: (50 - lat) * state.scale + state.dy };
    },
    getCanvasContainer: () => container,
    getCanvas: () => ({ clientWidth: 400, clientHeight: 300 }),
    getZoom: () => state.zoom,
    getCenter: () => ({ lng: 10.5 - state.dx / state.scale, lat: 50 - (150 - state.dy) / state.scale }),
    on: (e, f) => listeners.set(e, (listeners.get(e) ?? new Set()).add(f)),
    off: (e, f) => listeners.get(e)?.delete(f),
    fire: (e) => listeners.get(e)?.forEach((f) => f()),
    queryRenderedFeatures: (box = [[0, 0], [400, 300]], o) => {
      const [[x0, y0], [x1, y1]] = box as [number, number][];
      return state.features.filter((f) => {
        const flat = (f.geometry.coordinates as Position[][]).flat(3), at = (k: number) => flat.filter((_, i) => i % 2 === k);
        const a = map.project([Math.min(...at(0)), Math.max(...at(1))]), b = map.project([Math.max(...at(0)), Math.min(...at(1))]);
        return o?.layers?.includes(f.layer.id) && a.x <= x1 && b.x >= x0 && a.y <= y1 && b.y >= y0;
      });
    },
  };
  return map;
}

type Point = { x: number; y: number };
type LngLat = { lng: number; lat: number };
type LngLatLike = LngLat | { lon: number; lat: number } | [number, number];
type PointLike = Point | [number, number];
type Listener = (event: object) => void;

/**
 * What `maplibre-gl` 5 and 6 and `mapbox-gl` 3 declare of their maps, where they agree. (The
 * packages are too large to be installed for this.)
 */
interface DeclaredMap {
  project(lnglat: LngLatLike): Point;
  unproject(point: PointLike): LngLat;
  getCenter(): LngLat;
  getZoom(): number;
  getBearing(): number;
  getPitch(): number;
  getRenderWorldCopies(): boolean;
  getCanvas(): HTMLCanvasElement;
  getCanvasContainer(): HTMLElement;
}
interface MapLibreMap extends DeclaredMap {
  getProjection(): { type?: string | [string, string, string] | unknown[] };
  queryRenderedFeatures(
    geometryOrOptions?: PointLike | [PointLike, PointLike] | { layers?: string[] | Set<string> },
    options?: { layers?: string[] | Set<string> },
  ): { geometry: Geometry; layer: { id: string; type: "line"; paint?: { "line-width"?: number | unknown[] } } | { id: string; type: "symbol" } }[];
  on<T extends "move" | "idle">(type: T, layer: string, listener: Listener): { unsubscribe(): void };
  on<T extends "move" | "idle">(type: T, listener: Listener): { unsubscribe(): void };
  off<T extends "move" | "idle">(type: T, layer: string, listener: Listener): this;
  off<T extends "move" | "idle">(type: T, listener: Listener): this;
}
interface MapboxMap extends DeclaredMap {
  getProjection(): { name: "mercator" | "globe"; center?: [number, number] };
  queryRenderedFeatures(geometry: PointLike | [PointLike, PointLike], options?: { layers?: string[]; target?: never }): { geometry: Geometry; layer?: { id: string; type: "slot" } }[];
  queryRenderedFeatures(options?: { layers?: string[]; target?: never }): { geometry: Geometry; layer?: { id: string; type: "slot" } }[];
  on<T extends "move" | (string & {})>(type: T, listener: Listener): this;
  on<T extends "move" | (string & {})>(type: T, targets: string | string[], listener: Listener): this;
  off<T extends "move" | (string & {})>(type: T, listener: Listener): this;
  off<T extends "move" | (string & {})>(type: T, targets: string | string[], listener: Listener): this;
}

describe("MapLibre labels", () => {
  it("takes the maps of MapLibre GL 5 and 6 and of Mapbox GL 3", () => {
    expectTypeOf<MapLibreMap>().toExtend<MapLibreLike>();
    expectTypeOf<MapboxMap>().toExtend<MapLibreLike>();
    // positions of the map's own type, and those of GeoJSON
    expectTypeOf<LngLatLike>().toExtend<ReturnType<NonNullable<MapLibreLabelOptions<object>["lngLat"]>>>();
    expectTypeOf<Position>().toExtend<ReturnType<NonNullable<MapLibreLabelOptions<object>["lngLat"]>>>();
  });

  it("styles its drawing in a way that a strict Content Security Policy allows, and keeps the halo's contrast in forced colours", () => {
    const attribute = vi.spyOn(Element.prototype, "setAttribute");
    const css = vi.spyOn(CSSStyleDeclaration.prototype, "cssText", "set");
    const map = fakeMap();
    const labels = labelMapLibre(map, towns, { engine: fakeEngine(), lngLat: (d) => [d.lng, d.lat], text: "name", measure: false });
    // (`style-src` without 'unsafe-inline' forbids the attribute, not the property)
    expect(attribute.mock.calls.filter(([name]) => name === "style")).toEqual([]);
    expect(map.getCanvasContainer().querySelector("svg")!.style.position).toBe("absolute");
    // (jsdom does not know this property)
    expect(css.mock.calls.join()).toContain("forced-color-adjust:none");
    attribute.mockRestore();
    css.mockRestore();
    labels.remove();
  });

  it("is there on a page that shrinks each <svg>, and dark on white whatever the page's colours", () => {
    document.head.innerHTML = "<style>svg { max-width: 100% !important; height: auto } body { color: white }</style>";
    const drawn = (options: Partial<MapLibreLabelOptions<(typeof towns)[number]>> = {}) => {
      const map = fakeMap();
      const labels = labelMapLibre(map, towns, { engine: fakeEngine(), lngLat: (d) => [d.lng, d.lat], text: "name", measure: false, ...options });
      const svg = map.getCanvasContainer().querySelector("svg")!;
      const { maxWidth, height } = getComputedStyle(svg);
      const look = [".la-texts", ".la-leaders"].map((c) => svg.querySelector(c)!).flatMap((g) => ["fill", "stroke"].map((a) => g.getAttribute(a)));
      labels.remove();
      return [maxWidth, height, ...look];
    };
    expect(drawn()).toEqual(["none", "300px", "#222", "white", "none", "#222"]);
    expect(drawn({ halo: "white" })).toEqual(drawn());
    // with another halo, or none, the text has the colour of the page
    expect(drawn({ halo: "#0008" }).slice(2)).toEqual(["currentColor", "#0008", "none", "currentColor"]);
    expect(drawn({ halo: false, fill: "navy" }).slice(2)).toEqual(["navy", null, "none", "currentColor"]);
    document.head.innerHTML = "";
  });

  it("moves the fading label of a row that has left the data along with the map", () => {
    const map = fakeMap();
    const labels = labelMapLibre(map, towns, { engine: fakeEngine(), lngLat: (d) => [d.lng, d.lat], text: (d) => d.name, id: (d) => d.id, measure: false });
    const start = (id: string) => textStart(map.getCanvasContainer().querySelector(`text[data-id="${id}"]`));
    const { x, y } = start("n");
    labels.setData(towns.slice(0, 1));
    labels.setData([...towns.slice(0, 1), towns[3]!]);
    map.state.dx = -60;
    map.state.dy = 20;
    map.fire("move");
    expect(start("n")).toEqual({ x: x - 60, y: y + 20 });
    labels.remove();
  });

  it("follows anchors while moving and re-solves on moveend", () => {
    const map = fakeMap();
    const engine = fakeEngine();
    const labels = labelMapLibre(map, towns, {
      engine,
      lngLat: (d) => [d.lng, d.lat],
      text: "name",
      id: (d) => d.id,
      avoidLayers: ["roads"],
      avoid: { label: { roads: "hard" } },
      measure: false,
    });
    const p = engine.last.problem;
    expect(p.canvas).toEqual({ width: 400, height: 300, overscan: 96 });
    expect(p.items.map((i) => i.id)).toEqual(["ba", "n", "er"]);
    const roads = p.obstacles!.vector!;
    expect(roads.map((v) => [v.class, v.width])).toEqual([["roads", 2]]);
    expect(roads[0]!.polylines![0]!.flat().map((v) => Math.round(v * 1e6) / 1e6)).toEqual([150, 30, 350, 30]);
    const svg = map.getCanvasContainer().querySelector("svg")!;
    const text = svg.querySelector("text")!;
    const x0 = textStart(text).x;
    const project = vi.spyOn(map, "project");
    map.state.dx = 15;
    map.fire("move");
    expect(engine.calls.length).toBe(1); // following does not solve
    expect(textStart(svg.querySelector("text")).x).toBeCloseTo(x0 + 15, 6);
    // it moves the elements that are there, and projects their towns only
    expect(svg.querySelector("text")).toBe(text);
    expect(project).toHaveBeenCalledTimes(3);
    // a label follows its anchor out of the view instead of going back to where it was solved
    map.state.dx = -400;
    map.fire("move");
    expect(textStart(svg.querySelector("text")).x).toBeCloseTo(x0 - 400, 6);
    map.state.dx = 15;
    map.fire("moveend");
    expect(engine.calls.length).toBe(2);
    expect(svg.querySelector("text")).toBe(text); // also at a new solve
    expect(engine.last.problem.warm_start?.placements.length).toBe(3);
    // the map only moved: its labels are pinned; after a zoom they give way to more
    // important ones
    expect(engine.last.problem.warm_start?.pin).toBe(true);
    map.state.zoom = 8;
    map.fire("moveend");
    expect(engine.last.problem.warm_start?.pin).toBe("yield");
    map.fire("moveend");
    expect(engine.last.problem.warm_start?.pin).toBe(true);
    expect(engine.calls.length).toBe(4);
    labels.remove();
    expect(map.getCanvasContainer().querySelector("svg")).toBeNull();
    map.fire("moveend");
    expect(engine.calls.length).toBe(4);
  });

  it("passes the points near the map, unless the labels are to stay inside", () => {
    const map = fakeMap();
    const engine = fakeEngine();
    // x = 450 and 720 px in a map of 400 px: 50 and 320 px beyond its right edge
    const data = [...towns, { id: "near", name: "Near", lat: 49.5, lng: 13.0, pop: 5 }, { id: "farther", name: "Farther", lat: 49.5, lng: 15.7, pop: 5 }];
    const common = { engine, lngLat: (d: (typeof data)[number]) => [d.lng, d.lat] as [number, number], text: "name", id: (d: (typeof data)[number]) => d.id, measure: false as const };
    labelMapLibre(map, data, common).remove();
    // up to three times the overscan of 96 px
    expect(engine.last.problem.items.map((i) => i.id)).toEqual(["ba", "n", "er", "near"]);
    labelMapLibre(map, data, { ...common, overscan: false }).remove();
    expect(engine.last.problem.canvas).toEqual({ width: 400, height: 300 });
    expect(engine.last.problem.items.map((i) => i.id)).toEqual(["ba", "n", "er"]);
  });
});

describe("avoided layers of MapLibre", () => {
  const box = (x0: number, y0: number, x1: number, y1: number): Position[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]];
  type Station = { name: string; at: [number, number] };
  /** Labels these stations, without leaders: the labels, and where they are. */
  function labeled(map: ReturnType<typeof fakeMap>, stations: Station[], options: Partial<MapLibreLabelOptions<Station>>) {
    const place = vi.fn(corePlace);
    const labels = labelMapLibre(map, stations, { engine: { place }, lngLat: (d) => d.at, text: "name", id: (d) => d.name, leaders: false, measure: false, transition: 0, ...options });
    const boxes = () => Object.fromEntries(labels.result!.placements.filter((p) => p.placed).map((p) => [p.id, p.box!]));
    return { labels, place, boxes };
  }

  it("labels a station on an island: the holes of a polygon are free", () => {
    const lake = [box(9, 47.5, 12, 49.5), box(10, 48.2, 11, 48.8)];
    for (const geometry of [{ type: "Polygon", coordinates: lake }, { type: "MultiPolygon", coordinates: [lake] }] satisfies Geometry[]) {
      const map = fakeMap([{ layer: { id: "water" }, geometry }]);
      const { boxes } = labeled(map, [{ name: "Isle", at: [10.4, 48.5] }, { name: "Buoy", at: [9.5, 48] }], { avoidLayers: ["water"], avoid: { label: { water: "hard" } } });
      expect(Object.keys(boxes())).toEqual(["Isle"]);
    }
  });

  it("knows the features beyond the edge, where labels are placed as well", () => {
    const map = fakeMap([{ layer: { id: "water" }, geometry: { type: "Polygon", coordinates: [box(12.6, 48, 14, 49)] } }]);
    const pier: Station = { name: "Pier", at: [12.9, 48.5] }; // 40 px beyond the right edge
    const { boxes } = labeled(map, [pier], { avoidLayers: ["water"], avoid: { label: { water: "hard" } } });
    expect(boxes()).toEqual({});
  });

  it("takes features as large as they are drawn", () => {
    // each north of a station, where its label stands: 14 px high, 4 px from the point
    const station: Station = { name: "Mole", at: [10.5, 49] };
    const line: Geometry = { type: "LineString", coordinates: [[9, 49.26], [12, 49.26]] };
    const point: Geometry = { type: "Point", coordinates: [10.5, 49.32] };
    const north = (geometry: Feature["geometry"], paint: object, options = {}) => {
      const { boxes } = labeled(fakeMap([{ layer: { id: "avoid", paint }, geometry }]), [station], { avoidLayers: ["avoid"], avoid: { label: { avoid: "hard" } }, ...options });
      return boxes()["Mole"]!.y < 90;
    };
    expect(north(line, { "line-width": 1 })).toBe(true);
    expect(north(line, { "line-width": 20 })).toBe(false);
    expect(north(line, { "line-width": 3, "line-gap-width": 14 })).toBe(false);
    expect(north(line, { "line-width": 20 }, { lineWidth: 2 })).toBe(true);
    expect(north(point, { "circle-radius": 4 })).toBe(true);
    expect(north(point, { "circle-radius": 12, "circle-stroke-width": 6 })).toBe(false);
    expect(north(point, { "circle-radius": 18 }, { pointRadius: 3 })).toBe(true);
  });

  it("tells the layers apart whatever their ids are", () => {
    // each layer north of its station, only the first may be covered
    const ids = ["River tunnel", "River-tunnel", "River_tunnel", "1st", "labels"];
    const stations = ids.map((id, i): Station => ({ name: `At ${id}`, at: [8.9 + i * 0.75, 49] }));
    const layers = ids.map((id, i): Feature => ({ layer: { id, paint: { "line-width": 20 } }, geometry: { type: "LineString", coordinates: [[8.7 + i * 0.75, 49.26], [9.1 + i * 0.75, 49.26]] } }));
    const { boxes } = labeled(fakeMap(layers), stations, { avoidLayers: ids, avoid: { label: Object.fromEntries(ids.map((id, i) => [id, i ? "hard" : "ignore"])) } });
    expect(stations.map((d) => boxes()[d.name]!.y < 90)).toEqual([true, false, false, false, false]);
  });

  it("passes on what it does not know in `avoid`, so that the engine can name a typo", () => {
    const onError = vi.fn();
    labeled(fakeMap(), [{ name: "Mole", at: [10.5, 49] }], { avoid: { labels: { roads: "hard" } } as object, onError });
    expect(String(onError.mock.lastCall)).toMatch(/avoid.*labels.*did you mean.*label/s);
  });

  it("solves again when features come after the map has stopped, and moves the labels that are on them", () => {
    const stations = [0, 1, 2, 3].map((i): Station => ({ name: `Stop ${i}`, at: [9 + (i % 2) * 2, 49 - (i >> 1)] }));
    // water north of the first two, where their labels stand
    const water = [9, 11].map((x): Feature => ({ layer: { id: "water" }, geometry: { type: "Polygon", coordinates: [box(x - 0.6, 49.04, x + 0.6, 49.4)] } }));
    for (const weight of ["hard", 2] as const) {
      const map = fakeMap([]);
      const { labels, place, boxes } = labeled(map, stations, { avoidLayers: ["water"], avoid: { label: { water: weight } } });
      const before = boxes();
      const north = () => stations.map((d) => boxes()[d.name]!.y < map.project(d.at).y - 10);
      expect(north()).toEqual([true, true, true, true]);
      map.fire("idle");
      expect(place).toHaveBeenCalledTimes(1); // nothing has changed
      map.state.features = water;
      map.fire("idle");
      expect(place).toHaveBeenCalledTimes(2);
      expect(north()).toEqual([false, false, true, true]);
      expect([boxes()["Stop 2"], boxes()["Stop 3"]]).toEqual([before["Stop 2"], before["Stop 3"]]);
      map.fire("idle");
      expect(place).toHaveBeenCalledTimes(2);
      labels.remove();
      map.state.features = [];
      map.fire("idle");
      expect(place).toHaveBeenCalledTimes(2);
    }
  });
});

describe("the world on MapLibre maps", () => {
  type Place = { name: string; at?: [number, number]; line?: Position[] };
  const labelPlaces = (map: MapLibreLike, places: Place[], options: Partial<MapLibreLabelOptions<Place>> = {}) => {
    const labels = labelMapLibre(map, places, { engine: { place: corePlace }, lngLat: (d) => d.at, line: (d) => d.line, strokeWidth: 16, text: "name", id: (d) => d.name, leaders: false, measure: false, transition: 0, ...options });
    return () => Object.fromEntries(labels.result!.placements.filter((p) => p.placed).map((p) => [p.id, p.box!]));
  };

  it("labels places beyond the antimeridian in the copy of the world in view", () => {
    const map = fakeMap([{ layer: { id: "land" }, geometry: { type: "Polygon", coordinates: [[[-180, 52], [-162, 52], [-162, 44], [-180, 44], [-180, 52]]] } }]);
    Object.assign(map.state, { scale: 10, dx: (10.5 - 175) * 10, dy: 50 }); // centered at 175° east, 10 px per degree
    map.queryRenderedFeatures = () => map.state.features;
    const places: Place[] = [
      { name: "Suva", at: [178, 40] },
      { name: "Apia", at: [-172, 40] },
      { name: "Date line", line: [[-185, 30], [-165, 30]] },
      { name: "On land", at: [-172, 47.5] },
    ];
    const names = (options = {}) => Object.keys(labelPlaces(map, places, { avoidLayers: ["land"], avoid: { label: { land: "hard" } }, ...options })());
    expect(names()).toEqual(["Suva", "Apia", "Date line"]);
    map.getRenderWorldCopies = () => false;
    expect(names()).toEqual(["Suva"]);
  });

  it("labels no place behind the globe, and a label goes behind it with its place", () => {
    const rad = Math.PI / 180;
    const view = { center: 0 };
    const map = Object.assign(fakeMap([]), {
      getProjection: () => ({ type: "globe" }),
      // orthographic; as the map does, also for the far side
      project: ([lng, lat]: [number, number]) => ({ x: 200 + 140 * Math.cos(lat * rad) * Math.sin((lng - view.center) * rad), y: 150 - 140 * Math.sin(lat * rad) }),
      unproject: ([x, y]: [number, number]) => {
        const lat = Math.asin((150 - y) / 140);
        return { lat: lat / rad, lng: view.center + Math.asin((x - 200) / 140 / Math.cos(lat)) / rad };
      },
    });
    const boxes = labelPlaces(map, [{ name: "Accra", at: [0, 5] }, { name: "Suva", at: [178, -18] }, { name: "Equator", line: Array.from({ length: 36 }, (_, i) => [i * 10 - 180, -45]) }]);
    expect(Object.keys(boxes())).toEqual(["Accra", "Equator"]);
    expect(boxes()["Equator"]!.y).toBeGreaterThan(200);
    const accra = () => textStart(map.getCanvasContainer().querySelector('[data-id="Accra"] text')).x;
    const x = accra();
    view.center = 120;
    map.fire("move");
    expect(accra()).toBeLessThan(-1000);
    view.center = 0;
    map.fire("move");
    expect(accra()).toBeCloseTo(x);
  });
});

describe("data that cannot be placed", () => {
  type Row = { id: string; name: string; lat?: number | null; lng?: number };
  const common = { text: (d: Row) => d.name, id: (d: Row) => d.id, measure: false as const, transition: 0 };
  /** Both helpers with this data: a layer, what it draws, and a way to move its map. */
  function layers(data: readonly Row[], onError: (e: unknown) => void) {
    const leaflet = leafletMap();
    const pane = () => leaflet.getPane("labelAnything")!;
    const a = labelLayer(L, data, { ...common, onError, latLng: (d) => [d.lat!, d.lng!] }).addTo(leaflet);
    const map = fakeMap();
    const b = labelMapLibre(map, data, { ...common, onError, lngLat: (d) => [d.lng!, d.lat!] });
    return [
      { setData: a.setData.bind(a), move: () => void leaflet.panBy([5, 0], { animate: false }), texts: () => pane().querySelectorAll("text").length },
      { setData: b.setData, move: () => ["move", "moveend"].forEach(map.fire), texts: () => map.getCanvasContainer().querySelectorAll("text").length },
    ];
  }

  it("leaves out a row without coordinates, and labels the others", () => {
    const onError = vi.fn();
    const some: Row[] = [...towns.slice(0, 3), { id: "u", name: "Unknown" }, { id: "x", name: "Nowhere", lat: Number.NaN, lng: 11 }, { id: "z", name: "Null", lat: null, lng: Number.NaN }];
    for (const layer of layers(some, onError)) {
      expect(layer.texts()).toBe(3);
      layer.move();
      expect(layer.texts()).toBe(3);
    }
    expect(onError).not.toHaveBeenCalled();
  });

  it("keeps the labels off the marks of points without a text", () => {
    // each north of a named town, where its label would stand
    const unnamed = [null, undefined, "", " "].map((name, i) => ({ id: `u${i}`, name: name as string, lat: 49.7, lng: 9.7 + i * 0.8 }));
    const rows = [...unnamed.map((d, i) => ({ ...d, id: `t${i}`, name: "Town", lat: 49.6 })), ...unnamed];
    const engine = { place: corePlace };
    const leaflet = leafletMap();
    const map = fakeMap();
    const layers = [
      { layer: labelLayer(L, rows, { ...common, engine, latLng: (d) => [d.lat, d.lng] }).addTo(leaflet), at: (d: Row) => leaflet.latLngToContainerPoint([d.lat!, d.lng!]) },
      { layer: labelMapLibre(map, rows, { ...common, engine, lngLat: (d) => [d.lng, d.lat] }), at: (d: Row) => map.project([d.lng!, d.lat!]) },
    ];
    for (const { layer, at } of layers) {
      const boxes = layer.result!.placements.flatMap((p) => (p.placed ? [p.box!] : []));
      expect(boxes.length).toBe(4);
      const covered = unnamed.map(at).filter(({ x, y }) => boxes.some((b) => x > b.x && x < b.x + b.w && y > b.y && y < b.y + b.h));
      expect(covered).toEqual([]);
    }
  });

  it("names an option that is missing", () => {
    const onError = vi.fn();
    const options = { engine: fakeEngine(), measure: false as const, onError };
    // @ts-expect-error `text` is missing
    labelMapLibre(fakeMap(), towns, { ...options, lngLat: (d) => [d.lng, d.lat] });
    expect(String(onError.mock.lastCall)).toContain("`text`");
    labelMapLibre(fakeMap(), towns, { ...options, text: "name" });
    expect(String(onError.mock.lastCall)).toContain("`lngLat`");
  });

  it("reports what is wrong with all rows, and never fails in the map's events", () => {
    const onError = vi.fn();
    const bad: [string, Row[]][] = [
      ["Invalid LngLat object|Invalid LatLng object", [{ id: "u", name: "Unknown" }]],
      ["duplicate", [towns[0]!, towns[0]!]],
      ["undefined", [undefined as unknown as Row]],
    ];
    for (const layer of layers(towns, onError)) {
      for (const [message, rows] of bad) {
        layer.setData(rows);
        expect(String(onError.mock.lastCall?.[0])).toMatch(new RegExp(message));
        expect(() => layer.move()).not.toThrow();
        // the labels are those of the last good data until there are better ones
        expect(layer.texts()).toBe(3);
        layer.setData(towns.slice(0, 2));
        expect(layer.texts()).toBe(2);
        layer.setData(towns);
        onError.mockClear();
      }
    }
  });
});

describe("lines on maps", () => {
  const streets = [
    { id: "main", name: "Main Street", pts: [[49.7, 10.2], [49.6, 11.0], [49.55, 11.8]] as [number, number][], w: 18 },
    { id: "lane", name: "Mill Lane", pts: [[49.9, 10.9], [49.75, 11.1]] as [number, number][], w: 3 },
    { id: "away", name: "Elsewhere", pts: [[20, 10], [21, 11]] as [number, number][], w: 3 },
    { id: "dot", name: "No length", pts: [[49.6, 11], [49.6, 11]] as [number, number][], w: 3 },
  ];

  it("Leaflet: a datum with a line is labeled along it, and its label follows the line", () => {
    const map = leafletMap();
    let problem: LabelProblem | undefined;
    const engine = { place: (p: never, o: never) => ((problem = structuredClone(p)), corePlace(p, o)) };
    const layer = labelLayer(L, streets, {
      engine,
      line: (d) => d.pts,
      text: (d) => d.name,
      id: (d) => d.id,
      strokeWidth: (d) => d.w,
      measure: false,
    }).addTo(map);
    // the street far away and the one without a length are left out
    expect(problem!.items.map((i) => i.id)).toEqual(["main", "lane"]);
    const anchor = problem!.items[0]!.anchor as { type: string; points: [number, number][]; width: number };
    expect(anchor.type).toBe("line");
    expect(anchor.width).toBe(18);
    const first = map.latLngToContainerPoint([49.7, 10.2]);
    expect(anchor.points[0]![0]).toBeCloseTo(first.x, 6);
    expect(anchor.points.length).toBe(3);
    const [main, lane] = layer.result!.placements;
    // the wide street carries its name, the lane has it beside it; both are turned
    expect([main!.model, main!.anchor_side]).toEqual(["internal", "internal"]);
    expect([lane!.model, lane!.anchor_side]).toEqual(["internal", "top"]);
    expect(lane!.rotation).toBeGreaterThan(10);
    const g = map.getPane("labelAnything")!.querySelector('g[data-id="lane"]')!;
    expect(g.getAttribute("transform")).toMatch(/^rotate\(/);
    // after a pan the labels are pinned, each moved with the middle of its line
    map.panBy([30, 10], { animate: false });
    const warm = problem!.warm_start!;
    expect(warm.pin).toBe(true);
    expect(warm.placements.map((p) => p.id)).toEqual(["main", "lane"]);
    expect(warm.placements[1]!.rotation).toBeCloseTo(lane!.rotation!, 9);
    const again = layer.result!.placements[1]!;
    expect(again.box!.x).toBeCloseTo(lane!.box!.x - 30, 6);
    expect(again.rotation).toBeCloseTo(lane!.rotation!, 9);
    layer.remove();
  });

  it("MapLibre: lines and points share a layer", () => {
    const map = fakeMap();
    let problem: LabelProblem | undefined;
    const engine = { place: (p: never, o: never) => ((problem = structuredClone(p)), corePlace(p, o)) };
    type Row = { id: string; name: string; lng?: number; lat?: number; pts?: [number, number][] };
    // (the fake map shows 100 px per degree: the lane is 104 px long, clear of the towns)
    const lines = [streets[0]!, { ...streets[1]!, pts: [[49.3, 9.6], [49.0, 10.6]] as [number, number][] }, streets[2]!, streets[3]!];
    const rows: Row[] = [...towns.slice(0, 3), ...lines.map((s) => ({ id: s.id, name: s.name, pts: s.pts.map(([lat, lng]) => [lng, lat] as [number, number]) }))];
    const labels = labelMapLibre(map, rows, {
      engine,
      lngLat: (d) => (d.pts ? null : [d.lng!, d.lat!]),
      line: (d) => d.pts,
      text: "name",
      id: (d) => d.id,
      strokeWidth: 4,
      measure: false,
    });
    expect(problem!.items.map((i) => [i.id, i.anchor.type])).toEqual([["ba", "point"], ["n", "point"], ["er", "point"], ["main", "line"], ["lane", "line"]]);
    expect((problem!.items[3]!.anchor as { width?: number }).width).toBe(4);
    const lane = labels.result!.placements.find((p) => p.id === "lane")!;
    expect(lane.placed).toBe(true);
    expect(lane.model).toBe("internal");
    // while the map moves, the label follows the middle of its line
    const svg = map.getCanvasContainer().querySelector("svg")!;
    const text = () => svg.querySelector('text[data-id="lane"]')!;
    const x0 = textStart(text()).x;
    map.state.dx = 15;
    map.fire("move");
    expect(textStart(text()).x).toBeCloseTo(x0 + 15, 6);
    labels.remove();
  });

  it("MapLibre: a street's name keeps its place on the street and turns with it while the map is zoomed and turned", () => {
    const map = fakeMap();
    const north = map.project;
    let turn = 0; // clockwise, about the middle of the view
    map.project = (c) => {
      const { x, y } = north(c);
      const [cos, sin] = [Math.cos((turn * Math.PI) / 180), Math.sin((turn * Math.PI) / 180)];
      return { x: 200 + (x - 200) * cos - (y - 150) * sin, y: 150 + (x - 200) * sin + (y - 150) * cos };
    };
    map.getBearing = () => -turn;
    const streets: Record<string, [number, number][]> = {
      "Level Street": [[8, 49.7], [13, 49.7]],
      "Bent Street": [[8.7, 47.2], [9.7, 48.8], [10.4, 49.3], [12.5, 48.9]],
      "Steep Lane": [[11.3, 50.5], [11.7, 47.5]],
    };
    let problem: LabelProblem | undefined;
    const engine = { place: (p: never, o: never) => ((problem = structuredClone(p)), corePlace(p, o)) };
    const labels = labelMapLibre(map, Object.keys(streets), { engine, line: (d) => streets[d], text: (d) => d, id: (d) => d, strokeWidth: 16, measure: false, transition: 0 });
    const first = labels.result!.placements;
    expect(first.map((p) => p.placed)).toEqual([true, true, true]);
    /** Where the middle of a name is drawn: its distance to the street, how far along the street it is (longitude), its angle and that of the street. */
    const place = ({ id, box }: (typeof first)[number]) => {
      const t = map.getCanvasContainer().querySelector(`g[data-id="${id}"]`)!.getAttribute("transform") ?? "";
      const [, dx, dy] = (/translate\((\S+) (\S+)\)/.exec(t) ?? [0, 0, 0]).map(Number) as [number, number, number];
      const [x, y] = [box!.x + box!.w / 2 + dx, box!.y + box!.h / 2 + dy];
      const angle = Number(/rotate\((\S+)/.exec(t)?.[1] ?? 0);
      const line = streets[id]!;
      const pieces = line.slice(1).map((end, k) => {
        const [a, b] = [map.project(line[k]!), map.project(end)];
        const [ux, uy] = [b.x - a.x, b.y - a.y];
        const f = Math.min(Math.max(((x - a.x) * ux + (y - a.y) * uy) / (ux * ux + uy * uy), 0), 1);
        const askew = Math.abs(Math.sin((angle * Math.PI) / 180 - Math.atan2(uy, ux)));
        return { off: Math.hypot(a.x + f * ux - x, a.y + f * uy - y), lng: line[k]![0] + f * (end[0] - line[k]![0]), angle, askew };
      });
      return pieces.reduce((a, b) => (b.off < a.off ? b : a));
    };
    const before = first.map(place);
    for (const [scale, degrees] of [[130, 0], [130, 40], [100, 130]] as const) {
      map.state.scale = scale;
      turn = degrees;
      map.fire("move");
      first.map(place).forEach((now, i) => {
        const which = `${first[i]!.id} at ${scale}, ${degrees}`;
        expect(now.off, which).toBeLessThan(3);
        expect(now.askew, which).toBeLessThan(0.1);
        expect(now.lng, which).toBeCloseTo(before[i]!.lng, 1);
        // it reads from left to right, or upwards
        expect(now.angle, which).toBeGreaterThan(-100);
        expect(now.angle, which).toBeLessThanOrEqual(80);
      });
    }
    // the solve at the end finds the names where they are
    map.fire("moveend");
    expect(problem!.warm_start!.pin).toBe("yield");
    for (const [i, p] of problem!.warm_start!.placements.entries()) {
      const { box, rotation } = labels.result!.placements[i]!;
      expect([box!.x, box!.y, rotation]).toEqual([p.box!.x, p.box!.y, p.rotation].map((v) => expect.closeTo(v!, 6)));
    }
    labels.remove();
  });
});
