// Solving in a Web Worker (docs/reference/javascript.md). Checked by
// ../browser-checks.mjs (with a stand-in for `Worker`).
// --8<-- [start:page]
import { createWorkerEngine } from "@label-anything/extras/worker";

const engine = createWorkerEngine(() =>
  new Worker(new URL("./label-worker.js", import.meta.url), { type: "module" }));

export const solve = (problem) => engine.place(problem);   // a promise: the page stays responsive
// --8<-- [end:page]
