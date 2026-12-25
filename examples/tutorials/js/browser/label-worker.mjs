// The worker of worker.mjs (docs/reference/javascript.md). Checked by ../browser-checks.mjs.
// --8<-- [start:worker]
// label-worker.mjs
import * as core from "@label-anything/core";
import { serveEngine } from "@label-anything/extras/worker";

serveEngine(core);
// --8<-- [end:worker]
