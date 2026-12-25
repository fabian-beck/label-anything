// The modules of the core import each other in one direction only (ADR architecture/layers):
// no cycle of runtime imports, and in types only the one of the solve and its tracer.
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("../src", import.meta.url));

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    return e.isDirectory() ? sources(p) : p.endsWith(".ts") ? [p] : [];
  });
}

const name = (file: string): string => relative(SRC, file).replace(/\\/g, "/").replace(/\.ts$/, "");

/** The modules each module imports: all of them, or those it needs at runtime. */
function graph(runtime: boolean): Map<string, string[]> {
  const g = new Map<string, string[]>();
  for (const file of sources(SRC)) {
    const text = readFileSync(file, "utf8");
    const to = new Set<string>();
    for (const m of text.matchAll(/^(?:import|export)\s+(type\s+)?([^;]*?)\s+from\s+"(\.[^"]+)";/gms)) {
      const names = m[2]!.trim();
      const typesOnly =
        m[1] !== undefined ||
        (names.startsWith("{") &&
          names
            .replace(/[{}]/g, "")
            .split(",")
            .map((n) => n.trim())
            .filter((n) => n !== "")
            .every((n) => n.startsWith("type ")));
      if (!(runtime && typesOnly)) to.add(name(resolve(dirname(file), m[3]!.replace(/\.js$/, ".ts"))));
    }
    g.set(name(file), [...to].sort());
  }
  return g;
}

/** The groups of modules that import each other (strongly connected components). */
function cycles(g: Map<string, string[]>): string[][] {
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const out: string[][] = [];
  const visit = (v: string): void => {
    index.set(v, index.size);
    low.set(v, index.get(v)!);
    stack.push(v);
    for (const w of g.get(v) ?? []) {
      if (!index.has(w)) {
        visit(w);
        low.set(v, Math.min(low.get(v)!, low.get(w)!));
      } else if (stack.includes(w)) low.set(v, Math.min(low.get(v)!, index.get(w)!));
    }
    if (low.get(v) === index.get(v)) {
      const group = stack.splice(stack.indexOf(v));
      if (group.length > 1) out.push(group.sort());
    }
  };
  for (const v of [...g.keys()].sort()) if (!index.has(v)) visit(v);
  return out;
}

describe("layers", () => {
  it("no_runtime_import_cycles", () => {
    expect(cycles(graph(true))).toEqual([]);
  });

  it("in_types_only_the_solve_and_its_tracer", () => {
    expect(cycles(graph(false))).toEqual([["result", "solver/index", "solver/unit", "solver/verify", "trace"]]);
  });
});
