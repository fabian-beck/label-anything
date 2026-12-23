/**
 * Engine worker: the Rust core compiled to WebAssembly (`@label-anything/wasm`), answering
 * the requests of `createWorkerEngine` (`@label-anything/extras/worker`). Requests that
 * arrive while the module is still loading wait for it.
 */
import * as wasm from "@label-anything/wasm";
import { serveEngine } from "@label-anything/extras/worker";

await wasm.init(new URL("label_anything_bg.wasm", self.location.href));
serveEngine(wasm, { measure: null });
