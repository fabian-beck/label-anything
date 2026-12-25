# Porting the Rust core to TypeScript

`ts/packages/core` is a line-by-line port of `rust/crates/la-core`, which is the reference.
The port uses the same algorithms in the same order with the same arithmetic, so that,
for the same number of search steps, both make the same decisions.

## Files

| Rust (`rust/crates/la-core/src/`) | TypeScript (`ts/packages/core/src/`) |
|---|---|
| `x.rs` | `x.ts` |
| `dir/mod.rs` | `dir/index.ts` |
| `index.rs` (spatial index) | `spatial.ts` |
| `lib.rs` (pipeline) | `solve.ts` (`solveValidated`, `validate`); `place.ts` and `lean.ts` call it with and without the backends of `backends.ts`; public exports in `index.ts` and `lean.ts` |
| `env.rs` (`Env`, `NativeEnv` without files) | `env.ts` (`Env` with optional members, `BasicEnv`), `svg-backend.ts` (`BUILTIN_SVG`); `solve.ts` maps `PlaceOptions` to an `Env` |
| `grid/occupancy.rs` | `grid/occupancy.ts` (32-bit row words instead of 64-bit; same cells and answers) |
| `la-render/src/lib.rs` (debug SVG) | `render.ts` |
| `la-cli` (`place`, `validate`, `render`) | `ts/packages/cli` (`label-anything-ts`) |
| `generated/spec_data.rs` | `generated/spec-data.ts` (by `tools/codegen.mjs`) |
| `#[cfg(test)] mod tests` in `x.rs` | `test/x.test.ts` (same test names and expectations; `geom/` and `grid/` keep their directory, the tests of `solver/column.rs` are in `test/column.test.ts`) |
| `tests/random_problems.rs` | `test/random-problems.test.ts` (same generator and seeds) |

`par.rs` and `sort.rs` have no counterpart: the port does the same work sequentially in
the same order and sorts with `Array.prototype.sort` (stable).

`detmath.ts`, `pcg.ts` and `expr/` mirror `la-expr`; text measurement comes from
`@label-anything/text`, raster modes from `@label-anything/raster`, SVG geometry from
`@label-anything/svg`. `json.ts` holds the `serde_json` accessors (`as_f64`, `as_u64`, …)
and Rust's float formatting (`Display`, `{:.N}` with ties to even). `la_text::Measure`
becomes a `FontMeasure` (`{ font, size }`) or a plain function.

### Deliberate differences

* **Per-implementation constants.** The default `solver.time_budget_ms` and the
  local-search steps per ms of budget differ from Rust's
  ([ADR solver/time-budget](../../../docs/adr/solver/time-budget.md)). `placeWith(…, "rust")`
  and `placeTraced(…, "rust")` (`BudgetProfile`) use the Rust values, so that the parity
  tests run with the same step budgets.
* **Backends.** The bundled fonts, the SVG backend and the raster code reach the solve as
  arguments (`backends.ts`), so that the entry `@label-anything/core/lean` can leave them
  out of a page; Rust has Cargo features for that. The bundled fonts have only the tables
  that simple shaping reads (`tools/codegen.mjs`).
* **`wrapMeasure`.** Rust picks the font measure when the host cannot measure text
  (`hasMeasureCallback()` is `false`) and shaping is `simple`, or `auto` for a text
  without complex scripts. TypeScript has no full shaping, so the first condition alone
  decides ([ADR text/measurement](../../../docs/adr/text/measurement.md)).
* **Candidate filter before construction.** The port calls the same `keep` on the same
  boxes in the same order as Rust, but before it builds the candidate (`KeepFn`, box in
  `KEEP_BOX`), not after.
* **Lazy obstacle structures.** An exact primitive carries its class (`Prim.cls`), so there
  is no list of pairs. Their boxes are one flat array, built with the index on first use
  from the same inputs in the same order (Rust does so with the primitive index and the
  item-mark coverages, `items_sat` and per-item `own`). The index of the unlabeled points
  is the same one when every primitive is such a point.
* **Early-exit scans.** `State.firstConflict` walks `DynIndex.scanStart/scanNext`, which
  yield the ids of `query` in the same order, and stops at the first conflict.
  `Evaluator` walks the marks near a label the same way (`StaticIndex.scanStart/scanNext`
  for Rust's `StaticIndex::scan`): one scan of an index at a time, and no `query` of it
  in between. `DynIndex` creates its buckets on first insert.
* **Deferred occupancy marks.** `State` logs placed and removed boxes and applies them to
  the occupancy grid when candidate generation reads it. The free-space seeds near an
  item are collected once per item, not once per variant. Frozen occupancy grids scan
  their bitset for small windows.
* **Tables of sample masks.** Rust's generic `Sat::of_cells` is `Sat.fromCoverage` and
  `Sat.fromSamples`. They add a row up in an array of its own and copy it into the table,
  where Rust writes into the table and takes the empty cells of a row many at a time: the
  same sums. `MaskRaster.spanSamples` leaves its two samples in fields.
* **Reused objects.** `State.spacing` fills one object, valid until its next call. The
  local search lists the labels in the way of a place in one array (`Search.way`), marks
  items by their number modulo 32, not 64, and keeps the areas of the changes as plain
  numbers.
* `Cand.bbox()` and `Leader.bbox()` are cached; the measurer caches fonts;
  `FontBook.resolve` is memoized.
* The validator finds the keywords of a schema (`Kw`) by the schema object
  (`Interp.read`); Rust's `Schema` holds them.
* **Solve traces** (`trace.ts`, [ADR project/solve-traces](../../../docs/adr/project/solve-traces.md))
  exist only here. The calls to the `Tracer` (in `solver/`, `solve.ts`) are guarded by a
  null check and only read the state; a port of a solver change keeps them at the
  decisions they report.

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
  through `detmath.ts` (`ln`, `ln1p`, `sinCosDeg`, `atan2Deg`, `roundHalfAway`, …),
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
* Object key order: Rust keeps the order of the JSON text (`preserve_order`), like
  JavaScript, except for integer-like keys (`"10"`), which JavaScript moves to the front.
  The schema has no ordered data under such keys.

## Performance

Hot loops (candidate evaluation, SAT queries, spatial index scans, rasterization) must not
allocate: no closures, spreads, array destructuring, `Array.map` or temporary objects per
element; reuse scratch typed arrays, and use the scalar forms of the geometry predicates
(`distPointSegXY`, `Shape.signedDistanceXY`, …). `ts/packages/core/bench/geom-bench.mjs`
(against `rust/crates/la-core/examples/geom_bench.rs`) times the geometry hot paths and
`ts/packages/core/bench/place-bench.mjs` the whole `place`.

## Tests

`npx vitest run` (repository root) runs the ported Rust unit tests and:

* the [conformance suite](../../../conformance/README.md), including the
  [parity cases](../../../conformance/README.md#parity-cases): every conformance problem,
  solved with `BasicEnv` and the Rust budget profile, must give the Rust result bit for
  bit;
* the randomized guarantees of the Rust `random_problems` test, with the same generator
  and seeds (`LA_RANDOM_CASES`, default 150);
* when `rust/target/release/label-anything` is built, comparisons with the Rust CLI
  (`label-anything place - --no-clock`) on random problems (`LA_RANDOM_PARITY`, default
  40) and on every sample problem under several option changes
  (`test/parity-options.test.ts`).

When a result legitimately differs (time-budget cuts), compare properties, not
placements.
