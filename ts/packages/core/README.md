# @label-anything/core

> **Experimental:** Label Anything is under active development. The problem format, the
> APIs and the placements can change without deprecation, but not in a patch version (0.1.1).

[Label Anything](https://fabian-beck.github.io/label-anything/) places labels on charts,
maps and diagrams so that they stay readable and cover nothing important. This is its
engine in TypeScript, without native code or WebAssembly, for browsers, workers, Node.js,
Deno and Bun.

```ts
import { place } from "@label-anything/core";

const result = place({
  canvas: { width: 800, height: 600 },
  items: [
    { id: "a", anchor: { type: "point", x: 120, y: 80 }, label: { type: "text", text: "Alpha" } },
    { id: "b", anchor: { type: "point", x: 130, y: 90 }, label: { type: "text", text: "Beta" } },
  ],
});
for (const p of result.placements) if (p.placed) console.log(p.id, p.box);
```

How to use it: [Get started with
JavaScript](https://fabian-beck.github.io/label-anything/getting-started/javascript/).
All functions, options and errors:
[reference](https://fabian-beck.github.io/label-anything/reference/javascript/).

## Custom environments

`placeWith(env, problem)` solves with your own `Env` object. All its members are optional:
`nowMs` (the clock), `readFile`, `measure`, `priority`, `extraCost`, `progress`,
`cancelled` and an SVG backend. `new BasicEnv()` has none of them. Without a clock there
is no time limit, so the result never depends on the speed of the machine.

MIT License.
