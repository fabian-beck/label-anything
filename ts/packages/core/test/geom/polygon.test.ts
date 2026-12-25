// Port of the unit tests of rust/crates/la-core/src/geom/polygon.rs.
import { describe, expect, it } from "vitest";
import { P, Rect, distPointSeg } from "../../src/geom/index.js";
import {
  area,
  contains,
  containsRect,
  convexHull,
  distBoundary,
  distRect,
  edges,
  exitRay,
  mainAxis,
  orientRings,
  overlapsRect,
  polylabel,
  ringCentroid,
  roomRectWithin,
  signedArea,
  strokeRings,
} from "../../src/geom/polygon.js";
import { sinCosDeg } from "../../src/math.js";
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
        const rings = strokeRings(line, r, closed);
        expect(rings.length).toBe(closed ? 2 : 1);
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
    const dot = strokeRings([new P(5, 5), new P(5, 5)], 3, true);
    expect(contains(dot, false, new P(7, 6))).toBe(true);
    expect(contains(dot, false, new P(7.5, 7.5))).toBe(false);
    expect(strokeRings([], 3, false)).toEqual([]);
    // no edge crosses the inside of a band that bends gently: a label fits in
    const bow = Array.from({ length: 21 }, (_, k) => new P(10 * k, 0.05 * (k * k)));
    const band = strokeRings(bow, 12, false);
    expect(band[0]!.length).toBe(2 * 19 + 2 * 9);
    expect(containsRect(band, false, new Rect(20, -8, 80, 8), 0)).toBe(true);
  });

  it("oriented_rings_add_up", () => {
    // even-odd: a hole wound like its ring, with an island in it
    const target = [square(0, 0, 90).reverse(), square(10, 10, 70).reverse(), square(30, 30, 30).reverse()];
    orientRings(target, true);
    // non-zero: a frame wound the other way
    const frame = [square(60, 0, 40).reverse(), square(70, 10, 20)];
    orientRings(frame, false);
    const both = [...target, ...frame];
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
    const sq = [square(0, 0, 100)];
    expect(roomRectWithin(sq, new Rect(40, 45, 60, 55), Infinity)).toBe(40);
    expect(roomRectWithin(sq, new Rect(10, 45, 60, 55), Infinity)).toBe(10);
    expect(roomRectWithin(sq, new Rect(0, 45, 60, 55), Infinity)).toBe(0);
    // a hole counts
    const holed = [square(0, 0, 100), square(70, 40, 10)];
    expect(roomRectWithin(holed, new Rect(40, 45, 60, 55), Infinity)).toBe(10);
  });
});

describe("geom::polygon", () => {
  it("containment_rules", () => {
    const outer = square(0, 0, 10);
    const hole = square(3, 3, 4);
    const rings = [outer, hole];
    expect(contains(rings, true, new P(1, 1))).toBe(true);
    expect(contains(rings, true, new P(5, 5))).toBe(false);
    // non-zero with same orientation: hole is filled
    expect(contains(rings, false, new P(5, 5))).toBe(true);
    const rev = hole.slice().reverse();
    expect(contains([outer, rev], false, new P(5, 5))).toBe(false);
  });

  it("hull_square_with_inner_points", () => {
    const pts = square(0, 0, 10);
    pts.push(new P(5, 5));
    pts.push(new P(5, 0));
    const h = convexHull(pts);
    expect(h.length).toBe(4);
  });

  it("rect_tests", () => {
    const poly = [square(0, 0, 10)];
    const bb = Rect.xywh(0, 0, 10, 10);
    expect(overlapsRect(poly, false, bb, Rect.xywh(5, 5, 10, 10))).toBe(true);
    expect(overlapsRect(poly, false, bb, Rect.xywh(10, 0, 5, 5))).toBe(false);
    expect(overlapsRect(poly, false, bb, Rect.xywh(2, 2, 1, 1))).toBe(true);
    expect(containsRect(poly, false, Rect.xywh(2, 2, 3, 3), 0.5)).toBe(true);
    expect(containsRect(poly, false, Rect.xywh(8, 2, 3, 3), 0)).toBe(false);
    expect(Math.abs(distRect(poly, false, bb, Rect.xywh(13, 0, 2, 2)) - 3)).toBeLessThan(1e-12);
  });

  it("exit_ray_is_the_bisection_on_containment", () => {
    // edges that no longer count change nothing: against halvings that look at every edge, bit
    // for bit, with both rules, for any coordinates and for ones that line up
    const rng = new Pcg32(5);
    let inside = 0;
    for (let t = 0; t < 6000; t++) {
      const evenOdd = t % 4 < 2;
      const v = (): number => (t % 2 === 0 ? rng.nextF64() * 12 : Math.floor(rng.nextF64() * 12));
      const rings = [0, 1].map(() => Array.from({ length: 7 }, () => new P(v(), v())));
      const o = new P(v(), v());
      const to = new P(v(), v());
      // a third of the rays along the axes
      const d = (t % 6 < 2 ? new P(to.x - o.x, 0) : t % 6 === 2 ? new P(0, to.y - o.y) : to.sub(o)).norm();
      const holds = (p: P): boolean => contains(rings, evenOdd, p) || distBoundary(rings, p) === 0;
      if (!holds(o)) continue;
      inside++;
      let lo = 0;
      let hi = 18;
      for (let i = 0; i < 48; i++) {
        const mid = (lo + hi) * 0.5;
        if (holds(o.add(d.mul(mid)))) lo = mid;
        else hi = mid;
      }
      expect(exitRay(rings, evenOdd, o, d.x, d.y, 18)).toBe(lo);
    }
    expect(inside).toBeGreaterThan(1500);
  });

  it("polylabel_square_center", () => {
    const [p, d] = polylabel([square(0, 0, 10)], false, 0.1);
    expect(Math.abs(p.x - 5) < 0.2 && Math.abs(p.y - 5) < 0.2).toBe(true);
    expect(Math.abs(d - 5)).toBeLessThan(0.2);
  });

  it("polylabel_l_shape", () => {
    const l = [new P(0, 0), new P(100, 0), new P(100, 20), new P(20, 20), new P(20, 100), new P(0, 100)];
    const [p, d] = polylabel([l], false, 0.5);
    expect(contains([l], false, p)).toBe(true);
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
    expect([...edges([square(0, 0, 1)])].length).toBe(4);
    expect(convexHull([new P(1, 1), new P(1, 1), new P(NaN, 0)]).length).toBe(1);
  });
});
