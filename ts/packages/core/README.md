# @label-anything/core

> **Experimental:** Label Anything is still experimental and under active development,
> mostly by an AI coding assistant (Claude Code) with limited human oversight. The API,
> the problem format and the placements can change without deprecation.

The [Label Anything](https://github.com/fabian-beck/label-anything) label placement
engine in pure TypeScript: no native code, no WebAssembly, no runtime dependencies
besides the sibling packages `@label-anything/text` (font metrics and line breaking),
`@label-anything/svg` (SVG backgrounds) and `@label-anything/raster` (raster
backgrounds). It runs in browsers, workers, Node, Deno and Bun.

The solver is a line-by-line port of the Rust core (`rust/crates/la-core`): for the same
iteration counts it makes the same decisions, and its results reproduce the Rust results
bit for bit (`conformance/parity`). [`PORTING.md`](PORTING.md) describes how the port
mirrors the Rust core and how it is tested and measured.

```ts
import { place, validate, renderDebugSvg } from "@label-anything/core";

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
([Get started](https://fabian-beck.github.io/label-anything/getting-started/javascript/)),
the API with its options, types and errors
([JavaScript reference](https://fabian-beck.github.io/label-anything/reference/javascript/)),
and how the time budget, cancellation and determinism work
([the solver](https://fabian-beck.github.io/label-anything/how-it-works/placement/#the-solver)).
The command line on this engine is `@label-anything/cli`.

## Custom environments

`placeWith(env, problem)` solves with an `Env` object, every member of which is optional
(clock `nowMs`, `readFile`, `measure`, `priority`, `extraCost`, `progress`, `cancelled`,
an SVG backend). `new BasicEnv()` has none: no clock, so no deadline at all and results
that depend on the iteration budgets alone.

## Traces

`placeTraced(env, problem)` returns `{ result, trace }`: the result of `placeWith` and the
solver's decisions in order (`SolveTrace`, `src/trace.ts`) — the candidates generated per
item and what became of them, the greedy pass (bands, the item taken next, the scores of
its free candidates, each placement and the candidates it rules out, ladder steps,
evictions, omissions), every local-search move with its cost change and temperature, and
the passes after the search. Each event carries the placement changes it made. The
playground's explainer replays it (ADR project/solve-traces). TypeScript only.
