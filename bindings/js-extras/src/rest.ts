/**
 * The end of a movement, for the views that solve again when they come to rest: no label
 * starts to change until the solve for the resting view is in, and then all of them change in
 * one transition (`LabelMotion.hold`, `LabelMotion.settle`).
 */
import type { LatestRunner } from "./engine.js";
import type { LabelMotion } from "./motion.js";

/**
 * A view rests once nothing has moved for this long (ms). A camera that its host moves frame by
 * frame ends a movement with every frame: there the delays of `LabelMotion` keep labels calm.
 */
const REST = 60;

export class Rest {
  #resting = false;
  #timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    readonly motion: LabelMotion,
    readonly runner: LatestRunner,
    /** Draws the labels, and goes on while they move. */
    readonly redraw: () => void,
  ) {}

  /** The view moves (again), or there is no solve to wait for: labels change after their delays. */
  end(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#resting = false;
    this.motion.hold(false);
  }

  /** A movement ended `ago` ms ago. Call it before the solve for the resting view. */
  begin(ago = 0): void {
    this.end();
    this.#resting = true;
    this.motion.hold(true);
    if (ago >= REST) return;
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      if (this.#resting) {
        this.settle();
        this.redraw();
      }
    }, REST - ago);
  }

  /** Call it after `motion.target`: the last result for a resting view is shown at once. */
  settle(): void {
    if (!this.#resting || this.#timer !== undefined || this.runner.busy || this.runner.waiting) return;
    this.#resting = false;
    this.motion.settle();
  }

  /** A solve gave no result: unless another one waits, the labels are not held any longer. */
  failed(): void {
    if (this.runner.waiting) return;
    this.end();
    this.redraw();
  }
}
