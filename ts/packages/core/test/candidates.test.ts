// Port of the unit tests of rust/crates/la-core/src/candidates.rs.
import { describe, expect, it } from "vitest";
import { Cand, Kind, Leader, SIDE_DISTANT, turnOf } from "../src/candidates.js";
import { LeaderStyle } from "../src/model/index.js";
import { sinCosDeg } from "../src/math.js";
import { P, Rect } from "../src/geom/index.js";
import { convexHull } from "../src/geom/polygon.js";

describe("candidates", () => {
  it("cover_of_a_turned_label", () => {
    for (const [hw, hh, deg] of [
      [40, 8, 30],
      [40, 8, -90],
      [5, 20, 45],
      [500, 2, 10],
    ] as [number, number, number][]) {
      const c = new P(100, 50);
      const [sin, cos] = sinCosDeg(deg);
      const [bbox, turn, shape] = turnOf(c, hw, hh, deg, cos, sin);
      expect(turn.upright.eq(Rect.fromCenter(c, hw, hh))).toBe(true);
      expect(turn.cover.length).toBe(Math.min(32, Math.max(1, Math.ceil(hw / hh))));
      // the label lies in its cover, and the cover in the label's bounding box
      for (let k = 0; k <= 40; k++) {
        for (let j = 0; j <= 4; j++) {
          const q = new P(-hw + (2 * hw * k) / 40, -hh + (2 * hh * j) / 4);
          const p = c.add(q.rotate(cos, sin));
          expect(turn.cover.some((b) => b.inflate(1e-9).containsPoint(p)), `${deg}: ${p.x}, ${p.y}`).toBe(true);
        }
      }
      for (const b of turn.cover) expect(bbox.inflate(1e-9).containsRect(b), String(deg)).toBe(true);
      const sb = shape.bbox();
      expect(Math.abs(sb.x0 - bbox.x0) < 1e-9 && Math.abs(sb.y1 - bbox.y1) < 1e-9).toBe(true);
    }
  });

  it("leaders_cross_a_label_where_its_text_leaves_the_box_empty", () => {
    const leader = (a: [number, number], b: [number, number], stub: boolean): Leader => {
      const l = new Leader([new P(a[0], a[1]), new P(b[0], b[1])], LeaderStyle.Straight);
      l.stub = stub;
      return l;
    };
    // a capital at the left, lowercase letters to its right: the box's top right corner is
    // empty
    const c = new Cand(0, 0, 0, Kind.Distant, SIDE_DISTANT, 0, new Rect(100, 30, 140, 40));
    const corner = leader([130, 25], [145, 40], false);
    const middle = leader([120, 25], [120, 45], false);
    expect(c.leaderHits(corner, 2) && c.leaderHits(middle, 2)).toBe(true);
    const cells = convexHull([new P(0, 0), new P(8, 0), new P(40, 6), new P(40, 10), new P(0, 10)]);
    c.ink = () => cells;
    expect(c.leaderHits(corner, 2)).toBe(false);
    expect(c.leaderHits(middle, 2)).toBe(true);
    // a stub keeps the margin from the box
    expect(c.leaderHits(leader([141, 25], [141, 45], true), 2)).toBe(true);
    expect(c.leaderHits(leader([141, 25], [141, 45], false), 2)).toBe(false);
  });
});
