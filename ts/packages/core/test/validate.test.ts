// Port of the unit tests of rust/crates/la-core/src/validate.rs (same names), plus tests
// of the TypeScript specifics. Exact parity with the Rust reports is tested by
// conformance-validate.test.ts and validate-fuzz.test.ts.
import { describe, expect, it } from "vitest";
import { JsonError, parseJson, ptrJoin, ptrToken, RESERVED_CLASSES, validate, validateStr, type Report } from "../src/validate.js";

function codes(r: Report): [string, string][] {
  return r.errors.map((e) => [e.pointer, e.code]);
}

const point = (x: unknown, y: unknown) => ({ type: "point", x, y });
const text = (t: string) => ({ type: "text", text: t });

describe("validate", () => {
  it("minimal_problem_is_valid", () => {
    const r = validate({ items: [{ anchor: { type: "point", x: 1, y: 2 }, label: { type: "text", text: "A" } }] });
    expect(r.valid, JSON.stringify(r.errors)).toBe(true);
  });

  it("a_report_lists_a_limited_number_of_issues", () => {
    let r = validate({ items: new Array(1000).fill(0) });
    expect(r.errors.length === 1000 && r.errors.every((e) => e.code === "type")).toBe(true);
    r = validate({ items: new Array(5000).fill(0), colour: 1 });
    expect(r.errors.length).toBe(1001);
    expect(codes(r)[1000]).toEqual(["", "limit"]);
    expect(codes(r)).toContainEqual(["/items/999", "type"]);
    const weights = Object.fromEntries(Array.from({ length: 2000 }, (_, i) => [`c${i}`, 1]));
    r = validate({ items: [], avoid: { label: weights } });
    expect([r.valid, r.warnings.length, r.warnings[1000]!.code]).toEqual([true, 1001, "limit"]);
  });

  it("unknown_properties_suggest_close_names", () => {
    const r = validate({
      items: [],
      priorty: {},
      fontsize: 10,
      canvas: { widht: 8, height: 6 },
      defaults: { font: { lineHeight: 1.4 } },
    });
    const msgs = r.errors.map((e) => e.message);
    expect(msgs).toContain("unknown property 'priorty' (did you mean 'priority'?)");
    expect(msgs).toContain("unknown property 'widht' (did you mean 'width'?)");
    expect(msgs).toContain("unknown property 'lineHeight' (did you mean 'line_height'?)");
    expect(msgs).toContain("unknown property 'fontsize'");
    // enum values and the alternatives' types; degradation steps
    const r2 = validate({ items: [], avoid: { label: { lines: "Hard" } }, leaders: { style: "strait" }, degrade: ["omitt", "shrink:2", "distant:1", "distant:1.5"] });
    const m2 = r2.errors.map((e) => e.message);
    expect(m2).toContain('must be one of "hard", "ignore", or a number (did you mean "hard"?)');
    expect(m2.some((m) => m.endsWith('(did you mean "straight"?)'))).toBe(true);
    expect(m2.some((m) => m.startsWith('unknown step "omitt" (did you mean "omit"?)'))).toBe(true);
    expect(m2).toContain('"shrink:2": shrink needs a factor f with 0 < f ≤ 1, e.g. "shrink:0.85"');
    expect(m2).toContain('"distant:1": distant needs a factor f > 1, e.g. "distant:2"');
    expect(r2.errors.some((e) => e.pointer === "/degrade/3")).toBe(false);
  });

  it("structural_errors_have_pointers", () => {
    const r = validate({
      canvas: { width: -1, height: 10 },
      items: [
        { id: "a", anchor: { type: "point", x: 1 }, label: { type: "text", text: "A" } },
        {
          id: "a",
          anchor: { type: "point", x: 1, y: 2, mark: { shape: "circle", r: 2, w: 1 } },
          label: { type: "text", text: "B", padding: "3qq" },
        },
        { anchor: { type: "line" }, label: { type: "icon", width: 4 } },
      ],
      avoid: { label: { outlierz: "hard" } },
      frobnicate: 1,
    });
    const c = codes(r);
    expect(c).toContainEqual(["/canvas/width", "range"]);
    expect(c).toContainEqual(["/items/0/anchor/y", "required"]);
    expect(c).toContainEqual(["/items/1/id", "duplicate_id"]);
    expect(c).toContainEqual(["/items/1/anchor/mark/w", "unknown_property"]);
    expect(c).toContainEqual(["/items/1/label/padding", "unit"]);
    expect(c).toContainEqual(["/items/2/anchor/points", "required"]);
    expect(c).toContainEqual(["/items/2/label/height", "required"]);
    expect(c).toContainEqual(["/frobnicate", "unknown_property"]);
    expect(r.warnings[0]!.code).toBe("unknown_class");
  });

  it("texts_have_a_length_limit", () => {
    const problem = (n: number) => {
      const long = "😀".repeat(n);
      return {
        items: [
          { anchor: point(1, 2), label: { type: "text", text: "A", alternatives: ["B", long] } },
          { anchor: point(1, 2), label: { type: "composite", parts: [text(long)] } },
        ],
      };
    };
    expect(validate(problem(10_000)).valid).toBe(true);
    const r = validate(problem(10_001));
    expect(codes(r)).toEqual([
      ["/items/0/label/alternatives/1", "limit"],
      ["/items/1/label/parts/0/text", "limit"],
    ]);
    expect(r.errors[0]!.message).toBe("the text has 10001 characters (at most 10000)");
  });

  it("settings_without_effect_in_parts_warn_once", () => {
    const composite = (part: object) => ({
      anchor: point(1, 2),
      label: { type: "composite", padding: 2, parts: [text("A"), part] },
    });
    const r = validate({
      defaults: { wrap: { max_width: 9 }, padding: 1 },
      items: [
        composite({ ...text("B"), wrap: null, alternatives: [], padding: 0 }),
        composite({ ...text("B"), wrap: { max_lines: 2 }, alternatives: ["b"] }),
        composite({ type: "icon", width: 9, height: 9, padding: "1em" }),
        composite({ ...text("B"), padding: 1 }),
      ],
    });
    expect(r.valid, JSON.stringify(r.errors)).toBe(true);
    expect(r.warnings.map((w) => [w.pointer, w.code, w.message])).toEqual([
      ["/items/1/label/parts/1/alternatives", "ignored", "alternatives has no effect in a part of a composite label (1 part)"],
      ["/items/1/label/parts/1/wrap", "ignored", "wrap has no effect in a part of a composite label (1 part)"],
      ["/items/2/label/parts/1/padding", "ignored", "padding has no effect in a part of a composite label (2 parts)"],
    ]);
  });

  it("exclusive_alternatives", () => {
    const r = validate({ items: [], obstacles: { svg: { source: "<svg/>", path: "x.svg" } } });
    expect(codes(r)).toEqual([["/obstacles/svg", "exclusive"]]);
  });

  it("parse_errors", () => {
    const r = validateStr('{"items": [');
    expect(r.errors[0]!.code).toBe("parse");
  });
});

describe("validate (TypeScript specifics)", () => {
  it("reports messages, sorted and deduplicated like Rust", () => {
    const r = validate({
      items: [{ anchor: point("1", 2), label: { type: "text", text: "A", padding: true } }],
      placement: { offset: "3 px", models: ["adjacent", "adjacent"] },
      defaults: { wrap: { max_lines: 1.5 } },
      solver: { time_budget_ms: 0 },
      leaders: { style: "zigzag" },
      version: "2",
    });
    expect(r.errors).toEqual([
      { pointer: "/defaults/wrap/max_lines", code: "type", message: "expected integer, got number" },
      { pointer: "/items/0/anchor/x", code: "type", message: "expected number, got string" },
      { pointer: "/items/0/label/padding", code: "type", message: "expected number, got boolean" },
      {
        pointer: "/leaders/style",
        code: "enum",
        message: 'must be one of "straight", "angles", "orthogonal", "elbow", "curved"',
      },
      { pointer: "/placement/models/1", code: "unique", message: "duplicate entry" },
      {
        pointer: "/placement/offset",
        code: "unit",
        message: 'invalid length "3 px": use a number (px) or <number>px|pt|em',
      },
      { pointer: "/solver/time_budget_ms", code: "range", message: "must be > 0" },
      { pointer: "/version", code: "const", message: 'must be "1"' },
    ]);
  });

  it("counts string lengths in code points and cuts long values like Rust", () => {
    const r = validate({
      items: [
        { id: "", anchor: point(0, 0), label: text("A") },
        { anchor: point(0, 0), label: { type: "icon", width: 1, height: 1, shape: "😀".repeat(70) } },
      ],
      canvas: { width: 1, height: 1, background: "😀".repeat(40) },
    });
    const at = (p: string) => r.errors.find((e) => e.pointer === p);
    // more than 60 bytes: the first 57 code points of the JSON text, then "…"
    expect(at("/items/1/label/shape")).toEqual({
      pointer: "/items/1/label/shape",
      code: "pattern",
      message: `"${"😀".repeat(56)}… does not match ^(rect|circle|polygon|rounded:([0-9]+\\.?[0-9]*|\\.[0-9]+))$`,
    });
    // more than 60 bytes but fewer than 58 code points: all of it, then "…" (as in Rust)
    expect(at("/canvas/background")).toEqual({
      pointer: "/canvas/background",
      code: "pattern",
      message: `"${"😀".repeat(40)}"… does not match ^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$`,
    });
    expect(at("/items/0/id")).toEqual({ pointer: "/items/0/id", code: "length", message: "must have at least 1 characters" });
    // one astral character is one code point: long enough
    expect(validate({ items: [{ id: "😀", anchor: point(0, 0), label: text("A") }] }).valid).toBe(true);
  });

  it("treats 1.0 like 1 and checks integers by their value", () => {
    expect(validate({ items: [], defaults: { wrap: { max_lines: 1.0 } } }).valid).toBe(true);
    expect(validateStr('{"items": [], "defaults": {"wrap": {"max_lines": 2e1}}}').valid).toBe(true);
    expect(codes(validate({ items: [], defaults: { wrap: { max_lines: 1001 } } }))).toEqual([["/defaults/wrap/max_lines", "range"]]);
    expect(validate({ items: [], priority: { budget: { max_labels: -0 } } }).valid).toBe(true);
  });

  it("escapes pointer tokens", () => {
    expect(ptrToken("a/b~c")).toBe("a~1b~0c");
    expect(ptrJoin("/x", "~/")).toBe("/x/~0~1");
    const r = validate({ items: [], "a/b~c": 1, avoid: { label: { "x/y": 1 } } });
    expect(r.errors).toEqual([
      { pointer: "/avoid/label/x~1y", code: "pattern", message: '"x/y" does not match ^[A-Za-z_][A-Za-z0-9_.:-]*$' },
      { pointer: "/a~1b~0c", code: "unknown_property", message: "unknown property 'a/b~c'" },
    ]);
    expect(r.warnings.map((w) => w.pointer)).toEqual(["/avoid/label/x~1y"]);
  });

  it("checks expressions with the expression parser", () => {
    const r = validate({
      items: [],
      priority: { tiers: [{ where: "attrs.x +", tier: 1 }], terms: [{ expr: "foo(1)" }], coverage: { by: "attrs.region" } },
    });
    expect(r.errors).toEqual([
      { pointer: "/priority/terms/0/expr", code: "expr_unknown_identifier", message: expect.stringMatching(/ \(at 0\)$/) },
      { pointer: "/priority/tiers/0/where", code: "expr_syntax", message: expect.stringMatching(/ \(at 9\)$/) },
    ]);
  });

  it("knows the reserved and produced classes", () => {
    expect(RESERVED_CLASSES).toEqual(["items", "labels", "leaders", "canvas_edge", "points", "ink", "text"]);
    const r = validate({
      items: [],
      preset: "map",
      obstacles: { vector: [{ class: "roads" }], svg: [{ source: "<svg/>" }], raster: { source: "x.png", mode: "classmap", classmap: { "#fff": "water" } } },
      avoid: { label: { roads: 1, water: 1, areas: 1, own_mark: "hard", "*": 1, ink: 1, foo: 1 }, leader: { ignore: 1, lines: 1 } },
    });
    expect(r.valid).toBe(true);
    expect(r.warnings.map((w) => [w.pointer, w.code])).toEqual([
      ["/avoid/label/foo", "unknown_class"],
      ["/avoid/leader/ignore", "unknown_class"],
    ]);
    const message = (cls: string, obstacles: object) => validate({ items: [], obstacles, avoid: { label: { [cls]: 1 } } }).warnings[0]?.message;
    const layers = Array.from({ length: 11 }, (_, i) => ({ class: `c${i}`, points: [[1, 1]] }));
    expect(message("lables", {})).toBe("class 'lables' is not produced by any obstacle source (did you mean 'labels'?)");
    expect(message("rivers", { vector: layers })).toBe("class 'rivers' is not produced by any obstacle source (there are: c0, c1, c10, c2, c3, c4, c5, c6, c7, c8, …)");
    // a classmap counts in its mode only
    expect(message("water", { raster: { source: "x.png", classmap: { "#fff": "water" } } })).toBe("class 'water' is not produced by any obstacle source (there are: ink)");
  });

  it("treats undefined properties as absent and never reads the prototype chain", () => {
    expect(validate({ items: [], canvas: undefined }).valid).toBe(true);
    const r = validate({ items: [{ anchor: { type: "point", x: 1, y: undefined }, label: text("A") }] });
    expect(codes(r)).toEqual([["/items/0/anchor/y", "required"]]);
    const proto = validate(JSON.parse('{"items": [], "__proto__": {"canvas": 1}, "constructor": 1}'));
    expect(codes(proto)).toEqual([
      ["/__proto__", "unknown_property"],
      ["/constructor", "unknown_property"],
    ]);
    expect(validate({ items: [], preset: "toString" }).errors[0]!.code).toBe("enum");
    expect(validate({ items: [[1, 2], undefined] }).errors.map((e) => e.message)).toEqual([
      "expected object, got array",
      "expected object, got null",
    ]);
  });

  it("rejects NaN and infinite numbers, which JSON cannot carry", () => {
    const r = validate({ canvas: { width: Infinity, height: 10 }, items: [{ anchor: point(NaN, 2), label: text("A") }] });
    expect(r.errors.map((e) => [e.pointer, e.code, e.message])).toEqual([
      ["/canvas/width", "type", "expected number, got Infinity"],
      ["/items/0/anchor/x", "type", "expected number, got NaN"],
    ]);
    expect(validate({ items: [], defaults: { wrap: { max_lines: -Infinity } } }).errors[0]!.message).toBe("expected integer, got -Infinity");
  });
});

describe("parseJson", () => {
  it("parses like serde_json", () => {
    expect(parseJson(' {"a": [1, -0, 2.5e1, "x\\u00e9\\ud83d\\ude00"], "a": true} ')).toEqual({ a: true });
    expect(Object.is(parseJson("-0"), -0)).toBe(true);
    expect(parseJson("1e-400")).toBe(0);
    expect(parseJson("123456789012345678901234567890")).toBe(1.2345678901234568e29);
    expect(parseJson('"é😀"')).toBe("é😀");
    const deep = "[".repeat(127) + "]".repeat(127);
    expect(Array.isArray(parseJson(deep))).toBe(true);
  });

  it("reports serde_json's errors and positions", () => {
    const cases: [string, string][] = [
      ['{"items": [', "EOF while parsing a list at line 1 column 11"],
      ["", "EOF while parsing a value at line 1 column 0"],
      ["{", "EOF while parsing an object at line 1 column 1"],
      ['{"a" 1}', "expected `:` at line 1 column 6"],
      ["[1 2]", "expected `,` or `]` at line 1 column 4"],
      ['{"a": 1 "b": 2}', "expected `,` or `}` at line 1 column 9"],
      ["[1,]", "trailing comma at line 1 column 4"],
      ['{"a": 1,}', "trailing comma at line 1 column 9"],
      ["{1: 2}", "key must be a string at line 1 column 2"],
      ["tru", "EOF while parsing a value at line 1 column 3"],
      ["trux", "expected ident at line 1 column 4"],
      ["01", "invalid number at line 1 column 2"],
      ["1.", "EOF while parsing a value at line 1 column 2"],
      ["1.x", "invalid number at line 1 column 3"],
      ["-", "EOF while parsing a value at line 1 column 1"],
      ["1e", "EOF while parsing a value at line 1 column 2"],
      ["1e+x", "invalid number at line 1 column 4"],
      ["1e400", "number out of range at line 1 column 5"],
      ["1e9999999999", "number out of range at line 1 column 12"],
      ["1e99999999999999", "number out of range at line 1 column 12"],
      ['"\\x"', "invalid escape at line 1 column 3"],
      ['"\\u12"', "EOF while parsing a string at line 1 column 6"],
      ['"\\ud800"', "unexpected end of hex escape at line 1 column 8"],
      ['"\\udc00"', "lone leading surrogate in hex escape at line 1 column 7"],
      ['"a\nb"', "control character (\\u0000-\\u001F) found while parsing a string at line 2 column 0"],
      ['"abc', "EOF while parsing a string at line 1 column 4"],
      ["[1] x", "trailing characters at line 1 column 5"],
      ["\n\n  @", "expected value at line 3 column 3"],
      ["é", "expected value at line 1 column 1"],
      ["[".repeat(128), "recursion limit exceeded at line 1 column 128"],
    ];
    for (const [input, message] of cases) {
      let error: unknown = null;
      try {
        parseJson(input);
      } catch (e) {
        error = e;
      }
      expect(error, input).toBeInstanceOf(JsonError);
      expect((error as JsonError).message, input).toBe(message);
      expect(validateStr(input).errors, input).toEqual([{ pointer: "", code: "parse", message: `invalid JSON: ${message}` }]);
    }
  });
});
