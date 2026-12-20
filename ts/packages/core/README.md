# @label-anything/core

> **Experimental:** Label Anything is still experimental and under active development,
> mostly by an AI coding assistant (Claude Code) with limited human oversight. The API,
> the problem format and the placements can change without deprecation.

The [Label Anything](https://fabian-beck.github.io/label-anything/) label placement
engine in pure TypeScript: no native code, no WebAssembly. It runs in browsers, workers,
Node, Deno and Bun. For the same iteration counts, its results are those of the Rust core,
bit for bit.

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

On the documentation site: how to install it and make a first call
([Get started](https://fabian-beck.github.io/label-anything/getting-started/javascript/))
and the API with its options, types and errors
([JavaScript reference](https://fabian-beck.github.io/label-anything/reference/javascript/)).

## Custom environments

`placeWith(env, problem)` solves with an `Env` object, every member of which is optional
(clock `nowMs`, `readFile`, `measure`, `priority`, `extraCost`, `progress`, `cancelled`,
an SVG backend). `new BasicEnv()` has none: no clock, so no deadline at all and results
that depend on the iteration budgets alone.

MIT License.
