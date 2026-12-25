/**
 * Solve in a Web Worker so the page stays responsive.
 *
 * ```js
 * // label-worker.js
 * import * as core from "@label-anything/core";        // or @label-anything/wasm
 * import { serveEngine } from "@label-anything/extras/worker";
 * serveEngine(core);
 *
 * // page
 * import { createWorkerEngine } from "@label-anything/extras/worker";
 * const engine = createWorkerEngine(() => new Worker(new URL("./label-worker.js", import.meta.url), { type: "module" }));
 * const result = await engine.place(problem);
 * labelMapLibre(map, data, { engine, ... });             // every helper accepts it
 * ```
 *
 * An engine that has to be prepared (`init()` of `@label-anything/wasm`, fonts to load) is
 * served as a promise: `serveEngine(wasm.init().then(() => wasm))`. Solves asked for meanwhile
 * wait, and reject with its error when the preparation fails.
 *
 * Problems, results and raster pixels are copied: the caller keeps its pixels and can
 * solve with them again. Text is measured in the worker (with `OffscreenCanvas` where
 * available), so a `measure` passed to `place` is ignored, and a web font of the page has to be
 * loaded in the worker too (`self.fonts`); `priority` and `cost` callbacks cannot cross the
 * thread boundary. Aborting a solve returns the best result so far when the page is
 * cross-origin isolated (`SharedArrayBuffer`); otherwise its promise rejects and the worker,
 * if it was given as a factory, is restarted with the other solves. A worker that fails (a script that does not load, an
 * uncaught error) rejects the pending solves; the engine then starts a new one if it was
 * given a factory, and rejects every later solve if it was given a worker.
 */
import { PlaceError, type Issue, type LabelProblem, type LabelResult, type PlaceOptions } from "@label-anything/core";
import { checkOptions, type Kinds } from "./check.js";
import type { AsyncEngine, Engine } from "./engine.js";
import { canvasMeasure, type MeasureFn } from "./measure.js";

interface Request {
  id: number;
  problem: LabelProblem | string;
  raster?: PlaceOptions["raster"];
  /** Int32Array over a SharedArrayBuffer: [0] = 1 when aborted. */
  abort?: Int32Array;
  progress?: boolean;
}

/** The answer to `serving`: every pending request, as those sent before found no listener. */
interface Again {
  again: Request[];
}

type Response =
  | { serving: true }
  | { id: number; result: LabelResult }
  | { id: number; error: { message: string; errors?: Issue[] } }
  | { id: number; progress: [string, number] };

interface WorkerLike {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  addEventListener(type: "message", listener: (e: MessageEvent) => void): void;
  addEventListener(type: "error", listener: (e: ErrorEvent) => void): void;
  addEventListener(type: "messageerror", listener: (e: MessageEvent) => void): void;
  terminate(): void;
}

export interface WorkerEngine extends AsyncEngine {
  /** Stops the worker for good: pending and later solves reject. */
  terminate(): void;
}

const OPTIONS: Kinds<PlaceOptions> = {
  priority: ["function"],
  cost: ["function"],
  measure: ["function"],
  progress: ["function"],
  signal: ["object"],
  raster: ["object"],
  readFile: ["function"],
};

interface Pending {
  request: Request;
  resolve(r: LabelResult): void;
  reject(e: unknown): void;
  progress?: PlaceOptions["progress"];
  settled(): void;
}

/**
 * An asynchronous engine backed by a worker that runs {@link serveEngine}. Pass a factory, or
 * a worker (which cannot be started again after it failed or, without `SharedArrayBuffer`, to
 * abort a solve). The browser reports neither a worker that never serves an engine nor one
 * that closes itself (`self.close()`): their solves stay pending until `terminate()` rejects
 * them.
 */
export function createWorkerEngine(worker: WorkerLike | (() => WorkerLike)): WorkerEngine {
  const factory = typeof worker === "function" ? worker : undefined;
  let w: WorkerLike | undefined = typeof worker === "function" ? undefined : worker;
  let next = 1;
  const pending = new Map<number, Pending>();
  /** Why there is no worker any more: the given one failed, or `terminate()`. */
  let gone: Error | undefined;

  const failAll = (error: unknown) => {
    const all = [...pending.values()];
    pending.clear();
    for (const p of all) {
      p.settled();
      p.reject(error);
    }
  };
  const connect = (): WorkerLike => {
    if (gone) throw gone;
    return (w ??= attach(factory!()));
  };
  /** The worker failed: nothing it was asked will be answered, and it is not asked again. */
  const failed = (target: WorkerLike, error: Error) => {
    if (w !== target) return; // a worker replaced after an abort
    w = undefined;
    if (!factory) gone = error;
    try {
      target.terminate();
    } catch {
      // already dead
    }
    failAll(error);
  };
  if (w) attach(w);

  function attach(target: WorkerLike): WorkerLike {
    target.addEventListener("message", (e: MessageEvent) => {
      const msg = e.data as Response;
      if ("serving" in msg) {
        if (w === target) target.postMessage({ again: [...pending.values()].map((q) => q.request) } satisfies Again);
        return;
      }
      const p = pending.get(msg.id);
      if (!p) return;
      if ("progress" in msg) {
        p.progress?.(msg.progress[0], msg.progress[1]);
        return;
      }
      pending.delete(msg.id);
      p.settled();
      if ("result" in msg) p.resolve(msg.result);
      else p.reject(msg.error.errors ? new PlaceError(msg.error.errors) : new Error(msg.error.message));
    });
    target.addEventListener("error", (e: ErrorEvent) => {
      // a script that does not load or parse gives no message, and only the factory names it
      const why = e.message || `its script did not load, or is not valid${factory ? `: ${factory}` : ""}`;
      failed(target, new Error(`label worker failed: ${why}`));
    });
    target.addEventListener("messageerror", () => failed(target, new Error("label worker failed: a message could not be read")));
    return target;
  }

  return {
    place(problem, options = {}) {
      try {
        checkOptions("place", options, OPTIONS);
      } catch (error) {
        return Promise.reject(error);
      }
      if (options.priority || options.cost) {
        return Promise.reject(new TypeError("createWorkerEngine: priority and cost callbacks cannot be sent to a worker"));
      }
      // an AbortSignal tells when it aborts; of another object only `aborted` is known, now
      const signal = options.signal as ({ readonly aborted: boolean } & Partial<Pick<AbortSignal, "addEventListener" | "removeEventListener">>) | undefined;
      const shared = typeof SharedArrayBuffer === "function" && (globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated !== false;
      const abort = shared && signal ? new Int32Array(new SharedArrayBuffer(4)) : undefined;
      if (signal?.aborted) {
        // with shared memory the worker returns the cancelled result, as the engine does;
        // without, an aborted solve rejects, and this one need not start
        if (abort) Atomics.store(abort, 0, 1);
        else return Promise.reject(new DOMException("The solve was aborted", "AbortError"));
      }
      let target: WorkerLike;
      try {
        target = connect();
      } catch (error) {
        return Promise.reject(error);
      }
      const id = next++;
      return new Promise<LabelResult>((resolve, reject) => {
        const onAbort = () => {
          if (!pending.has(id)) return;
          if (abort) {
            Atomics.store(abort, 0, 1);
          } else if (factory) {
            // no shared memory: restart the worker and give it the other solves
            const old = w;
            w = undefined;
            old?.terminate();
            pending.delete(id);
            settled();
            reject(new DOMException("The solve was aborted", "AbortError"));
            if (pending.size === 0) return;
            try {
              const fresh = connect();
              for (const p of pending.values()) fresh.postMessage(p.request);
            } catch (error) {
              failAll(error);
            }
          }
        };
        const settled = () => signal?.removeEventListener?.("abort", onAbort);
        const request: Request = { id, problem, raster: options.raster, abort, progress: !!options.progress };
        pending.set(id, { request, resolve, reject, progress: options.progress, settled });
        try {
          target.postMessage(request);
        } catch (error) {
          pending.delete(id);
          reject(error); // e.g. a problem that cannot be cloned
          return;
        }
        signal?.addEventListener?.("abort", onAbort, { once: true });
      });
    },
    terminate() {
      w?.terminate();
      w = undefined;
      gone = new Error("label worker terminated");
      failAll(gone);
    },
  };
}

export interface ServeOptions {
  /** Text measurement in the worker (default: `OffscreenCanvas` where available). */
  measure?: MeasureFn | null;
}

/** Answers {@link createWorkerEngine} requests in a worker, with an engine or the promise of one. */
export function serveEngine(
  engine: Engine | PromiseLike<Engine>,
  options: ServeOptions = {},
  scope: { onmessage: unknown; postMessage(m: unknown): void } = globalThis as never,
): void {
  if ("then" in engine) {
    const serve = (ready: Engine) => serveEngine(ready, options, scope);
    engine.then(serve, (error) => serve({ place: () => { throw error; } }));
    return;
  }
  const measure = options.measure === undefined ? canvasMeasure() : (options.measure ?? undefined);
  const answer = ({ id, problem, raster, abort, progress }: Request) => {
    const signal = abort ? ({ get aborted() { return Atomics.load(abort, 0) === 1; } } as unknown as AbortSignal) : undefined;
    try {
      const result = engine.place(problem, {
        ...(measure ? { measure } : {}),
        ...(raster ? { raster } : {}),
        ...(signal ? { signal } : {}),
        ...(progress ? { progress: (phase: string, fraction: number) => scope.postMessage({ id, progress: [phase, fraction] }) } : {}),
      });
      scope.postMessage({ id, result });
    } catch (err) {
      const errors = (err as { errors?: Issue[] }).errors;
      scope.postMessage({ id, error: { message: String((err as Error)?.message ?? err), ...(errors ? { errors } : {}) } });
    }
  };
  // the requests that arrived before the page repeated its pending ones
  let early: Set<number> | undefined = new Set();
  scope.onmessage = (e: MessageEvent<Request | Again>) => {
    if ("again" in e.data) {
      for (const request of e.data.again) if (!early?.has(request.id)) answer(request);
      early = undefined;
    } else {
      early?.add(e.data.id);
      answer(e.data);
    }
  };
  scope.postMessage({ serving: true });
}
