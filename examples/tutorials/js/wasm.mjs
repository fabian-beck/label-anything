// @label-anything/wasm (docs/getting-started/javascript.md): the Rust core compiled to
// WebAssembly, with the API of @label-anything/core.
import assert from "node:assert/strict";
import * as core from "@label-anything/core";

// --8<-- [start:wasm]
import { readFileSync } from "node:fs";
import { init, place } from "@label-anything/wasm";

await init();
const problem = JSON.parse(readFileSync("outliers.json", "utf8"));
const result = place(problem, { readFile: (path) => readFileSync(path) });
console.log(result.stats.placed, "of", result.stats.total);
// --8<-- [end:wasm]
assert.equal(result.stats.hard_violations, 0);
assert.ok(result.stats.placed >= 18);
assert.doesNotMatch(result.stats.implementation, /^ts\//);   // the Rust core inside (reports "rust/…")

// the Rust core and the TypeScript port give the same boxes
const options = { readFile: (path) => readFileSync(path) };
const viaWasm = place(problem, options);
const viaTs = core.place(problem, options);
assert.ok(viaWasm.placements.every((p, i) => JSON.stringify(p.box) === JSON.stringify(viaTs.placements[i].box)), "same boxes");
console.log("ok");
