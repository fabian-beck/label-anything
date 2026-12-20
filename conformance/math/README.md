# `math` conformance vectors

Bit-exact test vectors for the deterministic math shared by all implementations
(`det_math` in Rust: `rust/crates/la-expr/src/det_math/`; TypeScript:
`ts/packages/core/src/detmath.ts` and `pcg.ts`; spec §10.4). Every implementation MUST
reproduce every output **bit for bit**.

* Runners: Rust `cargo test -p label-anything-expr --test conformance_math`; TypeScript
  `npx vitest run packages/core/test/detmath packages/core/test/pcg` (from `ts/`).
* Generator (deterministic; rewrites this directory):
  `cd rust && cargo run -p label-anything-expr --example gen_math_vectors`.

## Function files (`<function>.json`)

```jsonc
{
  "kind": "math",
  "function": "pow",          // det_math function (Rust name)
  "inputs": 2,                // number of f64 arguments
  "outputs": 1,               // number of f64 results
  "description": "pow(x, y): [x, y, result]",
  "generated_by": "rust/crates/la-expr/examples/gen_math_vectors.rs",
  "vectors": [
    ["0x4000000000000000", "0x3fe0000000000000", "0x3ff6a09e667f3bcd"],
    …
  ]
}
```

* Each vector lists the inputs, then the outputs (`sin_cos_deg`: `[deg, sin, cos]`).
* Every number is the IEEE-754 binary64 bit pattern of the value as `"0x"` followed by
  exactly 16 lower-case hex digits (the `u64` from `f64::to_bits`, most significant digit
  first).
* NaN: an expected `"0x7ff8000000000000"` matches **any** NaN result (platforms may
  canonicalize NaN payloads). Implementations return the canonical quiet NaN. NaN inputs
  are only the canonical NaN.
* Signed zeros are significant: `0x0000000000000000` ≠ `0x8000000000000000`.

## `pcg32.json`

```jsonc
{
  "kind": "math", "function": "pcg32",
  "streams":    [ { "seed": "0x000000000000002a", "next_u32": ["0x…", … 1000 values] } ],
  "next_below": [ { "seed": "0x…", "n": 10, "values": [3, 7, …] } ],
  "next_f64":   [ { "seed": "0x…", "values": ["0x3fe…", …] } ],
  "shuffle":    [ { "seed": "0x…", "len": 10, "result": [7, 2, …], "next_u32_after": "0x…" } ]
}
```

* `seed`: the `u64` seed as 16 hex digits; outputs of `next_u32` as 8 hex digits.
* `streams`: the first 1000 `next_u32()` outputs of `Pcg32::new(seed)`.
* `next_below`, `next_f64`: successive results of a fresh generator (`next_f64` as f64
  bit patterns).
* `shuffle`: `shuffle([0, 1, …, len−1])` of a fresh generator and the next `next_u32()`
  afterwards (so the number of consumed outputs is checked too).

## Accuracy

`check_accuracy.py` measures the error against correctly rounded mpmath references and
fails when it exceeds the bounds documented in `rust/crates/la-expr/src/det_math/mod.rs`,
which also lists the measured maxima:

```sh
pip install mpmath
python3 conformance/math/check_accuracy.py                 # the vectors in this directory
cd rust && cargo run --release -p label-anything-expr --example gen_math_vectors -- --dump /tmp/d 1000000
python3 conformance/math/check_accuracy.py --dump /tmp/d   # plus 10^6 random samples per function
```

The comparison with the platform functions (glibc, V8 `Math`; at most 2 ulp) is in
`rust/crates/la-expr/tests/det_math_accuracy.rs` and
`ts/packages/core/test/detmath-accuracy.test.ts`.
