/**
 * Calm transitions between solves. A new result does not replace the drawn labels at
 * once:
 *
 * * a shown label that the solver moved stays where it is until the new place has held
 *   for `moveDelay`, so a label moves at most about once per `moveDelay`, and not at all
 *   when the solver soon puts it back; it moves at once when a label shown at its new
 *   place needs the room, when it covers the anchor of another item (a dragged node) or
 *   when its text has changed;
 * * a label that moves a little glides to its new place; one that jumps further (to the
 *   other side of its point, onto a leader) fades out where it is and fades in at the new
 *   place instead of sweeping across the drawing;
 * * a label that appears waits `appearDelay` before it fades in, and shows only if it is
 *   still placed then, so labels that come and go within a few solves never show;
 * * a label that disappears stays where it was for `holdTime` before it fades out, so a
 *   label that is back within that time never blinks;
 * * labels do not come to rest on top of each other. Between solves labels follow their
 *   anchors and linger, so two of them can meet; the less important one (gone from the
 *   results, else lower priority, else shown later) fades out, after 150 ms when both are
 *   in the latest result (a new solve usually separates them before), until it has been
 *   clear for `appearDelay`; a new label waits until the labels that make way for it are
 *   gone.
 *
 * When the drawing comes to rest, `hold` and `settle` show what is left to change in one
 * transition instead.
 *
 * ```js
 * const motion = new LabelMotion();
 * motion.target(result);                       // after every solve
 * const f = motion.frame(anchors);             // on every animation frame while motion.moving
 * renderLabels(group, f.result, { font, opacity: f.opacity, leaderOpacity: f.leaderOpacity });
 * ```
 *
 * Positions are kept relative to each label's anchor (`placement.anchor`, which results
 * report, or the point the host gives), so the labels move with their points between solves,
 * and turn with a line whose direction the host gives. Boundary labels, and those of a fan
 * unless `fans` says otherwise, stay where their column is, and their leaders follow the
 * points. Moves follow a critically damped spring (no overshoot; a move that is retargeted
 * mid-way bends smoothly into the new one); fades are linear. The engine's results stay as
 * they are (every one free of overlaps); only what is drawn, and when, changes.
 */
import type { LabelResult } from "@label-anything/core";
import { leadersOf } from "./render.js";
import { moved, type Anchor, type Anchors } from "./stable.js";

type Placement = LabelResult["placements"][number];
type Leader = NonNullable<Placement["leader"]>;
type TextInfo = NonNullable<Placement["text"]>;
type Pt = [number, number];

const ORIGIN: Anchor = [0, 0];

export interface MotionOptions {
  /**
   * Transition time in ms (default 300, or 1 for a user who prefers reduced motion, so that
   * labels change at once): moves settle and fades complete within it. 0 draws every result
   * as it is: without the delays, and with labels that meet drawn over each other.
   */
  duration?: number;
  /** Fade in the labels of the first result too (default `false`: they appear at once). */
  fadeInFirst?: boolean;
  /**
   * A label that appears waits this long (ms) and shows only if it is still placed then
   * (default 250). The same delay applies before a label hidden by a collision returns.
   */
  appearDelay?: number;
  /**
   * A label that disappears from the results stays this long (ms) where it was, following
   * its anchor, before it fades out (default 500), unless a shown label needs its place or
   * it covers the anchor of another item.
   */
  holdTime?: number;
  /**
   * A shown label that the solver moved stays where it is until the new place has held
   * this long (ms; default 500), unless a label at its new place needs the room, it covers
   * the anchor of another item or its text has changed.
   */
  moveDelay?: number;
  /** Of two labels that meet, the less important one fades out (default `true`). */
  collisions?: boolean;
  /**
   * A move longer than this many label heights fades out and in instead of gliding
   * (default 2; `Infinity`: always glide).
   */
  jump?: number;
  /**
   * The labels of a fan while their points move: `"stay"` (default) leaves the column where it
   * is, and only the leaders follow, as points that move by themselves need it; `"follow"` moves
   * each label with its point, like all others, as a view needs it that is moved and zoomed.
   */
  fans?: "stay" | "follow";
}

/** The labels as they are drawn at one moment. */
export interface MotionFrame {
  /**
   * The visible placements at their current boxes (text scaled with the box, leaders
   * attached), including the labels that are fading out (as placed). Labels waiting to
   * appear or hidden by a collision are left out.
   */
  result: LabelResult;
  /** Opacity per label id, for labels fading in or out (absent: 1). */
  opacity: Map<string, number>;
  /** Opacity of the leaders per label id, for leaders fading out (absent: the label's). */
  leaderOpacity: Map<string, number>;
}

/**
 * A place to move to: the placement, the anchor it was solved for, the box relative to it
 * (to the canvas for labels in a column: `fixed`). It is seen from an anchor whose direction
 * is level: so are the box and the rotation in `p`.
 */
interface Target {
  p: Placement;
  a: Anchor;
  fixed: boolean;
  tOff: Pt;
  tSize: Pt;
}

interface Label {
  id: string;
  /** The placement drawn: the target, or the last one while the label fades out. */
  p: Placement;
  /** The anchor `p` was placed for. */
  a: Anchor;
  /** Placed in the latest result. */
  live: boolean;
  /** Priority rank of the latest placement (0 = most important). */
  rank: number;
  /** In every result since (ms). */
  born: number;
  /** Left the results at (ms). */
  gone: number;
  /** Visible since (ms); `Infinity`: not shown yet. */
  shown: number;
  /** Hidden: a more important shown label overlaps it. */
  blocked: boolean;
  /** Overlapped by a more important label since (ms; `Infinity`: not). */
  hitSince: number;
  /** Not shown yet: labels that make way for it are still fading out. */
  waits: boolean;
  /** Clear again since (ms), after a collision. */
  clear: number;
  /** A lingering label (gone from the results) that a shown label needs room from: it fades for good. */
  released: boolean;
  /** A place the solver moved it to, not taken yet (`moveDelay`), and since when (ms). */
  pend: Target | null;
  pendSince: number;
  /** A jump: the place it fades in at once it has faded out here, and since when (ms). */
  next: Target | null;
  nextSince: number;
  /** `off` and `tOff` are relative to the canvas (a label in a column), not to the anchor. */
  fixed: boolean;
  /** Box origin relative to the anchor (or the canvas), its velocity (px/ms) and its target. */
  off: Pt;
  vel: Pt;
  tOff: Pt;
  /** Box size, its rate of change and its target. */
  size: Pt;
  vsize: Pt;
  tSize: Pt;
  opacity: number;
  /** Leaders of the previous placement that fade out (the new one has none). */
  old: { leaders: Leader[]; a: Anchor; box: Pt; size: Pt } | null;
  oldOpacity: number;
}

function anchorOf(p: Placement, anchors: Anchors | undefined): Anchor {
  // the host's point for the label first: it is the one `frame` gets later
  const a = anchors?.get(p.id);
  if (a) return [...a];
  // without an anchor the box stays where it is
  return p.anchor ? [p.anchor[0], p.anchor[1]] : [0, 0];
}

/** `columns`: the models whose labels stay where they are while the points move; the leaders follow them. */
function targetOf(p: Placement, anchors: Anchors | undefined, columns: ReadonlySet<unknown>): Target {
  const a = anchorOf(p, anchors);
  const fixed = columns.has(p.model);
  const { box, rotation } = moved({ box: p.box!, rotation: p.rotation }, fixed ? ORIGIN : a, ORIGIN);
  return { p: rotation === p.rotation ? p : { ...p, rotation }, a, fixed, tOff: [box.x, box.y], tSize: [box.w, box.h] };
}

/** Where a label whose box is at `off` from its anchor is while that is at `a`. */
function spotOf(l: { p: Placement; fixed: boolean }, [x, y]: Pt, [w, h]: Pt, a: Anchor) {
  return moved({ box: { x, y, w, h }, rotation: l.p.rotation }, ORIGIN, l.fixed ? ORIGIN : a);
}

/** A label's offset `o` in the frame of target `t` (relative to its anchor, or to the canvas). */
function inFrame(l: { fixed: boolean }, o: Pt, t: Target): Pt {
  if (l.fixed === t.fixed) return o;
  return t.fixed ? [o[0] + t.a[0], o[1] + t.a[1]] : [o[0] - t.a[0], o[1] - t.a[1]];
}

/** The texts of a label or of its parts, line by line. */
const linesOf = (p: Placement): string => (p.parts ?? [p]).map((q) => q.text?.lines.join("\n")).join("\n");

/** Whether the text of an item has changed, not only how the solver wraps or shortens it. */
function reworded(p: Placement, q: Placement): boolean {
  const word = (r: Placement) => linesOf(r).replace(/\s/g, "");
  const own = (r: Placement) => (r.parts ?? [r]).every((s) => !s.text || s.text.used === "original");
  return own(p) && own(q) && word(p) !== word(q);
}

const rankOf = (p: Placement): number => p.priority?.rank ?? Number.POSITIVE_INFINITY;

/** One spring component: exact solution of the critically damped oscillator over `dt`. */
function spring(x: Pt, v: Pt, target: Pt, dt: number, w: number): void {
  const k = Math.exp(-w * dt);
  for (let i = 0; i < 2; i++) {
    const e0 = x[i]! - target[i]!;
    const c = v[i]! + w * e0;
    const e1 = (e0 + c * dt) * k;
    const v1 = (v[i]! - w * c * dt) * k;
    if (Math.abs(e1) < 0.01 && Math.abs(v1) < 1e-4) {
      x[i] = target[i]!;
      v[i] = 0;
    } else {
      x[i] = target[i]! + e1;
      v[i] = v1;
    }
  }
}

const settled = (x: Pt, v: Pt, t: Pt) => x[0] === t[0] && x[1] === t[1] && v[0] === 0 && v[1] === 0;

function scaleText(t: TextInfo, s: number): TextInfo {
  if (s === 1) return t;
  const scaled = (v: readonly number[]) => v.map((x) => x * s);
  return {
    ...t,
    font_size: t.font_size * s,
    baseline_offsets: scaled(t.baseline_offsets),
    line_widths: scaled(t.line_widths),
    x_offset: t.x_offset * s,
    x_offsets: scaled(t.x_offsets),
  };
}

/**
 * A leader moved along with its label: the points after the first move with the label's
 * box (`box`, at `boxRef` when the leader was made, scaled by `s`), the first with the
 * anchor (`a`, at `aRef`). The start of a straight leader also turns with its port while
 * the box glides: it stays at its distance from the anchor, and is exact again when the
 * box arrives (`boxTo`).
 */
function moveLeader(l: Leader, a: Anchor, aRef: Anchor, box: Pt, boxRef: Pt, s: Pt, boxTo: Pt): Leader {
  const onBox = (q: readonly number[], b: Pt = box): [number, number] => [
    b[0] + (q[0]! - boxRef[0]) * s[0],
    b[1] + (q[1]! - boxRef[1]) * s[1],
  ];
  const port = onBox(l.port);
  const s0 = l.points[0]!;
  let start: [number, number] = [a[0] + s0[0]! - aRef[0], a[1] + s0[1]! - aRef[1]];
  if (l.points.length === 2 && l.member === undefined && (box[0] !== boxTo[0] || box[1] !== boxTo[1])) {
    const r = Math.hypot(s0[0]! - aRef[0], s0[1]! - aRef[1]);
    const toward = (q: Pt): Pt => {
      const dx = q[0] - a[0];
      const dy = q[1] - a[1];
      const d = Math.hypot(dx, dy) || 1;
      return [a[0] + (dx / d) * r, a[1] + (dy / d) * r];
    };
    const now = toward(port);
    const end = toward(onBox(l.port, boxTo));
    start = [start[0] + now[0] - end[0], start[1] + now[1] - end[1]];
  }
  const pts = l.points.map((q, i) => (i === 0 ? start : onBox(q)));
  const out: Leader = { ...l, points: pts as Leader["points"], port };
  if (l.underline) out.underline = l.underline.map((q) => onBox(q));
  if (l.curve && l.curve.length === 3) out.curve = [start, onBox(l.curve[1]!), onBox(l.curve[2]!)];
  return out;
}

/** How long (ms) two labels of the latest result may overlap before the less important one gives way. */
const MEET = 150;

/** The place of a label, or a point (without a size), with the id of its item. */
interface Box {
  id: string;
  /** The center. */
  x: number;
  y: number;
  /** Half the size. */
  w: number;
  h: number;
  /** The direction of the lines: cosine and sine of the rotation. */
  c: number;
  s: number;
}

/** How far a box reaches from its center in the direction (`dx`, `dy`). */
const reach = (b: Box, dx: number, dy: number): number => b.w * Math.abs(dx * b.c + dy * b.s) + b.h * Math.abs(dy * b.c - dx * b.s);

/** Whether two boxes overlap by more than 1 px, seen along the sides of each. */
function overlap(a: Box, b: Box): boolean {
  const meet = (dx: number, dy: number) => Math.abs((b.x - a.x) * dx + (b.y - a.y) * dy) < reach(a, dx, dy) + reach(b, dx, dy) - 1;
  return meet(a.c, a.s) && meet(-a.s, a.c) && meet(b.c, b.s) && meet(-b.s, b.c);
}

/** Boxes, bucketed for overlap queries. */
class BoxGrid {
  #cells = new Map<number, Box[]>();
  static readonly CELL = 64;

  /** Whether `f` is true for a cell that the box may touch. */
  static #some(b: Box, f: (k: number) => boolean): boolean {
    const cell = (v: number) => Math.floor(v / BoxGrid.CELL);
    const [w, h] = [reach(b, 1, 0), reach(b, 0, 1)];
    for (let x = cell(b.x - w); x <= cell(b.x + w); x++) {
      for (let y = cell(b.y - h); y <= cell(b.y + h); y++) if (f(x * 73856093 + y * 19349663)) return true;
    }
    return false;
  }

  add(b: Box): void {
    BoxGrid.#some(b, (k) => {
      const list = this.#cells.get(k);
      if (list) list.push(b);
      else this.#cells.set(k, [b]);
      return false;
    });
  }

  /** Whether the box overlaps one that was added, other than its item's own. */
  hits(b: Box): boolean {
    return BoxGrid.#some(b, (k) => this.#cells.get(k)?.some((o) => o.id !== b.id && overlap(o, b)) ?? false);
  }
}

export class LabelMotion {
  #duration: number;
  #omega: number;
  #fadeInFirst: boolean;
  #delay: number;
  #hold: number;
  #moveDelay: number;
  #collisions: boolean;
  #jump: number;
  #columns: ReadonlySet<unknown>;
  #labels = new Map<string, Label>();
  #first = true;
  /** The time of the motion (ms): the host's, or `#ahead` of it once that has jumped back. */
  #t = 0;
  #ahead = 0;
  #result: LabelResult | undefined;
  /** Hidden labels may be clear after a new result: the next frame checks. */
  #check = false;
  /** Held since (ms; `Infinity`: not): no transition that is due later starts (`hold`). */
  #heldSince = Infinity;

  constructor(options: MotionOptions = {}) {
    this.#duration = Math.max(0, options.duration ?? (globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? 1 : 300));
    // a critically damped spring is within 2 % of its target after ω·t = 6: (1 + 6)·e⁻⁶
    this.#omega = this.#duration > 0 ? 6 / this.#duration : 0;
    this.#fadeInFirst = options.fadeInFirst ?? false;
    const on = this.#duration > 0;
    this.#delay = on ? Math.max(0, options.appearDelay ?? 250) : 0;
    this.#hold = on ? Math.max(0, options.holdTime ?? 500) : 0;
    this.#moveDelay = on ? Math.max(0, options.moveDelay ?? 500) : 0;
    this.#collisions = on && (options.collisions ?? true);
    this.#jump = options.jump ?? 2;
    this.#columns = new Set(options.fans === "follow" ? ["boundary"] : ["boundary", "fan"]);
  }

  /** The latest result passed to `target`. */
  get result(): LabelResult | undefined {
    return this.#result;
  }

  /** Whether labels are still moving, fading or waiting to (draw another frame). */
  get moving(): boolean {
    if (this.#check) return true;
    for (const l of this.#labels.values()) {
      if (!l.live || l.pend || l.next || l.oldOpacity > 0) return true;
      if (!settled(l.off, l.vel, l.tOff) || !settled(l.size, l.vsize, l.tSize)) return true;
      // fading, or waiting to appear
      if (l.opacity !== (l.blocked ? 0 : 1)) return true;
      // waiting to give way to a label it has met
      if (l.hitSince !== Infinity && !l.blocked && this.#heldSince === Infinity) return true;
    }
    return false;
  }

  /**
   * Whether there is a label of this id: also one that has left the results and has not faded
   * out yet, which goes with its anchor until then.
   */
  has(id: string): boolean {
    return this.#labels.has(id);
  }

  /**
   * Moves the labels towards a new result, from where they are at `now` (ms). `anchors`:
   * the points the labels go with, where they were when the result was solved: the ones
   * `frame` is given later. A label without an entry goes with its placement's `anchor`.
   * A host can so tie a label to another point than its item's anchor: a name inside an
   * area to the name's own middle, which keeps it in place on a map that is zoomed.
   */
  target(result: LabelResult, anchors?: Anchors, now: number = performance.now()): void {
    now = this.#advance(now);
    const instant = this.#duration === 0 || (this.#first && !this.#fadeInFirst);
    this.#first = false;
    this.#result = result;
    const seen = new Set<string>();
    for (const p of result.placements) {
      if (!p.placed || !p.box) continue;
      seen.add(p.id);
      const t = targetOf(p, anchors, this.#columns);
      const l = this.#labels.get(p.id);
      if (!l) {
        this.#labels.set(p.id, {
          id: p.id, p: t.p, a: t.a, live: true, rank: rankOf(p), born: instant ? -Infinity : now, gone: Infinity,
          shown: instant ? now : Infinity, blocked: false, hitSince: Infinity, waits: false, clear: -Infinity,
          released: false, pend: null, pendSince: 0, next: null, nextSince: 0,
          fixed: t.fixed, off: [...t.tOff], vel: [0, 0], tOff: t.tOff, size: [...t.tSize], vsize: [0, 0], tSize: t.tSize,
          opacity: instant ? 1 : 0, old: null, oldOpacity: 0,
        });
        continue;
      }
      l.rank = rankOf(p);
      if (!l.live) {
        // back while it lingers or fades: it carries on from where it is
        l.live = true;
        l.released = false;
        l.gone = Infinity;
      }
      if (instant) {
        l.pend = l.next = null;
        this.#glide(l, t);
        this.#snap(l);
        continue;
      }
      this.#offer(l, t, now);
    }
    for (const l of this.#labels.values()) {
      if (seen.has(l.id) || !l.live) continue;
      l.live = false;
      l.gone = now;
      l.pend = null;
      // a label that never showed simply does not appear
      if (instant || (l.shown === Infinity && l.opacity <= 0)) this.#labels.delete(l.id);
    }
    this.#check = this.#collisions && [...this.#labels.values()].some((l) => l.blocked);
  }

  /**
   * The labels go with other points from now on: `from` has those they went with so far, `to` the
   * new ones, both where they are at this moment. For a host that ties a label to a point of its
   * place (see {@link target}), before the result that changes the place: the drawn labels stay
   * where they are, and `frame` is given the new points.
   */
  rebase(from: Anchors, to: Anchors): void {
    for (const l of this.#labels.values()) {
      const [a, b] = [from.get(l.id), to.get(l.id)];
      if (!a || !b || (a[0] === b[0] && a[1] === b[1] && a[2] === b[2])) continue;
      const back = (p: Anchor): Anchor => [p[0] - a[0] + b[0], p[1] - a[1] + b[1], (p[2] ?? 0) - (a[2] ?? 0) + (b[2] ?? 0)];
      const on = <T extends Target>(t: T, off = t.tOff, size = t.tSize): T => {
        const { box, rotation } = moved(spotOf(t, off, size, a), t.fixed ? ORIGIN : b, ORIGIN);
        return { ...t, p: { ...t.p, rotation }, a: back(t.a), tOff: [box.x, box.y] };
      };
      l.off = on(l, l.off, l.size).tOff;
      Object.assign(l, on(l));
      if (l.old) l.old = { ...l.old, a: back(l.old.a) };
      if (l.pend) l.pend = on(l.pend);
      if (l.next) l.next = on(l.next);
    }
  }

  /**
   * While held, no label starts to move or fade; transitions under way go on. For a host whose
   * drawing has come to rest and that still solves for it: the delays, which keep labels calm
   * while the drawing moves, would let the changes trickle in one after another. `settle` then
   * shows them all in one transition.
   */
  hold(on: boolean, now: number = performance.now()): void {
    if (on === (this.#heldSince !== Infinity)) return;
    now = this.#advance(now);
    this.#heldSince = on ? now : Infinity;
  }

  /**
   * Shows the latest result in one transition, without the delays, and ends a `hold`: every
   * label starts to move, appear or fade now (one that needs the room of another, or that jumps,
   * as soon as that has faded out). Call it after the `target` of the last solve of a drawing at
   * rest, where no later result can undo a change.
   */
  settle(now: number = performance.now()): void {
    now = this.#advance(now);
    this.#heldSince = Infinity;
    for (const l of this.#labels.values()) {
      if (!l.live) {
        l.released = true;
        continue;
      }
      l.born = l.clear = -Infinity;
      l.blocked = false;
      l.hitSince = Infinity;
      if (l.pend) this.#adopt(l, now);
    }
  }

  /**
   * A place from the solver: taken at once, or after `moveDelay` while the label is shown,
   * unless it says something else by now.
   */
  #offer(l: Label, t: Target, now: number): void {
    const same =
      l.fixed === t.fixed &&
      Math.hypot(t.tOff[0] - l.tOff[0], t.tOff[1] - l.tOff[1]) <= 0.5 &&
      Math.abs(t.tSize[0] - l.tSize[0]) <= 0.5 &&
      Math.abs(t.tSize[1] - l.tSize[1]) <= 0.5;
    const delay = reworded(l.p, t.p) ? 0 : this.#moveDelay;
    if (same || l.next || l.opacity <= 0 || (delay === 0 && this.#heldSince === Infinity)) {
      l.pend = null;
      this.#retarget(l, t, now);
      return;
    }
    if (!l.pend) l.pendSince = now;
    l.pend = t;
  }

  /** Takes the place the solver moved the label to, at `now` (ms). */
  #adopt(l: Label, now: number): void {
    const t = l.pend!;
    l.pend = null;
    this.#retarget(l, t, now);
  }

  /** A new place for a label at `now` (ms): glide there, or fade out and in for a jump. */
  #retarget(l: Label, t: Target, now: number): void {
    const far = this.#jump * Math.max(t.tSize[1], 1);
    const dist = (a: Pt, b: Pt) => Math.hypot(a[0] - b[0], a[1] - b[1]);
    if (l.next) {
      // a jump under way: back near the place it fades at cancels it
      if (dist(t.tOff, inFrame(l, l.tOff, t)) <= far) {
        l.next = null;
        this.#glide(l, t);
      } else {
        l.next = t;
      }
      return;
    }
    if (l.opacity > 0 && dist(t.tOff, inFrame(l, l.off, t)) > far) {
      l.next = t;
      l.nextSince = now;
      return;
    }
    this.#glide(l, t);
    if (l.opacity <= 0) this.#snap(l);
  }

  #glide(l: Label, t: Target): void {
    const had = leadersOf(l.p);
    if (had.length && !leadersOf(t.p).length && l.opacity > 0) {
      l.old = { leaders: had, a: l.a, box: [l.p.box!.x, l.p.box!.y], size: [l.p.box!.w, l.p.box!.h] };
      l.oldOpacity = 1;
    } else if (leadersOf(t.p).length) {
      l.old = null;
      l.oldOpacity = 0;
    }
    const relined = linesOf(l.p) !== linesOf(t.p);
    l.p = t.p;
    l.a = t.a;
    // into the frame of the new place (to or from a column)
    l.off = inFrame(l, l.off, t);
    l.fixed = t.fixed;
    l.tOff = t.tOff;
    l.tSize = t.tSize;
    if (!relined) return; // `frame` scales the text with the size
    // other lines have their size at once: the box grows or shrinks away from the point
    for (const i of [0, 1] as const) {
      const at = ((l.fixed ? l.a[i] : 0) - l.off[i]) / (l.size[i] || 1);
      l.off[i] += (l.size[i] - l.tSize[i]) * Math.min(Math.max(at, 0), 1);
    }
    l.size = [...l.tSize];
    l.vsize = [0, 0];
  }

  /** The opacity a label is heading for at `now`, and since when (ms). */
  #want(l: Label, now: number): [number, number] {
    if (l.next) return [0, l.nextSince];
    if ((l.live && (l.blocked || l.waits)) || (!l.live && l.released)) return [0, -Infinity];
    const due = (at: number): boolean => now >= at && at <= this.#heldSince;
    if (l.live) {
      // it waits after it appeared, and after a collision
      const at = Math.max(l.shown === Infinity ? l.born + this.#delay : -Infinity, l.clear + this.#delay);
      return due(at) ? [1, at] : [0, -Infinity];
    }
    const at = l.gone + this.#hold;
    return due(at) ? [0, at] : [l.opacity > 0 ? 1 : 0, -Infinity];
  }

  /**
   * The labels at `now` (ms), each moved along with its anchor: `anchors` maps ids to the
   * anchors' current positions (default: where the latest result placed them).
   */
  frame(anchors?: Anchors, now: number = performance.now()): MotionFrame {
    now = this.#advance(now);
    const opacity = new Map<string, number>();
    const leaderOpacity = new Map<string, number>();
    const fading: Placement[] = [];
    const live: Placement[] = [];
    const labels = [...this.#labels.values()];
    const at = new Map(labels.map((l) => [l, anchors?.get(l.id)]));
    const anchor = (l: Label): Anchor => at.get(l) ?? l.a;
    if (this.#collisions && this.#heldSince === Infinity) {
      const points = new BoxGrid();
      const add = (id: string, [x, y]: Anchor) => points.add({ id, x, y, w: 0, h: 0, c: 1, s: 0 });
      // (which only labels at an older place and lingering ones must keep off)
      if (labels.some((l) => l.pend || !l.live)) {
        if (anchors) for (const [id, a] of anchors) add(id, a);
        else for (const l of labels) add(l.id, l.a);
      }
      this.#collide(anchor, points, now);
      this.#check = false;
    }
    for (const l of labels) {
      if (l.opacity <= 0) continue;
      const a = anchor(l);
      const pb = l.p.box!;
      const s: Pt = [l.size[0] / (pb.w || 1), l.size[1] / (pb.h || 1)];
      const spot = spotOf(l, l.off, l.size, a);
      const end = spotOf(l, l.tOff, l.tSize, a).box;
      const [box, boxTo]: [Pt, Pt] = [[spot.box.x, spot.box.y], [end.x, end.y]];
      const out: Placement = { ...l.p, ...spot, anchor: [a[0], a[1]] };
      if (l.p.text) out.text = scaleText(l.p.text, s[1]);
      if (l.p.parts) {
        out.parts = l.p.parts.map((part) => {
          const q: typeof part = {
            ...part,
            box: { x: box[0] + (part.box.x - pb.x) * s[0], y: box[1] + (part.box.y - pb.y) * s[1], w: part.box.w * s[0], h: part.box.h * s[1] },
          };
          if (part.text) q.text = scaleText(part.text, s[1]);
          return q;
        });
      }
      const leaders = leadersOf(l.p).map((ld) => moveLeader(ld, a, l.a, box, [pb.x, pb.y], s, boxTo));
      if (!leaders.length && l.old && l.oldOpacity > 0) {
        // the previous leaders, attached to the gliding box, fade out
        const o = l.old;
        const so: Pt = [l.size[0] / (o.size[0] || 1), l.size[1] / (o.size[1] || 1)];
        const moved = o.leaders.map((ld) => moveLeader(ld, a, o.a, box, o.box, so, box));
        out.leader = moved[0]!;
        if (moved.length > 1) out.leaders = moved;
        leaderOpacity.set(l.id, l.oldOpacity * l.opacity);
      } else if (l.p.leader !== undefined || l.p.leaders) {
        out.leader = leaders[0] ?? null;
        if (l.p.leaders) out.leaders = leaders;
      }
      if (l.opacity < 1) opacity.set(l.id, l.opacity);
      (l.live && !l.next ? live : fading).push(out);
    }
    const base = this.#result ?? ({ version: "1", placements: [], stats: {} } as unknown as LabelResult);
    return { result: { ...base, placements: [...fading, ...live] }, opacity, leaderOpacity };
  }

  /**
   * Shown labels do not overlap: labels that are (or are about to be) visible claim their
   * boxes in order — labels at the place of the latest result first, then labels still at
   * an older place (`moveDelay`), then lingering and jumping labels; within each, lower
   * priority rank first, then the one shown longer — and a label whose box overlaps a
   * claimed one makes way: a label at an older place moves to its new one at once, a
   * lingering one fades, and a label of the latest result is hidden once the overlap has
   * lasted 150 ms (until the next solve, which usually separates them). A label at an
   * older place or a lingering one that covers the anchor of another item makes way too.
   * A label that has not started to fade in waits until the labels that make way for it
   * have faded out.
   */
  #collide(at: (l: Label) => Anchor, points: BoxGrid, now: number): void {
    const contenders: Label[] = [];
    for (const l of this.#labels.values()) {
      if (l.opacity > 0 || (l.live && !l.next && (l.shown !== Infinity || now - l.born >= this.#delay))) contenders.push(l);
    }
    const group = (l: Label) => (!l.live || l.next ? 2 : l.pend ? 1 : 0);
    contenders.sort((a, b) => group(a) - group(b) || a.rank - b.rank || a.shown - b.shown || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    // labels of the latest result claim the place they glide to, the others the one they are at
    const claim = (l: Label, a: Anchor): Box => {
      const { box, rotation = 0 } = l.live && !l.next ? spotOf(l, l.tOff, l.tSize, a) : spotOf(l, l.off, l.size, a);
      const r = (rotation * Math.PI) / 180;
      const [w, h] = [box.w / 2, box.h / 2];
      return { id: l.id, x: box.x + w, y: box.y + h, w, h, c: Math.cos(r), s: Math.sin(r) };
    };
    const grid = new BoxGrid();
    const leaving = new BoxGrid();
    const claimed: [Label, Box][] = [];
    for (const l of contenders) {
      const a = at(l);
      let box = claim(l, a);
      if (l.pend && (grid.hits(box) || points.hits(box))) {
        // its old place is needed, or covers another item: it moves to the new one now
        this.#adopt(l, now);
        if (l.next) {
          if (l.opacity > 0) leaving.add(box);
          continue;
        }
        box = claim(l, a);
      } else if (!l.live && points.hits(box)) {
        // a lingering label that covers another item goes
        l.released = true;
        if (l.opacity > 0) leaving.add(box);
        continue;
      }
      const hit = grid.hits(box);
      if (!hit || (l.live && !l.next && !l.blocked && now - Math.min(l.hitSince, now) < MEET)) {
        // free, or two labels of the latest result that met only just now: a new solve
        // usually separates them before they have to give way
        if (hit) l.hitSince = Math.min(l.hitSince, now);
        else l.hitSince = Infinity;
        grid.add(box);
        claimed.push([l, box]);
        if (l.blocked) {
          l.blocked = false;
          l.clear = now;
        }
        continue;
      }
      if (l.live && !l.next) l.blocked = true;
      else if (!l.live) l.released = true;
      if (l.opacity > 0) leaving.add(box);
    }
    for (const [l, box] of claimed) l.waits = l.opacity === 0 && leaving.hits(box);
  }

  /** Ends every transition: labels at their targets, gone ones removed. */
  finish(): void {
    for (const l of [...this.#labels.values()]) {
      if (!l.live) {
        this.#labels.delete(l.id);
        continue;
      }
      const t = l.pend ?? l.next;
      l.pend = l.next = null;
      if (t) this.#glide(l, t);
      this.#snap(l);
      l.opacity = l.blocked ? 0 : 1;
      l.waits = false;
      l.clear = -Infinity;
      if (l.shown === Infinity) l.shown = this.#t;
    }
  }

  /** Forgets every label (the next result appears at once, as the first). */
  clear(): void {
    this.#labels.clear();
    this.#first = true;
    this.#heldSince = Infinity;
    this.#result = undefined;
  }

  #snap(l: Label): void {
    l.off = [...l.tOff];
    l.vel = [0, 0];
    l.size = [...l.tSize];
    l.vsize = [0, 0];
    l.old = null;
    l.oldOpacity = 0;
  }

  /**
   * Moves the labels on to `now`, the time of the host, and returns that of the motion: it
   * goes on from where it is when the host's jumps back by more than a second, as in a replay.
   * (The time stamp of a frame is always a little behind the clock.)
   */
  #advance(now: number): number {
    if (this.#t - now - this.#ahead > 1000) this.#ahead = this.#t - now;
    now = Math.max(this.#t, now + this.#ahead);
    const dt = now - this.#t;
    this.#t = now;
    if (dt === 0 || this.#duration === 0) return now;
    const fade = dt / this.#duration;
    for (const l of [...this.#labels.values()]) {
      const moves = l.pendSince + this.#moveDelay;
      if (l.pend && now >= moves && moves <= this.#heldSince) this.#adopt(l, moves);
      spring(l.off, l.vel, l.tOff, dt, this.#omega);
      spring(l.size, l.vsize, l.tSize, dt, this.#omega);
      const [want, at] = this.#want(l, now);
      // the part of the step since it started heading there
      const f = Math.min(dt, now - at) / this.#duration;
      if (l.opacity < want) {
        l.opacity = Math.min(want, l.opacity + f);
      } else if (l.opacity > want) {
        // jumps and collisions clear the way twice as fast
        const quick = l.next !== null || l.blocked || l.released;
        l.opacity = Math.max(want, l.opacity - (quick ? 2 * f : f));
      }
      if (l.opacity > 0 && l.shown === Infinity) l.shown = now;
      if (l.next && l.opacity <= 0) {
        // faded out at the old place: in at the new one
        this.#glide(l, l.next);
        l.next = null;
        this.#snap(l);
      }
      if (l.oldOpacity > 0) {
        l.oldOpacity = Math.max(0, l.oldOpacity - fade);
        if (l.oldOpacity === 0) l.old = null;
      }
      if (!l.live && l.opacity <= 0 && (l.released || now - l.gone >= this.#hold)) this.#labels.delete(l.id);
    }
    return now;
  }
}
