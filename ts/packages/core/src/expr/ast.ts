/**
 * Syntax tree (port of rust/crates/la-expr/src/ast.rs). Operator, postfix and method
 * chains are flat arrays, so tree depth is bounded by the nesting limit.
 *
 * @module
 */

export type VarName = "attrs" | "id" | "index" | "text" | "priority" | "tier" | "x" | "y";

export type FuncName =
  | "abs"
  | "min"
  | "max"
  | "log"
  | "sqrt"
  | "floor"
  | "ceil"
  | "round"
  | "log1p"
  | "len"
  | "lower"
  | "upper"
  | "number"
  | "startsWith"
  | "endsWith"
  | "contains"
  | "coalesce";

export const VARIABLES: ReadonlySet<string> = new Set(["attrs", "id", "index", "text", "priority", "tier", "x", "y"]);

/** Arity: [count, variadic] — exactly `count` arguments, or at least `count` if variadic. */
export const FUNCTIONS: { readonly [name: string]: readonly [number, boolean] } = {
  abs: [1, false],
  min: [1, true],
  max: [1, true],
  log: [1, false],
  sqrt: [1, false],
  floor: [1, false],
  ceil: [1, false],
  round: [1, false],
  log1p: [1, false],
  len: [1, false],
  lower: [1, false],
  upper: [1, false],
  number: [1, false],
  startsWith: [2, false],
  endsWith: [2, false],
  contains: [2, false],
  coalesce: [1, true],
};

export type CmpOp = "==" | "!=" | "<" | "<=" | ">" | ">=";
export type ArithOp = "+" | "-" | "*" | "/" | "%";

export type PostOp =
  | { k: "member"; name: string }
  | { k: "index"; index: Node }
  | { k: "method"; f: FuncName; args: Node[] };

export type Node =
  | { k: "null" }
  | { k: "bool"; v: boolean }
  | { k: "num"; v: number }
  | { k: "str"; v: string }
  | { k: "var"; v: VarName }
  | { k: "list"; items: Node[] }
  | { k: "not"; e: Node }
  | { k: "neg"; e: Node }
  | { k: "and"; items: Node[] }
  | { k: "or"; items: Node[] }
  | { k: "cmp"; op: CmpOp; l: Node; r: Node }
  | { k: "in"; lhs: Node; list: Node[]; negate: boolean }
  | { k: "arith"; first: Node; ops: ArithOp[]; rest: Node[] }
  | { k: "postfix"; base: Node; ops: PostOp[] }
  | { k: "call"; f: FuncName; args: Node[] };

/** Adds the attributes read by name (`attrs.pop`, `attrs["pop"]`) to `out`, in reading order. */
export function attrNames(n: Node, out: Set<string>): Set<string> {
  const all = (nodes: readonly Node[]): void => nodes.forEach((m) => attrNames(m, out));
  switch (n.k) {
    case "list":
    case "and":
    case "or":
      all(n.items);
      break;
    case "call":
      all(n.args);
      break;
    case "not":
    case "neg":
      attrNames(n.e, out);
      break;
    case "cmp":
      all([n.l, n.r]);
      break;
    case "in":
      all([n.lhs, ...n.list]);
      break;
    case "arith":
      all([n.first, ...n.rest]);
      break;
    case "postfix": {
      attrNames(n.base, out);
      const op = n.ops[0];
      if (n.base.k === "var" && n.base.v === "attrs" && op !== undefined) {
        if (op.k === "member") out.add(op.name);
        else if (op.k === "index" && op.index.k === "str") out.add(op.index.v);
      }
      for (const o of n.ops) {
        if (o.k === "index") attrNames(o.index, out);
        else if (o.k === "method") all(o.args);
      }
    }
  }
  return out;
}
