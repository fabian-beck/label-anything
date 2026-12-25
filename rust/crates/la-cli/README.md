# label-anything-cli

> **Experimental:** Label Anything is under active development. The problem format, the
> APIs and the placements can change without deprecation, but not in a patch version (0.1.1).

The command line of [Label Anything](https://fabian-beck.github.io/label-anything/), a
label placement engine for charts, maps and diagrams. The binary is `label-anything`:

```sh
cargo install label-anything-cli

label-anything place problem.json -o result.json --debug-svg overlay.svg
label-anything place --anchors points.csv --canvas 800x600 -o result.json
label-anything validate problem.json
label-anything render problem.json result.json -o overlay.png
label-anything serve --port 7077      # POST /place, POST /validate, GET /health
```

All commands and options: [Command line and
HTTP](https://fabian-beck.github.io/label-anything/reference/cli/).

Features, both on by default: `png` (PNG output of `render`) and `mimalloc` (the memory
allocator).

MIT License. The binary embeds a subset of Noto Sans, Copyright 2022 The Noto Project
Authors, under the SIL Open Font License 1.1 (`assets/OFL.txt`).
