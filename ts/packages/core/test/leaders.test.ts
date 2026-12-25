// Port of the unit tests of rust/crates/la-core/src/leaders.rs.
import { describe, expect, it } from "vitest";
import { Kind, Leader, labelShape, startReach } from "../src/candidates.js";
import { cosDeg } from "../src/detmath.js";
import { BasicEnv } from "../src/env.js";
import { P, Rect, dirOf } from "../src/geom/index.js";
import { type Root, leadersConflict, leadersParallel } from "../src/leaders.js";
import { type LabelShape, LeaderStyle } from "../src/model/index.js";
import { solveWith } from "../src/place.js";

function leader(pts: [number, number][]): Leader {
  return new Leader(
    pts.map(([x, y]) => new P(x, y)),
    LeaderStyle.Straight,
  );
}

/** A leader to (x, y) that starts `gap` px outside its mark. */
const root = (gap: number, x = 0, y = 0): Root => ({ at: new P(x, y), gap });
const conflict = (a: Leader, b: Leader, clr: number): boolean => leadersConflict(a, b, root(0), root(0), clr, clr);

describe("leaders", () => {
  it("crossing_and_near_leaders_conflict", () => {
    const a = leader([
      [0, 0],
      [100, 0],
    ]);
    // crossing
    expect(
      conflict(
        a,
        leader([
          [50, -20],
          [50, 20],
        ]),
        0,
      ),
    ).toBe(true);
    // a port 2 px from the other leader reads as a crossing (T-junction)
    const t = leader([
      [50, 40],
      [50, 2],
    ]);
    expect(conflict(a, t, 4.8)).toBe(true);
    expect(conflict(t, a, 4.8)).toBe(true);
    expect(conflict(a, t, 1.5)).toBe(false);
    // a bend near the other leader counts too
    const bend = leader([
      [30, 40],
      [30, 3],
      [-20, 3],
    ]);
    expect(conflict(a, bend, 4.8)).toBe(true);
  });

  it("neighbouring_starts_may_be_close", () => {
    // starts 3 px apart, leaving in different directions: no conflict
    const a = leader([
      [0, 0],
      [0, -50],
    ]);
    const b = leader([
      [3, 0],
      [40, -40],
    ]);
    expect(conflict(a, b, 4.8)).toBe(false);
    // parallel at 3 px: the far ends are close as well
    const c = leader([
      [3, 0],
      [3, -50],
    ]);
    expect(conflict(a, c, 4.8)).toBe(true);
    // a leader passing another leader's start is no start-start approach
    const d = leader([
      [-20, 2],
      [20, 2],
    ]);
    expect(conflict(a, d, 4.8)).toBe(true);
  });

  it("steep_leaders_of_a_column_pass_the_starts_beside_them", () => {
    // starts 5 px apart: at 45 degrees the first passes the second's at 3.5 px
    const a = leader([
      [0, 0],
      [30, 30],
    ]);
    const b = leader([
      [0, 5],
      [30, 50],
    ]);
    expect(conflict(a, b, 4.8)).toBe(true);
    expect(leadersConflict(a, b, root(0), root(0), 4.8, 4.8 * startReach(Kind.Fan))).toBe(false);
  });

  it("no_leader_passes_between_another_and_its_mark", () => {
    // dots of radius 3 at the origin and beside it: the leaders start 1.5 px outside, the
    // first one goes up and then to the right
    const a = leader([[0, -4.5], [0, -30], [40, -30]]);
    for (const [y, crosses] of [[-3.5, true], [-2.5, false]] as const) {
      const b = leader([[3, y], [-60, y]]);
      const rb = root(1.5, 7.5, y);
      expect(leadersConflict(a, b, root(1.5), rb, 4.8, 4.8)).toBe(crosses);
      expect(leadersConflict(b, a, rb, root(1.5), 4.8, 4.8)).toBe(crosses);
    }
    // the way back leads to the mark, whatever the direction of the first segment
    const bent = leader([[0, -4.5], [30, -4.5], [40, -30]]);
    const beside = leader([[3, -3.5], [-60, -3.5]]);
    expect(leadersConflict(bent, beside, root(1.5), root(1.5, 7.5, -3.5), 4.8, 4.8)).toBe(true);
    // a leader from the reference point has no such way
    const from = leader([[0, 0], [0, -30]]);
    const below = leader([[3, 1], [-60, 1]]);
    expect(leadersConflict(from, below, root(1.5), root(1.5, 7.5, 1), 4.8, 4.8)).toBe(false);
    // a gap wider than the clearance counts all the same
    const high = leader([[0, -13], [0, -50]]);
    const far = leader([[40, -4.5], [-60, -4.5]]);
    const rb = root(1.5, 44.5, -4.5);
    expect(leadersConflict(high, far, root(1.5), rb, 4.8, 4.8)).toBe(false);
    expect(leadersConflict(high, far, root(10), rb, 4.8, 4.8)).toBe(true);
  });

  it("underline_ends_count_as_vertices", () => {
    const a = leader([
      [0, 0],
      [100, 0],
    ]);
    const u = leader([
      [60, 40],
      [60, 10],
    ]);
    u.underline = [new P(60, 10), new P(80, 3)];
    expect(conflict(a, u, 4.8)).toBe(true);
    expect(conflict(a, u, 2.5)).toBe(false);
  });

  it("diverging_leaders", () => {
    const cos10 = cosDeg(10);
    const a = leader([
      [0, 0],
      [100, 0],
    ]);
    const nearly = leader([
      [0, 7],
      [98, 10],
    ]);
    const apart = leader([
      [0, 7],
      [78, 60],
    ]);
    expect(leadersParallel(a, nearly, 12, cos10)).toBe(true);
    expect(leadersParallel(a, apart, 12, cos10)).toBe(false);
    // starts farther apart than `near`, or the rule off
    expect(leadersParallel(a, nearly, 6, cos10)).toBe(false);
    expect(leadersParallel(a, nearly, 12, 1)).toBe(false);
  });

  it("a_group_label_has_a_leader_from_each_member", () => {
    const at: [number, number][] = [
      [180, 150],
      [200, 120],
      [220, 150],
    ] as const;
    const problem = {
      canvas: { width: 400, height: 300 },
      placement: { models: ["distant"] },
      leaders: { anchor_gap: 2 },
      items: at.map(([x, y]) => ({
        anchor: { type: "point", x, y, mark: { shape: "circle", r: 4 } },
        label: { type: "text", text: "Three" },
        group: "g",
      })),
    };
    const place = (p: object) => solveWith(p, new BasicEnv()) as { placements: { leaders: { points: [number, number][] }[] }[] };
    const r = place(problem);
    const { leaders } = r.placements[0]!;
    expect(leaders).toHaveLength(3);
    leaders.forEach((l, k) => {
      const [x, y] = l.points[0]!;
      expect(new P(x, y).dist(new P(...at[k]!))).toBeCloseTo(6, 6);
    });
    // passed back, the label keeps them
    expect(place({ ...problem, warm_start: r }).placements[0]!.leaders).toEqual(leaders);
  });

  it("leaders_end_on_the_shape_of_their_label", () => {
    const triangle = [
      [13, 0],
      [26, 26],
      [0, 26],
    ];
    const shapes: [string, LabelShape][] = [
      ["circle", { kind: "circle" }],
      ["rounded:6", { kind: "rounded", r: 6 }],
      ["polygon", { kind: "polygon", pts: triangle.map(([x, y]) => new P(x!, y!)) }],
    ];
    type Placement = { leader?: { port: [number, number] }; box: { x: number; y: number } };
    let checked = 0;
    for (const [name, shape] of shapes) {
      for (const style of ["straight", "orthogonal", "elbow", "curved"]) {
        for (const placement of [
          { models: ["distant"] },
          { models: ["boundary"] },
          { fan: "always", position_order: ["right"] },
        ]) {
          const label = { type: "box", width: 26, height: 26, padding: 0, shape: name, polygon: triangle };
          const r = solveWith(
            {
              canvas: { width: 300, height: 200 },
              placement,
              leaders: { style },
              items: Array.from({ length: 6 }, (_, k) => ({ anchor: { type: "point", x: 150, y: 90 + 4 * k }, label })),
            },
            new BasicEnv(),
          ) as { placements: Placement[] };
          for (const { leader, box } of r.placements) {
            if (!leader) continue;
            const s = labelShape(new Rect(box.x, box.y, box.x + 26, box.y + 26), shape)!;
            const d = s.signedDistance(new P(...leader.port));
            expect(Math.abs(d), `${name} ${style} ${JSON.stringify(placement)}`).toBeLessThan(0.02);
            checked++;
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(100);
  });

  it("elbows_bend_at_the_listed_angle_next_to_their_direction", () => {
    const eighths = Array.from({ length: 8 }, (_, k) => 45 * k);
    let bent = 0;
    for (const [sides, angles] of [
      [["left", "right"], eighths],
      [["left", "right"], [30, 150, 210, 330]],
      [["left", "right"], [20, 70, 110, 160, 200, 250, 290, 340]],
      [["top", "bottom"], eighths],
    ] as const) {
      const r = solveWith(
        {
          canvas: { width: 500, height: 300 },
          placement: { models: ["boundary"], boundary: { sides } },
          leaders: { style: "elbow", angles },
          items: Array.from({ length: 12 }, (_, k) => ({
            anchor: { type: "point", x: 150 + ((37 * k) % 200), y: 100 + ((23 * k) % 100) },
            label: { type: "box", width: 40, height: 14 },
          })),
        },
        new BasicEnv(),
      ) as { placements: { leader?: { points: [number, number][] } }[] };
      for (const { leader } of r.placements) {
        if (!leader) continue;
        const pts = leader.points.map(([x, y]) => new P(x, y));
        const slope = (d: P): number => Math.abs(sides[0] === "left" ? d.y / d.x : d.x / d.y);
        const need = pts[pts.length - 1]!.sub(pts[0]!);
        const next = Math.min(
          ...angles
            .map(dirOf)
            .filter((u) => u.x * need.x > 1e-9 && u.y * need.y > 1e-9 && slope(u) > slope(need))
            .map(slope),
        );
        if (next === Infinity || slope(need) < 1e-9) {
          expect(pts.length).toBe(2);
        } else {
          expect(pts.length).toBe(3);
          expect(slope(pts[1]!.sub(pts[0]!))).toBeCloseTo(next, 6);
          bent++;
        }
      }
    }
    expect(bent).toBeGreaterThan(20);
  });
});
