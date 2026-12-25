#!/usr/bin/env node
/**
 * `label-anything-ts`: the command-line interface of Label Anything on the pure
 * TypeScript engine (`@label-anything/core`), mirroring the Rust CLI's `place`,
 * `validate` and `render` (rust/crates/la-cli).
 *
 * ```text
 * label-anything-ts place problem.json -o result.json [--debug-svg out.svg] [--time 200]
 *                   [--engine core|wasm] [--warmup 3]
 * label-anything-ts render problem.json result.json -o overlay.svg
 * label-anything-ts validate problem.json [--json]
 * ```
 * `-` reads stdin / writes stdout. Exit codes: 0 success, 1 invalid problem or input, 2 any
 * other error.
 *
 * @module
 */

import { closeSync, fstatSync, openSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, extname, isAbsolute, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  type Env,
  type Issue,
  type ValidationReport,
  VERSION,
  placeValidated,
  renderDebugSvg,
  validate,
} from "@label-anything/core";

const USAGE = `label-anything-ts ${VERSION} — label placement (TypeScript engine)

Usage:
  label-anything-ts place <problem.json|-> [-o <result.json|->] [--debug-svg <file>]
        [--time <ms>] [--effort low|medium|high] [--degrade <step,...>] [--pretty]
        [--preset <name>] [--aggressiveness low|medium|high] [--omission <mode>]
        [--max-labels <n>] [--font-size <px>] [--canvas <WxH>] [--background <file>]
        [--no-clock] [--engine core|wasm] [--warmup <n>]
  label-anything-ts validate <problem.json|-> [--json]
  label-anything-ts render <problem.json> <result.json> [-o <out.svg|->]
  label-anything-ts --help | --version

'-' reads stdin / writes stdout. The options of place set fields of the problem (--canvas
sets its width and height, --background a file relative to the current directory);
validation errors and warnings go to stderr. --no-clock solves without the wall-clock
guards: the same result on any machine, however busy it is. --engine wasm solves with
@label-anything/wasm (the Rust core compiled to WebAssembly) instead of the TypeScript
core. For benchmarks: --warmup <n> solves n times before the reported solve.

Exit codes: 0 success, 1 invalid problem or input (errors on stderr), 2 any other error.`;

/** A usage or I/O error (exit code 2). */
class CliError extends Error {}

/** An invalid problem (exit code 1): its errors. */
class InvalidProblem extends Error {
  constructor(readonly issues: Issue[]) {
    super("invalid problem");
  }
}

/** Another invalid input, e.g. a result of another problem (exit code 1). */
class InvalidInput extends Error {}

/** The output streams and exit code of a run (testable without a process). */
export interface Io {
  stdin(): Uint8Array;
  stdout(s: string): void;
  stderr(s: string): void;
}

const processIo: Io = {
  stdin: () => readFileSync(0),
  stdout: (s) => process.stdout.write(s),
  stderr: (s) => process.stderr.write(s),
};

/** The value of an option: text, a number, a whole number from 0, one of these words, or none. */
type Kind = "text" | "number" | "count" | "switch" | readonly string[];

interface Command {
  /** What its files hold, in order. */
  files: readonly string[];
  options: Readonly<Record<string, Kind>>;
  run(p: Parsed, io: Io): number;
}

interface Parsed {
  files: string[];
  /** The value of each option given (`true` for a switch). */
  options: Map<string, string | number | true>;
}

const LEVELS = ["low", "medium", "high"];

const COMMANDS = new Map<string, Command>([
  [
    "place",
    {
      files: ["problem"],
      options: {
        "--output": "text",
        "--debug-svg": "text",
        "--pretty": "switch",
        "--warmup": "count",
        "--no-clock": "switch",
        "--engine": ["core", "wasm"],
        "--time": "number",
        "--effort": LEVELS,
        "--degrade": "text",
        "--preset": ["auto", "scatter", "map", "graph", "illustration", "none"],
        "--aggressiveness": LEVELS,
        "--canvas": "text",
        "--background": "text",
        "--font-size": "number",
        "--max-labels": "count",
        "--omission": ["strict", "prefix"],
      },
      run: cmdPlace,
    },
  ],
  ["validate", { files: ["problem"], options: { "--json": "switch" }, run: cmdValidate }],
  ["render", { files: ["problem", "result"], options: { "--output": "text" }, run: cmdRender }],
]);

/** The files and options of a command; what the Rust CLI refuses is a usage error here, too. */
function parseArgs(command: Command, args: readonly string[]): Parsed {
  const files: string[] = [];
  const options = new Map<string, string | number | true>();
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--") {
      files.push(...args.slice(i + 1));
      break;
    }
    if (a === "-" || !a.startsWith("-")) {
      files.push(a);
      continue;
    }
    const eq = a.indexOf("=");
    const given = eq > 0 ? a.slice(0, eq) : a;
    const name = given === "-o" ? "--output" : given;
    const kind = command.options[name];
    if (kind === undefined) throw new CliError(`unknown option ${given}`);
    if (options.has(name)) throw new CliError(`${name} is given twice`);
    if (kind === "switch") {
      if (eq > 0) throw new CliError(`${name} takes no value`);
      options.set(name, true);
      continue;
    }
    const value = eq > 0 ? a.slice(eq + 1) : args[++i];
    // `--output --pretty` lacks the value; `-` is stdout, and `-5` a number
    if (value === undefined || (eq < 0 && kind !== "number" && /^-./.test(value))) {
      throw new CliError(`missing value for ${name}`);
    }
    options.set(name, optionValue(name, kind, value));
  }
  const missing = command.files[files.length];
  if (missing !== undefined) throw new CliError(`missing ${missing} file`);
  const extra = files[command.files.length];
  if (extra !== undefined) throw new CliError(`unexpected argument ${extra}`);
  return { files, options };
}

function optionValue(name: string, kind: Exclude<Kind, "switch">, value: string): string | number {
  if (kind === "text") return value;
  if (typeof kind !== "string") {
    if (!kind.includes(value)) throw new CliError(`${name}: ${value} is not one of ${kind.join(", ")}`);
    return value;
  }
  const x = decimal(value);
  if (x === null) throw new CliError(`${name}: not a number: ${value}`);
  if (kind === "count" && !(/^\+?\d+$/.test(value) && Number.isSafeInteger(x))) {
    throw new CliError(`${name}: not a whole number: ${value}`);
  }
  return x;
}

/** A finite decimal number (`Number` also takes "", "0x10" and "Infinity"). */
function decimal(text: string): number | null {
  const x = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(text) ? Number(text) : NaN;
  return Number.isFinite(x) ? x : null;
}

/** The text of a file (or stdin), without a UTF-8 byte order mark. */
function readInput(path: string, io: Io): string {
  const name = path === "-" ? "stdin" : path;
  let bytes: Uint8Array;
  try {
    bytes = path === "-" ? io.stdin() : readFileSync(path);
  } catch (e) {
    throw new CliError(`${name}: ${errMsg(e)}`);
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new CliError(`${name}: not UTF-8 text`);
  }
}

function writeOutput(path: string, data: string, io: Io): void {
  if (path === "-") {
    io.stdout(data + "\n");
    return;
  }
  let file: number | undefined;
  try {
    file = openSync(path, "w");
    writeFileSync(file, data);
  } catch (e) {
    // the next program would take a part for the whole (a device or a pipe stays)
    if (file !== undefined && fstatSync(file).isFile()) {
      try {
        rmSync(realpathSync(path));
      } catch {
        // the message is that of the write
      }
    }
    throw new CliError(`${path}: ${errMsg(e)}`);
  } finally {
    if (file !== undefined) closeSync(file);
  }
}

/** The message of a caught value. */
function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * A problem's JSON text; malformed JSON is an invalid problem: the `parse` error that
 * `validate` reports for the text (with the message of the Rust CLI).
 */
function parseProblem(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new InvalidProblem(validate(text).errors);
  }
}

/**
 * Validates a parsed problem. `validate` reads a string as JSON text, so a document that
 * is a JSON string is passed as its text: it is then a `type` error, as in the Rust CLI.
 */
function validateValue(problem: unknown): ValidationReport {
  return validate(typeof problem === "string" ? JSON.stringify(problem) : problem);
}

/** File access relative to the problem file's directory (like the Rust CLI). */
function envFor(problemPath: string | null, clock: boolean): Env {
  const base = problemPath !== null && problemPath !== "-" ? dirname(problemPath) : null;
  const env: Env = {
    readFile(path: string): Uint8Array {
      const p = base !== null && !isAbsolute(path) ? resolve(base, path) : path;
      try {
        return new Uint8Array(readFileSync(p));
      } catch (e) {
        throw new CliError(`cannot read ${p}: ${errMsg(e)}`);
      }
    },
    hasMeasureCallback(): boolean {
      return false;
    },
  };
  if (clock) env.nowMs = () => performance.now();
  return env;
}

function printIssues(kind: string, issues: readonly Issue[], io: Io): void {
  for (const e of issues) io.stderr(`${kind.padEnd(7)} ${e.pointer || "/"} [${e.code}] ${e.message}\n`);
}

function printReport(r: ValidationReport, io: Io): void {
  printIssues("error", r.errors, io);
  printIssues("warning", r.warnings, io);
}

type Obj = Record<string, unknown>;

function typeName(v: unknown): string {
  if (v === null) return "null";
  if (Array.isArray(v)) return "array";
  return typeof v === "object" ? "object" : typeof v;
}

/**
 * Sets the field at `path` of the problem, creating missing sections; a section of another
 * type is an invalid problem (as in the Rust CLI).
 */
function setOption(problem: unknown, path: readonly string[], value: unknown): Issue | null {
  let cur = problem;
  let pointer = "";
  for (let k = 0; k < path.length; k++) {
    if (typeof cur !== "object" || cur === null || Array.isArray(cur)) {
      const message = `expected object, got ${typeName(cur)} (a command-line option sets a field in it)`;
      return { pointer: pointer || "/", code: "type", message };
    }
    const o = cur as Obj;
    const key = path[k]!;
    pointer += `/${key}`;
    if (k + 1 === path.length) o[key] = value;
    else if (!Object.prototype.hasOwnProperty.call(o, key) || o[key] === undefined) o[key] = {};
    cur = o[key];
  }
  return null;
}

/** The fields of the problem that the options of `place` set: path and value. */
function problemOptions(options: Parsed["options"]): [path: string[], value: unknown][] {
  const fields: [path: string[], value: unknown][] = [];
  const set = (option: string, path: string[], value = (v: string | number | true): unknown => v): void => {
    const given = options.get(option);
    if (given !== undefined) fields.push([path, value(given)]);
  };
  set("--time", ["solver", "time_budget_ms"]);
  set("--effort", ["solver", "effort"]);
  set("--degrade", ["degrade"], (steps) => String(steps).split(","));
  set("--omission", ["priority", "omission"]);
  set("--max-labels", ["priority", "budget", "max_labels"]);
  set("--preset", ["preset"]);
  set("--aggressiveness", ["placement", "aggressiveness"]);
  set("--font-size", ["defaults", "font", "size"]);
  const canvas = options.get("--canvas");
  if (canvas !== undefined) {
    const [width, height, ...rest] = String(canvas).split(/x/i).map((n) => decimal(n.trim()));
    if (width == null || height == null || rest.length > 0) throw new CliError("--canvas: expected WxH, e.g. 800x600");
    // the other canvas options (padding, region, background) stay
    fields.push([["canvas", "width"], width], [["canvas", "height"], height]);
  }
  const background = options.get("--background");
  if (background !== undefined) {
    // relative to the current directory, not the problem file's
    const file = resolve(String(background));
    if (extname(file).toLowerCase() === ".svg") fields.push([["obstacles", "svg"], { path: file }]);
    else fields.push([["obstacles", "raster"], { source: file }]);
  }
  set("--debug-svg", ["output", "debug_svg"], () => true);
  return fields;
}

/** Whether `result` is a result of `problem`: of this format version, with one placement per item, with its id, in order. */
function checkResult(problem: unknown, result: unknown): string | null {
  const version = (result as { version?: unknown } | null)?.version;
  if (version !== "1") return `its version must be "1", not ${JSON.stringify(version ?? null)}`;
  const placements = (result as { placements?: unknown } | null)?.placements;
  if (!Array.isArray(placements)) return 'it has no "placements" array';
  const items = (problem as { items?: unknown }).items;
  const list = Array.isArray(items) ? items : [];
  if (placements.length !== list.length) return `${placements.length} placements for ${list.length} items`;
  for (let k = 0; k < list.length; k++) {
    const own = (list[k] as { id?: unknown }).id;
    const itemId = typeof own === "string" ? own : String(k);
    const id = (placements[k] as { id?: unknown } | null)?.id;
    if (id !== itemId) return `placement ${k} is '${typeof id === "string" ? id : ""}', item ${k} is '${itemId}'`;
  }
  return null;
}

/** The `place` function of @label-anything/wasm (loaded by {@link loadWasmEngine}). */
type WasmPlace = (problem: unknown, options: Pick<Env, "readFile">) => unknown;
let wasmPlace: WasmPlace | null = null;

/** Loads @label-anything/wasm for `--engine wasm` (before {@link run}). */
export async function loadWasmEngine(): Promise<void> {
  // a variable specifier: the CLI builds and runs without the optional package
  const spec = "@label-anything/wasm";
  try {
    const m = (await import(spec)) as { place: WasmPlace };
    wasmPlace = m.place;
  } catch (e) {
    throw new CliError(`--engine wasm needs ${spec} (built): ${errMsg(e)}`);
  }
}

/** Whether the arguments ask for the WebAssembly engine. */
export function wantsWasm(args: readonly string[]): boolean {
  return args.some((a, i) => a === "--engine=wasm" || (a === "--engine" && args[i + 1] === "wasm"));
}

function cmdPlace({ files, options }: Parsed, io: Io): number {
  const path = files[0]!;
  const output = String(options.get("--output") ?? "-");
  const debugSvg = options.get("--debug-svg");
  if (output === "-" && debugSvg === "-") throw new CliError("only one of --output and --debug-svg can go to stdout");
  const fields = problemOptions(options);
  const problem = parseProblem(readInput(path, io));
  const errors = fields.map(([field, value]) => setOption(problem, field, value)).filter((e) => e !== null);
  if (errors.length > 0) throw new InvalidProblem(errors);
  const report = validateValue(problem);
  printReport(report, io);
  if (!report.valid) return 1;
  const noClock = options.has("--no-clock");
  const env = envFor(path, !noClock);
  let solve = (): Obj => placeValidated(env, problem, report) as unknown as Obj;
  if (options.get("--engine") === "wasm") {
    const place = wasmPlace;
    if (place === null) throw new CliError("--engine wasm: the WebAssembly engine is not loaded");
    if (noClock) throw new CliError("--no-clock is not available with --engine wasm");
    solve = () => place(problem, { readFile: env.readFile }) as Obj;
  }
  for (let k = Number(options.get("--warmup") ?? 0); k > 0; k--) solve();
  const result = solve();
  // warnings found while preparing (validation warnings are printed above)
  const seen = new Set(report.warnings.map((w) => `${w.pointer}\u0000${w.code}\u0000${w.message}`));
  const later = ((result.warnings as Issue[] | undefined) ?? []).filter((w) => !seen.has(`${w.pointer}\u0000${w.code}\u0000${w.message}`));
  printIssues("warning", later, io);
  if (debugSvg !== undefined) {
    if (typeof result.debug_svg === "string") writeOutput(String(debugSvg), result.debug_svg, io);
    result.debug_svg = null;
  }
  writeOutput(output, options.has("--pretty") ? JSON.stringify(result, null, 2) : JSON.stringify(result), io);
  return 0;
}

function cmdValidate({ files, options }: Parsed, io: Io): number {
  // the text itself: malformed JSON is a `parse` error of the report
  const report = validate(readInput(files[0]!, io));
  if (options.has("--json")) io.stdout(JSON.stringify(report, null, 2) + "\n");
  else {
    printReport(report, io);
    if (report.valid) io.stderr("valid\n");
  }
  return report.valid ? 0 : 1;
}

function cmdRender({ files, options }: Parsed, io: Io): number {
  const [problemPath, resultPath] = files as [string, string];
  const problem = parseProblem(readInput(problemPath, io));
  const report = validateValue(problem);
  if (!report.valid) {
    printReport(report, io);
    return 1;
  }
  const text = readInput(resultPath, io);
  let result: unknown;
  try {
    result = JSON.parse(text);
  } catch (e) {
    throw new InvalidInput(`${resultPath}: invalid JSON: ${errMsg(e)}`);
  }
  const mismatch = checkResult(problem, result);
  if (mismatch !== null) throw new InvalidInput(`${resultPath} is not a result of ${problemPath}: ${mismatch}`);
  // the solve's warnings: those of the validation, and what it found while preparing
  const { warnings } = result as Obj;
  if (Array.isArray(warnings)) printIssues("warning", warnings as Issue[], io);
  const output = String(options.get("--output") ?? "-");
  if (output.toLowerCase().endsWith(".png")) throw new CliError("PNG output is not available in this build; write .svg instead");
  const svg = renderDebugSvg(problem as never, result as never, envFor(problemPath, false));
  writeOutput(output, svg, io);
  return 0;
}

/** Run the CLI with arguments (without `node` and the script); returns the exit code. */
export function run(args: readonly string[], io: Io = processIo): number {
  try {
    const [cmd, ...rest] = args;
    if (cmd === undefined || cmd === "--help" || cmd === "-h" || cmd === "help") {
      io.stdout(USAGE + "\n");
      return cmd === undefined ? 2 : 0;
    }
    if (cmd === "--version" || cmd === "-V") {
      io.stdout(`label-anything-ts ${VERSION}\n`);
      return 0;
    }
    const command = COMMANDS.get(cmd);
    if (command === undefined) throw new CliError(`unknown command ${cmd}\n\n${USAGE}`);
    if (rest.includes("--help") || rest.includes("-h")) {
      io.stdout(USAGE + "\n");
      return 0;
    }
    return command.run(parseArgs(command, rest), io);
  } catch (e) {
    if (e instanceof InvalidProblem) {
      printIssues("error", e.issues, io);
      return 1;
    }
    if (e instanceof InvalidInput) {
      io.stderr(`label-anything-ts: ${e.message}\n`);
      return 1;
    }
    // (each engine has a `PlaceError` of its own)
    const known = e instanceof CliError || (e instanceof Error && e.name === "PlaceError");
    io.stderr(`label-anything-ts: ${known ? e.message : e instanceof Error ? (e.stack ?? e.message) : String(e)}\n`);
    return 2;
  }
}

/** Whether this module is the script node was started with (also through a bin symlink). */
function isMain(): boolean {
  const script = process.argv[1];
  if (script === undefined) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(script)).href;
  } catch {
    return false;
  }
}

if (isMain()) {
  process.stdout.on("error", (e: NodeJS.ErrnoException) => {
    // a reader that has gone, as `| head`, needs no message
    if (e.code !== "EPIPE") process.stderr.write(`label-anything-ts: stdout: ${e.message}\n`);
    process.exit(2);
  });
  // messages that cannot be written are no reason to fail
  process.stderr.on("error", () => {});
  const args = process.argv.slice(2);
  if (wantsWasm(args)) {
    try {
      await loadWasmEngine();
    } catch (e) {
      process.stderr.write(`label-anything-ts: ${errMsg(e)}\n`);
      process.exit(2);
    }
  }
  process.exitCode = run(args);
}
