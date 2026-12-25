// Solving in a Web Worker (docs/reference/javascript.md); the worker is label-worker.mjs.
// Checked by ../browser-checks.mjs.
// --8<-- [start:page]
import { createWorkerEngine } from "@label-anything/extras/worker";

export const engine = createWorkerEngine(() => new Worker(
  new URL("./label-worker.mjs", import.meta.url), { type: "module" },
));
// --8<-- [end:page]
