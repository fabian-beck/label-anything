// The worker that worker.mjs starts (docs/reference/javascript.md).
// --8<-- [start:worker]
// label-worker.js
import * as core from "@label-anything/core";
import { serveEngine } from "@label-anything/extras/worker";

serveEngine(core);
// --8<-- [end:worker]
