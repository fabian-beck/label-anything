# Porting the Rust core to TypeScript

`ts/packages/core` (`@label-anything/core`) is a line-by-line port of
`rust/crates/la-core`. Rust is the reference (ground rule 2 of
[`CONTRIBUTING.md`](../../../CONTRIBUTING.md)). The port uses the same algorithms in
the same order with the same arithmetic, so that, for the same iteration counts, both
implementations make the same decisions. Results may still differ when the time budget
cuts a search at different points ([per-implementation constants](#deliberate-differences)),
but the hard-constraint guarantees never do.

## Files

| Rust (`rust/crates/la-core/src/`) | TypeScript (`ts/packages/core/src/`) |
|---|---|
| `x.rs` | `x.ts` |
| `dir/mod.rs` | `dir/index.ts` |
| `index.rs` (spatial index) | `spatial.ts` |
| `lib.rs` (pipeline) | `place.ts` (`solveValidated`, `place`, `validate`, `renderDebugSvg`); public exports in `index.ts` |
| `env.rs` (`Env`, `NativeEnv` without files) | `env.ts` (`Env` with optional members, `BasicEnv`, `BUILTIN_SVG`); `place.ts` maps `PlaceOptions` to an `Env` |
| `model/mod.rs`, `model/opts.rs` | `model/index.ts`, `model/opts.ts` |
| `fonts.rs`, `labels.rs`, `priority.rs`, `obstacles.rs`, `candidates.rs`, `cost.rs`, `leaders.rs`, `generate.rs`, `boundary.rs`, `result.rs` | same names `.ts` |
| `grid/occupancy.rs` | `grid/occupancy.ts` (32-bit row words instead of 64-bit; same cells and answers) |
| `solver/{mod,state,greedy,local,column,fan,repair,verify}.rs` | `solver/{index,state,greedy,local,column,fan,repair,verify}.ts` |
| `la-render/src/lib.rs` (debug SVG) | `render.ts` |
| `la-cli` (`place`, `validate`, `render`) | `ts/packages/cli` (`label-anything-ts`) |
| `generated/spec_data.rs` | `generated/spec-data.ts` (by `tools/codegen.mjs`) |
| `#[cfg(test)] mod tests` in `x.rs` | `test/x.test.ts` (same test names and expectations; `geom/` and `grid/` keep their directory, the tests of `solver/column.rs` are in `test/column.test.ts`) |
| `tests/random_problems.rs` | `test/random-problems.test.ts` (same generator and seeds) |

`par.rs` (order-preserving parallel maps, feature `parallel`) and `sort.rs` (one shared copy
of the stable sort, for small WebAssembly builds) have no counterpart: the port does the
same work sequentially in the same order and sorts with `Array.prototype.sort` (stable).

`detmath.ts`, `pcg.ts` and `expr/` mirror `la-expr` (`det_math`, `Pcg32`, the expression
language). Text measurement comes from `@label-anything/text`, raster modes from
`@label-anything/raster`, SVG geometry from `@label-anything/svg`. `json.ts` holds the
`serde_json` accessors (`as_f64`, `as_u64`, …) and Rust's float formatting (`Display`,
`{:.N}` with ties to even).

Wrapping and truncation take a `la_text::Measure`: `Measure::Font { font, size }` is a
`FontMeasure` (`{ font, size }`) in TypeScript, `Measure::Callback(&f)` a plain function.
`Measurer::wrap_measure` (`Measurer.wrapMeasure`) picks the font measure when the host
cannot measure text (`Env::has_measure_callback()` / `Env.hasMeasureCallback()` is `false`:
`BasicEnv`, the CLIs, `place` without a `measure` option) and, in Rust, shaping is `simple`,
or `auto` for a text without complex scripts ([ADR text/measurement](../../../docs/adr/text/measurement.md)). TypeScript has no full shaping, so
there the host measurement alone decides; both measures give identical results.

### Deliberate differences

* **Per-implementation constants.** The default `solver.time_budget_ms` and the
  local-search moves per ms of budget differ from Rust's
  ([the time budget](https://fabian-beck.github.io/label-anything/how-it-works/placement/#the-time-budget-is-an-iteration-budget),
  [ADR solver/time-budget](../../../docs/adr/solver/time-budget.md)). `placeWith(…, "rust")`
  and `placeTraced(…, "rust")` (`BudgetProfile`) use the Rust values, so that the parity
  tests run the same iteration counts.
* **Candidate filter before construction.** Rust builds the adjacent, slider, distant
  and boundary candidates of a variant and then drops those that `keep` rejects
  (occupancy pre-filter, [ADR placement/ladder](../../../docs/adr/placement/ladder.md)). The port calls the same `keep` on the same boxes in
  the same order, but before it builds the candidate (`KeepFn`, box in `KEEP_BOX`), so
  rejected boxes cost no allocation.
* **Lazy obstacle structures.** The exact primitive list and index (queried only for
  hard classes) and the item-mark coverages (`itemsSat`, per-item `own`; used only by
  soft item costs and partial own-mark policies) are built on first use,
  from the same inputs in the same order.
* **Early-exit scans.** `State.firstConflict` walks `DynIndex.scanStart/scanNext`, which
  yield the ids of `query` in the same order, and stops at the first conflict.
  `Evaluator` walks the marks near a label the same way (`StaticIndex.scanStart/scanNext`
  for Rust's `StaticIndex::scan`): one scan of an index at a time, and no `query` of it
  in between.
  `DynIndex` creates its buckets on first insert (a 4096 × 4096 grid of empty arrays
  costs seconds of garbage collection in JavaScript).
* **Deferred occupancy marks.** Only candidate generation reads the placed-label
  occupancy grid, so `State` logs placed and removed boxes and applies them when the grid
  is read (a box placed and removed in between cancels out): local search and repair do
  not mark it at all. The free-space seeds near an item are collected once per item, not
  once per variant. Frozen occupancy grids scan their bitset for small windows (cheaper
  than the summed-area table's cache misses in V8).
* **Tables of sample masks.** Rust builds the summed-area tables of coverage and of
  sample masks with one generic `Sat::of_cells`; here they are `Sat.fromCoverage` and
  `Sat.fromSamples` (two loops the JIT keeps monomorphic). `MaskRaster.span` sets its
  samples cell by cell, Rust's the first cell, the last and the full ones between: the
  same bits.
* **The temperature of a move.** Local search computes it where a move that costs more
  asks for it, as Rust does, and for every move of a traced solve (the trace reports it).
* `Cand.bbox()` is cached; the measurer caches fonts; `FontBook.resolve` is memoized.
* **Solve traces** (`trace.ts`, [ADR project/solve-traces](../../../docs/adr/project/solve-traces.md)) exist only here: `Solve.trace` is null unless
  `placeTraced` attaches a `Tracer`, and the calls to it (in `solver/`, `place.ts`) are
  guarded by that null check. They only read the state; a port of a solver change keeps
  them at the decisions they report.

## Names

* Functions, methods, fields and locals: `snake_case` → `camelCase`
  (`dist_rect` → `distRect`, `even_odd` → `evenOdd`). Short field names stay
  (`x0`, `y0`, `w`, `h`).
* Types, traits and enum variants keep their names (`Rect`, `Shape`, `Block.Items`).
* Constants keep `SCREAMING_CASE`.
* A Rust method stays a method (`r.w()` → `r.w()`); do not turn methods into getters.

## Types

| Rust | TypeScript |
|---|---|
| `f64`, integers up to 2^53 | `number` |
| `u64` | only inside `Pcg32` (see `pcg.ts`) |
| `Vec<f64>` / `Vec<u8>` / `Vec<u32>` in hot paths (grids, SAT, distance transform, per-candidate arrays) | `Float64Array` / `Uint8Array` / `Uint32Array` |
| other `Vec<T>` | `T[]` |
| `Option<T>` | `T \| null`. `undefined` occurs only where JavaScript produces it (an absent JSON property, an index out of range, an optional member of `Env` or of the options); such a value is tested against both |
| `Result<T, E>` | return `T`, throw a typed error class (`BuildError`, `PlaceError`) |
| struct | `class` (with methods) or `interface` (plain data) |
| unit-only enum | `const X = { A: 0, B: 1 } as const` + `type X = (typeof X)[keyof typeof X]` in hot code; string literal unions where the Rust enum maps to a schema string |
| enum with data | discriminated union on `kind` (`{ kind: "polygon", rings, evenOdd }`) |
| trait | `interface` (optional methods for defaulted trait methods) |
| `BTreeMap<String, T>` / `BTreeSet<String>` | `Map` / `Set`, **iterated in sorted key order** with `cmpStr` |
| `HashMap` | `Map` (never iterate it for decisions) |
| `&mut Vec<u32>` result buffers of index queries | `IdList` (`spatial.ts`), reused across queries |

## Arithmetic (determinism)

* Keep the evaluation order of every expression; do not "simplify" `a * b / c` to
  `a * (b / c)` or reorder sums. Use only `+ − × ÷` and `Math.sqrt`; everything else goes
  through `detmath.ts` (`ln`, `exp`, `pow`, `sinCosDeg`, `atan2Deg`, `roundHalfAway`, …),
  which is bit-identical to `la_expr::det_math`. Never use `Math.sin`, `Math.log`,
  `Math.pow`, `**`, `Math.hypot` or `Math.round` in core code.
* Rust `f64::min`/`max` ignore a NaN operand; `Math.min`/`max` propagate it. Use
  `minf`/`maxf` from `math.ts` where Rust uses `.min()`/`.max()` on floats.
* `x as usize` / `as u32` truncate toward zero and **saturate** (negative and NaN → 0,
  too large → max). Port as `Math.trunc` plus explicit clamping (`toIndex` in `math.ts`).
  `as i64` likewise. Integer division `a / b` → `Math.trunc(a / b)`.
* `.round()` (half away from zero) → `roundHalfAway`; `.floor()`/`.ceil()`/`.trunc()`
  → `Math.floor`/`Math.ceil`/`Math.trunc` (exact).
* `wrapping_add`/`wrapping_sub` on `u32` → `(a + b) >>> 0` / `(a - b) >>> 0`.
* `f64::total_cmp` / `cmp_f64` → `cmpF64` from `math.ts`.
* Sorting: Rust `sort`/`sort_by` and JS `Array.prototype.sort` are both stable; port the
  comparator exactly. Never sort numbers without a comparator.
* Strings: Rust compares strings by UTF-8 bytes, JS by UTF-16 code units; they disagree
  above U+FFFF. Compare with `cmpStr` (code point order) wherever Rust compares or sorts
  strings. `s.len()` is UTF-8 bytes, `s.chars().count()` is code points
  (`Array.from(s).length` or a code point loop); JSON Schema lengths count code points.
* The workspace enables `serde_json`'s `preserve_order`, so Rust objects keep the key
  order of the JSON text, like JavaScript objects. They disagree only for integer-like
  keys (`"10"`), which JavaScript moves to the front; the schema has no ordered data under
  such keys (classmap keys are colours, `avoid` keys are class names).

## Performance

The targets, and where the engines stand against them, are in
[`bench/README.md`](../../../bench/README.md#performance-targets).

Hot loops (candidate evaluation, SAT queries, spatial index scans, rasterization) must not
allocate: no closures, spreads, `Array.map` or temporary objects per candidate; reuse
scratch typed arrays. Prefer struct-of-arrays where the Rust code uses flat arrays. The
geometry kernel offers scalar forms of its predicates for such loops (`distPointSegXY`,
`segSegDistXY`, `segOverlapsRectXY`, `Shape.signedDistanceXY`, `MaskRaster.discXY`, …):
same operations, no `P` arguments. In V8, doubles passed to or returned from a call that
is not inlined are boxed, so keep the innermost helpers small and call them from a single
site in a loop rather than from several unrolled ones. Where a hot call cannot be kept
small (the candidate filter, leader starts, touch centers), pass coordinates in a
module-level `Float64Array` (`KEEP_BOX`, `LS`, `TC_ARGS`) instead of as arguments, and
avoid array destructuring (`const [a, b] = t`, `for (const [k, v] of list)`) on
per-element paths: unless the JIT removes it, it allocates an iterator per use.

`ts/packages/core/bench/geom-bench.mjs` (against
`rust/crates/la-core/examples/geom_bench.rs`) times the geometry hot paths and
`ts/packages/core/bench/place-bench.mjs` the whole `place` on the brief's performance
problems (`--write <dir>` writes them for the Rust CLI).

## Tests

`npx vitest run` (repository root) runs the ported Rust unit tests and:

* the conformance suite, which reads the same files under `conformance/` as the Rust
  runners ([`conformance/README.md`](../../../conformance/README.md); `npm run conformance`
  runs its `place` cases from the command line);
* the parity cases (`test/parity.test.ts`): every conformance problem, solved with
  `BasicEnv` (no clock) and the Rust budget profile, must give the Rust result in
  `conformance/parity/` bit for bit ([parity cases](../../../conformance/README.md#parity-cases));
* the randomized guarantees of the Rust `random_problems` test, with the same generator
  and seeds (`LA_RANDOM_CASES`, default 150);
* when `rust/target/release/label-anything` is built, comparisons with the Rust CLI
  (`label-anything place - --no-clock`) on random problems (`LA_RANDOM_PARITY`, default
  40) and on every sample problem under several option changes
  (`test/parity-options.test.ts`).

When a result legitimately differs (time-budget cuts), compare properties, not
placements.
