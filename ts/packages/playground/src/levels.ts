/**
 * The labels of a map at its zoom levels. Labeled again at every scale a zoom happens to pass,
 * a map changes its labels all the time: each one is a little in the way of others at the next
 * scale. While it is zoomed, it is therefore labeled at fixed levels only, a factor √2 apart:
 *
 * * a level starts from the labels of the level before it, pinned: zooming in adds labels, level
 *   by level, however fast, and moves few (those that would meet, those on leaders, which
 *   may take a better place, and names outside an area that fit into it now);
 * * each level is remembered: zooming out goes back to the labels it had on the way in. Of
 *   the labels of the parts that come into view, only those show that stay at coarser levels.
 *
 * Which labels show at a scale so does not depend on the frames of the zoom. When it has ended,
 * the very view is labeled: labels fill what the level left free (ADR motion/pinned-labels).
 */
import type { LabelResult } from "@label-anything/core";
import type { Snapshot } from "./scenes/panzoom.js";

type Placement = LabelResult["placements"][number];

/** A label as it was placed, and the view it was placed in. */
export interface Kept {
  p: Placement;
  at: Snapshot;
}

/** Levels per factor 2 of the zoom. */
const PER_OCTAVE = 2;

export const levelOf = (k: number): number => Math.floor(Math.log2(k) * PER_OCTAVE + 1e-6);

export const scaleOf = (level: number): number => 2 ** (level / PER_OCTAVE);

export class ZoomLevels {
  /** What was decided at each level: an item's label, or that it has none (`null`). */
  readonly #levels = new Map<number, Map<string, Kept | null>>();

  /**
   * The level to label next for a view at scale `k`, with the labels of a view at scale `from`
   * shown: one level further when it was zoomed in, or the view's own; `null`: the labels
   * shown are those of the view's level.
   */
  next(k: number, from: number): number | null {
    const [to, now] = [levelOf(k), levelOf(from)];
    return to === now ? null : Math.min(to, now + 1);
  }

  /**
   * The labels a solve at `level` starts from: those decided there, for the other items the
   * ones shown, else those of coarser levels. `yields`: nothing is known here or at a coarser
   * level, and the labels come from a larger scale, where less important ones had room too.
   */
  start(level: number, shown: readonly Kept[]): { labels: Kept[]; yields: boolean } {
    const labels = this.#coarser(level);
    const known = labels.size > 0 || this.#levels.has(level);
    for (const l of shown) if (l.p.placed) labels.set(l.p.id, l);
    for (const [id, l] of this.#levels.get(level) ?? []) {
      if (l) labels.set(id, l);
      else labels.delete(id);
    }
    return { labels: [...labels.values()], yields: !known && shown.some((l) => l.at.k > scaleOf(level) * 1.001) };
  }

  /** The labels a view at `level` or a little beyond it starts from: those shown, and the others of the level. */
  within(level: number, shown: readonly Kept[]): Kept[] {
    const labels = this.#coarser(level + 1);
    for (const l of shown) if (l.p.placed) labels.set(l.p.id, l);
    return [...labels.values()];
  }

  /** The labels known at the levels below `level`, each item's of the last of them. */
  #coarser(level: number): Map<string, Kept> {
    const labels = new Map<string, Kept>();
    for (let i = 0; i < level; i++) for (const [id, l] of this.#levels.get(i) ?? []) if (l) labels.set(id, l);
    return labels;
  }

  /**
   * The result of a solve at `level` as it shows while the map is being zoomed out: without the
   * labels that are new (not in `shown`) and not known to stay at a coarser level. They
   * would be gone at the next one.
   */
  lasting(result: LabelResult, level: number, shown: LabelResult): LabelResult {
    if (level === 0) return result;
    const stay = new Set(this.#coarser(level).keys());
    for (const p of shown.placements) if (p.placed) stay.add(p.id);
    return { ...result, placements: result.placements.filter((p) => !p.placed || stay.has(p.id)) };
  }

  /** Remembers the result of a solve at `level`, in the view `at`. */
  keep(level: number, result: LabelResult, at: Snapshot): void {
    let labels = this.#levels.get(level);
    if (!labels) this.#levels.set(level, (labels = new Map()));
    for (const p of result.placements) {
      if (p.placed && p.box) labels.set(p.id, { p, at });
      // (an item beyond the view was not decided)
      else if (p.reason !== "outside") labels.set(p.id, null);
    }
  }
}
