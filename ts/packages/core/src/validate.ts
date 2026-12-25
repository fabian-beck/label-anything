/**
 * `validate(problem)`: structured errors with JSON pointers (ADR architecture/validation).
 *
 * Port of `rust/crates/la-core/src/validate.rs`. The syntax check interprets the embedded
 * `spec/schema/problem.v1.json` (the keywords of JSON Schema 2020-12 that the schema
 * uses), so the schema stays the single source of truth. Semantic checks (ids,
 * references, expressions, unknown classes, …) follow. Codes, pointers, messages and the
 * order of the issues are identical to Rust's (checked against the Rust reports in
 * `conformance/validate/reports/`).
 *
 * The input is a JSON value: `null`, booleans, numbers, strings, arrays and plain
 * objects. As with `JSON.stringify`, an object property whose value is `undefined` counts
 * as absent and an `undefined` array element as `null`. `"type": "integer"` accepts every
 * number without a fractional part, as in Rust (`f.fract() == 0.0`), so serde_json's
 * integer/float distinction (`1` vs `1.0`), which JavaScript cannot see, never matters.
 *
 * {@link validateStr} parses JSON text exactly like `serde_json::from_str` (see
 * {@link parseJson}), including its error messages and positions. The public `validate`
 * and `place` (`place.ts`) read JSON text with the engine's `JSON.parse` and use
 * `parseJson` only for the message of a text that it rejects ({@link parseIssue}), so that
 * a `parse` error reads exactly as in Rust.
 */
import { compareCodePoints } from "./expr/index.js";
import { attrNamesOf, checkExpr } from "./expr-check.js";
import { PRESETS, PROBLEM_SCHEMA } from "./generated/spec-data.js";
import { type JsonObject, asU64, errorMessage, fmtF64, get, isObject } from "./json.js";
import { cmpStr, maxf, minf } from "./math.js";

/** One validation error or warning. */
export class Issue {
  pointer: string;
  code: string;
  message: string;

  constructor(pointer: string, code: string, message: string) {
    this.pointer = pointer;
    this.code = code;
    this.message = message;
  }
}

/** Result of {@link validate}. */
export interface Report {
  valid: boolean;
  errors: Issue[];
  warnings: Issue[];
}

/** Reserved obstacle classes. */
export const RESERVED_CLASSES: readonly string[] = ["items", "labels", "leaders", "canvas_edge", "points", "ink", "text"];

const hasOwnProperty = Object.prototype.hasOwnProperty;

/** `v.pointer("/k1/k2")` for non-numeric tokens. */
function getPath(v: unknown, k1: string, k2: string): unknown {
  return get(get(v, k1), k2);
}

/** Escape one JSON-pointer reference token (RFC 6901). */
export function ptrToken(s: string): string {
  if (s.indexOf("~") < 0 && s.indexOf("/") < 0) return s;
  return s.replace(/~/g, "~0").replace(/\//g, "~1");
}

/** Append a token to a pointer. */
export function ptrJoin(base: string, token: string): string {
  return base + "/" + ptrToken(token);
}

/** Validate a problem given as JSON text. */
export function validateStr(text: string): Report {
  let v: unknown;
  try {
    v = parseJson(text);
  } catch (e) {
    if (!(e instanceof JsonError)) throw e;
    return { valid: false, errors: [new Issue("", "parse", `invalid JSON: ${e.message}`)], warnings: [] };
  }
  return validate(v);
}

/**
 * The `parse` issue of a text that `JSON.parse` rejected with the error `e`. Its message is
 * serde_json's (from {@link parseJson}), as in Rust: `invalid JSON: EOF while parsing a list
 * at line 1 column 11`. Should `parseJson` accept the text, it is the engine's own message.
 */
export function parseIssue(text: string, e: unknown): Issue {
  let message = errorMessage(e);
  try {
    parseJson(text);
  } catch (pe) {
    if (pe instanceof JsonError) message = pe.message;
  }
  return new Issue("", "parse", `invalid JSON: ${message}`);
}

/** Validate a problem value. */
export function validate(problem: unknown): Report {
  const found = new Issues();
  schemaInterp().check(PROBLEM_SCHEMA, problem, ROOT, false, false, new Sink(found));
  const warnings = new Issues();
  if (!found.full()) semantic(problem, found, warnings);
  const errors = found.listed("errors");
  return { valid: errors.length === 0, errors, warnings: warnings.listed("warnings") };
}

/** The most errors, and the most warnings, that a report lists (ADR architecture/validation). */
const MAX_ISSUES = 1000;

/** The issues found so far, at most one more than a report lists. */
class Issues {
  readonly list: Issue[] = [];

  push(issue: Issue): void {
    if (!this.full()) this.list.push(issue);
  }

  /** Whether there are more issues than a report lists. */
  full(): boolean {
    return this.list.length > MAX_ISSUES;
  }

  /**
   * In the order of a report, one for each pointer and code; a last one says when there are
   * more.
   */
  listed(what: string): Issue[] {
    const issues = this.list.slice(0, MAX_ISSUES).sort(cmpIssue);
    dedupIssues(issues);
    if (this.full()) {
      issues.push(new Issue("", "limit", `there are more ${what}: a report lists the first ${MAX_ISSUES}`));
    }
    return issues;
  }
}

/** The derived `Ord` of Rust's `Issue`: pointer, code, message, by code points. */
function cmpIssue(a: Issue, b: Issue): number {
  return (
    compareCodePoints(a.pointer, b.pointer) ||
    compareCodePoints(a.code, b.code) ||
    compareCodePoints(a.message, b.message)
  );
}

/** `dedup_by(|a, b| a.pointer == b.pointer && a.code == b.code)`: keeps the first of a run. */
function dedupIssues(v: Issue[]): void {
  let w = 0;
  for (let r = 0; r < v.length; r++) {
    const e = v[r]!;
    if (w > 0) {
      const last = v[w - 1]!;
      if (last.pointer === e.pointer && last.code === e.code) continue;
    }
    v[w++] = e;
  }
  v.length = w;
}

// ---------------------------------------------------------------------------------------
// Schema interpreter
// ---------------------------------------------------------------------------------------

let INTERP: Interp | null = null;

function schemaInterp(): Interp {
  if (INTERP === null) INTERP = new Interp(PROBLEM_SCHEMA);
  return INTERP;
}

/**
 * A lazily materialized JSON pointer (built only when an error is reported): the root
 * (`up === null`, `tok` is the root pointer), an object key (string) or an array index.
 */
interface Path {
  readonly up: Path | null;
  readonly tok: string | number;
}

const ROOT: Path = { up: null, tok: "" };

function keyPath(up: Path, k: string): Path {
  return { up, tok: k };
}

function idxPath(up: Path, i: number): Path {
  return { up, tok: i };
}

function render(path: Path): string {
  const segs: string[] = [];
  let cur = path;
  while (cur.up !== null) {
    segs.push(typeof cur.tok === "number" ? String(cur.tok) : ptrToken(cur.tok));
    cur = cur.up;
  }
  let out = String(cur.tok);
  for (let i = segs.length - 1; i >= 0; i--) out += "/" + segs[i]!;
  return out;
}

/**
 * The known property `k` was most likely meant as: equal up to ASCII case, `_` and `-`,
 * else within an edit distance of a third of its length; ties go to the alphabetically
 * first. Else the only one of which `k` is the first letter, or which is that of `k` (`w`
 * for `width`).
 */
function suggest(k: string, known: readonly string[]): string | null {
  const norm = (s: string): string[] => Array.from(s.replace(/[_-]/g, "").replace(/[A-Z]/g, (c) => c.toLowerCase()));
  const a = norm(k);
  const limit = Math.trunc(a.length / 3);
  let best: [number, string] | null = null;
  for (const cand of known) {
    const b = norm(cand);
    if (Math.abs(a.length - b.length) > limit) continue;
    const d = editDistance(a, b);
    if (d <= limit && (best === null || d < best[0] || (d === best[0] && cand < best[1]))) best = [d, cand];
  }
  if (best !== null) return best[1];
  const initials = known.filter((s) => {
    const b = norm(s);
    return Math.min(a.length, b.length) === 1 && a[0] === b[0];
  });
  return initials.length === 1 ? initials[0]! : null;
}

/**
 * Edit distance of two code point sequences: insertions, deletions, substitutions and
 * swaps of two neighbours (`widht`) cost 1 (optimal string alignment).
 */
function editDistance(a: readonly string[], b: readonly string[]): number {
  const w = b.length + 1;
  const d: number[] = new Array<number>((a.length + 1) * w).fill(0);
  for (let j = 0; j < w; j++) d[j] = j;
  for (let i = 1; i <= a.length; i++) {
    d[i * w] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] !== b[j - 1] ? 1 : 0;
      let v = Math.min(d[(i - 1) * w + j - 1]! + cost, d[(i - 1) * w + j]! + 1, d[i * w + j - 1]! + 1);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, d[(i - 2) * w + j - 2]! + 1);
      d[i * w + j] = v;
    }
  }
  return d[a.length * w + b.length]!;
}

function typeName(v: unknown): string {
  switch (typeof v) {
    case "boolean":
      return "boolean";
    case "number":
      // NaN and ±Infinity are no JSON numbers (JSON.stringify writes null)
      return Number.isFinite(v) ? "number" : String(v);
    case "string":
      return "string";
    case "object":
      return v === null ? "null" : Array.isArray(v) ? "array" : "object";
    default:
      return "null";
  }
}

function typeIs(t: string, v: unknown): boolean {
  switch (t) {
    case "integer":
      // `v.as_f64().map(|f| f.fract() == 0.0)`: also true for serde_json floats like 1.0
      return typeof v === "number" && Number.isInteger(v);
    case "number":
      return typeof v === "number" && Number.isFinite(v);
    default:
      return typeName(v) === t;
  }
}

/**
 * JSON equality with numbers compared as f64 (`json_eq`). Iterative, so deeply nested
 * data cannot overflow the stack.
 */
function jsonEq(a0: unknown, b0: unknown): boolean {
  if (typeof a0 === "string") return a0 === b0;
  const stack: unknown[] = [a0, b0];
  while (stack.length > 0) {
    const b = stack.pop();
    const a = stack.pop();
    if (typeof a === "number" && typeof b === "number") {
      if (a !== b) return false;
    } else if (Array.isArray(a)) {
      if (!Array.isArray(b) || a.length !== b.length) return false;
      for (let i = a.length - 1; i >= 0; i--) stack.push(a[i], b[i]);
    } else if (isObject(a)) {
      if (!isObject(b)) return false;
      let n = 0;
      for (const k of Object.keys(a)) {
        const x = a[k];
        if (x === undefined) continue;
        n++;
        const y = hasOwnProperty.call(b, k) ? b[k] : undefined;
        if (y === undefined) return false;
        stack.push(x, y);
      }
      let m = 0;
      for (const k of Object.keys(b)) if (b[k] !== undefined) m++;
      if (n !== m) return false;
    } else if ((a === undefined ? null : a) !== (b === undefined ? null : b)) {
      return false;
    }
  }
  return true;
}

/** `Value::to_string()` of the value, cut to 57 code points + "…" if longer than 60 bytes. */
function short(v: unknown): string {
  // Called with strings (the user's value) and with the schema's `const` and `enum`
  // values, which are all strings: `JSON.stringify` escapes strings exactly like
  // serde_json (`\"`, `\\`, `\b \f \n \r \t`, other control characters as `\u00xx`).
  const s = JSON.stringify(v === undefined ? null : v) ?? "null";
  if (utf8Length(s) <= 60) return s;
  let end = 0;
  for (let n = 0; n < 57 && end < s.length; n++) {
    const c = s.charCodeAt(end);
    end += c >= 0xd800 && c < 0xdc00 && end + 1 < s.length && isLowSurrogate(s.charCodeAt(end + 1)) ? 2 : 1;
  }
  return s.slice(0, end) + "…";
}

function isLowSurrogate(c: number): boolean {
  return c >= 0xdc00 && c < 0xe000;
}

/** Length of `s` in UTF-8 bytes (Rust `str::len`). */
function utf8Length(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c < 0xdc00 && i + 1 < s.length && isLowSurrogate(s.charCodeAt(i + 1))) {
      n += 4;
      i++;
    } else n += 3;
  }
  return n;
}

/** `s.chars().count() < m` without counting more than needed. */
function fewerCodePoints(s: string, m: number): boolean {
  if (s.length < m) return true;
  if (s.length >= 2 * m) return false;
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c < 0xdc00 && i + 1 < s.length && isLowSurrogate(s.charCodeAt(i + 1))) i++;
    if (++n >= m) return false;
  }
  return true;
}

const QUICK_FAIL = new Issue("", "", "");

/** Where errors go: collected with pointers, or just "did anything fail" (fail fast). */
class Sink {
  /** The collected issues (`Sink::Collect`), or `null` for `Sink::Quick`. */
  readonly out: Issues | null;
  private quickFailed = false;

  constructor(out: Issues | null) {
    this.out = out;
  }

  /**
   * An error with the message `msg(...args)`. (What a message needs is passed, not captured:
   * for variables that a closure captures, `check` would allocate on every call.)
   */
  err<A extends unknown[]>(ptr: Path, code: string, msg: (...args: A) => string, ...args: A): void {
    if (this.out !== null) this.out.push(new Issue(render(ptr), code, msg(...args)));
    else this.quickFailed = true;
  }

  push(issue: Issue): void {
    if (this.out !== null) this.out.push(issue);
    else this.quickFailed = true;
  }

  /** Whether further errors make no difference. */
  done(): boolean {
    return this.out !== null ? this.out.full() : this.quickFailed;
  }
}

/** The result of `check` when no property names are collected (never written to). */
const EMPTY: string[] = Object.freeze([]) as unknown as string[];

function extend(into: string[], from: readonly string[]): void {
  for (let i = 0; i < from.length; i++) into.push(from[i]!);
}

/** The number `v` (null: none is given). */
function numberOf(v: unknown): number | null {
  return typeof v === "number" ? v : null;
}

/** The list `v` (null: none is given). */
function listOf(v: unknown): readonly unknown[] | null {
  return Array.isArray(v) ? v : null;
}

/** The strings of the list `v`. */
function strings(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}

/**
 * The keywords of a schema object, read once: all items of a problem are checked against the
 * same few schemas. Schemas in it stay as they are (`undefined`: none is given).
 */
class Kw {
  /** The schema in `$defs` that `$ref` leads to, and whether it is one of the lengths. */
  readonly ref: unknown;
  readonly length: boolean;
  readonly type: unknown;
  readonly hasConst: boolean;
  readonly const: unknown;
  readonly enum: readonly unknown[] | null;
  readonly minimum: number | null;
  readonly maximum: number | null;
  readonly exclusiveMinimum: number | null;
  readonly exclusiveMaximum: number | null;
  readonly minLength: number | null;
  readonly pattern: string | null;
  /** `pattern` once a string was matched (null: it is no pattern). */
  regex: RegExp | null | undefined = undefined;
  readonly minItems: number | null;
  readonly maxItems: number | null;
  readonly prefixItems: readonly unknown[] | null;
  readonly items: unknown;
  /** `items` is `#/$defs/point`. */
  readonly points: boolean;
  readonly uniqueItems: boolean;
  readonly required: readonly string[];
  readonly properties: ReadonlyMap<string, unknown>;
  readonly additionalProperties: unknown;
  readonly propertyNames: unknown;
  readonly dependentRequired: readonly (readonly [string, readonly string[]])[];
  readonly allOf: readonly unknown[] | null;
  readonly anyOf: readonly unknown[] | null;
  readonly oneOf: readonly unknown[] | null;
  readonly unevaluatedProperties: unknown;

  constructor(o: JsonObject, defs: unknown) {
    const r = o["$ref"];
    const name = typeof r === "string" && r.startsWith("#/$defs/") ? r.slice("#/$defs/".length) : null;
    this.ref = name !== null ? get(defs, name) : undefined;
    this.length = name === "length" || name === "nonNegLength";
    this.type = o["type"];
    this.hasConst = hasOwnProperty.call(o, "const");
    this.const = o["const"];
    this.enum = listOf(o["enum"]);
    this.minimum = numberOf(o["minimum"]);
    this.maximum = numberOf(o["maximum"]);
    this.exclusiveMinimum = numberOf(o["exclusiveMinimum"]);
    this.exclusiveMaximum = numberOf(o["exclusiveMaximum"]);
    this.minLength = asU64(o["minLength"]);
    const p = o["pattern"];
    this.pattern = typeof p === "string" ? p : null;
    this.minItems = asU64(o["minItems"]);
    this.maxItems = asU64(o["maxItems"]);
    this.prefixItems = listOf(o["prefixItems"]);
    this.items = o["items"];
    this.points = get(o["items"], "$ref") === "#/$defs/point";
    this.uniqueItems = o["uniqueItems"] === true;
    this.required = strings(o["required"]);
    const of = o["properties"];
    this.properties = new Map(isObject(of) ? Object.entries(of) : []);
    this.additionalProperties = o["additionalProperties"];
    this.propertyNames = o["propertyNames"];
    const dr = o["dependentRequired"];
    this.dependentRequired = isObject(dr) ? Object.keys(dr).map((k) => [k, strings(dr[k])] as const) : [];
    this.allOf = listOf(o["allOf"]);
    this.anyOf = listOf(o["anyOf"]);
    this.oneOf = listOf(o["oneOf"]);
    this.unevaluatedProperties = o["unevaluatedProperties"];
  }

  /** Whether `s` matches `pattern`. */
  matches(pattern: string, s: string): boolean {
    if (this.regex === undefined) {
      try {
        this.regex = new RegExp(pattern, "u");
      } catch {
        this.regex = null;
      }
    }
    return this.regex === null || this.regex.test(s);
  }
}

class Interp {
  /** The schemas in `$defs`, which every `$ref` leads to. */
  private readonly defs: unknown;
  /** The keywords of the schemas used so far. */
  private readonly read = new Map<unknown, Kw>();

  constructor(root: unknown) {
    this.defs = get(root, "$defs");
  }

  /** The keywords of the schema `s`. */
  private keywords(s: JsonObject): Kw {
    let k = this.read.get(s);
    if (k === undefined) {
      k = new Kw(s, this.defs);
      this.read.set(s, k);
    }
    return k;
  }

  /** Fail-fast validity of `v` against `s` (no error objects). */
  valid(s: unknown, v: unknown, unit: boolean): boolean {
    const q = new Sink(null);
    this.check(s, v, ROOT, unit, false, q);
    return !q.done();
  }

  /** Property names evaluated by `s` at `v` (for `unevaluatedProperties`); `v` is valid. */
  evaluatedOf(s: unknown, v: unknown, unit: boolean): readonly string[] {
    return this.check(s, v, ROOT, unit, true, new Sink(new Issues()));
  }

  /**
   * Check `v` against schema `s`. When `collect` is set, returns the property names
   * evaluated at this location (for `unevaluatedProperties`). In quick mode returns as
   * soon as anything fails.
   */
  check(s: unknown, v: unknown, ptr: Path, unit: boolean, collect: boolean, sink: Sink): readonly string[] {
    if (s === true) return EMPTY;
    if (s === false) {
      sink.err(ptr, "invalid_value", () => "value not allowed here");
      return EMPTY;
    }
    if (!isObject(s)) return EMPTY;
    const k = this.keywords(s);
    const need = collect || k.unevaluatedProperties !== undefined;
    // only written when `need` is set
    const evaluated: string[] = need ? [] : EMPTY;
    if (k.ref !== undefined) {
      const ev = this.check(k.ref, v, ptr, unit || k.length, need, sink);
      if (sink.done()) return evaluated;
      if (need) extend(evaluated, ev);
    }
    const t = k.type;
    if (t !== undefined) {
      let ok = true;
      if (typeof t === "string") {
        ok = typeIs(t, v);
      } else if (Array.isArray(t)) {
        ok = false;
        for (const x of t) {
          if (typeof x === "string" && typeIs(x, v)) {
            ok = true;
            break;
          }
        }
      }
      if (!ok) {
        sink.err(ptr, "type", wrongType, t, v);
        return evaluated;
      }
    }
    if (k.hasConst && !jsonEq(k.const, v)) {
      sink.err(ptr, "const", (c) => `must be ${short(c)}`, k.const);
      if (sink.done()) return evaluated;
    }
    const e = k.enum;
    if (e !== null) {
      let found = false;
      for (const x of e) {
        if (jsonEq(x, v)) {
          found = true;
          break;
        }
      }
      if (!found) {
        sink.err(ptr, "enum", notInEnum, e, v);
        if (sink.done()) return evaluated;
      }
    }
    if (typeof v === "number") {
      const x = v;
      const min = k.minimum;
      if (min !== null && x < min) sink.err(ptr, "range", (m) => `must be >= ${fmtF64(m)}`, min);
      const max = k.maximum;
      if (max !== null && x > max) sink.err(ptr, "range", (m) => `must be <= ${fmtF64(m)}`, max);
      const xmin = k.exclusiveMinimum;
      if (xmin !== null && x <= xmin) sink.err(ptr, "range", (m) => `must be > ${fmtF64(m)}`, xmin);
      const xmax = k.exclusiveMaximum;
      if (xmax !== null && x >= xmax) sink.err(ptr, "range", (m) => `must be < ${fmtF64(m)}`, xmax);
    } else if (typeof v === "string") {
      const st = v;
      const m = k.minLength;
      if (m !== null && fewerCodePoints(st, m)) sink.err(ptr, "length", (m) => `must have at least ${m} characters`, m);
      const p = k.pattern;
      if (p !== null && !k.matches(p, st)) {
        if (unit) sink.err(ptr, "unit", (v) => `invalid length ${short(v)}: use a number (px) or <number>px|pt|em`, v);
        else sink.err(ptr, "pattern", (v, p) => `${short(v)} does not match ${p}`, v, p);
      }
    } else if (Array.isArray(v)) {
      const a = v;
      const minItems = k.minItems;
      if (minItems !== null && a.length < minItems) {
        sink.err(ptr, "length", (m) => `must have at least ${m} items`, minItems);
      }
      const maxItems = k.maxItems;
      if (maxItems !== null && a.length > maxItems) {
        sink.err(ptr, "length", (m) => `must have at most ${m} items`, maxItems);
      }
      if (sink.done()) return evaluated;
      let start = 0;
      const pre = k.prefixItems;
      if (pre !== null) {
        for (let i = 0; i < pre.length; i++) {
          if (i < a.length) {
            this.check(pre[i], a[i], idxPath(ptr, i), unit, false, sink);
            if (sink.done()) return evaluated;
          }
        }
        start = pre.length;
      }
      const is = k.items;
      if (is !== undefined) {
        for (let i = start; i < a.length; i++) {
          const item = a[i];
          // fast path for the common `[x, y]` point arrays
          if (
            k.points &&
            Array.isArray(item) &&
            item.length === 2 &&
            typeof item[0] === "number" &&
            typeof item[1] === "number"
          ) {
            continue;
          }
          this.check(is, item, idxPath(ptr, i), unit, false, sink);
          if (sink.done()) return evaluated;
        }
      }
      // (all of these lists are lists of names)
      if (k.uniqueItems) {
        const seen = new Set<string>();
        for (let i = 0; i < a.length; i++) {
          const name = a[i];
          if (typeof name !== "string") continue;
          if (seen.has(name)) {
            sink.err(idxPath(ptr, i), "unique", () => "duplicate entry");
            break;
          }
          seen.add(name);
        }
      }
    } else if (isObject(v)) {
      const m = v;
      for (const rq of k.required) {
        if (get(m, rq) !== undefined) continue;
        sink.err(keyPath(ptr, rq), "required", (r) => `missing required property '${r}'`, rq);
      }
      if (sink.done()) return evaluated;
      const keys = Object.keys(m);
      // the properties the schema names, then the others
      const props = k.properties;
      let others = false;
      for (const key of keys) {
        const val = m[key];
        if (val === undefined) continue;
        const ps = props.get(key);
        if (ps === undefined) {
          others = true;
          continue;
        }
        this.check(ps, val, keyPath(ptr, key), false, false, sink);
        if (sink.done()) return evaluated;
        if (need) evaluated.push(key);
      }
      const ap = k.additionalProperties;
      if (others && ap !== undefined) {
        for (const key of keys) {
          const val = m[key];
          if (val === undefined || props.has(key)) continue;
          if (ap === false) {
            sink.err(keyPath(ptr, key), "unknown_property", unknownProperty, key, props.keys());
          } else {
            this.check(ap, val, keyPath(ptr, key), false, false, sink);
          }
          if (sink.done()) return evaluated;
          if (need) evaluated.push(key);
        }
      }
      const pn = k.propertyNames;
      if (pn !== undefined) {
        for (const key of keys) {
          if (m[key] === undefined) continue;
          this.check(pn, key, keyPath(ptr, key), false, false, sink);
          if (sink.done()) return evaluated;
        }
      }
      for (const [key, deps] of k.dependentRequired) {
        if (get(m, key) === undefined) continue;
        for (const d of deps) {
          if (get(m, d) === undefined) {
            sink.err(keyPath(ptr, d), "required", (d, key) => `'${d}' is required when '${key}' is given`, d, key);
          }
        }
      }
    }
    if (sink.done()) return evaluated;
    const all = k.allOf;
    if (all !== null) {
      for (const sub of all) {
        const ev = this.check(sub, v, ptr, unit, need, sink);
        if (sink.done()) return evaluated;
        if (need) extend(evaluated, ev);
      }
    }
    const any = k.anyOf;
    if (any !== null) {
      let valid = false;
      // (what a further valid alternative evaluates counts too)
      for (let i = 0; i < any.length && (need || !valid); i++) {
        if (!this.valid(any[i], v, unit)) continue;
        valid = true;
        if (need) extend(evaluated, this.evaluatedOf(any[i], v, unit));
      }
      if (!valid) {
        if (sink.out === null) {
          sink.push(QUICK_FAIL);
          return evaluated;
        }
        if (requiredOnly(any)) {
          const first = get(any[0], "required");
          const name = Array.isArray(first) && typeof first[0] === "string" ? first[0] : "";
          sink.push(new Issue(ptrJoin(render(ptr), name), "required", `one of ${requiredNames(any)} is required`));
        } else {
          const names = this.pushBest(any, v, ptr, unit, need, sink);
          if (need) extend(evaluated, names);
        }
      }
    }
    const one = k.oneOf;
    if (one !== null) {
      let valid = 0;
      let at = 0;
      for (let i = 0; i < one.length && valid < 2; i++) {
        if (!this.valid(one[i], v, unit)) continue;
        valid += 1;
        at = i;
      }
      if (valid === 1) {
        if (need) extend(evaluated, this.evaluatedOf(one[at], v, unit));
      } else if (valid === 0) {
        if (sink.out === null) {
          sink.push(QUICK_FAIL);
          return evaluated;
        }
        if (requiredOnly(one)) {
          sink.push(new Issue(render(ptr), "exclusive", `exactly one of ${requiredNames(one)} is required`));
        } else {
          const names = this.pushBest(one, v, ptr, unit, need, sink);
          if (need) extend(evaluated, names);
        }
      } else {
        sink.err(ptr, "exclusive", notExclusive, one);
        if (sink.done()) return evaluated;
      }
    }
    const up = k.unevaluatedProperties;
    if (up !== undefined && isObject(v)) {
      for (const key of Object.keys(v)) {
        const val = v[key];
        if (val === undefined || evaluated.includes(key)) continue;
        if (up === false) {
          sink.err(keyPath(ptr, key), "unknown_property", (key) => unknownProperty(key, this.names(s, v)), key);
        } else {
          this.check(up, val, keyPath(ptr, key), false, false, sink);
        }
        if (sink.done()) return evaluated;
        evaluated.push(key);
      }
    }
    return evaluated;
  }

  /**
   * Reports the errors of the most plausible of the alternatives `alts`, all of which failed;
   * returns the property names it evaluates (`need`), or all when none is meant.
   */
  private pushBest(alts: readonly unknown[], v: unknown, ptr: Path, unit: boolean, need: boolean, sink: Sink): readonly string[] {
    const names: (readonly string[])[] = [];
    const results = alts.map((s) => {
      const errs = new Issues();
      names.push(this.check(s, v, ptr, unit, need, new Sink(errs)));
      return errs.list;
    });
    const [best, errors] = bestAlternative(results, v, render(ptr));
    for (const issue of errors) sink.push(issue);
    if (best >= 0) return names[best]!;
    return isObject(v) ? Object.keys(v) : EMPTY;
  }

  /**
   * The properties that `s` knows for the object `v`: of its alternatives, those of the one
   * with the `type` or `shape` of `v`.
   */
  private names(s: unknown, v: JsonObject): string[] {
    if (!isObject(s)) return [];
    const k = this.keywords(s);
    for (const [name, p] of k.properties) {
      const tag = get(p, "const");
      if (tag !== undefined && tag !== v[name]) return [];
    }
    const names = [...k.properties.keys()];
    if (k.ref !== undefined) names.push(...this.names(k.ref, v));
    for (const sub of [...(k.allOf ?? []), ...(k.oneOf ?? [])]) names.push(...this.names(sub, v));
    return names;
  }
}

/** The message for a value `v` that is not of type `t` (one or a list). */
function wrongType(t: unknown, v: unknown): string {
  const want = typeof t === "string" ? t : strings(t).join(" or ");
  return `expected ${want}, got ${typeName(v)}`;
}

/** The message for a value `v` outside the enum `e`. */
function notInEnum(e: readonly unknown[], v: unknown): string {
  const list = e.map((x) => short(x)).join(", ");
  const near = typeof v === "string" ? suggest(v, strings(e)) : null;
  return near !== null ? `must be one of ${list} (did you mean "${near}"?)` : `must be one of ${list}`;
}

/** The values that an error of the code `const` or `enum` asks for. */
function wanted(e: Issue): unknown[] {
  const list = e.message.replace(/^must be (one of )?/, "").replace(/ \(did you mean.*$/, "");
  return JSON.parse(`[${list}]`) as unknown[];
}

/** The message for a property `k` that is none of the `known` ones. */
function unknownProperty(k: string, known: Iterable<string>): string {
  const s = suggest(k, [...known]);
  return s !== null ? `unknown property '${k}' (did you mean '${s}'?)` : `unknown property '${k}'`;
}

/** The message for a value that several of the alternatives `one` accept. */
function notExclusive(one: readonly unknown[]): string {
  if (!requiredOnly(one)) return "value matches more than one alternative";
  return `only one of ${requiredNames(one)} may be given`;
}

function requiredOnly(alts: readonly unknown[]): boolean {
  return alts.every((a) => isObject(a) && Object.keys(a).length === 1 && hasOwnProperty.call(a, "required"));
}

function requiredNames(alts: readonly unknown[]): string {
  return alts.map((a) => strings(get(a, "required")).join("+")).join(" | ");
}

/**
 * The most plausible of the failed alternatives for the value `v` (-1: none is meant), and
 * its errors: no type error at the location, the `type` or `shape` of `v`, then the fewest
 * errors; ties → first. None is meant when `v` has the `type` or `shape` of none: then that
 * is the error, and what may stand for it.
 */
function bestAlternative(results: Issue[][], v: unknown, ptr: string): [number, Issue[]] {
  const tags = ["type", "shape"].map((tag) => [tag, ptrJoin(ptr, tag)] as const);
  const isTag = (e: Issue): boolean => tags.some(([, at]) => at === e.pointer) && ["const", "enum", "required"].includes(e.code);
  for (const [tag, at] of tags) {
    const errs = results.map((errs) => errs.find((e) => isTag(e) && e.pointer === at));
    if (!errs.every((e) => e !== undefined)) continue;
    const value = get(v, tag);
    if (value !== undefined) {
      const all = errs.filter((e) => e.code !== "required").flatMap(wanted);
      return [-1, [new Issue(at, "enum", notInEnum(all, value))]];
    }
    const meant = Object.keys(v as JsonObject).filter((k) => suggest(k, [tag]) !== null || (tag === "shape" && k === "type"));
    const out = [errs[0]!];
    if (meant.length > 0) {
      const k = meant.reduce((a, b) => (b < a ? b : a));
      out.push(new Issue(ptrJoin(ptr, k), "unknown_property", `unknown property '${k}' (did you mean '${tag}'?)`));
    }
    return [-1, out];
  }
  let best = -1;
  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  // the types of the alternatives that failed on the value's type alone
  const otherTypes: string[] = [];
  for (const errs of results) {
    const e = errs.length === 1 ? errs[0]! : null;
    if (e === null || e.pointer !== ptr || e.code !== "type" || !e.message.startsWith("expected ")) continue;
    const at = e.message.indexOf(", got ");
    if (at >= 0) otherTypes.push(e.message.slice("expected ".length, at));
  }
  // (a list or an object is of another type than every value of an enum)
  const composite = typeof v === "object" && v !== null;
  for (let i = 0; i < results.length; i++) {
    const errs = results[i]!;
    const rootType = errs.some((e) => e.pointer === ptr && (e.code === "type" || (composite && (e.code === "enum" || e.code === "const")))) ? 1 : 0;
    const tag = errs.some(isTag) ? 1 : 0;
    const n = errs.length;
    if (best < 0 || rootType < b0 || (rootType === b0 && (tag < b1 || (tag === b1 && n < b2)))) {
      best = i;
      b0 = rootType;
      b1 = tag;
      b2 = n;
    }
  }
  const out = results[best] ?? [];
  // a value outside an enum, where other alternatives take other types: name them too
  // (`must be one of "hard", "ignore", or a number`)
  if (out.length === 1 && out[0]!.pointer === ptr && out[0]!.code === "enum") {
    const e = out[0]!;
    for (const t of otherTypes) {
      const at = e.message.indexOf(" (did you mean");
      e.message =
        at >= 0 ? `${e.message.slice(0, at)}, or ${withArticle(t)}${e.message.slice(at)}` : `${e.message}, or ${withArticle(t)}`;
    }
  }
  return [best, out];
}

/** `a number`, `an integer`, `null`. */
function withArticle(t: string): string {
  if (t === "null") return t;
  return /^[aeiou]/.test(t) ? `an ${t}` : `a ${t}`;
}

// ---------------------------------------------------------------------------------------
// Semantic checks
// ---------------------------------------------------------------------------------------

/** The longest text of a label, in code points (spec §5.1). */
const MAX_TEXT_LENGTH = 10_000;

function semantic(p: unknown, errors: Issues, warnings: Issues): void {
  if (!isObject(p)) return;
  const root = p;
  const itemsValue = get(root, "items");
  const items = Array.isArray(itemsValue) ? itemsValue : null;
  // ids
  const ids = new Map<string, number>();
  if (items !== null) {
    for (let i = 0; i < items.length; i++) {
      const v = get(items[i], "id");
      const id = typeof v === "string" ? v : String(i);
      const first = ids.get(id);
      if (first !== undefined) {
        const ptr = typeof v === "string" ? `/items/${i}/id` : `/items/${i}`;
        errors.push(new Issue(ptr, "duplicate_id", `id '${id}' is already used by item ${first}`));
      } else {
        ids.set(id, i);
      }
    }
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      const kw = get(it, "keep_with");
      if (Array.isArray(kw)) {
        for (let j = 0; j < kw.length; j++) {
          const r = kw[j];
          if (typeof r === "string" && !ids.has(r)) {
            errors.push(new Issue(`/items/${i}/keep_with/${j}`, "unknown_ref", `unknown item id '${r}'`));
          }
        }
      }
      const label = get(it, "label");
      checkLabel(label, errors, (i) => `/items/${i}/label`, i, 0);
      const parts = get(label, "parts");
      if (Array.isArray(parts)) {
        for (let j = 0; j < parts.length; j++) checkLabel(parts[j], errors, (i, j) => `/items/${i}/label/parts/${j}`, i, j);
      }
      // area anchors must have a non-degenerate polygon
      if (getPath(it, "anchor", "type") === "area") {
        const poly = getPath(it, "anchor", "polygon");
        if (Array.isArray(poly)) {
          const xs: number[] = [];
          const ys: number[] = [];
          for (const q of poly) {
            if (Array.isArray(q) && typeof q[0] === "number" && typeof q[1] === "number") {
              xs.push(q[0]);
              ys.push(q[1]);
            }
          }
          if (xs.length >= 3 && isFlat(xs, ys)) {
            errors.push(new Issue(`/items/${i}/anchor/polygon`, "invalid_value", "area polygon has zero area"));
          }
        }
      }
      // line anchors must have a length
      if (getPath(it, "anchor", "type") === "line") {
        const line = getPath(it, "anchor", "points");
        if (Array.isArray(line)) {
          let n = 0;
          let same = true;
          let x0 = 0;
          let y0 = 0;
          for (const q of line) {
            if (Array.isArray(q) && typeof q[0] === "number" && typeof q[1] === "number") {
              if (n === 0) {
                x0 = q[0];
                y0 = q[1];
              } else if (q[0] !== x0 || q[1] !== y0) same = false;
              n++;
            }
          }
          if (n >= 2 && n === line.length && same) {
            errors.push(new Issue(`/items/${i}/anchor/points`, "invalid_value", "line has zero length"));
          }
        }
      }
    }
  }
  ignoredInParts(items ?? [], warnings);
  // expressions
  const checkExprAt = (ptr: string, v: unknown): void => {
    if (typeof v === "string") {
      const e = checkExpr(v);
      if (e !== null) errors.push(new Issue(ptr, e.code, e.message));
    }
  };
  const pr = get(root, "priority");
  if (pr !== undefined) {
    const tiers = get(pr, "tiers");
    if (Array.isArray(tiers)) {
      for (let i = 0; i < tiers.length; i++) checkExprAt(`/priority/tiers/${i}/where`, get(tiers[i], "where"));
    }
    const terms = get(pr, "terms");
    if (Array.isArray(terms)) {
      for (let i = 0; i < terms.length; i++) checkExprAt(`/priority/terms/${i}/expr`, get(terms[i], "expr"));
    }
    checkExprAt("/priority/coverage/by", getPath(pr, "coverage", "by"));
  }
  // y_axis "up" needs a canvas height (explicit or from a background)
  if (get(root, "y_axis") === "up" && get(root, "canvas") === undefined) {
    const hasBg = getPath(p, "obstacles", "raster") !== undefined || getPath(p, "obstacles", "svg") !== undefined;
    if (!hasBg) {
      errors.push(new Issue("/canvas", "required", "y_axis 'up' needs a canvas (or a background) to flip y"));
    }
  }
  // unknown classes in avoid → warnings
  const given = sourceClasses(root);
  const av = get(root, "avoid");
  if (isObject(av)) {
    for (const section of ["label", "leader"]) {
      const m = get(av, section);
      if (!isObject(m)) continue;
      for (const k of Object.keys(m)) {
        if (m[k] === undefined) continue;
        if (k === "*" || (section === "label" && k === "own_mark") || k === "lower_items" || RESERVED_CLASSES.includes(k) || given.has(k)) continue;
        warnings.push(unknownClass(section, k, given));
      }
    }
  }
  // degradation steps: name the steps instead of quoting the pattern
  const steps = ["alternatives", "wrap", "truncate", "distant", "boundary", "omit"];
  const degrade = get(root, "degrade");
  for (const e of errors.list) {
    if (!e.pointer.startsWith("/degrade/") || e.code !== "pattern" || e.pointer.indexOf("/", "/degrade/".length) >= 0) continue;
    const step = Array.isArray(degrade) ? degrade[Number(e.pointer.slice("/degrade/".length))] : undefined;
    if (step === undefined) continue;
    const s = typeof step === "string" ? step : "";
    if (s.startsWith("shrink")) {
      e.message = `${short(step)}: shrink needs a factor f with 0 < f ≤ 1, e.g. "shrink:0.85"`;
    } else if (s.startsWith("distant:")) {
      e.message = `${short(step)}: distant needs a factor f > 1, e.g. "distant:2"`;
    } else {
      const near = suggest(s, steps);
      const hint = near !== null ? ` (did you mean "${near}"?)` : "";
      e.message = `unknown step ${short(step)}${hint}: the steps are ${steps.join(", ")}, shrink:f with 0 < f ≤ 1 and distant:f with f > 1`;
    }
  }
  // attributes that no item has → warnings (a term on one is 0 everywhere)
  if (items === null || items.length === 0) return;
  const attrs = new Set<string>();
  for (const it of items) {
    const own = get(it, "attrs");
    if (isObject(own)) for (const name of Object.keys(own)) if (own[name] !== undefined) attrs.add(name);
  }
  const check = (pointer: string, name: string, effect: string): void => {
    if (attrs.has(name)) return;
    const near = suggest(name, Array.from(attrs));
    const hint = near !== null ? ` (did you mean '${near}'?)` : "";
    warnings.push(new Issue(pointer, "unknown_attr", `no item has '${name}' in its attrs${hint}: ${effect} for every item`));
  };
  const list = (key: string): unknown[] => {
    const v = getPath(p, "priority", key);
    return Array.isArray(v) ? v : [];
  };
  const exprs: [string, unknown][] = [];
  list("terms").forEach((t, i) => {
    const name = get(t, "attr");
    if (typeof name === "string") check(`/priority/terms/${i}/attr`, name, "the term is 0");
    exprs.push([`/priority/terms/${i}/expr`, get(t, "expr")]);
  });
  list("tiers").forEach((t, i) => exprs.push([`/priority/tiers/${i}/where`, get(t, "where")]));
  exprs.push(["/priority/coverage/by", get(getPath(p, "priority", "coverage"), "by")]);
  for (const [pointer, expr] of exprs) {
    for (const name of typeof expr === "string" ? attrNamesOf(expr) : []) check(pointer, name, "it is null");
  }
}

/**
 * The checks of a label or a part of one, whose pointer is `base()`: a polygon has points, no
 * text is over the limit.
 */
function checkLabel(label: unknown, errors: Issues, base: (i: number, j: number) => string, i: number, j: number): void {
  if (get(label, "shape") === "polygon" && get(label, "polygon") === undefined) {
    errors.push(new Issue(`${base(i, j)}/polygon`, "required", "shape 'polygon' needs 'polygon' points"));
  }
  const checkText = (field: string, text: string): void => {
    const n = [...text].length;
    if (n <= MAX_TEXT_LENGTH) return;
    errors.push(new Issue(`${base(i, j)}/${field}`, "limit", `the text has ${n} characters (at most ${MAX_TEXT_LENGTH})`));
  };
  // (the length counts UTF-16 units, at least as many as code points)
  const long = (text: unknown): text is string => typeof text === "string" && text.length > MAX_TEXT_LENGTH;
  const text = get(label, "text");
  if (long(text)) checkText("text", text);
  const alternatives = get(label, "alternatives");
  if (Array.isArray(alternatives)) {
    alternatives.forEach((text, k) => {
      if (long(text)) checkText(`alternatives/${k}`, text);
    });
  }
}

/**
 * Whether a polygon has no area to speak of in the box around it (spec §6.5), in whatever
 * units it is given.
 */
function isFlat(xs: readonly number[], ys: readonly number[]): boolean {
  const n = xs.length;
  let [x0, y0, x1, y1] = [0, 0, 0, 0];
  let twice = 0;
  for (let k = 0; k < n; k++) {
    const px = xs[k]! - xs[0]!;
    const py = ys[k]! - ys[0]!;
    const j = (k + 1) % n;
    x0 = minf(x0, px);
    y0 = minf(y0, py);
    x1 = maxf(x1, px);
    y1 = maxf(y1, py);
    twice += px * (ys[j]! - ys[0]!) - (xs[j]! - xs[0]!) * py;
  }
  return twice === 0 || Math.abs(twice) < 1e-12 * ((x1 - x0) * (y1 - y0));
}

/**
 * One warning for each setting without effect in parts of composites (spec §5.1), at the
 * first part that has it. `null`, 0 and an empty list ask for nothing.
 */
function ignoredInParts(items: readonly unknown[], warnings: Issues): void {
  for (const key of ["wrap", "alternatives", "padding"]) {
    const set: string[] = [];
    for (let i = 0; i < items.length; i++) {
      const parts = getPath(items[i], "label", "parts");
      if (!Array.isArray(parts)) continue;
      for (let j = 0; j < parts.length; j++) {
        const v = get(parts[j], key) ?? null;
        if (v !== null && v !== 0 && !(Array.isArray(v) && v.length === 0)) set.push(`/items/${i}/label/parts/${j}/${key}`);
      }
    }
    if (set.length > 0) {
      const n = `${set.length} part${set.length === 1 ? "" : "s"}`;
      warnings.push(new Issue(set[0]!, "ignored", `${key} has no effect in a part of a composite label (${n})`));
    }
  }
}

/** `Some(Value::Array(a))` → its elements, `Some(v @ Value::Object(_))` → `[v]`, else none. */
function oneOrMany(v: unknown): unknown[] {
  return Array.isArray(v) ? v : isObject(v) ? [v] : [];
}

/** The warning for `k` in a map of `avoid`, a class that is none of the sources' (`given`). */
export function unknownClass(section: string, k: string, given: ReadonlySet<string>): Issue {
  const names = Array.from(given).sort(cmpStr);
  const near = suggest(k, [...RESERVED_CLASSES, ...names].filter((c) => c !== k));
  let hint = "";
  if (near !== null) hint = ` (did you mean '${near}'?)`;
  else if (names.length > 0) hint = ` (there are: ${names.slice(0, 10).join(", ")}${names.length > 10 ? ", …" : ""})`;
  return new Issue(`/avoid/${section}/${ptrToken(k)}`, "unknown_class", `class '${k}' is not produced by any obstacle source${hint}`);
}

/** The classes that the problem's obstacle sources can produce. */
export function sourceClasses(root: object): Set<string> {
  const k = new Set<string>();
  const pv = get(root, "preset");
  const preset = typeof pv === "string" ? pv : "auto";
  const obs = get(root, "obstacles");
  if (obs !== undefined) {
    const layers = get(obs, "vector");
    if (Array.isArray(layers)) {
      for (const l of layers) {
        const c = get(l, "class");
        if (typeof c === "string") k.add(c);
      }
    }
    for (const s of oneOrMany(get(obs, "svg"))) {
      k.add("ink"); // (what no rule matches)
      const rules = get(s, "classes");
      if (Array.isArray(rules)) {
        for (const r of rules) {
          const c = get(r, "class");
          if (typeof c === "string") k.add(c);
        }
      } else if (hasOwnProperty.call(PRESETS, preset)) {
        for (const r of PRESETS[preset]!.svg_classes) {
          const c = get(r, "class");
          if (typeof c === "string") k.add(c);
        }
      }
    }
    for (const r of oneOrMany(get(obs, "raster"))) {
      if (get(r, "mode") !== "classmap") {
        const c = get(r, "class");
        k.add(typeof c === "string" ? c : "ink");
        continue;
      }
      if (get(r, "unmatched") !== "ignore") k.add("ink");
      const cm = get(r, "classmap");
      if (isObject(cm)) {
        for (const key of Object.keys(cm)) {
          const x = cm[key];
          if (typeof x === "string") k.add(x);
        }
      }
    }
  }
  k.delete("ignore");
  return k;
}

// ---------------------------------------------------------------------------------------
// JSON text: `serde_json::from_str::<Value>`, errors included
// ---------------------------------------------------------------------------------------

/**
 * A syntax error of {@link parseJson}. `message` is serde_json's: the error text plus
 * ` at line L column C` (1-based line; column in UTF-8 bytes, as serde_json counts).
 */
export class JsonError extends Error {
  readonly line: number;
  readonly column: number;

  constructor(reason: string, line: number, column: number) {
    super(`${reason} at line ${line} column ${column}`);
    this.name = "JsonError";
    this.line = line;
    this.column = column;
  }
}

const EOF_LIST = "EOF while parsing a list";
const EOF_OBJECT = "EOF while parsing an object";
const EOF_STRING = "EOF while parsing a string";
const EOF_VALUE = "EOF while parsing a value";
const EXPECTED_COLON = "expected `:`";
const EXPECTED_LIST_COMMA_OR_END = "expected `,` or `]`";
const EXPECTED_OBJECT_COMMA_OR_END = "expected `,` or `}`";
const EXPECTED_IDENT = "expected ident";
const EXPECTED_VALUE = "expected value";
const INVALID_ESCAPE = "invalid escape";
const INVALID_NUMBER = "invalid number";
const NUMBER_OUT_OF_RANGE = "number out of range";
const CONTROL_CHARACTER = "control character (\\u0000-\\u001F) found while parsing a string";
const KEY_MUST_BE_A_STRING = "key must be a string";
const LONE_LEADING_SURROGATE = "lone leading surrogate in hex escape";
const TRAILING_COMMA = "trailing comma";
const TRAILING_CHARACTERS = "trailing characters";
const UNEXPECTED_END_OF_HEX_ESCAPE = "unexpected end of hex escape";
const RECURSION_LIMIT_EXCEEDED = "recursion limit exceeded";

/**
 * Parse JSON text like `serde_json::from_str::<serde_json::Value>` with the workspace's
 * features (`preserve_order`, `float_roundtrip`): the same accepted language, the same
 * values (numbers correctly rounded; a later duplicate key replaces the value in place),
 * the 128-level nesting limit, and the same first error with the same position. Throws
 * {@link JsonError}. Text with lone surrogates (impossible in a Rust `&str`) is read as
 * its UTF-8 encoding with U+FFFD replacements.
 */
export function parseJson(text: string): unknown {
  const r = new JsonReader(text);
  const v = r.parseValue();
  // Deserializer::end
  if (r.parseWhitespace() >= 0) throw r.peekError(TRAILING_CHARACTERS);
  return v;
}

/** The exactly representable powers of ten. */
const POW10 = [1e0, 1e1, 1e2, 1e3, 1e4, 1e5, 1e6, 1e7, 1e8, 1e9, 1e10, 1e11, 1e12, 1e13, 1e14, 1e15, 1e16, 1e17, 1e18, 1e19, 1e20, 1e21, 1e22];

function isDigit(b: number): boolean {
  return b >= 0x30 && b <= 0x39;
}

function hexValue(b: number): number {
  if (b >= 0x30 && b <= 0x39) return b - 0x30;
  if (b >= 0x41 && b <= 0x46) return b - 0x41 + 10;
  if (b >= 0x61 && b <= 0x66) return b - 0x61 + 10;
  return -1;
}

let UTF8_DECODER: TextDecoder | null = null;

/** A port of serde_json's `Deserializer<StrRead>` for `Value` (`de.rs`, `read.rs`). */
class JsonReader {
  private readonly text: string;
  private readonly bytes: Uint8Array;
  /** Byte offsets equal UTF-16 offsets (ASCII text): strings are sliced from `text`. */
  private readonly ascii: boolean;
  private index = 0;
  private remainingDepth = 128;

  constructor(text: string) {
    this.text = text;
    this.bytes = new TextEncoder().encode(text);
    this.ascii = this.bytes.length === text.length;
  }

  private peekByte(): number {
    return this.index < this.bytes.length ? this.bytes[this.index]! : -1;
  }

  /** `peek_or_null`. */
  private peekOrNull(): number {
    return this.index < this.bytes.length ? this.bytes[this.index]! : 0;
  }

  private nextByte(): number {
    return this.index < this.bytes.length ? this.bytes[this.index++]! : -1;
  }

  private positionError(reason: string, i: number): JsonError {
    let startOfLine = 0;
    for (let k = i - 1; k >= 0; k--) {
      if (this.bytes[k] === 0x0a) {
        startOfLine = k + 1;
        break;
      }
    }
    let line = 1;
    for (let k = 0; k < startOfLine; k++) if (this.bytes[k] === 0x0a) line++;
    return new JsonError(reason, line, i - startOfLine);
  }

  /** Error caused by a byte from `next` (`Deserializer::error`, `read::error`). */
  error(reason: string): JsonError {
    return this.positionError(reason, this.index);
  }

  /** Error caused by a byte from `peek` (`Deserializer::peek_error`). */
  peekError(reason: string): JsonError {
    return this.positionError(reason, Math.min(this.bytes.length, this.index + 1));
  }

  /** The first non-whitespace byte, not consumed (-1 at the end). */
  parseWhitespace(): number {
    for (;;) {
      const b = this.peekByte();
      if (b === 0x20 || b === 0x0a || b === 0x09 || b === 0x0d) this.index++;
      else return b;
    }
  }

  /** `deserialize_any` with serde_json's `ValueVisitor`. */
  parseValue(): unknown {
    const peek = this.parseWhitespace();
    if (peek < 0) throw this.peekError(EOF_VALUE);
    switch (peek) {
      case 0x6e: // n
        this.index++;
        this.parseIdent("ull");
        return null;
      case 0x74: // t
        this.index++;
        this.parseIdent("rue");
        return true;
      case 0x66: // f
        this.index++;
        this.parseIdent("alse");
        return false;
      case 0x2d: // -
        this.index++;
        return this.parseNumber(this.index - 1, false);
      case 0x22: // "
        this.index++;
        return this.parseStr();
      case 0x5b: {
        // [
        if (--this.remainingDepth === 0) throw this.peekError(RECURSION_LIMIT_EXCEEDED);
        this.index++;
        const seq = this.parseSeq();
        this.remainingDepth++;
        this.index++; // end_seq: the `]` that ended the sequence
        return seq;
      }
      case 0x7b: {
        // {
        if (--this.remainingDepth === 0) throw this.peekError(RECURSION_LIMIT_EXCEEDED);
        this.index++;
        const map = this.parseMap();
        this.remainingDepth++;
        this.index++; // end_map: the `}` that ended the map
        return map;
      }
      default:
        if (isDigit(peek)) return this.parseNumber(this.index, true);
        throw this.peekError(EXPECTED_VALUE);
    }
  }

  private parseIdent(ident: string): void {
    for (let i = 0; i < ident.length; i++) {
      const next = this.nextByte();
      if (next < 0) throw this.error(EOF_VALUE);
      if (next !== ident.charCodeAt(i)) throw this.error(EXPECTED_IDENT);
    }
  }

  /**
   * `parse_integer` and the decimal/exponent paths. With `float_roundtrip` the value is
   * the correctly rounded value of the literal (= `Number(literal)`); errors and their
   * positions follow serde_json, including the early `number out of range` when the
   * exponent overflows `i32` (`parse_exponent_overflow`).
   */
  private parseNumber(start: number, positive: boolean): number {
    const bytes = this.bytes;
    const n = bytes.length;
    let i = this.index;
    if (i >= n) throw this.error(EOF_VALUE);
    const first = bytes[i++]!;
    this.index = i;
    // fast path: up to 15 digits (an exact mantissa) and a power of ten up to 10^22
    let mant = 0;
    let digits = 0;
    let frac = 0;
    let zero: boolean;
    if (first === 0x30) {
      // There can be only one leading '0'.
      if (i < n && isDigit(bytes[i]!)) throw this.peekError(INVALID_NUMBER);
      zero = true;
    } else if (first >= 0x31 && first <= 0x39) {
      mant = first - 0x30;
      digits = 1;
      while (i < n && isDigit(bytes[i]!)) {
        if (++digits <= 15) mant = mant * 10 + (bytes[i]! - 0x30);
        i++;
      }
      this.index = i;
      zero = false;
    } else {
      throw this.error(INVALID_NUMBER);
    }
    let p = i < n ? bytes[i]! : 0;
    if (p === 0x2e) {
      // .
      i++;
      const begin = i;
      while (i < n && isDigit(bytes[i]!)) {
        const d = bytes[i]! - 0x30;
        if (d !== 0) zero = false;
        if (++digits <= 15) mant = mant * 10 + d;
        i++;
      }
      frac = i - begin;
      this.index = i;
      // Error if there is not at least one digit after the decimal point.
      if (frac === 0) throw this.peekError(i < n ? INVALID_NUMBER : EOF_VALUE);
      p = i < n ? bytes[i]! : 0;
    }
    let exp10 = 0;
    if (p === 0x65 || p === 0x45) {
      // e E
      this.index = ++i;
      let positiveExp = true;
      const sign = i < n ? bytes[i]! : 0;
      if (sign === 0x2b) {
        this.index = ++i;
      } else if (sign === 0x2d) {
        this.index = ++i;
        positiveExp = false;
      }
      const next = this.nextByte();
      if (next < 0) throw this.error(EOF_VALUE);
      if (!isDigit(next)) throw this.error(INVALID_NUMBER);
      let exp = next - 0x30;
      while (isDigit(this.peekOrNull())) {
        const digit = bytes[this.index++]! - 0x30;
        if (exp >= 214748364 && (exp > 214748364 || digit > 7)) {
          // parse_exponent_overflow: error instead of +/- infinity
          if (!zero && positiveExp) throw this.error(NUMBER_OUT_OF_RANGE);
          while (isDigit(this.peekOrNull())) this.index++;
          return positive ? 0 : -0;
        }
        exp = exp * 10 + digit;
      }
      exp10 = positiveExp ? exp : -exp;
    }
    if (digits <= 15) {
      const e = exp10 - frac;
      if (e >= -22 && e <= 22) {
        // one correctly rounded operation on exact operands
        const x = e >= 0 ? mant * POW10[e]! : mant / POW10[-e]!;
        return positive ? x : -x;
      }
    }
    const x = Number(this.slice(start, this.index));
    if (!Number.isFinite(x)) throw this.error(NUMBER_OUT_OF_RANGE);
    return x;
  }

  private slice(a: number, b: number): string {
    if (a === b) return "";
    if (this.ascii) return this.text.slice(a, b);
    // ignoreBOM: keep a U+FEFF at the start of a string (the default drops it)
    if (UTF8_DECODER === null) UTF8_DECODER = new TextDecoder("utf-8", { ignoreBOM: true });
    return UTF8_DECODER.decode(this.bytes.subarray(a, b));
  }

  /** `SliceRead::parse_str_bytes` with validation (after the opening quote). */
  private parseStr(): string {
    const bytes = this.bytes;
    const n = bytes.length;
    let start = this.index;
    let scratch = "";
    for (;;) {
      // skip_to_escape
      let i = this.index;
      while (i < n) {
        const b = bytes[i]!;
        if (b === 0x22 || b === 0x5c || b < 0x20) break;
        i++;
      }
      this.index = i;
      if (i === n) throw this.error(EOF_STRING);
      const b = bytes[i]!;
      if (b === 0x22) {
        const s = this.slice(start, i);
        this.index = i + 1;
        return scratch.length === 0 ? s : scratch + s;
      }
      if (b === 0x5c) {
        scratch += this.slice(start, i);
        this.index = i + 1;
        scratch += this.parseEscape();
        start = this.index;
      } else {
        this.index = i + 1;
        throw this.error(CONTROL_CHARACTER);
      }
    }
  }

  /** `parse_escape` (after the backslash). */
  private parseEscape(): string {
    const ch = this.nextByte();
    if (ch < 0) throw this.error(EOF_STRING);
    switch (ch) {
      case 0x22:
        return '"';
      case 0x5c:
        return "\\";
      case 0x2f:
        return "/";
      case 0x62:
        return "\b";
      case 0x66:
        return "\f";
      case 0x6e:
        return "\n";
      case 0x72:
        return "\r";
      case 0x74:
        return "\t";
      case 0x75:
        return this.parseUnicodeEscape();
      default:
        throw this.error(INVALID_ESCAPE);
    }
  }

  /** `parse_unicode_escape` with validation (after `\u`). */
  private parseUnicodeEscape(): string {
    const n = this.decodeHexEscape();
    if (n >= 0xdc00 && n <= 0xdfff) throw this.error(LONE_LEADING_SURROGATE);
    if (n < 0xd800 || n > 0xdbff) return String.fromCharCode(n);
    // n is a leading surrogate, we now expect a trailing surrogate.
    if (this.peekOrEof() !== 0x5c) {
      this.index++;
      throw this.error(UNEXPECTED_END_OF_HEX_ESCAPE);
    }
    this.index++;
    if (this.peekOrEof() !== 0x75) {
      this.index++;
      throw this.error(UNEXPECTED_END_OF_HEX_ESCAPE);
    }
    this.index++;
    const n2 = this.decodeHexEscape();
    if (n2 < 0xdc00 || n2 > 0xdfff) throw this.error(LONE_LEADING_SURROGATE);
    return String.fromCharCode(n, n2);
  }

  private peekOrEof(): number {
    const b = this.peekByte();
    if (b < 0) throw this.error(EOF_STRING);
    return b;
  }

  private decodeHexEscape(): number {
    if (this.bytes.length - this.index < 4) {
      this.index = this.bytes.length;
      throw this.error(EOF_STRING);
    }
    const i = this.index;
    const a = hexValue(this.bytes[i]!);
    const b = hexValue(this.bytes[i + 1]!);
    const c = hexValue(this.bytes[i + 2]!);
    const d = hexValue(this.bytes[i + 3]!);
    this.index = i + 4;
    if (a < 0 || b < 0 || c < 0 || d < 0) throw this.error(INVALID_ESCAPE);
    return (a << 12) | (b << 8) | (c << 4) | d;
  }

  /** `visit_seq` over `SeqAccess` (after `[`; stops before the closing `]`). */
  private parseSeq(): unknown[] {
    const out: unknown[] = [];
    let first = true;
    for (;;) {
      // has_next_element
      const peek = this.parseWhitespace();
      if (peek < 0) throw this.peekError(EOF_LIST);
      if (peek === 0x5d) return out;
      if (first) {
        first = false;
      } else if (peek === 0x2c) {
        this.index++;
        const next = this.parseWhitespace();
        if (next === 0x5d) throw this.peekError(TRAILING_COMMA);
        if (next < 0) throw this.peekError(EOF_VALUE);
      } else {
        throw this.peekError(EXPECTED_LIST_COMMA_OR_END);
      }
      out.push(this.parseValue());
    }
  }

  /** `visit_map` over `MapAccess` (after `{`; stops before the closing `}`). */
  private parseMap(): JsonObject {
    const out: JsonObject = {};
    let first = true;
    for (;;) {
      // has_next_key
      const peek = this.parseWhitespace();
      if (peek < 0) throw this.peekError(EOF_OBJECT);
      if (peek === 0x7d) return out;
      if (first) {
        first = false;
        if (peek !== 0x22) throw this.peekError(KEY_MUST_BE_A_STRING);
      } else if (peek === 0x2c) {
        this.index++;
        const next = this.parseWhitespace();
        if (next === 0x7d) throw this.peekError(TRAILING_COMMA);
        if (next < 0) throw this.peekError(EOF_VALUE);
        if (next !== 0x22) throw this.peekError(KEY_MUST_BE_A_STRING);
      } else {
        throw this.peekError(EXPECTED_OBJECT_COMMA_OR_END);
      }
      // MapKey: the opening quote, then the string
      this.index++;
      const key = this.parseStr();
      // parse_object_colon
      const colon = this.parseWhitespace();
      if (colon < 0) throw this.peekError(EOF_OBJECT);
      if (colon !== 0x3a) throw this.peekError(EXPECTED_COLON);
      this.index++;
      const value = this.parseValue();
      if (key === "__proto__") {
        Object.defineProperty(out, key, { value, writable: true, enumerable: true, configurable: true });
      } else {
        out[key] = value;
      }
    }
  }
}
