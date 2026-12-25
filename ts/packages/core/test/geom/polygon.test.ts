// Port of the unit tests of rust/crates/la-core/src/geom/polygon.rs.
import { describe, expect, it } from "vitest";
import {
  EPS,
  P,
  Rect,
  bboxOf,
  dist2SegSidesXY,
  distPointSeg,
  distSegRect,
  segCrossProper,
  segOverlapsRect,
  segSegDist,
} from "../../src/geom/index.js";
import {
  Rings,
  area,
  contains,
  containsRect,
  convexHull,
  distBoundary,
  distRect,
  distSegmentXY,
  mainAxis,
  nearBoundaryXY,
  orientRings,
  overlapsRect,
  polylabel,
  reachXY,
  ringCentroid,
  roomRectWithin,
  signedArea,
  strokeRings,
  winding,
} from "../../src/geom/polygon.js";
import { minf, sinCosDeg } from "../../src/math.js";
import { Pcg32 } from "../../src/pcg.js";

function square(x: number, y: number, s: number): P[] {
  return [new P(x, y), new P(x + s, y), new P(x + s, y + s), new P(x, y + s)];
}

/** A `w` × `h` rectangle around (`cx`, `cy`), turned by `deg` (clockwise on screen). */
function slab(cx: number, cy: number, w: number, h: number, deg: number): P[] {
  const [sin, cos] = sinCosDeg(deg);
  return (
    [
      [-w, -h],
      [w, -h],
      [w, h],
      [-w, h],
    ] as [number, number][]
  ).map(([x, y]) => new P(cx, cy).add(new P(x * 0.5, y * 0.5).rotate(cos, sin)));
}

describe("marks from an SVG background (spec §4.5)", () => {
  it("stroke_rings_cover_what_the_pen_does", () => {
    // bends both ways, edges shorter than the pen is wide, a way back, a crossing
    const line = (
      [
        [40, 40],
        [90, 40],
        [90, 90],
        [94, 90],
        [94, 60],
        [140, 60],
        [110, 60],
        [110, 110],
        [30, 70],
      ] as [number, number][]
    ).map(([x, y]) => new P(x, y));
    for (const r of [0.5, 6, 40]) {
      for (const closed of [false, true]) {
        const rings = new Rings(strokeRings(line, r, closed));
        expect(rings.list.length).toBe(closed ? 2 : 1);
        const wrong: string[] = [];
        for (let k = 0; k < 90 * 80; k++) {
          const p = new P((k % 90) * 2 + 0.7, Math.floor(k / 90) * 2 + 0.3);
          let d = closed ? distPointSeg(p, line[8]!, line[0]!) : Infinity;
          for (let i = 0; i < 8; i++) d = Math.min(d, distPointSeg(p, line[i]!, line[i + 1]!));
          const clear = Math.abs(d - r) > Math.max(0.25, 0.01 * r);
          if (clear && contains(rings, false, p) !== d < r) wrong.push(`${p.x} ${p.y}`);
        }
        expect(wrong, `${r} ${closed}`).toEqual([]);
      }
    }
    // a dot, and nothing
    const dot = new Rings(strokeRings([new P(5, 5), new P(5, 5)], 3, true));
    expect(contains(dot, false, new P(7, 6))).toBe(true);
    expect(contains(dot, false, new P(7.5, 7.5))).toBe(false);
    expect(strokeRings([], 3, false)).toEqual([]);
    // no edge crosses the inside of a band that bends gently: a label fits in
    const bow = Array.from({ length: 21 }, (_, k) => new P(10 * k, 0.05 * (k * k)));
    const band = new Rings(strokeRings(bow, 12, false));
    expect(band.list[0]!.length).toBe(2 * 19 + 2 * 9);
    expect(containsRect(band, false, new Rect(20, -8, 80, 8), 0)).toBe(true);
  });

  it("oriented_rings_add_up", () => {
    // even-odd: a hole wound like its ring, with an island in it
    const target = [square(0, 0, 90).reverse(), square(10, 10, 70).reverse(), square(30, 30, 30).reverse()];
    orientRings(target, true);
    // non-zero: a frame wound the other way
    const frame = [square(60, 0, 40).reverse(), square(70, 10, 20)];
    orientRings(frame, false);
    const both = new Rings([...target, ...frame]);
    const inside = (x: number, y: number): boolean => contains(both, false, new P(x, y));
    expect(inside(5, 20)).toBe(true); // the target's ring
    expect(inside(20, 20)).toBe(false); // its hole
    expect(inside(45, 45)).toBe(true); // its island
    expect(inside(65, 20)).toBe(true); // the frame, in the hole of the target
    expect(inside(75, 20)).toBe(false); // the hole of both
    expect(inside(85, 20)).toBe(true); // the target's ring, in the hole of the frame
    expect(inside(95, 20)).toBe(true); // the frame alone
  });
});

describe("area labels (spec §6.5)", () => {
  it("main_axis_follows_the_long_side", () => {
    const o = new P(0, 0);
    for (const deg of [-60, -35, 0, 20, 45, 80]) {
      const a = mainAxis([slab(300, 200, 200, 40, deg)], o)!;
      expect(Math.abs(a - deg), String(deg)).toBeLessThan(1e-9);
    }
    // an upright strip: 90°, whichever way it is wound
    const up = slab(10, 10, 20, 300, 0);
    expect(mainAxis([up], o)).toBe(90);
    expect(mainAxis([up.slice().reverse()], o)).toBe(90);
    // compact and degenerate polygons have none
    expect(mainAxis([square(5, 5, 40)], o)).toBeNull();
    expect(mainAxis([slab(0, 0, 50, 40, 30)], o)).toBeNull();
    expect(mainAxis([[o, new P(10, 0), new P(20, 0)]], o)).toBeNull();
    expect(mainAxis([], o)).toBeNull();
    // a hole (wound the other way) counts: two blocks side by side have an axis
    const outer = slab(0, 0, 100, 80, 0);
    const hole = slab(0, 0, 30, 76, 0).reverse();
    expect(mainAxis([outer], o)).toBeNull();
    expect(Math.abs(mainAxis([outer, hole], o)!)).toBeLessThan(1e-9);
  });

  it("room_rect_is_the_distance_from_the_boundary", () => {
    const sq = new Rings([square(0, 0, 100)]);
    expect(roomRectWithin(sq, new Rect(40, 45, 60, 55), Infinity)).toBe(40);
    expect(roomRectWithin(sq, new Rect(10, 45, 60, 55), Infinity)).toBe(10);
    expect(roomRectWithin(sq, new Rect(0, 45, 60, 55), Infinity)).toBe(0);
    // a hole counts
    const holed = new Rings([square(0, 0, 100), square(70, 40, 10)]);
    expect(roomRectWithin(holed, new Rect(40, 45, 60, 55), Infinity)).toBe(10);
  });
});

describe("geom::polygon", () => {
  it("containment_rules", () => {
    const outer = square(0, 0, 10);
    const hole = square(3, 3, 4);
    const rings = new Rings([outer, hole]);
    expect(contains(rings, true, new P(1, 1))).toBe(true);
    expect(contains(rings, true, new P(5, 5))).toBe(false);
    // non-zero with same orientation: hole is filled
    expect(contains(rings, false, new P(5, 5))).toBe(true);
    const rev = hole.slice().reverse();
    expect(contains(new Rings([outer, rev]), false, new P(5, 5))).toBe(false);
  });

  it("hull_square_with_inner_points", () => {
    const pts = square(0, 0, 10);
    pts.push(new P(5, 5));
    pts.push(new P(5, 0));
    const h = convexHull(pts);
    expect(h.length).toBe(4);
  });

  it("rect_tests", () => {
    const poly = new Rings([square(0, 0, 10)]);
    const bb = Rect.xywh(0, 0, 10, 10);
    expect(overlapsRect(poly, false, bb, Rect.xywh(5, 5, 10, 10))).toBe(true);
    expect(overlapsRect(poly, false, bb, Rect.xywh(10, 0, 5, 5))).toBe(false);
    expect(overlapsRect(poly, false, bb, Rect.xywh(2, 2, 1, 1))).toBe(true);
    expect(containsRect(poly, false, Rect.xywh(2, 2, 3, 3), 0.5)).toBe(true);
    expect(containsRect(poly, false, Rect.xywh(8, 2, 3, 3), 0)).toBe(false);
    expect(Math.abs(distRect(poly, false, bb, Rect.xywh(13, 0, 2, 2)) - 3)).toBeLessThan(1e-12);
  });

  // the queries pass over runs of edges: here against plain loops over all of them, for
  // polygons whose edges cross and touch each other, points and rectangles
  it("queries_answer_like_every_edge", () => {
    const rng = new Pcg32(3);
    let within = 0;
    let apart = 0;
    for (let t = 0; t < 5000; t++) {
      // one ring of 5 vertices up to three of 30 (many runs), each around a place
      const n = [5, 9, 30][Math.floor(t / 2) % 3]!;
      const size = [12, 40][Math.floor(t / 6) % 2]!;
      const v = (size: number): number => (t % 2 === 0 ? rng.nextF64() * size : Math.floor(rng.nextF64() * size));
      const at = (size: number): P => new P(v(size), v(size));
      const list: P[][] = [];
      for (let k = 0; k <= t % 3; k++) {
        const c = at(size);
        list.push(Array.from({ length: n }, () => c.add(at(12))));
      }
      if (t % 4 === 1) list.push(...list.slice()); // a stroke that repeats the fill
      const rings = new Rings(list);
      const edges = list.flatMap((r) => r.map((a, i) => [a, r[(i + 1) % r.length]!] as const));
      const nearest = (d: (a: P, b: P) => number): number => edges.reduce((m, [a, b]) => minf(m, d(a, b)), Infinity);
      const same = (got: number | boolean, want: number | boolean, what: string): void => {
        if (!Object.is(got, want)) expect.fail(`${what} ${t}: ${got} for ${want}`);
      };
      const p = at(size);
      const r = new Rect(p.x, p.y, p.x + 0.5 * v(12), p.y + 0.5 * v(12));
      const q = at(size);
      const k = r.corners();
      for (const evenOdd of [false, true]) {
        const inside = (p: P): boolean => {
          if (!evenOdd) return list.reduce((w, r) => w + winding(r, p), 0) !== 0;
          const right = (a: P, b: P): boolean => p.x < a.x + ((p.y - a.y) / (b.y - a.y)) * (b.x - a.x);
          return edges.filter(([a, b]) => a.y > p.y !== b.y > p.y && right(a, b)).length % 2 === 1;
        };
        same(contains(rings, evenOdd, p), inside(p), "contains");
        if (t % 5 === 0) {
          const d = q.sub(p).norm();
          let [lo, hi] = [0, 40];
          for (let i = 0; i < 48; i++) {
            const mid = (lo + hi) * 0.5;
            const c = p.add(d.mul(mid));
            if (inside(c) || edges.some(([a, b]) => distPointSeg(c, a, b) <= 0)) lo = mid;
            else hi = mid;
          }
          same(reachXY(rings, evenOdd, p.x, p.y, d.x, d.y, 40), lo, "reach");
        }
        const bbox = bboxOf(list.flat());
        const inner = r.inflate(-EPS);
        const over =
          bbox.overlaps(r) &&
          !inner.isEmpty() &&
          (edges.some(([a, b]) => segOverlapsRect(a, b, inner)) || inside(inner.center()) || list.some((r) => inner.containsPoint(r[0]!)));
        same(overlapsRect(rings, evenOdd, bbox, r), over, "overlaps");
        let gap = nearest((a, b) => {
          const d = [0, 1, 2, 3].map((i) => segSegDist(a, b, k[i]!, k[(i + 1) % 4]!)).reduce(minf);
          same(Math.sqrt(dist2SegSidesXY(a.x, a.y, b.x, b.y, r.x0, r.y0, r.x1, r.y1)), d, "sides");
          return d;
        });
        if (over) gap = 0;
        same(distRect(rings, evenOdd, bbox, r), gap, "rectangle");
        const leader = inside(p) || inside(q) ? 0 : nearest((a, b) => segSegDist(p, q, a, b));
        same(distSegmentXY(rings, evenOdd, p.x, p.y, q.x, q.y), leader, "segment");
        const small = Rect.fromCenter(p, 0.25, 0.25);
        const pad = small.inflate(0.25);
        const c = pad.corners();
        const crosses = ([a, b]: readonly [P, P]): boolean =>
          segOverlapsRect(a, b, pad) || c.some((e, i) => segCrossProper(a, b, e, c[(i + 1) % 4]!));
        const fits = c.every(inside) && !edges.some(crosses);
        same(containsRect(rings, evenOdd, small, 0.25), fits, "fits");
        if (fits) within += 1;
        if (gap > 0) apart += 1;
      }
      const d = nearest((a, b) => distPointSeg(p, a, b));
      same(distBoundary(rings, p), d, "point");
      for (const near of [0, 0.5]) same(nearBoundaryXY(rings, p.x, p.y, near), d <= near, "near");
      const room = nearest((a, b) => distSegRect(a, b, r));
      same(roomRectWithin(rings, r, 3), minf(room, 3), "room");
    }
    expect(within).toBeGreaterThan(50);
    expect(apart).toBeGreaterThan(1250);
  });

  it("polylabel_square_center", () => {
    const [p, d] = polylabel(new Rings([square(0, 0, 10)]), false, 0.1);
    expect(Math.abs(p.x - 5) < 0.2 && Math.abs(p.y - 5) < 0.2).toBe(true);
    expect(Math.abs(d - 5)).toBeLessThan(0.2);
  });

  it("polylabel_l_shape", () => {
    const l = new Rings([[new P(0, 0), new P(100, 0), new P(100, 20), new P(20, 20), new P(20, 100), new P(0, 100)]]);
    const [p, d] = polylabel(l, false, 0.5);
    expect(contains(l, false, p)).toBe(true);
    expect(d).toBeGreaterThanOrEqual(9);
  });

  it("areas_centroids_and_edges", () => {
    const sq = square(0, 0, 10);
    expect(signedArea(sq)).toBe(100);
    expect(signedArea(sq.slice().reverse())).toBe(-100);
    expect(area([sq, square(3, 3, 4)], true)).toBe(84);
    expect(area([sq, square(3, 3, 4).reverse()], false)).toBe(84);
    expect(ringCentroid(sq).eq(new P(5, 5))).toBe(true);
    // degenerate ring: vertex mean
    expect(ringCentroid([new P(0, 0), new P(2, 0), new P(4, 0)]).eq(new P(2, 0))).toBe(true);
    expect(convexHull([new P(1, 1), new P(1, 1), new P(NaN, 0)]).length).toBe(1);
  });
});
