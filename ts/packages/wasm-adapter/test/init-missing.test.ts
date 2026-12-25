// The Node entry without its WebAssembly module, as in the code of a server that a bundler
// copied the package into (fresh module state in this file).
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { built, scatter, WASM_FILE } from "./helpers.js";

vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return {
    ...fs,
    readFileSync: (path: unknown, ...rest: []) => {
      if (path instanceof URL) throw Object.assign(new Error(`ENOENT: ${path.href}`), { code: "ENOENT" });
      return fs.readFileSync(path as string, ...rest);
    },
  };
});

describe.skipIf(!built)("Node entry without its module", () => {
  it("says what to do, and takes the bytes", async () => {
    const la = await import("../src/node.js");
    expect(() => la.place(scatter(2))).toThrow(/cannot read its WebAssembly module: a bundler has to leave/);
    await expect(la.init()).rejects.toThrow(/cannot read its WebAssembly module/);
    await la.init(readFileSync(WASM_FILE));
    expect(la.place(scatter(2)).stats.placed).toBe(2);
  });
});
