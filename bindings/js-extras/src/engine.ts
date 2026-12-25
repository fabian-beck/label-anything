/**
 * The solver behind the helpers. Any object with the `place` function of
 * `@label-anything/core` or `@label-anything/wasm` works; `createWorkerEngine` (from
 * `@label-anything/extras/worker`) gives an asynchronous one that runs in a Web Worker.
 */
import { builtin } from "#default-engine";
import type { LabelProblem, LabelResult, PlaceOptions } from "@label-anything/core";

/** A synchronous engine: `@label-anything/core` or `@label-anything/wasm`. */
export interface Engine {
  place(problem: LabelProblem | string, options?: PlaceOptions): LabelResult;
}

/** An engine that answers asynchronously (e.g. in a Web Worker). */
export interface AsyncEngine {
  place(problem: LabelProblem | string, options?: PlaceOptions): Promise<LabelResult>;
}

export type AnyEngine = Engine | AsyncEngine;

let defaultEngine: AnyEngine | undefined;

/** Sets the engine used when a helper is not given one (`undefined` restores the built-in). */
export function setDefaultEngine(engine: AnyEngine | undefined): void {
  defaultEngine = engine;
}

/**
 * The engine to use: the given one, else the default, else `@label-anything/core` (left out
 * under the condition `label-anything-external`, see `no-engine.ts`).
 */
export function resolveEngine(engine?: AnyEngine): AnyEngine {
  return engine ?? defaultEngine ?? builtin;
}

/** What a helper does with a failed solve: the caller's `onError`, else `console.error`. */
export function errorHandler(onError: ((error: unknown) => void) | undefined): (error: unknown) => void {
  return (error) => (onError ? onError(error) : console.error(error));
}

export function isPromiseLike<T>(value: T | PromiseLike<T>): value is PromiseLike<T> {
  return typeof (value as { then?: unknown } | null)?.then === "function";
}

/** Applies `f` to a value, synchronously unless the value is a promise. */
export function andThen<T, U>(value: T | Promise<T>, f: (v: T) => U): U | Promise<U> {
  return isPromiseLike(value) ? Promise.resolve(value).then(f) : f(value);
}

/** One solve of a {@link LatestRunner}, prepared when its turn comes. */
export interface Solve {
  problem: LabelProblem;
  options?: PlaceOptions;
  onResult(result: LabelResult): void;
}

/**
 * Runs the solves of a view that keeps changing: one at a time, and always the newest. While
 * an asynchronous solve runs, the next one waits, and a newer one takes its place; every solve
 * that ran is shown. (Aborting the running solve instead would show nothing for as long as the
 * view moves faster than a solve takes.) `prepare` is called when its solve starts, so a solve
 * that waited is prepared from the view and the labels of that moment; it may return
 * `undefined` when there is nothing to solve.
 */
export class LatestRunner {
  #controller: AbortController | undefined;
  #next: { prepare: () => Solve | undefined; onError: (error: unknown) => void } | undefined;

  constructor(readonly engine: AnyEngine) {}

  /** True while an asynchronous solve is running. */
  get busy(): boolean {
    return this.#controller !== undefined;
  }

  /** True while a solve waits for the running one. */
  get waiting(): boolean {
    return this.#next !== undefined;
  }

  run(prepare: () => Solve | undefined, onError: (error: unknown) => void): void {
    this.#next = { prepare, onError };
    if (!this.busy) this.#start();
  }

  /** Aborts the running solve, drops its result and forgets the waiting one. */
  cancel(): void {
    this.#next = undefined;
    const running = this.#controller;
    this.#controller = undefined;
    running?.abort();
  }

  #start(): void {
    const job = this.#next;
    this.#next = undefined;
    if (!job) return;
    let out: LabelResult | Promise<LabelResult>;
    let solve: Solve | undefined;
    const controller = new AbortController();
    try {
      solve = job.prepare();
      if (!solve) return;
      const options = solve.options ?? {};
      out = this.engine.place(solve.problem, { ...options, signal: combineSignals(options.signal, controller.signal) });
    } catch (e) {
      job.onError(e);
      return;
    }
    const { onResult } = solve;
    if (!isPromiseLike(out)) {
      onResult(out);
      return;
    }
    this.#controller = controller;
    /** The solve is over: `report` it unless it was cancelled, then start the waiting one. */
    const over = (report: () => void) => {
      if (this.#controller !== controller) return;
      this.#controller = undefined;
      try {
        report();
      } finally {
        if (!this.busy) this.#start();
      }
    };
    out.then(
      (r) => over(() => onResult(r)),
      (e) => over(() => job.onError(e)),
    );
  }
}

/** The caller's signal (an `AbortSignal` or any object with `aborted`) and the runner's own. */
function combineSignals(a: PlaceOptions["signal"], b: AbortSignal): PlaceOptions["signal"] {
  if (!a) return b;
  const any = (AbortSignal as unknown as { any?: (s: AbortSignal[]) => AbortSignal }).any;
  if (any && a instanceof AbortSignal) return any([a, b]);
  return { get aborted() { return a.aborted || b.aborted; } }; // engines poll `aborted`
}
