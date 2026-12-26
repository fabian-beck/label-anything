/**
 * Placement state: placed candidates, dynamic indexes, exact conflicts and dynamic costs;
 * port of `rust/crates/la-core/src/solver/state.rs`.
 *
 * `placed[i]` is the placed candidate id of item `i`, or -1 (Rust `None`).
 *
 * @module
 */

import type { Cand } from "../candidates.js";
import { EPS, P, Rect, segLenInRect, segSegDistXY } from "../geom/index.js";
import { Occupancy } from "../grid/occupancy.js";
import { STROKE } from "../cost.js";
import { type Root, type Spacing, candLeadersConflict } from "../leaders.js";
import { maxf, minf } from "../math.js";
import type { Shape } from "../geom/shape.js";
import { AvoidKind, type Dynamic, type Obstacles } from "../obstacles.js";
import { DynIndex, IdList, StaticIndex } from "../spatial.js";

/**
 * Whether a leader of `c` hits the label of `p`: passes through its interior, or, for a
 * stub, comes closer than `gap` (spec §6.9).
 */
function leadersHitLabel(c: Cand, p: Cand, gap: number): boolean {
  for (const l of c.leaders) if (p.leaderHits(l, gap)) return true;
  return false;
}

/**
 * Exact hard conflict between two candidates of different items; `sp`: the spacing rules
 * between their leaders.
 */
export function pairConflict(a: Cand, b: Cand, dy: Dynamic, sp: Spacing): boolean {
  if (dy.labelLabels.kind === AvoidKind.Hard && a.labelOverlapsGap(b, sp.gap)) return true;
  if (dy.leaderLabels.kind === AvoidKind.Hard) {
    if (leadersHitLabel(a, b, sp.gap)) return true;
    if (leadersHitLabel(b, a, sp.gap)) return true;
  }
  return dy.leaderLeaders.kind === AvoidKind.Hard && candLeadersConflict(a, b, sp);
}

/**
 * What the solver adds to the cost of a label that covers the mark of a less important item,
 * as that item then has none: more than any other place costs (spec §10.1).
 */
const COVER = 1e3;

/**
 * The marks a label may cover when they belong to less important items
 * (`avoid.label.lower_items` given and not hard, spec §4.4): such a label conflicts with
 * every label of the item whose mark it covers.
 */
export class LowerMarks {
  readonly index: StaticIndex;

  /**
   * `marks`: the item marks (`null`: an area without a dot has none); `groupOf`: the group
   * representative of every item (a group's label may cover its members); `last`: per item, whether a label covers its mark only where it has no other
   * place: the mark of a point, unless such marks are ignored (the dot of an area or a line
   * is drawn only with its label).
   */
  constructor(
    private readonly marks: readonly (Shape | null)[],
    private readonly groupOf: readonly (number | null)[],
    readonly last: readonly boolean[],
    extent: Rect,
    cell: number,
  ) {
    this.index = new StaticIndex(
      marks.map((m) => (m === null ? Rect.EMPTY : m.bbox())),
      extent,
      cell,
    );
  }

  /** The mark of item `j`, if it has one. */
  mark(j: number): Shape | null {
    return this.marks[j] ?? null;
  }

  /** Whether the label of `c` covers the mark of item `j`, which is less important by the priority `keys`. */
  covers(c: Cand, j: number, keys: readonly number[]): boolean {
    const i = c.item;
    const m = this.mark(j);
    return keys[j]! > keys[i]! && (this.groupOf[j] ?? null) !== i && m !== null && c.labelOverlapsShape(m);
  }
}

/** The set of placed labels with spatial indexes. */
export class State {
  /** Placed candidate per item (-1: none). */
  placed: Int32Array;
  private labelIx: DynIndex;
  private segIx: DynIndex;
  /** Leader segments: item and end points. */
  private segItem: number[] = [];
  private segAx: number[] = [];
  private segAy: number[] = [];
  private segBx: number[] = [];
  private segBy: number[] = [];
  private freeSegs: number[] = [];
  private itemSegs: number[][];
  nPlaced = 0;
  private buf = new IdList();
  private occ: Occupancy;
  /**
   * Label boxes placed (`pendAdd` 1) or removed (0) since {@link occ} was last brought up
   * to date: only candidate generation reads the grid, so local search and
   * repair, which place and remove labels all the time, never pay for marking it. A box
   * placed and removed again before that cancels out (`pendAt`: the pending placement of
   * each item, -1 for none). The grid counts boxes per cell, so applying the remaining
   * changes later (in order) gives the same grid.
   */
  private pend: (Rect | null)[] = [];
  private pendAdd: number[] = [];
  private pendItem: number[] = [];
  private pendAt: Int32Array;
  /** Priority key level per item, and the number of placed labels per key level. */
  private keys: readonly number[];
  private keyCount: Uint32Array;
  /** Largest key level among placed labels (-1: nothing placed). */
  private maxKey = -1;
  /**
   * Leader spacing rules: clearance and font size per item, the cosine of
   * `MIN_ANGLE`, and how far they reach beyond a candidate's box.
   */
  private clr: readonly number[];
  private em: readonly number[];
  /** Where the leaders of every item lead from (`roots`), and the largest gap before a mark. */
  private roots: readonly (readonly [Root, Root])[];
  readonly rootGap: number;
  /**
   * The space each item's label keeps from other labels and stubs (its spacing, at least its
   * margin, spec §4.4) and the largest.
   */
  private margin: readonly number[];
  private marginMaxV: number;
  /** How far stubs reach beyond a label's box (the largest such space with stubs, else 0). */
  private stubGap = 0;
  private cosMin: number;
  private reach: number;
  /** Placed items already tested by a conflict query. */
  private seen: number[] = [];
  /** Marks of less important items that labels may cover (see {@link LowerMarks}). */
  private lower: LowerMarks | null;
  private lbuf = new IdList();

  /**
   * `keys`: the priority key level of every item (smaller = more important); `clr` and
   * `em`: the leader clearance and font size of every item; `roots`: where its leaders lead
   * from; `margin`: the space the label of every item keeps from other labels; `cosMin`: the
   * cosine of `MIN_ANGLE`.
   */
  constructor(
    nItems: number,
    extent: Rect,
    cell: number,
    keys: readonly number[],
    clr: readonly number[],
    em: readonly number[],
    roots: readonly (readonly [Root, Root])[],
    margin: readonly number[],
    cosMin: number,
    lower: LowerMarks | null = null,
  ) {
    let nKeys = 0;
    for (const k of keys) if (k + 1 > nKeys) nKeys = k + 1;
    let rootGap = 0;
    for (const [r] of roots) rootGap = maxf(rootGap, r.gap);
    let reach = rootGap;
    for (const v of clr) reach = maxf(reach, v);
    if (cosMin < 1) for (const v of em) reach = maxf(reach, v);
    let marginMax = 0;
    for (const v of margin) marginMax = maxf(marginMax, v);
    this.margin = margin;
    this.marginMaxV = marginMax;
    this.clr = clr;
    this.em = em;
    this.roots = roots;
    this.rootGap = rootGap;
    this.cosMin = cosMin;
    this.reach = reach;
    this.placed = new Int32Array(nItems).fill(-1);
    this.labelIx = new DynIndex(extent, cell);
    this.segIx = new DynIndex(extent, cell);
    this.itemSegs = [];
    for (let i = 0; i < nItems; i++) this.itemSegs.push([]);
    this.occ = new Occupancy(extent);
    this.pendAt = new Int32Array(nItems).fill(-1);
    this.keys = keys;
    this.keyCount = new Uint32Array(nKeys);
    this.lower = lower;
  }

  /**
   * Conflicts of `c` by the `lower_items` rule (in this order): placed items of lower key
   * whose mark the label of `c` covers, then placed items of higher key whose label covers
   * the mark of `c`'s item; only items with key at most `keyLimit`, other than `skip` and
   * `other`. With `first`, stops at the first one.
   */
  private lowerConflicts(c: Cand, cands: readonly Cand[], skip: number, keyLimit: number, first: boolean, out: number[], other = -1): void {
    const lw = this.lower;
    if (lw === null) return;
    const i = c.item;
    const keys = this.keys;
    const buf = this.lbuf;
    lw.index.query(c.rect, buf);
    for (let q = 0; q < buf.len; q++) {
      const j = buf.get(q);
      if (j !== skip && j !== other && this.placed[j]! >= 0 && keys[j]! <= keyLimit && lw.covers(c, j, keys)) {
        out.push(j);
        if (first) return;
      }
    }
    const mark = lw.mark(i);
    if (mark === null) return;
    this.labelIx.query(mark.bbox(), buf);
    for (let q = 0; q < buf.len; q++) {
      const j = buf.get(q);
      const pid = this.placed[j]!;
      if (j !== skip && j !== other && pid >= 0 && keys[j]! <= keyLimit && lw.covers(cands[pid]!, i, keys)) {
        out.push(j);
        if (first) return;
      }
    }
  }

  /** The less important items whose marks the label of `c` covers (see {@link LowerMarks}), in index-query order. */
  lowerCovered(c: Cand, out: number[]): void {
    out.length = 0;
    const lw = this.lower;
    if (lw === null) return;
    const buf = this.lbuf;
    lw.index.query(c.rect, buf);
    for (let q = 0; q < buf.len; q++) if (lw.covers(c, buf.get(q), this.keys)) out.push(buf.get(q));
  }

  /**
   * What it costs the solver that the label of `c` covers the mark of a less important item
   * as a last resort (spec §10.1): 0 when it covers none that way.
   */
  coverCost(c: Cand): number {
    const lw = this.lower;
    if (lw === null) return 0;
    return lw.index.find(c.rect, (j) => lw.last[j]! && lw.covers(c, j, this.keys)) >= 0 ? COVER : 0;
  }

  /**
   * Whether a placed label of a more important item covers the mark of item `i` (see
   * {@link LowerMarks}): `i` then has no candidate.
   */
  markCovered(i: number, cands: readonly Cand[]): boolean {
    const lw = this.lower;
    if (lw === null) return false;
    const mark = lw.mark(i);
    if (mark === null) return false;
    const buf = this.lbuf;
    this.labelIx.query(mark.bbox(), buf);
    for (let q = 0; q < buf.len; q++) {
      const pid = this.placed[buf.get(q)]!;
      if (pid >= 0 && lw.covers(cands[pid]!, i, this.keys)) return true;
    }
    return false;
  }

  /** The bounding box of item `i`'s mark, if it has one (when labels may cover less important marks), else null. */
  markBBox(i: number): Rect | null {
    return this.lower?.mark(i)?.bbox() ?? null;
  }

  /** Whether labels may cover the marks of less important items (see {@link LowerMarks}). */
  hasLower(): boolean {
    return this.lower !== null;
  }

  /**
   * Whether the labels of `a` and `b` (different items) exclude each other by the
   * `lower_items` rule: one covers the mark of the other's, less important, item.
   */
  pairLower(a: Cand, b: Cand): boolean {
    const lw = this.lower;
    return lw !== null && (lw.covers(a, b.item, this.keys) || lw.covers(b, a.item, this.keys));
  }

  /**
   * With stubs (spec §6.9), which keep the margin from other labels, conflict queries reach
   * that far for them.
   */
  withStubs(stubs: boolean): State {
    if (stubs) this.stubGap = this.marginMaxV;
    return this;
  }

  /** The largest label margin: how far label-label conflicts reach beyond a box. */
  marginMax(): number {
    return this.marginMaxV;
  }

  /**
   * How far leader conflicts reach beyond a candidate's bounding box when leaders may not
   * come close (`avoid.leader.leaders` hard): the largest clearance or gap before a mark, and
   * the largest font size with the angle rule.
   */
  leaderReach(dy: Dynamic): number {
    return dy.leaderLeaders.kind === AvoidKind.Hard ? this.reach : 0;
  }

  private readonly sp: Spacing = { clr: 0, near: 0, cosMin: 1, gap: 0, roots: [] };

  /** Spacing rules between the leaders of items `i` and `j`, valid until the next call. */
  spacing(i: number, j: number): Spacing {
    const sp = this.sp;
    sp.clr = maxf(this.clr[i]!, this.clr[j]!);
    sp.near = maxf(this.em[i]!, this.em[j]!);
    sp.cosMin = this.cosMin;
    sp.gap = maxf(this.margin[i]!, this.margin[j]!);
    sp.roots = this.roots;
    return sp;
  }

  /** The largest key level among placed labels (null when nothing is placed). */
  maxPlacedKey(): number | null {
    return this.maxKey < 0 ? null : this.maxKey;
  }

  /** The placed-label occupancy grid (its windows serve grids with the same cells). */
  occupancy(): Occupancy {
    const pend = this.pend;
    if (pend.length > 0) {
      for (let k = 0; k < pend.length; k++) {
        const r = pend[k]!;
        if (r !== null) this.occ.mark(r, this.pendAdd[k] === 1);
      }
      const items = this.pendItem;
      for (let k = 0; k < items.length; k++) if (items[k]! < this.pendAt.length) this.pendAt[items[k]!] = -1;
      pend.length = 0;
      this.pendAdd.length = 0;
      items.length = 0;
    }
    return this.occ;
  }

  /** Whether any leader segment is placed. */
  hasSegs(): boolean {
    return this.segItem.length > this.freeSegs.length;
  }

  place(item: number, cid: number, cands: readonly Cand[]): void {
    const c = cands[cid]!;
    this.placed[item] = cid;
    this.labelIx.insert(item, c.rect);
    if (c.lshape === null) {
      if (item < this.pendAt.length) this.pendAt[item] = this.pend.length;
      this.pend.push(c.rect);
      this.pendAdd.push(1);
      this.pendItem.push(item);
      if (this.pend.length > 4 * this.pendAt.length + 1024) this.occupancy();
    }
    if (item < this.keys.length) {
      const k = this.keys[item]!;
      this.keyCount[k] += 1;
      if (k > this.maxKey) this.maxKey = k;
    }
    for (const l of c.leaders) {
      const n = l.segCount();
      for (let s = 0; s < n; s++) {
        const a = l.segA(s);
        const b = l.segB(s);
        let id: number;
        if (this.freeSegs.length > 0) id = this.freeSegs.pop()!;
        else {
          id = this.segItem.length;
          this.segItem.push(0);
          this.segAx.push(0);
          this.segAy.push(0);
          this.segBx.push(0);
          this.segBy.push(0);
        }
        this.segItem[id] = item;
        this.segAx[id] = a.x;
        this.segAy[id] = a.y;
        this.segBx[id] = b.x;
        this.segBy[id] = b.y;
        this.segIx.insert(id, new Rect(minf(a.x, b.x), minf(a.y, b.y), maxf(a.x, b.x), maxf(a.y, b.y)));
        this.itemSegs[item]!.push(id);
      }
    }
    this.nPlaced += 1;
  }

  unplace(item: number, cands: readonly Cand[]): void {
    const cid = this.placed[item]!;
    if (cid < 0) return;
    const c = cands[cid]!;
    if (c.lshape === null) {
      const at = item < this.pendAt.length ? this.pendAt[item]! : -1;
      if (at >= 0 && this.pend[at] === c.rect) {
        // placed since the last update: nothing to undo in the grid
        this.pend[at] = null;
        this.pendAt[item] = -1;
        // (searches undo in LIFO order: drop cancelled entries at the end)
        while (this.pend.length > 0 && this.pend[this.pend.length - 1] === null) {
          this.pend.pop();
          this.pendAdd.pop();
          this.pendItem.pop();
        }
      } else {
        this.pend.push(c.rect);
        this.pendAdd.push(0);
        this.pendItem.push(item);
        // bounded log: bring the grid up to date now and then
        if (this.pend.length > 4 * this.pendAt.length + 1024) this.occupancy();
      }
    }
    if (item < this.keys.length) {
      const k = this.keys[item]!;
      this.keyCount[k] -= 1;
      if (this.maxKey === k && this.keyCount[k] === 0) {
        let m = -1;
        for (let j = k - 1; j >= 0; j--) {
          if (this.keyCount[j]! > 0) {
            m = j;
            break;
          }
        }
        this.maxKey = m;
      }
    }
    this.placed[item] = -1;
    this.labelIx.remove(item);
    const segs = this.itemSegs[item]!;
    this.itemSegs[item] = [];
    for (const id of segs) {
      this.segIx.remove(id);
      this.freeSegs.push(id);
    }
    this.nPlaced -= 1;
  }

  /**
   * Placed items whose label or leaders conflict (hard) with candidate `c`, ascending,
   * into `out`. `skip` is ignored (the candidate's own item, or a group).
   */
  conflicts(c: Cand, cands: readonly Cand[], dy: Dynamic, skip: number, out: number[]): void {
    out.length = 0;
    const llHard = dy.labelLabels.kind === AvoidKind.Hard;
    const lbHard = dy.leaderLabels.kind === AvoidKind.Hard;
    const bb = c.bbox();
    const buf = this.buf;
    // labels near the candidate (label-label, candidate leaders through placed labels)
    this.labelIx.query(bb.inflate(this.marginMaxV), buf);
    for (let q = 0; q < buf.len; q++) {
      const j = buf.get(q);
      if (j === skip) continue;
      const pid = this.placed[j]!;
      if (pid < 0) continue;
      const p = cands[pid]!;
      const gap = maxf(this.margin[c.item]!, this.margin[j]!);
      if (llHard && c.labelOverlapsGap(p, gap)) {
        out.push(j);
        continue;
      }
      if (lbHard && leadersHitLabel(c, p, gap)) out.push(j);
    }
    // leaders near the candidate (placed leaders through the candidate label or stubs
    // closer than the margin, leaders crossing or coming closer than the clearance)
    if (this.hasSegs()) {
      const reach = c.leaders.length === 0 ? this.stubGap : maxf(this.leaderReach(dy), this.stubGap);
      this.segIx.query(bb.inflate(EPS * 2 + reach), buf);
      const seen = this.seen;
      seen.length = 0;
      for (let q = 0; q < buf.len; q++) {
        const j = this.segItem[buf.get(q)]!;
        if (j === skip || out.includes(j) || seen.includes(j)) continue;
        seen.push(j);
        if (this.leadersHit(c, cands[this.placed[j]!]!, dy, j)) out.push(j);
      }
    }
    this.lowerConflicts(c, cands, skip, Infinity, false, out);
    // ascending, each once (by insertion: they are few, and `Array.sort` allocates)
    let w = 0;
    for (let k = 0; k < out.length; k++) {
      const j = out[k]!;
      let at = w;
      while (at > 0 && out[at - 1]! > j) at--;
      if (at > 0 && out[at - 1] === j) continue;
      for (let m = w; m > at; m--) out[m] = out[m - 1]!;
      out[at] = j;
      w++;
    }
    out.length = w;
  }

  /**
   * Whether an upright label of item `i` with the box `r` comes too close to a placed one:
   * then no candidate has to be built to find that it is not free ({@link isFree}). (Labels
   * that keep no gap may overlap with their boxes, so that this tells nothing about them.)
   */
  boxTaken(i: number, r: Rect, cands: readonly Cand[], dy: Dynamic): boolean {
    if (dy.labelLabels.kind !== AvoidKind.Hard) return false;
    const lix = this.labelIx;
    lix.scanStart(r, this.marginMaxV);
    for (let j = lix.scanNext(); j >= 0; j = lix.scanNext()) {
      const pid = this.placed[j]!;
      if (j === i || pid < 0) continue;
      const p = cands[pid]!;
      if (p.turn !== null) continue;
      const gap = maxf(this.margin[i]!, this.margin[j]!);
      if (gap > EPS && r.distRect(p.rect) < gap - EPS) return true;
    }
    return false;
  }

  /** Whether candidate `c` conflicts with nothing placed (except `skip`). */
  isFree(c: Cand, cands: readonly Cand[], obs: Obstacles, skip: number): boolean {
    return this.firstConflict(c, cands, obs, skip, Infinity) < 0;
  }

  /**
   * The first placed item (in index-query order) other than `skip` and `other` that
   * conflicts with `c` and whose key is at most `keyLimit` (`Infinity`: any), or -1.
   */
  firstConflict(c: Cand, cands: readonly Cand[], obs: Obstacles, skip: number, keyLimit: number, other = -1): number {
    const dy = obs.dynamic;
    const llHard = dy.labelLabels.kind === AvoidKind.Hard;
    const lbHard = dy.leaderLabels.kind === AvoidKind.Hard;
    const keys = this.keys;
    const bb = c.bbox();
    // scans in query order that stop at the first conflict
    const lix = this.labelIx;
    lix.scanStart(bb, this.marginMaxV);
    for (let j = lix.scanNext(); j >= 0; j = lix.scanNext()) {
      if (j === skip || j === other || !(keys[j]! <= keyLimit)) continue;
      const pid = this.placed[j]!;
      if (pid < 0) continue;
      const p = cands[pid]!;
      const gap = maxf(this.margin[c.item]!, this.margin[j]!);
      if (llHard && c.labelOverlapsGap(p, gap)) return j;
      if (lbHard && leadersHitLabel(c, p, gap)) return j;
    }
    if (this.hasSegs()) {
      // segments near bb grown by 2 EPS and the leader reach (and the stubs' margin)
      const reach = c.leaders.length === 0 ? this.stubGap : maxf(this.leaderReach(obs.dynamic), this.stubGap);
      const six = this.segIx;
      six.scanStart(bb, EPS * 2 + reach);
      const seen = this.seen;
      seen.length = 0;
      for (let s = six.scanNext(); s >= 0; s = six.scanNext()) {
        const j = this.segItem[s]!;
        if (j === skip || j === other || !(keys[j]! <= keyLimit) || seen.includes(j)) continue;
        seen.push(j);
        if (this.leadersHit(c, cands[this.placed[j]!]!, dy, j)) return j;
      }
    }
    if (this.lower !== null) {
      const hit: number[] = [];
      this.lowerConflicts(c, cands, skip, keyLimit, true, hit, other);
      if (hit.length > 0) return hit[0]!;
    }
    return -1;
  }

  /**
   * Whether a rectangular label of item `i` in the box `r` conflicts with a placed one of
   * key ≤ `key`, when labels may not overlap: a quick part of {@link firstConflict} for a
   * box without a candidate yet.
   */
  labelInWay(r: Rect, i: number, key: number, cands: readonly Cand[]): boolean {
    const lix = this.labelIx;
    lix.scanStart(r, this.marginMaxV);
    for (let j = lix.scanNext(); j >= 0; j = lix.scanNext()) {
      const pid = this.placed[j]!;
      if (pid < 0 || j === i || this.keys[j]! > key) continue;
      const p = cands[pid]!;
      if (p.lshape !== null) continue;
      const gap = maxf(this.margin[i]!, this.margin[j]!);
      if (gap > EPS ? r.distRect(p.rect) < gap - EPS : r.overlaps(p.rect)) return true;
    }
    return false;
  }

  /**
   * Whether the placed candidate `p` of item `j` has a leader through the label of `c` (or a
   * stub closer than the margin), or a leader that conflicts with a leader of `c`.
   */
  private leadersHit(c: Cand, p: Cand, dy: Dynamic, j: number): boolean {
    const gap = maxf(this.margin[c.item]!, this.margin[j]!);
    if (dy.leaderLabels.kind === AvoidKind.Hard && leadersHitLabel(p, c, gap)) return true;
    return (
      dy.leaderLeaders.kind === AvoidKind.Hard &&
      c.leaders.length > 0 &&
      candLeadersConflict(c, p, this.spacing(c.item, j))
    );
  }

  /**
   * Soft costs of `c` against placed labels and leaders: where `labels` is soft for labels
   * or for leaders, or `leaders` for leaders (spec §8); 0 while all three are hard.
   */
  dynamicCost(c: Cand, cands: readonly Cand[], obs: Obstacles, skip: number): number {
    const dy = obs.dynamic;
    const llSoft = dy.labelLabels.kind === AvoidKind.Soft;
    const lbSoft = dy.leaderLabels.kind === AvoidKind.Soft;
    const leSoft = dy.leaderLeaders.kind === AvoidKind.Soft;
    const needLabels = llSoft || lbSoft;
    const needLeaders = this.hasSegs() && (lbSoft || (leSoft && c.leaders.length > 0));
    if (!needLabels && !needLeaders) return 0;
    let cost = 0;
    const r = c.rect;
    // covered em² and em, as the static terms (spec §8)
    const em = this.em[c.item]!;
    const em2 = em * em;
    const buf = this.buf;
    if (needLabels) {
      this.labelIx.query(c.bbox(), buf);
      for (let q = 0; q < buf.len; q++) {
        const j = buf.get(q);
        if (j === skip) continue;
        const pid = this.placed[j]!;
        if (pid < 0) continue;
        const p = cands[pid]!;
        if (llSoft) cost += (dy.labelLabels.w * r.overlapArea(p.rect)) / em2;
        if (lbSoft) {
          const w = dy.leaderLabels.w;
          for (const l of c.leaders) {
            const n = l.segCount();
            for (let k = 0; k < n; k++) cost += (w * segLenInRect(l.segA(k), l.segB(k), p.rect)) / em;
          }
        }
      }
    }
    if (needLeaders) {
      // the leaders through the box and those that touch a leader of `c`
      this.segIx.query(c.bbox().inflate(EPS), buf);
      for (let q = 0; q < buf.len; q++) {
        const s = buf.get(q);
        const j = this.segItem[s]!;
        if (j === skip) continue;
        const ax = this.segAx[s]!;
        const ay = this.segAy[s]!;
        const bx = this.segBx[s]!;
        const by = this.segBy[s]!;
        if (lbSoft) cost += (dy.leaderLabels.w * segLenInRect(new P(ax, ay), new P(bx, by), r) * STROKE) / em2;
        if (leSoft) {
          for (const l of c.leaders) {
            const n = l.segCount();
            for (let k = 0; k < n; k++) {
              const p = l.segA(k);
              const pq = l.segB(k);
              if (segSegDistXY(ax, ay, bx, by, p.x, p.y, pq.x, pq.y) <= EPS) cost += dy.leaderLeaders.w;
            }
          }
        }
      }
    }
    return cost;
  }
}

