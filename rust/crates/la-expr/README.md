# label-anything-expr

> **Experimental:** Label Anything is under active development. The problem format, the
> APIs and the placements can change without deprecation, but not in a patch version (0.1.1).

The expression language for priorities in [Label
Anything](https://fabian-beck.github.io/label-anything/), a label placement engine for
charts, maps and diagrams, such as `attrs.cbo > 10 && attrs.kind == 'core'`. Parsing can
fail, evaluation cannot, and expressions have no side effects. The crate also has the
engine's math functions (`det_math`) and random number generator (PCG32), which return
the same bits on every platform.

To place labels, use the crate [`label-anything`](https://crates.io/crates/label-anything),
which builds on this one.

```rust
use label_anything_expr::{parse, Context, Value};

let attrs = Value::from(&serde_json::json!({ "category": "core", "cbo": 41 }));
let expr = parse("attrs.category == 'core' && attrs.cbo > 10").unwrap();
assert_eq!(expr.eval(&Context::new(&attrs)), Value::Bool(true));
```

The grammar and the functions:
[Expressions](https://fabian-beck.github.io/label-anything/reference/expressions/).

MIT License.
