# label-anything (Python)

> **Experimental:** Label Anything is under active development. The problem format, the
> APIs and the placements can change without deprecation.

[Label Anything](https://fabian-beck.github.io/label-anything/) places labels on charts,
maps and diagrams so that they stay readable and cover nothing important. The engine is
written in Rust; this is its Python package, for CPython 3.9 and later.

```python
import label_anything as la

res = la.place(
    anchors=[(120, 80), (124, 84), (300, 200)],
    labels=["Alpha", "Beta", "Gamma"],
    canvas=(400, 300),
    font_size=11,
    priority=la.Priority.outlierness(k=5),
)
for p in res.placed:
    print(p.id, p.box, p.anchor_side)
res.to_svg("debug.svg")
```

There are three ways to call it: `la.place(...)`, the builder `la.Problem(...)`, and
`la.place_problem(dict | str)` for the problem format itself. The helpers for matplotlib,
Plotly and seaborn are in the package `label-anything-extras`.

How to use it: [Get started with Python](https://fabian-beck.github.io/label-anything/getting-started/python/).
All functions and options: [reference](https://fabian-beck.github.io/label-anything/reference/python/).

To build it from source, run `maturin build --release`
([maturin](https://www.maturin.rs/)) in this directory.

MIT License. The wheel embeds the metrics of a subset of Noto Sans, Copyright 2022 The Noto
Project Authors, under the SIL Open Font License 1.1 (`OFL.txt`).
