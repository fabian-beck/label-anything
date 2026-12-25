/** Checks options at run time: in JavaScript, no compiler says that a name or a value is wrong. */
import type { LabelProblem } from "@label-anything/core";

/** What the value of an option may be: its `typeof`, a list, or `false`. */
type Kind = "string" | "number" | "boolean" | "function" | "object" | "array" | false;

/** Options by name, with what each may be. */
export type KindsOf = Readonly<Record<string, readonly Kind[]>>;
/** Those of the type `O`: the compiler asks for every option, and for no other. */
export type Kinds<O> = { readonly [Name in keyof O]-?: readonly Kind[] };

const WORDS: Readonly<Record<string, string>> = { string: "a string", number: "a number", boolean: "true or false", function: "a function", object: "an object", array: "a list" };

/** The fields of a problem, which the name of an option may stand for. */
const FIELDS: Readonly<Record<keyof LabelProblem, true>> = {
  $schema: true, version: true, canvas: true, y_axis: true, transform: true, preset: true, defaults: true, text: true, items: true, obstacles: true, avoid: true, placement: true,
  leaders: true, priority: true, solver: true, degrade: true, degrade_options: true, weights: true, warm_start: true, output: true,
};

/** The edit distance of two names. */
function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(next[j - 1]! + 1, row[j]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length]!;
}

/** The one of `names` that `name` was probably meant as: at most a third of its letters are others. */
function nearest(name: string, names: readonly string[]): string | undefined {
  const plain = (s: string) => s.replace(/[_-]/g, "").toLowerCase();
  const near = names.map((n) => [distance(plain(name), plain(n)), n] as const).sort(([a], [b]) => a - b)[0];
  return near && near[0] <= name.length / 3 ? near[1] : undefined;
}

/** What the wrong name of an option was probably meant as, for the end of a message. */
export function meant(name: string, names: readonly string[]): string | undefined {
  if (name === "padding" && names.includes("canvasPadding")) return `: "canvasPadding" keeps the labels off the edge of the canvas; the space around each text is problem: { defaults: { padding: … } }`;
  const near = nearest(name, names);
  return near && ` (did you mean "${near}"?)`;
}

/** Those of `options` that `kinds` lists. */
export const pick = <O extends object>(options: O, kinds: KindsOf): O => Object.fromEntries(Object.entries(options).filter(([name]) => name in kinds)) as O;

/**
 * Throws a `TypeError` for an option of `options` that is not in `kinds`, or whose value is of
 * another kind; `undefined` and `null` count as not given. `where` starts the message.
 */
export function checkOptions(where: string, options: unknown, kinds: KindsOf): void {
  if (typeof options !== "object" || options === null || Array.isArray(options)) throw new TypeError(`${where}: the options must be an object`);
  const names = Object.keys(kinds);
  for (const [name, value] of Object.entries(options)) {
    if (value === undefined || value === null) continue;
    if (!names.includes(name)) {
      const hint = meant(name, names) ?? (names.includes("problem") && Object.keys(FIELDS).includes(name) ? `, but a field of the problem: problem: { ${name}: … }` : `; there are ${names.join(", ")}`);
      throw new TypeError(`${where}: there is no option "${name}"${hint}`);
    }
    const kind = Array.isArray(value) ? "array" : typeof value;
    const allowed = kinds[name]!;
    if (allowed.some((k) => k === kind || k === value)) continue;
    const list = allowed.map((k) => (k === false ? "false" : WORDS[k]!));
    const got = kind === "function" ? "a function" : JSON.stringify(value);
    throw new TypeError(`${where}: the option "${name}" must be ${list.join(", ").replace(/, ([^,]*)$/, " or $1")}, not ${got}`);
  }
}
