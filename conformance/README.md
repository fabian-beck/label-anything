# Conformance suite

Language-neutral test cases that every implementation must pass. Runners:

* Rust (from `rust/`): `cargo test -p label-anything --test conformance` runs the `place`
  cases; each crate runs the directories of its part
  (`cargo test --workspace --exclude label-anything-py` runs all).
* TypeScript (from the repository root, after `npm run build`): `npx vitest run`;
  `npm run conformance` runs the `place` cases from the command line.
* Python: `python3 conformance/check_schema.py` validates every problem with the JSON
  Schema and checks that the expected `valid` flags agree with it.

Every file is one JSON object with a `kind`:

| directory | kind | what is tested |
|---|---|---|
| `problems/` | — | sample problems (valid), referenced by cases |
| `validate/` | `validate` | `validate(problem)`: valid flag, error and warning pointers and codes |
| `place/` | `place` | properties of the result of `place(problem)` |
| `parity/` | `parity` | the complete Rust result of `place`, reproduced bit for bit |
| `text/` | `text` | text widths, line breaking, wrapping, truncation |
| `expr/` | `expr` | expression results and errors |
| `raster/` | `raster` | raster backgrounds ([format](raster/README.md)) |
| `svg/` | `svg` | SVG backgrounds ([format](svg/README.md)) |
| `math/` | `math` | `det_math` and PCG32, bit for bit ([format](math/README.md)) |
| `geometry/` | `geometry` | the geometry kernel of the core, bit for bit ([format](geometry/README.md)) |

Generated files are not edited by hand. The generators (`--check` fails when a committed
file is stale):

* `problems/` and most of `validate/`: `tools/conformance/make_samples.py` (the other
  `validate` cases are written by hand);
* `place/`: `tools/conformance/make_place_cases.py`;
* `parity/`: `cargo run --release -p label-anything --example place_oracle`;
* `text/`: `tools/text/gen_text_cases.py`;
* `expr/random.json`: `cargo run -p label-anything-expr --example gen_expr_random` (no
  `--check`).

## `validate` cases

```jsonc
{
  "kind": "validate",
  "name": "duplicate ids",
  "problem": { ... } | "problem_file": "../problems/scatter-basic.json"
             | "problem_files": ["../problems/a.json", "..."],   // each must satisfy expect
  "expect": {
    "valid": false,
    "errors": [ { "pointer": "/items/1/id", "code": "duplicate_id" } ],   // must all be reported
    "warnings": [ { "pointer": "/avoid/label/outlierz", "code": "unknown_class" } ],
    "exact": false            // true: no other errors may be reported
  }
}
```

The codes: [Errors and warnings](https://fabian-beck.github.io/label-anything/reference/errors/).
Pointers are RFC 6901 JSON Pointers into the problem. For `unknown_property` the pointer
points at the offending property; for `required` at the missing property (e.g.
`/items/0/anchor/y`); for `exclusive` at the object whose alternatives conflict.

## `place` cases

```jsonc
{
  "kind": "place",
  "name": "...",
  "problem": { ... } | "problem_file": "...",
  "expect": {
    "hard_violations": 0,              // stats + independent re-check by the runner
    "leader_crossings": 0,
    "priority_inversions": 0,
    "placed_min": 3, "placed_max": 5, "placed": 4,
    "placed_ids": ["a", "b"], "unplaced_ids": ["z"],
    "reasons": { "z": "no_feasible_candidate" },
    "blocking": { "z": ["items"] },    // with "explanations" in output.include
    "omission_order": ["z", "y"],
    "anchor_side": { "a": "top" }, "model": { "a": "adjacent" },
    "has_leader": { "b": true },
    "dot": { "c": true },             // the placement says to draw the item's dot
    "stub": { "a": true },             // the label's leader is a stub (placement.stubs)
    "own_nearest": true,               // circle marks: no other item's mark is nearer to a
                                       // label without a distant leader than its own, unless
                                       // the label hides it entirely
    "max_bends": 1,                    // every leader of every placed label bends at most so often
    "underline": { "b": true },        // baseline port: the underline starts at the leader's
                                       // end on a side edge, horizontal, in the box's lower half
    "inside_canvas": true,             // every box inside canvas minus padding
    "prefix": true,                    // placed set is a prefix of the priority order
    "deterministic": true,             // two runs give identical placements
    "touch_gap_max": 0.5,              // adjacent labels (without a stub) touch their inflated mark
    "text_lines": { "a": ["org.example.", "Foo"] },
    "text_align": { "a": "center" },   // text.align, and every line starts where that puts it:
                                       // centered in the box, or flush with the text block's
                                       // left (start) or right (end) edge (± 1e-6)
    "font": { "a": { "size": 15, "weight": 700, "family": "default", "class": 0 } },
                                       // text.font_size (± 1e-6), font_weight, font_family,
                                       // font_style and priority.font_class (null: none)
    "warnings": [ { "pointer": "/items/0/label", "code": "missing_glyphs" } ],  // all of them
    "box": { "a": { "x": 10, "y": 20, "w": 30, "h": 16, "tol": 0.01 } },
    "baseline": { "a": 31.7 }          // y of the first line's baseline (± 0.01)
  }
}
```

All listed properties must hold; unlisted properties are not checked. Runners also check
that no two placed labels overlap (when `avoid.label.labels` is hard, the default) and
that no two leaders cross and none passes between another leader and its mark (when
`avoid.leader.leaders` is hard).

## `parity` cases

`parity/<stem>.json` holds the Rust result of `problems/<stem>.json`, and
`parity/place-<stem>.json` that of the `place/` case `<stem>` with an inline problem:

```jsonc
{ "kind": "parity",
  "problem_file": "../problems/scatter-basic.json",   // or "problem": { ... }
  "result": { "version": "1", "placements": [ ... ], "stats": { ... } } }
```

The results are computed without a clock (`now_ms() = 0`: the iteration budgets alone
decide) and leave out `stats.runtime_ms`, `stats.phases_ms` and `stats.implementation`.
A runner solves the problem the same way, with the Rust budget constants, and compares
the result without those fields by deep equality: numbers bit for bit (`-0` ≠ `0`),
strings exactly, key order not compared.

## `text` cases

The expected values come from independent references (fontTools, checked against
HarfBuzz, for widths; a Python transcription of spec §5.3 for wrapping).

```jsonc
{ "kind": "text", "name": "...",
  "font": { "family": "default", "weight": 400 }      // or { "file": "fonts/x.ttf" } (relative to text/)
  "size": 12,
  "metrics": { "units_per_em": 1000, "ascender": 1069, "descender": -293, "line_gap": 0 },
  "widths": [ { "text": "AV", "units": 1199, "ink": [0, 717], "width": 14.388, "tol": 0.01 } ],
  "breaks": [ { "text": "org.example.Foo", "breaks": [3, 11] } ],   // a line may end after code point k
  "wrap": [ { "text": "org.example.Foo", "max_width": 60, "lines": ["org.example.", "Foo"] } ],  // greedy
  "balanced": [ { "text": "...", "lines_target": 2, "max_width": null, "lines": ["...", "..."] } ],
  "truncate": [ { "text": "...", "max_width": 50, "mode": "end", "result": "org.exa…" },
                { "text": "...", "max_width": 50, "mode": "middle", "max_lines": 1, "lines": ["org…Foo"] } ],
  "variants": [ { "text": "...", "options": { "max_width": 60, "max_lines": 2, "balance": true, "truncate": "end" },
                  "variants": [ { "lines": ["..."], "widths": [41.2], "truncated": false } ] } ],
  "extra_variants": [ { "text": "...", "max_lines": 2, "variants": [ ... ] } ] }
```

`units` (the advance in font units) and `ink` (the vertical ink extent in font units,
spec §5.2; `null`: none) must match exactly; widths, also inside variants, within `tol`
(default 0.01 px). Line feeds are ordinary whitespace (no mandatory breaks).

## `expr` cases

```jsonc
{ "kind": "expr", "name": "...",
  "context": { "attrs": { "category": "core" } },   // optional default for all cases
  "cases": [
    { "expr": "attrs.cbo > 10 && attrs.category == 'core'",
      "context": { "attrs": { "cbo": 41, "category": "core" }, "id": "a", "index": 0 },
      "value": true, "truthy": true, "term": 1 },
    { "expr": "attrs.x +", "error": "expr_syntax", "offset": 9 }
  ] }
```

* `context` fields: `attrs` (any JSON, default `{}`), `id` (default `""`), `index`
  (default `0`), `text` (default `""`), `priority` and `tier` (number or `null`, default
  `null`), `x`, `y` (default `0`). A case's `context` overrides the file's field by field.
* `value`: the exact result. Numbers must be identical bit for bit (`-0.0` ≠ `0`; JSON
  `-0.0` denotes negative zero), strings, lists and objects structurally.
* `truthy` (optional): expected truthiness of the value; `term` (optional): expected term
  value (`number`, booleans as 1/0, `null` = missing).
* `error`: the parse must fail with this code; `offset` (optional): the error offset in
  code points. Messages are not compared.
* `note` is a comment.
