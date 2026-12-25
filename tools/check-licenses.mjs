#!/usr/bin/env node
// Check that every third-party dependency is permissively licensed.
//
//   node tools/check-licenses.mjs            # Rust (cargo metadata) + npm (package-lock.json)
//   node tools/check-licenses.mjs --notices label-anything-wasm [CARGO TREE OPTIONS]
//                                            # print the licenses of the crates compiled into a
//                                            # crate of the workspace, for its binaries
//
// Our own packages must name the license of the font if they carry it (OFL.txt).
// Rust crates and npm runtime dependencies must be MIT/Apache-2.0/BSD/ISC/Zlib-like.
// npm development dependencies (never shipped) may also use a few other permissive
// licenses (Python-2.0, BlueOak, CC-BY for data). SPDX expressions are evaluated: `OR`
// needs one allowed alternative, `AND` needs all, `WITH` exceptions are accepted.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

const PERMISSIVE = new Set([
  "MIT", "MIT-0", "Apache-2.0", "BSD-2-Clause", "BSD-3-Clause", "ISC", "Zlib", "0BSD",
  "Unlicense", "CC0-1.0", "BSL-1.0", "Unicode-3.0", "Unicode-DFS-2016", "OFL-1.1",
]);
const DEV_EXTRA = new Set(["Python-2.0", "BlueOak-1.0.0", "CC-BY-4.0", "CC-BY-3.0", "MPL-2.0"]);

/** Evaluate an SPDX expression (subset: OR, AND, WITH, parentheses, legacy "/"). */
function allowed(expr, ok) {
  const tokens = expr.replace(/\//g, " OR ").replace(/\(/g, " ( ").replace(/\)/g, " ) ").split(/\s+/).filter(Boolean);
  let i = 0;
  const primary = () => {
    if (tokens[i] === "(") {
      i++;
      const v = or();
      i++; // ")"
      return v;
    }
    const id = tokens[i++];
    if (tokens[i] === "WITH") i += 2; // exceptions only widen permissions
    return ok.has(id);
  };
  const and = () => {
    let v = primary();
    while (tokens[i] === "AND") {
      i++;
      v = primary() && v;
    }
    return v;
  };
  const or = () => {
    let v = and();
    while (tokens[i] === "OR") {
      i++;
      v = and() || v;
    }
    return v;
  };
  return or();
}

const problems = [];

// --- Rust ---
const cargo = (command, ...args) =>
  execFileSync("cargo", [command, "--manifest-path", join(ROOT, "rust/Cargo.toml"), ...args], {
    encoding: "utf8",
    maxBuffer: 1 << 28,
  });
const meta = JSON.parse(cargo("metadata", "--format-version", "1"));

const notices = process.argv.indexOf("--notices");
if (notices > 0) {
  const [crate, ...options] = process.argv.slice(notices + 1);
  const tree = cargo("tree", "-p", crate, "-e", "normal,no-proc-macro", "--prefix", "none", "--format", "{p}", ...options);
  const linked = new Set(tree.split("\n").map((line) => line.split(" ").slice(0, 2).join(" ")));
  const texts = new Map(); // license text → the crates under it
  for (const p of meta.packages) {
    if (p.source === null || !linked.has(`${p.name} v${p.version}`)) continue;
    const dir = dirname(p.manifest_path);
    const files = readdirSync(dir).filter((f) => /^(licen[cs]e|copying|copyright|notice|unlicense)/i.test(f));
    // of a choice of licenses the MIT license is enough; a notice always goes along
    const mit = files.filter((f) => /mit/i.test(f));
    const chosen = mit.length > 0 ? files.filter((f) => /mit|notice|copyright/i.test(f)) : files;
    const text = chosen.map((f) => readFileSync(join(dir, f), "utf8").replace(/\r/g, "").trim()).join("\n\n");
    const key = text || `(The crate has no file with its license: ${p.license}. ${p.repository ?? ""})`;
    texts.set(key, [...(texts.get(key) ?? []), `${p.name} ${p.version} (${p.license})`]);
  }
  const rule = "-".repeat(80);
  const parts = [...texts].map(([text, crates]) => `${rule}\n${crates.join("\n")}\n${rule}\n\n${text}\n`);
  console.log(`This file holds the licenses of the Rust crates that ${crate} is compiled with.\n\n${parts.join("\n")}`);
  process.exit(0);
}

const members = new Set(meta.workspace_members);
let nRust = 0;
for (const p of meta.packages) {
  if (members.has(p.id)) continue;
  nRust++;
  if (!p.license || !allowed(p.license, PERMISSIVE)) problems.push(`crate ${p.name} ${p.version}: ${p.license ?? "no license field"}`);
}

// --- npm ---
const lock = JSON.parse(readFileSync(join(ROOT, "package-lock.json"), "utf8"));
let nNpm = 0;
for (const [path, p] of Object.entries(lock.packages ?? {})) {
  if (!path.includes("node_modules/") || p.link) continue; // the workspace itself
  nNpm++;
  const ok = p.dev ? new Set([...PERMISSIVE, ...DEV_EXTRA]) : PERMISSIVE;
  if (!p.license || !allowed(String(p.license), ok)) {
    problems.push(`npm ${path.replace(/^.*node_modules\//, "")} ${p.version}${p.dev ? " (dev)" : ""}: ${p.license ?? "no license field"}`);
  }
}

// --- our own packages: the license of the font goes with it ---
const own = [
  ...meta.packages.filter((p) => members.has(p.id)).map((p) => ({ name: `crate ${p.name}`, license: p.license, font: join(dirname(p.manifest_path), "assets/OFL.txt") })),
  ...Object.keys(lock.packages).filter((path) => existsSync(join(ROOT, path, "package.json")) && !path.includes("node_modules/"))
    .map((path) => ({ dir: join(ROOT, path), ...JSON.parse(readFileSync(join(ROOT, path, "package.json"), "utf8")) }))
    .map((p) => ({ name: `npm ${p.name}`, license: p.license, font: join(p.dir, "OFL.txt") })),
  { name: "the Python wheel", license: /^license = "(.*)"$/m.exec(readFileSync(join(ROOT, "rust/crates/la-py/pyproject.toml"), "utf8"))?.[1], font: join(ROOT, "rust/crates/la-py/OFL.txt") },
];
for (const p of own) {
  const expected = existsSync(p.font) ? "MIT AND OFL-1.1" : "MIT";
  if (p.license !== expected) problems.push(`${p.name}: its license is "${p.license}", but should be "${expected}"`);
}

if (problems.length) {
  console.error(`License check failed (${problems.length}):\n  ${problems.join("\n  ")}`);
  process.exit(1);
}
console.log(`License check passed: ${nRust} crates, ${nNpm} npm packages.`);
